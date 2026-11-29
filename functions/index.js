/**
 * Admin-only account management.
 *
 * The browser SDK can only edit the signed-in user's own account, so every
 * "manage someone else's login" action has to run here with the Admin SDK.
 * Admin SDK calls bypass Firestore rules — `requireAdmin()` is therefore the
 * only gate, and it must stay the first thing every request does.
 *
 * Deploy with:  firebase deploy --only functions
 * Emulate with: npm --prefix functions run serve
 */
const { onCall, HttpsError } = require("firebase-functions/v2/https");
// This subpath exports the logging functions directly (no `logger` wrapper).
const logger = require("firebase-functions/logger");
const { initializeApp } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { getFirestore } = require("firebase-admin/firestore");
const policy = require("./lib/policy");

initializeApp();

const auth = getAuth();
const db = getFirestore();

// Must match the region the client asks for in public/firebase.js.
const REGION = "asia-southeast1";

// Keeps a runaway/buggy client from scaling the bill. A school-sized project
// never needs more, and cold starts stay cheap.
const CALL_OPTIONS = {
    region: REGION,
    cors: true,
    maxInstances: 10,
    timeoutSeconds: 60
};

const AUTH_ERRORS = {
    "auth/user-not-found": ["not-found", "That login no longer exists."],
    "auth/email-already-exists": ["already-exists", "Another login already uses that email address."],
    "auth/invalid-email": ["invalid-argument", "That email address is not valid."],
    "auth/user-disabled": ["failed-precondition", "That account is disabled."],
    "auth/uid-already-exists": ["already-exists", "That account ID is already in use."]
};

function toHttps(error) {
    if (error instanceof HttpsError) return error;
    if (error instanceof policy.PolicyError) return new HttpsError(error.code, error.message);

    const mapped = AUTH_ERRORS[error?.code];
    if (mapped) return new HttpsError(mapped[0], mapped[1]);

    logger.error("adminAccounts failed", { code: error?.code, message: error?.message });
    return new HttpsError("internal", "The account operation failed. Try again in a moment.");
}

/**
 * Caller identity comes from the verified ID token (Firebase checks it before
 * the handler runs); the role comes from their own profile document.
 */
async function requireAdmin(request) {
    const uid = request.auth?.uid;
    if (!uid) throw new HttpsError("unauthenticated", "Sign in before managing accounts.");

    const snapshot = await db.doc(`users/${uid}`).get();
    const profile = snapshot.exists ? snapshot.data() : null;
    if (!policy.isAdminProfile(profile)) {
        throw new HttpsError("permission-denied", "Only administrators can manage logins.");
    }
    return { uid, profile };
}

async function getUserOrFail(uid) {
    try {
        return await auth.getUser(uid);
    } catch (error) {
        throw toHttps(error);
    }
}

/** `getAll` is batched so a large account list cannot blow the request size. */
async function profilesFor(uids) {
    const profiles = new Map();
    for (let i = 0; i < uids.length; i += 250) {
        const refs = uids.slice(i, i + 250).map((uid) => db.doc(`users/${uid}`));
        if (refs.length === 0) continue;
        const snapshots = await db.getAll(...refs);
        for (const snapshot of snapshots) {
            if (snapshot.exists) profiles.set(snapshot.id, snapshot.data());
        }
    }
    return profiles;
}

/** Uid set of every administrator, for the "leave at least one" guard. */
async function adminUids() {
    const [byRole, byFlag] = await Promise.all([
        db.collection("users").where("Role", "==", 3).get(),
        db.collection("users").where("Admin", "==", true).get()
    ]);
    const ids = new Set();
    byRole.forEach((doc) => ids.add(doc.id));
    byFlag.forEach((doc) => ids.add(doc.id));
    return ids;
}

function isoOrNull(value) {
    return typeof value === "string" && value ? value : null;
}

/**
 * One page of Authentication accounts, merged with their profile documents.
 * Auth has no server-side filter, so `query` is applied after the page is read.
 */
async function listLogins({ limit, query }) {
    let page;
    try {
        page = await auth.listUsers(policy.LIST_LIMIT_MAX);
    } catch (error) {
        throw toHttps(error);
    }

    const profiles = await profilesFor(page.users.map((user) => user.uid));
    const needle = query.toLowerCase();

    const users = page.users
        .map((user) => {
            const profile = profiles.get(user.uid) ?? null;
            return {
                uid: user.uid,
                email: user.email ?? "",
                emailVerified: Boolean(user.emailVerified),
                disabled: Boolean(user.disabled),
                displayName: user.displayName ?? "",
                providers: (user.providerData ?? []).map((entry) => entry.providerId).filter(Boolean),
                created: isoOrNull(user.metadata?.creationTime),
                lastSignIn: isoOrNull(user.metadata?.lastSignInTime),
                profile: profile && {
                    Username: profile.Username ?? "",
                    Role: typeof profile.Role === "number" ? profile.Role : null,
                    Admin: profile.Admin === true
                }
            };
        })
        .filter((row) => {
            if (!needle) return true;
            return [row.email, row.displayName, row.uid, row.profile?.Username ?? ""].some((value) =>
                String(value).toLowerCase().includes(needle)
            );
        })
        .sort((a, b) => (b.lastSignIn ?? "").localeCompare(a.lastSignIn ?? ""))
        .slice(0, limit);

    return {
        users,
        // Auth returns a page token when it holds more accounts than we asked
        // for, i.e. the list above may be incomplete.
        truncated: Boolean(page.pageToken),
        scanned: page.users.length
    };
}

