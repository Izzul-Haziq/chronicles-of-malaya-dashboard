import { escapeHtml } from "../html.js";
import { rememberTab, restoreTab, syncPageUrl } from "../tabs.js";
import { filterResultsByStudent, pagerHtml, sortHeader, sortOptionsHtml, sortResults } from "../tables.js";
import {
    copyText,
    countQuizQuestions,
    createJoinCode,
    deleteQuizWithQuestions,
    describeDataError,
    fetchRoster,
    fetchTeacherQuizzes,
    fetchTeacherResults,
    fetchUsersByIds,
    formatDateTime,
    quizAttemptLimit,
    quizIsVisible,
    quizReviewStatus,
    removeStudentFromClass,
    toMillis
} from "../data.js";

function quizName(quiz) {
    const name = typeof quiz?.name === "string" ? quiz.name.trim() : "";
    return name === "" ? "(untitled)" : name;
}

/**
 * Where the quiz stands with the coordinator. A draft or pending quiz is hidden
 * from students, so the teacher needs to see that here rather than wonder why
 * nobody played it.
 */
function reviewTag(quiz) {
    const status = quizReviewStatus(quiz);
    if (status === "approved") return quizIsVisible(quiz) ? "" : ' <span class="tag tag-warn">Hidden</span>';
    if (status === "pending") return ' <span class="tag tag-warn">Awaiting review</span>';
    if (status === "rejected") return ' <span class="tag tag-warn">Rejected</span>';
    return ' <span class="tag tag-warn">Draft</span>';
}

/** Distinguishes a quiz with a blank name from one whose document is gone. */
function quizCell(quiz) {
    if (!quiz) return '<span class="muted">Deleted quiz</span>';
    return escapeHtml(quizName(quiz));
}

function scoreText(result) {
    const score = Number(result.score);
    const total = Number(result.total);
    if (!Number.isFinite(total) || total <= 0) return Number.isFinite(score) ? String(score) : "—";
    return `${score} / ${total} (${Math.round((score / total) * 100)}%)`;
}

function percentOf(result) {
    const score = Number(result.score);
    const total = Number(result.total);
    return total > 0 && Number.isFinite(score) ? score / total : null;
}

/** Formats epoch millis with the same helper used for Firestore Timestamps. */
function stampText(ms) {
    return ms ? formatDateTime({ toMillis: () => ms, toDate: () => new Date(ms) }) : "—";
}

export function attemptsByQuizMap(results) {
    const map = new Map();
    for (const result of results) map.set(result.quizId, (map.get(result.quizId) ?? 0) + 1);
    return map;
}

export function attemptsByStudentMap(results) {
    const map = new Map();
    for (const result of results) {
        const entry = map.get(result.studentId) ?? { count: 0, last: 0 };
        entry.count += 1;
        entry.last = Math.max(entry.last, toMillis(result.submitted_at));
        map.set(result.studentId, entry);
    }
    return map;
}

export function summaryHtml({ roster, quizzes, results }) {
    const percents = results.map(percentOf).filter((value) => value !== null);
    const average = percents.length
        ? Math.round((percents.reduce((sum, value) => sum + value, 0) / percents.length) * 100)
        : null;
    const lastAttempt = results.reduce((latest, result) => Math.max(latest, toMillis(result.submitted_at)), 0);

    return `
        <dt>Students</dt><dd>${roster.length}</dd>
        <dt>Quizzes</dt><dd>${quizzes.length}</dd>
        <dt>Attempts</dt><dd>${results.length}</dd>
        <dt>Average score</dt><dd>${average === null ? "—" : `${average}%`}</dd>
        <dt>Last attempt</dt><dd>${escapeHtml(stampText(lastAttempt))}</dd>
    `;
}

