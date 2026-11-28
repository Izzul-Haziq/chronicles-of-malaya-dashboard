// Two printable documents, both laid out by `reports.js`:
//   #/report/student?uid=…   one student's progress across every quiz
//   #/report/quiz?quizId=…   one quiz's results across the whole class
//
// The page is a light "sheet" that mirrors paper exactly, so what is on screen is
// what lands in the PDF. "Save as PDF" is the browser's own print dialog: no PDF
// library, real vector text, and a filename taken from `document.title`.

import { escapeHtml } from "../html.js";
import { ROLE, canSeeEveryone } from "../session.js";
import {
    PASS_MARK,
    countQuizQuestions,
    describeDataError,
    fetchAllResults,
    fetchProgress,
    fetchQuizzesById,
    fetchQuizDoc,
    fetchRoster,
    fetchStudentResults,
    fetchTeacherResults,
    fetchUsersByIds,
    formatDateTime,
    formatPlaytime,
    formatUnixSeconds,
    gradeFor,
    progressChapterRows,
    resultPercent,
    toMillis,
    quizAttemptLimit
} from "../data.js";
import { reportHtml, reportTitle } from "../reports.js";

function generatedStamp() {
    return new Date().toLocaleString(undefined, { dateStyle: "long", timeStyle: "short" });
}

function mean(values) {
    const usable = values.filter((value) => Number.isFinite(value));
    if (!usable.length) return null;
    return Math.round(usable.reduce((sum, value) => sum + value, 0) / usable.length);
}

/** Groups a student's results by quiz, newest attempt winning "Last". */
function quizRowsFor(quizById, results) {
    const groups = new Map();
    for (const result of results) {
        if (!groups.has(result.quizId)) groups.set(result.quizId, []);
        groups.get(result.quizId).push(result);
    }

    return [...groups.entries()]
        .map(([quizId, attempts]) => {
            const ordered = attempts
                .slice()
                .sort((a, b) => toMillis(a.submitted_at) - toMillis(b.submitted_at));
            const percents = ordered.map(resultPercent).filter((value) => Number.isFinite(value));
            const best = percents.length ? Math.max(...percents) : null;
            const lastEntry = ordered[ordered.length - 1];
            const grade = gradeFor(best ?? NaN);
            return {
                quiz: quizById.get(quizId)?.name?.trim() || "(deleted quiz)",
                attempts: String(attempts.length),
                best,
                tone: grade.tone,
                grade: best === null ? "—" : grade.label,
                last: percentText(resultPercent(lastEntry)),
                submitted: formatDateTime(lastEntry.submitted_at)
            };
        })
        .sort((a, b) => (b.best ?? -1) - (a.best ?? -1) || a.quiz.localeCompare(b.quiz));
}

function percentText(value) {
    return Number.isFinite(value) ? `${value}%` : "—";
}

/**
 * Story progress rows for the report. Any failure (no document, rules refusal,
 * old save layout) must leave the quiz report intact, so this never throws.
 */
async function storyFor(uid) {
    try {
        const progress = await fetchProgress(uid);
        if (!progress || progress.stale) return null;

        const rows = progressChapterRows(progress).map((row) => ({
            title: row.title,
            percent: row.percent,
            tone: gradeFor(row.percent).tone,
            scenes: `${row.beatsDone} / ${row.beatsTotal}`,
            currentBeat: row.currentBeat,
            playtime: formatPlaytime(row.playSeconds),
            lastPlayed: formatUnixSeconds(row.lastPlayedAt),
            completed: row.completedAt > 0 ? formatUnixSeconds(row.completedAt) : "Not yet"
        }));

        if (!rows.length) return null;
        return {
            rows,
            note: `Synced from the game on ${formatUnixSeconds(progress.updated_at)}.`
        };
    } catch (error) {
        console.warn("Could not read story progress for the report", error);
        return null;
    }
}

