# Project Context: Godot Game + Firebase Web Dashboard

This document is the authoritative context for building a static web dashboard
for an existing Godot game. Read this fully before suggesting code or changes.

---

## 1. What This Project Is

An educational quiz game built in **Godot 4**, backed by **Firebase (Firestore +
Authentication)**. Users are **teachers** (create quizzes, generate join codes)
and **students** (join via code, take quizzes, submit results).

We are now building a **companion web dashboard** that shares the SAME Firebase
project as the game. The web app must NOT require changes to the Godot game
code or to the existing Firestore schema — with one exception (see §6).

---

## 2. Tech Stack & Constraints

| Item | Value |
| :--- | :--- |
| Firebase plan | **Spark (free)** — no Cloud Functions, no Admin SDK on client |
| Web frontend | Vanilla HTML/CSS/JS (modular SDK v10.12.0 via gstatic URLs) |
| Hosting | Firebase Hosting, configured as a **Single-Page App (SPA)** |
| Editor | VS Code with GitHub Copilot (DeepSeek model) |
| Firebase project ID | `chronicles-of-malaya` |
| Web SDK version | `https://www.gstatic.com/firebasejs/10.12.0/...` |

**Spark plan limits to respect:**
- 360 MB/day hosting bandwidth (fine for a class)
- 150 password reset emails/day
- 1,000 email verification emails/day
- No Cloud Functions → all logic runs client-side, secured by Firestore rules

---

## 3. Firestore Database Schema (confirmed via real data)

### `users/{uid}`
```json
// Teacher example
{
  "Role": 1,
  "Username": "TeacherTest",
  "Email": "teacher@test.com",
  "TeacherCode": "PAMDVYQ",
  "Register_Timestamp": <Firestore Timestamp>
}

// Student example
{
  "Role": 0,
  "Username": "testOne",
  "Email": "testone@guy.com",
  "TeacherID": ["OXZ5gqRcqjS5yDq9F3wVMXU3nWj2"],
  "Register_Timestamp": <Firestore Timestamp>
}
```

- `Role`: 0 = Student, 1 = Teacher, 2 = Abnormal/pending
- `TeacherID`: student-only array of teacher UIDs they've joined
- `FormerTeachers`: student-only array of teacher UIDs they left (or were removed
  by). Only used by the rules, so a teacher keeps read access to the username
  behind results they already hold. **Optional** — absent on older documents.
- `TeacherCode`: teacher-only active join code
- **Do NOT read/write `Result: []`** — deprecated and unused. Ignore it in
  existing docs, and it's being removed from new signups.

### `quizzes/{quizId}`
```json
{
  "teacherId": "OXZ5gqRcqjS5yDq9F3wVMXU3nWj2",
  "name": "Quiz Sejarah",
  "visible": true,
  "attemptLimit": 3,
  "updated_at": <Firestore Timestamp>
}
```
**Verified in the Godot source** (`Quiz/Quiz_Edit/quiz_edit.gd` → `FirebaseManager.upload_quiz`):
the only fields written are `name` and `teacherId` (`id` is stripped, `updated_at`
is stamped by the server). **There is no question count on the quiz document.**

`visible` is **web-only and optional**: added by the dashboard, absent from every
quiz the game has written. Treat a missing value as `true`
([`quizIsVisible()`](public/data.js)). The game should skip `visible == false`
quizzes when it lists them for a student.

`attemptLimit` is likewise **web-only and optional**: `0` or absent means
"unlimited". Read it with [`quizAttemptLimit()`](public/data.js) so a missing or
malformed value can never lock a student out. See §Attempt limits for how the
count is derived.

Subcollection: `quizzes/{quizId}/questions/{questionId}` — fields written by the game
(`Question_Edit_Card/question_edit_card.gd` → `submit()`), verified in source:

```json
{
  "order": 1,
  "type": "single",              // or "multiple"
  "question": "Who founded Kesultanan Melaka?",
  "options": [ { "id": "o1", "text": "Parameswara" }, { "id": "o2", "text": "Hang Tuah" } ],
  "correct_option_id": ["o1"],   // ALWAYS an Array, even for single choice
  "points": 1,
  "image_url": "",
  "explanation": "...",
  "next_opt": 3                  // the game editor's next option id counter
}
```

**`correct_option_id` is an Array** — the editor stores `get_selected_ids()` (an
Array) for both single and multiple choice, and `quiz_game.gd` compares arrays.
Never write it as a bare string. `upload_quiz` assigns `order = i + 1` for each
question and keeps `next_opt` as the option counter, so the web editor must
reproduce both.

Known data quirk: one quiz has `"name": ""` (empty). Dashboard should filter or
display as "(untitled)".

### `resultDetails/{resultId}`  *(web + game, new)*

The submit-time snapshot of an attempt, stored **beside** its result:

```json
{
  "quizId": "94ec390cd691b310e74d",
  "answers": [
    { "id": "qid_A", "order": 1, "text": "Who founded Melaka?",
      "options": [{ "id": "o1", "text": "Parameswara" }],
      "correct": ["o1"], "picked": ["o2"], "points": 1,
      "is_correct": false, "credit": 0,
      "explanation": "…only stored for misses…" }
  ]
}
```

`credit` (0–1, optional) is the partial-credit score for that answer: `1` or `0`
for a single-answer question, a fraction such as `0.5` for a multi-answer one.
`is_correct` stays **false for anything below 1**, so a partial answer still shows
up in the review. Results written before the game recorded it simply have no
`credit` field, and the web falls back to `is_correct` alone.

Document id **is** the result id, which makes the lookup a single `getDoc` with no
query. It lives in its own collection rather than on the result because **Firestore
cannot select fields**: anything stored on a result is downloaded by every
dashboard query. At ~18 KB per attempt, 200 results would mean a 3.6 MB dashboard
load; as a sibling document, list views stay at ~200 bytes each.

Rules: read if you may read the result (student/teacher/admin), create only by the
student whose result it is, and `allow update: if false` — a snapshot is immutable
once written. Deleting follows the same rule as the result. `deleteResult()` in
`data.js` removes the snapshot first, then the result, because Firestore never
cascades.

### `results/{resultId}`
```json
{
  "quizId": "94ec390cd691b310e74d",
  "teacherId": "OXZ5gqRcqjS5yDq9F3wVMXU3nWj2",
  "studentId": "<student uid>",
  "score": <number>,
  "total": <number>,
  "attempt": 2,
  "wrongAnswer": [<question numbers>],
  "submitted_at": <Firestore Timestamp>
}
```

Note: `teacherId` is duplicated here on purpose — it lets a teacher query all
results without a join. This is intentional, do not "normalize" it.

**Verified in the Godot source** (`Quiz/Quiz_UI/Quiz Game/quiz_game.gd` → `submit_result`):

- `score` = raw count of correct questions (incremented by 1 per correct answer,
  **not** a percentage).
- `total` = `Questions.size()` at submit time, so `score / total` gives a
  historically accurate percentage even if the quiz is edited later. Use this
  instead of counting the questions subcollection.
- `wrongAnswer` = array of the **question numbers (positions)** the student got
  wrong, e.g. `[3, 5]` → display as "Q3, Q5". Only a fallback: positions drift
  when a quiz is reordered, which is why the snapshot above exists.
- `answers` = **legacy only.** One game build stored the snapshot inline; the
  current build writes it to `resultDetails/{resultId}` instead. The web still
  reads it when present.
- `attempt` = optional 1-based attempt number for this quiz+student, e.g. `2`. Used
  only by the review header ("attempt 2 of 3"). It is captured **when the student
  opens the quiz**, not derived at submit time, so deleting an old result does not
  renumber the rest — attempts read honestly as history (`1, 3, 4`) rather than as
  a tidy sequence.
- `submitted_at` is written with a `ServerTimestampTransform` by `add_result` —
  always a real server Timestamp.

Some legacy/test results have `score` only (no `total`); treat `total` as
optional and fall back to showing the bare score.

### `joinCodes/{CODE}`
```json
{ "teacherId": "OXZ5gqRcqjS5yDq9F3wVMXU3nWj2" }
```
- 7-character code, alphabet `ABCDEFGHJKLMNPQRSTUVWXYZ23456789`
- Doc ID *is* the code

### `invites/{CODE}`  *(Phase E — new)*
```json
{
  "createdBy": "<admin uid>",
  "createdAt": <Firestore Timestamp>,
  "expiresAt": <Firestore Timestamp>,
  "usedBy": null,
  "usedAt": null,
  "note": "For Cikgu Aminah",
  "email": "aminah@school.edu"
}
```
- Admin-created, single-use teacher invite. Same 7-character alphabet as
  `joinCodes`; doc ID is the code.
- `email` is optional: when set, only an account with that email can redeem it
  (enforced in rules against `request.auth.token.email`; both sides are
  lowercased because rules have no lowercase function).
- `usedBy` goes `null → uid` exactly once (bind-once). Only an admin may reset
  it or delete the invite.
- Teacher signup = create `users/{uid}` **and** bind this doc **in one atomic
  batch**; rules verify the post-batch state with `getAfter()`.

**Timestamp fields are real Firestore Timestamps** on the web side
(`.toDate()`, `.toMillis()` work). The Dictionary form
`{year, month, day, ...}` is Godot's representation only.

---

## 4. Firestore Security Rules (Phase E, hardened)

**The single source of truth is [`firestore.rules`](firestore.rules)** — never edit
rules in the Console any more, or the repo and the project drift apart. The
pre-Phase-E rules are kept verbatim in
[`rules/legacy-firestore.rules`](rules/legacy-firestore.rules) as a rollback
target.

What the rules now enforce:

- **Role and Admin are unwritable by the account itself.** A user may update
  their own `users/{uid}` (e.g. `TeacherID` when joining a class, or `Username`),
  but `Role`, `Admin` and `InviteCode` are locked. This closes the old hole where
  any signed-in student could self-promote to teacher from devtools.
- **Admin is a boolean flag, not a Role value.** `Admin: true` on `users/{uid}`.
  `Role` stays 0/1/2 because the Godot client only understands those
  (`parse_data()` defaults to 2 and `quiz_main` branches on 0/1 only).
- **Teachers are created only by redeeming an invite.** `users` create with
  `Role == 1` requires an `invites/{code}` doc that ends up bound to the same
  uid **in the same atomic batch** (`getAfter()`), is unexpired, matches the
  account email when the invite is email-locked, and the account has a
  **verified email**.
- **Invites are bind-once.** `usedBy` can go `null → own uid` and nothing else;
  clients cannot un-bind, extend expiry, or steal an already-bound invite.
  Only an admin can reset/delete an invite.
