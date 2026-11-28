// Academic coordinator console: quiz, result and story-progress oversight.
//
// This is the content half of what used to be a single admin page. Admin keeps
// accounts, invites and the app-update document (#/admin); the coordinator owns
// everything a student actually consumes. The tables reuse the builders admin
// used, so the two pages cannot drift apart visually.

import { escapeHtml } from "../html.js";
import { rememberTab, restoreTab, syncPageUrl } from "../tabs.js";
import { downloadText } from "../csv.js";
import {
    REVIEW,
    countQuizQuestions,
    deleteQuizWithQuestions,
    deleteResult,
    describeDataError,
    fetchAllQuizzes,
    fetchAllResults,
    fetchAllUsers,
    fetchQuizReports,
    fetchQuizzesByReviewStatus,
    reportReasonLabel,
    setQuizOfficial,
    setQuizReportStatus,
    setQuizReview,
    toMillis
} from "../data.js";
import { orphanResults, overviewHtml, quizzesAdminHtml, resultsAdminHtml, resultsCsv } from "./admin.js";

const TABS = [
    { id: "overview", label: "Overview" },
    { id: "review", label: "Review queue" },
    { id: "reports", label: "Reports" },
    { id: "quizzes", label: "Quizzes" },
    { id: "results", label: "Results" },
    { id: "students", label: "Students" }
];

/** Firestore Timestamp → short local string, matching the other tables. */
function stampText(value) {
    const date = typeof value?.toDate === "function" ? value.toDate() : null;
    return date ? date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "—";
}

