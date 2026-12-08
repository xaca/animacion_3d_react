# Teacher Accounts, Invitations, Approval & Admin Dashboard

**Status: done and live (2026-12-08).** This document records what was built and why. It replaced Milestone 5 of
[content-manager-and-upload-feedback.md](content-manager-and-upload-feedback.md).

| | Jeopardy | TingoTango |
|---|---|---|
| Site | https://jeopardy-76b82.web.app | https://tingotango-c2f90.web.app |
| Repo | this repo (`animacion_3d_react`) | `../tingo-tango` → github.com/xaca/tingo_tango |
| Firebase project | `jeopardy-76b82` | `tingotango-c2f90` (owned by the second Firebase CLI account) |
| Code | `src/Jeopardy/account/` | `src/TingoTango/account/` |

The two games are fully separate: own repo, own Firebase project, own teachers and admins. A teacher who uses both games
needs one invitation per game.

---

## 1. Decisions

| # | Decision | Why |
|---|---|---|
| 1 | Google login replaces the host PIN | The PIN was a browser-only deterrent; the rules couldn't tell teachers from anyone else |
| 2 | Teachers join only by invitation from the admin, accepted automatically on the first Google login | Simple for teachers: open the link, sign in, done |
| 3 | The admin is whoever has `admins/{uid}`, created **only by hand in the Firebase Console** | No UID or email in the code; nobody can make themselves admin from the app |
| 4 | Teachers edit only their own content; the admin edits everything | — |
| 5 | Approved content is visible to every teacher; new content and **any edit** by a teacher without auto-approve goes to `pending` | The admin reviews what students will see |
| 6 | Deleting a room: only its host teacher or the admin | Players can no longer delete a game in progress |
| 7 | Invitations sent with a share panel (WhatsApp, Gmail, mail app, copy) plus optional automatic emails through EmailJS | Free; Firebase can't send custom emails on the Spark plan |
| 8 | Seed and clean scripts use `firebase-admin` | No more opening the rules to seed the bank |
| 9 | Separate the games: two repos and two Firebase projects, done first | Each game has its own teachers and admin |

## 2. Data model

```
admins/{uid}                 Console only. { note? }
invites/{emailLowercase}     { email, autoApprove, status: pending|accepted|revoked, invitedBy, invitedByName?,
                               note?, createdAt, acceptedAt?, acceptedUid? }
users/{uid}                  { uid, email, name, photoURL?, autoApprove, status: active|disabled, invitedBy?,
                               createdAt, lastLoginAt? }

Custom topics (Jeopardy custom_topics, TingoTango tingo_custom_topics) and Jeopardy custom_groups get:
                             ownerUid, ownerName, status: pending|approved|rejected, reviewedBy?, reviewedAt?,
                             rejectReason?, updatedAt
Custom questions (questions / tingo_questions with a custom- id) get:   ownerUid
Rooms (rooms / tingo_rooms) get:                                        hostUid
```

There is no `role` field: admin = `admins/{uid}`, teacher = active `users/{uid}`.

## 3. Security rules (`firestore.rules` in each repo)

- Helpers: `signedIn()` (verified email), `isAdmin()` (`admins/{uid}` exists), `isTeacher()` (`users/{uid}` active),
  `ownsNew()` / `ownsBoth()` / `ownsExisting()`, `statusAllowed()`.
- **admins**: a user can read only their own doc; no app writes.
- **invites**: admin only; the invited email can read its invite and change it to `accepted` (nothing else).
- **users**: created by the user only from a pending invite (auto-approve copied from it) or by an admin for themselves;
  a user may update only `name`, `photoURL`, `lastLoginAt`; only the admin changes `autoApprove` and `status`.
- **Custom content**: written by its owner (an active teacher) or the admin; ownership can't move; `approved` only by the admin
  or an auto-approve teacher, `rejected` only by the admin. Topics and categories are readable when approved, by their owner, or
  by the admin. Questions stay publicly readable (the game loads them). The official bank (no `custom-` prefix) is locked.
- **Rooms**: created only by an active teacher with `hostUid` = them; updated by anyone with the code (players answer) with
  `hostUid` immutable; deleted by the host or the admin.
- A 400-question upload by a teacher stays within the rules' document-read limits (tested).

## 4. What was built

### Separation (TingoTango → own repo and project)
- New Vite + React + TS repo `../tingo-tango`; the code kept its folder (`src/TingoTango/`), mounted at `/` (`basePath=""`).
- `npm run migrate` (firebase-admin) copied 149 questions and 1 custom topic from `jeopardy-76b82`.
- In this repo: `src/TingoTango`, the `/tingo` route, the tingo scripts and the `tingo_*` rules were removed; `firebase.json`
  redirects `/tingo/*` to the new site (301, query kept, so old QR codes work); the old `tingo_*` data was deleted.

