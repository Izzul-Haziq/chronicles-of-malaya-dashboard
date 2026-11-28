import { auth } from "../firebase.js";
import { signInWithEmailAndPassword } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";

function signInError(error) {
    switch (error?.code) {
        case "auth/invalid-email":
            return "That email address is not valid.";
        case "auth/missing-password":
            return "Please enter your password.";
        case "auth/invalid-credential":
        case "auth/user-not-found":
        case "auth/wrong-password":
            return "Incorrect email or password.";
        case "auth/user-disabled":
            return "This account has been disabled.";
        case "auth/too-many-requests":
            return "Too many failed attempts. Please wait a moment and try again.";
        case "auth/network-request-failed":
            return "Network error. Check your connection and try again.";
        default:
            return error?.message ?? "Could not sign in. Please try again.";
    }
}

export function mount(root, ctx = {}) {
    // Set when a deep link (e.g. the game's "view results" link) bounced here.
    const next = ctx.params?.next?.startsWith("/") ? ctx.params.next : "";

    root.innerHTML = `
        <section class="card narrow">
            <h1>Log in</h1>
            <p class="muted">Sign in with the same account you use in the game.</p>
            ${next ? '<p class="muted small" id="next-hint">You will be taken back to where you were headed.</p>' : ""}

            <form class="form" novalidate>
                <div class="field">
                    <label for="email">Email</label>
                    <input id="email" name="email" type="email" autocomplete="username"
                           required autofocus />
                </div>
                <div class="field">
                    <label for="password">Password</label>
                    <input id="password" name="password" type="password"
                           autocomplete="current-password" required />
                </div>

                <p class="alert error hidden" role="alert"></p>
                <button class="btn" type="submit">Log in</button>
            </form>

            <div class="links">
                <a href="#/forgot-password">Forgot password?</a>
                <a href="#/signup${next ? `?next=${encodeURIComponent(next)}` : ""}">Create an account</a>
            </div>
            <p class="muted small invite-hint">
                Teachers: use the invite link from your administrator.
            </p>
        </section>
    `;

    const form = root.querySelector("form");
    const errorBox = root.querySelector(".alert");
    const submitButton = form.querySelector("button[type=submit]");

    form.addEventListener("submit", async (event) => {
        event.preventDefault();

        const email = form.email.value.trim();
        const password = form.password.value;

        if (!email || !password) {
            errorBox.textContent = "Enter both your email and password.";
            errorBox.classList.remove("hidden");
            return;
        }

        errorBox.classList.add("hidden");
        submitButton.disabled = true;
        submitButton.textContent = "Logging in…";

        try {
            // On success onAuthStateChanged fires and the router redirects to
            // the dashboard matching this user's Role.
            await signInWithEmailAndPassword(auth, email, password);
        } catch (error) {
            errorBox.textContent = signInError(error);
            errorBox.classList.remove("hidden");
            submitButton.disabled = false;
            submitButton.textContent = "Log in";
        }
    });
}
