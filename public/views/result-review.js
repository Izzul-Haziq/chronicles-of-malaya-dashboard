import { escapeHtml } from "../html.js";
import { homeRoute, ROLE, canSeeEveryone } from "../session.js";
import {
    REPORT_REASONS,
    answerCredit,
    answerIsWrong,
    describeDataError,
    fetchQuizDoc,
    fetchQuizHistory,
    fetchQuizQuestions,
    fetchResultById,
    fetchResultDetail,
    formatDateTime,
    gradeFor,
    PASS_MARK,
    quizAttemptLimit,
    reportQuiz,
    resultAnswerSnapshot,
    resultPercent
} from "../data.js";

function correctIdsOf(question) {
    const raw = question.correct_option_id;
    if (Array.isArray(raw)) return raw.map(String);
    return raw ? [String(raw)] : [];
}

/**
 * Picked options per question, keyed both ways: by question id (stable across
 * reordering) and by question number (everything recorded before ids existed).
 */
function picksForResult(result) {
    const byId = new Map();
    const byNumber = new Map();

    for (const entry of Array.isArray(result?.answers) ? result.answers : []) {
        const picked = Array.isArray(entry?.picked) ? entry.picked.map(String) : [];
        const id = typeof entry?.id === "string" && entry.id ? entry.id : "";
        if (id) byId.set(id, picked);
        const number = Number(entry?.question);
        if (Number.isFinite(number)) byNumber.set(number, picked);
    }

    return { byId, byNumber };
}

function pickFor(question, picks) {
    const id = String(question.id ?? "");
    if (id && picks.byId.has(id)) return picks.byId.get(id);
    const number = Number(question.order);
    if (picks.byNumber.has(number)) return picks.byNumber.get(number);
    return null;
}

/**
 * Works out which questions a result marks as missed.
 *
 * Question ids are authoritative because they survive a reorder; positions only
 * identify a question until someone moves it. Results recorded before the game
 * stored ids carry positions alone, so those still match by `order`.
 */
export function matchMissed(result, questions) {
    const ids = (Array.isArray(result?.wrongIds) ? result.wrongIds : [])
        .map(String)
        .filter(Boolean);
    const numbers = (Array.isArray(result?.wrongAnswer) ? result.wrongAnswer : [])
        .map(Number)
        .filter((value) => Number.isFinite(value));

    const byId = new Map(questions.map((question) => [String(question.id ?? ""), question]));
    const byOrder = new Map(questions.map((question) => [Number(question.order), question]));

    const useIds = ids.length > 0;
    const keys = useIds ? ids : numbers;

    const matched = [];
    const seen = new Set();
    let unmatched = 0;

    for (const key of keys) {
        const question = useIds ? byId.get(key) : byOrder.get(key);
        if (!question) {
            unmatched += 1;
            continue;
        }
        if (seen.has(question)) continue;
        seen.add(question);
        matched.push(question);
    }

    matched.sort((a, b) => Number(a.order ?? 0) - Number(b.order ?? 0));

    return { questions: matched, unmatched, total: keys.length, byId: useIds };
}

function optionsList(options, correctIds = [], pickedIds = null) {
    const list = Array.isArray(options) ? options : [];
    if (list.length === 0) return '<p class="empty">This question has no options recorded.</p>';

    const correct = (Array.isArray(correctIds) ? correctIds : []).map(String);
    const picked = Array.isArray(pickedIds) ? pickedIds.map(String) : [];

    const items = list
        .map((option) => {
            const id = String(option.id);
            const isCorrect = correct.includes(id);
            const isPicked = picked.includes(id);
            const tags = [
                isCorrect ? '<span class="tag tag-taken">Correct answer</span>' : "",
                isPicked ? '<span class="tag tag-warn">Your answer</span>' : ""
            ].join("");

            return `<li class="option ${isCorrect ? "is-correct" : ""} ${isPicked ? "is-picked" : ""}">
                        ${escapeHtml(option.text ?? "")}
                        ${tags}
                    </li>`;
        })
        .join("");

    return `<ul class="option-list">${items}</ul>`;
}

/**
 * Footnote under the options. The picked option is already tagged inline, so
 * listing it again only added noise on a phone. Two cases still need saying:
 * a skipped question, and a partially credited multi-answer question.
 */
