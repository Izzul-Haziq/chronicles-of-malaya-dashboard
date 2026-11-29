import {
    changeLoginEmail,
    createResetLink,
    describeAdminError,
    fetchLogins,
    removeLogin,
    revokeLoginSessions,
    setLoginDisabled
} from "../admin-api.js";
import { openDialog } from "../dialog.js";
import { escapeHtml } from "../html.js";
import { showToast } from "../toast.js";
import { homeRoute } from "../session.js";
import { csvDocument, csvField } from "../csv.js";
import { rememberTab, restoreTab, syncPageUrl } from "../tabs.js";
import { attachUsernameFeedback, cleanUsername, usernameProblem } from "../validate.js";
import {
    copyText,
    createInvite,
    deleteInvite,
    deleteUserProfile,
    describeDataError,
    fetchAllUsers,
    fetchAppVersion,
    fetchDeployedVersionFile,
    fetchInvites,
    formatDateTime,
    inviteExpiryMillis,
    inviteLink,
    inviteStatus,
    quizIsOfficial,
    quizIsVisible,
    resetInvite,
    saveAppVersion,
    toMillis,
    updateUserProfile,
    validVersion
} from "../data.js";

const ROLE_LABEL = { 0: "Student", 1: "Teacher", 2: "Coordinator", 3: "Admin" };

const EXPIRY_OPTIONS = [
    { hours: 1, label: "1 hour" },
    { hours: 24, label: "24 hours" },
    { hours: 24 * 7, label: "7 days" },
    { hours: 24 * 30, label: "30 days" }
];

const STATUS_LABEL = {
    active: ["Active", "tag-taken"],
    used: ["Used", "tag-new"],
    expired: ["Expired", "tag-warn"]
};

const TABS = [
    { id: "overview", label: "Overview" },
    { id: "users", label: "Users" },
    { id: "logins", label: "Logins" },
    { id: "pending", label: "Needs attention" },
    { id: "invites", label: "Invites" },
    { id: "version", label: "App update" }
];

// ---------------------------------------------------------------------------
// Pure helpers (exported so the layout can be checked with mock data)
// ---------------------------------------------------------------------------

export function roleInfo(profile) {
    if (!profile) return { label: "No profile", cls: "tag-warn" };
    const role = typeof profile.Role === "number" ? profile.Role : null;
    if (role === 0) return { label: ROLE_LABEL[0], cls: "tag-new" };
    if (role === 1) return { label: ROLE_LABEL[1], cls: "tag-taken" };
    if (role === 2) return { label: ROLE_LABEL[2], cls: "tag-taken" };
    if (role === 3) return { label: ROLE_LABEL[3], cls: "tag-taken" };
    return { label: "No role", cls: "tag-warn" };
}

/**
 * Firebase Auth uids are 28 alphanumeric characters, while Firestore auto-ids are
 * 20 — so length is what separates a real profile from one created by hand in the
 * Console with an auto-id (which no login can ever read).
 */
export function looksLikeAuthUid(id) {
    const value = String(id ?? "");
    return /^[A-Za-z0-9]+$/.test(value) && value.length >= 24;
}

/** Accounts an admin should look at: no usable role, or missing identity fields. */
export function needsRepair(profile) {
    if (!profile) return { bad: true, reasons: ["No profile document"] };
    const reasons = [];
    const role = typeof profile.Role === "number" ? profile.Role : null;
    if (role === null) reasons.push("Role missing");
    else if (role !== 0 && role !== 1 && role !== 2 && role !== 3) {
        reasons.push(`Role is ${role} (not a known account type)`);
    }
    if (!String(profile.Username ?? "").trim()) reasons.push("Username is empty");
    if (!String(profile.Email ?? "").trim()) reasons.push("Email is empty");
    if (profile.id && !looksLikeAuthUid(profile.id)) {
        reasons.push("Document ID is not an account UID");
    }
    return { bad: reasons.length > 0, reasons };
}

function quizName(quiz) {
    const name = typeof quiz?.name === "string" ? quiz.name.trim() : "";
    return name === "" ? "(untitled)" : name;
}

/** Distinguishes a quiz with a blank name from one whose document is gone. */
function quizCell(quiz) {
    if (!quiz) return '<span class="muted">Deleted quiz</span>';
    return escapeHtml(quizName(quiz));
}

function userName(usersById, uid) {
    const name = String(usersById.get(uid)?.Username ?? "").trim();
    return name || (uid ? `${uid.slice(0, 6)}…` : "(unknown)");
}

/** A result whose student profile is gone: the ID is all that is left to show. */
function hasProfile(usersById, uid) {
    return Boolean(uid) && usersById.has(uid);
}

/**
 * Results nothing points at any more: both the student profile and the quiz are
 * gone. Safe to delete — the soft cases (deleted quiz only) stay, because they
 * are still a teacher's score history.
 */
export function orphanResults(results, quizzes, usersById) {
    const quizIds = new Set(quizzes.map((quiz) => quiz.id));
    return results.filter(
        (result) => !hasProfile(usersById, result.studentId) && !quizIds.has(result.quizId)
    );
}

function scoreText(result) {
    const score = Number(result.score);
    const total = Number(result.total);
    if (!Number.isFinite(total) || total <= 0) return Number.isFinite(score) ? String(score) : "—";
    return `${score} / ${total} (${Math.round((score / total) * 100)}%)`;
}

function stampText(value) {
    const ms = toMillis(value);
    // Build the Date ourselves: callers sometimes pass a millis-only shim.
    return ms ? formatDateTime({ toDate: () => new Date(ms) }) : "—";
}

/** Wording differs per console; the shape of the page does not. */
const OVERVIEW_COPY = {
    admin: {
        checks: "Access audit",
        hint: "Accounts, roles and invites. Quizzes and results belong to the academic coordinator.",
        shortcuts: [
            ["Needs attention", "pending"],
            ["Logins", "logins"],
            ["Invites", "invites"],
            ["App update", "version"]
        ]
    },
    coordinator: {
        checks: "Oversight checks",
        hint: "Quizzes, results and story progress across the whole school.",
        shortcuts: [
            ["Open reports", "reports"],
            ["All quizzes", "quizzes"],
            ["Results", "results"],
            ["Students", "students"]
        ]
    }
};

function statCards(stats) {
    return `
        <div class="stat-grid overview-stats">
            ${stats
                .map(([label, value, modifier = ""]) => {
                    // A date or a rate needs smaller type than a count, or it
                    // wraps and makes its tile taller than the rest of the row.
                    const classes = modifier
                        .split(/\s+/)
                        .filter(Boolean)
                        .map((name) => ` is-${name}`)
                        .join("");
                    return `
                    <div class="stat${classes}">
                        <span class="stat-value">${escapeHtml(String(value))}</span>
                        <span class="stat-label">${escapeHtml(label)}</span>
                    </div>`;
                })
                .join("")}
        </div>
    `;
}

/** Checks that link to the tab that fixes them, plus a shortcut rail on wide screens. */
function overviewPanels({ variant, checks, extra = "" }) {
    const copy = OVERVIEW_COPY[variant];
    const path = variant === "admin" ? "/admin" : "/coordinator";

    return `
        <div class="overview-split">
            <section class="check-panel">
                <div class="check-head">
                    <h3>${escapeHtml(copy.checks)}</h3>
                    <p class="muted small">${escapeHtml(copy.hint)}</p>
                </div>
                ${
                    checks.length
                        ? `<ul class="check-list">${checks
                              .map(
                                  (check) => `
                              <li class="check">
                                  <span class="check-dot" aria-hidden="true"></span>
                                  <span class="check-text">${escapeHtml(check.text)}</span>
                                  ${
                                      check.tab
                                          ? `<a class="check-action" href="#${path}?tab=${check.tab}">Review</a>`
                                          : ""
                                  }
                              </li>`
                              )
                              .join("")}</ul>`
                        : '<p class="check-empty">Nothing needs attention.</p>'
                }
                ${extra}
            </section>
            <section class="shortcut-panel">
                <h3>Shortcuts</h3>
                <div class="shortcut-links">
                    ${copy.shortcuts
                        .map(
                            ([label, tab]) =>
                                `<a class="btn btn-ghost btn-small" href="#${path}?tab=${tab}">${escapeHtml(label)}</a>`
                        )
                        .join("")}
                </div>
            </section>
        </div>
    `;
}