async function studentModel({ uid, teacherId, session }) {
    const isSelf = uid === session.user?.uid;
    const isTeacher = session.role === ROLE.TEACHER && !canSeeEveryone(session);

    let profile = null;
    let results = [];

    if (isSelf) {
        profile = session.profile;
        results = await fetchStudentResults(uid);
    } else if (canSeeEveryone(session)) {
        profile = (await fetchUsersByIds([uid])).get(uid) ?? null;
        results = (await fetchAllResults()).filter((result) => result.studentId === uid);
    } else {
        const roster = await fetchRoster(session.user.uid);
        profile = roster.find((student) => student.id === uid) ?? null;
        if (!profile) profile = (await fetchUsersByIds([uid])).get(uid) ?? null;
        // Rules only let a teacher list their own results, so scope by teacher
        // first and filter here rather than trusting an unfiltered query.
        results = (await fetchTeacherResults(session.user.uid)).filter((r) => r.studentId === uid);
    }

    // A student can be in several classes; `teacherId` narrows the report to the
    // results one teacher set, which is what a parent or that teacher wants.
    if (teacherId) {
        results = results.filter((result) => result.teacherId === teacherId);
    }

    // A student removed from the roster keeps their old results; only refuse a
    // report when there is nothing at all to show.
    if (!isSelf && !profile && results.length === 0) {
        throw new Error("profile-not-found");
    }

    const quizzes = await fetchQuizzesById(results.map((result) => result.quizId));
    const quizById = new Map(quizzes.map((quiz) => [quiz.id, quiz]));
    const rows = quizRowsFor(quizById, results);
    const bests = rows.map((row) => row.best).filter((value) => Number.isFinite(value));
    const passed = bests.filter((value) => value >= PASS_MARK).length;

    const name = (profile?.Username ?? "").trim() || "(no username)";
    // Prefer the named class's teacher; otherwise the reading teacher signs it.
    const scopeTeacherName = teacherId
        ? ((await fetchUsersByIds([teacherId])).get(teacherId)?.Username ?? "").trim()
        : "";
    const subtitle = scopeTeacherName
        ? `Class: ${scopeTeacherName}`
        : isTeacher
          ? `Class teacher: ${(session.profile?.Username ?? "").trim()}`
          : isSelf
            ? "Own report"
            : "";

    return {
        kind: "student",
        title: "Student Progress Report",
        subject: name,
        subtitle,
        generated: generatedStamp(),
        tiles: [
            { label: "Quizzes", value: String(rows.length) },
            { label: "Attempts", value: String(results.length) },
            { label: "Average best", value: percentText(mean(bests)) },
            { label: "Best", value: percentText(bests.length ? Math.max(...bests) : null) },
            { label: "Pass rate", value: bests.length ? `${Math.round((passed / bests.length) * 100)}%` : "—" }
        ],
        story: await storyFor(uid),
        rows
    };
}

async function quizModel({ quizId, session }) {
    const quiz = await fetchQuizDoc(quizId);
    if (!quiz) throw new Error("quiz-not-found");

    let results = [];
    let profilesById = new Map();

    if (canSeeEveryone(session)) {
        results = (await fetchAllResults()).filter((result) => result.quizId === quizId);
        profilesById = await fetchUsersByIds(results.map((result) => result.studentId));
    } else {
        results = (await fetchTeacherResults(session.user.uid)).filter((r) => r.quizId === quizId);
        const roster = await fetchRoster(session.user.uid);
        profilesById = new Map(roster.map((student) => [student.id, student]));
    }

    const byStudent = new Map();
    for (const result of results) {
        if (!byStudent.has(result.studentId)) byStudent.set(result.studentId, []);
        byStudent.get(result.studentId).push(result);
    }

    const rows = [...byStudent.entries()]
        .map(([studentId, attempts]) => {
            const ordered = attempts
                .slice()
                .sort((a, b) => toMillis(a.submitted_at) - toMillis(b.submitted_at));
            const percents = ordered.map(resultPercent).filter((value) => Number.isFinite(value));
            const best = percents.length ? Math.max(...percents) : null;
            const lastEntry = ordered[ordered.length - 1];
            const grade = gradeFor(best ?? NaN);
            return {
                student: (profilesById.get(studentId)?.Username ?? "").trim() || "(unknown student)",
                attempts: String(attempts.length),
                best,
                tone: grade.tone,
                grade: best === null ? "—" : grade.label,
                last: percentText(resultPercent(lastEntry)),
                submitted: formatDateTime(lastEntry.submitted_at)
            };
        })
        .sort((a, b) => (b.best ?? -1) - (a.best ?? -1) || a.student.localeCompare(b.student));

    const bests = rows.map((row) => row.best).filter((value) => Number.isFinite(value));
    const passed = bests.filter((value) => value >= PASS_MARK).length;
    const bands = [
        { min: 85, label: "Excellent", tone: "excellent" },
        { min: 65, label: "Good", tone: "good" },
        { min: 50, label: "Passed", tone: "passed" },
        { min: 0, label: "Failed", tone: "failed" }
    ];
    const distribution = bands.map((band) => {
        const count = bests.filter((value) => gradeFor(value).label === band.label).length;
        return {
            label: band.label,
            tone: band.tone,
            count,
            percent: bests.length ? Math.round((count / bests.length) * 100) : 0
        };
    });

    const questionCount = await countQuizQuestions([quizId]);
    const limit = quizAttemptLimit(quiz);
    // The owner's name, not the reader's: an admin printing someone else's quiz
    // report must not sign it with their own name.
    const teacherName = canSeeEveryone(session)
        ? ((await fetchUsersByIds([quiz.teacherId])).get(quiz.teacherId)?.Username ?? "").trim()
        : (session.profile?.Username ?? "").trim();
    const details = [
        teacherName,
        `${questionCount.get(quizId) ?? 0} questions`,
        limit ? `attempt limit ${limit}` : ""
    ].filter(Boolean);

    return {
        kind: "quiz",
        title: "Class Quiz Report",
        subject: (quiz.name ?? "").trim() || "(untitled quiz)",
        subtitle: details.join(" · "),
        generated: generatedStamp(),
        tiles: [
            { label: "Students", value: String(rows.length) },
            { label: "Attempts", value: String(results.length) },
            { label: "Average best", value: percentText(mean(bests)) },
            { label: "Highest", value: percentText(bests.length ? Math.max(...bests) : null) },
            { label: "Pass rate", value: bests.length ? `${Math.round((passed / bests.length) * 100)}%` : "—" }
        ],
        distribution,
        rows
    };
}