function answerNote(pickedIds, credit = null) {
    const notes = [];

    // `null` means the result predates stored answers; an empty array means skipped.
    if (Array.isArray(pickedIds) && pickedIds.length === 0) {
        notes.push('<span class="tag tag-warn">Not answered</span>');
    }

    if (credit !== null && credit > 0 && credit < 1) {
        notes.push(
            `<span class="tag tag-partial">Partially correct — ${formatCredit(credit)} of 1 mark</span>`
        );
    }

    return notes.length ? `<p class="answer-note">${notes.join(" ")}</p>` : "";
}

/** 0.33333 → "0.33", 0.5 → "0.5", 1 → "1". */
function formatCredit(credit) {
    return String(Math.round(credit * 100) / 100);
}

function explanationNote(explanation) {
    return typeof explanation === "string" && explanation.trim() !== ""
        ? `<p class="explanation"><strong>Explanation:</strong> ${escapeHtml(explanation)}</p>`
        : "";
}

function questionCard({ number, text, options, correctIds, pickedIds, explanation, credit = null }) {
    // Anchored so the question chips at the top can jump straight to it.
    const anchor = Number.isFinite(Number(number)) ? ` id="q${Number(number)}"` : "";
    return `
        <article class="question-card"${anchor}>
            <h3>Question ${escapeHtml(String(number ?? "?"))}</h3>
            <p class="question-text">${escapeHtml(text ?? "(no text)")}</p>
            ${optionsList(options, correctIds, pickedIds)}
            ${answerNote(pickedIds, credit)}
            ${explanationNote(explanation)}
        </article>
    `;
}

/** One card rendered straight from the submit-time snapshot — no quiz needed. */
function snapshotCard(entry) {
    return questionCard({
        number: entry.order ?? entry.question,
        text: entry.text,
        options: entry.options,
        correctIds: entry.correct,
        pickedIds: Array.isArray(entry.picked) ? entry.picked : [],
        explanation: entry.explanation,
        credit: answerCredit(entry)
    });
}

/** Legacy path: the live quiz is the only source of text and options. */
function missedQuestionCard(question, pickedIds) {
    return questionCard({
        number: question.order,
        text: question.question,
        options: question.options,
        correctIds: correctIdsOf(question),
        pickedIds,
        explanation: question.explanation
    });
}

/**
 * Where "back" should go.
 *
 * `from` is the dashboard the reader actually clicked Review on. Provenance wins
 * over role, because an admin is also a teacher and would otherwise be sent to
 * the teacher dashboard they were never on. The value is re-checked against the
 * session so a hand-edited URL cannot walk a reader into a page they lose access
 * to; an unrecognised `from` falls back to the role-based answer.
 */
export function backLinkFor(session, from = "") {
    const isAdmin = session?.isAdmin === true;
    const isCoordinator = session?.isCoordinator === true;
    const role = session?.role ?? null;
    const isTeacher = role === ROLE.TEACHER;

    if (from === "admin" && isAdmin) return { href: "#/admin?tab=results", label: "Back to all results" };
    if (from === "coordinator" && isCoordinator) {
        return { href: "#/coordinator?tab=results", label: "Back to all results" };
    }
    if (from === "teacher" && (isTeacher || isAdmin)) {
        return { href: "#/teacher?tab=results", label: "Back to results" };
    }
    if (from === "student" && role === ROLE.STUDENT) {
        return { href: "#/student?tab=results", label: "Back to my results" };
    }

    if (isAdmin) return { href: "#/admin?tab=results", label: "Back to all results" };
    if (isCoordinator) return { href: "#/coordinator?tab=results", label: "Back to all results" };
    if (isTeacher) return { href: "#/teacher?tab=results", label: "Back to results" };
    if (role === ROLE.STUDENT) return { href: "#/student?tab=results", label: "Back to my results" };
    return { href: `#${homeRoute()}`, label: "Back to dashboard" };
}

