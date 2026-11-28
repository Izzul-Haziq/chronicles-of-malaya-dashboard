import { escapeHtml } from "../html.js";
import { takeFlash } from "../flash.js";
import { rememberTab, restoreTab, syncPageUrl } from "../tabs.js";
import { pagerHtml, sortHeader, sortOptionsHtml, sortResults } from "../tables.js";
import {
    ClassCodeError,
    describeDataError,
    fetchOfficialQuizzes,
    fetchQuizzesById,
    fetchQuizzesForTeachers,
    fetchStudentResults,
    fetchUsersByIds,
    formatDateTime,
    joinClassByCode,
    leaveClass,
    missedQuestionNumbers,
    quizAttemptLimit,
    quizIsOfficial,
    quizIsVisible
} from "../data.js";

const TABS = [
    { id: "overview", label: "Overview" },
    { id: "quizzes", label: "Quizzes" },
    { id: "results", label: "Results" }
];

const PAGE_SIZE = 25;

function quizName(quiz) {
    const name = typeof quiz?.name === "string" ? quiz.name.trim() : "";
    return name === "" ? "(untitled)" : name;
}

function percentage(result) {
    const score = Number(result.score);
    const total = Number(result.total);
    return total > 0 && Number.isFinite(score) ? Math.round((score / total) * 100) : null;
}

function scoreCell(result) {
    const score = Number(result.score);
    const total = Number(result.total);

    // Older results may predate the `total` field; show the raw score alone.
    if (!Number.isFinite(total) || total <= 0) {
        return `${Number.isFinite(score) ? score : "—"}`;
    }

    return `<strong>${score}</strong> / ${total} <span class="muted">(${percentage(result)}%)</span>`;
}

function missedCell(result) {
    // Prefer the submit-time snapshot: positions drift when a quiz is reordered.
    const missed = missedQuestionNumbers(result);
    if (missed.length === 0) return '<span class="muted">—</span>';
    return missed.map((number) => `Q${escapeHtml(String(number))}`).join(", ");
}

/** A result can outlive its quiz, so distinguish "deleted" from "blank name". */
function resultQuizLabel(result, names) {
    if (!names.has(result.quizId)) return '<span class="muted">Deleted quiz</span>';
    return escapeHtml(quizName(names.get(result.quizId)));
}

/** Best attempt per quiz, compared by percentage when totals are known. */
export function bestAttempts(results) {
    const best = new Map();

    for (const result of results) {
        const current = best.get(result.quizId);
        const score = Number(result.score);
        const total = Number(result.total);
        const rank = total > 0 && Number.isFinite(score) ? score / total : score;

        if (!current) {
            best.set(result.quizId, { result, rank, count: 1 });
            continue;
        }

        // `count` is what an attempt limit is measured against, so it has to be
        // tracked here rather than in a second pass over the same results.
        current.count += 1;
        if (Number.isFinite(rank) && rank > current.rank) {
            current.result = result;
            current.rank = rank;
        }
    }

    return best;
}

export function classesTableHtml({ teacherIds, profiles, uid = "" }) {
    if (teacherIds.length === 0) {
        return '<p class="empty">You haven\'t joined a class yet.</p>';
    }

    const rows = teacherIds
        .map((teacherId) => {
            const profile = profiles.get(teacherId);
            const name = String(profile?.Username ?? "").trim() || "(unknown teacher)";
            // A report per class, because a student in two classes wants the
            // results their teacher actually set.
            const report = uid
                ? `<a class="btn btn-ghost btn-small" href="#/report/student?uid=${encodeURIComponent(
                      uid
                  )}&teacherId=${encodeURIComponent(teacherId)}">Report</a>`
                : "";
            return `
                <tr>
                    <td>${escapeHtml(name)}</td>
                    <td class="row-actions">
                        ${report}
                        <button class="btn btn-ghost btn-small btn-danger" type="button"
                                data-leave-class="${escapeHtml(teacherId)}"
                                data-teacher-name="${escapeHtml(name)}">Leave class</button>
                    </td>
                </tr>
            `;
        })
        .join("");

    return `
        <div class="table-scroll">
            <table class="table">
                <thead><tr><th>Teacher</th><th></th></tr></thead>
                <tbody>${rows}</tbody>
            </table>
        </div>
        <p class="muted small">
            Leaving a class hides its quizzes. Your past results stay visible to your teacher.
        </p>
    `;
}