- **An invite is readable by code alone** (`allow get: if true`). The applicant
  must validate the invite *before* an Auth account exists — otherwise a bad code
  would leave an orphaned account behind. Codes are 32^7 ≈ 34 billion
  combinations, and the document only holds what the recipient already knows.
  Listing stays admin-only.
- **Admins** may read every user and result, and write quizzes/questions/results
  across teachers. Teachers keep their existing scopes; students keep theirs.
- **Unchanged:** role determination is still a read of `users/{uid}` (no custom
  claims — Spark has no Admin SDK), and `joinCodes` keeps its `get`-only shape.

### Editing / deploying rules

```powershell
# 1. run the rules tests (emulator, no network, no cost)
firebase emulators:exec --project demo-com-rules --only firestore "node tests/rules.test.mjs"

# 2. deploy only the rules
firebase deploy --only firestore:rules
```

The test suite (`tests/`) is dev-only tooling (`npm install` inside `tests/`);
the website itself still ships with no build step.

### Bootstrapping the admin account

Rules cannot bootstrap themselves, so the first admin is set by hand **once**:

1. Firebase Console → Firestore → `users` → the account's document.
2. Add field `Admin` (boolean) = `true`.
3. Reload the dashboard.

Console writes bypass rules (Owner), so this works even before any admin UI
exists. After that, admins are managed from the admin dashboard.

