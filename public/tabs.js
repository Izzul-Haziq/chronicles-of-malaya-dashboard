// Remembers which tab a page was last on, so coming back from a detail page (or
// refreshing) returns to where you were instead of the first tab.
//
// Keyed per page, in sessionStorage: it survives a reload and in-page navigation,
// and is gone when the browser tab closes.

const PREFIX = "com.tab.";

export function rememberTab(page, tab) {
    try {
        sessionStorage.setItem(PREFIX + page, String(tab ?? ""));
    } catch {
        // Storage can be unavailable; losing the memory is harmless.
    }
}

/** The remembered tab, else `fallback`. `param` (a ?tab= value) wins when given. */
export function restoreTab(page, fallback, param = "") {
    if (param) return String(param);
    try {
        return sessionStorage.getItem(PREFIX + page) || fallback;
    } catch {
        return fallback;
    }
}

/**
 * Rewrites the hash so the URL describes what is actually on screen.
 *
 * Uses `replaceState`, not `location.hash`: assigning the hash fires `hashchange`
 * and the router would re-mount the view (losing state and re-fetching). Empty
 * values are dropped, so leaving Results removes its `?quiz=` filter and a refresh
 * no longer resurrects it.
 */
export function syncPageUrl(path, params = {}) {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
        if (value === "" || value === null || value === undefined) continue;
        search.set(key, String(value));
    }

    const query = search.toString();
    const target = `#${path}${query ? `?${query}` : ""}`;
    if (window.location.hash === target) return;

    window.history.replaceState(null, "", target);
}