export function studentSummaryHtml({ results, quizzes, teacherIds }) {
    const percents = results.map(percentage).filter((value) => value !== null);
    const average = percents.length
        ? Math.round(percents.reduce((sum, value) => sum + value, 0) / percents.length)
        : null;
    const best = percents.length ? Math.max(...percents) : null;

    return `
        <dt>Classes</dt><dd>${teacherIds.length}</dd>
        <dt>Quizzes</dt><dd>${quizzes.length}</dd>
        <dt>Attempts</dt><dd>${results.length}</dd>
        <dt>Average</dt><dd>${average === null ? "—" : `${average}%`}</dd>
        <dt>Best</dt><dd>${best === null ? "—" : `${best}%`}</dd>
    `;
}

export function quizzesTable(quizzes, best) {
    if (quizzes.length === 0) {
        return '<p class="empty">There are no quizzes to show yet.</p>';
    }

    const rows = quizzes
        .map((quiz) => {
            const attempt = best.get(quiz.id);
            const result = attempt?.result;
            const used = attempt?.count ?? 0;
            const limit = quizAttemptLimit(quiz);
            const exhausted = limit > 0 && used >= limit;

            // The count replaces a "Taken / Not taken" tag: zero attempts says the
            // same thing, and the number is more use than the label.
            const attemptsCell = !used
                ? "—"
                : limit
                  ? `${used} of ${limit}`
                  : String(used);

            const bestScore = result
                ? result.total
                    ? `${Number(result.score)}/${Number(result.total)}`
                    : String(result.score)
                : "—";

            // No attempts means the filtered results page would be an empty dead end.
            const action = result
                ? `<a class="btn btn-ghost btn-small" href="#/student?quiz=${encodeURIComponent(
                      quiz.id
                  )}">Results</a>`
                : '<span class="muted">—</span>';

            return `
                <tr>
                    <td>${escapeHtml(quizName(quiz))}</td>
                    <td data-l="Attempts">${escapeHtml(attemptsCell)}${
                        exhausted ? ' <span class="tag tag-warn">No attempts left</span>' : ""
                    }</td>
                    <td data-l="Best">${escapeHtml(bestScore)}</td>
                    <td class="muted" data-l="Updated">${escapeHtml(formatDateTime(quiz.updated_at))}</td>
                    <td class="row-actions">${action}</td>
                </tr>
            `;
        })
        .join("");

    return `
        <div class="table-scroll">
            <table class="table">
                <thead>
                    <tr><th>Quiz</th><th>Attempts</th><th>Best</th><th>Updated</th><th></th></tr>
                </thead>
                <tbody>${rows}</tbody>
            </table>
        </div>
    `;
}

