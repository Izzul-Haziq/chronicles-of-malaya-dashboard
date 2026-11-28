// Firestore security-rules tests (Phase F: four account types).
//
// Run from the project root:
//   firebase emulators:exec --project demo-com-rules --only firestore "node tests/rules.test.mjs"
//
// Or, from this folder after `npm install`: npm test
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import assert from "node:assert/strict";

import {
    initializeTestEnvironment,
    assertFails,
    assertSucceeds
} from "@firebase/rules-unit-testing";
import {
    doc,
    getDoc,
    setDoc,
    updateDoc,
    deleteDoc,
    collection,
    getDocs,
    writeBatch,
    arrayUnion,
    arrayRemove,
    serverTimestamp,
    Timestamp
} from "firebase/firestore";

const here = dirname(fileURLToPath(import.meta.url));
const rules = readFileSync(join(here, "..", "firestore.rules"), "utf8");

const [emulatorHost, emulatorPort] = (process.env.FIRESTORE_EMULATOR_HOST ?? "127.0.0.1:8080").split(":");

const env = await initializeTestEnvironment({
    projectId: "demo-com-rules",
    firestore: { rules, host: emulatorHost, port: Number(emulatorPort) }
});

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const HOUR = 60 * 60 * 1000;
const future = () => Timestamp.fromMillis(Date.now() + HOUR);
const past = () => Timestamp.fromMillis(Date.now() - HOUR);

const ADMIN = "uid_admin";
const TEACHER = "uid_teacher";
const OTHER_TEACHER = "uid_teacher2";
const STUDENT = "uid_student";
const OUTSIDER = "uid_outsider";
// Role 2 is the academic coordinator: content oversight, no account powers.
const COORDINATOR = "uid_coordinator";
// Dedicated target for role-change tests, so no ambient fixture silently changes
// role half-way through the run (a Role-2 mutation used to do exactly that).
const ROLE_TARGET = "uid_role_target";

// Class-membership fixtures: leaving a class must not cost a teacher the
// usernames behind results they already hold.
const CLASS_STUDENT = "uid_class_student";
const CLASS_STUDENT2 = "uid_class_student2";
const TWO_CLASS_STUDENT = "uid_two_class";
const LEFT_STUDENT = "uid_left_student";
// Dedicated fixture for the progress rules: it needs a real class teacher and
// must not be mutated by the class-membership tests above it.
const PROGRESS_STUDENT = "uid_progress_student";

async function seed() {
    await env.withSecurityRulesDisabled(async (ctx) => {
        const db = ctx.firestore();
        const user = (uid, data) => setDoc(doc(db, "users", uid), data);

        await user(ADMIN, { Username: "Admin", Email: "admin@test.com", Role: 1, Admin: true });
        await user(TEACHER, { Username: "TeacherTest", Email: "teacher@test.com", Role: 1, TeacherCode: "PAMDVYQ" });
        await user(OTHER_TEACHER, { Username: "Other", Email: "other@test.com", Role: 1, TeacherCode: "AAAAAAA" });
        await user(STUDENT, { Username: "testOne", Email: "student@test.com", Role: 0, TeacherID: [TEACHER] });
        await user(OUTSIDER, { Username: "outsider", Email: "outsider@test.com", Role: 0, TeacherID: [] });
        await user(COORDINATOR, { Username: "Coordinator", Email: "coord@test.com", Role: 2 });
        await user(ROLE_TARGET, { Username: "roleTarget", Email: "target@test.com", Role: 0, TeacherID: [] });
        await user(CLASS_STUDENT, {
            Username: "classStudent",
            Email: "class@test.com",
            Role: 0,
            TeacherID: [TEACHER]
        });
        await user(CLASS_STUDENT2, {
            Username: "classStudent2",
            Email: "class2@test.com",
            Role: 0,
            TeacherID: [TEACHER]
        });
        await user(TWO_CLASS_STUDENT, {
            Username: "twoClasses",
            Email: "two@test.com",
            Role: 0,
            TeacherID: [TEACHER, OTHER_TEACHER]
        });
        await user(LEFT_STUDENT, {
            Username: "leftStudent",
            Email: "left@test.com",
            Role: 0,
            TeacherID: [],
            FormerTeachers: [TEACHER]
        });
        await user(PROGRESS_STUDENT, {
            Username: "progressStudent",
            Email: "progress@test.com",
            Role: 0,
            TeacherID: [TEACHER]
        });

        // A synced progress document, shaped like the game writes it.
        await setDoc(doc(db, "progress", PROGRESS_STUDENT), {
            schema: 3,
            updated_at: 1700000000,
            total_percent: 42,
            flags: { intro_seen: true },
            chapters: {
                chapter_1: {
                    objectives: { perigi: 1 },
                    best_percent: 42,
                    started_at: 1700000000,
                    last_played_at: 1700000100,
                    completed_at: 0,
                    play_seconds: 240
                }
            }
        });

        // The update document the game reads at launch.
        await setDoc(doc(db, "appConfig", "version"), {
            min_version: "0.0.8",
            latest_version: "0.0.8",
            force_update: false,
            maintenance: false,
            maintenance_message: "",
            changelog: "test",
            download_url: "",
            updatedAt: Timestamp.fromMillis(Date.now()),
            updatedBy: ADMIN
        });

        await setDoc(doc(db, "quizzes", "quiz_own"), { teacherId: TEACHER, name: "Own quiz" });
        await setDoc(doc(db, "quizzes", "quiz_other"), { teacherId: OTHER_TEACHER, name: "Other quiz" });
        // Review fixtures: a draft owned by TEACHER, invisible until approved.
        await setDoc(doc(db, "quizzes", "quiz_rev"), {
            teacherId: TEACHER,
            name: "Review me",
            visible: false,
            review: { status: "draft" }
        });
        await setDoc(doc(db, "quizzes", "quiz_own", "questions", "q1"), { order: 1, question: "?" });

        await setDoc(doc(db, "results", "res_student"), {
            quizId: "quiz_own",
            teacherId: TEACHER,
            studentId: STUDENT,
            score: 7,
            total: 10
        });

        // A second attempt, so the report tests never depend on a document an
        // earlier test already claimed.
        await setDoc(doc(db, "results", "res_second"), {
            quizId: "quiz_own",
            teacherId: TEACHER,
            studentId: STUDENT,
            score: 5,
            total: 10
        });

        await setDoc(doc(db, "joinCodes", "PAMDVYQ"), { teacherId: TEACHER });
        await setDoc(doc(db, "joinCodes", "THRCZ22"), { teacherId: OTHER_TEACHER });

        // Invites: one per test that needs a fresh, unbound code.
        const invites = {
            AAAAA22: { email: null },
            AAAAA33: { email: null },
            AAAAA44: { email: null },
            AAAAA55: { email: null },
            AAAAA66: { email: null },
            EXPQRD2: { email: null, expired: true },
            LCKD33A: { email: "locked@test.com" },
            LCKD44A: { email: "locked@test.com" }
        };

        for (const [code, cfg] of Object.entries(invites)) {
            await setDoc(doc(db, "invites", code), {
                createdBy: ADMIN,
                createdAt: Timestamp.fromMillis(Date.now()),
                expiresAt: cfg.expired ? past() : future(),
                note: "test",
                email: cfg.email
            });
        }
    });
}