Note: `isAdmin()` costs one extra document read per guarded operation (the
rules `get()` the caller's own profile).

---

## 5. Available Firestore Queries (all work on current rules)

```javascript
// Teacher: get roster of students in their classes
query(collection(db, "users"), where("TeacherID", "array-contains", uid))

// Teacher: get their quizzes
query(collection(db, "quizzes"), where("teacherId", "==", uid))

// Teacher: get all results in their classes (single field, no composite index needed)
query(collection(db, "results"), where("teacherId", "==", uid))

// Teacher: results for one quiz
query(collection(db, "results"),
      where("teacherId", "==", uid),
      where("quizId", "==", quizId))
// NOTE: this needs a composite index (teacherId + quizId). Firestore will
// prompt with a link to create it on first use — accept it.

// Student: own results
query(collection(db, "results"), where("studentId", "==", uid))

// Anyone authed: read a specific quiz + its questions
getDoc(doc(db, "quizzes", quizId))
query(collection(db, "quizzes", quizId, "questions"))  // ordered by "order"

// Student joins a class — direct write to own user doc
updateDoc(doc(db, "users", uid), {
  TeacherID: arrayUnion(teacherUidFromJoinCode)
})
```

For student "join class" flow on the web: `getDoc(doc(db, "joinCodes", CODE))`
→ read `teacherId` → `updateDoc` own user with `arrayUnion`.

---

## 6. What's Already Done

- ✅ Firebase project exists, Godot writes/reads it
- ✅ Firestore schema confirmed (see §3)
- ✅ Security rules updated to allow teacher→student doc reads (see §4)
- ✅ Firebase Hosting initialized via `firebase init hosting`:
  - Public directory: `public/`
  - Configured as SPA: **Yes** (all URLs rewrite to `/index.html`)
- ✅ Web app registered in Firebase Console (nickname "COM Website")
- ✅ `public/firebase.js` created with real `firebaseConfig`, exports `auth` + `db`
- ✅ **Phase A (authentication) implemented** — SPA shell, hash router, session
  state, login, logout, forgot password, password-reset landing page, and
  role-based redirect to the dashboards
- ✅ **Phase B (student dashboard) implemented** — results table, quiz list with
  taken state, join-class by code (see §7)
- ✅ **Phase C (teacher dashboard) implemented** — roster, quiz list with question
  counts, filterable results, quiz editor, plus the result-review page
- ✅ **Phase D (public landing page) implemented** — `#/` shows the game's logo and
  art with a Log in CTA; signed-out home is the landing page
- ✅ **Phase E1 (rules hardening) written and tested** — `firestore.rules` in the
  repo, 47/47 emulator tests green, `Admin: true` model, invite-gated teacher
  creation (see §4). **Not deployed yet** — deploy with
  `firebase deploy --only firestore:rules`.
- ✅ **Deployed** to `https://chronicles-of-malaya.web.app/`
- ⬜ Theming pass (historical Malaya palette, serif headings) — deliberately pending
  until the features are signed off

**Password-reset action URL — locked by Google (resolved decision).** Firebase's
default reset email points at its own `/__/auth/action` handler. Repointing it at
`#/reset-password` is **not possible on this project**: both the Console dialog
and the Identity Toolkit API
(`PATCH admin/v2/projects/{project}/config?updateMask=notification.sendEmail.callbackUri`)
return `400 INVALID_ARGUMENT — EMAIL_TEMPLATE_UPDATE_NOT_ALLOWED`.

What that error means: when a project sends mail with Firebase's **default
sender** (`notification.sendEmail.method = DEFAULT`), Google locks the email
templates and the action URL as an anti-phishing measure. Confirmed cause and
outcome:

- Custom SMTP does **not** lift it (tested by another project).
- Verified sender domain does **not** lift it.
- `ActionCodeSettings.handleCodeInApp` does **not** work around it — Firebase's
  `/__/auth/action.js` always renders its own reset form and forwards to
  `continueUrl` only for email-link sign-in.
- Firebase Support confirmed the lock is expected and escalated it to their
  engineering team to set `callbackUri` manually.

**Decision: keep the default.** Resets work end-to-end — email → Firebase's page
→ password set → `continueUrl` → back to our site (the `continueUrl` comes from
[`forgot-password.js`](public/views/forgot-password.js)). `#/reset-password`
stays in the codebase, complete and tested, for the day the lock is lifted.

Routes that could still unlock it, in order of cost:
1. **Firebase Support case** (Console → Help → Support): ask them to set
   `notification.sendEmail.callbackUri` to
   `https://chronicles-of-malaya.web.app/reset`. Free; another project had this
   accepted.
2. Self-send reset mail via Admin SDK `generatePasswordResetLink()` — needs
   Cloud Functions, i.e. the **Blaze** plan. Out of scope for Spark.

If it is ever unlocked, the value to use is
`https://chronicles-of-malaya.web.app/reset` — with a path, **no trailing slash**
(otherwise `./styles.css` resolves to `/reset/styles.css` and the page loads
unstyled), no query/fragment, HTTPS only. Verified locally with an
SPA-fallback server: the `**` rewrite serves `index.html`, `startRouter()`
strips the query, forwards to `#/reset-password`, and `verifyPasswordResetCode`
rejects bogus codes correctly.

---

## 6b. Deploying & caching (read this before blaming a stale page)

Deploy with `firebase deploy --only hosting` — and, when `firestore.rules` or
`firestore.indexes.json` change, `firebase deploy --only firestore:rules,firestore:indexes`
(they are separate targets; hosting alone will not push either).

**Composite indexes are declared in the repo** — `firestore.indexes.json`, wired into
`firebase.json` with `"indexes": "firestore.indexes.json"`. **Five** live there, matching
the project exactly:

| Index | Serves |
|---|---|
| `quizzes`: `teacherId` + `updated_at` ↓ | `list_quizzes()` — the game's quiz list |
| `results`: `studentId` + `quizId` | a student's attempt history on one quiz, and the game's `count_results()` |
| `results`: `teacherId` + `quizId` + `studentId` | a teacher opening a student's review (the rules require the `teacherId` filter) |
| `results`: `quizId` + `teacherId` + `submitted_at` ↓ | the game's `list_results()` with a server-side sort |
| `results`: `studentId` + `quizId` + `submitted_at` ↑ | the game's `list_results_student()` with a server-side sort |

> **The file must list every index that exists in the project.** `firebase deploy --only
> firestore:indexes` makes the project *match the file* and **deletes** anything not listed.
> Three of the five above were created by hand in the console after Firestore printed an
> index-needed link; they were missing from the file until 9 Nov 2026, so a deploy at that
> point would have silently removed them and broken both quiz listing and attempt history.

Index builds take a few minutes. Without them a filtered query fails with
`failed-precondition`, and `describeDataError()` already turns that into "This view
needs a Firestore index…".

Firebase Hosting serves static files with its **default `Cache-Control:
max-age=3600`**. That means after a deploy, a browser that visited in the last
hour keeps running the **old** ES modules — the classic symptom is the site
"still showing the previous build" even though the files on the server are
correct (verify with `?cb=<timestamp>` in the URL, or compare byte sizes).

`firebase.json` now overrides that:

- `**/*.@(html|js|css)` → `no-cache, max-age=0, must-revalidate`, so every load
  revalidates against the ETag and gets a cheap `304` unless the file changed.
- `**/*.@(png|jpg|jpeg|webp|svg|ico)` → `public, max-age=86400` for the art.

These headers only apply **after a deploy that includes this `firebase.json`**.
Until then, a hard refresh (Ctrl+Shift+R) is the workaround. There is no
build/hash step, so filenames never change — revalidation is what keeps deploys
instant.

**Checking what is actually live** (bypasses browser cache entirely):

```powershell
Invoke-WebRequest "https://chronicles-of-malaya.web.app/session.js?cb=$(Get-Random)" -UseBasicParsing
```

Compare `.Content.Length` with the local file, and read
`Last-Modified` / `ETag` from the response headers.

**Local verification has the same trap.** `python -m http.server` sends no
`Cache-Control`, so Chrome applies heuristic freshness and keeps serving the old
module for minutes — a page that "didn't pick up the change" is usually this, not
a CSS/JS bug. Verify against a server that sends `Cache-Control: no-store` (a
5-line `SimpleHTTPRequestHandler` subclass overriding `end_headers`), and treat
screenshot oddities after `setViewportSize` as tooling artifacts: check
`document.documentElement.scrollWidth > innerWidth` for real overflow instead.

---

### Username rules (enforced in code **and** rules)

Single source of truth: [`public/validate.js`](public/validate.js), mirrored in
`firestore.rules` as `validUsername()` so the game cannot bypass it.

| Rule | Value |
|---|---|
| Length | **3–24** characters (after trimming) |
| Allowed | ASCII letters, digits, and **single** spaces between words |
| Rejected | emoji, punctuation, symbols, `_`, `-`, `.`, apostrophes, double spaces |
| Valid examples | `Ali`, `Nur Aisyah 99`, `12345` |
| Invalid examples | `Al`, `Ali😀`, `O'Brien`, `Abdul-Rahman`, `Ali  Abu` |

Applied at: teacher signup, the pending “create/repair profile” form, and the
admin user editor. The admin editor validates **only when the name changes**, so
a legacy name (e.g. containing a dot) can still have its role edited.

The field is **not** rewritten while typing — silently turning `O'Brien` into
`OBrien` or dropping an emoji would register someone under a name they never
typed. Instead the input is outlined red (`is-invalid`, `aria-invalid`) and the
form refuses to submit with: “Username can only contain letters, numbers and
single spaces — no symbols, emoji or punctuation.”

Rules behaviour: `create` requires a valid `Username`; a self `update` validates
it only when that key actually changes. Admin updates are not validated (an admin
may deliberately need something unusual).

Note: existing accounts with names like `ali.bin` keep working — the rule only
fires when the username is written again.

### Student signup (added after E5)

`#/signup` **without** `?invite=` is now the student flow; with an invite it is
still the teacher flow (unchanged). Both live in [`views/signup.js`](public/views/signup.js).

Student flow: username / email / password / confirm / **optional class code** →
validate (`validateStudentSignup`) → `createUserWithEmailAndPassword` → write
`users/{uid}` with `Role: 0` and `TeacherID: []` → optionally join the class by
code → land on `#/student`.

Deliberate choices:

- **Validation happens before anything is created**, so a bad form never leaves an
  orphan Auth account.
- **A wrong class code does not undo the account.** The account is created first;
  a failed join shows a warning and can be retried from the dashboard.
- **No verification email for students.** Not required by rules, and
  `sendPasswordResetEmail` works on unverified accounts, so it would only add noise.
- **Profile write failure** shows the reason and points at the pending screen,
  which can finish the job.
- The class code alphabet is the same `^[A-HJ-NP-Z2-9]{7}$` used everywhere else.

**Navigation after success — do not render a card then navigate.** The Auth
listener fires as soon as the account is created, re-reads the profile, and the
router redirects `#/signup` → `#/student` on its own. An earlier version painted a
"You're all set" card *after* that redirect, so the DOM showed the card while the
hash was already `#/student` — and its link did nothing (clicking a link whose
hash matches the current one fires no `hashchange`). Both the student and teacher
flows now simply set the hash and let the dashboard be the confirmation. Any
message that must survive the jump (e.g. a rejected class code) goes through
[`public/flash.js`](public/flash.js) (`setFlash`/`takeFlash`, one-shot
`sessionStorage`) and is shown as a banner on the dashboard.

Entry points: landing hero **Sign up**, and the login page **Create an account**.

Still to do on the game side: replace the in-game signup panel with
`OS.shell_open("https://chronicles-of-malaya.web.app/#/signup")`.

---

### Teacher-managed class codes

Teachers generate their join code on the dashboard — no game interaction needed.

[`data.js`](public/data.js) → `createJoinCode()` mints a code from the same
excluded-character alphabet, writes `joinCodes/{code} = { teacherId }`, points the
teacher's profile at it (`TeacherCode`), then deletes the previous code. Order
matters: the new code is written **first**, so a failure never leaves the teacher
with no code. The dashboard shows the code with **Generate new code** and **Copy
code**; generating asks for confirmation because the old code stops working.

Rules now also require the caller to be a teacher (`Role == 1`) to publish a code —
before, any signed-in student could mint one pointing at themselves.

### Quiz editor limits

- **Image URL field removed.** It never worked in the game (an early-build plan that
  hit a roadblock). The `image_url` **field is still written** (empty, or its
  existing value preserved when editing) because the Godot editor reads
  `Q_dict["image_url"]` directly and would error on a missing key.
- **Maximum 4 options per question.** The *Add option* button disappears at four
  (replaced by a “Maximum of 4 options reached” note) and the save validator
  rejects >4 defensively. Minimum stays at two.
- **Questions can be reordered** with the ↑/↓ buttons in each card header. The
  swap only reorders the array — `order` is still written from the index on save,
  so nothing else changes in the document shape.

### Quiz visibility

`quizzes/{id}` gained an optional `visible` boolean (checkbox in the editor).

- **Missing means visible.** Quizzes written by the Godot editor have no such
  field, so `quizIsVisible()` in [`data.js`](public/data.js) returns `true` unless
  the value is exactly `false`. **The game must use the same rule** when it lists
  quizzes for a student.
- Hidden quizzes are filtered out of the student dashboard's *My quizzes*, but
  their name still resolves in *My results* (a hidden quiz is not a deleted one).
- Teachers and admins see a **Hidden** tag on the quiz row and in the editor.
- ⚠️ If the game's `upload_quiz` replaces the whole quiz document instead of
  patching `name`/`teacherId`, it will drop `visible` and the quiz becomes visible
  again. Patching is the safe behaviour.

### Class membership: leaving and removal

A student may **leave** a class, and a teacher may **remove** a student. Neither
deletes anything except the link:

- Leaving / removal writes the same pair of fields on the **student's** document:
  `TeacherID: arrayRemove(teacher)` and `FormerTeachers: arrayUnion(teacher)`.
  The student's profile, results and quiz history are untouched.
- `FormerTeachers` exists so a teacher **keeps read access to the username behind
  results they already hold**. Without it the `users` read rule (which requires
  the reader to be in `TeacherID`) would make every past attempt show
  "(unknown student)" the moment a student left.
- The teacher-side rules are exact: the caller may only remove **themselves** from
  `TeacherID`, only add themselves to `FormerTeachers`, and may touch no other key
  — verified by `request.resource.data.TeacherID == resource.data.TeacherID.removeAll([uid])`.
- Students may now also read the profile of a teacher they joined (needed for the
  *My classes* list). A student who has not joined cannot read that profile.

Known, deliberate limitation: `TeacherID` is still self-writable, so a student
could add a teacher without a code. Closing that would break the Godot client,
which writes `TeacherID` directly, and it grants no more access than the student
already has by joining.

### Last-updated ordering

Every list puts the most recently changed item on top: quizzes by `updated_at`,
results by `submitted_at`, and the roster / admin Users table by
`Register_Timestamp` (newest account first — hand-made documents have no
timestamp and fall to the bottom, then sort by name).

### Admin data health: orphaned records

The Overview tab now reports and can clean up results that nothing can display any
more:

| Finding | Meaning | Action offered |
|---|---|---|
| result → deleted quiz | quiz document gone | none (still the teacher's score history) |
| result → no student profile | `users/{studentId}` gone | none by default |
| **orphaned result** | **both** gone | **Delete N orphaned result(s)** |
| quiz → hidden | `visible: false` | none |
| profile id not an Auth uid | hand-made document | Delete profile (see §8) |

`orphanResults()` is exported from [`views/admin.js`](public/views/admin.js) so the
definition stays in one place. The Results table tags rows with **no profile** so
they are distinguishable from a deleted quiz.

Orphaned `questions` of deleted quizzes are **not** detected: finding them needs a
`collectionGroup('questions')` query plus an index, and `deleteQuizWithQuestions()`
already removes them on every web-driven delete.

---

## 7. Planned Features (in build order)

### Phase A — Authentication *(done)*
1. **Login page** — email + password form → `signInWithEmailAndPassword`
2. **Role-based redirect** — after login, `getDoc(users/{uid})` → check `Role`
   - `Role === 1` → teacher dashboard
   - `Role === 0` → student dashboard
   - `Role === 2` (or missing) → show "account pending" message
3. **Logout** — `signOut(auth)`
4. **Forgot password** — link → email input → `sendPasswordResetEmail`
5. **Password reset landing page** — reads `oobCode` from URL, uses
   `verifyPasswordResetCode` + `confirmPasswordReset`
6. **`?next=` return path** — a signed-out visitor who opens a protected URL is
   sent to `#/login?next=<encoded path+query>` instead of the landing page, and
   after signing in the router honours that target (`router.js`, the
   signed-in-on-a-form-page branch). This is what makes the game's
   "view my results" link (`#/student?quiz=<id>`) work for a student who is not
   signed in yet: they come back to the filtered Results tab, not a bare
   dashboard. The target is only honoured when it starts with `/`, and the normal
   route guards still vet the role — a student following `?next=/admin` lands on
   their own dashboard. `login.js` carries the parameter to `#/signup`, and
   `signup.js` finishes on it (`goTo()`), so a brand-new student keeps the link
   too. Known gap: the email-verification hop opens a new page and drops it.


### Phase B — Student Dashboard *(done)*
1. **My results** — `results.where("studentId","==",uid)`, shown as a table:
   Quiz | Score (score/total + %) | Missed (from `wrongAnswer`) | Submitted.
   Sorted client-side so no composite index is required. Results whose quiz was
   deleted show "Unknown quiz"; legacy results without `total` show the raw score.
2. **My quizzes** — `quizzes.where("teacherId","in",<joined teacher ids>)` with
   `TeacherID` from `users/{uid}` (chunked by 30 for the `in` limit). Shows
   Taken/Not taken with the best attempt. Teacher **names** are shown in the
   *My classes* card, which relies on the rule that lets a student read the
   profile of a teacher they joined (see “Class membership” below).
3. **Join class** — 7-char code → `getDoc(joinCodes/{code})` → `arrayUnion` into
   own `users/{uid}.TeacherID`. Validated client-side against
   `^[A-HJ-NP-Z2-9]{7}$` before spending a read; `arrayUnion` keeps it idempotent.

### Phase C — Teacher Dashboard *(done)*
1. **Roster** — `users.where("TeacherID","array-contains",uid)`; Username, Email,
   attempts, last attempt (derived from the teacher's results).
2. **Quizzes list** — `quizzes.where("teacherId","==",uid)` with a question count
   per quiz via `getCountFromServer` on the questions subcollection (1 read per
   1000 docs), attempt counts, Edit / Results / Delete actions.
3. **Results overview** — `results.where("teacherId","==",uid)`, newest first, with
   a per-quiz filter. Student names resolve from the roster; a student who left the
   class falls back to "(unknown student)" because the rules deny reading their doc.
4. **Quiz editor** — create/edit/delete quiz + questions, writing the exact document
   shapes the game reads: `order` per question, option ids `o1..oN`, `next_opt`,
   `correct_option_id` as an **Array**, and `updated_at` stamped on save.

**Hard limits in the quiz editor.** The question cap is silent; it just holds.

| Limit | Value | Behaviour |
|---|---|---|
| Options per question | 4 | *(pre-existing, and it does say so)* |
| Questions per quiz | **100** | "Add question" goes **disabled** at 100 and its click handler returns early, so a stale click cannot exceed it. Removing a question re-enables it. |

Both live in [`data.js`](public/data.js) as `MAX_QUESTIONS`. The cap is
deliberately **not** validated at save time: a quiz created elsewhere with more
than 100 questions must still be openable and saveable, otherwise the teacher
would be trapped with no way to shrink it.

**Every question is worth one mark (`QUESTION_POINTS = 1`).** The editor no longer
offers a Points box: with partial credit splitting a single mark, a per-question
weight has no meaning, and the field would have been decorative. `questionPayload()`
still writes `points: 1` because the game reads `question_dict["points"]`.

### Partial credit (multi-answer questions)

A question with `type: "multiple"` can earn a fraction of its single mark:

```
credit = max(0, (K − W) / C)      K = correct options ticked
                                  W = incorrect options ticked
                                  C = correct options available
```

The `− W` is what stops a student ticking every option and scoring full marks.
Single-answer questions are always exactly 0 or 1 — there is nothing to split, and
the exact match is checked by counting membership, not by comparing arrays
(`["o1","o3"] != ["o3","o1"]` in GDScript).

Web side, once the game sends `credit`:

- `is_correct` stays **false** for anything under 1, so partial answers still get
  listed in the review — that is where a student needs to see them.
- [`answerIsPartial()`](public/data.js) drives a **"Partially correct — 0.5 of 1
  mark"** tag on the card, and the review header counts them apart:
  `2 missed · 1 partially correct`. "Missed" means **zero** marks, otherwise the
  count contradicts the percentage beside it.
- [`missedQuestionNumbers()`](public/data.js) therefore excludes partials, which
  flows through to the student/teacher Missed column and the CSV export.
- Results without a `credit` field behave exactly as before.

The `is_correct`-only review is still fully readable without any of this — a
partial simply renders as an ordinary miss, with the picked option tagged inline.

### Attempt limits *(web done; game side below)*

A teacher can cap how many times each student may play a quiz. `quizzes/{id}` gained
one field:

```
attemptLimit: 3      // 0 or absent = unlimited
```

Every quiz that exists today has no such field, so **nothing changes until a
teacher opts in** — there is no migration.

**How many attempts a student has used is derived, not stored.** It is the count of
`results` documents with matching `quizId` and `studentId`. This was a deliberate
choice over a counter document:

- Firestore security rules **cannot count documents** — they can `get()` one
  document, never query a collection. So no rule can say "reject this result, the
  student already has 3".
- The Godot addon has **no multi-document batch commit** (`firestore_collection.commit()`
  commits one document), so a counter could never be written atomically with the
  result it counts — a failed write would either burn an attempt or grant a free one.
- Deriving is always consistent: delete a result and the attempt comes back.

The trade-off is honesty about enforcement: the limit lives in the client. A
tampered client could submit extra results. For a classroom that was judged the
right trade; hardening it later needs a counter document plus rules, or Cloud
Functions on Blaze.

Where it shows:

| Where | What | Extra reads |
|---|---|---|
| Quiz editor | "Attempts allowed per student" (blank / 0 = unlimited, clamped 0–100; a typed value is pulled back into range as soon as the field is left) | none |
| Student → Quizzes | **Attempts** column (`2 of 3`, or `1` when unlimited, `—` when none) and a separate **Best** column | **zero** — `bestAttempts()` already walks every result |
| Teacher → Quizzes | `4 · 3/student` next to the existing class-wide attempt count | zero |
| Result review | `attempt 2 of 3`, only when the quiz has a limit **and** the result carries an `attempt` number | zero |

The student table deliberately has **no "Taken / Not taken" tag**: an attempt count of
`—` says the same thing, and the number is more useful than the label. **No attempts
left** is the one tag kept, because it is the only actionable state and the web
cannot disable play itself.

The review ordinal comes from `results/{id}.attempt`, written by the game at submit
time — computing it on the web would need a composite index on
`(quizId, studentId, submitted_at)` for no real gain, so the header simply stays
quiet when the field is absent.

`quizAttemptLimit()` treats anything missing, non-numeric or `<= 0` as unlimited,
so old documents and half-written fields can never lock a student out.

### Bonus — Printable reports *(student + class)*

Two documents, reachable at `#/report/student?uid=…` and `#/report/quiz?quizId=…`:

- **Student Progress Report** — tiles (quizzes, attempts, average best, best, pass
  rate), a per-quiz table (attempts, best, last, grade, submitted), sorted by best.
- **Class Quiz Report** — the same tiles plus a four-band grade distribution and a
  per-student table sorted by best.

Entry points: teacher roster row → *Report*, teacher quiz row → *Report*, and the
student's **Overview** hero → *Progress report*. A student's *My classes* table has a
*Report* per class that scopes to that teacher (`&teacherId=…`), because a student in
two classes wants the results that teacher actually set. The CSV export stays in
Settings: it is the spreadsheet artifact, the report is the printed one.

The report's *Back* button returns to the table that holds the Report button —
`#/student` for a student, `#/teacher?tab=roster` (student report) or
`?tab=overview` (quiz report) for a teacher, `#/admin?tab=users|quizzes` for an
admin. It never points at Settings, which no longer links here.

**Icons** live in `public/assets/` beside the favicons and are used as CSS masks
(`.icon` + `background-color: currentColor`), not as `<img>`. The PNGs are black
glyphs on transparency, which disappear on the dark header; masking tints each one to
the colour of the control it sits in and keeps the asset single-purpose. The header's
account settings moved from the username link to its own gear button
(`#settings-link`), so the name is a label again.

**Header order** is brand → spacer → name → Dashboard → Admin → **gear → Log out**, so
settings sits directly left of logout (logout may move into the settings page later,
and this keeps them adjacent).

**The phone header is two rows, not three.** Two rules make that true, and both are
load-bearing:

- `.who` is `flex: 0 1 auto; min-width: 0; max-width: 45%` under 640px, not
  `flex: 1 0 100%` — the name shares the top row with the brand and truncates, instead
  of claiming a full row of its own.
- Under **390px** the brand wordmark is `display: none` and the icon carries the link
  (its `aria-label` keeps the accessible name). The wordmark is ~140px; without this
  rule the row overflows and the header becomes three rows — 145px of a 360px-wide
  screen, permanently, because the bar is sticky.

Measured with a 24-character name (the `USERNAME_MAX` worst case) and every control
visible: **99–107px tall, two rows, zero horizontal overflow at 320 / 360 / 389 / 390 /
414 / 520 / 600 / 768px**.

**"Save as PDF" is the browser's print dialog**, not a PDF library. `reports.js` builds
pure markup and `styles.css` supplies an `@media print` block; `views/report.js` only
loads data and calls `print()`. That keeps the text vector and selectable, costs 0 KB,
and needs no Blaze Functions — html2canvas/jsPDF would rasterise the text, and
Puppeteer would need Cloud Functions.

Two details that are easy to lose:

- **The sheet is light on paper, not dark.** `.report-sheet` redefines its own
  `--paper*` tokens instead of inheriting the theme; printing the dark palette wastes
  ink and turns to mud when "Background graphics" is off.
- **Margins come from two places on purpose.** `@page { margin: 14mm }` is the paper
  margin, and the sheet keeps its own 30px padding in print so text never reaches the
  edge even when the print dialog is set to *Margins: None*. Zeroing the padding (the
  obvious "clean" choice) is what makes the printout look like it fell off the page.
- **`document.title` names the file.** Chrome and Safari take the PDF filename from
  it, so the print handler sets `reportTitle(model)` before `print()` and an
  `afterprint` listener puts the route title back.

These rules exist because something broke:

- `@media print { :root, html { color-scheme: light only } }` — `color-scheme: dark`
  on `:root` makes the browser paint the **page canvas**, i.e. the whole margin area,
  with its dark base colour, so the PDF arrives with a black border around the white
  sheet. `background: #fff` on `html`/`body` does *not* fix it; only the colour scheme
  does. Verified by rendering the PDF and sampling its corners.
- `.report-table { table-layout: fixed }` plus explicit `nth-child` column widths —
  without it the table keeps its 452px min-content width and a narrow paper (or a
  phone) pushes the content off the page. `overflow-wrap: anywhere` is applied to `td`
  but **not** to `th`, or "ATTEMPTS" breaks mid-word.
- `@media screen and (max-width: 640px)` for the report tables — the stacked
  card-per-row layout is scoped to `screen` so paper always keeps a real table. Under
  640px the six columns become one card per row using the `data-l` labels the builder
  already writes.
- `.report-sheet { overflow-wrap: anywhere }` — a 24-character username with no spaces
  (legal under `USERNAME_PATTERN`) otherwise pushed the whole page 127px sideways on a
  320px phone.

Permissions are enforced twice: `mount` refuses a student asking for anyone else's
report and refuses a class report for non-teachers, and the queries are scoped the
way the rules require (a teacher reads `results` filtered by `teacherId` first).

### Bonus — Result review page *(redesigned)*

`#/result?resultId=…` shows one attempt in full: a percentage ring, the game's own
grade word, four stat tiles, a per-question breakdown, a score-over-time chart, and
the missed questions with the correct answers highlighted plus explanations.
Reachable from the student, teacher and admin results tables.

**The ring and its colour follow the game, not a new opinion.** `gradeFor()` mirrors
`get_quiz_rating()` in `Quiz/result Screen/result_screen.gd` exactly:
Failed `< 50`, Passed `50–64`, Good `65–84`, Excellent `85+`. The `PASS_MARK` line on
the chart is therefore 50%, and the four bands map to `--danger`, `--highlight`,
`--brand` and `--ok`. If the game's thresholds ever change, both sides must move.

**The chart needs the attempt history**, which is the one extra read in the app:

```js
// data.js → fetchQuizHistory({ quizId, studentId, viewerUid, isAdmin })
where("quizId", "==", quizId)  +  where("studentId", "==", studentId)   // student / admin
where("quizId", "==", quizId)  +  where("teacherId", "==", viewerUid)
                               +  where("studentId", "==", studentId)   // teacher
```

The viewer decides the filter because **Firestore requires a list query to be
provably inside the rules**: a teacher's query must constrain `teacherId`, even
though a quiz has exactly one owner. Sorted client-side by `submitted_at` rather than
with `orderBy`, which keeps the index at two fields instead of three.

Cost: one read per attempt (~200 B each, because the snapshot lives in
`resultDetails`), on a page that is opened deliberately. Returns `[]` on failure so
the page still renders without its history.

**The attempt number is derived from the history**, not read from
`results.attempt` — `historyIndex + 1`. That works for results recorded before the
game wrote the field, and the game's value is only a fallback. "of N" is the quiz's
`attemptLimit`, or the number of attempts so far when the quiz is unlimited.

Other deliberate choices:

- **No "Try again" button.** The website cannot start a quiz; that lives in the game.
- **Partial credit gets its own state** in the question breakdown (amber, not red), so
  the dots, the "missed" count and the percentage all agree.
- **"Since last attempt" compares against this attempt's own predecessor**, not the
  second-to-last overall — a review opened months later must not claim a jump it
  did not make.
- The chart highlights **the attempt being reviewed**, not the newest one.
- **The "back" link follows provenance, not role.** Each dashboard's Review link
  carries `&from=admin|teacher|student`, and `backLinkFor(session, from)` sends the
  reader back to the tab they actually came from. Role alone is wrong because an
  admin is also a teacher (`Role 1` + `Admin: true`), so role-based inference sent
  admins to the teacher dashboard they were never on. `from` is re-validated
  against the session, so a hand-edited URL cannot walk someone into a page they
  would be bounced out of. No `from` (a deep link or a refresh) falls back to role.
- **Chart text is anchored inward at the edges.** A `text-anchor="middle"` value label on
  the last point spills past the viewBox and gets clipped, so the first point's labels
  are `start`-anchored and the last point's are `end`-anchored. `padTop` is 28 (not 14)
  so a 100% point's value label still clears the top edge. Any new label added inside
  the chart must follow the same rule.
- **In-page navigation must not use `#id` anchors.** This app is hash-routed, so
  `href="#missed"` is read as the route `/missed`, which bounces the reader back to
  their dashboard. "Review mistakes" and the missed question chips are `<button
  data-scroll-to="missed">` elements bound to `scrollIntoView()` instead. Anything
  else that needs to jump down the page must do the same.
- Each missed question is its own bordered panel (`.question-card`), with an `id="q<n>"`
  so the chip for question 2 jumps to question 2 rather than to the section top.
- **The question chips fall back to `is_correct` when a snapshot has no `credit`.**
  Attempts recorded before the game sent partial credit have `is_correct` only; without
  the fallback every chip rendered red, contradicting the "correct" tile above it.
- The header says **`attempt 4`** when the quiz has no limit, and only says
  `attempt 4 of 6` when `attemptLimit` is actually set — the number of attempts so
  far is not a limit and must not be shown as one.

### Phase D — Public Homepage *(done)*
1. `#/` is a public landing page: game logo, description, "How it works", feature
   cards, "Log in" / "Forgot password?" CTAs. Uses the game's own art, copied to
   `public/assets/` (`logo.png` from `logo_game_v2.png`, `hero.png` from
   `FYP_GAME_BACKGROUND.png`).
2. Signed-out home is now `#/` (landing), not `#/login`. Signed-in users visiting
   `#/` are redirected to their dashboard; protected routes bounce signed-out
   visitors to the landing page.
3. `#/login` and `#/forgot-password` remain directly reachable when signed out.

**Landing redesign (game-menu look).** The page now mirrors the game's
`Main_Menu`: the art that used to sit in a framed panel on the right is a
**full-bleed background** (`body.is-landing::before`, `hero.png`, `blur(4px)
brightness(.85)`), with a second fixed layer darkening the left where the copy
lives and clearing towards the right so the art stays visible — the game's own
menu shows the art crisply behind its buttons. Below 900 px there is no "right
side" to keep clear, so the scrim goes vertical instead.

- **Palette is scoped to `.landing`**: `--brand: #d9a441` (the game's gold),
  `--brand-dark: #b5822c`, `--brand-ink: #2b1a06`, `--line: #6b4a22`. The
  dashboards keep their teal `--brand`. Buttons copy the game's menu button: gold
  face, **2 px** `#7b4e22` border, a hard 3 px bottom edge that collapses on
  press. The game uses white text with a dark outline; the web uses dark ink
  instead because white on gold fails contrast.
- **`Tengoku.ttf`** (21 KB, copied from the game's `src/Local/Font/`) is
  self-hosted via `@font-face` and applied to headings and buttons **only** —
  body copy stays in the system stack, since a pixel face at 15 px is hard to
  read.
- The hero is a single left-aligned column (max 520 px) with the two CTAs
  stacked, matching the game's left-hand button stack; the header turns
  translucent (`rgba(16,23,36,.7)` + `backdrop-filter`) only on the landing so
  the art runs behind it.
- `mount()` adds `is-landing` to `<body>` and returns a cleanup that removes it,
  so the background disappears as soon as the router mounts another view.
- Not done (asked for, deliberately deferred): the game's two big
  Story/Quiz pixel-art cards. `QUIZ_BUTTON.png` is a 3-frame sprite sheet and
  `setting_menu.png` is a baked mock with text in it, so that tier needs new art.


### Phase E — Admin + invite-only teacher signup *(in progress)*

Decisions taken: **invite-only** teacher onboarding, invites **optionally
email-locked**, the admin flag on the **existing** teacher account, rules in the
repo with **emulator tests before deploying**, and **verified email required**
before an invite can be redeemed.

E3 ships `#/admin` as a read-only dashboard with six tabs:

| Tab | Content | Source |
|---|---|---|
| Overview | 10 stat tiles + a "data health" list (accounts needing repair, results pointing at deleted quizzes, untitled quizzes, empty quizzes, quizzes whose teacher no longer exists) | all four collections |
| Users | every account: username, email, role + admin badge, classes joined, attempts, last attempt; client-side search | `users` + `results` |
| Needs attention | accounts with `Role` 2/missing, or an empty username/email, with the exact reason | `users` + `results` |
| Invites | create / copy link / reset / delete (the E2 tooling) | `invites` |
| Quizzes | every quiz with teacher name, question count, attempt count, jump-to-results, edit link | `quizzes` + counts |
| Results | every attempt with student, quiz, teacher, score, date, review link; filter by quiz | `results` + `quizzes` + `users` |

Cost note: the admin page loads **all** users, quizzes and results plus one
count query per quiz. That is fine at class scale but is the heaviest page in the
app — keep it in mind if the data set grows a lot.


| Step | Scope | Status |
|---|---|---|
| **E0** | `firestore.rules` in the repo + `firestore` block in `firebase.json`; legacy snapshot kept | ✅ done |
| **E1** | Rules hardening (`Role`/`Admin` locked on self-writes, invite-gated `Role 1` create, `isAdmin()`), `invites` collection, 47-test emulator suite, `Admin: true` bootstrap docs | ✅ written + tested, **not deployed** |
| **E2** | `#/signup?invite=CODE` teacher signup (atomic batch, verified email) + admin invite creation | ✅ done, verified live by you |
| **E3** | `#/admin` read-only: overview, users, pending, invites, all quizzes, all results | ✅ done (not deployed yet) |
| **E4** | Admin writes: edit username, set role, toggle `Admin`, approve pending, delete quizzes/results | ✅ done (not deployed yet) |
| **E5** | Polish: pending-account self-repair, invite provenance, CSV export, editor owner banner | ✅ done (not deployed yet) |

### E4 — what an admin can now write

| Action | Where | Notes |
|---|---|---|
| Edit username, role, `Admin` flag | Users → **Edit** (inline row) | `Role` is locked for non-admins by rules; admin writes bypass that by design |
| Approve / demote quickly | Needs attention → **Make teacher** / **Make student** | Grants teacher access **without** an invite — an explicit trusted action |
| Delete a quiz | Quizzes → **Delete** | Questions deleted first; results survive and show “Unknown quiz” |
| Delete a result | Results → **Delete** | For clearing test attempts |

Deliberate limits (not bugs):

- **The login email and password cannot be changed by an admin** — those live in
  Firebase Auth, which a Spark client cannot administer. Only the Firestore
  `Email` mirror is editable.
- **No “delete account”.** Removing `users/{uid}` would leave a signed-in user
  with no profile (permanently “pending”) while the Auth account still exists and
  still blocks re-registration with that address. Repair is the intended action.
- **Self-demotion is guarded**: unchecking your own `Admin` asks for confirmation,
  then routes you home because the admin page is no longer permitted.
- An approved teacher has no `TeacherCode` until the game generates one; the web
  dashboard does not create join codes.

### E4b — a role change reconciles the fields that role implies

`updateDoc` is a **PATCH**, so changing `Role` alone used to leave behind the
fields the old role owned. Two of those mattered:

| Leftover | What it caused |
|---|---|
| `TeacherID` on a promoted student | They stayed on their old teachers' rosters forever — `fetchRoster()` is `TeacherID array-contains` with no Role filter — so staff appeared as students, with a "Remove" button. |
| `TeacherCode` + `joinCodes/{code}` on a demoted teacher | **Students could still join them.** The join path reads `joinCodes/{code}` and never re-checks the owner's role, so a demoted teacher kept recruiting a class. |

`updateUserProfile(uid, changes, { current })` now reconciles on the transition
(never on a plain rename):

- Entering staff (`Role` becomes 1, or `Admin` is granted) → `TeacherID` and
  `FormerTeachers` are cleared.
- Leaving `Role 1` while a `TeacherCode` exists → `joinCodes/{code}` is **deleted
  first**, then `TeacherCode` is cleared. Deleting first means a refusal leaves
  the account untouched instead of half-demoted.
- `fetchRoster()` drops `Role 1`, `Role 2` and `Admin: true` profiles, so promoted
  accounts disappear from rosters immediately (no migration needed). Profiles with
  a *missing* Role are kept visible — a broken profile should still be
  discoverable, which is how `Needs attention` finds it.

Rules: `joinCodes` gained `allow delete: if isAdmin();` — the code document is
owned by the person being demoted, so without it an admin could not retire it.
98 emulator tests, two of them covering exactly that.

**Admin is a flag, not a role.** Ticking `Admin` in the editor now also forces
`Role` to 1 and disables the role select, because `joinCodes` create requires
`Role == 1`: an admin on Role 0 could open admin pages but hit
`permission-denied` on the first "Generate code". The confirmation says so.

### Fixes applied after the first live test of E2–E4
1. **Admins could not edit other teachers’ quizzes.** `quiz-editor.js` refused any
   quiz whose `teacherId` was not the current user. It now allows the edit when
   `session.isAdmin`, and the router lets an admin into teacher-only routes
   (`adminMayEnter: true` on `/teacher` and `/quiz-editor`) even if their own
   `Role` is not 1. Rules already permitted it (`allow write: if isAdmin()`).
2. **“Back to dashboard” from a result review went to the teacher dashboard for an
   admin.** `result-review.js` hard-coded `session.role === 1 ? "#/teacher" : …`;
   it now uses `homeRoute()`, so admins return to `#/admin`.
3. **A deleted quiz was indistinguishable from a quiz with a blank name** — both
   rendered as “(untitled)”. Admin, teacher and student result tables now show
   **“Deleted quiz”** (muted) when the quiz document is missing, and “(untitled)”
   only when the document exists with an empty `name`.

### E5 — polish
1. **Pending accounts can now repair themselves** (`#/pending`). The page derives
   what is missing from the profile and offers the matching action:
   | Profile state | What the page does |
   |---|---|
   | no `users/{uid}` at all | “Finish creating your account” form → creates a `Role: 0` profile (rules allow self-create of Role 0) |
   | exists, blank `Username` | “Add your username” form → self-update (Role/Admin stay locked by rules) |
   | `Role` 2 or missing | “Account pending” notice only — an admin must choose the role |
   | role set + username present | “Your account is ready” |
   The email field is read-only: Firebase Auth email/password cannot be changed here.
2. **Invite provenance** — the Invites table now shows when each code was
   created and, for used codes, **who redeemed it** (username resolved from the
   users map) next to the timestamp. `REVIEW`-style guesswork is gone.
3. **CSV export of results** (admin → Results → **Export CSV**). Exports the
   currently filtered view: `student, quiz, teacher, score, total, percent,
   submitted_iso, result_id`, RFC-4180 quoted. Missing quizzes export as
   “Deleted quiz”; results without `total` leave the numeric columns empty.
4. **Quiz editor says whose quiz you're editing** — when an admin opens another
   teacher's quiz the status line reads “Editing a quiz owned by another teacher
   (admin access)” instead of pretending it is theirs.

### Fixes after the second live test (phantom profiles)

The admin deleted a user's **whole** `users/{uid}` document and then created a
replacement **by hand with an auto-id**. That combination exposed three things:

1. **“Fix” did nothing on the Needs attention tab** — the tab passed the click
   through but only the Users table rendered the inline editor. The pending table
   now renders it too.
2. **A hand-made document with an auto-id is a phantom.** Firebase Auth uids are
   **28** characters; Firestore auto-ids are **20**, so `users/{autoId}` is never
   read by any login. Admin now:
   - flags such documents in the Users table (`not an account ID` badge),
   - lists them under Needs attention (`Document ID is not an account UID`),
   - counts them in Overview → Data health,
   - warns inside the editor, and offers **Delete profile** for cleanup.
3. **Deleting the whole document hides the account from Admin entirely** — this is
   inherent: Firestore cannot list documents that do not exist, and only the
   Admin SDK (Blaze) can enumerate Auth users. So:
   - to test **admin repair**, blank a field (`Username`) on the existing doc;
   - to test **self-repair**, delete the doc and sign in as that user — the
     pending screen creates it at the correct uid.

`deleteUserProfile()` removes only the Firestore document; the login still works
and the person can rebuild their profile. Deleting your own profile from the
admin UI is refused.

### Fixes after the teacher-signup test (registered as student, username asked twice)

The verification email's `continueUrl` is the site origin, so clicking it opens a
**fresh page** with no invite in the URL. That page ran `homeRoute()` → role null →
`#/pending`, and the pending screen's "create profile" form writes **`Role: 0`** —
so invited teachers were saved as students, and the invite was never redeemed.
A fresh page also loses module state, which is why the username was asked again.

What changed:

1. **Signup is remembered across page loads.** `views/signup.js` stores
   `{ code, username, email, at }` in `localStorage` under
   `com.pendingTeacherSignup` (3-hour TTL) when the form is submitted.
2. **`#/pending` refuses to hijack an in-progress teacher signup.** If a pending
   signup exists and the user has no profile, the page redirects to
   `#/signup?invite=<code>` instead of offering the student profile form. Once a
   profile exists, the stored signup is cleared.
3. **`#/signup` recovers the invite** from that stored signup when the URL has no
   `invite` parameter, so the user sees **“Finish setting up”** (a single
   *Complete signup* button) rather than a second username prompt.
4. **The chosen username survives** the `onAuthStateChanged` re-mount: `resetFlow()`
   now keeps `username`/`email` when only the uid changed.
5. **Fresh `email_verified` claim before redeeming.** `completeSignup()` calls
   `user.reload()` + `getIdToken(true)` first; the token minted at signup still
   says `email_verified: false`, and the rules check that claim. A not-yet-verified
   account is sent back to the verify panel instead of failing with a confusing
   permission error.

Verified with simulated sessions: a pending teacher signup lands on
`#/signup?invite=…` → “Finish setting up” with **no** username field; an ordinary
student with no profile still gets “Finish creating your account”. Storage TTL
expiry and clearing both work.






Teacher signup flow (E2) in order: check invite → validate form → create the
Auth account → `sendEmailVerification()` → "I've verified" (`reload()` +
`getIdToken(true)`) → **one batch**: create `users/{uid}` with `Role 1` +
`InviteCode` and bind `invites/{code}.usedBy` → land on `#/teacher`.

Signup state lives in a module-scoped `flow` object (`views/signup.js`) because
creating the Auth account fires `onAuthStateChanged`, which re-mounts the view.
A re-mount resumes the current step instead of wiping the form; a change of
`uid` restarts the flow.

Consequences to keep in mind:

- **Temp gap after E1 deploys:** teacher creation needs the web signup page, so
  until E2 ships, only the Console can make a teacher. The Godot "teacher
  checkbox" is already hidden and will be rejected by rules anyway.
- A **burned invite** (bound, then abandoned) is recoverable only by an admin
  resetting `usedBy` in the E4 UI.
- Verification emails use Firebase's own action page (same
  `EMAIL_TEMPLATE_UPDATE_NOT_ALLOWED` lock as password reset) and forward back via
  `continueUrl`.


### Phase F — Story progress *(planned — blocked on the game writing data)*

Nothing writes story progress today. `MissionManager` in the game keeps
`chapter_index` / `mission_index` / `mission_progress` in memory and even has
`get_save_data()` / `load_save_data()`, but **no caller** — not to a file, not to
Firestore. So the website has literally nothing to show yet; this phase is the
plan for when that changes.

**Why it cannot reuse `users/{uid}`.** The tempting place for progress is a
`progress` map on the student's own profile document (no new collection, and the
game's `pull_userdata` already reads that doc). It is a trap: `user_data_update()`
in `FirebaseManager.gd` does `get_doc(uid, true)` (**cache-first**) and then
`users_col.update(user_doc)` — a PATCH of *every* field it just read. Joining a
class (`Join_class`) and changing a username both go through that path, so a
progress map living there would be silently reverted to whatever the cached
document said. Progress gets its own document.

**Collection: `progress/{uid}`** (document id = the student's uid, so the game can
read it at login without knowing any generated id, and there is never more than
one doc per student).

| Field | Type | Notes |
|---|---|---|
| `chapterId` | string | `chapter_1` — from `Chapter.id` |
| `chapterIndex` | int | 0-based position in `MissionManager.chapters` |
| `chapterTitle` | string | `Warisan Negara Bangsa` — the web cannot read `.tres`, so titles travel with the write |
| `chapterCount` | int | `MissionManager.chapters.size()` |
| `missionId` | string | `c1_m2` |
| `missionIndex` | int | 0-based position inside the chapter |
| `missionCount` | int | missions in the current chapter |
| `missionTitle` | string | `Investigate the well` |
| `objective` | string | `Mission.objective_text` (no counters — the web formats them) |
| `objectiveHave` | int | `mission_progress` |
| `objectiveNeed` | int | `Mission.required_amount` |
| `missionsDone` | int | completed missions across all chapters |
| `missionsTotal` | int | `sum(chapter.missions.size())` |
| `percent` | int | 0–100, computed by the game — lets the web draw a bar without knowing the story tree |
| `completedAt` | timestamp? | only when the last mission ends |
| `updated_at` | timestamp | **`ServerTimestampTransform`**, never a string (the addon writes ISO without `Z` and Firestore rejects it) |

Deliberately flat: `Utilities.array2fields` cannot handle arrays nested inside
arrays, and dictionary keys named `seconds` / `nanoseconds` are misread as
timestamps. Any future `chaptersDone: []` array must stay an array of **strings**.

**Game side (the user writes this; not my file).**

1. `FirebaseManager.get_progress()` → `Firestore.collection("progress").get_doc(uid)`;
   call it from `pull_userdata()` after `parse_data()`, then
   `MissionManager.load_save_data(...)` so a fresh install resumes.
2. `FirebaseManager.save_progress(data)` → upsert on doc id `uid` + stamp
   `updated_at`, mirroring `add_result()`'s transform pattern.
3. `MissionManager` gains `signal progress_changed`; emit it from `_complete()`,
   from `reset()`, and (debounced ~5 s) from `report_progress()`. A connector in
   `game_ui.gd` (which already listens to `mission_updated`) calls
   `save_progress(MissionManager.get_save_data() + titles)` — `MissionManager`
   itself stays Firebase-free.
4. `reset()` should delete the document rather than write zeros, so "no progress"
   and "progress zeroed" stay distinguishable.

**Web side — deferred until the game actually writes progress.** The card and the
teacher tab are specified here so the game work has a target, but nothing will be
built (and no rules deployed) until real documents exist to test against. Building
it now would mean shipping UI that can only ever render its empty state, and rules
that no emulator test can exercise against real data.

When it is built:

1. `fetchProgress(uid)` / `fetchProgressForClass(uids)` in `data.js`; `null` when
   the document is missing.
2. Student **Overview**: a "Story progress" card with three states — **no data**
   ("Play the story in the game — your progress appears here"), **in progress**
   (chapter title, `Chapter 1 of 3 · Mission 2 of 3`, the current objective with
   its `have/need`, and a `percent` bar), **complete** (badge + date).
3. Teacher: a **fourth tab, `Story`** (not a roster column — decided). It lists the
   class with column, mission and last update, sorted by percent, and is fetched
   **lazily on first open** so the roster's own reads stay untouched: the class
   uids come from the roster already in memory, then
   `progress` where `documentId() in [chunk of 30]` (chunked, 1–2 queries for a
   normal class instead of one read per student). Empty state: "No one has played
   the story yet."
4. Rules:

```
match /progress/{uid} {
  allow read: if isSelf(uid);
  allow read: if isAdmin();
  allow read: if signedIn()
              && exists(userPath(uid))
              && request.auth.uid in get(userPath(uid)).data.get('TeacherID', []);
  allow create, update: if isSelf(uid) && validProgress();
  allow delete: if isSelf(uid) || isAdmin();
}
```

`validProgress()` = known keys only, all indices/percent integers in range, all
strings ≤ 64 chars, `updated_at == request.time`. Emulator tests alongside the
existing 96.

Billing note: the teacher rule does a `get()` on the student's profile for every
progress document it evaluates, so opening the Story tab for a class of 30 costs
~2 queries + 30 extra reads, not 30 free documents. A student who has left the
class (`FormerTeachers`, not `TeacherID`) is not readable — the tab shows them as
"no data", exactly like the results table already does.

**Previewing it before the game writes.** Add a document by hand in the Firebase
Console — `progress/{your uid}` with the fields above — reload the student
dashboard, then delete it. That is the only honest way to see the populated card
until Phase F2 lands; the browser probes use stub data and prove nothing about
real rules.

---

## 8. Architecture Decisions (do NOT relitigate)

- **No custom claims.** Role is read from `users/{uid}.Role`. Custom claims would
  require Admin SDK / Cloud Functions, which are not available on Spark.
- **No schema changes.** The current schema was designed for the game and works
  for the web dashboard. Do not suggest new collections (e.g. `classrooms`).
- **No backend.** All Firestore/Auth calls happen from the browser using the
  modular JS SDK. Security is enforced by rules, not a server.
- **Single Page Application** with client-side routing. `firebase.json` has a
  rewrite rule: `"source": "**", "destination": "/index.html"`.
- **Vanilla JS, no framework** (no React/Vue/Svelte). Use ES modules and the
  full gstatic URLs for Firebase imports.
- **`Result: []` array on student user docs is deprecated.** Don't read or write it.

---

## 9. Known Data Quirks

- One quiz has `name: ""` — display as "(untitled)" or filter out.
- Some `users` docs may have `Result: []` still present — ignore the field.
- Legacy/test `results` may lack `total` — show the raw score instead of `score/total`.
- A result can outlive its quiz (quiz deleted) — show "Unknown quiz".
- Timestamps are real Firestore `Timestamp` objects on the web side; call
  `.toDate()` to get a JS Date, or `.toMillis()` for epoch ms.

---

## 10. File Layout (current)
```
web-dashboard/
├── firebase.json          # hosting (SPA rewrite + cache headers) + firestore rules + emulators
├── .firebaserc            # links to the Firebase project
├── PROJECT_CONTEXT.md     # this file
├── firestore.rules        # SINGLE SOURCE OF TRUTH for security rules
├── rules/
│   └── legacy-firestore.rules   # pre-Phase-E snapshot (rollback target)
├── tests/
│   ├── package.json       # dev-only: @firebase/rules-unit-testing
│   └── rules.test.mjs     # 98 security-rules tests (emulator)
└── public/
    ├── index.html         # SPA shell (topbar + #app mount point)
    ├── styles.css         # one dark theme; palette + tokens live in :root
    ├── firebase.js        # initializeApp + exports auth, db
    ├── session.js         # auth state, users/{uid} profile, Role, homeRoute()/ownDashboardRoute()
    ├── router.js          # hash router + route guards + reset-link detection
    ├── data.js            # Firestore reads/writes for the dashboards
    ├── html.js            # escapeHtml() helper for template strings
    ├── csv.js             # csvField / csvDocument / downloadText (admin + per-account export)
    ├── tabs.js            # remembers the active tab + keeps the URL in step (sessionStorage)
    ├── tables.js          # sort / filter / pager helpers shared by both result tables
    ├── main.js            # boot: initSession → startRouter → logout button
    ├── assets/
    │   ├── logo.png       # copied from the game's logo_game_v2.png
    │   ├── hero.png       # copied from FYP_GAME_BACKGROUND.png (full-bleed landing art)
    │   └── Tengoku.ttf    # the game's menu font, landing headings/buttons only
    └── views/
        ├── landing.js         # public homepage (Phase D)
        ├── login.js
        ├── forgot-password.js
        ├── reset-password.js
        ├── signup.js          # teacher signup via invite (Phase E2)
        ├── admin.js           # admin: invites now, more in E3/E4
        ├── teacher-dashboard.js   # roster, quizzes, results (Phase C)
        ├── quiz-editor.js         # create/edit/delete quiz + questions
        ├── result-review.js       # missed questions + correct answers
        ├── student-dashboard.js   # results, quizzes, join class (Phase B, tabbed)
        ├── settings.js            # own profile: username, password, verify, CSV export
        └── pending.js             # Role 2 / missing Role
```

**Routing (hash-based):** `#/` (landing, public **and readable while signed
in** — see below), `#/login`, `#/forgot-password`,
`#/reset-password?oobCode=…`, `#/signup?invite=CODE` (public but
`alwaysAccessible` — the flow signs the user in halfway through), `#/admin`
(admin-only: `session.isAdmin`, i.e. `Admin: true`), `#/teacher` (accepts
`?quiz=<id>` to pre-filter results), `#/quiz-editor` (`?quizId=<id>` to edit,
none to create), `#/result?resultId=…`, `#/settings`, `#/student`, `#/pending`.
Each view module exports `mount(root, ctx)` and may return a cleanup function.
Guards live in
[`router.js`](public/router.js): signed-out → `#/` (landing) via `homeRoute()`,
wrong Role → that user's `homeRoute()`, unknown path → `homeRoute()`. `#/result`
and `#/settings` are open to any signed-in user because the Firestore rules
already decide what that user may read.

`homeRoute()` checks `session.isAdmin` **before** the Role branches, so an admin
lands on `#/admin` and reaches their own dashboard from the "Go to my teacher
dashboard" button there. The topbar shows an **Admin** link only when
`session.isAdmin`; the `/admin` route is guarded independently, so hiding the
link is cosmetic, not the security boundary.

### Landing page is readable by everyone (`allowSignedIn`)

The generic guard redirects a signed-in user away from any `public` route —
correct for `#/login` and `#/forgot-password`, wrong for the brand link. So `#/`
is marked `public: true, allowSignedIn: true`, and the guard skips the redirect
when that flag is set. Consequences:

- The **brand** (top-left) always reaches the landing page, signed in or not.
- Entering the bare URL (`web.app/`, no hash) is **unchanged**: `startRouter()`
  still sends a signed-in user to `homeRoute()`, so they skip the marketing page.
- `#/login` still bounces a signed-in user to their dashboard.

**`homeRoute()` vs `ownDashboardRoute()`.** `homeRoute()` answers "where does
this account belong" (an admin belongs in `/admin`). The topbar **Dashboard**
button and the landing CTA need "where is *my* dashboard", so
`ownDashboardRoute()` ignores the admin flag: admin+teacher → `#/teacher`,
admin+student → `#/student`, pending/no role → `#/pending`. The button is
labelled **Finish setup** for the pending case. Both the landing page and
`#/pending`'s "account is ready" link use it — that link previously pointed at
`#/` and only worked by bouncing off the redirect.

### Account settings (`#/settings`)

Every signed-in account — including pending ones — gets its own settings page.
The topbar username is the link (`#who` → `#/settings`), which costs no header
width. Accounts with **no** `users/{uid}` document are sent to `#/pending`, which
already owns "create/repair your profile"; settings never renders a half-empty
form.

| Section | What it does | Notes |
|---|---|---|
| Summary | username, email + Verified/Not verified, role + Admin, member since, last sign-in, shortened uid with **Copy** | `lastSignInTime` comes from `user.metadata`, not Firestore |
| Change username | `updateOwnUsername()` | reuses `validate.js`, so it matches signup and the rules exactly |
| Change password | `changePassword()` in `session.js` | **requires the current password**: `reauthenticateWithCredential` then `updatePassword`. Firebase rejects stale sessions with `auth/requires-recent-login`, and re-auth stops an unattended tab from locking the owner out. Client-side floor is **8 characters** (Firebase's own floor is 6). |
| Verify email | `sendEmailVerification()` + "I've verified" → `refreshVerifiedState()` | Only shown while `user.emailVerified` is false. The resend button holds for 30 s because Firebase throttles. `getIdToken(true)` is mandatory — the rules read the `email_verified` **claim**. |
| Your data | **Download my results (CSV)** | students export their own results, teachers their class's; hidden for pending accounts. Columns: quiz, score, total, percent, missed, submitted_iso, result_id |

**Re-render rules.** Success messages use `setFlash()` + `notifySessionChange()`
(`session.js`), never a manual DOM write: the session change re-renders the route,
so anything written into the old DOM would be invisible. Failures stay inline
because nothing re-renders on the error path.

**`public/csv.js`** now owns `csvField`, `csvDocument` and `downloadText`, shared
by the admin export and the per-account export, so quoting cannot drift. The
student/admin exports differ only in columns.

**Not in scope (deliberate):** changing the login email (needs a link to the new
address plus keeping `users/{uid}.Email` in sync), self-service account deletion
(Admin SDK only), 2FA and "sign out of all devices" (Blaze / Admin SDK). Still
open: `Email` on `users/{uid}` is **self-writable to any string** — nothing checks
it against the login email, so a user could display a different address in the
admin tables. Tighten it (`Email` may only be written when it equals
`request.auth.token.email`, compared lowercased) at the same time as email
change.

### Reordering, and why results carry a snapshot

A result has to answer "which questions did they miss?" long after the quiz may
have changed. Positions cannot do that: `order` is rewritten as `index + 1` on
every editor save, so moving, deleting or inserting a question renumbers
everything after it.

So the game now stores a **snapshot** of the attempt at submit time:

```json
"answers": [{
  "id": "qid_A", "order": 1, "text": "Who founded Melaka?",
  "options": [{"id": "o1", "text": "Parameswara"}],
  "correct": ["o1"], "picked": ["o2"], "points": 1,
  "is_correct": false, "credit": 0,
  "explanation": "…only stored for misses…"
}]
```

| Field | Identity | Written by |
|---|---|---|
| `answers` (snapshot) | **the question text and options themselves** | game, current build |
| `wrongAnswer: [2]` | position — drifts on reorder | game, legacy |
| `wrongIds` | document id — planned, **not used** | — |

`data.js` owns the reading side: `fetchResultDetail()` (the sibling document),
`resultAnswerSnapshot()` (legacy inline), `answerIsWrong()` and
`missedQuestionNumbers()`. The last one prefers a snapshot and falls back to
`wrongAnswer`, so every consumer gets the right answer without knowing the shape:

- `result-review.js` renders missed questions **straight from the snapshot** — it
  no longer needs the quiz, which means **reviews survive quiz deletion**.
- `student-dashboard.js` (Missed column) and `settings.js` (CSV `missed`) use
  `missedQuestionNumbers()`. Note they only see a snapshot when one was stored on
  the result itself, because fetching a detail document per row would cost one
  read each; they fall back to `wrongAnswer` otherwise.

Only two row shapes exist in practice: snapshot (new) and `wrongAnswer` (old). The
snapshot check requires `text` or `options` on an entry, so a stray old-shaped
`answers` array can never be mistaken for one.

**Editor guard.** The teacher dashboard passes `&attempts=N` on its Edit links.When `attempts > 0`, moving or removing a question confirms first — attempts made
before the snapshot build still identify questions by position. Text edits are not
guarded: the question keeps its document id.

**Costs to keep in mind:** list views stay small because the snapshot lives in
`resultDetails/{resultId}`. Only the review page pays for it — one extra read.

### Theme

One dark theme for every page. The palette lives in the `:root` block at the top of
[`styles.css`](public/styles.css) — change those values and the whole site follows.
Nothing below the token block hardcodes a colour, apart from a white plate behind
`.brand-icon` (the logo artwork itself is dark and would vanish on the dark bar).

| Token group | Tokens |
|---|---|
| surfaces | `--bg`, `--bg-top`, `--surface`, `--surface-alt`, `--tint`, `--field`, `--line` |
| text | `--ink`, `--muted` |
| accents | `--brand` (teal, primary), `--brand-dark`, `--brand-ink`, `--highlight` (amber) |
| state | `--danger`, `--danger-bg`, `--danger-line`, `--ok`, `--ok-bg`, `--ok-line`, `--warn-bg` |
| shape | `--radius`, `--r`, `--shadow`, `--font` |

Legacy names (`--text`, `--border`, `--accent`, `--accent-dark`, `--danger-text`,
`--ok-text`) are still defined as aliases so older rules keep resolving — but
`--accent` now means **teal**, not the old blue. Prefer `--brand` in new rules.

Layout notes that are easy to get wrong:

- **`.app` is a grid.** Every direct child gets `grid-column: 1 / -1`; only
  `.card-code` (span 4) and `.card-quizzes` (span 8) break out at ≥900 px. A new
  card without that default rule renders one column wide.
- **`.app > *` must stay the default.** Removing it collapses login, signup,
  settings and admin cards to 1/12 of the viewport.
- **`.stat-tiles`** (teacher summary) and **`.meta`** (label/value lists, settings)
  are deliberately different classes — `.meta` used to be shared and the stat-tile
  rules mangled it.
- **A table cell must not become a flex container.** `display: flex` on a `td`
  takes it out of column sizing and its neighbours overlap it. Desktop actions are
  inline buttons; only the ≤640 px stacked layout uses flex.
- **Phone tables** stack into cards and take their labels from `data-l` attributes
  emitted by the view templates, so no CSS rule knows a column order. A table cell
  without `data-l` simply shows no label.

### Teacher dashboard sections

`#/teacher` is one route with three tabs, because the page used to bury the roster
under a long results table:

| Tab | Contents |
|---|---|
| **Overview** | stat tiles, class code (compact strip), My quizzes |
| **Results** | quiz filter, student search, sortable columns, 25 per page |
| **Roster** | students, with Remove |

**Results sorting.** Clicking **Score** or **Submitted** sorts, clicking again flips
the direction; arrows show the active column. Rules worth knowing:

- **Score sorts by percentage** (`score / total`), not raw marks — 3/5 outranks 7/10,
  which a plain `score` sort gets backwards.
- Results with **no `total`** (legacy rows) cannot be ranked, so they always sit
  last in either direction.
- Equal scores fall back to newest first.
- Phones hide the table header, so the same sort is offered as a **dropdown** in the
  filter row (`.sort-wide-hidden`). One state, two controls.

Pagination is 25 per page with `Showing 1–25 of 60`; it only appears when there is
more than a page. Changing the quiz filter, the search or the sort resets to page 1.
The search box re-renders the page, so the input is re-focused and the caret restored
to the end.

**Admin deep links** work the same way: `#/admin?quiz=<id>` opens the Results tab
filtered to that quiz.

### Student dashboard sections

`#/student` uses the same shell as the other two dashboards:

| Tab | Contents |
|---|---|
| **Overview** | stat tiles (classes, quizzes, attempts, average, best), join-a-class form, your classes with Leave |
| **Quizzes** | **Official** and **From your classes** groups, taken/not-taken + best score, and a **Results** action |
| **Results** | filter by quiz, sort by Score % or Submitted, 25 per page |

- The **Results** action only appears on quizzes the student has attempts for —
  otherwise `?quiz=<id>` would land on an empty filtered table.
- The quiz filter's options are built from **the quizzes list plus every quiz a
  result points at**, so a quiz from a class the student left (or a deleted one)
  is still selectable and the dropdown always agrees with `?quiz=`. An id that
  exists nowhere shows as "(unknown quiz)" instead of silently reading "All quizzes".
- `?quiz=<id>` opens **Results** filtered — the URL the game would open later.
- Empty states are explicit: never joined a class, joined but the teacher published
  nothing (**hidden** quizzes are filtered out, so "no quizzes yet" would otherwise
  lie), and no results yet ("play a quiz in the game").
- Average and best only count attempts that have a `total`; legacy rows are not
  counted as zero.
- Joining a class re-loads, and the success message survives the re-render because it
  lives in `state.joinOk`.

**Shared table helpers.** `sortResults`, `filterResultsByStudent`, `pagerHtml`,
`sortHeader` and `sortOptionsHtml` live in [`tables.js`](public/tables.js) and are used
by both dashboards, so the two result tables cannot drift apart.

### Official quizzes

Some quizzes are playable by **every** student, not just classes that joined their
owner — in the game these are the hardcoded chapter cards in `quiz_menu.tscn`
(`quiz_ID = "b868a1743200748a6386"` for Chapter 1; Chapters 2–4 are locked
placeholders with no id yet).

They are marked on the quiz document:

```json
{ "name": "CHAPTER 1 : Warisan Negara Bangsa", "teacherId": "…", "official": true, "officialOrder": 1 }
```

- **Only an admin may set it.** The rules reject `official`/`officialOrder` on a
  teacher's own create/update, so nobody can promote their own quiz.
- `officialOrder` is optional; ordering falls back to name. It exists because
  "Chapter 2 Quiz" sorts before "CHAPTER 1…" alphabetically.
- `visible` is still respected — unchecking it is the kill switch.
- Results still carry the quiz's `teacherId`, so whoever owns the official quiz
  sees those attempts in their dashboard. Class teachers do not.

**Student page:** the Quizzes tab shows two groups — **Official** first, then **From
your classes**. Official quizzes are fetched with
`where("official", "==", true)` (`fetchOfficialQuizzes()`), independent of
enrollment, and are merged into the list used for result names and the quiz filter
so an official attempt never shows as "Deleted quiz".

**Admin page:** the Quizzes tab tags official rows and offers **Mark official /
Unmark official** (`setQuizOfficial()`, admin-only by rules). It leaves `updated_at`
untouched so the teacher's "last updated" does not jump.

**Game follow-up (not done):** `quiz_menu` could stop hardcoding ids and load
`where("official","==",true)` instead, which removes a scene edit per chapter.

### Admin uses the same navigation

`#/admin` was a header card with six pill tabs that wrapped onto two lines. It now
uses the identical `.page-with-nav` shape: sidebar from 900 px, scrollable tab row
below that (six items would otherwise take three rows on a phone — the row scrolls
with `flex-wrap: nowrap; overflow-x: auto`).

- Each section owns its `<h1>`; "Signed in as … · administrator" moved into Overview.
- Tabs carry **count chips** (Users, Needs attention, active Invites, Quizzes,
  Results), re-rendered by `renderTabs()` — the click handler is delegated on the nav,
  so rebuilding its `innerHTML` needs no re-binding.
- The "Go to my teacher dashboard" button was removed: the topbar **Dashboard**
  button already goes to `ownDashboardRoute()`.

- Tab state is remembered per page by [`tabs.js`](public/tabs.js), so returning from
  a review or a quiz editor lands on the same tab. `?tab=` still overrides.
- **`?quiz=<id>` opens the Results tab filtered** — that is how the "Results" button
  on a quiz row deep-links.
- **Tabs on phones, sidebar on desktop.** One markup: `.page-with-nav` is a single
  column below 900 px (tabs wrap into a row) and `190px + 1fr` above it, with
  `.tabs-nav` switched to a vertical sticky column. No JS, no drawer, no focus trap.
- The class code is a **compact strip** (`.code-row`: code left, buttons right)
  rather than a side-by-side card — at 1200 px the old 4/8 split left the quiz table
  ~460 px wide and the names wrapped four lines deep.

`bodyHtml()` renders exactly one tab at a time; `renderPage()` re-renders the whole
page and re-binds, which is also how admin works.

**Tab memory.** [`tabs.js`](public/tabs.js) stores the active tab per page in
`sessionStorage` (`com.tab.admin`, `com.tab.teacher`). Returning from a result review
— or refreshing — lands back on the tab you were on instead of the first one. A
`?tab=` parameter still wins when present.

**The URL follows the tab (`syncPageUrl`).** Every page that has tabs writes the tab
it is actually showing back into the hash with `history.replaceState`, so
`#/student` becomes `#/student?tab=quizzes` after a click and a refresh can no longer
resurrect a stale `?quiz=` filter. `replaceState` (not `location.hash = …`) is
deliberate: assigning the hash fires `hashchange` and the router would re-mount the
view, losing state and re-fetching. Rules:

- Deep links still work: `#/student?quiz=<id>` mounts on Results with that filter, and
  the URL is immediately normalised to `?tab=results&quiz=<id>`.
- Leaving Results for another tab drops `quiz` from the URL (the in-page filter value
  is kept, so coming back to Results re-adds it — the URL always describes the screen).
- Admin does the same with `?tab=`; its results filter is dropped on other tabs.

Styles are otherwise plain; the "Chronicles of Malaya" historical palette is just a
new set of token values when it is decided.

---

## 11. How to Talk to Me (the AI)

- Assume I am **not** an expert — explain SDK calls the first time.
- **Do not** suggest npm packages for Firebase — use gstatic URL imports.
- **Do not** suggest a build step or bundler unless I explicitly ask.
- **Do not** suggest Cloud Functions or Admin SDK — Spark plan.
- When giving code, use **modular v9+ syntax**:
  ```javascript
  import { getDoc, doc } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";
  ```
- If a query needs a **composite index**, tell me explicitly — Firestore will
  show a link in the console error to create it in one click.
- Prefer showing the **whole updated file** over a diff when the file is small.
- If something would require a Godot-side change, say so up front — I want to
  keep the game untouched.
