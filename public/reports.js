// Printable report layouts for the two reporting documents the dashboard offers:
// one student's progress across quizzes, and one quiz's results across a class.
//
// These builders are pure and import nothing but `escapeHtml`, so the layout can
// be rendered and checked with fixture data outside the browser. All Firestore
// access, grading and date formatting live in the caller (`views/report.js`),
// which is what keeps the grade thresholds in one place.

import { escapeHtml } from "./html.js";

const DASH = "—";

function percentText(value) {
    return Number.isFinite(value) ? `${value}%` : DASH;
}

function tileHtml(tile) {
    return `<li class="report-tile">
        <span class="report-tile-value">${escapeHtml(tile.value)}</span>
        <span class="report-tile-label">${escapeHtml(tile.label)}</span>
    </li>`;
}

function tilesHtml(tiles) {
    return tiles?.length ? `<ul class="report-tiles">${tiles.map(tileHtml).join("")}</ul>` : "";
}

/** A percent rendered as a bar plus its value — bars print cleanly, charts do not. */
function barCell(value, tone = "") {
    const width = Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : 0;
    const label = percentText(value);
    return `<td class="report-bar-cell" data-l="Best">
        <span class="report-bar"><span class="report-bar-fill${tone ? ` is-${tone}` : ""}" style="width:${width}%"></span></span>
        <span class="report-bar-value">${escapeHtml(label)}</span>
    </td>`;
}

function distributionHtml(distribution) {
    if (!distribution?.length) return "";
    const rows = distribution
        .map(
            (band) => `<tr>
                <th scope="row" class="report-dist-label">${escapeHtml(band.label)}</th>
                <td class="report-dist-bar">
                    <span class="report-bar"><span class="report-bar-fill is-${escapeHtml(
                        band.tone
                    )}" style="width:${Number.isFinite(band.percent) ? band.percent : 0}%"></span></span>
                </td>
                <td class="report-dist-count">${escapeHtml(String(band.count))}</td>
            </tr>`
        )
        .join("");
    return `<section class="report-block">
        <h2>Grade distribution</h2>
        <table class="report-dist">${rows}</table>
    </section>`;
}

function emptyHtml(message) {
    return `<p class="report-empty">${escapeHtml(message)}</p>`;
}

/**
 * Story progress from the game (`model.story`, prepared by views/report.js).
 *
 * Objectives are deliberately left out: a parent or teacher wants "how far did
 * they get", and the 12 objective ids mean nothing outside the game.
 */
function storyHtml(story) {
    if (!story?.rows?.length) return "";

    const rows = story.rows
        .map(
            (row) => `<tr>
                <td class="report-quiz">${escapeHtml(row.title)}</td>
                ${barCell(row.percent, row.tone)}
                <td data-l="Scenes">${escapeHtml(row.scenes)}</td>
                <td data-l="Current scene">${escapeHtml(row.currentBeat || DASH)}</td>
                <td data-l="Playtime">${escapeHtml(row.playtime)}</td>
                <td class="report-stamp-cell" data-l="Last played">${escapeHtml(row.lastPlayed)}</td>
                <td class="report-stamp-cell" data-l="Completed">${escapeHtml(row.completed)}</td>
            </tr>`
        )
        .join("");

    return `<section class="report-block">
        <h2>Story progress</h2>
        <table class="report-table report-story">
            <thead>
                <tr>
                    <th>Chapter</th><th>Progress</th><th>Scenes</th><th>Current scene</th>
                    <th>Playtime</th><th>Last played</th><th>Completed</th>
                </tr>
            </thead>
            <tbody>${rows}</tbody>
        </table>
        ${story.note ? `<p class="report-note">${escapeHtml(story.note)}</p>` : ""}
    </section>`;
}