/** Verified account context. Pass email:null to simulate an unverified user. */
function as(uid, { email = `${uid}@test.com`, verified = true } = {}) {
    return env.authenticatedContext(uid, { email, email_verified: verified }).firestore();
}

const admin = () => as(ADMIN);
const teacher = () => as(TEACHER);
const student = () => as(STUDENT);
const coordinator = () => as(COORDINATOR);

/** create users/{uid} as a teacher + bind the invite, in one atomic batch. */
function teacherSignupBatch(db, { uid, code, email }) {
    const batch = writeBatch(db);
    batch.set(doc(db, "users", uid), {
        Username: "NewTeacher",
        Email: email,
        Role: 1,
        TeacherCode: "",
        InviteCode: code,
        Register_Timestamp: serverTimestamp()
    });
    batch.update(doc(db, "invites", code), { usedBy: uid, usedAt: serverTimestamp() });
    return batch;
}

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

const outcomes = [];
async function test(name, fn) {
    try {
        await fn();
        outcomes.push({ ok: true, name });
    } catch (error) {
        outcomes.push({ ok: false, name, error: error?.message ?? String(error) });
    }
}

await env.clearFirestore();
await seed();

// ------------------------------------------------------- role / admin lock ---

await test("student cannot promote themselves to teacher", async () => {
    await assertFails(updateDoc(doc(student(), "users", STUDENT), { Role: 1 }));
});

await test("student cannot grant themselves Admin", async () => {
    await assertFails(updateDoc(doc(student(), "users", STUDENT), { Admin: true }));
});

await test("student can still join a class (TeacherID arrayUnion)", async () => {
    await assertSucceeds(
        updateDoc(doc(student(), "users", STUDENT), { TeacherID: arrayUnion(OTHER_TEACHER) })
    );
});

await test("student can still rename themselves", async () => {
    await assertSucceeds(updateDoc(doc(student(), "users", STUDENT), { Username: "testOne2" }));
});

await test("teacher cannot promote themselves to admin", async () => {
    await assertFails(updateDoc(doc(teacher(), "users", TEACHER), { Admin: true }));
});

await test("teacher cannot change another user's role", async () => {
    await assertFails(updateDoc(doc(teacher(), "users", OUTSIDER), { Role: 1 }));
});

await test("coordinator cannot change anyone's role", async () => {
    await assertFails(updateDoc(doc(coordinator(), "users", ROLE_TARGET), { Role: 1 }));
});

await test("coordinator cannot touch their own Role", async () => {
    await assertFails(updateDoc(doc(coordinator(), "users", COORDINATOR), { Role: 3 }));
});

await test("admin can set coordinator and admin roles", async () => {
    await assertSucceeds(updateDoc(doc(admin(), "users", ROLE_TARGET), { Role: 2 }));
    await assertSucceeds(updateDoc(doc(admin(), "users", ROLE_TARGET), { Role: 3 }));
    await assertSucceeds(updateDoc(doc(admin(), "users", ROLE_TARGET), { Role: 0 }));
});

// --------------------------------------------------------------- user reads ---

await test("admin can read any user", async () => {
    await assertSucceeds(getDoc(doc(admin(), "users", OUTSIDER)));
});

await test("coordinator can read any user", async () => {
    await assertSucceeds(getDoc(doc(coordinator(), "users", OUTSIDER)));
});

await test("teacher can read a student in their roster", async () => {
    await assertSucceeds(getDoc(doc(teacher(), "users", STUDENT)));
});

await test("teacher cannot read a student who never joined them", async () => {
    await assertFails(getDoc(doc(teacher(), "users", OUTSIDER)));
});

await test("student cannot read an unrelated user's profile", async () => {
    // Reading a joined teacher's profile is allowed (the dashboard shows the
    // class list), so the "no relationship" case uses an admin instead.
    await assertFails(getDoc(doc(student(), "users", ADMIN)));
});

