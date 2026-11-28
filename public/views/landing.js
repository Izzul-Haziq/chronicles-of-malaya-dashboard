import { ownDashboardRoute, ROLE } from "../session.js";

export function mount(root, ctx) {
    const { session } = ctx;
    const signedIn = Boolean(session.user);
    const pending =
        signedIn && session.role !== ROLE.STUDENT && session.role !== ROLE.TEACHER;
    const dashboardHref = `#${ownDashboardRoute()}`;

    const actions = signedIn
        ? `<a class="btn" href="${dashboardHref}">${pending ? "Finish setup" : "Go to dashboard"}</a>`
        : `<a class="btn" href="#/login">Log in</a>
           <a class="btn btn-ghost" href="#/signup">Sign up</a>`;

    const signupNote = signedIn
        ? ""
        : `<p class="muted small">
               New students can create an account here. Teachers join with an invite link
               from an administrator.
           </p>`;

    root.innerHTML = `
        <div class="landing">
            <section class="hero">
                <p class="eyebrow">Educational history game · Malaysia</p>
                <img class="hero-logo" src="./assets/logo.png" alt="Chronicles of Malaya" width="2025" height="512" />

                <p class="lede">
                    Teachers build quizzes, students play them in the game, and every score lands
                    back here. This dashboard is the companion to the Chronicles of Malaya mobile game.
                </p>

                <div class="hero-actions">
                    ${actions}
                </div>
                ${signupNote}
            </section>

            <section class="card landing-panel">
                <h2>How it works</h2>
                <ol class="steps">
                    <li><strong>Teachers</strong> create a quiz — in the game or here in the editor — and share their class code.</li>
                    <li><strong>Students</strong> join the class with that 7-character code, then play the quiz in the game.</li>
                    <li><strong>Results</strong> appear on both dashboards, with a review of every question that was missed.</li>
                </ol>
            </section>

            <section class="feature-grid">
                <article class="card feature landing-panel">
                    <h3>For teachers</h3>
                    <p>Write quizzes, track your roster, and see how the class is doing — with a review of each attempt.</p>
                </article>
                <article class="card feature landing-panel">
                    <h3>For students</h3>
                    <p>Join a class with a code, check your scores, and see exactly which questions to revise.</p>
                </article>
                <article class="card feature landing-panel">
                    <h3>One shared account</h3>
                    <p>Sign in with the same email and password as the game. No extra setup, nothing to install.</p>
                </article>
            </section>
        </div>
    `;

    // The blurred game art lives on <body> so it covers the whole viewport like the
    // game's own menu background, and is removed again on the next route.
    document.body.classList.add("is-landing");
    return () => document.body.classList.remove("is-landing");
}
