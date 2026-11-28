import { auth } from "../firebase.js";
import { sendPasswordResetEmail } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";

function sendError(error) {
    switch (error?.code) {
        case "auth/invalid-email":
            return "That email address is not valid.";
        case "auth/user-not-found":
            return "No account uses that email address.";
        case "auth/too-many-requests":
            return "Too many reset emails requested. Please wait a while and try again.";
        case "auth/network-request-failed":
            return "Network error. Check your connection and try again.";
        default:
            return error?.message ?? "Could not send the reset email. Please try again.";
    }
}

export function mount(root) {
    root.innerHTML = `
        <section class="card narrow">
            <h1>Forgot password</h1>
            <p class="muted">We will email you a link to choose a new password.</p>

            <form class="form" novalidate>
                <div class="field">
                    <label for="email">Email</label>
                    <input id="email" name="email" type="email" autocomplete="username"
                           required autofocus />
                </div>

                <p class="alert error hidden" role="alert"></p>
                <p class="alert ok hidden" role="status"></p>
                <button class="btn" type="submit">Send reset link</button>
            </form>

            <div class="links">
                <a href="#/login">Back to log in</a>
            </div>
        </section>
    `;

    const form = root.querySelector("form");
    const errorBox = root.querySelector(".alert.error");
    const okBox = root.querySelector(".alert.ok");
    const submitButton = form.querySelector("button[type=submit]");

    form.addEventListener("submit", async (event) => {
        event.preventDefault();

        const email = form.email.value.trim();
        if (!email) {
            errorBox.textContent = "Enter your email address.";
            errorBox.classList.remove("hidden");
            return;
        }

        errorBox.classList.add("hidden");
        okBox.classList.add("hidden");
        submitButton.disabled = true;
        submitButton.textContent = "Sending…";

        try {
            // The continue URL must be on an authorised domain; our own origin
            // always is, and it sends the user back here after a reset.
            await sendPasswordResetEmail(auth, email, { url: `${window.location.origin}/` });
            okBox.textContent =
                `A reset link has been sent to ${email}. It opens a Firebase-hosted page where you ` +
                "set a new password, then returns you here. Check your inbox and spam folder.";
            okBox.classList.remove("hidden");
            form.reset();
        } catch (error) {
            errorBox.textContent = sendError(error);
            errorBox.classList.remove("hidden");
        } finally {
            submitButton.disabled = false;
            submitButton.textContent = "Send reset link";
        }
    });
}