await test("admin can list all users", async () => {
    await assertSucceeds(getDocs(collection(admin(), "users")));
});

await test("student cannot list all users", async () => {
    await assertFails(getDocs(collection(student(), "users")));
});

// ------------------------------------------------------- teacher signup flow ---

await test("verified applicant with a valid invite becomes a teacher (atomic batch)", async () => {
    const db = as("uid_new1", { email: "new1@test.com" });
    await assertSucceeds(
        teacherSignupBatch(db, { uid: "uid_new1", code: "AAAAA22", email: "new1@test.com" }).commit()
    );

    // Read back through an admin context (avoids juggling a second client).
    const adminDb = admin();
    const profile = await getDoc(doc(adminDb, "users", "uid_new1"));
    assert.equal(profile.data()?.Role, 1, "teacher doc created");
    const invite = await getDoc(doc(adminDb, "invites", "AAAAA22"));
    assert.equal(invite.data()?.usedBy, "uid_new1", "invite bound");
});

await test("the same invite cannot create a second teacher", async () => {
    const db = as("uid_new2", { email: "new2@test.com" });
    await assertFails(teacherSignupBatch(db, { uid: "uid_new2", code: "AAAAA22", email: "new2@test.com" }).commit());
});

await test("expired invite is rejected", async () => {
    const db = as("uid_new3", { email: "new3@test.com" });
    await assertFails(teacherSignupBatch(db, { uid: "uid_new3", code: "EXPQRD2", email: "new3@test.com" }).commit());
});

await test("email-locked invite rejects a different email", async () => {
    const db = as("uid_new4", { email: "someone@else.com" });
    await assertFails(teacherSignupBatch(db, { uid: "uid_new4", code: "LCKD33A", email: "someone@else.com" }).commit());
});

await test("email-locked invite accepts the matching email", async () => {
    const db = as("uid_new5", { email: "locked@test.com" });
    await assertSucceeds(
        teacherSignupBatch(db, { uid: "uid_new5", code: "LCKD44A", email: "locked@test.com" }).commit()
    );
});

await test("unverified email cannot redeem an invite", async () => {
    const db = as("uid_new6", { email: "new6@test.com", verified: false });
    await assertFails(teacherSignupBatch(db, { uid: "uid_new6", code: "AAAAA33", email: "new6@test.com" }).commit());
});

await test("teacher profile without an invite is rejected", async () => {
    const db = as("uid_new7", { email: "new7@test.com" });
    await assertFails(
        setDoc(doc(db, "users", "uid_new7"), { Username: "SelfMade", Email: "new7@test.com", Role: 1, TeacherCode: "" })
    );
});

await test("profile creation cannot smuggle in Admin", async () => {
    const db = as("uid_new8", { email: "new8@test.com" });
    await assertFails(
        setDoc(doc(db, "users", "uid_new8"), { Username: "Sneaky", Email: "new8@test.com", Role: 0, Admin: true })
    );
});

await test("student signup (Role 0) still works without an invite", async () => {
    const db = as("uid_stu1", { email: "stu1@test.com" });
    await assertSucceeds(
        setDoc(doc(db, "users", "uid_stu1"), {
            Username: "NewStudent",
            Email: "stu1@test.com",
            Role: 0,
            TeacherID: []
        })
    );
});

// Role 2 is the coordinator now, so this self-create path must be closed: it
// was the "pending profile" escape hatch under the old numbering and would be a
// self-promotion to content oversight under the new one.
await test("a user cannot create themselves a coordinator (Role 2) profile", async () => {
    const db = as("uid_pend1", { email: "pend1@test.com" });
    await assertFails(
        setDoc(doc(db, "users", "uid_pend1"), { Username: "Pending", Email: "pend1@test.com", Role: 2 })
    );
});

await test("a user cannot create themselves an admin (Role 3) profile", async () => {
    const db = as("uid_pend2", { email: "pend2@test.com" });
    await assertFails(
        setDoc(doc(db, "users", "uid_pend2"), { Username: "Pending2", Email: "pend2@test.com", Role: 3 })
    );
});

// Pending is the absence of a usable Role, so it can no longer be self-created
// either — only a profile an admin or the console writes can end up there.
await test("a profile with no Role cannot be self-created", async () => {
    const db = as("uid_pend3", { email: "pend3@test.com" });
    await assertFails(
        setDoc(doc(db, "users", "uid_pend3"), { Username: "NoRole", Email: "pend3@test.com" })
    );
});

await test("a profile with a Role 2 profile cannot be smuggled from another role value", async () => {
    const db = as("uid_pend4", { email: "pend4@test.com" });
    await assertFails(
        setDoc(doc(db, "users", "uid_pend4"), { Username: "Cheat", Email: "pend4@test.com", Role: 0, Admin: true })
    );
});

// ------------------------------------------------------- username validation ---

await test("username with an emoji is rejected", async () => {
    const db = as("uid_u1", { email: "u1@test.com" });
    await assertFails(
        setDoc(doc(db, "users", "uid_u1"), { Username: "Ali😀", Email: "u1@test.com", Role: 0, TeacherID: [] })
    );
});

await test("username with punctuation is rejected", async () => {
    const db = as("uid_u2", { email: "u2@test.com" });
    await assertFails(
        setDoc(doc(db, "users", "uid_u2"), { Username: "ali_bin.abu", Email: "u2@test.com", Role: 0, TeacherID: [] })
    );
});

