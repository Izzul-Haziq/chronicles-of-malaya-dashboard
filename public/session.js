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

export const ROLE = { STUDENT: 0, TEACHER: 1, PENDING: 2 };

export const session = {
    user: null,
    profile: null,
    role: null,
    isAdmin: false,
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
            // Admin is a boolean flag, not a Role value: an admin keeps a normal
            // Role so the Godot client keeps working.
            session.isAdmin = session.profile?.Admin === true;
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
    session.isAdmin = session.profile?.Admin === true;
    return session.profile;
}

export function displayName() {
    return session.profile?.Username ?? session.user?.email ?? "";
}

/** The route a signed-in user belongs on, based on users/{uid}.Role. */
export function homeRoute() {
    if (!session.user) return "/";
    // Admin is a flag, not a Role, so check it before the Role branches. An
    // admin who is also a teacher lands on the admin page and reaches their
    // own dashboard from there.
    if (session.isAdmin) return "/admin";
    if (session.role === ROLE.TEACHER) return "/teacher";
    if (session.role === ROLE.STUDENT) return "/student";
    return "/pending";
}

/**
 * The user's *own* dashboard, ignoring the admin flag. `homeRoute()` answers
 * "where does this account belong" (an admin belongs in /admin); the header
 * button and the landing page need the other question, so an admin who is also
 * a teacher still has a one-click way back to their quizzes.
 */
export function ownDashboardRoute() {
    if (!session.user) return "/";
    if (session.role === ROLE.TEACHER) return "/teacher";
    if (session.role === ROLE.STUDENT) return "/student";
    return "/pending";
}
