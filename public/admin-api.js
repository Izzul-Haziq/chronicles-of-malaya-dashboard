// Admin-only account management (Firebase Authentication).
//
// The browser SDK can only change the signed-in user's own account, so these
// calls are handled by the `adminAccounts` Cloud Function, which runs with the
// Admin SDK. All authorisation happens there; this module is only the transport.
import { functions } from "./firebase.js";
import { httpsCallable } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-functions.js";

const callAdminAccounts = httpsCallable(functions, "adminAccounts", { timeout: 30000 });

const DEPLOY_HINT =
    "The account service is not answering. If you just added it, deploy it with `firebase deploy --only functions`.";

/** Maps a callable failure to something an admin can act on. */
export function describeAdminError(error) {
    const message = String(error?.message ?? "");
    switch (error?.code) {
        case "functions/unauthenticated":
            return "Your session expired. Sign in again.";
        case "functions/permission-denied":
            return "Only administrators can manage logins.";
        case "functions/invalid-argument":
        case "functions/failed-precondition":
        case "functions/already-exists":
            return message || "That change was rejected.";
        case "functions/not-found":
            return /does not exist|not found/i.test(message) && !/login no longer exists/i.test(message)
                ? DEPLOY_HINT
                : message || "That login no longer exists.";
        case "functions/unavailable":
            return "Can't reach the account service. Check your connection and try again.";
        case "functions/deadline-exceeded":
            return "The account service took too long. Try again.";
        case "functions/internal":
            return DEPLOY_HINT;
        default:
            return message || "Something went wrong while managing the account.";
    }
}

async function call(payload) {
    const { data } = await callAdminAccounts(payload);
    return data ?? {};
}

/** All Authentication accounts, merged with their `users/{uid}` profile. */
export function fetchLogins({ query = "", limit } = {}) {
    return call({ action: "list", query, limit });
}

/** Deletes the login and its profile document. */
export function removeLogin(uid) {
    return call({ action: "delete", uid });
}

export function setLoginDisabled(uid, disabled) {
    return call({ action: "setDisabled", uid, disabled });
}

/** Signs the account out everywhere without touching its password. */
export function revokeLoginSessions(uid) {
    return call({ action: "revokeSessions", uid });
}

/** Single-use password-reset link; nothing is emailed. */
export function createResetLink(uid, continueUrl) {
    return call({ action: "resetLink", uid, continueUrl });
}

/** Changes the address on the login; the new address starts unverified. */
export function changeLoginEmail(uid, email) {
    return call({ action: "updateEmail", uid, email });
}