/** Builds the whole page body from an already-loaded result, quiz and question set. */
export function pageHtml({
    result,
    quiz,
    questions = [],
    backLink,
    backLabel = "Back to dashboard",
    snapshot = null,
    history = []
}) {
    const score = Number(result.score);
    const total = Number(result.total);
    const hasTotal = Number.isFinite(total) && total > 0;
    const percent = hasTotal && Number.isFinite(score) ? Math.round((score / total) * 100) : null;
    const grade = gradeFor(percent ?? NaN);

    const quizName = (quiz?.name ?? "").trim() || "(deleted quiz)";

    // The history is ordered oldest-first, so this attempt's position *is* its
    // number — no dependence on the game having written `attempt`, and it stays
    // correct for results recorded before that field existed.
    const historyIndex = history.findIndex((entry) => entry.id === result.id);
    const derivedAttempt = historyIndex >= 0 ? historyIndex + 1 : Number(result?.attempt) || 0;
    const attemptLimit = quizAttemptLimit(quiz);
    // "of N" only when the quiz actually caps attempts. Showing the number of
    // attempts so far would read as a limit that does not exist.
    const attemptNote =
        derivedAttempt > 0
            ? attemptLimit > 0
                ? `attempt ${derivedAttempt} of ${attemptLimit}`
                : `attempt ${derivedAttempt}`
            : "";

    // The sibling document wins; a snapshot stored inline (older game build) is next.
    const entries = Array.isArray(snapshot) && snapshot.length ? snapshot : resultAnswerSnapshot(result);
    const missed = matchMissed(result, questions);
    const picks = picksForResult(result);

    let body;
    let missedCount;
    let partialCount = 0;
    let caveat;
    let unmatchedNote = "";

    if (entries) {
        const wrong = entries.filter(answerIsWrong);
        // Partials are still listed in the review, but counted apart: "missed"
        // must mean zero marks, or it contradicts the percentage beside it.
        const partials = wrong.filter((entry) => {
            const credit = answerCredit(entry);
            return credit !== null && credit > 0 && credit < 1;
        });
        missedCount = wrong.length - partials.length;
        partialCount = partials.length;
        body = wrong.length
            ? wrong.map(snapshotCard).join("")
            : '<p class="empty">No missed questions recorded for this attempt.</p>';
        caveat =
            '<p class="muted small">This review reflects the quiz as it was when you submitted your attempt.</p>';
    } else {
        missedCount = missed.total;
        body = missed.questions.length
            ? missed.questions.map((question) => missedQuestionCard(question, pickFor(question, picks))).join("")
            : missed.total > 0
              ? '<p class="alert error">The questions for this attempt can no longer be found — they were removed from the quiz.</p>'
              : '<p class="empty">No missed questions recorded for this attempt.</p>';

        caveat = missed.questions.length
            ? '<p class="muted small">This attempt was recorded before the game stored a snapshot of the ' +
              "questions, so they are matched by their position and reflect the quiz as it is now.</p>"
            : "";

        unmatchedNote =
            missed.unmatched > 0 && missed.questions.length > 0
                ? `<p class="alert error">${missed.unmatched} missed question(s) could no longer be found — they were removed from the quiz.</p>`
                : "";
    }

    const metaParts = [
        attemptNote,
        `submitted ${formatDateTime(result.submitted_at)}`,
        `${missedCount} missed`
    ].filter(Boolean);
    if (partialCount > 0) metaParts.push(`${partialCount} partially correct`);

    return `
        <p class="back-row">
            <a class="btn btn-ghost btn-small" href="${backLink}">&larr; ${escapeHtml(backLabel)}</a>
        </p>

        ${resultHeroHtml({ quizName, score, total, hasTotal, percent, grade, metaParts, missedCount })}

        ${statsHtml({ score, missedCount, history, result })}

        ${
            entries && entries.length
                ? `<section class="card">
                       <h2>Question breakdown</h2>
                       <div class="question-tracker">${entries.map(trackerDot).join("")}</div>
                   </section>`
                : ""
        }

        ${historyHtml({ history, result, percent })}

        <section class="card" id="missed">
            <h2>Missed questions</h2>
            ${unmatchedNote}
            ${body}
            ${caveat}
        </section>

        <p class="links"><a href="${backLink}">${escapeHtml(backLabel)}</a></p>
    `;
}

/** Ring + verdict + quiz title. The ring colour follows the game's grade bands. */
function resultHeroHtml({ quizName, score, total, hasTotal, percent, grade, metaParts, missedCount }) {
    const shown = percent === null ? "—" : `${percent}%`;
    // r=54 in a 120 viewBox → circumference 2πr ≈ 339.292
    const circumference = 339.292;
    const filled = percent === null ? 0 : Math.max(0, Math.min(100, percent));
    const offset = circumference * (1 - filled / 100);

    return `
        <section class="card result-hero">
            <div class="result-ring ${grade.tone}">
                <svg viewBox="0 0 120 120" aria-hidden="true">
                    <circle class="track" cx="60" cy="60" r="54" fill="none" stroke-width="10" />
                    <circle class="bar" cx="60" cy="60" r="54" fill="none" stroke-width="10"
                            stroke-linecap="round" stroke-dasharray="${circumference}"
                            stroke-dashoffset="${offset}" />
                </svg>
                <span class="result-ring-label">
                    <span class="result-pct">${escapeHtml(shown)}</span>
                    <span class="result-frac">${hasTotal ? `${escapeHtml(String(score))} / ${total}` : "score"}</span>
                </span>
            </div>
            <div class="result-hero-body">
                <p class="result-verdict ${grade.tone}">${escapeHtml(grade.label)}</p>
                <h1>${escapeHtml(quizName)}</h1>
                <p class="muted small">${metaParts.map(escapeHtml).join(" · ")}</p>
                ${
                    missedCount > 0
                        ? '<p class="result-hero-actions"><button class="btn btn-ghost btn-small" type="button" data-scroll-to="missed">Review mistakes</button></p>'
                        : ""
                }
            </div>
        </section>
    `;
}

