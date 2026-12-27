# Chronicles of Malaya — Dashboard

Web dashboard for **Chronicles of Malaya**, an educational history quiz game built in Godot 4. It shares one Firebase project with the game: quizzes created here show up in the game, and story progress synced from the game shows up here.

**Live site:** https://chronicles-of-malaya.web.app/

**Companion game repository:** https://github.com/Izzul-Haziq/chronicles-of-malaya

![Chronicles of Malaya key art](public/assets/hero.png)

## Features

### Students

- Join a teacher's class with a 7-character join code
- Take their teacher's quizzes (single and multiple choice), subject to the quiz's attempt limit
- Review submitted results answer-by-answer, including explanations
- Follow their chapter progress synced from the Godot game

### Teachers

- Create and edit quizzes: questions, options, images, points, explanations
- Share a quiz via join code, control visibility
- Review results: per-question breakdowns, class summaries, CSV export
- Manage their own profile and password

### Coordinators

- Mark quizzes as official

### Administrators

- **Logins** tab (backed by the `adminAccounts` Cloud Function):
  - Generate single-use password-reset links
  - Disable / re-enable sign-in
  - Change the email address on a login
  - Revoke sessions (sign the user out everywhere)
  - Delete a login together with its Firestore profile
- Create single-use teacher invite codes — teacher sign-up is invite-only
- Orphaned-profile health check

## Tech stack

| Layer | Choice |
| :--- | :--- |
| Frontend | Vanilla HTML/CSS/JS, ES modules, no bundler — Firebase JS SDK 10.12 via gstatic CDN |
| Routing | Hash-based SPA router with per-route guards |
| Hosting | Firebase Hosting (`firebase.json` rewrites `**` to `/index.html`) |
| Auth | Firebase Authentication (email/password, invite-only teacher sign-up) |
| Database | Cloud Firestore, guarded by `firestore.rules` |
| Backend | One callable Cloud Function: `adminAccounts` (Admin SDK, `asia-southeast1`) |
| Tests | Firestore security-rules tests (emulator) + Node unit tests for the callable's policy |

## Repository layout

```
firebase.json             hosting rewrites, rules, emulator ports
firestore.rules           security rules — single source of truth
rules/legacy-*.rules      rollback snapshot of older rules
functions/index.js        adminAccounts callable (Admin SDK)
functions/lib/policy.js   payload validation + admin guards (unit-tested)
public/index.html         SPA shell
public/styles.css         dark theme, tokens in :root
public/firebase.js        initializeApp + auth, db, functions
public/session.js         auth state, users/{uid} profile, homeRoute()
public/router.js          hash router, guards, reset-link detection
public/data.js            all Firestore reads/writes
public/views/*.js         landing, login, signup, forgot/reset-password, admin,
                          teacher-dashboard, quiz-editor, result-review,
                          student-dashboard, progress, settings, pending
tests/rules.test.mjs      Firestore rules tests (emulator)
functions/test/           policy unit tests (node --test)
tools/                    one-off admin migration + smoke-test scripts
PROJECT_CONTEXT.md        architecture decisions, data model, known quirks
```

## Getting started (local)

Requirements: Node.js 22, Firebase CLI (`npm i -g firebase-tools`), Java 17+ for the Firestore emulator.

1. Install the dev dependencies:

   ```
   cd tests && npm install
   cd ../functions && npm install
   ```

2. Optionally replace the Firebase web config in `public/firebase.js` with your own project's config (Firebase console → Project settings → Web app).
3. Start the emulators from the repo root:

   ```
   firebase emulators:start --only auth,firestore,functions
   ```

4. Open http://localhost:5000/?emulators=1 — the `?emulators=1` flag only takes effect on localhost and points the app at the emulators.

## Tests

```
cd tests && npm test          # Firestore rules tests in the emulator
cd functions && npm test      # adminAccounts policy unit tests
```

## Deploy

```
firebase deploy --only hosting,firestore:rules,functions
```

## Notes

- This repo contains no secrets. The Firebase web config in `public/firebase.js` is public by design — it ships to every browser. Access control lives entirely in `firestore.rules` and the `adminAccounts` callable.
- Built as part of a Software Engineering (SET) final project.