export function quizzesTableHtml({ quizzes, questionCounts, attemptsByQuiz }) {
    if (quizzes.length === 0) {
        return '<p class="empty">No quizzes yet. Use “New quiz” to create one.</p>';
    }

    const rows = quizzes
        .map((quiz) => {
            const questions = questionCounts.get(quiz.id);
            const id = encodeURIComponent(quiz.id);
            const limit = quizAttemptLimit(quiz);
            // Attempts here are per quiz across the whole class; the limit is per
            // student, so show it separately instead of trying to combine them.
            const attemptsCell = `${attemptsByQuiz.get(quiz.id) ?? 0}${
                limit ? ` <span class="muted small">· ${limit}/student</span>` : ""
            }`;
            return `
                <tr>
                    <td>${escapeHtml(quizName(quiz))}${reviewTag(quiz)}</td>
                    <td data-l="Questions">${questions === null || questions === undefined ? "—" : questions}</td>
                    <td data-l="Attempts">${attemptsCell}</td>
                    <td class="muted" data-l="Updated">${escapeHtml(formatDateTime(quiz.updated_at))}</td>
                    <td class="row-actions">
                        <a class="btn btn-ghost btn-small" href="#/quiz-editor?quizId=${id}&attempts=${
                            attemptsByQuiz.get(quiz.id) ?? 0
                        }">Edit</a>
                        <a class="btn btn-ghost btn-small" href="#/teacher?quiz=${id}">Results</a>
                        <a class="btn btn-ghost btn-small" href="#/report/quiz?quizId=${id}">Report</a>
                        <button class="btn btn-ghost btn-small btn-danger" type="button" data-delete="${escapeHtml(quiz.id)}">Delete</button>
                    </td>
                </tr>
            `;
        })
        .join("");

    return `
        <div class="table-scroll">
            <table class="table">
                <thead><tr><th>Quiz</th><th>Questions</th><th>Attempts</th><th>Updated</th><th></th></tr></thead>
                <tbody>${rows}</tbody>
            </table>
        </div>
    `;
}

export function rosterTableHtml({ roster, attemptsByStudent }) {
    if (roster.length === 0) {
        return '<p class="empty">No students have joined yet. Share your class code above.</p>';
    }

    const rows = roster
        .slice()
        // Newest join first; Register_Timestamp is missing on hand-made documents.
        .sort(
            (a, b) =>
                toMillis(b.Register_Timestamp) - toMillis(a.Register_Timestamp) ||
                String(a.Username ?? "").localeCompare(String(b.Username ?? ""))
        )
        .map((student) => {
            const attempts = attemptsByStudent.get(student.id) ?? { count: 0, last: 0 };
            return `
                <tr>
                    <td>${escapeHtml(student.Username ?? "(no username)")}</td>
                    <td class="muted" data-l="Email">${escapeHtml(student.Email ?? "—")}</td>
                    <td data-l="Attempts">${attempts.count}</td>
                    <td class="muted" data-l="Last attempt">${escapeHtml(stampText(attempts.last))}</td>
                    <td class="row-actions">
                        <a class="btn btn-ghost btn-small" href="#/report/student?uid=${encodeURIComponent(
                            student.id
                        )}">Report</a>
                        <a class="btn btn-ghost btn-small" href="#/progress?uid=${encodeURIComponent(
                            student.id
                        )}">Game progress</a>
                        <button class="btn btn-ghost btn-small btn-danger" type="button"
                                data-remove-student="${escapeHtml(student.id)}"
                                data-student-name="${escapeHtml(String(student.Username ?? "").trim())}">Remove</button>
                    </td>
                </tr>
            `;
        })
        .join("");

    return `
        <div class="table-scroll">
            <table class="table">
                <thead><tr><th>Student</th><th>Email</th><th>Attempts</th><th>Last attempt</th><th></th></tr></thead>
                <tbody>${rows}</tbody>
            </table>
        </div>
        <p class="muted small">
            Removing a student takes them off your roster — their profile, and every result they already
            have with you, stay intact.
        </p>
    `;
}

