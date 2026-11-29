# Project Context: Godot Game + Firebase Web Dashboard

Condensed quick-reference (was 1,686 lines / 92 KB).
Full original archived at `~/.copilot/session-state/6a7cbfd9-6e05-4094-a5b1-60cc6bc1a299/files/PROJECT_CONTEXT.full.md`
and in git history (`git show HEAD:PROJECT_CONTEXT.md`). Read the archive only for
detail you actually need — prefer `grep` + `view -Range` over reading it whole.

## 1. What this is

Educational quiz game (Godot 4) on Firebase, plus this companion **web dashboard**
sharing the same Firebase project. Users are teachers (create quizzes, join codes)
and students (join by code, take quizzes, see results). The Godot game must stay
untouched unless explicitly agreed.

## 2. Stack & constraints

| Item | Value |
| :--- | :--- |
| Firebase plan | **Blaze** — one admin-only callable (`adminAccounts`) using the Admin SDK; still no custom claims |
| Frontend | Vanilla HTML/CSS/JS, ES modules, Firebase modular SDK **10.12.0** via gstatic URLs |
| Hosting | Firebase Hosting as an **SPA** (`firebase.json` rewrites `**` → `/index.html`) |
| Project ID | `chronicles-of-malaya` |

All app logic still runs client-side against `firestore.rules`. The one Cloud
Function (`functions/`) exists only for Firebase Authentication account
management, which the browser SDK cannot do for other users.

## 3. Firestore schema (do not change it)

`users/{uid}` — `Role` (0 student, 1 teacher, 2 pending/abnormal), `Username`,
`Email`, `Admin: true` (boolean flag, optional), `TeacherCode` (teacher),
`TeacherID[]` / `FormerTeachers[]` (student), `Register_Timestamp`.
**Never read/write legacy `Result: []`.**

`quizzes/{quizId}` — `teacherId`, `name`, `updated_at` (server), plus web-only
optional `visible` (missing ⇒ true), `attemptLimit` (0/absent ⇒ unlimited) and
`official` (coordinator-only, toggled in the quiz editor).
Read them via `quizIsVisible()` / `quizAttemptLimit()` in `public/data.js`. No
question count on the doc.

`quizzes/{quizId}/questions/{qid}` — `order` (1-based), `type` (`single`|`multiple`),
`question`, `options[{id,text}]`, `correct_option_id` (**always an Array**, even for
single choice), `points`, `image_url`, `explanation`, `next_opt` (game's option-id
counter — reproduce it when writing).

`results/{resultId}` — `quizId`, `teacherId` (duplicated on purpose, do not
normalize), `studentId`, `score` (raw correct count, not %), `total` (questions at
submit time; may be missing on legacy docs), `attempt` (optional 1-based),
`wrongAnswer[]` (question positions, fallback only), `submitted_at`.

`resultDetails/{resultId}` — immutable submit-time snapshot (`quizId`, `answers[]`
with `text`, `options`, `correct`, `picked`, `points`, `is_correct`, `credit`,
`explanation`). Separate doc because Firestore can't select fields (≈18 KB each).
Read if you may read the result; create only by the owning student; `update: false`.
`deleteResult()` deletes the snapshot first (no cascades).

`joinCodes/{CODE}` — `{ teacherId }`, 7 chars, alphabet
`ABCDEFGHJKLMNPQRSTUVWXYZ23456789`, doc ID is the code.

`invites/{CODE}` — admin-created, single-use teacher invite: `createdBy`,
`createdAt`, `expiresAt`, `usedBy` (null → uid, bind-once), `usedAt`, `note`,
optional `email` (lowercased both sides). Teacher signup creates `users/{uid}` and
binds the invite **in one atomic batch** (rules verify with `getAfter()`).

Timestamps are real Firestore `Timestamp`s on the web (`.toDate()`, `.toMillis()`).

## 4. Security rules

[`firestore.rules`](firestore.rules) is the single source of truth — never edit rules
in the Console. [`rules/legacy-firestore.rules`](rules/legacy-firestore.rules) is the
pre-Phase-E rollback snapshot. Run tests before deploying:

```
cd tests; npm test                     # rules tests (emulator, no network, no cost)
cd functions; npm test                 # adminAccounts policy tests (no emulator)
cd functions; npm install              # once, before the first functions deploy
firebase deploy --only firestore:rules
firebase deploy --only functions       # admin account management
```

Key guarantees: a user may update their own doc but **not** `Role`, `Admin`,
`InviteCode`; `Admin` is a boolean, not a Role value; creating a teacher requires a
valid, unexpired, unbound `invites` doc bound to the same uid in the same batch with
a verified email; invites are bind-once; an invite is readable by code alone
(`allow get: if true`).

