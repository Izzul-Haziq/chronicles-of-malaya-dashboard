// Firestore reads/writes used by the dashboards, kept out of the view code.
import { db } from "./firebase.js";
import { session, reloadProfile } from "./session.js";
import {
    collection,
    query,
    where,
    getDoc,
    getDocs,
    doc,
    updateDoc,
    arrayUnion,
    arrayRemove,
    addDoc,
    setDoc,
    deleteDoc,
    serverTimestamp,
    getCountFromServer,
    writeBatch,
    Timestamp
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

/** Same alphabet the game and the security rules enforce: no I, O, 0, 1. */
export const CLASS_CODE_PATTERN = /^[A-HJ-NP-Z2-9]{7}$/;

const IN_QUERY_LIMIT = 30;

export class ClassCodeError extends Error {
    constructor(reason) {
        super(reason);
        this.reason = reason;
    }
}

export function toMillis(timestamp) {
    return typeof timestamp?.toMillis === "function" ? timestamp.toMillis() : 0;
}

export function formatDateTime(timestamp) {
    const date = typeof timestamp?.toDate === "function" ? timestamp.toDate() : null;
    return date ? date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "—";
}

/**
 * Quizzes authored in the game have no `visible` field, so anything except an
 * explicit `false` counts as published. The Godot client must use the same rule.
 */
export function quizIsVisible(quiz) {
    return quiz?.visible !== false;
}

/**
 * Official quizzes (the chapter quizzes) are playable by every student, not just
 * by classes that joined their owner. Only an admin may set the flag.
 */
export function quizIsOfficial(quiz) {
    return quiz?.official === true;
}

/** Official quizzes in chapter order (`officialOrder`, then name). */
export async function fetchOfficialQuizzes() {
    const snapshot = await getDocs(query(collection(db, "quizzes"), where("official", "==", true)));
    const rank = (quiz) => (Number.isFinite(Number(quiz.officialOrder)) ? Number(quiz.officialOrder) : 9999);

    return snapshot.docs
        .map((entry) => ({ id: entry.id, ...entry.data() }))
        .sort(
            (a, b) =>
                rank(a) - rank(b) ||
                String(a.name ?? "").localeCompare(String(b.name ?? ""))
        );
}

/** Admin only (enforced by the rules). Leaves `updated_at` alone on purpose. */
export async function setQuizOfficial(quizId, official) {
    await updateDoc(doc(db, "quizzes", quizId), { official: Boolean(official) });
}

/**
 * The submit-time snapshot of the attempt, or `null` for rows recorded before
 * the game sent one. Each entry is
 * `{ id, order, text, options, correct, picked, is_correct, explanation? }`.
 */
export function resultAnswerSnapshot(result) {
    const answers = Array.isArray(result?.answers) ? result.answers : [];
    const usable = answers.filter(
        (entry) => entry && typeof entry === "object" && ("text" in entry || "options" in entry)
    );
    return usable.length ? usable : null;
}

/** True when the entry's picks differ from the correct ids. */
export function answerIsWrong(entry) {
    if (typeof entry?.is_correct === "boolean") return !entry.is_correct;

    const correct = (Array.isArray(entry?.correct) ? entry.correct : []).map(String).sort();
    const picked = (Array.isArray(entry?.picked) ? entry.picked : []).map(String).sort();
    return correct.join("|") !== picked.join("|");
}

/**
 * 0–1 credit for one answer, or `null` when the game did not record it (results
 * submitted before partial credit existed). Multi-answer questions can earn a
 * fraction; single-answer ones are always exactly 0 or 1.
 */
export function answerCredit(entry) {
    const value = Number(entry?.credit);
    if (!Number.isFinite(value)) return null;
    return Math.min(1, Math.max(0, value));
}

/** Credited something, but not everything: worth showing as "partially correct". */
export function answerIsPartial(entry) {
    const credit = answerCredit(entry);
    return credit !== null && credit > 0 && credit < 1;
}

/**
 * Question numbers this attempt fully missed. Partially credited answers are
 * excluded: they earned marks, so counting them as "missed" would contradict the
 * percentage next to it. The review still lists them. The snapshot is
 * authoritative because it was captured at submit time; `wrongAnswer` only holds
 * positions and drifts if the quiz is reordered afterwards.
 */
export function missedQuestionNumbers(result) {
    const snapshot = resultAnswerSnapshot(result);
    if (snapshot) {
        return snapshot
            .filter((entry) => answerIsWrong(entry) && !answerIsPartial(entry))
            .map((entry) => Number(entry.order ?? entry.question))
            .filter((value) => Number.isFinite(value));
    }

    return Array.isArray(result?.wrongAnswer)
        ? result.wrongAnswer.map(Number).filter((value) => Number.isFinite(value))
        : [];
}

/**
 * Every attempt this student has on one quiz, oldest first.
 *
 * The *viewer* decides the filters, because Firestore requires a list query to be
 * provably inside the rules: a teacher must constrain `teacherId`, or the read is
 * refused outright even though a quiz has exactly one owner. Students constrain
 * `studentId`; admins need neither.
 *
 * Sorted here rather than with `orderBy` so the composite index stays two fields
 * (`studentId`+`quizId`) instead of three — `toMillis()` already backs every other
 * table in the app.
 *
 * Returns `[]` on failure (missing index, offline) so the review page still renders
 * without its history rather than erroring.
 */
export async function fetchQuizHistory({ quizId, studentId, viewerUid, isAdmin = false }) {
    if (!quizId || !studentId) return [];

    const constraints = [where("quizId", "==", quizId)];
    if (isAdmin || viewerUid === studentId) {
        constraints.push(where("studentId", "==", studentId));
    } else {
        constraints.push(where("teacherId", "==", viewerUid), where("studentId", "==", studentId));
    }

    try {
        const snapshot = await getDocs(query(collection(db, "results"), ...constraints));
        return snapshot.docs
            .map((entry) => ({ id: entry.id, ...entry.data() }))
            .sort((a, b) => toMillis(a.submitted_at) - toMillis(b.submitted_at));
    } catch (error) {
        console.warn("Could not load the attempt history", error);
        return [];
    }
}

/** Percent for one result, or null when `total` is missing (legacy documents). */
export function resultPercent(result) {
    const score = Number(result?.score);
    const total = Number(result?.total);
    return Number.isFinite(total) && total > 0 && Number.isFinite(score)
        ? Math.round((score / total) * 100)
        : null;
}

/**
 * The game's own grading bands, copied from `get_quiz_rating()` in
 * `Quiz/result Screen/result_screen.gd` so the site and the game never disagree.
 */
export const GRADE_BANDS = [
    { min: 85, label: "Excellent", tone: "excellent" },
    { min: 65, label: "Good", tone: "good" },
    { min: 50, label: "Passed", tone: "passed" },
    { min: 0, label: "Failed", tone: "failed" }
];

/** The pass mark on the progress chart — the lowest band that still passes. */
export const PASS_MARK = 50;

export function gradeFor(percent) {
    if (!Number.isFinite(percent)) return { min: 0, label: "—", tone: "failed" };
    return GRADE_BANDS.find((band) => percent >= band.min) ?? GRADE_BANDS.at(-1);
}

export async function fetchQuizzesById(quizIds) {
    const unique = [...new Set(quizIds.filter(Boolean))];
    const docs = await Promise.all(
        unique.map(async (id) => {
            const snapshot = await getDoc(doc(db, "quizzes", id));
            return snapshot.exists() ? { id, ...snapshot.data() } : null;
        })
    );
    return docs.filter(Boolean);
}

/** Newest first; sorted client-side so no composite index is needed. */
export async function fetchStudentResults(uid) {
    const snapshot = await getDocs(query(collection(db, "results"), where("studentId", "==", uid)));
    return snapshot.docs
        .map((entry) => ({ id: entry.id, ...entry.data() }))
        .sort((a, b) => toMillis(b.submitted_at) - toMillis(a.submitted_at));
}

export async function fetchQuizzesForTeachers(teacherIds) {
    const unique = [...new Set(teacherIds.filter(Boolean))];
    const quizzes = [];

    for (let start = 0; start < unique.length; start += IN_QUERY_LIMIT) {
        const chunk = unique.slice(start, start + IN_QUERY_LIMIT);
        const snapshot = await getDocs(
            query(collection(db, "quizzes"), where("teacherId", "in", chunk))
        );
        snapshot.forEach((entry) => quizzes.push({ id: entry.id, ...entry.data() }));
    }

    return quizzes.sort((a, b) => toMillis(b.updated_at) - toMillis(a.updated_at));
}

/**
 * Resolves a class code to its teacher and adds them to users/{uid}.TeacherID.
 * arrayUnion makes the write idempotent, so joining twice cannot duplicate.
 */
export async function joinClassByCode(rawCode) {
    const code = String(rawCode ?? "").trim().toUpperCase();
    if (!CLASS_CODE_PATTERN.test(code)) throw new ClassCodeError("bad-format");

    const snapshot = await getDoc(doc(db, "joinCodes", code));
    if (!snapshot.exists()) throw new ClassCodeError("not-found");

    const teacherId = snapshot.data().teacherId;
    if (!teacherId) throw new ClassCodeError("not-found");

    const joined = Array.isArray(session.profile?.TeacherID) ? session.profile.TeacherID : [];
    if (joined.includes(teacherId)) return { teacherId, already: true };

    await updateDoc(doc(db, "users", session.user.uid), { TeacherID: arrayUnion(teacherId) });
    await reloadProfile();

    return { teacherId, already: false };
}

/**
 * Student removes a teacher from their own profile. FormerTeachers keeps the
 * entry so the teacher can still read the profile behind results they hold.
 */
export async function leaveClass(teacherUid) {
    await updateDoc(doc(db, "users", session.user.uid), {
        TeacherID: arrayRemove(teacherUid),
        FormerTeachers: arrayUnion(teacherUid)
    });
    await reloadProfile();
}

/**
 * Teacher removes a student from their roster. The student keeps their profile
 * and their results; only the class link goes away, and FormerTeachers records
 * the hand-off so the teacher keeps read access to the username.
 */
export async function removeStudentFromClass(studentUid) {
    const teacherUid = session.user.uid;
    await updateDoc(doc(db, "users", studentUid), {
        TeacherID: arrayRemove(teacherUid),
        FormerTeachers: arrayUnion(teacherUid)
    });
}

/** Turns a Firestore failure into something a student can act on. */
export function describeDataError(error) {
    switch (error?.code) {
        case "permission-denied":
            return "You don't have access to this data. Try logging out and in again.";
        case "unavailable":
            return "Can't reach the server. Check your connection and reload.";
        case "failed-precondition":
            return "This view needs a Firestore index. Open the browser console and click the link Firestore prints.";
        default:
            return error?.message ?? "Something went wrong while loading your data.";
    }
}

// ---------------------------------------------------------------------------
// Teacher reads
// ---------------------------------------------------------------------------

export async function fetchRoster(teacherUid) {
    const snapshot = await getDocs(
        query(collection(db, "users"), where("TeacherID", "array-contains", teacherUid))
    );
    // A student promoted to teacher keeps their old TeacherID (nobody rewrites
    // it), so the query alone would list staff as students. Keep anyone whose
    // role is missing/unknown — a broken profile should still be visible, the way
    // it was before — and drop only accounts that are definitely staff.
    return snapshot.docs
        .map((entry) => ({ id: entry.id, ...entry.data() }))
        .filter(
            (profile) =>
                profile.Role !== 1 && profile.Role !== 2 && profile.Role !== 3 && profile.Admin !== true
        );
}

export async function fetchTeacherQuizzes(teacherUid) {
    const snapshot = await getDocs(query(collection(db, "quizzes"), where("teacherId", "==", teacherUid)));
    return snapshot.docs
        .map((entry) => ({ id: entry.id, ...entry.data() }))
        .sort((a, b) => toMillis(b.updated_at) - toMillis(a.updated_at));
}

export async function fetchTeacherResults(teacherUid) {
    const snapshot = await getDocs(query(collection(db, "results"), where("teacherId", "==", teacherUid)));
    return snapshot.docs
        .map((entry) => ({ id: entry.id, ...entry.data() }))
        .sort((a, b) => toMillis(b.submitted_at) - toMillis(a.submitted_at));
}

/** Best-effort profile lookup; students who left a class are not readable. */
export async function fetchUsersByIds(uids) {
    const unique = [...new Set(uids.filter(Boolean))];
    const profiles = new Map();

    await Promise.all(
        unique.map(async (uid) => {
            try {
                const snapshot = await getDoc(doc(db, "users", uid));
                profiles.set(uid, snapshot.exists() ? snapshot.data() : null);
            } catch {
                profiles.set(uid, null);
            }
        })
    );

    return profiles;
}

// ---------------------------------------------------------------------------
// Admin reads (rules allow an admin to list every user and every result)
// ---------------------------------------------------------------------------

export async function fetchAllUsers() {
    const snapshot = await getDocs(collection(db, "users"));
    return snapshot.docs.map((entry) => ({ id: entry.id, ...entry.data() }));
}

export async function fetchAllQuizzes() {
    const snapshot = await getDocs(collection(db, "quizzes"));
    return snapshot.docs
        .map((entry) => ({ id: entry.id, ...entry.data() }))
        .sort((a, b) => toMillis(b.updated_at) - toMillis(a.updated_at));
}

export async function fetchAllResults() {
    const snapshot = await getDocs(collection(db, "results"));
    return snapshot.docs
        .map((entry) => ({ id: entry.id, ...entry.data() }))
        .sort((a, b) => toMillis(b.submitted_at) - toMillis(a.submitted_at));
}

/**
 * Admin edit of someone's profile. Only the fields passed are written, so a
 * repair can fix a username without touching the role.
 * Note: this changes the Firestore `Email` field only — the Firebase Auth
 * email/password of another account cannot be changed from the client.
 */
/**
 * Admin edit of a profile. `updateDoc` is a PATCH, so only the keys passed here
 * change — which means the fields a role *implies* have to be reconciled by hand:
 *
 * - Staff (Role 1 or Admin) keep no class memberships. A student promoted to
 *   teacher would otherwise still sit on their old teachers' rosters, because the
 *   roster query is `TeacherID array-contains <teacher>` with no Role filter.
 * - Anyone whose role becomes something other than 1 loses their class code. The
 *   `joinCodes/{code}` document is what students read when they join, so leaving
 *   it behind lets a demoted teacher keep recruiting a class.
 *
 * `current` is the profile as it was before this edit (the admin page already has
 * it in memory); without it the transition cannot be detected.
 */
export async function updateUserProfile(uid, changes, { current = null } = {}) {
    const payload = {};
    if (changes.Username !== undefined) payload.Username = String(changes.Username).trim();
    if (changes.Role !== undefined) payload.Role = Number(changes.Role);
    // The legacy Admin flag is migration-only; new writes use Role 3.
    if (changes.Admin !== undefined) payload.Admin = Boolean(changes.Admin);

    if (Object.keys(payload).length === 0) return;

    const previous = current ?? {};
    const nextRole = payload.Role ?? previous.Role;
    const staffRoles = [1, 2, 3];
    // Only on the transition into staff: rewriting these on every save would make
    // a plain rename touch fields it has no business touching.
    const wasStaff = staffRoles.includes(previous.Role) || previous.Admin === true;
    const isStaff = staffRoles.includes(nextRole);

    if (isStaff && !wasStaff) {
        payload.TeacherID = [];
        payload.FormerTeachers = [];
    }

    // Delete the code first: if this is refused, nothing has changed yet and the
    // admin sees a clear error instead of a half-applied demotion.
    const previousCode = String(previous.TeacherCode ?? "").trim().toUpperCase();
    if (nextRole !== 1 && previousCode) {
        await deleteDoc(doc(db, "joinCodes", previousCode));
        payload.TeacherCode = "";
    }

    await updateDoc(doc(db, "users", uid), payload);

    // Editing yourself should refresh the session immediately (e.g. dropping
    // your own admin flag hides the admin UI and guards).
    if (session.user?.uid === uid) await reloadProfile();
}

export async function deleteResult(resultId) {
    // The snapshot is a sibling document, so it needs removing too — Firestore
    // never cascades. Delete it first: the rules require the result to still exist.
    try {
        await deleteDoc(doc(db, "resultDetails", resultId));
    } catch (error) {
        console.warn("Could not delete the result snapshot", error);
    }

    await deleteDoc(doc(db, "results", resultId));
}

/**
 * Removes a profile document only. The Firebase Auth account is untouched, so the
 * person can recreate their profile from the "account pending" screen. Used to
 * clear phantom documents whose id is not an account uid.
 */
export async function deleteUserProfile(uid) {
    await deleteDoc(doc(db, "users", uid));
}

// ---------------------------------------------------------------------------
// Quiz reports
// ---------------------------------------------------------------------------

/** What a student may flag. Kept in one place so the coordinator's queue agrees. */
export const REPORT_REASONS = [
    { value: "wrong_subject", label: "This is not a history (Sejarah) quiz" },
    { value: "wrong_answer", label: "An answer is marked wrong" },
    { value: "typo", label: "A typo or an unclear question" },
    { value: "other", label: "Something else" }
];

export function reportReasonLabel(value) {
    return REPORT_REASONS.find((reason) => reason.value === value)?.label ?? value;
}

/**
 * Flags one attempt. The document id IS the result id, so a student cannot flood
 * the queue with duplicates (a second write is an update, and only a coordinator
 * may update) and the report always points at the answers that were submitted.
 */
export async function reportQuiz(result, { reason, note = "" } = {}) {
    const snapshot = await getDoc(doc(db, "results", result.id));
    if (!snapshot.exists()) throw new Error("result-not-found");
    const data = snapshot.data();

    const quiz = await fetchQuizDoc(data.quizId).catch(() => null);

    await setDoc(doc(db, "quizReports", result.id), {
        quizId: data.quizId,
        teacherId: data.teacherId ?? "",
        studentId: data.studentId,
        quizNameSnapshot: String(quiz?.name ?? "").trim(),
        reason,
        note: String(note ?? "").trim().slice(0, 300),
        createdAt: serverTimestamp(),
        status: "open"
    });
}

/** Coordinator triage: `open` -> `dismissed` or `actioned`. */
export async function setQuizReportStatus(reportId, status) {
    await updateDoc(doc(db, "quizReports", reportId), {
        status,
        handledAt: serverTimestamp()
    });
}

export async function fetchQuizReports(status = "open") {
    const snapshot = await getDocs(
        query(collection(db, "quizReports"), where("status", "==", status))
    );
    return snapshot.docs
        .map((entry) => ({ id: entry.id, ...entry.data() }))
        .sort((a, b) => (b.createdAt?.toMillis?.() ?? 0) - (a.createdAt?.toMillis?.() ?? 0));
}

// ---------------------------------------------------------------------------
// Self-service profile repair (used by the pending screen)
// ---------------------------------------------------------------------------

/** Creates a student profile for a signed-in account that has none. */
export async function createStudentProfile({ uid, username, email }) {
    await setDoc(doc(db, "users", uid), {
        Username: String(username ?? "").trim(),
        Email: String(email ?? "").trim().toLowerCase(),
        Role: 0,
        TeacherID: [],
        Register_Timestamp: serverTimestamp()
    });
    await reloadProfile();
}

/** Fixes the username on your own profile (Role / Admin / InviteCode stay locked). */
export async function updateOwnUsername(username) {
    await updateDoc(doc(db, "users", session.user.uid), { Username: String(username ?? "").trim() });
    await reloadProfile();
}

/** Server-side count: billed as 1 read per 1000 questions, not per question. */
export async function countQuizQuestions(quizIds) {
    const counts = new Map();

    await Promise.all(
        quizIds.map(async (quizId) => {
            try {
                const snapshot = await getCountFromServer(collection(db, "quizzes", quizId, "questions"));
                counts.set(quizId, snapshot.data().count);
            } catch {
                counts.set(quizId, null);
            }
        })
    );

    return counts;
}

export async function fetchResultById(resultId) {
    const snapshot = await getDoc(doc(db, "results", resultId));
    return snapshot.exists() ? { id: snapshot.id, ...snapshot.data() } : null;
}

/**
 * The attempt snapshot stored beside a result (`resultDetails/{resultId}`), or
 * null for attempts recorded before it existed. Kept out of the result document
 * on purpose: Firestore cannot select fields, so a snapshot on the result would
 * be downloaded by every dashboard query.
 */
export async function fetchResultDetail(resultId) {
    try {
        const snapshot = await getDoc(doc(db, "resultDetails", resultId));
        const answers = snapshot.exists() ? snapshot.data().answers : null;
        return Array.isArray(answers) && answers.length ? answers : null;
    } catch (error) {
        // Missing or unreadable detail must never break the review itself.
        console.warn("Could not read the result snapshot", error);
        return null;
    }
}

export async function fetchQuizDoc(quizId) {
    const snapshot = await getDoc(doc(db, "quizzes", quizId));
    return snapshot.exists() ? { id: snapshot.id, ...snapshot.data() } : null;
}

export async function fetchQuizQuestions(quizId) {
    const snapshot = await getDocs(collection(db, "quizzes", quizId, "questions"));
    return snapshot.docs
        .map((entry) => ({ id: entry.id, ...entry.data() }))
        .sort((a, b) => Number(a.order ?? 0) - Number(b.order ?? 0));
}

// ---------------------------------------------------------------------------
// Story progress — progress/{uid}, written by the game's ProgressSync autoload
// ---------------------------------------------------------------------------

/** Save format the game currently writes. Older documents are ignored. */
export const PROGRESS_SCHEMA = 3;

/**
 * Timestamps in a progress document are **unix seconds**, not Firestore
 * Timestamps: the Godot client writes plain numbers and the rules only check
 * their shape, so Timestamp.fromMillis-style helpers do not apply.
 */
export function formatUnixSeconds(seconds) {
    const value = Number(seconds);
    if (!Number.isFinite(value) || value <= 0) return "—";
    return new Date(value * 1000).toLocaleString(undefined, {
        dateStyle: "medium",
        timeStyle: "short"
    });
}

/** "1 h 12 m" / "43 m" / "—". Under a minute reports "< 1 m" rather than 0 m. */
export function formatPlaytime(seconds) {
    const total = Math.round(Number(seconds) || 0);
    if (total <= 0) return "—";
    const minutes = Math.round(total / 60);
    if (minutes < 1) return "< 1 m";
    if (minutes < 60) return `${minutes} m`;
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    return rest ? `${hours} h ${rest} m` : `${hours} h`;
}

/**
 * Per-chapter rows for the progress page, newest state first: unfinished work
 * before finished work, then by title. `chapters` in the save is keyed by id, so
 * ordering has to be derived here.
 */
export function progressChapterRows(progress) {
    const chapters = progress?.chapters;
    if (!chapters || typeof chapters !== "object") return [];

    return Object.entries(chapters)
        .map(([chapterId, raw]) => {
            const entry = raw ?? {};
            const beatsTotal = Number(entry.beats_total ?? 0);
            const beatsDone = Number(entry.beats_done ?? 0);
            const percent = Number(entry.percent ?? 0);
            const best = Number(entry.best_percent ?? percent);
            return {
                chapterId,
                title: String(entry.title ?? chapterId),
                percent,
                bestPercent: best,
                beatsDone,
                beatsTotal,
                objectivesDone: Number(entry.objectives_done ?? 0),
                objectivesTotal: Number(entry.objectives_total ?? 0),
                currentBeat: String(entry.current_beat_title ?? ""),
                // A finished chapter replayed mid-way: completed_at is set but the
                // live percent is no longer 100.
                complete: beatsTotal > 0 && beatsDone >= beatsTotal,
                replaying: beatsTotal > 0 && beatsDone < beatsTotal && Number(entry.completed_at ?? 0) > 0,
                startedAt: Number(entry.started_at ?? 0),
                lastPlayedAt: Number(entry.last_played_at ?? 0),
                completedAt: Number(entry.completed_at ?? 0),
                playSeconds: Number(entry.play_seconds ?? 0)
            };
        })
        .sort((a, b) => {
            if (a.complete !== b.complete) return a.complete ? 1 : -1;
            if (b.bestPercent !== a.bestPercent) return b.bestPercent - a.bestPercent;
            return a.title.localeCompare(b.title);
        });
}

/** The stored progress document for `uid` (default: the signed-in student). */
export async function fetchProgress(uid) {
    const target = uid || session.user?.uid;
    if (!target) return null;

    const snapshot = await getDoc(doc(db, "progress", target));
    if (!snapshot.exists()) return null;

    const data = snapshot.data();
    // A document from an older save layout would render as empty cards.
    if (Number(data.schema ?? 0) !== PROGRESS_SCHEMA) return { ...data, id: snapshot.id, stale: true };
    return { ...data, id: snapshot.id, stale: false };
}

// ---------------------------------------------------------------------------
// App version — appConfig/version, edited by an admin, read by the game
// ---------------------------------------------------------------------------
// The game no longer trusts only the deployed version.json: it reads this
// document first, so an update can be forced without a hosting deploy. The file
// stays as the fallback for an offline client and for builds that predate this.

/** Field names the game understands. Anything else is ignored. */
export const VERSION_FIELDS = [
    "min_version",
    "latest_version",
    "force_update",
    "maintenance",
    "maintenance_message",
    "changelog",
    "download_url"
];

const VERSION_DEFAULTS = {
    min_version: "0.0.0",
    latest_version: "0.0.0",
    force_update: false,
    maintenance: false,
    maintenance_message: "",
    changelog: "",
    download_url: ""
};

/** An `a.b.c` version, so a typo cannot lock every player out. */
export function validVersion(value) {
    return /^\d+(\.\d+){0,3}$/.test(String(value ?? "").trim());
}

/**
 * The current override document, merged over the defaults so a partially
 * written document still renders. `null` when no admin has saved one yet.
 */
export async function fetchAppVersion() {
    const snapshot = await getDoc(doc(db, "appConfig", "version"));
    if (!snapshot.exists()) return null;

    const data = snapshot.data();
    const merged = { ...VERSION_DEFAULTS };
    for (const key of VERSION_FIELDS) {
        if (data[key] !== undefined) merged[key] = data[key];
    }
    return { ...merged, updatedAt: data.updatedAt ?? null, updatedBy: data.updatedBy ?? "" };
}

/** Writes the override an admin just confirmed. */
export async function saveAppVersion(fields) {
    const payload = {};
    for (const key of VERSION_FIELDS) {
        if (fields[key] !== undefined) payload[key] = fields[key];
    }
    payload.updatedAt = serverTimestamp();
    payload.updatedBy = session.user?.uid ?? "";

    await setDoc(doc(db, "appConfig", "version"), payload, { merge: true });
    return payload;
}

/** The deployed static fallback, or null when it cannot be read. */
export async function fetchDeployedVersionFile() {
    try {
        const response = await fetch("./version.json", { cache: "no-store" });
        return response.ok ? await response.json() : null;
    } catch (error) {
        console.warn("Could not read version.json", error);
        return null;
    }
}

// ---------------------------------------------------------------------------
// Teacher writes — same document shapes the Godot game reads and writes
// ---------------------------------------------------------------------------

/** Highest attempt limit a teacher may set. 0 always means "unlimited". */
export const MAX_ATTEMPTS = 100;

/**
 * Attempts allowed per student, 0 meaning unlimited.
 *
 * The number is *derived* on demand by counting a student's results — Firestore
 * rules cannot count documents, so there is no server-side enforcement and no
 * counter to keep in step. Anything missing, non-numeric or negative is treated
 * as unlimited, so quizzes created before this field existed keep working.
 */
export function quizAttemptLimit(quiz) {
    const value = Math.trunc(Number(quiz?.attemptLimit));
    if (!Number.isFinite(value) || value <= 0) return 0;
    return Math.min(MAX_ATTEMPTS, value);
}

/** Editor input → the value written to Firestore (0 = unlimited, clamped). */
export function clampAttemptLimit(value) {
    const number = Math.trunc(Number(value));
    if (!Number.isFinite(number) || number <= 0) return 0;
    return Math.min(MAX_ATTEMPTS, number);
}

/**
 * Review states. A quiz is invisible to students until a coordinator approves it.
 * An absent `review` map means "approved", so every quiz written before the flow
 * existed keeps working without a backfill.
 */export const REVIEW = {
    DRAFT: "draft",
    PENDING: "pending",
    APPROVED: "approved",
    REJECTED: "rejected"
};

export function quizReviewStatus(quiz) {
    const status = quiz?.review?.status;
    return typeof status === "string" ? status : REVIEW.APPROVED;
}

export function quizIsApproved(quiz) {
    return quizReviewStatus(quiz) === REVIEW.APPROVED;
}

export function quizReviewNote(quiz) {
    return String(quiz?.review?.note ?? "").trim();
}

/**
 * A new quiz is always born a draft and invisible — the rules reject anything
 * else, so a quiz can never reach a student without passing the coordinator.
 */
export async function createQuizDoc(teacherUid, name, attemptLimit = 0) {
    const created = await addDoc(collection(db, "quizzes"), {
        name,
        teacherId: teacherUid,
        visible: false,
        attemptLimit: clampAttemptLimit(attemptLimit),
        review: { status: REVIEW.DRAFT },
        updated_at: serverTimestamp()
    });
    return created.id;
}

/** Teacher actions. The rules allow only draft/rejected -> pending and back. */
export async function submitQuizForReview(quizId) {
    await updateDoc(doc(db, "quizzes", quizId), {
        review: { status: REVIEW.PENDING },
        updated_at: serverTimestamp()
    });
}

export async function withdrawQuizFromReview(quizId) {
    await updateDoc(doc(db, "quizzes", quizId), {
        review: { status: REVIEW.DRAFT },
        updated_at: serverTimestamp()
    });
}

/** Coordinator action: the only way a quiz becomes visible to students. */
export async function setQuizReview(quizId, status, note = "") {
    const approved = status === REVIEW.APPROVED;
    await updateDoc(doc(db, "quizzes", quizId), {
        review: { status, note: String(note ?? "").trim() },
        // Publishing and approving are the same act: a quiz the coordinator has
        // not signed off must never be able to appear.
        visible: approved,
        updated_at: serverTimestamp()
    });
}

/** Quizzes waiting on the coordinator, newest first (sorted here: no index needed). */
export async function fetchQuizzesByReviewStatus(status) {
    const snapshot = await getDocs(
        query(collection(db, "quizzes"), where("review.status", "==", status))
    );
    return snapshot.docs
        .map((entry) => ({ id: entry.id, ...entry.data() }))
        .sort((a, b) => b.updated_at?.toMillis?.() - a.updated_at?.toMillis?.() || 0);
}

/**
 * teacherId is left out on purpose: the rules require it to stay unchanged.
 * `visible` and `attemptLimit` are optional so an older call site cannot silently
 * republish a quiz or reset its attempt limit.
 */
export async function updateQuizDoc(quizId, name, visible, attemptLimit) {
    const payload = { name, updated_at: serverTimestamp() };
    if (typeof visible === "boolean") payload.visible = visible;
    if (attemptLimit !== undefined) payload.attemptLimit = clampAttemptLimit(attemptLimit);
    await updateDoc(doc(db, "quizzes", quizId), payload);
}

/**
 * Writes the full question set. Option ids are re-numbered o1..oN and
 * `next_opt` is kept in step, because the Godot editor relies on both.
 */
/**
 * Builds the question document exactly as the Godot game expects it:
 * `correct_option_id` is an Array (even for single choice), option ids are
 * re-numbered o1..oN, and `next_opt` drives the game editor's id counter.
 */
/**
 * Upper bound on questions per quiz. Enforced by the editor, not announced.
 */
export const MAX_QUESTIONS = 100;

/**
 * Every question is worth exactly one mark. Partial credit (multi-answer
 * questions) splits that single mark, so a per-question weight has no meaning and
 * the editor no longer offers one. The field is still written because the game
 * reads `question_dict["points"]`.
 */
export const QUESTION_POINTS = 1;

export function questionPayload(question, index) {
    const options = (question.options ?? []).map((option, optionIndex) => ({
        id: `o${optionIndex + 1}`,
        text: String(option.text ?? "")
    }));

    const correctIds = (question.options ?? [])
        .map((option, optionIndex) => (option.correct ? `o${optionIndex + 1}` : null))
        .filter(Boolean);

    return {
        type: question.type === "multiple" ? "multiple" : "single",
        question: String(question.question ?? ""),
        options,
        correct_option_id: correctIds,
        points: QUESTION_POINTS,
        image_url: question.imageUrl ?? "",
        explanation: question.explanation ?? "",
        next_opt: options.length + 1,
        order: index + 1
    };
}

export async function saveQuizQuestions(quizId, questions, existingIds = []) {
    const kept = new Set();

    for (const [index, question] of questions.entries()) {
        const ref = question.id
            ? doc(db, "quizzes", quizId, "questions", question.id)
            : doc(collection(db, "quizzes", quizId, "questions"));

        kept.add(ref.id);
        await setDoc(ref, questionPayload(question, index));
    }

    for (const id of existingIds) {
        if (!kept.has(id)) await deleteDoc(doc(db, "quizzes", quizId, "questions", id));
    }
}

export async function deleteQuizWithQuestions(quizId) {
    const questions = await fetchQuizQuestions(quizId);
    for (const question of questions) {
        await deleteDoc(doc(db, "quizzes", quizId, "questions", question.id));
    }
    await deleteDoc(doc(db, "quizzes", quizId));
}

// ---------------------------------------------------------------------------
// Invites — teacher onboarding (Phase E)
// ---------------------------------------------------------------------------

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function generateCode(length = 7) {
    const bytes = new Uint32Array(length);
    crypto.getRandomValues(bytes);
    let code = "";
    for (const value of bytes) code += CODE_ALPHABET[value % CODE_ALPHABET.length];
    return code;
}

export function inviteLink(code) {
    return `${window.location.origin}/#/signup?invite=${encodeURIComponent(code)}`;
}

/** Firefox/Safari on http:// may lack the async clipboard; fall back to a prompt. */
export async function copyText(text) {
    try {
        await navigator.clipboard.writeText(text);
        return true;
    } catch {
        window.prompt("Copy this link:", text);
        return false;
    }
}

export function inviteExpiryMillis(invite) {
    return typeof invite?.expiresAt?.toMillis === "function" ? invite.expiresAt.toMillis() : 0;
}

/** "active" | "used" | "expired" | "missing" */
export function inviteStatus(invite) {
    if (!invite) return "missing";
    if (invite.usedBy) return "used";
    const expiry = inviteExpiryMillis(invite);
    return expiry > 0 && expiry <= Date.now() ? "expired" : "active";
}

export async function fetchInvite(rawCode) {
    const code = String(rawCode ?? "").trim().toUpperCase();
    if (!CLASS_CODE_PATTERN.test(code)) return null;
    const snapshot = await getDoc(doc(db, "invites", code));
    return snapshot.exists() ? { id: snapshot.id, ...snapshot.data() } : null;
}

/**
 * Creates the teacher profile and consumes the invite in one atomic batch —
 * the rules verify that both writes happened, which is what makes the invite
 * genuinely single-use.
 */
export async function redeemTeacherInvite({ uid, code, username, email }) {
    const cleanCode = String(code ?? "").trim().toUpperCase();

    const batch = writeBatch(db);
    batch.set(doc(db, "users", uid), {
        Username: String(username ?? "").trim(),
        Email: String(email ?? "").trim().toLowerCase(),
        Role: 1,
        TeacherCode: "",
        InviteCode: cleanCode,
        Register_Timestamp: serverTimestamp()
    });
    batch.update(doc(db, "invites", cleanCode), {
        usedBy: uid,
        usedAt: serverTimestamp()
    });

    await batch.commit();
    await reloadProfile();
    return uid;
}

/** Picks a code that is not already taken (7 chars from the rules' alphabet). */
/** Picks a code that is not already used in `collectionName`. */
async function uniqueCodeIn(collectionName) {
    for (let attempt = 0; attempt < 6; attempt += 1) {
        const code = generateCode();
        const existing = await getDoc(doc(db, collectionName, code));
        if (!existing.exists()) return code;
    }
    throw new Error("Could not allocate an unused code. Try again.");
}

export async function uniqueInviteCode() {
    return uniqueCodeIn("invites");
}

// ---------------------------------------------------------------------------
// Class join codes — the teacher's side of `Join_class` in the game
// ---------------------------------------------------------------------------

/**
 * Creates a fresh join code for the signed-in teacher, points their profile at
 * it, then removes the previous one. Order matters: the new code is written
 * first, so a failure never leaves the teacher with no code at all.
 */
export async function createJoinCode() {
    const uid = session.user.uid;
    const previous = String(session.profile?.TeacherCode ?? "").trim().toUpperCase();

    const code = await uniqueCodeIn("joinCodes");
    await setDoc(doc(db, "joinCodes", code), { teacherId: uid });
    await updateDoc(doc(db, "users", uid), { TeacherCode: code });
    await reloadProfile();

    if (previous && previous !== code) {
        try {
            await deleteDoc(doc(db, "joinCodes", previous));
        } catch (error) {
            // Not fatal: the old code simply stays usable until replaced.
            console.warn("Could not delete the previous join code", previous, error);
        }
    }

    return code;
}

export async function createInvite({ hours = 24, email = "", note = "" } = {}) {
    const code = await uniqueInviteCode();
    const expiresAt = Timestamp.fromMillis(Date.now() + Math.max(1, hours) * 60 * 60 * 1000);

    await setDoc(doc(db, "invites", code), {
        createdBy: session.user.uid,
        createdAt: serverTimestamp(),
        expiresAt,
        usedBy: null,
        usedAt: null,
        note: String(note ?? "").trim(),
        email: String(email ?? "").trim().toLowerCase() || null
    });

    return code;
}

export async function fetchInvites() {
    const snapshot = await getDocs(collection(db, "invites"));
    return snapshot.docs
        .map((entry) => ({ id: entry.id, ...entry.data() }))
        .sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt));
}

/** Clears the binding on a burned invite so it can be used again. */
export async function resetInvite(code) {
    await updateDoc(doc(db, "invites", code), { usedBy: null, usedAt: null });
}

export async function deleteInvite(code) {
    await deleteDoc(doc(db, "invites", code));
}


