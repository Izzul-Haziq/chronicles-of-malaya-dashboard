// Story progress: what the player has actually done in the game, read from
// progress/{uid} (written by the game's ProgressSync autoload).
//
//   #/progress              the signed-in student's own progress
//   #/progress?uid=…        a student's progress, for a teacher or an admin
//   #/progress?chapter=…    the same page with one chapter highlighted (the game's
//                           "Progress online" button links here)
import { escapeHtml } from "../html.js";
import { session, homeRoute, ROLE, canSeeEveryone } from "../session.js";
import {
    fetchProgress,
    fetchUsersByIds,
    formatUnixSeconds,
    formatPlaytime,
    progressChapterRows,
    describeDataError
} from "../data.js";

function backLinkFor() {
    // Always the signed-in user's own dashboard: a student's page is scoped to
    // themselves, and a teacher who came from a roster can reach it again from
    // there.
    return `<a href="#${homeRoute()}">← Back to the dashboard</a>`;
}

function chromeHtml({ heading, body, back = backLinkFor() }) {
    return `
        <div class="page-body">
            <p class="back-row">${back}</p>
            <h1 class="eyebrow">${escapeHtml(heading)}</h1>
            ${body}
        </div>
    `;
}

/** Ring + name + last-played line, the same card the result review uses. */
function heroHtml({ percent, studentName, metaParts }) {
    const circumference = 339.292;
    const filled = Math.max(0, Math.min(100, Number(percent) || 0));
    const offset = circumference * (1 - filled / 100);
    // Same reasoning as the chapter bars: teal while in progress, green at 100%,
    // red only for "nothing done at all" — not the quiz grade bands.
    const tone = filled >= 100 ? "excellent" : filled > 0 ? "good" : "failed";

    return `
        <section class="card result-hero">
            <div class="result-ring ${tone}">
                <svg viewBox="0 0 120 120" aria-hidden="true">
                    <circle class="track" cx="60" cy="60" r="54" fill="none" stroke-width="10" />
                    <circle class="bar" cx="60" cy="60" r="54" fill="none" stroke-width="10"
                            stroke-linecap="round" stroke-dasharray="${circumference}"
                            stroke-dashoffset="${offset}" />
                </svg>
                <span class="result-ring-label">
                    <span class="result-pct">${escapeHtml(String(Math.round(filled)))}%</span>
                    <span class="result-frac">story</span>
                </span>
            </div>
            <div class="result-hero-body">
                <p class="result-verdict ${tone}">${escapeHtml(verdictFor(filled))}</p>
                <h1>${escapeHtml(studentName)}</h1>
                <p class="muted small">${metaParts.map(escapeHtml).join(" · ")}</p>
            </div>
        </section>
    `;
}

function verdictFor(percent) {
    if (percent >= 100) return "Story complete";
    if (percent > 0) return "In progress";
    return "Not started";
}

function tilesHtml({ rows, playSeconds, lastPlayedAt }) {
    const complete = rows.filter((row) => row.complete).length;
    const scenesDone = rows.reduce((sum, row) => sum + row.beatsDone, 0);
    const scenesTotal = rows.reduce((sum, row) => sum + row.beatsTotal, 0);

    const tiles = [
        { label: "Chapters finished", value: `${complete} / ${rows.length}`, note: complete ? "well done!" : "keep going" },
        { label: "Scenes played", value: `${scenesDone} / ${scenesTotal}`, note: "across all chapters" },
        { label: "Time in game", value: formatPlaytime(playSeconds), note: "most recent chapter" },
        { label: "Last played", value: formatUnixSeconds(lastPlayedAt), note: "from the game save" }
    ];

    return `
        <section class="result-stats">
            ${tiles
                .map(
                    (tile) => `
                <div class="result-stat">
                    <span class="result-stat-value">${escapeHtml(tile.value)}</span>
                    <span class="result-stat-label">${escapeHtml(tile.label)}</span>
                    <span class="result-stat-note">${escapeHtml(tile.note)}</span>
                </div>`
                )
                .join("")}
        </section>
    `;
}

