// Minimal hash router: "#/path?query". Each view module exports mount(root, ctx)
// and may return a cleanup function that runs before the next view mounts.
import { session, homeRoute, ownDashboardRoute, hasUsableRole, ROLE } from "./session.js";
import { mount as mountLanding } from "./views/landing.js";
import { mount as mountLogin } from "./views/login.js";
import { mount as mountForgotPassword } from "./views/forgot-password.js";
import { mount as mountResetPassword } from "./views/reset-password.js";
import { mount as mountSignup } from "./views/signup.js";
import { mount as mountAdmin } from "./views/admin.js";
import { mount as mountCoordinator } from "./views/coordinator.js";
import { mount as mountStudentDashboard } from "./views/student-dashboard.js";
import { mount as mountTeacherDashboard } from "./views/teacher-dashboard.js";
import { mount as mountQuizEditor } from "./views/quiz-editor.js";
import { mount as mountResultReview } from "./views/result-review.js";
import { mount as mountPending } from "./views/pending.js";
import { mount as mountSettings } from "./views/settings.js";
import { mount as mountReport } from "./views/report.js";
import { mount as mountProgress } from "./views/progress.js";

const routes = {
    // The landing page is readable by everyone, signed in or not: the header
    // brand links here from every dashboard.
    "/": { mount: mountLanding, title: "Welcome", public: true, allowSignedIn: true },
    "/login": { mount: mountLogin, title: "Log in", public: true },
    "/forgot-password": { mount: mountForgotPassword, title: "Forgot password", public: true },
    "/reset-password": { mount: mountResetPassword, title: "Reset password", public: true, alwaysAccessible: true },
    // Always accessible: the flow signs the user in halfway through (account
    // creation), and a re-mount must be able to resume it.
    "/signup": { mount: mountSignup, title: "Sign up", public: true, alwaysAccessible: true },
    "/admin": { mount: mountAdmin, title: "Admin", adminOnly: true },
    "/coordinator": { mount: mountCoordinator, title: "Academic coordinator", role: ROLE.COORDINATOR },
    "/student": { mount: mountStudentDashboard, title: "Student dashboard", role: ROLE.STUDENT },
    // Teacher-only: a coordinator has the same quizzes and results, with more
    // reach, in #/coordinator. Letting them in here only ever rendered an empty
    // roster, because the page keys off their own uid.
    "/teacher": { mount: mountTeacherDashboard, title: "Teacher dashboard", role: ROLE.TEACHER },
    // ...but the editor stays open to a coordinator: that is how a submission is
    // inspected before it is approved.
    "/quiz-editor": { mount: mountQuizEditor, title: "Quiz editor", role: ROLE.TEACHER, coordinatorMayEnter: true },
    // Any signed-in user: the Firestore rules decide who may read a given result.
    "/result": { mount: mountResultReview, title: "Result review" },
    // Printable reports. Any signed-in user reaches the view, which then checks
    // that a student is printing their own report and that a class report is
    // asked for by a teacher or an admin.
    "/report/student": { mount: mountReport, title: "Student progress report" },
    "/report/quiz": { mount: mountReport, title: "Class quiz report" },
    // Story progress from the game. Any signed-in user reaches the view, which
    // then restricts a student to their own document; the Firestore rules are
    // what actually decide who may read progress/{uid}.
    "/progress": { mount: mountProgress, title: "Story progress" },
    // Account settings for every signed-in account, including pending ones.
    "/settings": { mount: mountSettings, title: "Account settings" },
    "/pending": { mount: mountPending, title: "Account pending" }
};

let started = false;
let cleanup = null;

