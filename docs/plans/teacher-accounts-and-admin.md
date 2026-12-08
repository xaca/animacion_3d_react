# Plan: Teacher Accounts, Invitations, Approval & Admin Dashboard

Status: **Built and tested on the emulators (2026-12-08); rollout pending.** See §8 for the checklist.
[content-manager-and-upload-feedback.md](content-manager-and-upload-feedback.md). Milestone 5A (`firebase-admin` seed scripts)
is still optional and is listed at the end (M-G).

Covers **both games**: Jeopardy (`src/Jeopardy`) and TingoTango (`src/TingoTango`).

---

## 1. Goals (from the user's answers)

1. **Invitations without paid email.** The system admin invites a teacher by Google email. The invitation is shared through a
   built-in **share section** with WhatsApp, Gmail, mail-app and "copy text" templates. Firebase cannot send custom emails on
   the free Spark plan (see §2).
2. **Invitations are accepted automatically on the first login.** The teacher opens the invitation link, signs in with Google, and
   the invitation turns into a teacher account.
3. **No more host PIN.** Hosting a game needs a teacher login. There is a **teacher dashboard** (my content, start a game) and an
   **admin dashboard** (teachers, invitations, approval queue, all content, live rooms).
4. **Ownership and approval:**
   - Teachers create, edit and delete **only their own** topics, categories and questions.
   - The system admin can see and change **everything**.
   - **Approved** content is **global**: every teacher can play it.
   - New or edited content from a normal teacher is **pending** until the admin approves it. Teachers with the
     **auto-approve** role publish directly.
5. **Parity across both games.** Accounts and the dashboards are shared (one login works for both games). Content approval works
   in Jeopardy and in TingoTango.

## 2. Email options checked

| Option | Cost | Sends by itself? | Verdict |
|---|---|---|---|
| **Share section**: WhatsApp (`wa.me/?text=`), Gmail compose URL, `mailto:`, copy text | Free | No: one click opens the message already written | **Chosen** (M-B) |
| EmailJS (sends from the browser through your Gmail) | Free up to ~200 emails a month | Yes | Optional add-on (M-F). It needs a third-party account, and its public key ships in the app |
| Firebase "email link" sign-in (`sendSignInLinkToEmail`) | Free, with daily limits | Yes, but it sends Firebase's own fixed email | Not chosen: it is a different login method from Google and causes account-linking problems |
| Cloud Functions / "Trigger Email" extension | Needs the paid **Blaze** plan | Yes | Not chosen |

## 3. Data model (new and changed)

```
users/{uid}                      ← created on the first login from an invitation
  uid, email (lowercase), name, photoURL
  role: "admin" | "teacher"
  autoApprove: bool
  status: "active" | "disabled"
  invitedBy: uid, createdAt, lastLoginAt

invites/{emailLowercase}         ← created by the admin
  email, role, autoApprove
  status: "pending" | "accepted" | "revoked"
  invitedBy: uid, createdAt, acceptedAt?, acceptedUid?

custom_topics/{id}, tingo_custom_topics/{id}, custom_groups/{id}   ← new fields added
  ownerUid, ownerName
  status: "pending" | "approved" | "rejected"
  reviewedBy?, reviewedAt?, rejectReason?
  updatedAt

questions/{custom-…}, tingo_questions/{custom-…}                   ← new field added
  ownerUid          (so the rules can check ownership per document, with no extra reads)

rooms/{code}, tingo_rooms/{code}                                   ← new field added
  hostUid           (which teacher opened the room)
```

admins/{uid}                     ← created ONLY by hand in the Firebase Console (the rules block every app write)
  note?: string                   (optional, e.g. "system admin")
```

**Admin bootstrap (decided):** the system admin is whoever has an `admins/{uid}` document. You create it in the
**Firebase Console → Firestore → Start collection `admins` → Document ID = your UID**. Your UID is shown on the app's
"Sin invitación" / profile screen after your first Google login, and also in Console → Authentication → Users. No UID or email is
written in the code, and adding or removing an admin needs no deploy.

```

## 4. Security rules (summary)

- `isSignedIn()`: `request.auth != null && request.auth.token.email_verified`
- `me()`: `get(/users/$(request.auth.uid))`. Calls to the same document are cached, so a batched upload stays under the
  rules' document-access limit.
- `isTeacher()`: `me().status == "active"`
- `isAdmin()`: `exists(/admins/$(request.auth.uid))`
- **`admins`**: read by the user themselves only (so the app knows to show the admin dashboard). **No writes from the app**: Console only.
- **`users`**: a user can read their own document, and the admin can read all of them. The first create is allowed only when a
  `pending` invite exists for `request.auth.token.email`, and `role`/`autoApprove` are copied from that invite. Only the admin
  can change `role`, `autoApprove` or `status`. A user can update only `name`, `photoURL` and `lastLoginAt`.
