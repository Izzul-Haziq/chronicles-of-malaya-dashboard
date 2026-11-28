import { escapeHtml } from "../html.js";
import { session, reloadProfile, ownDashboardRoute } from "../session.js";
import { createStudentProfile, describeDataError, updateOwnUsername } from "../data.js";
import { clearPendingSignup, readPendingSignup } from "./signup.js";
import { attachUsernameFeedback, cleanUsername, usernameProblem } from "../validate.js";

const state = { error: null, notice: null };

/**
 * What this account needs, given its profile:
 *   "create"  — no users/{uid} document at all
 *   "repair"  — document exists but the username is blank
 *   "pending" — Role is missing or not one of the four account types
 *   "ready"   — nothing to do here
 */
export function accountState(profile) {
    if (!profile) return "create";
    const role = typeof profile.Role === "number" ? profile.Role : null;
    const hasName = String(profile.Username ?? "").trim().length > 0;

    // Role IS the account type: 0 student, 1 teacher, 2 coordinator, 3 admin.
    // "Pending" is the absence of a usable role, not a value.
    const known = role === 0 || role === 1 || role === 2 || role === 3;
    if (!known) return "pending";
    if (!hasName) return "repair";
    return "ready";
}

export function profileFormHtml({ mode, username = "", email = "", error = "", notice = "" }) {
    const isCreate = mode === "create";

    return `
        <section class="card narrow">
            <h1>${isCreate ? "Finish creating your account" : "Add your username"}</h1>
            <p class="muted">
                ${
                    isCreate
                        ? "Your sign-in exists but your profile was never saved. Fill this in and you are done."
                        : "Your profile is missing a username, which other people use to recognise you."
                }
            </p>

            <form class="form" novalidate>
                <div class="field">
                    <label for="username">Username</label>
                    <input id="username" name="username" type="text" autocomplete="nickname"
                           minlength="3" maxlength="24" required
                           value="${escapeHtml(username)}" autofocus />
                </div>
                <div class="field">
                    <label for="email">Email</label>
                    <input id="email" name="email" type="email" value="${escapeHtml(email)}" readonly />
                </div>

                <p class="alert error${error ? "" : " hidden"}" role="alert">${escapeHtml(error)}</p>
                ${notice ? `<p class="alert ok" role="status">${escapeHtml(notice)}</p>` : ""}
                <button class="btn" type="submit">${isCreate ? "Create my profile" : "Save username"}</button>
            </form>

            <p class="muted small">
                The email and password belong to your Firebase sign-in and cannot be changed here.
            </p>
            <div class="links">
                <a href="#/login">Use a different account</a>
            </div>
        </section>
    `;
}

export function pendingNoticeHtml({ profile, reason }) {
    const role = typeof profile?.Role === "number" ? profile.Role : null;
    const detail =
        "This account has no valid role yet. An administrator has to decide whether it is a student, teacher, coordinator or admin.";

    return `
        <section class="card narrow">
            <h1>Account pending</h1>
            <p class="alert error">${escapeHtml(reason ?? detail)}</p>
            <p class="muted">Signed in as ${escapeHtml(session.user?.email ?? "unknown")}.</p>
            ${role === null ? "" : `<p class="muted small">Current role value: ${escapeHtml(String(role))}.</p>`}
            <p class="muted small">If this is unexpected, ask your administrator to check your account.</p>
            <div class="links">
                <a href="#/login">Use a different account</a>
            </div>
        </section>
    `;
}

function render() {
    const host = document.getElementById("app");
    if (!host) return;

    const profile = session.profile;
    const mode = accountState(profile);

    if (mode === "ready") {
        host.innerHTML = `
            <section class="card narrow">
                <h1>Your account is ready</h1>
                <p class="muted">There is nothing to fix here.</p>
                <div class="links"><a href="#${ownDashboardRoute()}">Go to the dashboard</a></div>
            </section>
        `;
        return;
    }

    if (mode === "pending") {
        host.innerHTML = pendingNoticeHtml({ profile });
        return;
    }

    host.innerHTML = profileFormHtml({
        mode,
        username: String(profile?.Username ?? ""),
        email: session.user?.email ?? "",
        error: state.error ?? "",
        notice: state.notice ?? ""
    });

    attachUsernameFeedback(host.querySelector("#username"));

    host.querySelector("form").addEventListener("submit", async (event) => {
        event.preventDefault();
        const form = event.target;
        const username = cleanUsername(form.username.value);

        const problem = usernameProblem(username);
        if (problem) {
            state.error = problem;
            state.notice = null;
            render();
            return;
        }

        const submit = form.querySelector("button[type=submit]");
        submit.disabled = true;
        submit.textContent = "Saving…";
        state.error = null;

        try {
            if (mode === "create") {
                await createStudentProfile({ uid: session.user.uid, username, email: session.user.email });
                state.notice = "Profile created.";
            } else {
                await updateOwnUsername(username);
                state.notice = "Username saved.";
            }

            await reloadProfile();

            if (accountState(session.profile) === "ready") {
                window.location.hash = `#${ownDashboardRoute()}`;
            } else {
                render();
            }
        } catch (error) {
            console.error("Profile repair failed", error);
            state.error =
                error?.code === "permission-denied"
                    ? "Saving was refused. If your account is pending, an administrator must approve it first."
                    : describeDataError(error);
            state.notice = null;
            render();
        }
    });
}

export function mount(root, ctx) {
    void ctx;
    state.error = null;
    state.notice = null;

    // A teacher signup is mid-flight (the verification email landed here without
    // the invite in the URL). Send the user back to it rather than letting this
    // screen create a student profile.
    const pendingSignup = !session.profile ? readPendingSignup() : null;
    if (pendingSignup?.code) {
        window.location.hash = `#/signup?invite=${encodeURIComponent(pendingSignup.code)}`;
        return;
    }

    // A real profile exists, so any remembered signup is finished or abandoned.
    if (session.profile) clearPendingSignup();

    if (!session.profile && session.profileError) {
        // The read failed for a reason other than "document missing".
        root.innerHTML = `
            <section class="card narrow">
                <h1>Account pending</h1>
                <p class="alert error">We could not load your profile. Please log out and try again.</p>
                <div class="links"><a href="#/login">Use a different account</a></div>
            </section>
        `;
        return;
    }

    render();
}