export function mount(root, ctx) {
    const { session } = ctx;

    const state = {
        tab: restoreTab("coordinator", "overview", ctx.params?.tab || ""),
        users: [],
        quizzes: [],
        results: [],
        pending: [],
        reports: [],
        questionCounts: new Map(),
        usersById: new Map(),
        quizFilter: ctx.params?.quiz ?? "",
        notice: null,
        actionError: null,
        loading: true,
        error: null
    };

    root.innerHTML = `
        <div class="page-with-nav">
            <nav class="tabs tabs-nav" id="coordinator-tabs" aria-label="Coordinator sections"></nav>
            <div class="page-body">
                <section class="card" id="coordinator-panel"><p class="muted">Loading…</p></section>
            </div>
        </div>
    `;

    const tabsHost = root.querySelector("#coordinator-tabs");
    const panel = root.querySelector("#coordinator-panel");

    syncPageUrl("/coordinator", {
        tab: state.tab,
        quiz: state.tab === "results" ? state.quizFilter : ""
    });

    const attemptsByQuiz = () => {
        const map = new Map();
        for (const result of state.results) map.set(result.quizId, (map.get(result.quizId) ?? 0) + 1);
        return map;
    };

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

    const tabCount = (id) => {
        if (state.loading || state.error) return null;
        if (id === "review") return state.pending.length;
        if (id === "reports") return state.reports.length;
        if (id === "quizzes") return state.quizzes.length;
        if (id === "results") return state.results.length;
        if (id === "students") return state.users.filter((user) => user.Role === 0).length;
        return null;
    };

    const renderTabs = () => {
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

    const runAction = async (label, action) => {
        state.notice = null;
        state.actionError = null;
        try {
            const message = await action();
            setNotice(message || `${label} saved.`);
            await load({ keepStatus: true });
        } catch (error) {
            console.error(`${label} failed`, error);
            setActionError(`${label} failed: ${describeDataError(error)}`);
            renderPanel();
        }
    };

    const goToResults = (quizId) => {
        state.quizFilter = quizId;
        state.tab = "results";
        rememberTab("coordinator", state.tab);
        syncPageUrl("/coordinator", { tab: state.tab, quiz: state.quizFilter });
        renderTabs();
        renderPanel();
    };

    /** Quizzes waiting on approval — the coordinator's main job. */
    const reviewQueueHtml = () => {
        if (state.pending.length === 0) {
            return '<p class="empty">Nothing is waiting for review.</p>';
        }

        const rows = state.pending
            .map((quiz) => {
                const name = String(quiz.name ?? "").trim() || "(untitled)";
                const teacher = String(state.usersById.get(quiz.teacherId)?.Username ?? "unknown");
                const questions = state.questionCounts.get(quiz.id);
                return `
                    <tr>
                        <td>${escapeHtml(name)}</td>
                        <td class="muted" data-l="Teacher">${escapeHtml(teacher)}</td>
                        <td data-l="Questions">${questions ?? "—"}</td>
                        <td class="muted" data-l="Submitted">${escapeHtml(stampText(quiz.updated_at))}</td>
                        <td class="row-actions">
                            <a class="btn btn-ghost btn-small" href="#/quiz-editor?quizId=${encodeURIComponent(
                                quiz.id
                            )}&back=${encodeURIComponent("/coordinator?tab=review")}">Open</a>
                            <button class="btn btn-small" type="button" data-approve="${escapeHtml(quiz.id)}"
                                    data-quiz-label="${escapeHtml(name)}">Approve</button>
                            <button class="btn btn-ghost btn-small btn-danger" type="button"
                                    data-reject="${escapeHtml(quiz.id)}"
                                    data-quiz-label="${escapeHtml(name)}">Reject</button>
                        </td>
                    </tr>
                `;
            })
            .join("");

        return `
            <div class="table-scroll">
                <table class="table">
                    <thead><tr><th>Quiz</th><th>Teacher</th><th>Questions</th><th>Submitted</th><th></th></tr></thead>
                    <tbody>${rows}</tbody>
                </table>
            </div>
        `;
    };

    /** Student flags waiting on triage. */
    const reportsHtml = () => {
        if (state.reports.length === 0) return '<p class="empty">No open reports.</p>';

        // A report from the game carries no timestamp of its own (see
        // FirebaseManager.report_quiz), so it is dated from the attempt it points
        // at — which is server-stamped and more meaningful anyway.
        const attemptTime = (report) =>
            toMillis(report.createdAt) ||
            toMillis(state.results.find((entry) => entry.id === report.id)?.submitted_at);

        const rows = [...state.reports]
            .sort((a, b) => attemptTime(b) - attemptTime(a))
            .map((report) => {
                const student = String(state.usersById.get(report.studentId)?.Username ?? "unknown");
                // Prefer the quiz as it exists now; the snapshot is only a fallback
                // (the game sends it empty rather than paying for a second read).
                const quiz = state.quizzes.find((entry) => entry.id === report.quizId);
                const quizName =
                    String(quiz?.name ?? "").trim() ||
                    String(report.quizNameSnapshot ?? "").trim() ||
                    "(deleted quiz)";
                const result = state.results.find((entry) => entry.id === report.id);
                const when = report.createdAt ?? result?.submitted_at ?? null;
                return `
                    <tr>
                        <td>${escapeHtml(student)}</td>
                        <td data-l="Quiz">${escapeHtml(quizName)}</td>
                        <td data-l="What">${escapeHtml(reportReasonLabel(report.reason))}</td>
                        <td class="muted" data-l="Note">${escapeHtml(report.note || "—")}</td>
                        <td class="muted" data-l="When">${escapeHtml(stampText(when))}</td>
                        <td class="row-actions">
                            <a class="btn btn-ghost btn-small" href="#/result?resultId=${encodeURIComponent(
                                report.id
                            )}&from=coordinator">Open attempt</a>
                            <button class="btn btn-small" type="button"
                                    data-report-id="${escapeHtml(report.id)}" data-report-action="actioned">Actioned</button>
                            <button class="btn btn-ghost btn-small" type="button"
                                    data-report-id="${escapeHtml(report.id)}" data-report-action="dismissed">Dismiss</button>
                        </td>
                    </tr>
                `;
            })
            .join("");

        return `
            <div class="table-scroll">
                <table class="table">
                    <thead><tr><th>Student</th><th>Quiz</th><th>What</th><th>Note</th><th>When</th><th></th></tr></thead>
                    <tbody>${rows}</tbody>
                </table>
            </div>
        `;
    };

    /** Read-only roster: the coordinator sees who exists, not how to edit them. */    const studentsHtml = () => {
        const students = state.users.filter((user) => user.Role === 0);
        if (students.length === 0) return '<p class="empty">No student accounts yet.</p>';

        const attempts = attemptsByStudent();
        const rows = students
            .slice()
            .sort((a, b) => String(a.Username ?? "").localeCompare(String(b.Username ?? "")))
            .map((student) => {
                const seen = attempts.get(student.id);
                const classes = Array.isArray(student.TeacherID) ? student.TeacherID.length : 0;
                const lastSeen = seen?.last
                    ? new Date(seen.last).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })
                    : "—";
                return `
                    <tr>
                        <td>${escapeHtml(student.Username ?? "(no name)")}</td>
                        <td class="muted" data-l="Email">${escapeHtml(student.Email ?? "—")}</td>
                        <td data-l="Classes">${classes}</td>
                        <td data-l="Attempts">${seen?.count ?? 0}</td>
                        <td class="muted" data-l="Last attempt">${escapeHtml(lastSeen)}</td>
                        <td class="row-actions">
                            <a class="btn btn-ghost btn-small" href="#/progress?uid=${encodeURIComponent(
                                student.id
                            )}">Progress</a>
                            <a class="btn btn-ghost btn-small" href="#/report/student?uid=${encodeURIComponent(
                                student.id
                            )}">Report</a>
                        </td>
                    </tr>
                `;
            })
            .join("");

        return `
            <p class="muted small">
                Read-only. Accounts and roles belong to the administrator.
            </p>
            <div class="table-scroll">
                <table class="table">
                    <thead><tr><th>Student</th><th>Email</th><th>Classes</th><th>Attempts</th><th>Last attempt</th><th></th></tr></thead>
                    <tbody>${rows}</tbody>
                </table>
            </div>
        `;
    };

    const renderPanel = () => {
        if (state.loading) {
            paint('<h1>Academic coordinator</h1><p class="muted">Loading…</p>');
            return;
        }
        if (state.error) {
            paint(`<p class="alert error" role="alert">Could not load: ${escapeHtml(
                describeDataError(state.error)
            )}</p>`);
            return;
        }

        switch (state.tab) {
            case "overview": {
                paint(`
                    <h1>Overview</h1>
                    <p class="muted">
                        Signed in as
                        <strong>${escapeHtml(session.profile?.Username ?? session.user.email ?? "coordinator")}</strong>
                        · academic coordinator
                    </p>
                    ${overviewHtml({
                        users: state.users,
                        quizzes: state.quizzes,
                        results: state.results,
                        invites: [],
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
            }

            case "quizzes":
                paint(`<h1>All quizzes</h1>${quizzesAdminHtml({
                    quizzes: state.quizzes,
                    questionCounts: state.questionCounts,
                    attemptsByQuiz: attemptsByQuiz(),
                    usersById: state.usersById
                })}`);

                panel.querySelectorAll("[data-quiz-results]").forEach((button) => {
                    button.addEventListener("click", () => goToResults(button.dataset.quizResults));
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
                        quizFilter: state.quizFilter,
                        from: "coordinator"
                    })}`);

                panel.querySelector("#admin-quiz-filter")?.addEventListener("change", (event) => {
                    state.quizFilter = event.target.value;
                    syncPageUrl("/coordinator", { tab: "results", quiz: state.quizFilter });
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
                        if (
                            !window.confirm(
                                "Delete this result? The student will no longer see this attempt. This cannot be undone."
                            )
                        ) {
                            return;
                        }

                        button.disabled = true;
                        button.textContent = "Deleting…";
                        await runAction("Result delete", async () => {
                            await deleteResult(resultId);
                            return "Result deleted.";
                        });
                    });
                });
                return;

            case "review": {
                paint(`<h1>Review queue</h1>
                    <p class="muted small">
                        A quiz stays invisible to students until you approve it. Edits made after
                        approval stay live — use the Quizzes tab to hide one if it drifts.
                    </p>
                    ${reviewQueueHtml()}`);

                panel.querySelectorAll("[data-approve]").forEach((button) => {
                    button.addEventListener("click", async () => {
                        const quizId = button.dataset.approve;
                        const label = button.dataset.quizLabel;
                        if (
                            !window.confirm(
                                `Approve “${label}”?\n\nStudents in its classes can play it immediately.`
                            )
                        ) {
                            return;
                        }
                        button.disabled = true;
                        await runAction("Approval", async () => {
                            await setQuizReview(quizId, REVIEW.APPROVED);
                            return `“${label}” is approved.`;
                        });
                    });
                });

                panel.querySelectorAll("[data-reject]").forEach((button) => {
                    button.addEventListener("click", async () => {
                        const quizId = button.dataset.reject;
                        const label = button.dataset.quizLabel;
                        const note = window.prompt(
                            `Why is “${label}” rejected?\n\nThe teacher sees this note in the quiz editor.`,
                            ""
                        );
                        if (note === null) return;
                        button.disabled = true;
                        await runAction("Rejection", async () => {
                            await setQuizReview(quizId, REVIEW.REJECTED, note);
                            return `“${label}” was returned to the teacher.`;
                        });
                    });
                });
                return;
            }

            case "reports":
                paint(`<h1>Reports</h1>
                    <p class="muted small">
                        Students can flag an attempt from its review page. “Actioned” means the quiz was
                        fixed; “Dismissed” means nothing was wrong.
                    </p>
                    ${reportsHtml()}`);

                panel.querySelectorAll("[data-report-action]").forEach((button) => {
                    button.addEventListener("click", async () => {
                        const reportId = button.dataset.reportId;
                        const status = button.dataset.reportAction;
                        button.disabled = true;
                        await runAction("Report", async () => {
                            await setQuizReportStatus(reportId, status);
                            return status === "actioned"
                                ? "Report marked as actioned."
                                : "Report dismissed.";
                        });
                    });
                });
                return;

            case "students":
                paint(`<h1>Students</h1>${studentsHtml()}`);
                return;

            default:
                paint('<p class="alert error">Unknown tab.</p>');
        }
    };

    tabsHost.addEventListener("click", (event) => {
        const button = event.target.closest("[data-tab]");
        if (!button) return;
        state.tab = button.dataset.tab;
        rememberTab("coordinator", state.tab);
        syncPageUrl("/coordinator", {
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
            const [users, quizzes, results, pending, reports] = await Promise.all([
                fetchAllUsers(),
                fetchAllQuizzes(),
                fetchAllResults(),
                fetchQuizzesByReviewStatus(REVIEW.PENDING),
                fetchQuizReports("open")
            ]);

            const questionCounts = await countQuizQuestions(
                [...quizzes, ...pending].map((quiz) => quiz.id)
            );

            Object.assign(state, {
                users,
                quizzes,
                results,
                pending,
                reports,
                questionCounts,
                usersById: new Map(users.map((user) => [user.id, user])),
                loading: false
            });
        } catch (error) {
            console.error("Coordinator data load failed", error);
            state.error = error;
            state.loading = false;
        }

        renderTabs();
        renderPanel();
    };

    renderTabs();
    load();

    return () => {
        // Nothing to tear down: handlers live on nodes the router replaces.
    };
}
