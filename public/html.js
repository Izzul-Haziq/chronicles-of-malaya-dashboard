/** Escape text before interpolating it into an HTML template string. */
export function escapeHtml(value) {
    return String(value ?? "").replace(
        /[&<>"']/g,
        (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]
    );
}

/**
 * Shows or hides an element using the app's `.hidden` class.
 *
 * Deliberately not the `hidden` attribute: a rule such as
 * `.btn { display: inline-flex }` overrides the browser's
 * `[hidden] { display: none }`, which is exactly how an "empty" button ends up
 * visible on the page.
 */
export function toggleHidden(element, hidden) {
    element?.classList.toggle("hidden", Boolean(hidden));
}