function chapterCardHtml(row, highlighted) {
    const status = row.complete
        ? '<span class="tag tag-taken">Completed</span>'
        : row.replaying
          ? '<span class="tag tag-warn">Replaying</span>'
          : row.bestPercent > 0
            ? '<span class="tag tag-new">In progress</span>'
            : '<span class="tag tag-partial">Not started</span>';

    const facts = [
        `${row.beatsDone} / ${row.beatsTotal} scenes`,
        `${row.objectivesDone} / ${row.objectivesTotal} objectives`,
        `best ${row.bestPercent}%`,
        `played ${formatPlaytime(row.playSeconds)}`
    ];
    if (row.completedAt > 0) facts.push(`finished ${formatUnixSeconds(row.completedAt)}`);
    else if (row.lastPlayedAt > 0) facts.push(`last played ${formatUnixSeconds(row.lastPlayedAt)}`);

    const barWidth = Math.max(0, Math.min(100, row.percent));

    return `
        <section class="card progress-chapter${highlighted ? " is-highlighted" : ""}">
            <div class="progress-chapter-head">
                <h2>${escapeHtml(row.title)}</h2>
                ${status}
            </div>
            <div class="report-bar progress-chapter-bar">
                <div class="report-bar-fill ${barTone(row.percent)}" style="width: ${barWidth}%"></div>
            </div>
            <p class="progress-chapter-pct">${escapeHtml(String(Math.round(row.percent)))}%</p>
            <p class="muted small">${facts.map(escapeHtml).join(" · ")}</p>
            ${
                row.currentBeat
                    ? `<p class="muted small">Next up: <strong>${escapeHtml(row.currentBeat)}</strong></p>`
                    : ""
            }
        </section>
    `;
}

// Progress is not a grade: partial is teal, complete is green. The report's
// grade tones would paint 37% red, which reads as "failed" rather than "on the
// way".
function barTone(percent) {
    return percent >= 100 ? "is-excellent" : "";
}

function emptyBody({ isSelf }) {
    return `
        <section class="card">
            <h2>No story progress yet</h2>
            <p class="muted">
                Nothing has been synced from the game for ${isSelf ? "your account" : "this student"} yet.
                Progress uploads a few seconds after an objective is completed, and only on a
                signed-in account.
            </p>
            ${isSelf ? '<p class="muted small">Open the game, sign in, and play the first chapter.</p>' : ""}
        </section>
    `;
}

async function buildBody({ uid, chapter, isSelf }) {
    const progress = await fetchProgress(uid);
    if (!progress) return emptyBody({ isSelf });

    let name = session.profile?.Username ?? session.user?.email ?? "Student";
    if (!isSelf) {
        const profiles = await fetchUsersByIds([uid]);
        name = (profiles.get(uid)?.Username ?? "").trim() || "Student";
    }

    const rows = progressChapterRows(progress);
    if (rows.length === 0) return emptyBody({ isSelf });

    const overall = Math.round(Number(progress.total_percent ?? 0));
    const playSeconds = rows.reduce((sum, row) => sum + row.playSeconds, 0);
    const lastPlayedAt = rows.reduce((latest, row) => Math.max(latest, row.lastPlayedAt), 0);

    const highlighted = chapter ? rows.filter((row) => row.chapterId === chapter) : [];

    return `
        ${heroHtml({
            percent: overall,
            studentName: name,
            metaParts: [`${rows.length} chapter${rows.length === 1 ? "" : "s"}`, `synced ${formatUnixSeconds(progress.updated_at)}`]
        })}
        ${tilesHtml({ rows, playSeconds, lastPlayedAt })}
        ${
            progress.stale
                ? '<section class="card"><p class="alert error">This copy was written by an older version of the game. Play it once on the current version to refresh it.</p></section>'
                : ""
        }
        <section class="progress-list">
            ${(highlighted.length ? highlighted : rows).map((row) => chapterCardHtml(row, highlighted.length > 0)).join("")}
        </section>
        <p class="links">
            <a class="btn btn-ghost btn-small" href="#/report/student?uid=${encodeURIComponent(uid)}">Printable report</a>
        </p>
    `;
}

function show(root, html) {
    root.innerHTML = chromeHtml({ heading: "Story progress", body: html });
}

export function mount(root, ctx) {
    const requested = ctx.params?.uid ?? "";
    const chapter = ctx.params?.chapter ?? "";
    const me = session.user?.uid ?? "";
    const uid = requested || me;
    const isSelf = !requested || requested === me;

    if (requested && session.role === ROLE.STUDENT) {
        show(root, '<section class="card"><p class="alert error">You can only see your own progress.</p></section>');
        return;
    }

    // A teacher may open a student on their roster, and the coordinator or an
    // administrator may open anyone; the Firestore rules decide the rest, so
    // anything else is reported as "not shared with you" below.
    if (requested && !isSelf && session.role !== ROLE.TEACHER && !canSeeEveryone(session)) {
        show(root, '<section class="card"><p class="alert error">Only a teacher, the academic coordinator or an administrator may view another student.</p></section>');
        return;
    }

    show(root, '<section class="card"><p class="muted">Loading…</p></section>');

    let cancelled = false;

    buildBody({ uid, chapter, isSelf })
        .then((body) => {
            if (!cancelled) show(root, body);
        })
        .catch((error) => {
            if (cancelled) return;
            console.error("Could not load story progress", error);
            const message =
                error?.code === "permission-denied"
                    ? "This progress is not shared with you."
                    : describeDataError(error);
            show(root, `<section class="card"><p class="alert error">${escapeHtml(message)}</p></section>`);
        });

    return () => {
        cancelled = true;
    };
}
