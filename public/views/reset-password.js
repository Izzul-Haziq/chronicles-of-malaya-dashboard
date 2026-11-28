import { auth } from "../firebase.js";
import { escapeHtml } from "../html.js";
import {
    verifyPasswordResetCode,
    confirmPasswordReset
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";

function actionError(error) {
    switch (error?.code) {
        case "auth/expired-action-code":
            return "This reset link has expired. Request a new one from the log in page.";
        case "auth/invalid-action-code":
            return "This reset link is invalid or has already been used.";
        case "auth/user-disabled":
            return "This account has been disabled.";
        case "auth/weak-password":
            return "Password should be at least 6 characters.";
        case "auth/network-request-failed":
            return "Network error. Check your connection and try again.";
        default:
            return error?.message ?? "Something went wrong. Please request a new reset link.";
    }
}

function messageCard(title, body, extra = "") {
    return `
        <section class="card narrow">
            <h1>${title}</h1>
            <p class="muted">${body}</p>
            ${extra}
            <div class="links">
                <a href="#/login">Go to log in</a>
                <a href="#/forgot-password">Request a new link</a>
            </div>
        </section>
    `;
}

export function mount(root, ctx) {
    const code = ctx?.params?.oobCode ?? "";

    if (!code) {
        root.innerHTML = messageCard(
            "Reset password",
            "This page needs a reset code from your email. Open the link in the most recent reset email, or request a new one."
        );
        return;
    }

    root.innerHTML = `
        <section class="card narrow">
            <h1>Reset password</h1>
            <p class="muted">Checking your reset link…</p>
        </section>
    `;

    let cancelled = false;

    const showError = (text) => {
        root.innerHTML = `
            <section class="card narrow">
                <h1>Reset password</h1>
                <p class="alert error">${text}</p>
                <div class="links">
                    <a href="#/login">Go to log in</a>
                    <a href="#/forgot-password">Request a new link</a>
                </div>
            </section>
        `;
    };

    const showForm = (email) => {
        root.innerHTML = `
            <section class="card narrow">
                <h1>Choose a new password</h1>
                <p class="muted">Resetting the password for <strong>${escapeHtml(email)}</strong>.</p>

                <form class="form" novalidate>
                    <div class="field">
                        <label for="password">New password</label>
                        <input id="password" name="password" type="password"
                               autocomplete="new-password" required autofocus />
                    </div>
                    <div class="field">
                        <label for="confirm">Confirm new password</label>
                        <input id="confirm" name="confirm" type="password"
                               autocomplete="new-password" required />
                    </div>

                    <p class="alert error hidden" role="alert"></p>
                    <button class="btn" type="submit">Save new password</button>
                </form>
            </section>
        `;

        const form = root.querySelector("form");
        const errorBox = root.querySelector(".alert");
        const submitButton = form.querySelector("button[type=submit]");

        form.addEventListener("submit", async (event) => {
            event.preventDefault();

            const password = form.password.value;
            const confirmation = form.confirm.value;

            if (password.length < 6) {
                errorBox.textContent = "Password should be at least 6 characters.";
                errorBox.classList.remove("hidden");
                return;
            }

            if (password !== confirmation) {
                errorBox.textContent = "The two passwords do not match.";
                errorBox.classList.remove("hidden");
                return;
            }

            errorBox.classList.add("hidden");
            submitButton.disabled = true;
            submitButton.textContent = "Saving…";

            try {
                await confirmPasswordReset(auth, code, password);
                if (cancelled) return;
                root.innerHTML = messageCard(
                    "Password updated",
                    "Your password has been changed. You can now log in with your new password."
                );
            } catch (error) {
                if (cancelled) return;
                errorBox.textContent = actionError(error);
                errorBox.classList.remove("hidden");
                submitButton.disabled = false;
                submitButton.textContent = "Save new password";
            }
        });
    };

    verifyPasswordResetCode(auth, code)
        .then((email) => {
            if (cancelled) return;
            showForm(email);
        })
        .catch((error) => {
            if (cancelled) return;
            showError(actionError(error));
        });

    return () => {
        cancelled = true;
    };
}
