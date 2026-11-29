// Real modal dialogs built on the native <dialog> element: a dimmed backdrop,
// focus trapped inside, Esc/backdrop to close, and no effect on page layout.
import { escapeHtml } from "./html.js";

/**
 * Opens a modal.
 * `actions` are buttons shown before the always-present Close button; each
 * `onClick` receives `{ dialog, close, button }`.
 */
export function openDialog({ title, bodyHtml = "", actions = [] }) {
    const dialog = document.createElement("dialog");
    dialog.className = "dialog";
    dialog.innerHTML = `
        <div class="dialog-inner">
            <h2>${escapeHtml(title)}</h2>
            <div class="dialog-body">${bodyHtml}</div>
            <div class="dialog-actions"></div>
        </div>
    `;

    const close = () => {
        if (dialog.open) dialog.close();
        dialog.remove();
    };

    const actionBar = dialog.querySelector(".dialog-actions");
    for (const action of actions) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = action.className ?? "btn";
        button.textContent = action.label;
        button.addEventListener("click", () => action.onClick?.({ dialog, close, button }));
        actionBar.appendChild(button);
    }

    const closeButton = document.createElement("button");
    closeButton.type = "button";
    closeButton.className = "btn btn-ghost";
    closeButton.textContent = "Close";
    closeButton.addEventListener("click", close);
    actionBar.appendChild(closeButton);

    // Esc fires "cancel"; the backdrop is a click on the dialog itself.
    dialog.addEventListener("cancel", (event) => {
        event.preventDefault();
        close();
    });
    dialog.addEventListener("click", (event) => {
        if (event.target === dialog) close();
    });

    document.body.appendChild(dialog);
    dialog.showModal();
    return { dialog, close };
}

// An open dialog must not follow the user to the next route.
window.addEventListener("hashchange", () => {
    document.querySelectorAll("dialog.dialog").forEach((node) => node.remove());
});