export function resultsTableHtml({
    results,
    quizzes,
    quizFilter,
    studentLabel,
    sort = { key: "submitted", dir: "desc" },
    query = "",
    page = 1,
    pageSize = 25
}) {
    if (results.length === 0) {
        return '<p class="empty">No attempts recorded yet.</p>';
    }

    const quizOptions = quizzes
        .slice()
        .sort((a, b) => quizName(a).localeCompare(quizName(b)))
        .map(
            (quiz) =>
                `<option value="${escapeHtml(quiz.id)}"${
                    quizFilter === quiz.id ? " selected" : ""
                }>${escapeHtml(quizName(quiz))}</option>`
        )
        .join("");

    const byQuiz = quizFilter ? results.filter((result) => result.quizId === quizFilter) : results;
    const filtered = filterResultsByStudent(byQuiz, query, studentLabel);
    const ordered = sortResults(filtered, sort);

    const total = ordered.length;
    const pages = Math.max(1, Math.ceil(total / pageSize));
    const current = Math.min(Math.max(1, Number(page) || 1), pages);
    const start = (current - 1) * pageSize;
    const visible = ordered.slice(start, start + pageSize);

    const rows = visible
        .map((result) => {
            const quiz = quizzes.find((entry) => entry.id === result.quizId);
            return `
                <tr>
                    <td>${escapeHtml(studentLabel(result.studentId))}</td>
                    <td data-l="Quiz">${quizCell(quiz)}</td>
                    <td data-l="Score">${escapeHtml(scoreText(result))}</td>
                    <td class="muted" data-l="Submitted">${escapeHtml(formatDateTime(result.submitted_at))}</td>
                    <td class="row-actions">
                        <a class="btn btn-ghost btn-small" href="#/result?resultId=${encodeURIComponent(
                            result.id
                        )}&from=teacher">Review</a>
                    </td>
                </tr>
            `;
        })
        .join("");

    const emptyFilter = total === 0
        ? `<p class="empty">${
              query.trim() ? "No attempts match that student name." : "No attempts for this quiz yet."
          }</p>`
        : "";

    return `
        <div class="filter-row">
            <label for="quiz-filter" class="muted small">Filter by quiz</label>
            <select id="quiz-filter">
                <option value="">All quizzes</option>
                ${quizOptions}
            </select>

            <label for="student-filter" class="muted small">Student</label>
            <input id="student-filter" type="search" placeholder="Name" value="${escapeHtml(query)}" />

            <label for="sort-select" class="muted small sort-wide-hidden">Sort</label>
            <select id="sort-select" class="sort-wide-hidden">
                ${sortOptionsHtml(sort)}
            </select>
        </div>
        ${emptyFilter}
        <div class="table-scroll">
            <table class="table">
                <thead>
                    <tr>
                        <th>Student</th>
                        <th>Quiz</th>
                        <th>${sortHeader("score", "Score", sort)}</th>
                        <th>${sortHeader("submitted", "Submitted", sort)}</th>
                        <th></th>
                    </tr>
                </thead>
                <tbody>${rows}</tbody>
            </table>
        </div>
        ${pagerHtml({ total, page: current, pageSize })}
    `;
}

const TABS = [
    { id: "overview", label: "Overview" },
    { id: "results", label: "Results" },
    { id: "roster", label: "Roster" }
];