await test("username shorter than 3 characters is rejected", async () => {
    const db = as("uid_u3", { email: "u3@test.com" });
    await assertFails(
        setDoc(doc(db, "users", "uid_u3"), { Username: "Al", Email: "u3@test.com", Role: 0, TeacherID: [] })
    );
});

await test("username longer than 24 characters is rejected", async () => {
    const db = as("uid_u4", { email: "u4@test.com" });
    await assertFails(
        setDoc(doc(db, "users", "uid_u4"), { Username: "A".repeat(25), Email: "u4@test.com", Role: 0, TeacherID: [] })
    );
});

await test("double space in a username is rejected", async () => {
    const db = as("uid_u5", { email: "u5@test.com" });
    await assertFails(
        setDoc(doc(db, "users", "uid_u5"), { Username: "Ali  Abu", Email: "u5@test.com", Role: 0, TeacherID: [] })
    );
});

await test("letters, digits and a single space are accepted", async () => {
    const db = as("uid_u6", { email: "u6@test.com" });
    await assertSucceeds(
        setDoc(doc(db, "users", "uid_u6"), { Username: "Nur Aisyah 99", Email: "u6@test.com", Role: 0, TeacherID: [] })
    );
});

await test("renaming yourself to an invalid username is rejected", async () => {
    await assertFails(updateDoc(doc(student(), "users", STUDENT), { Username: "Ali!!" }));
});

await test("renaming yourself to a valid username is allowed", async () => {
    await assertSucceeds(updateDoc(doc(student(), "users", STUDENT), { Username: "Ali Abu" }));
});

// -------------------------------------------------------------------- invites ---

await test("admin can create an invite", async () => {
    const db = admin();
    await assertSucceeds(
        setDoc(doc(db, "invites", "ADMNPQ2"), {
            createdBy: ADMIN,
            createdAt: serverTimestamp(),
            expiresAt: future(),
            note: "for someone",
            email: null,
            usedBy: null
        })
    );
});

await test("teacher cannot create an invite", async () => {
    const db = teacher();
    await assertFails(
        setDoc(doc(db, "invites", "TEACHP2"), {
            createdBy: TEACHER,
            createdAt: serverTimestamp(),
            expiresAt: future()
        })
    );
});

await test("teacher cannot list invites", async () => {
    await assertFails(getDocs(collection(teacher(), "invites")));
});

await test("invite is readable by code without signing in", async () => {
    const anon = env.unauthenticatedContext().firestore();
    await assertSucceeds(getDoc(doc(anon, "invites", "AAAAA55")));
});

await test("invites cannot be listed without signing in", async () => {
    const anon = env.unauthenticatedContext().firestore();
    await assertFails(getDocs(collection(anon, "invites")));
});

await test("admin can list invites", async () => {
    await assertSucceeds(getDocs(collection(admin(), "invites")));
});

await test("invitee can bind an invite to themselves", async () => {
    const db = as("uid_bind1", { email: "bind1@test.com" });
    await assertSucceeds(
        updateDoc(doc(db, "invites", "AAAAA44"), { usedBy: "uid_bind1", usedAt: serverTimestamp() })
    );
});

await test("a bound invite cannot be un-bound or extended by a client", async () => {
    const db = as("uid_bind1", { email: "bind1@test.com" });
    await assertFails(updateDoc(doc(db, "invites", "AAAAA44"), { usedBy: null }));
    await assertFails(updateDoc(doc(db, "invites", "AAAAA44"), { expiresAt: future() }));
});

await test("another user cannot steal a bound invite", async () => {
    const db = as("uid_thief", { email: "thief@test.com" });
    await assertFails(
        updateDoc(doc(db, "invites", "AAAAA44"), { usedBy: "uid_thief", usedAt: serverTimestamp() })
    );
});

await test("admin can reset a burned invite", async () => {
    await assertSucceeds(updateDoc(doc(admin(), "invites", "AAAAA44"), { usedBy: null, usedAt: null }));
});

await test("student cannot delete an invite", async () => {
    await assertFails(deleteDoc(doc(student(), "invites", "AAAAA55")));
});

// -------------------------------------------------------------------- quizzes ---

await test("teacher creates a quiz under their own id", async () => {
    await assertSucceeds(
        setDoc(doc(teacher(), "quizzes", "quiz_new"), {
            teacherId: TEACHER,
            name: "New",
            visible: false,
            review: { status: "draft" }
        })
    );
});

await test("teacher cannot create a quiz for someone else", async () => {
    await assertFails(
        setDoc(doc(teacher(), "quizzes", "quiz_forged"), { teacherId: OTHER_TEACHER, name: "Forged" })
    );
});

await test("teacher can update their own quiz", async () => {
    await assertSucceeds(updateDoc(doc(teacher(), "quizzes", "quiz_own"), { name: "Renamed" }));
});

await test("teacher cannot edit another teacher's quiz", async () => {
    await assertFails(updateDoc(doc(teacher(), "quizzes", "quiz_other"), { name: "Hijacked" }));
});

await test("coordinator can edit any quiz", async () => {
    await assertSucceeds(updateDoc(doc(coordinator(), "quizzes", "quiz_other"), { name: "Curated" }));
});

await test("admin cannot edit a quiz (accounts only)", async () => {
    await assertFails(updateDoc(doc(admin(), "quizzes", "quiz_other"), { name: "Hijacked" }));
});

await test("teacher can write questions in their own quiz", async () => {
    await assertSucceeds(
        setDoc(doc(teacher(), "quizzes", "quiz_own", "questions", "q2"), { order: 2, question: "ok?" })
    );
});

