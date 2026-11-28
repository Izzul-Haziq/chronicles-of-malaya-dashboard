// One-shot messages that must survive a navigation.
//
// The signup flow deliberately navigates away as soon as the account exists, so
// anything worth telling the user (e.g. "the class code wasn't found") has to be
// handed to the next page instead of rendered in a card that is about to be
// replaced.

const KEY = "com.flash";

export function setFlash(message) {
    try {
        sessionStorage.setItem(KEY, String(message ?? ""));
    } catch {
        // Storage can be unavailable; losing the message is acceptable.
    }
}

/** Reads and clears the pending message. */
export function takeFlash() {
    try {
        const message = sessionStorage.getItem(KEY);
        if (message) sessionStorage.removeItem(KEY);
        return message || "";
    } catch {
        return "";
    }
}