export function overviewHtml({ users, quizzes, results, questionCounts, usersById, openReports = null }) {
    const students = users.filter((u) => u.Role === 0);
    const teachers = users.filter((u) => u.Role === 1);
    const flagged = users.filter((u) => needsRepair(u).bad);

    const percents = results
        .map((r) => (Number(r.total) > 0 ? Number(r.score) / Number(r.total) : null))
        .filter((v) => v !== null);
    const average = percents.length
        ? Math.round((percents.reduce((a, b) => a + b, 0) / percents.length) * 100)
        : null;

    const lastAttempt = results.reduce((latest, r) => Math.max(latest, toMillis(r.submitted_at)), 0);

    const stats = [
        ["Students", students.length],
        ["Teachers", teachers.length],
        ["Quizzes", quizzes.length],
        ["Attempts", results.length],
        ["Average score", average === null ? "—" : `${average}%`],
        ["Last attempt", lastAttempt ? stampText({ toMillis: () => lastAttempt }) : "—", "text"],
        ["Needs a fix", flagged.length, flagged.length ? "warn" : ""]
    ];
    if (openReports !== null) stats.push(["Open reports", openReports, openReports ? "warn" : ""]);

    const checks = [];
    const deletedQuizResults = results.filter((r) => r.quizId && !quizzes.some((q) => q.id === r.quizId)).length;
    const noStudentResults = results.filter((r) => !hasProfile(usersById, r.studentId)).length;
    const orphaned = orphanResults(results, quizzes, usersById).length;
    const untitled = quizzes.filter((q) => quizName(q) === "(untitled)").length;
    const emptyQuizzes = quizzes.filter((q) => questionCounts.get(q.id) === 0).length;
    const unknownTeacher = quizzes.filter((q) => !usersById.has(q.teacherId)).length;
    const hiddenQuizzes = quizzes.filter((quiz) => !quizIsVisible(quiz)).length;

    if (flagged.length) checks.push({ text: `${flagged.length} account(s) need a role or username fix.`, tab: "students" });
    if (deletedQuizResults) checks.push({ text: `${deletedQuizResults} result(s) point at a deleted quiz.`, tab: "results" });
    if (noStudentResults) {
        checks.push({ text: `${noStudentResults} result(s) belong to a student whose profile no longer exists.`, tab: "results" });
    }
    if (untitled) checks.push({ text: `${untitled} quiz(zes) have no name.`, tab: "quizzes" });
    if (emptyQuizzes) checks.push({ text: `${emptyQuizzes} quiz(zes) have no questions.`, tab: "quizzes" });
    if (unknownTeacher) {
        checks.push({ text: `${unknownTeacher} quiz(zes) belong to an account that no longer exists.`, tab: "quizzes" });
    }
    if (hiddenQuizzes) checks.push({ text: `${hiddenQuizzes} quiz(zes) are hidden from students.`, tab: "quizzes" });

    const cleanup = orphaned
        ? `<p class="muted small">
               ${orphaned} result(s) lost both their student profile and their quiz — nothing can display them.
           </p>
           <button class="btn btn-ghost btn-small btn-danger" type="button" id="cleanup-orphans">
               Delete ${orphaned} orphaned result(s)
           </button>`
        : "";

    return `${statCards(stats)}${overviewPanels({ variant: "coordinator", checks, extra: cleanup })}`;
}

/**
 * Account-only overview.
 *
 * Admin is scoped to accounts, invites and the app-update document, so this
 * deliberately reports nothing about quizzes or results — those need reads the
 * rules no longer grant, and the academic coordinator owns them.
 */
export function accountsOverviewHtml({ users, invites }) {
    const flagged = users.filter((u) => needsRepair(u).bad);
    const phantomProfiles = users.filter((u) => u.id && !looksLikeAuthUid(u.id)).length;
    const byRole = (value) => users.filter((u) => u.Role === value).length;
    const admins = users.filter((u) => u.Role === 3 || u.Admin === true).length;
    const activeInvites = invites.filter((i) => inviteStatus(i) === "active").length;

    const stats = [
        ["Users", users.length],
        ["Students", byRole(0)],
        ["Teachers", byRole(1)],
        ["Coordinators", byRole(2)],
        ["Admins", admins],
        ["Active invites", activeInvites],
        ["Needs a fix", flagged.length, flagged.length ? "warn" : ""]
    ];

    const checks = [];
    if (flagged.length) checks.push({ text: `${flagged.length} account(s) need a role or username fix.`, tab: "pending" });
    if (phantomProfiles) {
        checks.push({
            text: `${phantomProfiles} profile document(s) have an ID that is not an account UID — no login can use them.`,
            tab: "users"
        });
    }
    if (admins === 0) {
        checks.push({ text: "No account is marked as an administrator.", tab: "users" });
    }

    return `${statCards(stats)}${overviewPanels({ variant: "admin", checks })}`;
}

const ROLE_OPTIONS = [
    { value: 0, label: "Student" },
    { value: 1, label: "Teacher" },
    { value: 2, label: "Coordinator" },
    { value: 3, label: "Admin" }
];