/** Four tiles: correct, missed, personal best, change since the previous attempt. */
function statsHtml({ score, missedCount, history, result }) {
    if (history.length === 0) return "";

    const percents = history.map(resultPercent).filter((value) => value !== null);
    if (percents.length === 0) return "";

    const best = Math.max(...percents);
    const average = Math.round(percents.reduce((sum, value) => sum + value, 0) / percents.length);

    // "Previous" is the attempt before *this* one, not the second-to-last overall —
    // an old review opened months later must compare against its own neighbour.
    const index = history.findIndex((entry) => entry.id === result.id);
    const previousPercent = index > 0 ? resultPercent(history[index - 1]) : null;
    const current = resultPercent(result);
    const delta =
        previousPercent === null || current === null ? null : current - previousPercent;

    const isBest = current !== null && current >= best;

    const tiles = [
        { label: "Correct", value: Number.isFinite(score) ? String(score) : "—", note: "of the questions asked" },
        {
            label: "Missed",
            value: String(missedCount),
            note: missedCount ? "review below" : "perfect!"
        },
        {
            label: "Personal best",
            value: `${best}%`,
            note: isBest ? "New best! ▲" : `this time ${current ?? "—"}%`,
            tone: isBest ? "up" : ""
        },
        {
            label: "Since last attempt",
            value: delta === null ? "—" : `${delta > 0 ? "+" : ""}${delta}%`,
            note: delta === null ? "first attempt" : delta > 0 ? "▲ improving" : delta < 0 ? "▼ dropped" : "no change",
            tone: delta === null || delta === 0 ? "" : delta > 0 ? "up" : "down"
        }
    ];

    return `
        <section class="result-stats">
            ${tiles
                .map(
                    (tile) => `
                <div class="result-stat">
                    <span class="result-stat-value">${escapeHtml(tile.value)}</span>
                    <span class="result-stat-label">${escapeHtml(tile.label)}</span>
                    <span class="result-stat-note${tile.tone ? ` ${tile.tone}` : ""}">${escapeHtml(tile.note)}</span>
                </div>`
                )
                .join("")}
        </section>
    `;
}

/**
 * ✓ / number chip per question.
 *
 * Falls back to `is_correct` when the snapshot has no `credit` — every attempt
 * recorded before the game sent partial credit otherwise looked like a total miss,
 * which contradicted the "2 correct" tile directly above it.
 */
function trackerDot(entry) {
    const credit = answerCredit(entry);
    const isCorrect = credit !== null ? credit >= 1 : entry?.is_correct === true;
    const isPartial = credit !== null && credit > 0 && credit < 1;
    const number = Number(entry.order ?? entry.question);
    const label = Number.isFinite(number) ? String(number) : "?";
    const anchor = Number.isFinite(number) ? `q${number}` : "missed";

    if (isCorrect) {
        return `<span class="qdot qdot-ok" title="Question ${escapeHtml(label)}: correct">✓</span>`;
    }
    if (isPartial) {
        return `<button class="qdot qdot-part" type="button" data-scroll-to="${escapeHtml(
            anchor
        )}" title="Question ${escapeHtml(label)}: partially correct">${escapeHtml(label)}</button>`;
    }
    // A plain `#missed` anchor would be read by the hash router as a route and
    // throw the reader back to their dashboard, so scroll in place instead.
    return `<button class="qdot qdot-miss" type="button" data-scroll-to="${escapeHtml(
        anchor
    )}" title="Question ${escapeHtml(label)}: missed">${escapeHtml(label)}</button>`;
}

