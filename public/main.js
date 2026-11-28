import { initSession, onSessionChange, logout } from "./session.js";
import { startRouter, renderRoute } from "./router.js";

async function main() {
    document.getElementById("logout").addEventListener("click", () => {
        // signOut triggers onSessionChange, which the router uses to send the
        // user back to the login page.
        logout().catch((error) => console.error("Sign-out failed", error));
    });

    await initSession();
    startRouter();
    onSessionChange(() => renderRoute());
}

main().catch((error) => {
    console.error(error);
    document.getElementById("app").innerHTML =
        '<p class="alert error">Could not start the dashboard. Check the browser console for details.</p>';
});