`functions/adminAccounts` is **outside** these rules: the Admin SDK bypasses them,
so it re-checks `Role === 3 || Admin === true` on the caller's own profile before
doing anything, and refuses to disable/delete the caller's own account.

## 5. Architecture decisions (do not relitigate)

- No custom claims — role comes from `users/{uid}.Role`.
- No schema changes, no new collections (e.g. no `classrooms`).
- One backend component only: `functions/adminAccounts` (admin account management).
  No Admin SDK ever runs in the browser, and nothing else may move server-side.
- No bundler on the client; `functions/` is a separate npm package deployed by the CLI.
- SPA with hash routing; each view exports `mount(root, ctx)` and may return cleanup.
- Action feedback is a toast (`showToast()` from `toast.js`) in the bottom-right — never
  a banner pushed into the page. Anything holding content the user must act on (a reset
  link, a long value) is a `<dialog>` via `openDialog()` from `dialog.js`.
- Layout fills the screen: `.app` is capped at 1800px, and the admin/coordinator side
  rail only appears from 1200px up (below that, the same tabs sit on top).
- Signed-in pages set `body.is-dash` (router.js): the landing hero art, blurred and
  scrimmed the same way, with glass panels. Print drops it — reports stay on white.
- Vanilla JS only — no React/Vue/Svelte, no bundler, no npm Firebase imports.
- Deprecated `Result: []` on user docs — ignore.

## 6. Known data quirks

- A quiz has `name: ""` → show "(untitled)" or filter it out.
- Legacy results may lack `total` → show the bare score.
- A result can outlive its quiz → show "Unknown quiz".
- `wrongAnswer` positions drift after reordering; prefer `resultDetails`.
- Deleting an old result does not renumber `attempt` (gaps are expected).

## 7. File layout

```
firebase.json            hosting (SPA rewrite + cache headers) + rules + emulators
firestore.rules          security rules — single source of truth
rules/legacy-*.rules     rollback snapshot
tests/rules.test.mjs     rules tests (emulator)
functions/index.js       adminAccounts callable (Admin SDK, asia-southeast1)
functions/lib/policy.js  payload validation + admin guards (unit-tested)
functions/test/          node --test coverage for policy.js
public/index.html        SPA shell (topbar + #app)
public/styles.css        dark theme; palette/tokens in :root
public/firebase.js       initializeApp + auth, db, functions
public/admin-api.js      callable wrapper for adminAccounts + its error messages
public/session.js        auth state, users/{uid} profile, homeRoute()
public/router.js         hash router, guards, reset-link detection
public/data.js           all Firestore reads/writes
public/html.js           escapeHtml()
public/toast.js          bottom-right, self-dismissing action feedback
public/dialog.js         native <dialog> modal helper (Esc + backdrop close)
public/csv.js            CSV export helpers
public/tabs.js           active-tab memory (sessionStorage)
public/tables.js         sort / filter / pager helpers
public/main.js           boot: initSession → startRouter → logout
public/views/*.js        landing, login, signup, forgot/reset-password, admin,
                         teacher-dashboard, quiz-editor, result-review,
                         student-dashboard, settings, pending
```

Routes: `#/` (public, also readable signed in), `#/login`, `#/forgot-password`,
`#/reset-password?oobCode=`, `#/signup?invite=`, `#/admin` (Admin flag only),
`#/teacher?quiz=`, `#/quiz-editor?quizId=`, `#/result?resultId=`, `#/settings`,
`#/student`, `#/pending`. Guards use `homeRoute()`; signed-out → `#/`.

## 8. Status

Done: Phase A auth, B student dashboard, C teacher dashboard, D public landing,
E admin + invite-only teacher signup (E1–E5, incl. class codes, quiz limits/
visibility, orphan health check). Admin “Logins” tab (Blaze): delete a login +
its profile, disable/enable sign-in, single-use password-reset links, change
email, revoke sessions.
Planned: Phase F story progress (blocked on the game writing data).

## 9. Working with me

- Assume I'm not an expert; explain SDK calls the first time.
- No npm Firebase packages, no build step, no bundler, no Cloud Functions.
- Modular v9+ syntax with full gstatic URLs (10.12.0).
- Mention composite indexes explicitly (Firestore console gives a one-click link).
- Flag anything that would require a Godot-side change up front.
- Local end-to-end testing: `firebase emulators:start --only auth,firestore,functions`
  then open `http://localhost:5000/?emulators=1` (the flag only works on localhost).
