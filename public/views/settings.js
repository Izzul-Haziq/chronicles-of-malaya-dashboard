import { escapeHtml } from "../html.js";
import { setFlash, takeFlash } from "../flash.js";
import {
    changePassword,
    notifySessionChange,
    refreshVerifiedState,
    sendVerificationEmail
} from "../session.js";
import {
    describeDataError,
    fetchQuizzesById,
    fetchStudentResults,
    fetchTeacherResults,
    formatDateTime,
    missedQuestionNumbers,
    toMillis,
    updateOwnUsername
} from "../data.js";
import { attachUsernameFeedback, cleanUsername, usernameProblem } from "../validate.js";
import { csvDocument, csvField, downloadText } from "../csv.js";

const ROLE_LABEL = { 0: "Student", 1: "Teacher", 2: "Coordinator", 3: "Admin" };
const MIN_PASSWORD = 8;

/** Firebase sends its own action page; the link lands back on the site after. */
function authErrorMessage(error) {
    switch (error?.code) {
        case "auth/wrong-password":
        case "auth/invalid-credential":
            return "That current password is not right.";
        case "auth/weak-password":
            return `Choose a stronger password — at least ${MIN_PASSWORD} characters.`;
        case "auth/requires-recent-login":
            return "For security, sign out and back in, then try again.";
        case "auth/too-many-requests":
            return "Too many attempts. Wait a few minutes and try again.";
        case "auth/network-request-failed":
            return "Can't reach the server. Check your connection and try again.";
        case "no-email-account":
            return "This account has no email address password to change.";
        default:
            return describeDataError(error);
    }
}

function lastSignInText(user) {
    const raw = user?.metadata?.lastSignInTime;
    if (!raw) return "—";
    const date = new Date(raw);
    return Number.isNaN(date.getTime()) ? "—" : formatDateTime({ toDate: () => date });
}

export function accountSummaryHtml({ profile, user }) {
    const role = typeof profile?.Role === "number" ? profile.Role : null;
    const roleText = role === null ? "No role" : (ROLE_LABEL[role] ?? `Role ${role}`);
    const verified = user?.emailVerified === true;
    const uid = String(user?.uid ?? "");

    return `
        <dl class="meta">
            <dt>Username</dt><dd>${escapeHtml(String(profile?.Username ?? "").trim() || "(none)")}</dd>
            <dt>Email</dt>
            <dd>
                ${escapeHtml(user?.email ?? "—")}
                <span class="tag ${verified ? "tag-taken" : "tag-warn"}">${
                    verified ? "Verified" : "Not verified"
                }</span>
            </dd>
            <dt>Role</dt>
            <dd>${escapeHtml(roleText)}${
                profile?.Admin === true && role !== 3 ? ' <span class="tag tag-taken">Admin</span>' : ""
            }</dd>
            <dt>Member since</dt><dd>${escapeHtml(formatDateTime(profile?.Register_Timestamp))}</dd>
            <dt>Last sign-in</dt><dd>${escapeHtml(lastSignInText(user))}</dd>
            <dt>Account ID</dt>
            <dd class="copy-row">
                <code class="mono" title="${escapeHtml(uid)}">${escapeHtml(
                    uid ? `${uid.slice(0, 8)}…${uid.slice(-4)}` : "—"
                )}</code>
                ${
                    uid
                        ? '<button class="btn btn-ghost btn-small" type="button" id="copy-uid">Copy</button>'
                        : ""
                }
            </dd>
        </dl>
    `;
}

/** The signed-in account's own results, quoted with the same helper as the admin export. */
export function myResultsCsv({ results, quizzes }) {
    const header = ["quiz", "score", "total", "percent", "missed", "submitted_iso", "result_id"];

    const lines = results.map((result) => {
        const quiz = quizzes.find((entry) => entry.id === result.quizId);
        const score = Number(result.score);
        const total = Number(result.total);
        const percent = total > 0 && Number.isFinite(score) ? Math.round((score / total) * 100) : "";
        const ms = toMillis(result.submitted_at);
        const missed = missedQuestionNumbers(result).join(" ");

        return [
            quiz ? String(quiz.name ?? "").trim() || "(untitled)" : "Deleted quiz",
            Number.isFinite(score) ? score : "",
            Number.isFinite(total) && total > 0 ? total : "",
            percent,
            missed,
            ms ? new Date(ms).toISOString() : "",
            result.id
        ]
            .map(csvField)
            .join(",");
    });

    return csvDocument(header, lines);
}