/** Score-per-attempt line chart, drawn as inline SVG — no library, no extra reads. */
function historyHtml({ history, result, percent }) {
    const points = history
        .map((entry, index) => ({ index, percent: resultPercent(entry), id: entry.id }))
        .filter((point) => point.percent !== null);

    if (points.length < 2) return "";

    const width = 640;
    const height = 220;
    const padLeft = 38;
    const padRight = 20;
    // padTop leaves room for the value label of a 100% point, which would otherwise
    // be clipped by the top edge.
    const padTop = 28;
    const padBottom = 26;
    const x = (i) => padLeft + (i * (width - padLeft - padRight)) / (points.length - 1);
    const y = (value) => padTop + (1 - value / 100) * (height - padTop - padBottom);
    // Centre-aligned text on the outermost points would spill past the viewBox and
    // clip, so the first is left-aligned and the last right-aligned.
    const anchor = (i) => (i === 0 ? "start" : i === points.length - 1 ? "end" : "middle");

    const line = points.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(p.percent).toFixed(1)}`).join(" ");
    const area = `${line} L${x(points.length - 1).toFixed(1)} ${y(0)} L${x(0).toFixed(1)} ${y(0)} Z`;

    const grid = [0, 25, 50, 75, 100]
        .map(
            (value) =>
                `<line class="chart-grid" x1="${padLeft}" x2="${width - padRight}" y1="${y(value)}" y2="${y(
                    value
                )}" /><text x="${padLeft - 8}" y="${y(value) + 4}" text-anchor="end">${value}%</text>`
        )
        .join("");

    // Label every point when there are few, otherwise every other one plus the
    // first and last, so 40 attempts do not turn the axis into mush.
    const step = points.length > 10 ? Math.ceil(points.length / 6) : 1;
    const dots = points
        .map((point, i) => {
            const isCurrent = point.id === result.id;
            const showLabel = isCurrent || i === 0 || i === points.length - 1 || i % step === 0;
            // The value sits above the dot; with many attempts only the highlighted
            // one is labelled, or the numbers collide.
            const showValue = isCurrent || points.length <= 8;
            return (
                `<circle class="chart-dot${isCurrent ? " is-current" : ""}" cx="${x(i).toFixed(1)}" cy="${y(
                    point.percent
                ).toFixed(1)}" r="${isCurrent ? 6 : 4}"><title>Attempt ${i + 1}: ${point.percent}%</title></circle>` +
                (showValue
                    ? `<text class="chart-value${isCurrent ? " is-current" : ""}" x="${x(i).toFixed(1)}" y="${(
                          y(point.percent) - 12
                      ).toFixed(1)}" text-anchor="${anchor(i)}">${point.percent}%</text>`
                    : "") +
                (showLabel
                    ? `<text x="${x(i).toFixed(1)}" y="${height - 8}" text-anchor="${anchor(i)}">#${
                          i + 1
                      }</text>`
                    : "")
            );
        })
        .join("");

    return `
        <section class="card">
            <h2>Your progress</h2>
            <p class="muted small">Every attempt on this quiz, oldest first.</p>
            <div class="chart-scroll">
                <svg class="chart" viewBox="0 0 ${width} ${height}" role="img"
                     aria-label="Score by attempt, ${points.length} attempts">
                    ${grid}
                    <line class="chart-pass" x1="${padLeft}" x2="${width - padRight}" y1="${y(
                        PASS_MARK
                    )}" y2="${y(PASS_MARK)}" />
                    <path class="chart-area" d="${area}" />
                    <path class="chart-line" d="${line}" />
                    ${dots}
                </svg>
            </div>
            <div class="chart-legend muted small">
                <span><i class="swatch-line"></i>Score per attempt</span>
                <span><i class="swatch-pass"></i>Pass mark (${PASS_MARK}%)</span>
            </div>
        </section>
    `;
}

function shellHtml(inner) {
    return `<h1>Result review</h1>${inner}`;
}

function pageBackRow(href, label) {
    return `<p class="back-row">
        <a class="btn btn-ghost btn-small" href="${href}">&larr; ${escapeHtml(label)}</a>
    </p>`;
}

/**
 * "Report a problem" for the student who owns the attempt.
 *
 * It lives on the review page because this is the only place a student can see
 * what the quiz actually asked — which is what makes the report useful. Writes
 * `quizReports/{resultId}`, so one attempt can be reported once and the
 * coordinator can trace it back to these exact answers.
 */