export function mount(root, ctx) {
    const { session } = ctx;
    const teacherUid = session.user.uid;

    // A quiz deep link (#/teacher?quiz=<id>) means "show me those results".
    const initialTab = restoreTab(
        "teacher",
        "overview",
        ctx.params?.tab || (ctx.params?.quiz ? "results" : "")
    );

    const state = {
        tab: TABS.some((tab) => tab.id === initialTab) ? initialTab : "overview",
        roster: [],
        quizzes: [],
        results: [],
        profiles: new Map(),
        questionCounts: new Map(),
        quizFilter: ctx.params?.quiz ?? "",
        sort: { key: "submitted", dir: "desc" },
        studentQuery: "",
        page: 1,
        loading: true,
        error: null,
        codeNotice: "",
        codeError: ""
    };

    const PAGE_SIZE = 25;

    const classCode = () => String(session.profile?.TeacherCode ?? "").trim();
    const studentLabel = (uid) => state.profiles.get(uid)?.Username?.trim() || "(unknown student)";

    const tabCount = (id) => {
        if (id === "results") return state.results.length;
        if (id === "roster") return state.roster.length;
        return null;
    };

    // ---------------------------------------------------------------- markup

    const navHtml = () => `
        <nav class="tabs tabs-nav" id="teacher-tabs" aria-label="Teacher dashboard sections">
            ${TABS.map((tab) => {
                const active = tab.id === state.tab;
                const count = state.loading || state.error ? null : tabCount(tab.id);
                return `
                    <button class="tab${active ? " is-active" : ""}" type="button" data-tab="${tab.id}"
                            aria-current="${active ? "page" : "false"}">${escapeHtml(tab.label)}${
                        count ? `<span class="tab-count">${count}</span>` : ""
                    }</button>
                `;
            }).join("")}
        </nav>
    `;

    const overviewMarkup = () => `
        <section class="card card-hero">
            <h1>Welcome, ${escapeHtml(session.profile?.Username ?? session.user.email ?? "teacher")}</h1>
            <p class="muted">Your class at a glance.</p>
            <dl class="stat-tiles">${summaryHtml(state)}</dl>
        </section>

        <section class="card">
            <h2>Class code</h2>
            <p class="muted">Students join your class with this code, in the game or on this site.</p>
            <div class="code-row">
                <p class="code-display">${escapeHtml(classCode() || "No code yet")}</p>
                <div class="form-actions">
                    <button class="btn" type="button" id="new-code">
                        ${classCode() ? "Generate new code" : "Generate code"}
                    </button>
                    <button class="btn btn-ghost" type="button" id="copy-code"${
                        classCode() ? "" : " disabled"
                    }>Copy code</button>
                </div>
            </div>
            ${state.codeError ? `<p class="alert error" role="alert">${escapeHtml(state.codeError)}</p>` : ""}
            ${state.codeNotice ? `<p class="alert ok" role="status">${escapeHtml(state.codeNotice)}</p>` : ""}
            <p class="muted small">Generating a new code stops the old one from working.</p>
        </section>

        <section class="card">
            <h2>My quizzes</h2>
            <p class="muted">Create a quiz here, or edit an existing one. Saves keep the document shape the game reads.</p>
            <p><a class="btn" href="#/quiz-editor">+ New quiz</a></p>
            ${quizzesTableHtml({
                quizzes: state.quizzes,
                questionCounts: state.questionCounts,
                attemptsByQuiz: attemptsByQuizMap(state.results)
            })}
        </section>
    `;

    const resultsMarkup = () => `
        <section class="card">
            <h1>Results</h1>
            <p class="muted">Every attempt your students have recorded. Click Score or Submitted to re-sort.</p>
            ${resultsTableHtml({
                results: state.results,
                quizzes: state.quizzes,
                quizFilter: state.quizFilter,
                studentLabel,
                sort: state.sort,
                query: state.studentQuery,
                page: state.page,
                pageSize: PAGE_SIZE
            })}
        </section>
    `;

    const rosterMarkup = () => `
        <section class="card">
            <h1>Class roster</h1>
            <p class="muted">Everyone who joined with your class code.</p>
            ${rosterTableHtml({
                roster: state.roster,
                attemptsByStudent: attemptsByStudentMap(state.results)
            })}
        </section>
    `;

    const bodyHtml = () => {
        if (state.error) {
            return `<section class="card"><p class="alert error">${escapeHtml(
                describeDataError(state.error)
            )}</p></section>`;
        }
        if (state.loading) {
            return '<section class="card"><p class="muted">Loading…</p></section>';
        }

        if (state.tab === "results") return resultsMarkup();
        if (state.tab === "roster") return rosterMarkup();
        return overviewMarkup();
    };

    // -------------------------------------------------------------- bindings

    const onNewCode = async (event) => {
        const button = event.currentTarget;
        if (classCode() && !window.confirm("Generate a new class code? The current code will stop working.")) {
            return;
        }

        state.codeNotice = "";
        state.codeError = "";
        button.disabled = true;
        button.textContent = "Generating…";

        try {
            const code = await createJoinCode();
            state.codeNotice = `New class code: ${code}`;
            renderPage();
        } catch (error) {
            console.error("Could not generate a join code", error);
            state.codeError = describeDataError(error);
            renderPage();
        }
    };

    const onCopyCode = async (event) => {
        const code = classCode();
        if (!code) return;
        const button = event.currentTarget;
        const copied = await copyText(code);
        if (copied) {
            button.textContent = "Copied";
            setTimeout(() => (button.textContent = "Copy code"), 1500);
        }
    };

    const bindQuizzes = () => {
        root.querySelectorAll("[data-delete]").forEach((button) => {
            button.addEventListener("click", async () => {
                const quizId = button.dataset.delete;
                const quiz = state.quizzes.find((entry) => entry.id === quizId);
                const attempts = state.results.filter((result) => result.quizId === quizId).length;
                const warning =
                    `Delete “${quizName(quiz)}” and all of its questions?` +
                    (attempts
                        ? `\n\nIts ${attempts} recorded result(s) will stay, but they will no longer show a quiz name.`
                        : "");

                if (!window.confirm(warning)) return;

                button.disabled = true;
                button.textContent = "Deleting…";
                try {
                    await deleteQuizWithQuestions(quizId);
                    await load();
                } catch (error) {
                    console.error("Delete quiz failed", error);
                    window.alert(describeDataError(error));
                    button.disabled = false;
                    button.textContent = "Delete";
                }
            });
        });
    };

    const bindResults = () => {
        root.querySelector("#quiz-filter")?.addEventListener("change", (event) => {
            state.quizFilter = event.target.value;
            state.page = 1;
            syncPageUrl("/teacher", { tab: "results", quiz: state.quizFilter });
            renderPage();
            root.querySelector("#quiz-filter")?.focus();
        });

        const studentInput = root.querySelector("#student-filter");
        if (studentInput) {
            studentInput.addEventListener("input", (event) => {
                state.studentQuery = event.target.value;
                state.page = 1;
                renderPage();
                // The whole page is re-rendered, so put the caret back where it was.
                const again = root.querySelector("#student-filter");
                again?.focus();
                again?.setSelectionRange(again.value.length, again.value.length);
            });
        }

        root.querySelector("#sort-select")?.addEventListener("change", (event) => {
            const [key, dir] = String(event.target.value).split(":");
            state.sort = { key, dir };
            state.page = 1;
            renderPage();
        });

        root.querySelectorAll("[data-sort]").forEach((button) => {
            button.addEventListener("click", () => {
                const key = button.dataset.sort;
                state.sort =
                    state.sort.key === key
                        ? { key, dir: state.sort.dir === "asc" ? "desc" : "asc" }
                        : { key, dir: "desc" };
                state.page = 1;
                renderPage();
            });
        });

        root.querySelectorAll("[data-page]").forEach((button) => {
            button.addEventListener("click", () => {
                state.page += button.dataset.page === "next" ? 1 : -1;
                renderPage();
            });
        });
    };

    const bindRoster = () => {
        root.querySelectorAll("[data-remove-student]").forEach((button) => {
            button.addEventListener("click", async () => {
                const studentUid = button.dataset.removeStudent;
                const name = button.dataset.studentName || "this student";
                const attempts = state.results.filter((result) => result.studentId === studentUid).length;

                const warning =
                    `Remove ${name} from your class?` +
                    (attempts
                        ? `\n\nTheir ${attempts} result(s) stay in Results, with their username intact.`
                        : "") +
                    "\n\nThey can rejoin with your class code at any time.";

                if (!window.confirm(warning)) return;

                button.disabled = true;
                button.textContent = "Removing…";
                try {
                    await removeStudentFromClass(studentUid);
                    await load();
                } catch (error) {
                    console.error("Remove student failed", error);
                    window.alert(describeDataError(error));
                    button.disabled = false;
                    button.textContent = "Remove";
                }
            });
        });
    };

    const renderPage = () => {
        root.innerHTML = `
            <div class="page-with-nav">
                ${navHtml()}
                <div class="page-body">${bodyHtml()}</div>
            </div>
        `;

        root.querySelector("#teacher-tabs").addEventListener("click", (event) => {
            const button = event.target.closest("[data-tab]");
            if (!button) return;
            state.tab = button.dataset.tab;
            state.codeNotice = "";
            rememberTab("teacher", state.tab);
            syncPageUrl("/teacher", {
                tab: state.tab,
                quiz: state.tab === "results" ? state.quizFilter : ""
            });
            renderPage();
        });

        root.querySelector("#new-code")?.addEventListener("click", onNewCode);
        root.querySelector("#copy-code")?.addEventListener("click", onCopyCode);
        bindQuizzes();
        bindResults();
        bindRoster();
    };

    // ------------------------------------------------------------------ data

    const load = async () => {
        state.loading = true;
        state.error = null;
        renderPage();

        try {
            const [roster, quizzes, results] = await Promise.all([
                fetchRoster(teacherUid),
                fetchTeacherQuizzes(teacherUid),
                fetchTeacherResults(teacherUid)
            ]);

            Object.assign(state, { roster, quizzes, results });

            const knownStudents = new Set(roster.map((student) => student.id));
            const unknownStudentIds = results
                .map((result) => result.studentId)
                .filter((uid) => uid && !knownStudents.has(uid));

            const [profiles, counts] = await Promise.all([
                fetchUsersByIds(unknownStudentIds),
                countQuizQuestions(quizzes.map((quiz) => quiz.id))
            ]);

            for (const student of roster) profiles.set(student.id, student);
            state.profiles = profiles;
            state.questionCounts = counts;
        } catch (error) {
            console.error("Failed to load teacher dashboard", error);
            state.error = error;
        }

        state.loading = false;
        renderPage();
    };

    // Keep the remembered tab so the sidebar survives a trip to a quiz editor.
    rememberTab("teacher", state.tab);
    syncPageUrl("/teacher", {
        tab: state.tab,
        quiz: state.tab === "results" ? state.quizFilter : ""
    });

    load();
}