await test("teacher cannot write questions in another teacher's quiz", async () => {
    await assertFails(
        setDoc(doc(teacher(), "quizzes", "quiz_other", "questions", "qx"), { order: 1, question: "no" })
    );
});

await test("coordinator can write questions anywhere", async () => {
    await assertSucceeds(
        setDoc(doc(coordinator(), "quizzes", "quiz_other", "questions", "qadm"), { order: 3, question: "curated" })
    );
});

await test("admin cannot write questions", async () => {
    await assertFails(
        setDoc(doc(admin(), "quizzes", "quiz_other", "questions", "qadm2"), { order: 4, question: "no" })
    );
});

// ------------------------------------------------------- official quizzes ---

await test("teacher can rename their own quiz", async () => {
    await assertSucceeds(updateDoc(doc(teacher(), "quizzes", "quiz_own"), { name: "Renamed" }));
});

await test("teacher cannot mark their own quiz official", async () => {
    await assertFails(updateDoc(doc(teacher(), "quizzes", "quiz_own"), { official: true }));
});

await test("teacher cannot set officialOrder on their own quiz", async () => {
    await assertFails(updateDoc(doc(teacher(), "quizzes", "quiz_own"), { officialOrder: 1 }));
});

await test("teacher cannot create a quiz that is already official", async () => {
    await assertFails(
        setDoc(doc(teacher(), "quizzes", "quiz_sneaky"), {
            teacherId: TEACHER,
            name: "Sneaky",
            official: true
        })
    );
});

await test("teacher can create a quiz as an invisible draft", async () => {
    await assertSucceeds(
        setDoc(doc(teacher(), "quizzes", "quiz_plain"), {
            teacherId: TEACHER,
            name: "Plain",
            visible: false,
            review: { status: "draft" }
        })
    );
});

await test("teacher cannot create a quiz that skips review", async () => {
    await assertFails(
        setDoc(doc(teacher(), "quizzes", "quiz_norev"), {
            teacherId: TEACHER,
            name: "No review",
            visible: true
        })
    );
});

await test("teacher cannot create a visible draft", async () => {
    await assertFails(
        setDoc(doc(teacher(), "quizzes", "quiz_visdraft"), {
            teacherId: TEACHER,
            name: "Visible draft",
            visible: true,
            review: { status: "draft" }
        })
    );
});

await test("coordinator can mark any quiz official", async () => {
    await assertSucceeds(updateDoc(doc(coordinator(), "quizzes", "quiz_own"), { official: true, officialOrder: 1 }));
});

await test("admin cannot mark a quiz official", async () => {
    await assertFails(updateDoc(doc(admin(), "quizzes", "quiz_other"), { official: true }));
});

await test("every signed-in user can read an official quiz", async () => {
    await assertSucceeds(getDoc(doc(as(OUTSIDER), "quizzes", "quiz_own")));
});

// -------------------------------------------------------------- quiz review ---
// Draft -> pending -> approved, one way; the coordinator owns the approval and
// visibility follows it. A legacy quiz with no review map counts as approved.

await test("teacher can submit their draft for review", async () => {
    await assertSucceeds(
        updateDoc(doc(teacher(), "quizzes", "quiz_rev"), { review: { status: "pending" } })
    );
});

await test("teacher cannot approve their own quiz", async () => {
    await assertFails(
        updateDoc(doc(teacher(), "quizzes", "quiz_rev"), { review: { status: "approved" } })
    );
});

await test("teacher cannot publish a quiz that is only pending", async () => {
    await assertFails(updateDoc(doc(teacher(), "quizzes", "quiz_rev"), { visible: true }));
});

await test("coordinator can approve and publish a submitted quiz", async () => {
    await assertSucceeds(
        updateDoc(doc(coordinator(), "quizzes", "quiz_rev"), {
            review: { status: "approved" },
            visible: true
        })
    );
});

await test("a teacher's edit keeps an approved quiz approved", async () => {
    await assertSucceeds(updateDoc(doc(teacher(), "quizzes", "quiz_rev"), { name: "Renamed after review" }));
});

await test("a teacher can still hide an approved quiz", async () => {
    await assertSucceeds(updateDoc(doc(teacher(), "quizzes", "quiz_rev"), { visible: false }));
});

await test("coordinator can reject a quiz, and the teacher can resubmit it", async () => {
    await assertSucceeds(
        updateDoc(doc(coordinator(), "quizzes", "quiz_rev"), {
            review: { status: "rejected" },
            visible: false
        })
    );
    await assertSucceeds(
        updateDoc(doc(teacher(), "quizzes", "quiz_rev"), { review: { status: "pending" } })
    );
});

await test("teacher cannot move a pending quiz straight to approved", async () => {
    await assertFails(
        updateDoc(doc(teacher(), "quizzes", "quiz_rev"), {
            review: { status: "approved" },
            visible: true
        })
    );
});

await test("a legacy quiz with no review map still behaves as approved", async () => {
    // quiz_own was seeded before this flow existed: no `review`, no `visible`.
    await assertSucceeds(updateDoc(doc(teacher(), "quizzes", "quiz_own"), { visible: false }));
    await assertSucceeds(updateDoc(doc(teacher(), "quizzes", "quiz_own"), { visible: true }));
});

// -------------------------------------------------------------- quiz reports ---
// A student flags an attempt; the document id is the result id, so one attempt
// can be reported once and the coordinator can trace it back to real answers.

const reportPayload = (overrides = {}) => ({
    quizId: "quiz_own",
    teacherId: TEACHER,
    studentId: STUDENT,
    quizNameSnapshot: "Quiz own",
    reason: "wrong_subject",
    note: "This is a maths quiz",
    createdAt: Timestamp.fromMillis(Date.now()),
    status: "open",
    ...overrides
});

