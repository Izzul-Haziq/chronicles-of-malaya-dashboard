// Shared username rules, in one place so the signup form, the pending "repair"
// form and the admin editor cannot drift apart.
//
// Allowed: ASCII letters, digits, and single spaces between words ("Nur Aisyah").
// Rejected: emoji, punctuation, symbols, underscores, hyphens, double spaces.
// The same pattern is enforced in firestore.rules, so the game cannot write an
// exotic or blank username either.
//
// Deliberately NOT rewritten as the user types: silently turning "O'Brien" into
// "OBrien" or dropping an emoji would register people under a name they never
// typed, without telling them. The field accepts the text and the form rejects
// it with a clear message.

export const USERNAME_MIN = 3;
export const USERNAME_MAX = 24;

/** Full-match pattern; mirrors firestore.rules. */
export const USERNAME_PATTERN = /^[A-Za-z0-9]+(?: [A-Za-z0-9]+)*$/;

export function cleanUsername(value) {
    return String(value ?? "").trim();
}

/** Returns an error message, or null when the username is acceptable. */
export function usernameProblem(value) {
    const username = cleanUsername(value);

    if (username === "") return "Enter a username.";
    if (username.length < USERNAME_MIN) return `Username must be at least ${USERNAME_MIN} characters.`;
    if (username.length > USERNAME_MAX) return `Username must be ${USERNAME_MAX} characters or fewer.`;
    if (!USERNAME_PATTERN.test(username)) {
        return "Username can only contain letters, numbers and single spaces — no symbols, emoji or punctuation.";
    }

    return null;
}

/**
 * Live feedback only: outlines the field while it contains characters that would
 * be rejected, without changing what the user typed.
 */
export function attachUsernameFeedback(input) {
    if (!input) return;

    const update = () => {
        const value = cleanUsername(input.value);
        const invalid = value !== "" && usernameProblem(value) !== null;
        input.classList.toggle("is-invalid", invalid);
        input.setAttribute("aria-invalid", invalid ? "true" : "false");
    };

    input.addEventListener("input", update);
    update();
}