export function studentResultsHtml({
    results,
    quizzes,
    names,
    quizFilter = "",
    sort = { key: "submitted", dir: "desc" },
    page = 1,
    pageSize = PAGE_SIZE
}) {
    if (results.length === 0) {
        return '<p class="empty">No results yet. Play a quiz in the game and it will show up here.</p>';
    }

    // Filter options must cover every quiz a result points at — including quizzes
    // from a class the student left, or one the teacher deleted — otherwise the
    // dropdown and the ?quiz= value disagree.
    const optionQuizzes = new Map(quizzes.map((quiz) => [quiz.id, quiz]));
    for (const result of results) {
        if (result.quizId && !optionQuizzes.has(result.quizId) && names.has(result.quizId)) {
            optionQuizzes.set(result.quizId, names.get(result.quizId));
        }
    }

    const quizOptions =
        [...optionQuizzes.values()]
            .sort((a, b) => quizName(a).localeCompare(quizName(b)))
            .map(
                (quiz) =>
                    `<option value="${escapeHtml(quiz.id)}"${
                        quizFilter === quiz.id ? " selected" : ""
                    }>${escapeHtml(quizName(quiz))}</option>`
            )
            .join("") +
        // A stale link can name a quiz that no longer exists anywhere.
        (quizFilter && !optionQuizzes.has(quizFilter)
            ? `<option value="${escapeHtml(quizFilter)}" selected>(unknown quiz)</option>`
            : "");

    const byQuiz = quizFilter ? results.filter((result) => result.quizId === quizFilter) : results;
    const ordered = sortResults(byQuiz, sort);

    const total = ordered.length;
    const current = Math.min(Math.max(1, Number(page) || 1), Math.max(1, Math.ceil(total / pageSize)));
    const start = (current - 1) * pageSize;
    const visible = ordered.slice(start, start + pageSize);

    const rows = visible
        .map(
            (result) => `
                <tr>
                    <td>${resultQuizLabel(result, names)}</td>
                    <td data-l="Score">${scoreCell(result)}</td>
                    <td data-l="Missed">${missedCell(result)}</td>
                    <td class="muted" data-l="Submitted">${escapeHtml(formatDateTime(result.submitted_at))}</td>
                    <td class="row-actions">
                        <a class="btn btn-ghost btn-small" href="#/result?resultId=${encodeURIComponent(
                            result.id
                        )}&from=student">Review</a>
                    </td>
                </tr>
            `
        )
        .join("");

    const emptyFilter = total === 0 ? '<p class="empty">No attempts for this quiz yet.</p>' : "";

    return `
        <div class="filter-row">
            <label for="quiz-filter" class="muted small">Filter by quiz</label>
            <select id="quiz-filter">
                <option value="">All quizzes</option>
                ${quizOptions}
            </select>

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
                        <th>Quiz</th>
                        <th>${sortHeader("score", "Score", sort)}</th>
                        <th>Missed</th>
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

export function mount(root, ctx) {
    const { session } = ctx;
    const flash = takeFlash();
    const initialTab = restoreTab(
        "student",
        "overview",
        ctx.params?.tab || (ctx.params?.quiz ? "results" : "")
    );

    const state = {
        tab: TABS.some((tab) => tab.id === initialTab) ? initialTab : "overview",
        results: [],
        quizzes: [],
        official: [],
        names: new Map(),
        teacherProfiles: new Map(),
        quizFilter: ctx.params?.quiz ?? "",
        sort: { key: "submitted", dir: "desc" },
        page: 1,
        joinError: "",
        joinOk: flash,
        loading: true,
        error: null
    };

    const teacherIds = () =>
        Array.isArray(session.profile?.TeacherID) ? session.profile.TeacherID.filter(Boolean) : [];

    /** Class quizzes that a teacher has published. */
    const classQuizzes = () => state.quizzes.filter((quiz) => quizIsVisible(quiz) && !quizIsOfficial(quiz));

    const tabCount = (id) => {
        if (state.loading || state.error) return null;
        if (id === "quizzes") return state.official.length + classQuizzes().length;
        if (id === "results") return state.results.length;
        return null;
    };

    // ---------------------------------------------------------------- markup

    const navHtml = () => `
        <nav class="tabs tabs-nav" id="student-tabs" aria-label="Student dashboard sections">
            ${TABS.map((tab) => {
                const active = tab.id === state.tab;
                const count = tabCount(tab.id);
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
            <h1>Welcome, ${escapeHtml(session.profile?.Username ?? session.user.email ?? "student")}</h1>
            <p class="muted">
                Student account${session.user.email ? ` · ${escapeHtml(session.user.email)}` : ""}
            </p>
            <dl class="stat-tiles">${studentSummaryHtml({
                results: state.results,
                quizzes: [...state.official, ...classQuizzes()],
                teacherIds: teacherIds()
            })}</dl>
            <p class="hero-actions">
                <a class="btn btn-ghost btn-small" href="#/report/student?uid=${encodeURIComponent(
                    session.user.uid
                )}">Progress report (print / PDF)</a>
            </p>
        </section>

        <section class="card">
            <h2>Your story progress</h2>
            <p class="muted">
                Scenes, chapters and playtime synced from the game, plus what you have left to do.
            </p>
            <p class="hero-actions">
                <a class="btn btn-small" href="#/progress">View story progress</a>
            </p>
        </section>

        <section class="card">
            <h2>Join a class</h2>
            <p class="muted">Enter the 7-character code your teacher gave you.</p>
            <form class="form" id="join-form" novalidate>
                <div class="field">
                    <label for="class-code">Class code</label>
                    <input id="class-code" name="code" type="text" maxlength="7" autocomplete="off"
                           spellcheck="false" placeholder="e.g. PAMDVYQ" autocapitalize="characters" />
                </div>
                ${state.joinError ? `<p class="alert error" role="alert">${escapeHtml(state.joinError)}</p>` : ""}
                ${state.joinOk ? `<p class="alert ok" role="status">${escapeHtml(state.joinOk)}</p>` : ""}
                <button class="btn" type="submit">Join class</button>
            </form>
        </section>

        <section class="card">
            <h2>My classes</h2>
            ${classesTableHtml({
                teacherIds: teacherIds(),
                profiles: state.teacherProfiles,
                uid: session.user.uid
            })}
        </section>
    `;

    const quizzesMarkup = () => {
        const joined = teacherIds().length > 0;
        const classList = classQuizzes();
        const best = bestAttempts(state.results);

        // `visible` is the kill switch for an official quiz too: an approved quiz
        // the coordinator hides must disappear from here, not just from the game.
        const officialList = state.official.filter((quiz) => quizIsVisible(quiz));
        const officialBody = officialList.length
            ? quizzesTable(officialList, best)
            : '<p class="empty">No official quizzes have been published yet.</p>';

        let classBody;
        if (classList.length > 0) {
            classBody = quizzesTable(classList, best);
        } else if (!joined) {
            classBody = '<p class="empty">Join a class with a code from your teacher — use the box on Overview.</p>';
        } else {
            classBody = '<p class="empty">Your teacher hasn\'t published any quizzes yet. Check back later.</p>';
        }

        return `
            <section class="card">
                <h1>Quizzes</h1>
                <p class="muted">Play these in the game — your marks appear under Results.</p>

                <h2 class="quiz-group">Official</h2>
                ${officialBody}

                <h2 class="quiz-group">From your classes</h2>
                ${classBody}
            </section>
        `;
    };

    const resultsMarkup = () => `
        <section class="card">
            <h1>My results</h1>
            <p class="muted">Every attempt you have recorded. Click Score or Submitted to re-sort.</p>
            ${studentResultsHtml({
                // Official quizzes must be in here too, or their attempts would have
                // no name and no filter entry.
                results: state.results,
                quizzes: [...state.official, ...state.quizzes],
                names: state.names,
                quizFilter: state.quizFilter,
                sort: state.sort,
                page: state.page,
                pageSize: PAGE_SIZE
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

        if (state.tab === "quizzes") return quizzesMarkup();
        if (state.tab === "results") return resultsMarkup();
        return overviewMarkup();
    };

    // -------------------------------------------------------------- bindings

    const onJoin = async (event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const input = form.querySelector("#class-code");
        const button = form.querySelector("button[type=submit]");

        state.joinError = "";
        state.joinOk = "";
        button.disabled = true;
        button.textContent = "Joining…";

        try {
            const { already } = await joinClassByCode(input.value);
            state.joinOk = already
                ? "You are already in that class."
                : "Class joined. Its quizzes now appear under Quizzes.";
            await load();
        } catch (error) {
            console.error("Join class failed", error);
            state.joinError =
                error instanceof ClassCodeError
                    ? error.reason === "bad-format"
                        ? "A class code is 7 characters (letters and numbers, no I, O, 0 or 1)."
                        : "No class found with that code. Check it with your teacher."
                    : describeDataError(error);
            button.disabled = false;
            button.textContent = "Join class";
            renderPage();
        }
    };

    const bindOverview = () => {
        const form = root.querySelector("#join-form");
        if (form) {
            form.addEventListener("submit", onJoin);
            const input = form.querySelector("#class-code");
            // Codes are uppercase and the alphabet excludes I, O, 0 and 1.
            input.addEventListener("input", () => {
                input.value = input.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 7);
            });
        }

        root.querySelectorAll("[data-leave-class]").forEach((button) => {
            button.addEventListener("click", async () => {
                const teacherId = button.dataset.leaveClass;
                const name = button.dataset.teacherName || "this class";
                if (
                    !window.confirm(
                        `Leave ${name}'s class?\n\nIts quizzes disappear from Quizzes. ` +
                            "You can rejoin with the class code at any time."
                    )
                ) {
                    return;
                }

                button.disabled = true;
                button.textContent = "Leaving…";
                try {
                    await leaveClass(teacherId);
                    await load();
                } catch (error) {
                    console.error("Leave class failed", error);
                    window.alert(describeDataError(error));
                    button.disabled = false;
                    button.textContent = "Leave class";
                }
            });
        });
    };

    const bindResults = () => {
        root.querySelector("#quiz-filter")?.addEventListener("change", (event) => {
            state.quizFilter = event.target.value;
            state.page = 1;
            syncPageUrl("/student", { tab: "results", quiz: state.quizFilter });
            renderPage();
            root.querySelector("#quiz-filter")?.focus();
        });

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

    const renderPage = () => {
        root.innerHTML = `
            <div class="page-with-nav">
                ${navHtml()}
                <div class="page-body">${bodyHtml()}</div>
            </div>
        `;

        root.querySelector("#student-tabs").addEventListener("click", (event) => {
            const button = event.target.closest("[data-tab]");
            if (!button) return;
            state.tab = button.dataset.tab;
            rememberTab("student", state.tab);
            // Keep the URL honest: leaving Results drops its ?quiz= filter, so a
            // refresh lands on the tab actually on screen.
            syncPageUrl("/student", {
                tab: state.tab,
                quiz: state.tab === "results" ? state.quizFilter : ""
            });
            renderPage();
        });

        bindOverview();
        bindResults();
    };

    // ------------------------------------------------------------------ data

    const load = async () => {
        state.loading = true;
        state.error = null;
        renderPage();

        try {
            const ids = teacherIds();
            const [results, quizzes, profiles, official] = await Promise.all([
                fetchStudentResults(session.user.uid),
                fetchQuizzesForTeachers(ids),
                fetchUsersByIds(ids),
                // Official quizzes are playable without joining anything.
                fetchOfficialQuizzes()
            ]);

            // Results only carry a quizId, so resolve names for deleted quizzes too.
            const known = new Set([...quizzes, ...official].map((quiz) => quiz.id));
            const missingIds = results.map((result) => result.quizId).filter((id) => id && !known.has(id));
            const extraQuizzes = await fetchQuizzesById(missingIds);

            const names = new Map();
            for (const quiz of [...quizzes, ...official, ...extraQuizzes]) names.set(quiz.id, quiz);

            Object.assign(state, { results, quizzes, official, names, teacherProfiles: profiles });
        } catch (error) {
            console.error("Failed to load student dashboard", error);
            state.error = error;
        }

        state.loading = false;
        renderPage();
    };

    rememberTab("student", state.tab);
    // Normalise: a bare ?quiz= link becomes ?tab=results&quiz=…, so a refresh later
    // always lands on the same tab.
    syncPageUrl("/student", {
        tab: state.tab,
        quiz: state.tab === "results" ? state.quizFilter : ""
    });
    load();
}