function parseHash() {
    const raw = window.location.hash.replace(/^#/, "");
    if (!raw) return null;

    const [pathPart, queryPart = ""] = raw.split("?");
    return {
        path: pathPart.startsWith("/") ? pathPart : `/${pathPart}`,
        params: Object.fromEntries(new URLSearchParams(queryPart))
    };
}

/** Rebuilds "?a=1&b=2" from parsed params (empty when there are none). */
function querySuffix(params) {
    const search = new URLSearchParams(params ?? {});
    const query = search.toString();
    return query ? `?${query}` : "";
}

/** Firebase email links land on "/" with ?mode=resetPassword&oobCode=... */
function readResetLink() {
    const params = new URLSearchParams(window.location.search);
    const code = params.get("oobCode");
    return params.get("mode") === "resetPassword" && code ? code : null;
}

export function navigate(path, { replace = false } = {}) {
    const target = `#${path}`;
    if (window.location.hash === target) {
        renderRoute();
    } else if (replace) {
        window.location.replace(target);
    } else {
        window.location.hash = target;
    }
}

export function renderRoute() {
    if (!started || !session.ready) return;

    const parsed = parseHash();
    const path = parsed?.path;
    const route = path ? routes[path] : null;

    if (!route) {
        navigate(homeRoute(), { replace: true });
        return;
    }

    if (!route.alwaysAccessible) {
        if (route.public && session.user && !route.allowSignedIn) {
            // Already signed in: no reason to show the login/forgot forms.
            // A ?next= target from a deep link wins over the dashboard, but only
            // if it is an in-app path (the guards below vet the role).
            const next = parsed.params?.next;
            navigate(next?.startsWith("/") ? next : homeRoute(), { replace: true });
            return;
        }

        if (!route.public && !session.user) {
            // Protected page while signed out. Send them to log in with the
            // intended destination attached, so a game link like
            // #/student?quiz=<id> survives signing in instead of dumping the
            // student on their dashboard with the quiz forgotten.
            const target = `${path}${querySuffix(parsed.params)}`;
            navigate(`/login?next=${encodeURIComponent(target)}`, { replace: true });
            return;
        }

        if (route.role !== undefined && route.role !== session.role) {
            // A coordinator may still open teacher-only pages: oversight means
            // reviewing and repairing any quiz, and the rules let them.
            if (!(route.coordinatorMayEnter && session.isCoordinator)) {
                navigate(homeRoute(), { replace: true });
                return;
            }
        }

        if (route.adminOnly && !session.isAdmin) {
            navigate(homeRoute(), { replace: true });
            return;
        }
    }

    if (cleanup) {
        cleanup();
        cleanup = null;
    }

    const root = document.getElementById("app");
    root.innerHTML = "";
    cleanup = route.mount(root, { params: parsed.params, session }) ?? null;

    document.title = `${route.title} · Chronicles of Malaya`;
    updateHeader();

    // Signed-in pages reuse the landing page's game art. The landing view adds
    // `is-landing` itself and the router calls its cleanup first, so the two
    // never stack on the same page.
    document.body.classList.toggle("is-dash", Boolean(session.user) && path !== "/");
}

function updateHeader() {
    const who = document.getElementById("who");
    const logoutButton = document.getElementById("logout");
    const dashboardLink = document.getElementById("dashboard-link");
    const settingsLink = document.getElementById("settings-link");

    if (!who || !logoutButton) return;

    const name = session.profile?.Username ?? session.user?.email ?? "";
    who.textContent = session.user ? name : "";
    who.classList.toggle("hidden", !session.user);
    logoutButton.classList.toggle("hidden", !session.user);
    // The name is a label now, so settings needs a control of its own.
    settingsLink?.classList.toggle("hidden", !session.user);

    // Everyone signed in gets a way back to their own dashboard, whatever page
    // they are on — including the landing page.
    if (dashboardLink) {
        const pending = !session.user || !hasUsableRole();
        dashboardLink.href = `#${ownDashboardRoute()}`;
        dashboardLink.textContent = pending ? "Finish setup" : "Dashboard";
        dashboardLink.classList.toggle("hidden", !session.user);
    }
}

export function startRouter() {
    if (started) return;
    started = true;
    window.addEventListener("hashchange", renderRoute);

    const resetCode = readResetLink();
    if (resetCode) {
        // Strip the query so a refresh does not replay the reset link.
        window.history.replaceState(null, "", window.location.pathname);
        navigate(`/reset-password?oobCode=${encodeURIComponent(resetCode)}`, { replace: true });
        return;
    }

    if (!parseHash()) {
        navigate(homeRoute(), { replace: true });
        return;
    }

    renderRoute();
}