export function mount(root, ctx) {
    const { session } = ctx;
    const flash = takeFlash();

    // A profile is required for every field on this page; the pending screen
    // already owns the "create/repair your profile" job.
    if (!session.user) {
        window.location.hash = "#/";
        return;
    }
    if (!session.profile) {
        window.location.hash = "#/pending";
        return;
    }

    const profile = session.profile;
    const username = String(profile.Username ?? "").trim();
    const role = typeof profile.Role === "number" ? profile.Role : null;
    const canExport = role === 0 || role === 1;

    root.innerHTML = `
        <section class="card">
            <h1>Account settings</h1>
            <p class="muted">Your details as the game and the dashboards see them.</p>
            ${flash ? `<p class="alert ok" role="status">${escapeHtml(flash)}</p>` : ""}
            ${accountSummaryHtml({ profile, user: session.user })}
            <p class="muted small">
                Renames reach the game the next time it starts — it keeps its own cached copy of your profile.
            </p>
        </section>

        <section class="card">
            <h2>Change username</h2>
            <form class="form" id="username-form" novalidate>
                <div class="field">
                    <label for="settings-username">Username</label>
                    <input id="settings-username" name="username" type="text" autocomplete="username"
                           maxlength="24" value="${escapeHtml(username)}" />
                    <p class="muted small">3–24 characters: letters, numbers and single spaces.</p>
                </div>
                <p class="alert error hidden" role="alert"></p>
                <button class="btn" type="submit">Save username</button>
            </form>
        </section>

        <section class="card">
            <h2>Change password</h2>
            <form class="form" id="password-form" novalidate>
                <div class="field">
                    <label for="current-password">Current password</label>
                    <input id="current-password" name="current" type="password" autocomplete="current-password" />
                </div>
                <div class="field">
                    <label for="new-password">New password</label>
                    <input id="new-password" name="next" type="password" autocomplete="new-password" />
                    <p class="muted small">At least ${MIN_PASSWORD} characters.</p>
                </div>
                <div class="field">
                    <label for="confirm-password">Confirm new password</label>
                    <input id="confirm-password" name="confirm" type="password" autocomplete="new-password" />
                </div>
                <p class="alert error hidden" role="alert"></p>
                <button class="btn" type="submit">Change password</button>
            </form>
        </section>

        ${
            session.user.emailVerified
                ? ""
                : `<section class="card">
                       <h2>Verify your email</h2>
                       <p class="muted">
                           We'll email a link to <strong>${escapeHtml(session.user.email ?? "")}</strong>.
                           Open it, then press “I've verified”.
                       </p>
                       <p class="alert ok hidden" role="status"></p>
                       <p class="alert error hidden" role="alert"></p>
                       <div class="form-actions">
                           <button class="btn" type="button" id="send-verification">Send verification link</button>
                           <button class="btn btn-ghost" type="button" id="check-verified">I've verified</button>
                       </div>
                   </section>`
        }

        ${
            canExport
                ? `<section class="card">
                       <h2>Your data</h2>
                       <p class="muted">Download every score you have recorded on this account.</p>
                       <p class="alert ok hidden" role="status"></p>
                       <p class="alert error hidden" role="alert"></p>
                       <button class="btn btn-ghost" type="button" id="export-results">Download my results (CSV)</button>
                   </section>`
                : ""
        }
    `;

    const showError = (form, message) => {
        const box = form.querySelector(".alert.error");
        if (!box) return;
        box.textContent = message;
        box.classList.toggle("hidden", !message);
    };

    // ---------------------------------------------------------------- username
    const usernameForm = root.querySelector("#username-form");
    const usernameInput = usernameForm.querySelector("#settings-username");
    attachUsernameFeedback(usernameInput);

    usernameForm.addEventListener("submit", async (event) => {
        event.preventDefault();
        showError(usernameForm, "");

        const next = cleanUsername(usernameInput.value);
        const problem = usernameProblem(next);
        if (problem) {
            showError(usernameForm, problem);
            return;
        }
        if (next === username) {
            showError(usernameForm, "That is already your username.");
            return;
        }

        const button = usernameForm.querySelector("button[type=submit]");
        button.disabled = true;
        button.textContent = "Saving…";

        try {
            await updateOwnUsername(next);
            // Re-render so the header, this page and the dashboards all agree.
            setFlash("Username updated.");
            notifySessionChange();
        } catch (error) {
            console.error("Username change failed", error);
            showError(usernameForm, describeDataError(error));
            button.disabled = false;
            button.textContent = "Save username";
        }
    });

    // ---------------------------------------------------------------- password
    const passwordForm = root.querySelector("#password-form");

    passwordForm.addEventListener("submit", async (event) => {
        event.preventDefault();
        showError(passwordForm, "");

        const current = passwordForm.querySelector("#current-password").value;
        const next = passwordForm.querySelector("#new-password").value;
        const confirmPassword = passwordForm.querySelector("#confirm-password").value;

        if (!current) {
            showError(passwordForm, "Enter your current password.");
            return;
        }
        if (next.length < MIN_PASSWORD) {
            showError(passwordForm, `Your new password must be at least ${MIN_PASSWORD} characters.`);
            return;
        }
        if (next === current) {
            showError(passwordForm, "Your new password must be different from the current one.");
            return;
        }
        if (next !== confirmPassword) {
            showError(passwordForm, "The two new passwords do not match.");
            return;
        }

        const button = passwordForm.querySelector("button[type=submit]");
        button.disabled = true;
        button.textContent = "Changing…";

        try {
            await changePassword(current, next);
            passwordForm.reset();
            setFlash("Password changed.");
            notifySessionChange();
        } catch (error) {
            console.error("Password change failed", error);
            showError(passwordForm, authErrorMessage(error));
            button.disabled = false;
            button.textContent = "Change password";
        }
    });

    // ---------------------------------------------------------- email verifying
    const verifyCard = root.querySelector("#send-verification")?.closest(".card");
    if (verifyCard) {
        const okBox = verifyCard.querySelector(".alert.ok");
        const errorBox = verifyCard.querySelector(".alert.error");
        const sendButton = verifyCard.querySelector("#send-verification");
        const checkButton = verifyCard.querySelector("#check-verified");

        sendButton.addEventListener("click", async () => {
            okBox.classList.add("hidden");
            errorBox.classList.add("hidden");
            sendButton.disabled = true;
            sendButton.textContent = "Sending…";

            try {
                await sendEmailVerification();
                okBox.textContent = "Verification link sent. Check your inbox (and spam).";
                okBox.classList.remove("hidden");

                // Firebase throttles resends; hold the button for a moment.
                let wait = 30;
                sendButton.textContent = `Resend in ${wait}s`;
                const timer = setInterval(() => {
                    wait -= 1;
                    sendButton.textContent = wait > 0 ? `Resend in ${wait}s` : "Send verification link";
                    if (wait <= 0) {
                        clearInterval(timer);
                        sendButton.disabled = false;
                    }
                }, 1000);
            } catch (error) {
                console.error("Verification email failed", error);
                errorBox.textContent = authErrorMessage(error);
                errorBox.classList.remove("hidden");
                sendButton.disabled = false;
                sendButton.textContent = "Send verification link";
            }
        });

        checkButton.addEventListener("click", async () => {
            okBox.classList.add("hidden");
            errorBox.classList.add("hidden");
            checkButton.disabled = true;
            checkButton.textContent = "Checking…";

            try {
                const user = await refreshVerifiedState();
                if (user?.emailVerified) {
                    setFlash("Email verified.");
                    notifySessionChange();
                    return;
                }
                errorBox.textContent =
                    "Still unverified. Open the link in your inbox first, then press this again.";
                errorBox.classList.remove("hidden");
            } catch (error) {
                console.error("Verification check failed", error);
                errorBox.textContent = authErrorMessage(error);
                errorBox.classList.remove("hidden");
            } finally {
                if (document.body.contains(checkButton)) {
                    checkButton.disabled = false;
                    checkButton.textContent = "I've verified";
                }
            }
        });
    }

    // -------------------------------------------------------------- own results
    const exportButton = root.querySelector("#export-results");
    if (exportButton) {
        exportButton.addEventListener("click", async () => {
            const card = exportButton.closest(".card");
            const okBox = card.querySelector(".alert.ok");
            const errorBox = card.querySelector(".alert.error");
            okBox.classList.add("hidden");
            errorBox.classList.add("hidden");
            exportButton.disabled = true;
            exportButton.textContent = "Preparing…";

            try {
                const results =
                    role === 1
                        ? await fetchTeacherResults(session.user.uid)
                        : await fetchStudentResults(session.user.uid);

                if (results.length === 0) {
                    okBox.textContent = "No results recorded yet, so there is nothing to export.";
                    okBox.classList.remove("hidden");
                    return;
                }

                const quizzes = await fetchQuizzesById(results.map((result) => result.quizId));
                const stamp = new Date().toISOString().slice(0, 10);
                downloadText(`my-results-${stamp}.csv`, myResultsCsv({ results, quizzes }));

                okBox.textContent = `Exported ${results.length} result(s).`;
                okBox.classList.remove("hidden");
            } catch (error) {
                console.error("Result export failed", error);
                errorBox.textContent = describeDataError(error);
                errorBox.classList.remove("hidden");
            } finally {
                if (document.body.contains(exportButton)) {
                    exportButton.disabled = false;
                    exportButton.textContent = "Download my results (CSV)";
                }
            }
        });
    }

    root.querySelector("#copy-uid")?.addEventListener("click", async (event) => {
        const button = event.currentTarget;
        try {
            await navigator.clipboard.writeText(String(session.user.uid));
            button.textContent = "Copied";
            setTimeout(() => (button.textContent = "Copy"), 1500);
        } catch {
            button.textContent = "Copy failed";
            setTimeout(() => (button.textContent = "Copy"), 1500);
        }
    });
}