/** Inline editor row, rendered under the edited account. */
export function userEditorHtml(user) {
    // No usable Role (missing, or a value outside 0-3) selects nothing, so the
    // admin sees at a glance that this account needs a decision.
    const role = typeof user.Role === "number" ? user.Role : -1;
    const phantom = user.id && !looksLikeAuthUid(user.id);

    return `
        <tr class="editor-row">
            <td colspan="7">
                <form class="user-editor" data-edit-form="${escapeHtml(user.id)}" novalidate>
                    ${
                        phantom
                            ? `<p class="alert error">This document's ID is not an account UID, so no login reads it.
                                 A real profile must live at <code class="mono">users/&lt;auth-uid&gt;</code> —
                                 delete this document and fix the account from the user's own pending screen.</p>`
                            : ""
                    }
                    <div class="field-row">
                        <div class="field">
                            <label>Username</label>
                            <input name="username" type="text" maxlength="24"
                                   value="${escapeHtml(String(user.Username ?? "").trim())}" />
                        </div>
                        <div class="field">
                            <label>Role</label>
                            <select name="role">
                                ${role < 0 ? '<option value="" selected disabled>Needs a role</option>' : ""}
                                ${ROLE_OPTIONS.map(
                                    (option) =>
                                        `<option value="${option.value}"${
                                            role === option.value ? " selected" : ""
                                        }>${option.label}</option>`
                                ).join("")}
                            </select>
                        </div>
                    </div>
                    <p class="muted small">Firestore profile only — the account's login email and password cannot be changed here.</p>
                    <div class="form-actions">
                        <button class="btn btn-small" type="submit">Save changes</button>
                        <button class="btn btn-ghost btn-small" type="button" data-cancel-edit>Cancel</button>
                        <button class="btn btn-ghost btn-small btn-danger" type="button"
                                data-delete-profile="${escapeHtml(user.id)}">Delete profile</button>
                    </div>
                </form>
            </td>
        </tr>
    `;
}

export function usersTableHtml({ users, query = "", editingUid = null }) {
    const needle = query.trim().toLowerCase();
    const filtered = users.filter((user) => {
        if (!needle) return true;
        return [user.Username, user.Email, user.id]
            .map((v) => String(v ?? "").toLowerCase())
            .some((v) => v.includes(needle));
    });

    if (filtered.length === 0) {
        return `<p class="empty">${needle ? "No users match that search." : "No users yet."}</p>`;
    }

    const rows = filtered
        .slice()
        // Newest accounts first; documents created by hand have no timestamp and
        // fall to the bottom, then sort by name.
        .sort(
            (a, b) =>
                toMillis(b.Register_Timestamp) - toMillis(a.Register_Timestamp) ||
                String(a.Username ?? "").localeCompare(String(b.Username ?? ""))
        )
        .map((user) => {
            const role = roleInfo(user);
            const classes = Array.isArray(user.TeacherID) ? user.TeacherID.length : 0;
            const name = String(user.Username ?? "").trim() || "(no username)";
            const editing = editingUid === user.id;

            return `
                <tr${editing ? ' class="is-editing"' : ""}>
                    <td>${escapeHtml(name)}</td>
                    <td class="muted" data-l="Email">${escapeHtml(user.Email ?? "—")}</td>
                    <td data-l="Role"><span class="tag ${role.cls}">${role.label}</span>${
                        user.id && !looksLikeAuthUid(user.id) ? ' <span class="tag tag-warn">not an account ID</span>' : ""
                    }</td>
                    <td data-l="Classes">${classes}</td>
                    <td class="row-actions">
                        <button class="btn btn-ghost btn-small" type="button" data-edit-uid="${escapeHtml(user.id)}">
                            ${editing ? "Editing…" : "Edit"}
                        </button>
                    </td>
                </tr>
                ${editing ? userEditorHtml(user) : ""}
            `;
        })
        .join("");

    return `
        <div class="table-scroll">
            <table class="table">
                <thead>
                    <tr><th>Username</th><th>Email</th><th>Role</th><th>Classes</th><th></th></tr>
                </thead>
                <tbody>${rows}</tbody>
            </table>
        </div>
        <p class="muted small">${filtered.length} of ${users.length} account(s).</p>
    `;
}

export function pendingTableHtml({ users, editingUid = null }) {
    const flagged = users.map((user) => ({ user, ...needsRepair(user) })).filter((entry) => entry.bad);

    if (flagged.length === 0) {
        return '<p class="empty">Every account has a role and a username.</p>';
    }

    const rows = flagged
        .map(({ user, reasons }) => {
            const name = String(user.Username ?? "").trim() || "(no username)";
            const role = typeof user.Role === "number" ? user.Role : null;
            const editing = editingUid === user.id;

            return `
            <tr${editing ? ' class="is-editing"' : ""}>
                <td>${escapeHtml(name)}</td>
                <td class="muted" data-l="Email">${escapeHtml(user.Email ?? "—")}</td>
                <td data-l="What's wrong">${reasons.map((r) => `<span class="tag tag-warn">${escapeHtml(r)}</span>`).join(" ")}</td>
                <td class="row-actions">
                    <button class="btn btn-ghost btn-small" type="button" data-edit-uid="${escapeHtml(user.id)}">
                        ${editing ? "Editing…" : "Fix"}
                    </button>
                    ${
                        role !== 1
                            ? `<button class="btn btn-ghost btn-small" type="button" data-quick-role="${escapeHtml(
                                  user.id
                              )}" data-next-role="1">Make teacher</button>`
                            : ""
                    }
                    ${
                        role !== 0
                            ? `<button class="btn btn-ghost btn-small" type="button" data-quick-role="${escapeHtml(
                                  user.id
                              )}" data-next-role="0">Make student</button>`
                            : ""
                    }
                </td>
            </tr>
            ${editing ? userEditorHtml(user) : ""}
        `;
        })
        .join("");

    return `
        <p class="muted small">
            These accounts can sign in but may land on “account pending”. Use “Fix” to set a username
            and role, or the shortcut buttons to change just the role.
        </p>
        <div class="table-scroll">
            <table class="table">
                <thead><tr><th>Username</th><th>Email</th><th>What's wrong</th><th>Attempts</th><th></th></tr></thead>
                <tbody>${rows}</tbody>
            </table>
        </div>
    `;
}

// ---------------------------------------------------------------------------
// Logins (Firebase Authentication accounts)
// ---------------------------------------------------------------------------

const PROVIDER_LABEL = {
    password: "email",
    "google.com": "Google",
    "apple.com": "Apple",
    phone: "phone"
};

function isoText(value) {
    if (!value) return "—";
    const date = new Date(value);
    return Number.isNaN(date.getTime())
        ? "—"
        : date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/** Date only: the time is in the tooltip, and the column stays narrow. */
function isoDate(value) {
    if (!value) return "—";
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? "—" : date.toLocaleDateString(undefined, { dateStyle: "medium" });
}

function providerText(providers) {
    const labels = (providers ?? []).map((id) => PROVIDER_LABEL[id] ?? id);
    return labels.length ? labels.join(", ") : "unknown";
}

function loginName(row) {
    return String(row?.profile?.Username ?? "").trim() || row?.email || String(row?.uid ?? "").slice(0, 8) || "this account";
}

/** The uid is only a tie-breaker for the admin; the username is the identity. */
function shortUid(uid) {
    const value = String(uid ?? "");
    return value.length > 10 ? `${value.slice(0, 10)}…` : value;
}

function loginEmailEditorHtml(row) {
    const uid = escapeHtml(row.uid);
    return `
        <tr class="editor-row">
            <td colspan="6">
                <form class="user-editor" data-login-email-form="${uid}" novalidate>
                    <p class="small">
                        Change the sign-in address of <strong>${escapeHtml(loginName(row))}</strong>.
                        The new address stays unverified until they confirm it, and the old address stops working.
                    </p>
                    <div class="field">
                        <label for="login-email-${uid}">New email</label>
                        <input id="login-email-${uid}" name="email" type="email" required
                               placeholder="${escapeHtml(row.email || "name@school.edu")}" autocomplete="off" />
                    </div>
                    <div class="form-actions">
                        <button class="btn btn-small" type="submit">Save email</button>
                        <button class="btn btn-ghost btn-small" type="button" data-cancel-login-email>Cancel</button>
                    </div>
                </form>
            </td>
        </tr>
    `;
}

/**
 * Authentication accounts, merged with their profile. `lockedUid` is the
 * signed-in admin — the function refuses to disable or delete that account, so
 * its buttons start disabled here rather than failing on click.
 */
export function loginsTableHtml({ logins, query = "", emailEditUid = null, lockedUid = "" }) {
    const needle = query.trim().toLowerCase();
    const all = logins ?? [];
    const filtered = all.filter((row) => {
        if (!needle) return true;
        return [row.profile?.Username, row.email, row.displayName, row.uid]
            .map((value) => String(value ?? "").toLowerCase())
            .some((value) => value.includes(needle));
    });

    if (filtered.length === 0) {
        return `<p class="empty">${needle ? "No logins match that search." : "No logins yet."}</p>`;
    }

    const rows = filtered
        .map((row) => {
            const role = roleInfo(row.profile);
            const editing = emailEditUid === row.uid;
            const self = row.uid === lockedUid;
            const uid = escapeHtml(row.uid);

            return `
                <tr${editing ? ' class="is-editing"' : ""}>
                    <td>
                        <strong>${escapeHtml(loginName(row))}</strong>
                        <br /><code class="mono small" title="${escapeHtml(row.uid)}">${escapeHtml(shortUid(row.uid))}</code>
                    </td>
                    <td data-l="Email">
                        ${escapeHtml(row.email || "—")}
                        <br />
                        <span class="tag ${row.emailVerified ? "tag-taken" : "tag-warn"}">${
                            row.emailVerified ? "Verified" : "Unverified"
                        }</span>
                        <span class="small muted">${escapeHtml(providerText(row.providers))}</span>
                    </td>
                    <td data-l="Role"><span class="tag ${role.cls}">${escapeHtml(role.label)}</span></td>
                    <td data-l="Status">${
                        row.disabled
                            ? '<span class="tag tag-warn">Disabled</span>'
                            : '<span class="tag tag-new">Enabled</span>'
                    }</td>
                    <td data-l="Last sign-in" class="muted small" title="${escapeHtml(isoText(row.lastSignIn))}">${escapeHtml(
                        isoDate(row.lastSignIn)
                    )}</td>
                    <td class="row-actions">
                        <button class="btn btn-ghost btn-small" type="button" data-reset-link="${uid}">Reset link</button>
                        <button class="btn btn-ghost btn-small" type="button" data-toggle-login="${uid}"
                                data-disabled="${row.disabled ? "true" : "false"}"${self ? " disabled" : ""}>${
                                    row.disabled ? "Enable" : "Disable"
                                }</button>
                        <button class="btn btn-ghost btn-small" type="button" data-login-email="${uid}">Email</button>
                        <button class="btn btn-ghost btn-small" type="button" data-signout-login="${uid}">Sign out</button>
                        <button class="btn btn-ghost btn-small btn-danger" type="button"
                                data-delete-login="${uid}"${self ? " disabled" : ""}>Delete</button>
                    </td>
                </tr>
                ${editing ? loginEmailEditorHtml(row) : ""}
            `;
        })
        .join("");

    return `
        <div class="table-scroll">
            <table class="table table-actions-wrap">
                <thead>
                    <tr><th>Account</th><th>Email</th><th>Role</th><th>Status</th><th>Signed in</th><th></th></tr>
                </thead>
                <tbody>${rows}</tbody>
            </table>
        </div>
        <p class="muted small">${filtered.length} of ${all.length} login(s).</p>
    `;
}

export function quizzesAdminHtml({ quizzes, questionCounts, attemptsByQuiz, usersById }) {
    if (quizzes.length === 0) {
        return '<p class="empty">No quizzes exist yet.</p>';
    }

    const rows = quizzes
        .map((quiz) => {
            const questions = questionCounts.get(quiz.id);
            return `
                <tr>
                    <td>${escapeHtml(quizName(quiz))}${
                        quizIsOfficial(quiz) ? ' <span class="tag tag-taken">Official</span>' : ""
                    }${quizIsVisible(quiz) ? "" : ' <span class="tag tag-warn">Hidden</span>'}</td>
                    <td class="muted" data-l="Teacher">${escapeHtml(userName(usersById, quiz.teacherId))}</td>
                    <td data-l="Questions">${questions === null || questions === undefined ? "—" : questions}</td>
                    <td data-l="Attempts">${attemptsByQuiz.get(quiz.id) ?? 0}</td>
                    <td class="muted" data-l="Updated">${escapeHtml(stampText(quiz.updated_at))}</td>
                    <td class="row-actions">
                        <button class="btn btn-ghost btn-small" type="button" data-quiz-results="${escapeHtml(quiz.id)}">Results</button>
                        <a class="btn btn-ghost btn-small" href="#/quiz-editor?quizId=${encodeURIComponent(quiz.id)}">Edit</a>
                        <button class="btn btn-ghost btn-small btn-danger" type="button"
                                data-delete-quiz="${escapeHtml(quiz.id)}"
                                data-quiz-label="${escapeHtml(quizName(quiz))}"
                                data-quiz-questions="${questions ?? 0}">Delete</button>
                    </td>
                </tr>
            `;
        })
        .join("");

    return `
        <div class="table-scroll">
            <table class="table">
                <thead><tr><th>Quiz</th><th>Teacher</th><th>Questions</th><th>Attempts</th><th>Updated</th><th></th></tr></thead>
                <tbody>${rows}</tbody>
            </table>
        </div>
    `;
}

export function resultsAdminHtml({ results, quizzes, usersById, quizFilter = "", from = "admin" }) {
    if (results.length === 0) {
        return '<p class="empty">No attempts recorded yet.</p>';
    }

    const options = quizzes
        .slice()
        .sort((a, b) => quizName(a).localeCompare(quizName(b)))
        .map(
            (quiz) =>
                `<option value="${escapeHtml(quiz.id)}"${quizFilter === quiz.id ? " selected" : ""}>${escapeHtml(
                    quizName(quiz)
                )}</option>`
        )
        .join("");

    const visible = quizFilter ? results.filter((r) => r.quizId === quizFilter) : results;

    const rows = visible
        .map((result) => {
            const quiz = quizzes.find((q) => q.id === result.quizId);
            const missingProfile = !hasProfile(usersById, result.studentId);
            return `
                <tr>
                    <td>${escapeHtml(userName(usersById, result.studentId))}${
                        missingProfile ? ' <span class="tag tag-warn">no profile</span>' : ""
                    }</td>
                    <td data-l="Quiz">${quizCell(quiz)}</td>
                    <td class="muted" data-l="Teacher">${escapeHtml(userName(usersById, result.teacherId))}</td>
                    <td data-l="Score">${escapeHtml(scoreText(result))}</td>
                    <td class="muted" data-l="Submitted">${escapeHtml(stampText(result.submitted_at))}</td>
                    <td class="row-actions">
                        <a class="btn btn-ghost btn-small" href="#/result?resultId=${encodeURIComponent(
                            result.id
                        )}&from=${encodeURIComponent(from)}">Review</a>
                        <button class="btn btn-ghost btn-small btn-danger" type="button"
                                data-delete-result="${escapeHtml(result.id)}">Delete</button>
                    </td>
                </tr>
            `;
        })
        .join("");

    const emptyFilter = visible.length === 0 ? '<p class="empty">No attempts for this quiz yet.</p>' : "";

    return `
        <div class="filter-row">
            <label for="admin-quiz-filter" class="muted small">Filter by quiz</label>
            <select id="admin-quiz-filter">
                <option value="">All quizzes</option>
                ${options}
            </select>
        </div>
        ${emptyFilter}
        <div class="table-scroll">
            <table class="table">
                <thead><tr><th>Student</th><th>Quiz</th><th>Teacher</th><th>Score</th><th>Submitted</th><th></th></tr></thead>
                <tbody>${rows}</tbody>
            </table>
        </div>
    `;
}

export function invitesTableHtml(invites, usersById = new Map()) {
    if (invites.length === 0) {
        return '<p class="empty">No invites yet. Create one above.</p>';
    }

    const rows = invites
        .map((invite) => {
            const status = inviteStatus(invite);
            const [label, cls] = STATUS_LABEL[status] ?? ["Unknown", ""];
            const target = invite.email ? escapeHtml(invite.email) : '<span class="muted">any email</span>';
            const note = invite.note ? `<span class="muted small">${escapeHtml(invite.note)}</span>` : "";

            const usedByName = invite.usedBy
                ? String(usersById.get(invite.usedBy)?.Username ?? "").trim() ||
                  `${String(invite.usedBy).slice(0, 6)}…`
                : null;
            const expiry =
                status === "used"
                    ? `${escapeHtml(formatDateTime(invite.usedAt))}${
                          usedByName ? ` <span class="muted small">by ${escapeHtml(usedByName)}</span>` : ""
                      }`
                    : inviteExpiryMillis(invite)
                      ? escapeHtml(formatDateTime(invite.expiresAt))
                      : "—";

            const created = toMillis(invite.createdAt)
                ? `<span class="muted small">created ${escapeHtml(formatDateTime(invite.createdAt))}</span>`
                : "";

            return `
                <tr>
                    <td><code class="mono">${escapeHtml(invite.id)}</code> ${created}</td>
                    <td data-l="Locked to">${target} ${note}</td>
                    <td data-l="Expires / used">${expiry}</td>
                    <td data-l="Status"><span class="tag ${cls}">${label}</span></td>
                    <td class="row-actions">
                        <button class="btn btn-ghost btn-small" type="button" data-copy="${escapeHtml(invite.id)}">Copy link</button>
                        ${
                            status === "used"
                                ? `<button class="btn btn-ghost btn-small" type="button" data-reset="${escapeHtml(invite.id)}">Reset</button>`
                                : ""
                        }
                        <button class="btn btn-ghost btn-small btn-danger" type="button" data-delete="${escapeHtml(invite.id)}">Delete</button>
                    </td>
                </tr>
            `;
        })
        .join("");

    return `
        <div class="table-scroll">
            <table class="table">
                <thead><tr><th>Code</th><th>Locked to</th><th>Expires / used</th><th>Status</th><th></th></tr></thead>
                <tbody>${rows}</tbody>
            </table>
        </div>
    `;
}

export function resultsCsv({ results, quizzes, usersById, quizFilter = "" }) {
    const visible = quizFilter ? results.filter((r) => r.quizId === quizFilter) : results;
    const header = ["student", "quiz", "teacher", "score", "total", "percent", "submitted_iso", "result_id"];

    const lines = visible.map((result) => {
        const quiz = quizzes.find((q) => q.id === result.quizId);
        const score = Number(result.score);
        const total = Number(result.total);
        const percent = total > 0 && Number.isFinite(score) ? Math.round((score / total) * 100) : "";
        const ms = toMillis(result.submitted_at);

        return [
            userName(usersById, result.studentId),
            quiz ? quizName(quiz) : "Deleted quiz",
            userName(usersById, result.teacherId),
            Number.isFinite(score) ? score : "",
            Number.isFinite(total) && total > 0 ? total : "",
            percent,
            ms ? new Date(ms).toISOString() : "",
            result.id
        ]
            .map(csvField)
            .join(",");
    });

    return csvDocument(header, lines);
}

// ---------------------------------------------------------------------------
// View
// ---------------------------------------------------------------------------

export function mount(root, ctx) {
    const { session } = ctx;

    const state = {
        tab: restoreTab("admin", "overview", ctx.params?.tab || ""),
        users: [],
        invites: [],
        usersById: new Map(),
        userQuery: "",
        editingUid: null,
        version: null,
        versionFile: null,
        versionLoaded: false,
        versionLoading: false,
        versionError: null,
        // Authentication accounts are loaded separately: they need the callable.
        logins: null,
        loginsLoading: false,
        loginsError: null,
        loginsTruncated: false,
        loginQuery: "",
        emailEditUid: null,
        loading: true,
        error: null
    };

    root.innerHTML = `
        <div class="page-with-nav">
            <nav class="tabs tabs-nav" id="admin-tabs" aria-label="Admin sections"></nav>
            <div class="page-body">
                <section class="card" id="admin-panel"><p class="muted">Loading…</p></section>
            </div>
        </div>
    `;

    const tabsHost = root.querySelector("#admin-tabs");
    const panel = root.querySelector("#admin-panel");

    // Normalise the URL to the tab actually shown, so refreshing later keeps it.
    syncPageUrl("/admin", { tab: state.tab });

    /** Tab counters, so the sidebar says how much is behind each section. */
    const tabCount = (id) => {
        if (state.loading || state.error) return null;
        // Only "Needs attention" is a notification: the other tabs just hold lists.
        if (id === "pending") return state.users.filter((user) => needsRepair(user).bad).length;
        return null;
    };

    const renderTabs = () => {
        // innerHTML is rebuilt so counts stay fresh; the click handler is delegated
        // on the nav itself, so nothing needs re-binding.
        tabsHost.innerHTML = TABS.map((tab) => {
            const active = tab.id === state.tab;
            const count = tabCount(tab.id);
            return `
                <button class="tab${active ? " is-active" : ""}" type="button" data-tab="${tab.id}"
                        aria-current="${active ? "page" : "false"}">${escapeHtml(tab.label)}${
                    count ? `<span class="tab-count">${count}</span>` : ""
                }</button>
            `;
        }).join("");
    };

    /** Sets the panel content. Action feedback goes to a toast, not the layout. */
    const paint = (html) => {
        panel.innerHTML = html;
    };

    const setNotice = (text) => showToast(text, { type: "ok" });

    const setActionError = (text) => showToast(text, { type: "error" });

    /** Shared write path: runs the mutation, reloads, reports in a toast. */
    const runAction = async (label, action) => {
        try {
            const result = await action();
            setNotice(result || `${label} saved.`);
            state.editingUid = null;
            await load();
        } catch (error) {
            console.error(`${label} failed`, error);
            setActionError(`${label} failed: ${describeDataError(error)}`);
            renderPanel();
        }
    };

    const bindInviteRows = (list) => {
        list.querySelectorAll("[data-copy]").forEach((button) => {
            button.addEventListener("click", async () => {
                const copied = await copyText(inviteLink(button.dataset.copy));
                if (copied) {
                    button.textContent = "Copied";
                    setTimeout(() => (button.textContent = "Copy link"), 1500);
                }
            });
        });

        list.querySelectorAll("[data-reset]").forEach((button) => {
            button.addEventListener("click", async () => {
                const code = button.dataset.reset;
                if (!window.confirm(`Reset invite ${code}? It becomes usable again if it has not expired.`)) return;

                button.disabled = true;
                button.textContent = "Resetting…";
                try {
                    await resetInvite(code);
                    state.invites = await fetchInvites();
                    list.innerHTML = invitesTableHtml(state.invites, state.usersById);
                    bindInviteRows(list);
                } catch (error) {
                    console.error("Reset invite failed", error);
                    setActionError(describeDataError(error));
                    button.disabled = false;
                    button.textContent = "Reset";
                }
            });
        });

        list.querySelectorAll("[data-delete]").forEach((button) => {
            button.addEventListener("click", async () => {
                const code = button.dataset.delete;
                if (!window.confirm(`Delete invite ${code}? Anyone holding the link will be unable to sign up.`)) return;

                button.disabled = true;
                button.textContent = "Deleting…";
                try {
                    await deleteInvite(code);
                    state.invites = await fetchInvites();
                    list.innerHTML = invitesTableHtml(state.invites, state.usersById);
                    bindInviteRows(list);
                } catch (error) {
                    console.error("Delete invite failed", error);
                    setActionError(describeDataError(error));
                    button.disabled = false;
                    button.textContent = "Delete";
                }
            });
        });
    };

    /** A real modal, so the link never gets pushed into the page layout. */
    const showInviteDialog = (code) => {
        const link = inviteLink(code);
        const { dialog } = openDialog({
            title: "Teacher invite created",
            bodyHtml: `
                <p class="muted small">
                    Send this link to the teacher. It works once, and the code is
                    <code class="mono">${escapeHtml(code)}</code>.
                </p>
                <input class="invite-link" type="text" readonly value="${escapeHtml(link)}" data-invite-input />
            `,
            actions: [
                {
                    label: "Copy link",
                    onClick: async ({ button }) => {
                        if (!(await copyText(link))) return;
                        button.textContent = "Copied";
                        setTimeout(() => (button.textContent = "Copy link"), 1500);
                    }
                }
            ]
        });

        const input = dialog.querySelector("[data-invite-input]");
        input?.focus();
        input?.select();
    };

    const renderInvites = () => {
        panel.innerHTML = `
            <h1>Invites</h1>
            <p class="muted">A teacher account can only be created by redeeming one of these links.</p>

            <form class="form" id="invite-form" novalidate>
                <div class="field-row">
                    <div class="field">
                        <label for="invite-expiry">Valid for</label>
                        <select id="invite-expiry" name="hours">
                            ${EXPIRY_OPTIONS.map(
                                (option) =>
                                    `<option value="${option.hours}"${
                                        option.hours === 24 ? " selected" : ""
                                    }>${option.label}</option>`
                            ).join("")}
                        </select>
                    </div>
                    <div class="field">
                        <label for="invite-email">Lock to email <span class="muted small">(optional)</span></label>
                        <input id="invite-email" name="email" type="email" placeholder="teacher@school.edu" />
                    </div>
                </div>
                <div class="field">
                    <label for="invite-note">Note <span class="muted small">(optional, for your reference)</span></label>
                    <input id="invite-note" name="note" type="text" placeholder="Cikgu Aminah — Sejarah" />
                </div>
                <p class="alert error hidden" role="alert"></p>
                <button class="btn" type="submit">Create invite</button>
            </form>

            <h3 class="section-title">Existing invites</h3>
            <div id="invites-host">${invitesTableHtml(state.invites, state.usersById)}</div>
        `;

        const form = panel.querySelector("#invite-form");
        const errorBox = form.querySelector(".alert.error");
        const submit = form.querySelector("button[type=submit]");
        const list = panel.querySelector("#invites-host");

        form.addEventListener("submit", async (event) => {
            event.preventDefault();
            errorBox.classList.add("hidden");
            submit.disabled = true;
            submit.textContent = "Creating…";

            try {
                const code = await createInvite({
                    hours: Number(form.hours.value),
                    email: form.email.value,
                    note: form.note.value
                });

                showInviteDialog(code);

                form.reset();
                form.hours.value = "24";
                state.invites = await fetchInvites();
                list.innerHTML = invitesTableHtml(state.invites, state.usersById);
                bindInviteRows(list);
            } catch (error) {
                console.error("Create invite failed", error);
                errorBox.textContent = describeDataError(error);
                errorBox.classList.remove("hidden");
            } finally {
                submit.disabled = false;
                submit.textContent = "Create invite";
            }
        });

        bindInviteRows(list);
    };

    /** Handles the edit / quick-role controls shared by the Users and Pending tabs. */
    const bindUserActions = (host) => {
        host.querySelectorAll("[data-edit-uid]").forEach((button) => {
            button.addEventListener("click", () => {
                state.editingUid = state.editingUid === button.dataset.editUid ? null : button.dataset.editUid;
                renderPanel();
            });
        });

        host.querySelectorAll("[data-cancel-edit]").forEach((button) => {
            button.addEventListener("click", () => {
                state.editingUid = null;
                renderPanel();
            });
        });

        host.querySelectorAll("[data-delete-profile]").forEach((button) => {
            button.addEventListener("click", async () => {
                const uid = button.dataset.deleteProfile;
                if (uid === session.user.uid) {
                    setActionError("You cannot delete your own profile from here.");
                    renderPanel();
                    return;
                }

                const name = String(state.usersById.get(uid)?.Username ?? "").trim() || uid;
                const confirmed = window.confirm(
                    `Delete the profile document for “${name}”?\n\n` +
                        "The login itself is NOT deleted — the person will be able to create a fresh profile " +
                        "the next time they sign in. Their results are unaffected.\n\nThis cannot be undone."
                );
                if (!confirmed) return;

                button.disabled = true;
                button.textContent = "Deleting…";
                await runAction("Profile delete", async () => {
                    await deleteUserProfile(uid);
                    return `Deleted the profile for “${name}”.`;
                });
            });
        });

        host.querySelectorAll("[data-quick-role]").forEach((button) => {
            button.addEventListener("click", async () => {
                const uid = button.dataset.quickRole;
                const role = Number(button.dataset.nextRole);
                const label = ROLE_OPTIONS.find((option) => option.value === role)?.label ?? String(role);
                const name = String(state.usersById.get(uid)?.Username ?? "").trim() || uid.slice(0, 6);
                if (!window.confirm(`Set the role of “${name}” to ${label}?`)) return;

                button.disabled = true;
                await runAction(`Role for ${name}`, () =>
                    updateUserProfile(uid, { Role: role }, { current: state.usersById.get(uid) }).then(
                        () => `Role for ${name} set to ${label}.`
                    )
                );
            });
        });

        host.querySelectorAll("[data-edit-form]").forEach((form) => {
            attachUsernameFeedback(form.username);

            form.addEventListener("submit", async (event) => {
                event.preventDefault();
                const uid = form.dataset.editForm;
                const user = state.usersById.get(uid);
                const username = cleanUsername(form.username.value);
                const originalName = String(user?.Username ?? "").trim();
                const role = Number(form.role.value);

                if (![0, 1, 2, 3].includes(role)) {
                    setActionError("Pick an account type before saving.");
                    renderPanel();
                    return;
                }

                // Only enforce the charset when the name actually changes, so a
                // legacy name (dots, hyphens) can still be repaired without
                // blocking unrelated edits like a role change.
                if (username !== originalName) {
                    const problem = usernameProblem(username);
                    if (problem) {
                        setActionError(problem);
                        renderPanel();
                        return;
                    }
                } else if (!username) {
                    setActionError("Username cannot be empty.");
                    renderPanel();
                    return;
                }

                // Rules cannot count documents, so "keep at least one admin" can
                // only be enforced here. Without it the last admin could demote
                // themselves and lock everyone out of the account pages.
                const wasAdmin = user?.Role === 3 || user?.Admin === true;
                const adminCount = state.users.filter((u) => u.Role === 3 || u.Admin === true).length;
                if (wasAdmin && role !== 3 && adminCount <= 1) {
                    setActionError(
                        "This is the only admin account. Promote someone else to Admin before changing this one."
                    );
                    renderPanel();
                    return;
                }
                if (uid === session.user.uid && wasAdmin && role !== 3) {
                    if (!window.confirm("Remove your own admin access? You will lose this page immediately.")) return;
                }

                // Leaving the teacher role drops the class code it owned.
                const code = String(user?.TeacherCode ?? "").trim();
                if (role !== 1 && code) {
                    if (
                        !window.confirm(
                            `“${username}” is no longer a teacher, so their class code ${code} will stop working and students will not be able to join. Continue?`
                        )
                    ) {
                        return;
                    }
                }

                const submit = form.querySelector("button[type=submit]");
                submit.disabled = true;
                submit.textContent = "Saving…";

                await runAction("Profile", async () => {
                    await updateUserProfile(uid, { Username: username, Role: role }, { current: user });
                    return `Saved “${username}”.`;
                });

                // Losing your own admin role invalidates this page.
                if (uid === session.user.uid && role !== 3) {
                    window.location.hash = homeRoute();
                }
            });
        });
    };

    // ------------------------------------------------------------ app update
    // The game reads appConfig/version at launch, so changing an update here
    // takes effect without a hosting deploy. version.json stays as the fallback.

    const loadVersion = async () => {
        state.versionLoading = true;
        state.versionError = null;
        renderPanel();
        try {
            const [saved, deployed] = await Promise.all([fetchAppVersion(), fetchDeployedVersionFile()]);
            state.version = saved;
            state.versionFile = deployed;
        } catch (error) {
            console.error("Could not read the app version settings", error);
            state.versionError = error;
        }
        state.versionLoading = false;
        state.versionLoaded = true;
        renderPanel();
    };

    const versionValue = (key) => {
        const fallback = state.versionFile?.[key];
        const saved = state.version?.[key];
        return saved !== undefined ? saved : fallback;
    };

    const renderVersion = () => {
        if (state.versionLoading) {
            paint(`
                <h1>App update</h1>
                <p class="muted">Loading…</p>
            `);
            return;
        }

        if (state.versionError) {
            paint(`
                <h1>App update</h1>
                <p class="alert error">${escapeHtml(describeDataError(state.versionError))}</p>
                <p class="links"><button class="btn btn-ghost btn-small" type="button" id="version-retry">Try again</button></p>
            `);
            panel.querySelector("#version-retry")?.addEventListener("click", () => loadVersion());
            return;
        }

        const minVersion = String(versionValue("min_version") ?? "0.0.0");
        const latestVersion = String(versionValue("latest_version") ?? minVersion);
        const forceUpdate = versionValue("force_update") === true;
        const maintenance = versionValue("maintenance") === true;
        const maintenanceMessage = String(versionValue("maintenance_message") ?? "");
        const changelog = String(versionValue("changelog") ?? "");
        const downloadUrl = String(versionValue("download_url") ?? "");

        const source = state.version
            ? `Saved ${escapeHtml(formatDateTime(state.version.updatedAt))} · overrides the deployed file`
            : "Nothing saved yet — the game is using the deployed <code>version.json</code>.";

        paint(`
            <h1>App update</h1>
            <p class="muted">
                What the game checks when a player opens it. Saving here takes effect on the
                next launch, with no hosting deploy. ${source}
            </p>

            <form class="form" id="version-form" novalidate>
                <div class="field-row">
                    <div class="field">
                        <label for="min-version">Minimum version</label>
                        <input id="min-version" name="min_version" type="text" inputmode="decimal"
                               value="${escapeHtml(minVersion)}" placeholder="0.0.8" required />
                    </div>
                    <div class="field">
                        <label for="latest-version">Latest version</label>
                        <input id="latest-version" name="latest_version" type="text" inputmode="decimal"
                               value="${escapeHtml(latestVersion)}" placeholder="0.0.9" required />
                    </div>
                </div>
                <p class="muted small">
                    A build older than the minimum is asked to update. With
                    <strong>force update</strong> on, it must reach the <strong>latest</strong>
                    version instead of the minimum.
                </p>

                <label class="check-row">
                    <input type="checkbox" name="force_update"${forceUpdate ? " checked" : ""} />
                    <span>Force update to the latest version</span>
                </label>

                <label class="check-row">
                    <input type="checkbox" name="maintenance"${maintenance ? " checked" : ""} />
                    <span>Maintenance mode — block every build that checks in</span>
                </label>

                <div class="field">
                    <label for="maintenance-message">Maintenance message</label>
                    <input id="maintenance-message" name="maintenance_message" type="text"
                           value="${escapeHtml(maintenanceMessage)}"
                           placeholder="We'll be back shortly." />
                </div>

                <div class="field">
                    <label for="changelog">Changelog shown in the update prompt</label>
                    <textarea id="changelog" name="changelog" rows="3">${escapeHtml(changelog)}</textarea>
                </div>

                <div class="field">
                    <label for="download-url">Download link</label>
                    <input id="download-url" name="download_url" type="url"
                           value="${escapeHtml(downloadUrl)}" placeholder="https://…/app.apk" />
                </div>

                <p class="alert error hidden" id="version-error" role="alert"></p>
                <div class="form-actions">
                    <button class="btn" type="submit">Review and save</button>
                </div>
            </form>

            ${
                state.versionFile
                    ? `<p class="muted small">
                           Deployed file: min ${escapeHtml(String(state.versionFile.min_version ?? "—"))} ·
                           latest ${escapeHtml(String(state.versionFile.latest_version ?? "—"))}
                           ${
                               state.version
                                   ? "· the saved override above wins until you delete it"
                                   : ""
                           }
                       </p>`
                    : ""
            }
        `);

        const form = panel.querySelector("#version-form");
        const errorBox = panel.querySelector("#version-error");

        form.addEventListener("submit", async (event) => {
            event.preventDefault();
            errorBox.classList.add("hidden");

            const next = {
                min_version: form.min_version.value.trim(),
                latest_version: form.latest_version.value.trim(),
                force_update: form.force_update.checked,
                maintenance: form.maintenance.checked,
                maintenance_message: form.maintenance_message.value.trim(),
                changelog: form.changelog.value.trim(),
                download_url: form.download_url.value.trim()
            };

            for (const key of ["min_version", "latest_version"]) {
                if (!validVersion(next[key])) {
                    errorBox.textContent = `${key.replace("_", " ")} must look like 0.0.8 — digits and dots only.`;
                    errorBox.classList.remove("hidden");
                    form[key]?.focus();
                    return;
                }
            }
            if (next.maintenance && !next.maintenance_message) {
                errorBox.textContent = "Maintenance mode needs a message to show players.";
                errorBox.classList.remove("hidden");
                form.maintenance_message.focus();
                return;
            }

            // Explicit confirmation: this reaches every player on their next launch.
            const consequence = next.maintenance
                ? "Every build that checks in will be BLOCKED at launch."
                : next.force_update
                  ? `Builds older than ${next.latest_version} will be told to update and cannot play.`
                  : `Builds older than ${next.min_version} will be asked to update.`;
            if (
                !window.confirm(
                    "Save these update settings?\n\n" +
                        `Minimum version: ${next.min_version}\n` +
                        `Latest version: ${next.latest_version}\n` +
                        `Force update: ${next.force_update ? "on" : "off"}\n` +
                        `Maintenance: ${next.maintenance ? "on" : "off"}\n\n` +
                        `${consequence}\n\n` +
                        "It takes effect on each player's next launch."
                )
            ) {
                return;
            }

            const submit = form.querySelector("button[type=submit]");
            submit.disabled = true;
            submit.textContent = "Saving…";
            try {
                await saveAppVersion(next);
                setNotice("Update settings saved. The game will pick them up on its next launch.");
                await loadVersion();
            } catch (error) {
                console.error("Saving the version settings failed", error);
                setActionError(`Saving failed: ${describeDataError(error)}`);
                renderPanel();
            }
        });
    };

    // ---------------------------------------------------------------------
    // Logins tab: the only calls that leave Firestore, handled by the
    // `adminAccounts` Cloud Function (Admin SDK).
    // ---------------------------------------------------------------------

    const loginLabel = (uid) => loginName(state.logins?.find((row) => row.uid === uid));

    /** A real modal, so the link never gets pushed into the page layout. */
    const showResetLinkDialog = ({ email, link }) => {
        const { dialog } = openDialog({
            title: "Password reset link",
            bodyHtml: `
                <p class="muted small">
                    For <strong>${escapeHtml(email)}</strong>. Single use, and it expires in about an hour.
                    Nothing was emailed — send this link to the account holder; when they open it,
                    Firebase asks them to choose a new password.
                </p>
                <input class="invite-link" type="text" readonly value="${escapeHtml(link)}" data-reset-input />
            `,
            actions: [
                {
                    label: "Copy link",
                    onClick: async ({ button }) => {
                        if (!(await copyText(link))) return;
                        button.textContent = "Copied";
                        setTimeout(() => (button.textContent = "Copy link"), 1500);
                    }
                }
            ]
        });

        const input = dialog.querySelector("[data-reset-input]");
        input?.focus();
        input?.select();
    };

    /** Profiles with no Authentication account — only meaningful on a complete list. */
    const orphanProfilesNote = () => {
        if (state.loginsTruncated) return "";
        const uids = new Set((state.logins ?? []).map((row) => row.uid));
        const orphans = state.users.filter((user) => !uids.has(user.id));
        if (orphans.length === 0) return "";
        return `<p class="muted small">
            ${orphans.length} profile document(s) have no login — see “Needs attention”.
        </p>`;
    };

    const loadLogins = async ({ notice = "" } = {}) => {
        state.loginsLoading = true;
        state.loginsError = null;
        if (notice) setNotice(notice);
        if (state.tab === "logins") renderPanel();

        try {
            const data = await fetchLogins();
            state.logins = data.users ?? [];
            state.loginsTruncated = Boolean(data.truncated);
        } catch (error) {
            console.error("Loading logins failed", error);
            state.loginsError = describeAdminError(error);
            state.logins = null;
        } finally {
            state.loginsLoading = false;
            // The tab badge is derived from state, so refresh it with the list.
            if (state.tab === "logins") {
                renderTabs();
                renderPanel();
            }
        }
    };

    const bindLoginActions = (host) => {
        host.querySelectorAll("[data-reset-link]").forEach((button) => {
            button.addEventListener("click", async () => {
                const uid = button.dataset.resetLink;
                button.disabled = true;
                button.textContent = "Working…";
                try {
                    const result = await createResetLink(uid, window.location.origin);
                    showResetLinkDialog(result);
                } catch (error) {
                    console.error("Reset link failed", error);
                    setActionError(describeAdminError(error));
                } finally {
                    button.disabled = false;
                    button.textContent = "Reset link";
                }
            });
        });

        host.querySelectorAll("[data-toggle-login]").forEach((button) => {
            button.addEventListener("click", async () => {
                const uid = button.dataset.toggleLogin;
                const disable = button.dataset.disabled !== "true";
                const name = loginLabel(uid);
                const question = disable
                    ? `Disable sign-in for “${name}”?\n\n` +
                      "Devices that already have a session keep it until it expires (up to an hour)."
                    : `Let “${name}” sign in again?`;
                if (!window.confirm(question)) return;

                button.disabled = true;
                button.textContent = "Working…";
                try {
                    await setLoginDisabled(uid, disable);
                    await loadLogins({ notice: `Sign-in ${disable ? "disabled" : "enabled"} for “${name}”.` });
                } catch (error) {
                    console.error("Changing sign-in status failed", error);
                    setActionError(describeAdminError(error));
                    renderPanel();
                }
            });
        });

        host.querySelectorAll("[data-signout-login]").forEach((button) => {
            button.addEventListener("click", async () => {
                const uid = button.dataset.signoutLogin;
                const name = loginLabel(uid);
                if (!window.confirm(`Sign “${name}” out on all devices? Their password is unchanged.`)) return;

                button.disabled = true;
                button.textContent = "Working…";
                try {
                    await revokeLoginSessions(uid);
                    await loadLogins({ notice: `Signed “${name}” out everywhere.` });
                } catch (error) {
                    console.error("Sign out failed", error);
                    setActionError(describeAdminError(error));
                    renderPanel();
                }
            });
        });

        host.querySelectorAll("[data-login-email]").forEach((button) => {
            button.addEventListener("click", () => {
                const uid = button.dataset.loginEmail;
                state.emailEditUid = state.emailEditUid === uid ? null : uid;
                renderPanel();
            });
        });

        host.querySelectorAll("[data-cancel-login-email]").forEach((button) => {
            button.addEventListener("click", () => {
                state.emailEditUid = null;
                renderPanel();
            });
        });

        host.querySelectorAll("[data-login-email-form]").forEach((form) => {
            form.addEventListener("submit", async (event) => {
                event.preventDefault();
                const uid = form.dataset.loginEmailForm;
                const email = form.email.value.trim();
                if (!email || !form.email.checkValidity()) {
                    setActionError("Enter a valid email address first.");
                    renderPanel();
                    return;
                }

                const submit = form.querySelector("button[type=submit]");
                submit.disabled = true;
                submit.textContent = "Saving…";
                try {
                    const result = await changeLoginEmail(uid, email);
                    state.emailEditUid = null;
                    // The profile document mirrors the address, so refresh both lists.
                    await load();
                    await loadLogins({
                        notice: `Sign-in email changed to ${result.email}. It stays unverified until they confirm it.`
                    });
                } catch (error) {
                    console.error("Changing login email failed", error);
                    setActionError(describeAdminError(error));
                    renderPanel();
                }
            });
        });

        host.querySelectorAll("[data-delete-login]").forEach((button) => {
            button.addEventListener("click", async () => {
                const uid = button.dataset.deleteLogin;
                const name = loginLabel(uid);
                const confirmed = window.confirm(
                    `Delete the login for “${name}”?\n\n` +
                        "The Authentication account and its profile document are removed. Their results stay, " +
                        "and any quiz they created becomes orphaned.\n\n" +
                        "The person can sign up again afterwards. This cannot be undone."
                );
                if (!confirmed) return;

                button.disabled = true;
                button.textContent = "Deleting…";
                try {
                    await removeLogin(uid);
                    state.emailEditUid = null;
                    await load();
                    await loadLogins({ notice: `Deleted the login for “${name}”.` });
                } catch (error) {
                    console.error("Deleting the login failed", error);
                    setActionError(describeAdminError(error));
                    renderPanel();
                }
            });
        });
    };

    const renderLogins = () => {
        const header = `
            <h1>Logins</h1>
            <p class="muted small">
                Every Firebase Authentication account, including accounts that have no profile document.
                These actions run on the server with the Admin SDK — the browser SDK cannot change
                another person's login.
            </p>
            <ul class="login-legend">
                <li><strong>Reset link</strong> creates a one-time URL. You send it to the person; they open it and choose a new password themselves. Nothing is emailed, and you never see the password.</li>
                <li><strong>Disable</strong> blocks sign-in without deleting anything — <strong>Enable</strong> undoes it.</li>
                <li><strong>Email</strong> changes the address on the login. <strong>Sign out</strong> ends their sessions everywhere.</li>
                <li><strong>Delete</strong> removes the login and its profile document permanently.</li>
            </ul>
        `;

        if (state.loginsError) {
            paint(`
                ${header}
                <p class="alert error" role="alert">${escapeHtml(state.loginsError)}</p>
                <button class="btn btn-ghost btn-small" type="button" data-reload-logins>Try again</button>
            `);
            panel.querySelector("[data-reload-logins]").addEventListener("click", () => loadLogins());
            return;
        }

        if (!state.logins) {
            paint(`${header}<p class="muted">Loading…</p>`);
            if (!state.loginsLoading) loadLogins();
            return;
        }

        paint(`
            ${header}
            <div class="filter-row">
                <label for="login-search" class="muted small">Search</label>
                <input id="login-search" type="search" placeholder="Username, email or uid"
                       value="${escapeHtml(state.loginQuery)}" />
                <button class="btn btn-ghost btn-small" type="button" data-reload-logins>Refresh</button>
            </div>
            <div id="logins-host"></div>
            ${orphanProfilesNote()}
            ${
                state.loginsTruncated
                    ? '<p class="muted small">There are more accounts than are listed here; narrow the search.</p>'
                    : ""
            }
        `);

        const host = panel.querySelector("#logins-host");
        const paintLogins = () => {
            host.innerHTML = loginsTableHtml({
                logins: state.logins,
                query: state.loginQuery,
                emailEditUid: state.emailEditUid,
                lockedUid: session.user.uid
            });
            bindLoginActions(host);
        };

        paintLogins();
        panel.querySelector("#login-search").addEventListener("input", (event) => {
            state.loginQuery = event.target.value;
            // Only the table re-renders, so the caret keeps its place.
            paintLogins();
        });
        panel.querySelector("[data-reload-logins]").addEventListener("click", () => loadLogins());
    };

    const renderPanel = () => {        if (state.loading) {
            panel.innerHTML = '<p class="muted">Loading…</p>';
            return;
        }

        if (state.error) {
            panel.innerHTML = `<p class="alert error">${escapeHtml(describeDataError(state.error))}</p>`;
            return;
        }

        switch (state.tab) {
            case "version":
                if (!state.versionLoaded && !state.versionLoading) {
                    loadVersion();
                    paint('<h1>App update</h1><p class="muted">Loading…</p>');
                    return;
                }
                renderVersion();
                return;

            case "overview":
                paint(`
                    <h1>Overview</h1>
                    <p class="muted">
                        Signed in as
                        <strong>${escapeHtml(session.profile?.Username ?? session.user.email ?? "admin")}</strong>
                        · administrator
                    </p>
                    ${accountsOverviewHtml({ users: state.users, invites: state.invites })}
                `);
                return;

            case "users": {
                paint(`
                    <h1>Users</h1>
                    <p class="muted small">
                        Only accounts that have a profile document are listed. If someone is missing here,
                        their <code class="mono">users/&lt;uid&gt;</code> document does not exist — they can create
                        it themselves from the “account pending” screen after signing in.
                    </p>
                    <div class="filter-row">
                        <label for="user-search" class="muted small">Search</label>
                        <input id="user-search" type="search" placeholder="Username, email or uid" value="${escapeHtml(
                            state.userQuery
                        )}" />
                    </div>
                    <div id="users-host"></div>
                `);
                const usersHost = panel.querySelector("#users-host");
                const paintUsers = () => {
                    usersHost.innerHTML = usersTableHtml({
                        users: state.users,
                        query: state.userQuery,
                        editingUid: state.editingUid
                    });
                    bindUserActions(usersHost);
                };
                paintUsers();
                panel.querySelector("#user-search").addEventListener("input", (event) => {
                    state.userQuery = event.target.value;
                    // Only the table re-renders, so the caret keeps its place.
                    paintUsers();
                });
                return;
            }

            case "logins":
                renderLogins();
                return;

            case "pending":
                paint(`<h1>Needs attention</h1>${pendingTableHtml({
                    users: state.users,
                    editingUid: state.editingUid
                })}`);
                bindUserActions(panel);
                return;

            case "invites":
                renderInvites();
                return;

            default:
                paint('<p class="alert error">Unknown tab.</p>');
        }
    };

    tabsHost.addEventListener("click", (event) => {
        const button = event.target.closest("[data-tab]");
        if (!button) return;
        state.tab = button.dataset.tab;
        state.editingUid = null;
        // Remembered so "Back to dashboard" from a result returns here.
        rememberTab("admin", state.tab);
        // Drop any ?quiz= from an earlier deep link so a refresh can't resurrect it.
        syncPageUrl("/admin", { tab: state.tab });
        renderTabs();
        renderPanel();
    });

    const load = async () => {
        state.loading = true;
        state.error = null;
        renderPanel();

        try {
            // Accounts and invites only: the rules give admin no access to
            // quizzes, results or progress any more. The content collections stay
            // in `state` as empty arrays so the shared table builders keep a
            // single shape.
            const [users, invites] = await Promise.all([fetchAllUsers(), fetchInvites()]);

            Object.assign(state, {
                users,
                invites,
                usersById: new Map(users.map((user) => [user.id, user])),
                loading: false
            });
        } catch (error) {
            console.error("Admin data load failed", error);
            state.error = error;
            state.loading = false;
        }

        renderTabs();
        renderPanel();
    };

    renderTabs();
    load();
}