- **`invites`**: read and write by the admin only. The invited user can read their own invite and mark it `accepted`.
- **Content** (topics, groups, custom questions, both games):
  - Create or update: `isTeacher()` **and** `ownerUid == request.auth.uid` (the owner), **or** `isAdmin()`.
  - `status` may be `"approved"` only if the writer is the admin **or** has `autoApprove`. Otherwise it is forced to `"pending"`.
  - Delete: the owner or the admin.
  - Read: topics and groups that are `approved`, the owner's own documents, and everything for the admin. Question documents
    stay publicly readable, because the game loads them by topic.
- **Rooms**: `create` only by `isTeacher()` with `hostUid == request.auth.uid`. `update` stays open, because players write
  answers. `delete` **only** by the host teacher or the admin (decided). The clean scripts use the admin SDK. Debug subcollections are unchanged.
- The seeded official bank (ids without the `custom-` prefix) stays **locked** exactly as today.

## 5. Milestones

### M-0: Separate TingoTango into its own repo and Firebase project (first)
**Decided:** option 2 (two repos, two Firebase projects). **Jeopardy stays** in this repo and the live project `jeopardy-76b82`.
**TingoTango moves** to a new repo and a new Firebase project.
1. Commit the current M1–M4 work in this repo first (this needs your OK), so the split starts from a clean state.
2. Create a new Vite + React + TS project with `src/TingoTango` → `src/`, plus its scripts (`seed-tingo`, `clean-tingo`,
   `set-pin-tingo`, `tingo-test`), its own `src/lib/firebase.ts`, `firebase.json`, `.firebaserc`, its own `firestore.rules`
   (only the `tingo_*` parts), and a README. It keeps the same URL paths under `/` (no `/tingo` prefix) and the same collection names.
3. Copy the data with a one-time `firebase-admin` script: seed the official bank with `seed-tingo`, then copy
   `tingo_custom_topics` and the `custom-` `tingo_questions`. Rooms are temporary and are not copied.
4. Check the new site, then remove TingoTango from this repo: `src/TingoTango`, the `/tingo` route in `App.tsx`, the tingo scripts
   and the `tingo_*` rules. The old `tingo_*` data in `jeopardy-76b82` is deleted only after you confirm the new site works.
5. **Manual steps (you):** create the new Firebase project (free Spark plan), turn on Firestore, give me its web config, and
   create the new Git repo if you want one on GitHub.

**After M-0, milestones M-A to M-G are built in Jeopardy first, then ported to the TingoTango repo** (the same design, its own
`users`/`invites`/`admins`, so each teacher gets one invitation per game).

### M-A: Firebase Auth foundation and replacing the PIN
- Add `getAuth()` to `src/lib/firebase.ts`. Add a shared `src/lib/auth/` module (`AuthProvider`, `useAuth()`, `signInWithGoogle()`
  with a popup and a redirect fallback on mobile, `signOut()`). It lives in `src/lib`, so the two games still never import each other.
- First-login flow: Google sign-in → `users/{uid}` exists? → continue. If not, is there a `pending` invite for this email? → create the
  user and mark the invite `accepted` in one transaction (this is the **automatic acceptance**). If not → "Sin invitación" screen
  with the UID and a sign-out button.
- Replace `HostLogin` and `hostAuth.ts` in **both** games with the teacher login. Remove the `pin` / `pin:tingo` scripts.
- Rooms store `hostUid`. Update `isRoom` / `isTingoRoom` in the rules.
- **Manual steps (you):** turn on Google sign-in in the Firebase Console, and check that the hosting domain is in
  Auth → Settings → Authorized domains.

### M-B: Invitations and the share section
- Admin → **Invitaciones** tab: email input (Gmail or Google Workspace), role, auto-approve checkbox, list of
  pending/accepted/revoked invites, revoke and resend.
- **Compartir invitación** panel for each invite: an editable Spanish template (teacher name, link, steps). Buttons:
  WhatsApp, Gmail, mail app, copy text, copy link.
- Invitation link `/invite?email=…` → landing page ("Te invitaron como docente") → a Google sign-in button that warns if the
  signed-in email is different from the invited one.

### M-C: Ownership, approval and migrating existing content
- Add `ownerUid`, `status` and the review fields to the upload and editor code in both games (`customTopics.ts`,
  `customGroups.ts`, the TingoTango `customTopics.ts`, the `UploadTopicModal`s and `TopicEditorModal`s).
- Topic lists load **approved** content plus **my own** content (two queries, merged). Status badges: ⏳ Pendiente, ✅ Aprobado,
  ❌ Rechazado (with the reason). Owners can host games with their own pending topics, to test them.
- **Decided:** editing an approved topic sends it back to **pending** unless the editor is the admin or has auto-approve.
- One-time **"Adoptar contenido existente"** admin action: gives every current custom topic, group and question
  `ownerUid = admin` and `status = approved`, so nothing disappears after the rules change.