/**
 * Where "Back" returns to. The reader came from the table that has the Report
 * button, so a teacher goes back to their roster and a student to their dashboard
 * — not to Settings, which no longer links here.
 */
function backLinkFor({ session, kind }) {
    if (session.isAdmin) {
        return {
            href: kind === "quiz" ? "#/admin?tab=quizzes" : "#/admin?tab=users",
            label: "Back to admin"
        };
    }
    if (session.isCoordinator) {
        return {
            href: kind === "quiz" ? "#/coordinator?tab=quizzes" : "#/coordinator?tab=students",
            label: "Back to coordinator"
        };
    }
    if (session.role === ROLE.TEACHER) {
        return {
            href: kind === "quiz" ? "#/teacher?tab=overview" : "#/teacher?tab=roster",
            label: "Back to dashboard"
        };
    }
    return { href: "#/student", label: "Back to dashboard" };
}

function chromeHtml({ back, heading, body, canPrint = false }) {
    return `
        <div class="report-page">
            <p class="back-row no-print">
                <a class="btn btn-ghost btn-small" href="${back.href}">&larr; ${escapeHtml(back.label)}</a>
                ${
                    canPrint
                        ? `<button class="btn btn-small" type="button" id="print-report">
                               <span class="icon icon-printer" aria-hidden="true"></span>
                               Print / Save as PDF
                           </button>`
                        : ""
                }
            </p>
            <p class="muted small no-print">${escapeHtml(heading)}</p>
            ${body}
        </div>
    `;
}

function errorBody(message) {
    return `<section class="card"><p class="alert error">${escapeHtml(message)}</p></section>`;
}

export function mount(root, ctx) {
    const { session } = ctx;
    const uid = ctx.params?.uid ?? "";
    const quizId = ctx.params?.quizId ?? "";
    const teacherId = ctx.params?.teacherId ?? "";

    const heading = quizId ? "Class quiz report" : "Student progress report";
    const back = backLinkFor({ session, kind: quizId ? "quiz" : "student" });

    // A student may only ever print their own report; teachers and admins may
    // print anyone they can read. Firestore would refuse the reads anyway, but
    // this turns a blank report into an explanation.
    if (uid && session.role === ROLE.STUDENT && uid !== session.user?.uid) {
        root.innerHTML = chromeHtml({
            back,
            heading,
            body: errorBody("You can only print your own progress report.")
        });
        return;
    }
    if (quizId && session.role !== ROLE.TEACHER && !canSeeEveryone(session)) {
        root.innerHTML = chromeHtml({
            back,
            heading,
            body: errorBody("Only a teacher or the academic coordinator can print a class quiz report.")
        });
        return;
    }
    if (!uid && !quizId) {
        root.innerHTML = chromeHtml({
            back,
            heading: "Report",
            body: errorBody("Choose a student or a quiz to build a report.")
        });
        return;
    }

    root.innerHTML = chromeHtml({
        back,
        heading,
        body: '<section class="card"><p class="muted">Building the report…</p></section>'
    });

    (async () => {
        try {
            const model = quizId ? await quizModel({ quizId, session }) : await studentModel({ uid, teacherId, session });
            const title = reportTitle(model);
            root.innerHTML = chromeHtml({ back, heading, body: reportHtml(model), canPrint: true });

            document.getElementById("print-report")?.addEventListener("click", () => {
                // Chrome and Safari name a printed file after document.title.
                document.title = title;
                window.print();
            });
            // Put the route's name back once the dialog closes, so a second print
            // still produces a named file instead of the tab title.
            window.addEventListener("afterprint", () => {
                if (document.title === title) document.title = `${heading} · Chronicles of Malaya`;
            });
        } catch (error) {
            const message =
                error?.message === "quiz-not-found"
                    ? "That quiz no longer exists."
                    : error?.message === "profile-not-found"
                      ? "That student is not on your roster."
                      : describeDataError(error);
            console.error("Report failed", error);
            root.innerHTML = chromeHtml({ back, heading, body: errorBody(message) });
        }
    })();
}
