// Pure validation/policy helpers for the adminAccounts callable.
// No Firebase imports here so this module can be unit-tested with node --test.

/** Errors that already know their gRPC status code. */
class PolicyError extends Error {
    constructor(message, code = "failed-precondition") {
        super(message);
        this.name = "PolicyError";
        this.code = code;
    }
}

const ACTIONS = new Set(["list", "delete", "setDisabled", "revokeSessions", "resetLink", "updateEmail"]);

const LIST_LIMIT_DEFAULT = 500;
const LIST_LIMIT_MAX = 1000;

const DEFAULT_CONTINUE_URL = "https://chronicles-of-malaya.web.app/";

// Where a password-reset link may land after the user sets a new password.
// Keeping this list short stops an admin typo (or a stolen admin session) from
// turning a reset link into a redirect to an arbitrary site.
const ALLOWED_ORIGINS = [
    "https://chronicles-of-malaya.web.app",
    "https://chronicles-of-malaya.firebaseapp.com",
    "http://localhost:5000",
    "http://127.0.0.1:5000"
];

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * The two ways this project marks an administrator. `Admin` is the legacy
 * boolean still on some documents; `Role: 3` is the current one.
 */
function isAdminProfile(profile) {
    return profile?.Role === 3 || profile?.Admin === true;
}

function requireUid(value) {
    if (typeof value !== "string") throw new PolicyError("A target account is required.", "invalid-argument");
    const uid = value.trim();
    if (!uid || uid.length > 128 || /\s/.test(uid)) {
        throw new PolicyError("That account ID is not valid.", "invalid-argument");
    }
    return uid;
}

function requireEmail(value) {
    if (typeof value !== "string") throw new PolicyError("An email address is required.", "invalid-argument");
    // Auth treats addresses case-insensitively and the app stores them lowercased.
    const email = value.trim().toLowerCase();
    if (!EMAIL_PATTERN.test(email) || email.length > 254) {
        throw new PolicyError("That email address is not valid.", "invalid-argument");
    }
    return email;
}

function requireBoolean(value, field) {
    if (typeof value !== "boolean") throw new PolicyError(`"${field}" must be true or false.`, "invalid-argument");
    return value;
}

function cleanQuery(value) {
    if (value == null) return "";
    if (typeof value !== "string") throw new PolicyError("The search text must be a string.", "invalid-argument");
    return value.trim().slice(0, 120);
}

function cleanLimit(value) {
    const limit = Number(value);
    if (!Number.isFinite(limit) || limit <= 0) return LIST_LIMIT_DEFAULT;
    return Math.min(Math.floor(limit), LIST_LIMIT_MAX);
}

/** Validates the callable payload and normalises the fields it uses. */
function parseRequest(data) {
    const action = data?.action;
    if (typeof action !== "string" || !ACTIONS.has(action)) {
        throw new PolicyError("Unknown account action.", "invalid-argument");
    }

    switch (action) {
        case "list":
            return { action, limit: cleanLimit(data.limit), query: cleanQuery(data.query) };
        case "delete":
            return { action, uid: requireUid(data.uid) };
        case "setDisabled":
            return { action, uid: requireUid(data.uid), disabled: requireBoolean(data.disabled, "disabled") };
        case "revokeSessions":
            return { action, uid: requireUid(data.uid) };
        case "resetLink":
            return { action, uid: requireUid(data.uid), continueUrl: data.continueUrl };
        case "updateEmail":
            return { action, uid: requireUid(data.uid), email: requireEmail(data.email) };
        default:
            throw new PolicyError("Unknown account action.", "invalid-argument");
    }
}

/** An admin must not disable or delete the account they are signed in with. */
function assertNotSelf(actorUid, targetUid) {
    if (actorUid === targetUid) {
        throw new PolicyError("You cannot disable or delete the account you are signed in with.");
    }
}

/**
 * Rules cannot count documents, and this function bypasses rules entirely, so
 * "always leave one admin" has to be enforced here.
 */
function assertKeepsAnAdmin({ adminCount, targetIsAdmin, verb }) {
    if (!targetIsAdmin) return;
    if (adminCount > 1) return;
    throw new PolicyError(
        `This is the only admin account — ${verb} it would lock everyone out of account management. ` +
            "Promote another admin first."
    );
}

/** Falls back to the production origin unless the caller sends an allowed one. */
function safeContinueUrl(value) {
    if (typeof value !== "string" || !value) return DEFAULT_CONTINUE_URL;
    let url;
    try {
        url = new URL(value);
    } catch {
        return DEFAULT_CONTINUE_URL;
    }
    if (!ALLOWED_ORIGINS.includes(url.origin)) return DEFAULT_CONTINUE_URL;
    return `${url.origin}/`;
}

module.exports = {
    ALLOWED_ORIGINS,
    DEFAULT_CONTINUE_URL,
    LIST_LIMIT_DEFAULT,
    LIST_LIMIT_MAX,
    PolicyError,
    assertKeepsAnAdmin,
    assertNotSelf,
    isAdminProfile,
    parseRequest,
    safeContinueUrl
};