### M-D: Teacher dashboard (`/panel` and `/tingo/panel`, one shared layout)
- **Mis temas** (both games, with filters by game and status), **Subir tema**, **Mis categorías**, **Jugar** (start a Jeopardy or
  TingoTango room), and a profile with sign-out.
- It reuses the existing upload and editor modals, loaded lazily so the players' phone bundle stays light.

### M-E: Admin dashboard (`/admin`)
- **Docentes**: list with last login, role, auto-approve toggle, disable/enable, and content count.
- **Invitaciones**: from M-B.
- **Revisión**: approval queue for both games. Preview the board or the question list, then approve, or reject with a reason.
- **Contenido**: all content from every teacher, filtered by teacher, game and status. Edit, delete or reassign the owner.
- **Salas / sesiones**: live rooms for both games (host teacher, players, status, age), with a close-room action.
- Note: the admin cannot force another teacher's browser to sign out without server code. **Disabling** a teacher blocks
  their writes right away through the rules, which has the same effect.

### M-F: automatic emails through EmailJS (approved)
- A "Enviar automáticamente" button next to the share section. You create a free EmailJS account and a template, and add the
  service, template and public key to `.env`.

### M-G: `firebase-admin` seed scripts (approved, the earlier 5A)
- Seed the official bank without the 3-step rules change.

## 6. Tests and deploy

- **The rules tests move to the Firebase Emulator** (`@firebase/rules-unit-testing`, which needs Java), because the live tests cannot
  sign in as fake teachers. The tests cover: anonymous writes rejected, a teacher writing someone else's topic rejected, a pending
  teacher self-approving rejected, an auto-approve teacher approving allowed, the admin allowed everywhere, players still able
  to join and answer.
- `round-test.ts` and `tingo-test.ts`: the steps that write custom content run against the emulator. Gameplay checks stay the same.
- `clean:rooms` / `clean:tingo` move to `firebase-admin` (M-G), because room deletion is locked to the host or the admin.
- Deploy order: (1) deploy the app with the auth code while the old rules are still live → (2) sign in as admin and run "Adoptar
  contenido existente" → (3) deploy the new rules.

## 7. Decisions

1. **Admin:** an `admins/{uid}` document created by hand in the Firebase Console. **Decided.**
2. **Editing approved content** sends it back to pending. **Decided.**
3. **Room deletion:** locked to the host teacher or the admin. The clean scripts use `firebase-admin` (M-G). **Decided.**
4. **M-F (EmailJS) and M-G (admin seed scripts):** both included. **Decided.**
5. **Separating the games:** two repos and two Firebase projects, done first (M-0). **Decided.**

## 8. Status and rollout checklist (updated 2026-12-08)

### Done (code, not deployed, not committed)
| Item | Jeopardy (this repo) | TingoTango (`../tingo-tango`) |
|---|---|---|
| M-0 new repo + project config | — | ✅ builds, own rules, `tingotango-c2f90` |
| M-A Google login, PIN removed | ✅ | ✅ |
| M-B invitations + share panel | ✅ | ✅ |
| M-C ownership, approval, adopt legacy | ✅ | ✅ |
| M-D teacher panel `/panel` | ✅ | ✅ |
| M-E admin panel `/admin` | ✅ | ✅ |
| M-F EmailJS (optional, needs keys) | ✅ code | ✅ code |
| M-G firebase-admin seed/clean | ✅ | ✅ + `npm run migrate` |
| Tests on emulators | ✅ `test:rules`, `test:jeopardy` | ✅ `test:rules` (47/47), `test` |

### Rollout (in order)
1. [x] Google sign-in enabled in both Firebase projects (user, 2026-12-08).
2. [x] Commit both repos (2026-12-08).
3. [x] Jeopardy (admin + adoption done by user 2026-12-08): `npm run deploy` (site + rules) ✅ deployed 2026-12-08 → sign in → create `admins/{UID}` in the Console → `/admin` → Mantenimiento → adopt content. Hosting is blocked for everyone until `admins/{UID}` exists.
4. [~] TingoTango: ✅ key moved to ~/.firebase-keys, ✅ login:use set, ✅ migrate done (149 questions + 1 topic, 2026-12-08); deploy blocked for Claude → user runs it. Remaining: `GOOGLE_APPLICATION_CREDENTIALS` set; `firebase login:use` with the account that owns `tingotango-c2f90`; `npm run migrate` → `npm run deploy` → admin doc → adopt.
5. [ ] User checks the new TingoTango site (later).
6. [ ] Then: remove `src/TingoTango`, the `/tingo` route, tingo scripts and `tingo_*` rules from this repo; delete the old `tingo_*` data in `jeopardy-76b82`.
7. [x] EmailJS configured (service_gxh46qs, template_wv887cr; keys in .env.local) and live on Jeopardy 2026-12-08 Service ID, Template ID and Public Key in `.env.local` (both repos). The EmailJS account password is never needed.
