// Sorting, paging and header helpers shared by the teacher and student result
// tables, so the two cannot drift apart.

import { escapeHtml } from "./html.js";
import { toMillis } from "./data.js";

/** Score rank used for sorting: percentage, so quizzes of different length compare fairly. */
export function resultScoreRank(result) {
    const score = Number(result?.score);
    const total = Number(result?.total);
    return total > 0 && Number.isFinite(score) ? score / total : null;
}

/**
 * Orders results for a table. `sort` is `{ key: "submitted"|"score", dir }`.
 * Results with no usable `total` cannot be ranked, so they always sit last.
 */
export function sortResults(results, sort = {}) {
    const key = sort.key === "score" ? "score" : "submitted";
    const direction = sort.dir === "asc" ? 1 : -1;

    return results.slice().sort((a, b) => {
        const timeA = toMillis(a.submitted_at);
        const timeB = toMillis(b.submitted_at);

        if (key === "score") {
            const rankA = resultScoreRank(a);
            const rankB = resultScoreRank(b);
            if (rankA === null && rankB === null) return timeB - timeA;
            if (rankA === null) return 1;
            if (rankB === null) return -1;
            if (rankA !== rankB) return (rankA - rankB) * direction;
            // Equal scores: newest first, whatever the direction.
            return timeB - timeA;
        }

        if (timeA === timeB) return 0;
        return (timeA - timeB) * direction;
    });
}

/** Case-insensitive match on a student's display name. */
export function filterResultsByStudent(results, query, studentLabel) {
    const needle = String(query ?? "").trim().toLowerCase();
    if (!needle) return results;
    return results.filter((result) => String(studentLabel(result.studentId)).toLowerCase().includes(needle));
}

/** A table header cell that sorts when clicked, with an arrow on the active one. */
export function sortHeader(key, label, sort = {}) {
    const active = sort.key === key;
    const arrow = active ? (sort.dir === "asc" ? "▲" : "▼") : "";
    return `<button class="th-sort${active ? " is-active" : ""}" type="button" data-sort="${key}">${escapeHtml(
        label
    )}${arrow ? ` <span aria-hidden="true">${arrow}</span>` : ""}</button>`;
}

/** "Showing 1–25 of 60" plus Prev/Next, or a plain count when one page is enough. */
export function pagerHtml({ total, page = 1, pageSize = 25 }) {
    if (total === 0) return "";

    const pages = Math.max(1, Math.ceil(total / pageSize));
    const current = Math.min(Math.max(1, Number(page) || 1), pages);

    if (total <= pageSize) return `<p class="muted small">${total} attempt(s).</p>`;

    const start = (current - 1) * pageSize;
    const shown = Math.min(pageSize, total - start);

    return `
        <div class="pager">
            <span class="muted small">Showing ${start + 1}–${start + shown} of ${total}</span>
            <div class="row-actions">
                <button class="btn btn-ghost btn-small" type="button" data-page="prev"${
                    current === 1 ? " disabled" : ""
                }>Previous</button>
                <button class="btn btn-ghost btn-small" type="button" data-page="next"${
                    current === pages ? " disabled" : ""
                }>Next</button>
            </div>
        </div>
    `;
}

/** The four sort choices offered in the phone dropdown. */
export function sortOptionsHtml(sort = {}) {
    const options = [
        ["submitted:desc", "Newest first"],
        ["submitted:asc", "Oldest first"],
        ["score:desc", "Highest score"],
        ["score:asc", "Lowest score"]
    ];

    return options
        .map(([value, label]) => {
            const [key, dir] = value.split(":");
            const selected = sort.key === key && sort.dir === dir;
            return `<option value="${value}"${selected ? " selected" : ""}>${label}</option>`;
        })
        .join("");
}