await test("a student can report their own attempt", async () => {
    await assertSucceeds(setDoc(doc(student(), "quizReports", "res_student"), reportPayload()));
});

await test("one report per attempt: a second write is refused", async () => {
    await assertFails(setDoc(doc(student(), "quizReports", "res_student"), reportPayload()));
});

await test("a student cannot report an attempt that is not theirs", async () => {
    await assertFails(
        setDoc(doc(as(OUTSIDER), "quizReports", "res_second"), reportPayload({ studentId: OUTSIDER }))
    );
});

await test("a report cannot point at a result that does not exist", async () => {
    await assertFails(setDoc(doc(student(), "quizReports", "res_ghost"), reportPayload()));
});

await test("a report rejects an unknown reason", async () => {
    await assertFails(
        setDoc(doc(student(), "quizReports", "res_second"), reportPayload({ reason: "i_dont_like_it" }))
    );
});

await test("a report rejects unexpected fields", async () => {
    await assertFails(
        setDoc(doc(student(), "quizReports", "res_second"), reportPayload({ score: 99 }))
    );
});

await test("a student cannot change the status of their own report", async () => {
    await assertFails(updateDoc(doc(student(), "quizReports", "res_student"), { status: "dismissed" }));
});

await test("coordinator can read the report queue", async () => {
    await assertSucceeds(getDoc(doc(coordinator(), "quizReports", "res_student")));
});

await test("teacher cannot read reports", async () => {
    await assertFails(getDoc(doc(teacher(), "quizReports", "res_student")));
});

await test("admin cannot read reports (accounts only)", async () => {
    await assertFails(getDoc(doc(admin(), "quizReports", "res_student")));
});

await test("coordinator can dismiss a report", async () => {
    await assertSucceeds(
        updateDoc(doc(coordinator(), "quizReports", "res_student"), { status: "dismissed" })
    );
});

// -------------------------------------------------------------------- results ---

await test("student can submit a result for their teacher's quiz", async () => {
    await assertSucceeds(
        setDoc(doc(as("uid_stu9", { email: "stu9@test.com" }), "results", "res_new"), {
            quizId: "quiz_own",
            teacherId: TEACHER,
            studentId: "uid_stu9",
            score: 3,
            total: 10
        })
    );
});

await test("student cannot read another student's result", async () => {
    await assertFails(getDoc(doc(as(OUTSIDER), "results", "res_student")));
});

await test("teacher can read results for their class", async () => {
    await assertSucceeds(getDoc(doc(teacher(), "results", "res_student")));
});

await test("coordinator can read any result", async () => {
    await assertSucceeds(getDoc(doc(coordinator(), "results", "res_student")));
});

await test("admin cannot read results (accounts only)", async () => {
    await assertFails(getDoc(doc(admin(), "results", "res_student")));
});

await test("student cannot change their own score", async () => {
    await assertFails(updateDoc(doc(student(), "results", "res_student"), { score: 10 }));
});

// ------------------------------------------------------------- resultDetails ---

const SNAPSHOT = {
    quizId: "quiz_own",
    answers: [
        {
            id: "q1",
            order: 1,
            text: "Who founded Melaka?",
            options: [{ id: "o1", text: "Parameswara" }],
            correct: ["o1"],
            picked: ["o2"],
            is_correct: false
        }
    ]
};

await test("student can store a snapshot for their own result", async () => {
    await assertSucceeds(setDoc(doc(student(), "resultDetails", "res_student"), SNAPSHOT));
});

await test("student cannot store a snapshot for someone else's result", async () => {
    await assertFails(setDoc(doc(as(OUTSIDER), "resultDetails", "res_student"), SNAPSHOT));
});

await test("snapshot cannot be stored before its result exists", async () => {
    await assertFails(setDoc(doc(student(), "resultDetails", "res_missing"), SNAPSHOT));
});

await test("snapshot rejects unexpected fields", async () => {
    await assertFails(
        setDoc(doc(student(), "resultDetails", "res_student"), { ...SNAPSHOT, score: 99 })
    );
});

await test("snapshot quizId must match the result", async () => {
    await assertFails(
        setDoc(doc(student(), "resultDetails", "res_student"), { ...SNAPSHOT, quizId: "quiz_other" })
    );
});

await test("student can read their own snapshot", async () => {
    await assertSucceeds(getDoc(doc(student(), "resultDetails", "res_student")));
});

await test("another student cannot read the snapshot", async () => {
    await assertFails(getDoc(doc(as(OUTSIDER), "resultDetails", "res_student")));
});

await test("teacher can read a snapshot for their class", async () => {
    await assertSucceeds(getDoc(doc(teacher(), "resultDetails", "res_student")));
});

await test("coordinator can read any snapshot", async () => {
    await assertSucceeds(getDoc(doc(coordinator(), "resultDetails", "res_student")));
});

await test("admin cannot read snapshots (accounts only)", async () => {
    await assertFails(getDoc(doc(admin(), "resultDetails", "res_student")));
});

await test("snapshots cannot be rewritten", async () => {
    await assertFails(updateDoc(doc(student(), "resultDetails", "res_student"), { quizId: "quiz_own" }));
});

await test("teacher cannot delete a snapshot from another teacher's result", async () => {
    await assertFails(deleteDoc(doc(as(OTHER_TEACHER), "resultDetails", "res_student")));
});

await test("teacher can delete the snapshot with the result", async () => {
    await assertSucceeds(deleteDoc(doc(teacher(), "resultDetails", "res_student")));
});

