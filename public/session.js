// Tracks the signed-in Firebase user plus their Firestore profile (users/{uid}).
import { auth, db } from "./firebase.js";
import {
    onAuthStateChanged,
    signOut,
    EmailAuthProvider,
    reauthenticateWithCredential,
    updatePassword,
    sendEmailVerification
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";
import { doc, getDoc } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

// Role IS the account type: 0 student, 1 teacher, 2 academic coordinator,
// 3 admin. Anything else (missing/unknown) is "no usable role" → pending.
export const ROLE = { STUDENT: 0, TEACHER: 1, COORDINATOR: 2, ADMIN: 3 };

export const session = {
    user: null,
    profile: null,
    role: null,
    isAdmin: false,
    isCoordinator: false,
    ready: false,
    profileError: null
};

const listeners = new Set();

/** Subscribe to sign-in/sign-out/profile changes. Returns an unsubscribe function. */
export function onSessionChange(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

function emit() {
    for (const listener of listeners) listener(session);
}

/**
 * Derives the role flags from the freshly read profile.
 *
 * The legacy `Admin: true` flag is still honoured so an admin keeps working if
 * they sign in between the rules deploy and the data migration; the rules accept
 * the same two forms. Phase 6 removes the flag and this branch together.
 */
function applyRole() {
    session.isCoordinator = session.role === ROLE.COORDINATOR;
    session.isAdmin = session.role === ROLE.ADMIN || session.profile?.Admin === true;
}

async function fetchProfile(uid) {
    try {
        const snapshot = await getDoc(doc(db, "users", uid));
        return snapshot.exists() ? snapshot.data() : null;
    } catch (error) {
        session.profileError = error;
        console.error(`Could not load users/${uid}`, error);
        return null;
    }
}

/** Resolves once the first auth state (and its profile) has loaded. */
export function initSession() {
    return new Promise((resolve) => {
        let settled = false;
        onAuthStateChanged(auth, async (user) => {
            session.user = user;
            session.profileError = null;
            session.profile = user ? await fetchProfile(user.uid) : null;
            session.role =
                session.profile && typeof session.profile.Role === "number" ? session.profile.Role : null;
            applyRole();
            session.ready = true;
            emit();
            if (!settled) {
                settled = true;
                resolve(session);
            }
        });
    });
}

export function logout() {
    return signOut(auth);
}

/** Tells listeners (the router re-renders) that session state changed. */
export function notifySessionChange() {
    emit();
}

/**
 * Changes the signed-in account's password.
 *
 * The current password is required on purpose: Firebase refuses an old session
 * with `auth/requires-recent-login`, and re-authenticating is also what stops a
 * forgotten open tab from being used to lock the real owner out.
 */
export async function changePassword(currentPassword, newPassword) {
    const user = auth.currentUser;
    if (!user?.email) throw new Error("no-email-account");

    const credential = EmailAuthProvider.credential(user.email, currentPassword);
    await reauthenticateWithCredential(user, credential);
    await updatePassword(user, newPassword);
}

/** Sends the verification link to the signed-in account's address. */
export async function sendVerificationEmail() {
    const user = auth.currentUser;
    if (!user?.email) throw new Error("no-email-account");
    await sendEmailVerification(user);
}

/**
 * Re-reads the Auth user after the verification link was clicked.
 *
 * `getIdToken(true)` matters: the security rules read the `email_verified`
 * claim, which keeps saying false in the cached token until it is forced to
 * refresh. Does not notify listeners — the caller decides whether to re-render.
 */
export async function refreshVerifiedState() {
    const user = auth.currentUser;
    if (!user) return null;

    await user.reload();
    await user.getIdToken(true);
    session.user = auth.currentUser;
    return session.user;
}

/** Re-reads users/{uid} without notifying listeners (no re-render of the current view). */
export async function reloadProfile() {
    if (!session.user) return null;
    session.profile = await fetchProfile(session.user.uid);
    session.role =
        session.profile && typeof session.profile.Role === "number" ? session.profile.Role : null;
    applyRole();
    return session.profile;
}

export function displayName() {
    return session.profile?.Username ?? session.user?.email ?? "";
}

/** The route a signed-in user belongs on, based on users/{uid}.Role. */
export function homeRoute() {
    if (!session.user) return "/";
    if (session.isAdmin) return "/admin";
    if (session.isCoordinator) return "/coordinator";
    if (session.role === ROLE.TEACHER) return "/teacher";
    if (session.role === ROLE.STUDENT) return "/student";
    return "/pending";
}

/**
 * The user's own dashboard. With four distinct account types this is always the
 * same place as `homeRoute()` — kept as a named alias so callers read clearly.
 */
export function ownDashboardRoute() {
    return homeRoute();
}

/** True when the profile carries one of the four real account types. */
export function hasUsableRole() {
    return (
        session.role === ROLE.STUDENT ||
        session.role === ROLE.TEACHER ||
        session.role === ROLE.COORDINATOR ||
        session.role === ROLE.ADMIN
    );
}

/**
 * Accounts that oversee every other account. Admin and coordinator can both read
 * all users, results and progress; they differ only in what they may write.
 */
export function canSeeEveryone(s = session) {
    return Boolean(s.isAdmin || s.isCoordinator);
}
