import { auth } from "../firebase.js";
import { escapeHtml } from "../html.js";
import { setFlash } from "../flash.js";
import { homeRoute, session, reloadProfile } from "../session.js";
import {
    ClassCodeError,
    createStudentProfile,
    describeDataError,
    fetchInvite,
    inviteStatus,
    joinClassByCode,
    redeemTeacherInvite
} from "../data.js";
import {
    USERNAME_MAX,
    USERNAME_MIN,
    attachUsernameFeedback,
    cleanUsername,
    usernameProblem
} from "../validate.js";
import {
    createUserWithEmailAndPassword,
    sendEmailVerification,
    signOut
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";

/**
 * Flow state lives at module scope on purpose: creating the Auth account fires
 * onAuthStateChanged, which makes the router re-mount this view. Keeping the
 * step here means a re-mount resumes instead of wiping the form.
 */
const flow = {
    code: "",
    uid: null,
    mode: "", // "teacher" (invite) | "student" (no invite)
    invite: null,
    // loading | invalid | form | verify | finish | saving | done
    // student-form | student-saving | student-done
    step: "loading",
    reason: "",
    error: "",
    notice: "",
    warning: "",
    username: "",
    email: ""
};

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Where to go once this page is done: a ?next= deep link carried from /login,
// else the account's own dashboard.
let nextTarget = "";

function goTo(fallback) {
    window.location.hash = `#${nextTarget || fallback}`;
}

// The email-verification link opens a NEW page, which loses all module state and
// has no invite in the URL. Remember the in-progress signup so it can resume
// instead of falling through to the student "create profile" screen.
const PENDING_KEY = "com.pendingTeacherSignup";
const PENDING_TTL_MS = 3 * 60 * 60 * 1000;

export function savePendingSignup({ code, username, email }) {
    try {
        localStorage.setItem(PENDING_KEY, JSON.stringify({ code, username, email, at: Date.now() }));
    } catch {
        // Storage can be blocked (private mode); the flow still works in one tab.
    }
}

export function readPendingSignup() {
    try {
        const raw = localStorage.getItem(PENDING_KEY);
        if (!raw) return null;

        const data = JSON.parse(raw);
        if (!data?.code || Date.now() - Number(data.at ?? 0) > PENDING_TTL_MS) {
            localStorage.removeItem(PENDING_KEY);
            return null;
        }
        return data;
    } catch {
        return null;
    }
}

export function clearPendingSignup() {
    try {
        localStorage.removeItem(PENDING_KEY);
    } catch {
        // ignore
    }
}

function resetFlow({ code, mode, keepUsername = false }) {    Object.assign(flow, {
        code,
        mode,
        uid: flow.uid,
        invite: null,
        step: mode === "student" ? "student-form" : "loading",
        reason: "",
        error: "",
        notice: "",
        warning: "",
        username: keepUsername ? flow.username : "",
        email: keepUsername ? flow.email : ""
    });
}

function card(title, body, links = "") {
    return `
        <section class="card narrow">
            <h1>${escapeHtml(title)}</h1>
            ${body}
            ${links}
        </section>
    `;
}

function links(...items) {
    return `<div class="links">${items
        .map(([label, href]) => `<a href="${href}">${escapeHtml(label)}</a>`)
        .join("")}</div>`;
}

function signupError(error) {
    switch (error?.code) {
        case "auth/email-already-in-use":
            return "That email already has an account. Log in instead, or ask your admin for help.";
        case "auth/invalid-email":
            return "That email address is not valid.";
        case "auth/weak-password":
            return "Password should be at least 6 characters.";
        case "auth/operation-not-allowed":
            return "Email/password sign-in is disabled for this project.";
        case "auth/too-many-requests":
            return "Too many attempts. Please wait a moment and try again.";
        case "auth/network-request-failed":
            return "Network error. Check your connection and try again.";
        default:
            return error?.message ?? "Something went wrong. Please try again.";
    }
}

export function mount(root, ctx) {
    let code = String(ctx.params?.invite ?? "").trim().toUpperCase();
    const uid = session.user?.uid ?? null;

    // A deep link that bounced through /login (the game's "view results" link)
    // is carried here so finishing signup still lands on it.
    nextTarget = ctx.params?.next?.startsWith("/") ? ctx.params.next : "";

    // Signed in without a profile and no code in the URL: this is the page the
    // verification email lands on. Recover the invite from the remembered signup
    // so we redeem it instead of creating a student profile.
    if (!code && uid && !session.profile) {
        const pending = readPendingSignup();
        if (pending?.code) code = String(pending.code).toUpperCase();
    }

    const mode = code ? "teacher" : "student";

    if (mode === "student") {
        // Already registered: nothing to do on a signup page.
        if (session.profile) {
            window.location.hash = `#${nextTarget || homeRoute()}`;
            return;
        }

        // Once a student signup is under way, a re-mount (the Auth listener fires
        // as soon as the account exists) must not wipe the form or the progress.
        const continuing = flow.mode === "student" && uid !== null;
        if (!continuing) resetFlow({ code: "", mode: "student" });

        flow.uid = uid;
        render();
        return;
    }

    // Teacher mode (invite present).
    const continuingTeacher = flow.mode === "teacher" && flow.code === code;
    if (!continuingTeacher || uid !== flow.uid) {
        resetFlow({ code, mode: "teacher", keepUsername: flow.code === code });
    }
    flow.uid = uid;

    // Restore the chosen username/email so the user is not asked twice.
    const pending = readPendingSignup();
    if (pending?.code === flow.code) {
        flow.username = flow.username || pending.username || "";
        flow.email = flow.email || pending.email || "";
    }

    render();
    if (flow.step === "loading") loadInvite();
}

function render() {
    const host = document.getElementById("app");
    if (!host) return;

    switch (flow.step) {
        case "loading":
            host.innerHTML = card("Teacher signup", '<p class="muted">Checking your invite…</p>');
            return;

        case "invalid":
            host.innerHTML = card(
                "Invite not valid",
                `<p class="alert error">${escapeHtml(flow.reason)}</p>
                 <p class="muted">Teacher accounts can only be created with a working invite link from an administrator.</p>`,
                links(["Back to log in", "#/login"], ["Forgot password?", "#/forgot-password"])
            );
            return;

        case "form":
            host.innerHTML = renderForm();
            bindForm(host);
            return;

        case "verify":
            host.innerHTML = renderVerify();
            bindVerify(host);
            return;

        case "finish":
            host.innerHTML = renderFinish();
            bindFinish(host);
            return;

        case "saving":
            host.innerHTML = card("Setting up your account", '<p class="muted">Saving your teacher profile…</p>');
            return;

        case "done":
            host.innerHTML = card(
                "You're a teacher",
                '<p class="alert ok">Your account is ready.</p>',
                links(["Open teacher dashboard", "#/teacher"])
            );
            return;

        case "student-form":
            host.innerHTML = renderStudentFormHtml({
                username: flow.username,
                email: flow.email,
                error: flow.error,
                warning: flow.warning
            });
            bindStudentForm(host);
            return;

        case "student-saving":
            host.innerHTML = card("Creating your account", '<p class="muted">Just a moment…</p>');
            return;

        case "student-done":
            host.innerHTML = card(
                "You're all set",
                '<p class="alert ok">Your student account is ready.</p>',
                links(["Open student dashboard", "#/student"])
            );
            return;

        default:
            host.innerHTML = card("Sign up", '<p class="alert error">Unknown state.</p>');
    }
}

function renderForm() {
    return renderFormHtml({
        code: flow.code,
        invite: flow.invite ?? {},
        username: flow.username,        email: flow.email
    });
}

/** Pure renderer, exported so the layout can be checked with mock data. */
export function renderFormHtml({ code, invite, username = "", email = "" }) {
    const locked = Boolean(invite?.email);
    const note = invite?.note
        ? `<p class="muted small">Note from your admin: ${escapeHtml(invite.note)}</p>`
        : "";
    const emailHint = locked
        ? `<p class="muted small">This invite is locked to <strong>${escapeHtml(invite.email)}</strong>.</p>`
        : "";

    return `
        <section class="card narrow">
            <h1>Create a teacher account</h1>
            <p class="muted">Invite code <strong>${escapeHtml(code)}</strong>.</p>
            ${note}
            ${emailHint}

            <form class="form" novalidate>
                <div class="field">
                    <label for="username">Username</label>
                    <input id="username" name="username" type="text" autocomplete="nickname"
                           minlength="${USERNAME_MIN}" maxlength="${USERNAME_MAX}" required
                           value="${escapeHtml(username)}" />
                </div>
                <div class="field">
                    <label for="email">Email</label>
                    <input id="email" name="email" type="email" autocomplete="username" required
                           value="${escapeHtml(email || invite?.email || "")}"
                           ${locked ? "readonly" : ""} />
                </div>
                <div class="field">
                    <label for="password">Password</label>
                    <input id="password" name="password" type="password" autocomplete="new-password"
                           minlength="6" required />
                </div>
                <div class="field">
                    <label for="confirm">Confirm password</label>
                    <input id="confirm" name="confirm" type="password" autocomplete="new-password"
                           minlength="6" required />
                </div>

                <p class="alert error hidden" role="alert"></p>
                <p class="alert ok hidden" role="status"></p>
                <button class="btn" type="submit">Create account</button>
            </form>

            <p class="muted small">
                We'll email you a verification link. Teacher access is granted only after your
                email is verified.
            </p>
            ${links(["Already have an account? Log in", "#/login"])}
        </section>
    `;
}

/** Returns an error message, or null when the input is acceptable. */
export function validateSignup({ username, email, password, confirm, lockedEmail = null }) {
    const nameProblem = usernameProblem(username);
    if (nameProblem) return nameProblem;
    if (!EMAIL_PATTERN.test(email)) return "That email address is not valid.";
    if (lockedEmail && email !== lockedEmail) return `This invite is locked to ${lockedEmail}. Use that address.`;
    if (password.length < 6) return "Password should be at least 6 characters.";
    if (password !== confirm) return "The two passwords do not match.";
    return null;
}

const CLASS_CODE_PATTERN = /^[A-HJ-NP-Z2-9]{7}$/;

/** Student signup: same rules, plus an optional class code. */
export function validateStudentSignup({ username, email, password, confirm, classCode = "" }) {
    const base = validateSignup({ username, email, password, confirm });
    if (base) return base;

    const code = String(classCode ?? "").trim().toUpperCase();
    if (code !== "" && !CLASS_CODE_PATTERN.test(code)) {
        return "A class code is 7 characters (letters and numbers, no I, O, 0 or 1). Leave it blank if you don't have one.";
    }

    return null;
}

export function renderStudentFormHtml({ username = "", email = "", error = "", warning = "" }) {
    return `
        <section class="card narrow">
            <h1>Create a student account</h1>
            <p class="muted">Use this account to sign in to the game and see your results here.</p>

            <form class="form" novalidate>
                <div class="field">
                    <label for="username">Username</label>
                    <input id="username" name="username" type="text" autocomplete="nickname"
                           minlength="${USERNAME_MIN}" maxlength="${USERNAME_MAX}" required
                           value="${escapeHtml(username)}" autofocus />
                </div>
                <div class="field">
                    <label for="email">Email</label>
                    <input id="email" name="email" type="email" autocomplete="username" required
                           value="${escapeHtml(email)}" />
                </div>
                <div class="field">
                    <label for="password">Password</label>
                    <input id="password" name="password" type="password" autocomplete="new-password"
                           minlength="6" required />
                </div>
                <div class="field">
                    <label for="confirm">Confirm password</label>
                    <input id="confirm" name="confirm" type="password" autocomplete="new-password"
                           minlength="6" required />
                </div>
                <div class="field">
                    <label for="class-code">Class code <span class="muted small">(optional)</span></label>
                    <input id="class-code" name="classCode" type="text" maxlength="7" autocomplete="off"
                           spellcheck="false" placeholder="e.g. PAMDVYQ" />
                    <span class="muted small">Ask your teacher for this. You can also join later from your dashboard.</span>
                </div>

                <p class="alert error${error ? "" : " hidden"}" role="alert">${escapeHtml(error)}</p>
                ${warning ? `<p class="alert ok" role="status">${escapeHtml(warning)}</p>` : ""}
                <button class="btn" type="submit">Create account</button>
            </form>

            <p class="muted small">
                Teachers don't sign up here — they join with an invite link from an administrator.
            </p>
            ${links(["Already have an account? Log in", "#/login"])}
        </section>
    `;
}

function bindStudentForm(host) {
    const form = host.querySelector("form");
    const errorBox = form.querySelector(".alert.error");
    const submit = form.querySelector("button[type=submit]");

    attachUsernameFeedback(form.username);

    const fail = (message) => {
        errorBox.textContent = message;
        errorBox.classList.remove("hidden");
        submit.disabled = false;
        submit.textContent = "Create account";
    };

    form.addEventListener("submit", async (event) => {
        event.preventDefault();
        errorBox.classList.add("hidden");

        const username = cleanUsername(form.username.value);
        const email = form.email.value.trim().toLowerCase();
        const password = form.password.value;
        const confirm = form.confirm.value;
        const classCode = form.classCode.value.trim().toUpperCase();

        const problem = validateStudentSignup({ username, email, password, confirm, classCode });
        if (problem) return fail(problem);

        flow.username = username;
        flow.email = email;
        submit.disabled = true;
        submit.textContent = "Creating account…";

        let credential;
        try {
            credential = await createUserWithEmailAndPassword(auth, email, password);
        } catch (error) {
            console.error("Student signup failed", error);
            return fail(signupError(error));
        }

        // Auth account exists from here on. Anything that fails below leaves an
        // account without a profile, which the pending screen can repair.
        flow.step = "student-saving";
        render();

        try {
            await createStudentProfile({ uid: credential.user.uid, username, email });
        } catch (error) {
            console.error("Could not create the student profile", error);
            flow.step = "student-form";
            flow.error =
                error?.code === "permission-denied"
                    ? "Your sign-in was created but the profile was refused. Open “Account pending” from the menu to finish it."
                    : describeDataError(error);
            render();
            return;
        }

        // The account works now; a bad class code must not undo that.
        let warning = "";
        if (classCode) {
            try {
                await joinClassByCode(classCode);
            } catch (error) {
                console.warn("Could not join the class", error);
                warning =
                    error instanceof ClassCodeError
                        ? "Your account was created, but that class code was not found. Join from your dashboard once you have the right code."
                        : "Your account was created, but joining the class failed. You can join from your dashboard.";
            }
        }

        // Navigate and let the dashboard be the confirmation. Rendering a
        // "you're all set" card here would race the router: the Auth listener
        // re-reads the profile, redirects to #/student, and then this render would
        // paint over the dashboard while the hash already matched — leaving a
        // dead link.
        if (warning) setFlash(warning);
        flow.step = "student-done";
        flow.uid = credential.user.uid;
        goTo("/student");
    });
}

function bindForm(host) {
    const form = host.querySelector("form");
    const errorBox = host.querySelector(".alert.error");
    const submit = form.querySelector("button[type=submit]");

    attachUsernameFeedback(form.username);

    const fail = (message) => {
        errorBox.textContent = message;
        errorBox.classList.remove("hidden");
        submit.disabled = false;
        submit.textContent = "Create account";
    };

    form.addEventListener("submit", async (event) => {
        event.preventDefault();
        errorBox.classList.add("hidden");

        const username = cleanUsername(form.username.value);
        const email = form.email.value.trim().toLowerCase();
        const password = form.password.value;
        const confirm = form.confirm.value;
        const lockedEmail = flow.invite?.email ?? null;

        const problem = validateSignup({ username, email, password, confirm, lockedEmail });
        if (problem) return fail(problem);

        flow.username = username;
        flow.email = email;
        savePendingSignup({ code: flow.code, username, email });
        submit.disabled = true;
        submit.textContent = "Creating account…";

        try {
            const credential = await createUserWithEmailAndPassword(auth, email, password);
            await sendEmailVerification(credential.user, { url: `${window.location.origin}/` });
            flow.step = "verify";
            flow.notice = "";
            render();
        } catch (error) {
            console.error("Teacher signup failed", error);
            fail(signupError(error));
        }
    });
}

function renderVerify() {
    return `
        <section class="card narrow">
            <h1>Verify your email</h1>
            <p class="muted">
                We sent a verification link to <strong>${escapeHtml(session.user?.email ?? flow.email)}</strong>.
                Open it, then come back and continue.
            </p>

            <p class="alert error hidden" role="alert"></p>
            <p class="alert ok hidden" role="status">${escapeHtml(flow.notice)}</p>

            <div class="form">
                <button class="btn" type="button" id="verified">I've verified my email</button>
                <button class="btn btn-ghost" type="button" id="resend">Resend the email</button>
            </div>

            <p class="muted small">
                Can't find it? Check spam. The link opens a Firebase page, then returns you here.
            </p>
            ${links(["Use a different account", "#/login"])}
        </section>
    `;
}

function bindVerify(host) {
    const errorBox = host.querySelector(".alert.error");
    const okBox = host.querySelector(".alert.ok");
    const verifiedButton = host.querySelector("#verified");
    const resendButton = host.querySelector("#resend");

    const fail = (message) => {
        errorBox.textContent = message;
        errorBox.classList.remove("hidden");
        verifiedButton.disabled = false;
        verifiedButton.textContent = "I've verified my email";
    };

    verifiedButton.addEventListener("click", async () => {
        errorBox.classList.add("hidden");
        verifiedButton.disabled = true;
        verifiedButton.textContent = "Checking…";

        try {
            const user = auth.currentUser;
            if (!user) return fail("You are signed out. Open the invite link again.");

            await user.reload();
            if (!user.emailVerified) {
                return fail("Not verified yet. Open the link in your inbox, then try again.");
            }

            // Refresh the token so the email_verified claim reaches the rules.
            await user.getIdToken(true);
            flow.step = "saving";
            render();
            await completeSignup(user);
        } catch (error) {
            console.error("Verification check failed", error);
            fail(signupError(error));
        }
    });

    resendButton.addEventListener("click", async () => {
        errorBox.classList.add("hidden");
        okBox.classList.add("hidden");
        resendButton.disabled = true;

        try {
            await sendEmailVerification(auth.currentUser, { url: `${window.location.origin}/` });
            okBox.textContent = "Verification email sent again.";
            okBox.classList.remove("hidden");
        } catch (error) {
            fail(signupError(error));
        } finally {
            resendButton.disabled = false;
        }
    });
}

function renderFinish() {
    return `
        <section class="card narrow">
            <h1>Finish setting up</h1>
            <p class="muted">
                Your email <strong>${escapeHtml(session.user?.email ?? flow.email)}</strong> is verified,
                but your teacher profile has not been saved yet.
            </p>
            <p class="alert error hidden" role="alert"></p>
            <div class="form">
                <button class="btn" type="button" id="finish">Complete signup</button>
            </div>
            ${links(["Use a different account", "#/login"])}
        </section>
    `;
}

function bindFinish(host) {
    const button = host.querySelector("#finish");
    const errorBox = host.querySelector(".alert.error");

    button.addEventListener("click", async () => {
        errorBox.classList.add("hidden");
        button.disabled = true;
        button.textContent = "Saving…";
        try {
            await completeSignup(auth.currentUser);
        } catch (error) {
            console.error("Completing signup failed", error);
            errorBox.textContent = describeDataError(error);
            errorBox.classList.remove("hidden");
            button.disabled = false;
            button.textContent = "Complete signup";
        }
    });
}

async function completeSignup(user) {
    if (!user) {
        flow.step = "invalid";
        flow.reason = "You are signed out. Open the invite link again.";
        render();
        return;
    }

    // Refresh the ID token first: the `email_verified` claim is baked into the
    // token, and the one minted at signup still says false. The rules check that
    // claim, so without this the redemption is denied right after verifying.
    try {
        await user.reload();
        await user.getIdToken(true);

        if (!user.emailVerified) {
            flow.step = "verify";
            flow.notice = "";
            render();
            return;
        }
    } catch (error) {
        console.error("Could not refresh the verification state", error);
    }

    const pending = readPendingSignup();
    const username =
        flow.username ||
        (pending?.code === flow.code ? pending.username : "") ||
        session.profile?.Username ||
        guessUsername(user.email);

    try {
        await redeemTeacherInvite({
            uid: user.uid,
            code: flow.code,
            username,
            email: user.email
        });

        clearPendingSignup();
        // Same race as the student flow: navigate, don't render a card over the
        // dashboard the router has already mounted.
        flow.step = "done";
        goTo("/teacher");
    } catch (error) {
        console.error("Redeeming invite failed", error);
        flow.step = "finish";
        flow.error = describeDataError(error);
        render();

        const errorBox = document.getElementById("app")?.querySelector(".alert.error");
        if (errorBox) {
            errorBox.textContent =
                error?.code === "permission-denied"
                    ? "Could not redeem the invite. It may have expired or been used already, " +
                      "or your email verification has not reached the server yet — reload and try again."
                    : describeDataError(error);
            errorBox.classList.remove("hidden");
        }
    }
}

function guessUsername(email) {
    return String(email ?? "").split("@")[0] || "teacher";
}

async function loadInvite() {
    if (!flow.code) {
        flow.step = "invalid";
        flow.reason = "This page needs an invite code. Open the link your administrator sent you.";
        render();
        return;
    }

    // Already signed in: resume rather than asking for another account.
    if (session.user) {
        if (session.profile?.Role === 1) {
            // Nothing to render: the dashboard is already the right page.
            flow.step = "done";
            goTo("/teacher");
            return;
        }

        if (!session.profile) {
            flow.step = session.user.emailVerified ? "finish" : "verify";
            flow.email = session.user.email ?? "";
            render();
            return;
        }

        // Signed in as a student (or a pending account) holding a teacher link.
        flow.step = "invalid";
        flow.reason =
            `You're signed in as ${session.user.email ?? "another account"}, which is not a teacher account. ` +
            "Use “Log out” in the header, then open the invite link again.";
        render();
        return;
    }

    try {
        const invite = await fetchInvite(flow.code);
        flow.invite = invite;

        const status = inviteStatus(invite);
        if (status === "missing") {
            flow.step = "invalid";
            flow.reason = "No invite exists for that code.";
        } else if (status === "used") {
            flow.step = "invalid";
            flow.reason = "That invite has already been used. Ask your admin to reset it or send a new one.";
        } else if (status === "expired") {
            flow.step = "invalid";
            flow.reason = "That invite has expired. Ask your admin for a new one.";
        } else {
            flow.step = "form";
        }
    } catch (error) {
        console.error("Could not read invite", error);
        flow.step = "invalid";
        flow.reason = describeDataError(error);
    }

    render();
}

/** Signs the current user out and returns to the login page. */
export function abandonSignup() {
    return signOut(auth);
}