// ------------------------------------------------------------------ joinCodes ---

await test("signed-in user can read a join code", async () => {
    await assertSucceeds(getDoc(doc(student(), "joinCodes", "PAMDVYQ")));
});

await test("join codes cannot be listed", async () => {
    await assertFails(getDocs(collection(student(), "joinCodes")));
});

await test("teacher can create their own join code", async () => {
    await assertSucceeds(
        setDoc(doc(teacher(), "joinCodes", "NEWCWD2"), { teacherId: TEACHER })
    );
});

await test("teacher cannot create a join code for another teacher", async () => {
    await assertFails(
        setDoc(doc(teacher(), "joinCodes", "FRGXZ22"), { teacherId: OTHER_TEACHER })
    );
});

await test("join code must use the excluded-character alphabet", async () => {
    await assertFails(
        setDoc(doc(teacher(), "joinCodes", "ABCDEF1"), { teacherId: TEACHER })
    );
});

await test("teacher can store the new code on their own profile", async () => {
    await assertSucceeds(updateDoc(doc(teacher(), "users", TEACHER), { TeacherCode: "NEWCWD2" }));
});

await test("teacher can delete their own join code", async () => {
    await assertSucceeds(deleteDoc(doc(teacher(), "joinCodes", "NEWCWD2")));
});

await test("teacher cannot delete another teacher's join code", async () => {
    await assertFails(deleteDoc(doc(teacher(), "joinCodes", "THRCZ22")));
});

await test("admin can delete another teacher's join code (demotion)", async () => {
    // Demoting a teacher has to retire the code, but the document is owned by the
    // person being demoted — without this the demoted account keeps recruiting.
    await assertSucceeds(deleteDoc(doc(admin(), "joinCodes", "THRCZ22")));
});

await test("admin can clear TeacherCode and class links on another profile", async () => {
    await assertSucceeds(
        updateDoc(doc(admin(), "users", TEACHER), { TeacherCode: "", TeacherID: [], FormerTeachers: [] })
    );
});

await test("student cannot create a join code", async () => {
    await assertFails(
        setDoc(doc(student(), "joinCodes", "STUDNT2"), { teacherId: STUDENT })
    );
});

await test("ledger read: student can still join a class after renaming", async () => {
    await assertSucceeds(
        updateDoc(doc(student(), "users", STUDENT), { TeacherID: arrayUnion(OTHER_TEACHER) })
    );
});

// ------------------------------------------------- leaving / removing a class ---

await test("student can leave a class, keeping a FormerTeachers trace", async () => {
    await assertSucceeds(
        updateDoc(doc(as(CLASS_STUDENT), "users", CLASS_STUDENT), {
            TeacherID: arrayRemove(TEACHER),
            FormerTeachers: arrayUnion(TEACHER)
        })
    );
});

await test("teacher can remove a student from their own class", async () => {
    await assertSucceeds(
        updateDoc(doc(teacher(), "users", CLASS_STUDENT2), {
            TeacherID: arrayRemove(TEACHER),
            FormerTeachers: arrayUnion(TEACHER)
        })
    );
});

await test("teacher cannot drop the student from other classes too", async () => {
    await assertFails(
        updateDoc(doc(teacher(), "users", TWO_CLASS_STUDENT), {
            TeacherID: [],
            FormerTeachers: arrayUnion(TEACHER)
        })
    );
});

await test("teacher cannot remove a student who never joined their class", async () => {
    await assertFails(
        updateDoc(doc(teacher(), "users", OUTSIDER), {
            TeacherID: [],
            FormerTeachers: arrayUnion(TEACHER)
        })
    );
});

await test("teacher cannot change anything but the class link", async () => {
    await assertFails(
        updateDoc(doc(teacher(), "users", TWO_CLASS_STUDENT), {
            TeacherID: arrayRemove(TEACHER),
            FormerTeachers: arrayUnion(TEACHER),
            Role: 1
        })
    );
});

await test("teacher keeps read access to a former student's profile", async () => {
    await assertSucceeds(getDoc(doc(teacher(), "users", LEFT_STUDENT)));
});

await test("teacher cannot read a student who never joined", async () => {
    await assertFails(getDoc(doc(teacher(), "users", OUTSIDER)));
});

await test("student can read the profile of a teacher they joined", async () => {
    await assertSucceeds(getDoc(doc(as(STUDENT), "users", TEACHER)));
});

await test("student cannot read a teacher they never joined", async () => {
    await assertFails(getDoc(doc(as(OUTSIDER), "users", TEACHER)));
});

// --------------------------------------------------------- quiz visibility ---

await test("teacher can hide one of their own quizzes", async () => {
    await assertSucceeds(updateDoc(doc(teacher(), "quizzes", "quiz_own"), { visible: false }));
});

await test("teacher cannot hide another teacher's quiz", async () => {
    await assertFails(updateDoc(doc(teacher(), "quizzes", "quiz_other"), { visible: false }));
});

await test("coordinator can hide any quiz (kill switch)", async () => {
    await assertSucceeds(updateDoc(doc(coordinator(), "quizzes", "quiz_other"), { visible: false }));
});

await test("admin cannot hide a quiz (accounts only)", async () => {
    await assertFails(updateDoc(doc(admin(), "quizzes", "quiz_own"), { visible: false }));
});

// ---------------------------------------------------------------- progress ---
// progress/{uid} is written by the game's ProgressSync autoload and read by the
// dashboard's #/progress page and the printable report.