function mountReportForm(root, result) {
    const card = document.createElement("section");
    card.className = "card no-print";
    card.innerHTML = `
        <h2>Report a problem</h2>
        <p class="muted small">
            Sends this attempt to the academic coordinator. One report per attempt.
        </p>
        <div class="field">
            <label for="report-reason">What is wrong?</label>
            <select id="report-reason">
                ${REPORT_REASONS.map(
                    (reason) => `<option value="${reason.value}">${escapeHtml(reason.label)}</option>`
                ).join("")}
            </select>
        </div>
        <div class="field">
            <label for="report-note">Details (optional)</label>
            <input id="report-note" type="text" maxlength="300" placeholder="Which question?" />
        </div>
        <p class="alert error hidden" role="alert"></p>
        <p class="alert ok hidden" role="status"></p>
        <div class="form-actions">
            <button class="btn btn-small" type="button" id="report-send">Send report</button>
        </div>
    `;

    const links = root.querySelector(".links");
    if (links) links.before(card);
    else root.appendChild(card);

    const select = card.querySelector("#report-reason");
    const note = card.querySelector("#report-note");
    const errorBox = card.querySelector(".alert.error");
    const okBox = card.querySelector(".alert.ok");
    const button = card.querySelector("#report-send");

    button.addEventListener("click", async () => {
        button.disabled = true;
        errorBox.classList.add("hidden");
        okBox.classList.add("hidden");
        try {
            await reportQuiz(result, { reason: select.value, note: note.value });
            okBox.textContent = "Report sent. The academic coordinator will look at it.";
            okBox.classList.remove("hidden");
            button.textContent = "Report sent";
        } catch (error) {
            console.error("Sending the report failed", error);
            errorBox.textContent =
                error?.code === "permission-denied"
                    ? "This attempt has already been reported, or it is not yours to report."
                    : describeDataError(error);
            errorBox.classList.remove("hidden");
            button.disabled = false;
        }
    });
}

export function mount(root, ctx) {
    const { session } = ctx;
    const resultId = ctx.params?.resultId ?? "";
    // Back goes to the results tab the reader came from, not just "home".
    const back = backLinkFor(session, ctx.params?.from ?? "");
    const backLink = back.href;

    const emptyShell = (message) => `
        ${pageBackRow(backLink, back.label)}
        <section class="card">${shellHtml(message)}</section>
        <p class="links"><a href="${backLink}">${escapeHtml(back.label)}</a></p>
    `;

    if (!resultId) {
        root.innerHTML = emptyShell('<p class="alert error">No result was selected.</p>');
        return;
    }

    root.innerHTML = `
        ${pageBackRow(backLink, back.label)}
        <section class="card">${shellHtml('<p class="muted">Loading…</p>')}</section>
        <p class="links"><a href="${backLink}">${escapeHtml(back.label)}</a></p>
    `;

    (async () => {
        try {
            const result = await fetchResultById(resultId);
            if (!result) {
                root.innerHTML = emptyShell('<p class="alert error">That result no longer exists.</p>');
                return;
            }

            const snapshot = await fetchResultDetail(resultId);
            const [quiz, questions, history] = await Promise.all([
                fetchQuizDoc(result.quizId),
                // A snapshot renders without the quiz, so a deleted one costs nothing.
                snapshot || resultAnswerSnapshot(result)
                    ? Promise.resolve([])
                    : fetchQuizQuestions(result.quizId),
                // Every attempt of this quiz by this student, oldest first. Rules
                // decide the filters, so the viewer is passed through.
                fetchQuizHistory({
                    quizId: result.quizId,
                    studentId: result.studentId,
                    viewerUid: session.user?.uid ?? "",
                    isAdmin: canSeeEveryone(session)
                })
            ]);

            root.innerHTML = pageHtml({
                result,
                quiz,
                questions,
                backLink,
                backLabel: back.label,
                snapshot,
                history
            });

            // Only the student who sat the attempt may flag it; staff never get
            // this card (they act on it from the coordinator queue instead).
            if (session.role === ROLE.STUDENT && result.studentId === session.user?.uid) {
                mountReportForm(root, result);
            }

            // Scroll in place. A plain `#missed` link would change the hash, and the
            // router treats any hash as a route — it would navigate away instead.
            root.querySelectorAll("[data-scroll-to]").forEach((button) => {
                button.addEventListener("click", () => {
                    document
                        .getElementById(button.dataset.scrollTo)
                        ?.scrollIntoView({ behavior: "smooth", block: "start" });
                });
            });
        } catch (error) {
            console.error("Could not load result", error);
            root.innerHTML = emptyShell(
                `<p class="alert error">${escapeHtml(describeDataError(error))}</p>`
            );
        }
    })();
}