/**
 * Removes the login and its profile document. Results and quizzes are left
 * alone on purpose: they belong to the academic record, not to the login.
 */
async function deleteLogin(actor, { uid }) {
    policy.assertNotSelf(actor.uid, uid);

    let record;
    try {
        record = await auth.getUser(uid);
    } catch (error) {
        throw toHttps(error);
    }

    const profileSnapshot = await db.doc(`users/${uid}`).get();
    const targetIsAdmin = policy.isAdminProfile(profileSnapshot.data());
    if (targetIsAdmin) {
        policy.assertKeepsAnAdmin({
            adminCount: (await adminUids()).size,
            targetIsAdmin,
            verb: "deleting"
        });
    }

    try {
        await auth.deleteUser(uid);
    } catch (error) {
        throw toHttps(error);
    }

    // A profile without a login can never be used again, so it goes too. If this
    // part fails the account is still gone; log it instead of reporting failure.
    try {
        await db.doc(`users/${uid}`).delete();
    } catch (error) {
        logger.warn("login deleted but profile cleanup failed", { uid, message: error?.message });
    }

    logger.info("admin deleted a login", { actor: actor.uid, target: uid });
    return { uid, email: record.email ?? "" };
}

async function setDisabled(actor, { uid, disabled }) {
    if (disabled) policy.assertNotSelf(actor.uid, uid);

    const record = await getUserOrFail(uid);

    if (disabled) {
        const profileSnapshot = await db.doc(`users/${uid}`).get();
        if (policy.isAdminProfile(profileSnapshot.data())) {
            policy.assertKeepsAnAdmin({
                adminCount: (await adminUids()).size,
                targetIsAdmin: true,
                verb: "disabling"
            });
        }
    }

    try {
        await auth.updateUser(uid, { disabled });
        // Existing refresh tokens stop working immediately; an ID token already
        // handed out still lives up to an hour, hence the note in the UI.
        if (disabled) await auth.revokeRefreshTokens(uid);
    } catch (error) {
        throw toHttps(error);
    }

    logger.info("admin changed login status", { actor: actor.uid, target: uid, disabled, email: record.email ?? "" });
    return { uid, disabled };
}

async function revokeSessions(actor, { uid }) {
    await getUserOrFail(uid);
    try {
        await auth.revokeRefreshTokens(uid);
    } catch (error) {
        throw toHttps(error);
    }
    logger.info("admin revoked sessions", { actor: actor.uid, target: uid });
    return { uid };
}

/**
 * Builds a reset link instead of sending an email: no email quota is used, and
 * the admin can hand it over through whatever channel already reaches the user.
 */
async function resetLink(actor, { uid, continueUrl }) {
    const record = await getUserOrFail(uid);
    if (!record.email) {
        throw new HttpsError(
            "failed-precondition",
            "That account has no email address, so a password reset link cannot be generated."
        );
    }

    let link;
    try {
        link = await auth.generatePasswordResetLink(record.email, { url: policy.safeContinueUrl(continueUrl) });
    } catch (error) {
        throw toHttps(error);
    }

    logger.info("admin generated a reset link", { actor: actor.uid, target: uid });
    return { uid, email: record.email, link };
}

/** Changes the address on an existing login. The new address starts unverified. */
async function updateEmail(actor, { uid, email }) {
    // Read first: `updateUser` returns the new record, so this is the only way
    // to tell the caller what the address used to be.
    const before = await getUserOrFail(uid);
    let updated;
    try {
        updated = await auth.updateUser(uid, { email, emailVerified: false });
    } catch (error) {
        throw toHttps(error);
    }

    // Keep the mirrored field on the profile document in step with Auth, since
    // the dashboards list `users/*.Email`.
    try {
        const profileRef = db.doc(`users/${uid}`);
        const snapshot = await profileRef.get();
        if (snapshot.exists) await profileRef.update({ Email: email });
    } catch (error) {
        logger.warn("login email updated but profile mirror failed", { uid, message: error?.message });
    }

    logger.info("admin changed a login email", { actor: actor.uid, target: uid });
    return { uid, email: updated.email ?? email, previous: before.email ?? "" };
}

exports.adminAccounts = onCall(CALL_OPTIONS, async (request) => {
    const actor = await requireAdmin(request);

    try {
        const input = policy.parseRequest(request.data);
        switch (input.action) {
            case "list":
                return await listLogins(input);
            case "delete":
                return await deleteLogin(actor, input);
            case "setDisabled":
                return await setDisabled(actor, input);
            case "revokeSessions":
                return await revokeSessions(actor, input);
            case "resetLink":
                return await resetLink(actor, input);
            case "updateEmail":
                return await updateEmail(actor, input);
            default:
                throw new HttpsError("invalid-argument", "Unknown account action.");
        }
    } catch (error) {
        throw toHttps(error);
    }
});