/** A document shaped exactly like MissionManager.get_report_data(). */
function progressDoc(overrides = {}) {
    return {
        schema: 3,
        updated_at: 1700000000,
        total_percent: 42,
        flags: { intro_seen: true },
        chapters: {
            chapter_1: {
                objectives: { perigi: 1 },
                best_percent: 42,
                started_at: 1700000000,
                last_played_at: 1700000100,
                completed_at: 0,
                play_seconds: 240
            }
        },
        ...overrides
    };
}

await test("student can write their own progress", async () => {
    await assertSucceeds(setDoc(doc(as(STUDENT), "progress", STUDENT), progressDoc()));
});

await test("student can read their own progress", async () => {
    await assertSucceeds(getDoc(doc(as(PROGRESS_STUDENT), "progress", PROGRESS_STUDENT)));
});

await test("student cannot write another student's progress", async () => {
    await assertFails(setDoc(doc(as(OUTSIDER), "progress", PROGRESS_STUDENT), progressDoc()));
});

await test("student cannot read another student's progress", async () => {
    await assertFails(getDoc(doc(as(OUTSIDER), "progress", PROGRESS_STUDENT)));
});

await test("class teacher can read a student's progress", async () => {
    await assertSucceeds(getDoc(doc(teacher(), "progress", PROGRESS_STUDENT)));
});

await test("another teacher cannot read that student's progress", async () => {
    await assertFails(getDoc(doc(as(OTHER_TEACHER), "progress", PROGRESS_STUDENT)));
});

await test("coordinator can read any student's progress", async () => {
    await assertSucceeds(getDoc(doc(coordinator(), "progress", PROGRESS_STUDENT)));
});

await test("admin cannot read progress (accounts only)", async () => {
    await assertFails(getDoc(doc(admin(), "progress", PROGRESS_STUDENT)));
});

await test("teacher cannot write a student's progress", async () => {
    await assertFails(setDoc(doc(teacher(), "progress", PROGRESS_STUDENT), progressDoc({ total_percent: 100 })));
});

await test("progress from an older save schema is refused", async () => {
    await assertFails(setDoc(doc(as(STUDENT), "progress", STUDENT), progressDoc({ schema: 2 })));
});

await test("progress with extra top-level keys is refused", async () => {
    await assertFails(
        setDoc(doc(as(STUDENT), "progress", STUDENT), progressDoc({ note: "anything I like" }))
    );
});

await test("progress with a percent above 100 is refused", async () => {
    await assertFails(setDoc(doc(as(STUDENT), "progress", STUDENT), progressDoc({ total_percent: 140 })));
});

await test("student cannot delete their progress", async () => {
    await assertFails(deleteDoc(doc(as(PROGRESS_STUDENT), "progress", PROGRESS_STUDENT)));
});

await test("admin cannot delete a student's progress (accounts only)", async () => {
    await assertFails(deleteDoc(doc(admin(), "progress", PROGRESS_STUDENT)));
});

await test("coordinator can delete a student's progress", async () => {
    await assertSucceeds(deleteDoc(doc(coordinator(), "progress", PROGRESS_STUDENT)));
});

// --------------------------------------------------------------- appConfig ---
// The update document the game reads at launch. Public to read (that is what
// version.json already was), admin-only to write, and shape-checked so a typo
// cannot lock every player out.

const ANON = () => env.unauthenticatedContext().firestore();

/** A valid update document, as the dashboard writes it. */
function versionDoc(overrides = {}) {
    return {
        min_version: "0.0.8",
        latest_version: "0.0.9",
        force_update: false,
        maintenance: false,
        maintenance_message: "",
        changelog: "Fixed quiz timing",
        download_url: "",
        updatedAt: Timestamp.fromMillis(Date.now()),
        updatedBy: ADMIN,
        ...overrides
    };
}

await test("anyone can read the update document (the game checks before login)", async () => {
    await assertSucceeds(getDoc(doc(ANON(), "appConfig", "version")));
});

await test("an anonymous caller cannot list appConfig", async () => {
    await assertFails(getDocs(collection(ANON(), "appConfig")));
});

await test("a student cannot change the update document", async () => {
    await assertFails(setDoc(doc(as(STUDENT), "appConfig", "version"), versionDoc({ min_version: "0.0.1" })));
});

await test("a teacher cannot change the update document", async () => {
    await assertFails(setDoc(doc(teacher(), "appConfig", "version"), versionDoc({ min_version: "0.0.1" })));
});

await test("an admin can change the update document", async () => {
    await assertSucceeds(setDoc(doc(admin(), "appConfig", "version"), versionDoc({ min_version: "0.0.9" })));
});

await test("an admin cannot save a malformed version string", async () => {
    await assertFails(setDoc(doc(admin(), "appConfig", "version"), versionDoc({ min_version: "latest" })));
});

await test("an admin cannot smuggle extra keys into the update document", async () => {
    await assertFails(
        setDoc(doc(admin(), "appConfig", "version"), versionDoc({ note: "anything I like" }))
    );
});

await test("an admin cannot write some other appConfig document", async () => {
    await assertFails(setDoc(doc(admin(), "appConfig", "secrets"), versionDoc()));
});

// -------------------------------------------------------------------- report ---

await env.cleanup();

const failed = outcomes.filter((o) => !o.ok);
for (const outcome of outcomes) {
    console.log(`${outcome.ok ? "PASS" : "FAIL"}  ${outcome.name}`);
    if (!outcome.ok) console.log(`      -> ${outcome.error}`);
}
console.log(`\n${outcomes.length - failed.length}/${outcomes.length} passed`);
process.exit(failed.length === 0 ? 0 : 1);