function sheetHtml({ title, subject, subtitle, generated, body, note }) {
    return `<article class="report-sheet" id="report-sheet">
        <header class="report-head">
            <div>
                <p class="report-brand">Chronicles of Malaya</p>
                <h1 class="report-title">${escapeHtml(title)}</h1>
            </div>
            <p class="report-stamp">${escapeHtml(generated)}</p>
        </header>

        <p class="report-subject">${escapeHtml(subject)}${
            subtitle ? `<span class="report-sub"> · ${escapeHtml(subtitle)}</span>` : ""
        }</p>

        ${body}

        ${note ? `<p class="report-note">${escapeHtml(note)}</p>` : ""}

        <footer class="report-foot">
            Generated from Chronicles of Malaya · ${escapeHtml(generated)}
        </footer>
    </article>`;
}

/** One student, every quiz they have attempted with this teacher. */
export function studentReportHtml(model) {
    const rows = (model.rows ?? [])
        .map(
            (row) => `<tr>
                <td class="report-quiz">${escapeHtml(row.quiz)}</td>
                <td data-l="Attempts">${escapeHtml(row.attempts)}</td>
                ${barCell(row.best, row.tone)}
                <td data-l="Last">${escapeHtml(row.last)}</td>
                <td data-l="Grade"><span class="report-grade is-${escapeHtml(row.tone)}">${escapeHtml(
                    row.grade
                )}</span></td>
                <td class="report-stamp-cell" data-l="Submitted">${escapeHtml(row.submitted)}</td>
            </tr>`
        )
        .join("");

    const table = (model.rows ?? []).length
        ? `<section class="report-block">
                <h2>Results by quiz</h2>
                <table class="report-table">
                    <thead>
                        <tr>
                            <th>Quiz</th><th>Attempts</th><th>Best</th><th>Last</th><th>Grade</th><th>Submitted</th>
                        </tr>
                    </thead>
                    <tbody>${rows}</tbody>
                </table>
            </section>`
        : emptyHtml(model.emptyMessage ?? "No results recorded yet.");

    return sheetHtml({
        title: model.title,
        subject: model.subject,
        subtitle: model.subtitle,
        generated: model.generated,
        body: `${tilesHtml(model.tiles)}${storyHtml(model.story)}${table}`,
        note: model.note
    });
}

/** One quiz, every student who attempted it. */
export function quizReportHtml(model) {
    const rows = (model.rows ?? [])
        .map(
            (row) => `<tr>
                <td class="report-student">${escapeHtml(row.student)}</td>
                <td data-l="Attempts">${escapeHtml(row.attempts)}</td>
                ${barCell(row.best, row.tone)}
                <td data-l="Last">${escapeHtml(row.last)}</td>
                <td data-l="Grade"><span class="report-grade is-${escapeHtml(row.tone)}">${escapeHtml(
                    row.grade
                )}</span></td>
                <td class="report-stamp-cell" data-l="Submitted">${escapeHtml(row.submitted)}</td>
            </tr>`
        )
        .join("");

    const table = (model.rows ?? []).length
        ? `<section class="report-block">
                <h2>Students</h2>
                <table class="report-table">
                    <thead>
                        <tr>
                            <th>Student</th><th>Attempts</th><th>Best</th><th>Last</th><th>Grade</th><th>Submitted</th>
                        </tr>
                    </thead>
                    <tbody>${rows}</tbody>
                </table>
            </section>`
        : emptyHtml(model.emptyMessage ?? "No student has attempted this quiz yet.");

    return sheetHtml({
        title: model.title,
        subject: model.subject,
        subtitle: model.subtitle,
        generated: model.generated,
        body: `${tilesHtml(model.tiles)}${distributionHtml(model.distribution)}${table}`,
        note: model.note
    });
}

export function reportHtml(model) {
    return model.kind === "quiz" ? quizReportHtml(model) : studentReportHtml(model);
}

/**
 * The PDF filename. Chrome/Safari name a printed file after `document.title`, so
 * the caller assigns this before calling `print()`.
 */
export function reportTitle(model) {
    const subject = String(model?.subject ?? "").trim();
    const title = String(model?.title ?? "Report").trim();
    return subject ? `${subject} — ${title}` : title;
}