### Accounts (both games, same design)
- `session.ts`: Google login (popup, redirect fallback), `resolveAccount` (admin / teacher / pending invite accepted in a
  transaction / no access), `useSession`, `useAccount`, `currentAccount`.
- `TeacherGate.tsx`: login screen; "Sin acceso" screen showing the UID (for creating `admins/{uid}`); admin-only gate.
- Routes: `/host*` behind the gate; `/panel` (teacher), `/admin` (admin), `/invite?email=` (invitation link → `/panel`).
- `ownership.ts`: `watchVisible` (admin: all; teacher: approved + own; restarts when the account changes), `nextStatus`,
  `ownerFields`, `isFree`, `ownerTag`. Two teachers uploading the same name get different ids.
- Upload and editor modals show status badges, the owner (for the admin) and the reject reason; teachers can play their own
  pending topics.

### Teacher panel (`/panel`)
My topics with status counts, edit and delete, upload, my categories (Jeopardy), create a room, sign out.

### Admin panel (`/admin`)
- **Revisión**: pending topics (and Jeopardy categories); preview/edit the questions, approve, or reject with a reason.
- **Docentes**: last login, topic counts, auto-approve toggle, disable/enable.
- **Invitaciones**: invite by Google email (auto-approve, note), share panel (WhatsApp, Gmail, mail app, copy message/link,
  🚀 automatic email), cancel, reactivate, delete; spam tip.
- **Contenido**: every teacher's topics, filtered by teacher and status; approve, edit, delete; custom categories (Jeopardy).
- **Salas**: live rooms with host, topic, players and age; close a room.
- **Mantenimiento**: "Adoptar contenido existente" (content from before accounts → owned by the admin, approved).

### Automatic emails (EmailJS)
Service `service_gxh46qs`, template `template_wv887cr` (To `{{to_email}}`, Subject `{{subject}}`, Content
`{{{message_html}}}`, From Name `{{name}}`, Reply To `{{email}}`). The keys live in `.env.local` in each repo (not committed)
and are bundled only into the admin page. First emails usually land in spam.

### Scripts (firebase-admin)
`npm run seed`, `npm run clean:rooms` and (TingoTango) `npm run migrate` use `scripts/admin.ts`. Credentials:
`GOOGLE_APPLICATION_CREDENTIALS` pointing to a service-account key kept outside the repos (TingoTango's is in
`~/.firebase-keys/`), or `gcloud auth application-default login`.

## 5. Tests

All run on the local Firebase emulators (Java needed), signing in fake Google users on the Auth emulator; never on live data.
- `npm run test:rules`: the permission matrix (stranger, admin, invited teachers with and without auto-approve, players,
  disabled teacher). Jeopardy: all pass; TingoTango: 47/47.
- `npm run test:jeopardy` / TingoTango `npm test`: content checks and full games, signed in as an emulator admin.
- Local site on the emulators: `npm run emulators`, seed with `FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 npm run seed`,
  `npm run dev:emulators`, then `__devSignIn("x@test.edu")` in the browser console.

## 6. Rollout (done 2026-12-08)

1. Google sign-in enabled in both projects.
2. Jeopardy: app and rules deployed together → admin signed in, created `admins/{uid}` → adopted the old content.
3. EmailJS configured and deployed.
4. TingoTango: key moved out of Downloads → `npm run migrate` → deploy (run by the user) → admin created → content adopted →
   checked by the user.
5. Cleanup: TingoTango removed from this repo, `/tingo` redirect, old `tingo_*` data deleted.
6. TingoTango pushed to GitHub.

## 7. Open items

- **Jeopardy commits not pushed**: this repo has local commits ahead of `origin/main`.
- **Jeopardy seed key**: `npm run seed` here needs a service-account key for `jeopardy-76b82` (only when adding official
  questions).
- **Not built**: reassigning a topic's owner in the admin's Contenido tab (was in the original admin-panel list).
- **Bundle size**: Firebase Auth made the main bundle > 500 kB (Vite warning only). Could be split later.
- **Old lint error** in `src/Gallery/Gallery.tsx:77` (`react-hooks/refs`), unrelated to this work.
- **Known limits**: room updates stay open to anyone with the code (players must write); the correct answer is in the room
  document. Fixing either needs server code (paid Blaze plan).
