// Bottom-right, self-dismissing messages.
//
// These replace the "notice" banners that used to be pinned above the page
// content: feedback should not push the layout around or need a refresh.
const HOST_ID = "toast-host";
const MAX_VISIBLE = 3;

const DEFAULT_TIMEOUT = { ok: 4000, error: 8000 };

function host() {
    let node = document.getElementById(HOST_ID);
    if (!node) {
        node = document.createElement("div");
        node.id = HOST_ID;
        node.className = "toast-host";
        node.setAttribute("aria-live", "polite");
        document.body.appendChild(node);
    }
    return node;
}

/**
 * Shows a message in the bottom-right corner and fades it out.
 * `type: "error"` uses the alert role and stays up twice as long.
 */
export function showToast(message, { type = "ok", timeout } = {}) {
    const text = String(message ?? "").trim();
    if (!text) return () => {};

    const stack = host();
    const toast = document.createElement("div");
    toast.className = `toast toast-${type === "error" ? "error" : "ok"}`;
    toast.setAttribute("role", type === "error" ? "alert" : "status");
    toast.textContent = text;

    const remove = () => {
        if (!toast.isConnected) return;
        toast.classList.add("is-leaving");
        setTimeout(() => toast.remove(), 200);
    };

    toast.addEventListener("click", remove);
    stack.appendChild(toast);

    // A burst of actions should not bury the screen.
    while (stack.children.length > MAX_VISIBLE) stack.firstElementChild.remove();

    requestAnimationFrame(() => toast.classList.add("is-in"));
    setTimeout(remove, timeout ?? DEFAULT_TIMEOUT[type] ?? DEFAULT_TIMEOUT.ok);

    return remove;
}
