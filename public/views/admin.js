import { escapeHtml } from "../html.js";
import { homeRoute } from "../session.js";
import { csvDocument, csvField, downloadText } from "../csv.js";
import { rememberTab, restoreTab, syncPageUrl } from "../tabs.js";
import { attachUsernameFeedback, cleanUsername, usernameProblem } from "../validate.js";
import {
    copyText,
    countQuizQuestions,
    createInvite,
    deleteInvite,
    deleteQuizWithQuestions,
    deleteResult,
    deleteUserProfile,
    describeDataError,
    fetchAllQuizzes,
    fetchAllResults,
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
    setQuizOfficial,
    toMillis,
    updateUserProfile,
    validVersion
} from "../data.js";

const ROLE_LABEL = { 0: "Student", 1: "Teacher", 2: "Pending" };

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
    { id: "pending", label: "Needs attention" },
    { id: "invites", label: "Invites" },
    { id: "quizzes", label: "Quizzes" },
    { id: "results", label: "Results" },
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
    if (role === 2) return { label: ROLE_LABEL[2], cls: "tag-warn" };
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

/** Accounts an admin should look at: no role, pending, or missing identity fields. */
export function needsRepair(profile) {
    if (!profile) return { bad: true, reasons: ["No profile document"] };
    const reasons = [];
    const role = typeof profile.Role === "number" ? profile.Role : null;
    if (role === null) reasons.push("Role missing");
    else if (role !== 0 && role !== 1) reasons.push(`Role is ${role} (pending/abnormal)`);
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

export function overviewHtml({ users, quizzes, results, invites, questionCounts, usersById }) {
    const students = users.filter((u) => u.Role === 0);
    const teachers = users.filter((u) => u.Role === 1);
    const admins = users.filter((u) => u.Admin === true);
    const flagged = users.filter((u) => needsRepair(u).bad);

    const percents = results
        .map((r) => (Number(r.total) > 0 ? Number(r.score) / Number(r.total) : null))
        .filter((v) => v !== null);
    const average = percents.length
        ? Math.round((percents.reduce((a, b) => a + b, 0) / percents.length) * 100)
        : null;

    const activeInvites = invites.filter((i) => inviteStatus(i) === "active").length;
    const lastAttempt = results.reduce((latest, r) => Math.max(latest, toMillis(r.submitted_at)), 0);

    const stats = [
        ["Users", users.length],
        ["Students", students.length],
        ["Teachers", teachers.length],
        ["Admins", admins.length],
        ["Needs attention", flagged.length],
        ["Quizzes", quizzes.length],
        ["Attempts", results.length],
        ["Average score", average === null ? "—" : `${average}%`],
        ["Active invites", activeInvites],
        ["Last attempt", lastAttempt ? stampText({ toMillis: () => lastAttempt }) : "—"]
    ];

    const issues = [];
    const deletedQuizResults = results.filter((r) => r.quizId && !quizzes.some((q) => q.id === r.quizId)).length;
    const noStudentResults = results.filter((r) => !hasProfile(usersById, r.studentId)).length;
    const orphaned = orphanResults(results, quizzes, usersById).length;
    const untitled = quizzes.filter((q) => quizName(q) === "(untitled)").length;
    const emptyQuizzes = quizzes.filter((q) => questionCounts.get(q.id) === 0).length;
    const unknownTeacher = quizzes.filter((q) => !usersById.has(q.teacherId)).length;
    const hiddenQuizzes = quizzes.filter((quiz) => !quizIsVisible(quiz)).length;

    if (flagged.length) issues.push(`${flagged.length} account(s) need a role or username fix.`);
    if (deletedQuizResults) issues.push(`${deletedQuizResults} result(s) point at a deleted quiz.`);
    if (noStudentResults) {
        issues.push(`${noStudentResults} result(s) belong to a student whose profile no longer exists.`);
    }
    if (untitled) issues.push(`${untitled} quiz(zes) have no name.`);
    if (emptyQuizzes) issues.push(`${emptyQuizzes} quiz(zes) have no questions.`);
    if (unknownTeacher) issues.push(`${unknownTeacher} quiz(zes) belong to an account that no longer exists.`);
    if (hiddenQuizzes) issues.push(`${hiddenQuizzes} quiz(zes) are hidden from students.`);

    const phantomProfiles = users.filter((u) => u.id && !looksLikeAuthUid(u.id)).length;
    if (phantomProfiles) {
        issues.push(
            `${phantomProfiles} profile document(s) have an ID that is not an account UID — no login can use them.`
        );
    }

    return `
        <div class="stat-grid">
            ${stats
                .map(
                    ([label, value]) => `
                    <div class="stat">
                        <span class="stat-value">${escapeHtml(String(value))}</span>
                        <span class="stat-label">${escapeHtml(label)}</span>
                    </div>`
                )
                .join("")}
        </div>
        <h3 class="section-title">Data health</h3>
        ${
            issues.length
                ? `<ul class="issues">${issues.map((i) => `<li>${escapeHtml(i)}</li>`).join("")}</ul>`
                : '<p class="empty">Nothing looks wrong.</p>'
        }
        ${
            orphaned
                ? `<p class="muted small">
                       ${orphaned} result(s) lost both their student profile and their quiz — nothing can
                       display them any more.
                   </p>
                   <button class="btn btn-ghost btn-small btn-danger" type="button" id="cleanup-orphans">
                       Delete ${orphaned} orphaned result(s)
                   </button>`
                : ""
        }
    `;
}

const ROLE_OPTIONS = [
    { value: 0, label: "Student" },
    { value: 1, label: "Teacher" },
    { value: 2, label: "Pending" }
];

/** Inline editor row, rendered under the edited account. */
export function userEditorHtml(user) {
    const role = typeof user.Role === "number" ? user.Role : 2;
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
                                ${ROLE_OPTIONS.map(
                                    (option) =>
                                        `<option value="${option.value}"${
                                            role === option.value ? " selected" : ""
                                        }>${option.label}</option>`
                                ).join("")}
                            </select>
                        </div>
                        <div class="field">
                            <label>Admin</label>
                            <label class="checkbox-row">
                                <input name="admin" type="checkbox"${user.Admin === true ? " checked" : ""} />
                                Can manage users, quizzes and results
                            </label>
                        </div>
                    </div>
                    <p class="muted small" data-admin-role-hint hidden>
                        Admins are saved with the Teacher role — only Role 1 may publish a class code.
                    </p>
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

export function usersTableHtml({ users, attemptsByStudent, query = "", editingUid = null }) {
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
            const attempts = attemptsByStudent.get(user.id) ?? { count: 0, last: 0 };
            const classes = Array.isArray(user.TeacherID) ? user.TeacherID.length : 0;
            const name = String(user.Username ?? "").trim() || "(no username)";
            const editing = editingUid === user.id;

            return `
                <tr${editing ? ' class="is-editing"' : ""}>
                    <td>${escapeHtml(name)}</td>
                    <td class="muted" data-l="Email">${escapeHtml(user.Email ?? "—")}</td>
                    <td data-l="Role"><span class="tag ${role.cls}">${role.label}</span>${
                        user.Admin === true ? ' <span class="tag tag-taken">Admin</span>' : ""
                    }${user.id && !looksLikeAuthUid(user.id) ? ' <span class="tag tag-warn">not an account ID</span>' : ""}</td>
                    <td data-l="Classes">${classes}</td>
                    <td data-l="Attempts">${attempts.count}</td>
                    <td class="muted" data-l="Last attempt">${attempts.last ? escapeHtml(stampText({ toMillis: () => attempts.last })) : "—"}</td>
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
                    <tr><th>Username</th><th>Email</th><th>Role</th><th>Classes</th><th>Attempts</th><th>Last attempt</th><th></th></tr>
                </thead>
                <tbody>${rows}</tbody>
            </table>
        </div>
        <p class="muted small">${filtered.length} of ${users.length} account(s).</p>
    `;
}

export function pendingTableHtml({ users, results, editingUid = null }) {
    const flagged = users.map((user) => ({ user, ...needsRepair(user) })).filter((entry) => entry.bad);

    if (flagged.length === 0) {
        return '<p class="empty">Every account has a role and a username.</p>';
    }

    const attemptsByStudent = new Map();
    for (const result of results) {
        attemptsByStudent.set(result.studentId, (attemptsByStudent.get(result.studentId) ?? 0) + 1);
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
                <td data-l="Attempts">${attemptsByStudent.get(user.id) ?? 0}</td>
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
                        <button class="btn btn-ghost btn-small" type="button"
                                data-official="${escapeHtml(quiz.id)}"
                                data-next-official="${quizIsOfficial(quiz) ? "0" : "1"}"
                                data-quiz-label="${escapeHtml(quizName(quiz))}">${
                                    quizIsOfficial(quiz) ? "Unmark official" : "Mark official"
                                }</button>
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

export function resultsAdminHtml({ results, quizzes, usersById, quizFilter = "" }) {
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
                        )}&from=admin">Review</a>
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
        tab: restoreTab("admin", "overview", ctx.params?.tab || (ctx.params?.quiz ? "results" : "")),
        users: [],
        quizzes: [],
        results: [],
        invites: [],
        questionCounts: new Map(),
        usersById: new Map(),
        userQuery: "",
        quizFilter: ctx.params?.quiz ?? "",
        editingUid: null,
        version: null,
        versionFile: null,
        versionLoaded: false,
        versionLoading: false,
        versionError: null,
        notice: null,
        actionError: null,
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
    syncPageUrl("/admin", {
        tab: state.tab,
        quiz: state.tab === "results" ? state.quizFilter : ""
    });

    const attemptsByStudent = () => {
        const map = new Map();
        for (const result of state.results) {
            const entry = map.get(result.studentId) ?? { count: 0, last: 0 };
            entry.count += 1;
            entry.last = Math.max(entry.last, toMillis(result.submitted_at));
            map.set(result.studentId, entry);
        }
        return map;
    };

    const attemptsByQuiz = () => {
        const map = new Map();
        for (const result of state.results) map.set(result.quizId, (map.get(result.quizId) ?? 0) + 1);
        return map;
    };

    /** Tab counters, so the sidebar says how much is behind each section. */
    const tabCount = (id) => {
        if (state.loading || state.error) return null;
        if (id === "users") return state.users.length;
        if (id === "pending") return state.users.filter((user) => needsRepair(user).bad).length;
        if (id === "invites") return state.invites.filter((invite) => inviteStatus(invite) === "active").length;
        if (id === "quizzes") return state.quizzes.length;
        if (id === "results") return state.results.length;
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

    const statusBlock = () => {
        if (state.actionError) return `<p class="alert error" role="alert">${escapeHtml(state.actionError)}</p>`;
        if (state.notice) return `<p class="alert ok" role="status">${escapeHtml(state.notice)}</p>`;
        return "";
    };

    /** Sets panel content with the status banner on top. */
    const paint = (html) => {
        panel.innerHTML = statusBlock() + html;
    };

    const setNotice = (text) => {
        state.notice = text;
        state.actionError = null;
    };

    const setActionError = (text) => {
        state.actionError = text;
        state.notice = null;
    };

    /** Shared write path: clears status, runs the mutation, reloads, reports. */
    const runAction = async (label, action) => {
        state.notice = null;
        state.actionError = null;
        try {
            const result = await action();
            setNotice(result || `${label} saved.`);
            state.editingUid = null;
            await load({ keepStatus: true });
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
                    window.alert(describeDataError(error));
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
                    window.alert(describeDataError(error));
                    button.disabled = false;
                    button.textContent = "Delete";
                }
            });
        });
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

            <p class="alert ok hidden" id="created" role="status"></p>

            <h3 class="section-title">Existing invites</h3>
            <div id="invites-host">${invitesTableHtml(state.invites, state.usersById)}</div>
        `;

        const form = panel.querySelector("#invite-form");
        const errorBox = form.querySelector(".alert.error");
        const submit = form.querySelector("button[type=submit]");
        const created = panel.querySelector("#created");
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

                const link = inviteLink(code);
                created.innerHTML = `Invite <code class="mono">${escapeHtml(code)}</code> created.
                    <br /><input class="invite-link" type="text" readonly value="${escapeHtml(link)}" />`;
                created.classList.remove("hidden");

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

        created.addEventListener("focusin", (event) => {
            if (event.target instanceof HTMLInputElement && event.target.classList.contains("invite-link")) {
                event.target.select();
            }
        });

        bindInviteRows(list);
    };

    /** Handles the edit / quick-role controls shared by the Users and Pending tabs. */
    const bindUserActions = (host) => {
        host.querySelectorAll("[data-edit-uid]").forEach((button) => {
            button.addEventListener("click", () => {
                state.editingUid = state.editingUid === button.dataset.editUid ? null : button.dataset.editUid;
                state.notice = null;
                state.actionError = null;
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

            // Ticking Admin forces Teacher on save; mirror that in the form so the
            // visible selection can never disagree with what is written.
            const roleHint = form.querySelector("[data-admin-role-hint]");
            const syncAdminRole = () => {
                form.role.disabled = form.admin.checked;
                if (form.admin.checked) form.role.value = "1";
                if (roleHint) roleHint.hidden = !form.admin.checked;
            };
            form.admin.addEventListener("change", syncAdminRole);
            syncAdminRole();

            form.addEventListener("submit", async (event) => {
                event.preventDefault();
                const uid = form.dataset.editForm;
                const user = state.usersById.get(uid);
                const username = cleanUsername(form.username.value);
                const originalName = String(user?.Username ?? "").trim();
                const admin = form.admin.checked;
                // Admin is a flag, not a role, and the rules only let Role 1
                // publish a class code — so an admin on Role 0 would hit a
                // permission error the first time they pressed "Generate code".
                const role = admin ? 1 : Number(form.role.value);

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

                const wasAdmin = user?.Admin === true;
                if (uid === session.user.uid && wasAdmin && !admin) {
                    if (!window.confirm("Remove your own admin access? You will lose this page immediately.")) return;
                }
                if (!wasAdmin && admin) {
                    const extra =
                        Number(user?.Role) === 1
                            ? ""
                            : `\n\nTheir role will also be set to Teacher — an admin on any other role cannot publish a class code.`;
                    if (!window.confirm(`Give “${username}” full admin access — users, quizzes and results?${extra}`)) return;
                }

                // Leaving a student/staff role drops the fields that role owned
                // (class memberships, class code). Say so before it happens.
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
                    await updateUserProfile(
                        uid,
                        { Username: username, Role: role, Admin: admin },
                        { current: user }
                    );
                    return `Saved “${username}”.`;
                });

                // Losing your own admin flag invalidates this page.
                if (uid === session.user.uid && !session.isAdmin) {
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
                    ${overviewHtml({
                        users: state.users,
                        quizzes: state.quizzes,
                        results: state.results,
                        invites: state.invites,
                        questionCounts: state.questionCounts,
                        usersById: state.usersById
                    })}
                `);

                panel.querySelector("#cleanup-orphans")?.addEventListener("click", async (event) => {
                    const targets = orphanResults(state.results, state.quizzes, state.usersById);
                    if (targets.length === 0) return;

                    const confirmed = window.confirm(
                        `Delete ${targets.length} result(s)?\n\n` +
                            "Each one has no student profile and no quiz left, so nothing can display it.\n\n" +
                            "This cannot be undone."
                    );
                    if (!confirmed) return;

                    const button = event.currentTarget;
                    button.disabled = true;
                    button.textContent = "Deleting…";
                    await runAction("Orphan cleanup", async () => {
                        for (const result of targets) await deleteResult(result.id);
                        return `Deleted ${targets.length} orphaned result(s).`;
                    });
                });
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
                        attemptsByStudent: attemptsByStudent(),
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

            case "pending":
                paint(`<h1>Needs attention</h1>${pendingTableHtml({
                    users: state.users,
                    results: state.results,
                    editingUid: state.editingUid
                })}`);
                bindUserActions(panel);
                return;

            case "invites":
                renderInvites();
                return;

            case "quizzes":
                paint(`<h1>All quizzes</h1>${quizzesAdminHtml({
                    quizzes: state.quizzes,
                    questionCounts: state.questionCounts,
                    attemptsByQuiz: attemptsByQuiz(),
                    usersById: state.usersById
                })}`);

                panel.querySelectorAll("[data-quiz-results]").forEach((button) => {
                    button.addEventListener("click", () => {
                        state.quizFilter = button.dataset.quizResults;
                        state.tab = "results";
                        rememberTab("admin", state.tab);
                        syncPageUrl("/admin", { tab: state.tab, quiz: state.quizFilter });
                        renderTabs();
                        renderPanel();
                    });
                });

                panel.querySelectorAll("[data-official]").forEach((button) => {
                    button.addEventListener("click", async () => {
                        const quizId = button.dataset.official;
                        const next = button.dataset.nextOfficial === "1";
                        const label = button.dataset.quizLabel;

                        const message = next
                            ? `Mark “${label}” official?\n\nEvery student can then play it without joining a class.`
                            : `Unmark “${label}” as official?\n\nIt goes back to being playable only by classes that joined its owner.`;
                        if (!window.confirm(message)) return;

                        button.disabled = true;
                        await runAction("Official flag", async () => {
                            await setQuizOfficial(quizId, next);
                            return `“${label}” is ${next ? "now" : "no longer"} official.`;
                        });
                    });
                });

                panel.querySelectorAll("[data-delete-quiz]").forEach((button) => {
                    button.addEventListener("click", async () => {
                        const quizId = button.dataset.deleteQuiz;
                        const label = button.dataset.quizLabel;
                        const questions = button.dataset.quizQuestions;
                        const attempts = state.results.filter((result) => result.quizId === quizId).length;

                        const warning =
                            `Delete “${label}” and its ${questions} question(s)?` +
                            (attempts
                                ? `\n\n${attempts} recorded result(s) will stay, but they will no longer show a quiz name.`
                                : "") +
                            "\n\nThis cannot be undone.";

                        if (!window.confirm(warning)) return;

                        button.disabled = true;
                        button.textContent = "Deleting…";
                        await runAction("Quiz delete", async () => {
                            await deleteQuizWithQuestions(quizId);
                            return `Deleted “${label}”.`;
                        });
                    });
                });
                return;

            case "results":
                paint(`<h1>All results</h1>
                    <div class="filter-row">
                        <button class="btn btn-ghost btn-small" type="button" id="export-results">Export CSV</button>
                    </div>
                    ${resultsAdminHtml({
                        results: state.results,
                        quizzes: state.quizzes,
                        usersById: state.usersById,
                        quizFilter: state.quizFilter
                    })}`);

                panel.querySelector("#admin-quiz-filter")?.addEventListener("change", (event) => {
                    state.quizFilter = event.target.value;
                    syncPageUrl("/admin", { tab: "results", quiz: state.quizFilter });
                    renderPanel();
                });

                panel.querySelector("#export-results")?.addEventListener("click", () => {
                    const csv = resultsCsv({
                        results: state.results,
                        quizzes: state.quizzes,
                        usersById: state.usersById,
                        quizFilter: state.quizFilter
                    });
                    const stamp = new Date().toISOString().slice(0, 10);
                    const scope = state.quizFilter ? "quiz" : "all";
                    downloadText(`results-${scope}-${stamp}.csv`, csv);
                    setNotice("CSV exported.");
                    renderPanel();
                });

                panel.querySelectorAll("[data-delete-result]").forEach((button) => {
                    button.addEventListener("click", async () => {
                        const resultId = button.dataset.deleteResult;
                        if (!window.confirm("Delete this result? The student will no longer see this attempt. This cannot be undone.")) return;

                        button.disabled = true;
                        button.textContent = "Deleting…";
                        await runAction("Result delete", async () => {
                            await deleteResult(resultId);
                            return "Result deleted.";
                        });
                    });
                });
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
        syncPageUrl("/admin", {
            tab: state.tab,
            quiz: state.tab === "results" ? state.quizFilter : ""
        });
        renderTabs();
        renderPanel();
    });

    const load = async ({ keepStatus = false } = {}) => {
        state.loading = true;
        state.error = null;
        if (!keepStatus) {
            state.notice = null;
            state.actionError = null;
        }
        renderPanel();

        try {
            const [users, quizzes, results, invites] = await Promise.all([
                fetchAllUsers(),
                fetchAllQuizzes(),
                fetchAllResults(),
                fetchInvites()
            ]);

            const questionCounts = await countQuizQuestions(quizzes.map((quiz) => quiz.id));

            Object.assign(state, {
                users,
                quizzes,
                results,
                invites,
                questionCounts,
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
