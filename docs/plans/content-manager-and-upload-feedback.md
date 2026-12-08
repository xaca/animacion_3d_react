# Plan: Content Manager, Custom Categories & Smart Error Feedback

> **Status:** Planned (saved for future implementation)
> **Created:** 2026-12-02
> **Scope:** Jeopardy (`src/Jeopardy`), TingoTango (`src/TingoTango`), Firestore Rules (`firestore.rules`), and Firebase dev workflow.

---

## 1. Background & Confirmed Root Cause

When uploading `"UPB Medellín y Carreras Tech"` via Jeopardy's `UploadTopicModal`, Firestore returned:
`Upload failed FirebaseError: Missing or insufficient permissions.`

### Live Verification (`jeopardy-76b82`)
- Firestore `(default)` (`STANDARD` / `FIRESTORE_NATIVE`) **already has the latest `firestore.rules` deployed** and accepts valid `custom-*` writes to `questions` and `custom_topics`.
- The upload failed because of **mismatches between client validation and `firestore.rules`**:
  1. `"tagline"` was **124 characters**, exceeding `firestore.rules` (`d.tagline.size() <= 120`) by 4 chars. `UploadTopicModal.tsx` copies `parsed.tagline` directly into React state (bypassing HTML `<input maxLength={120}>`), and `contentValidation.ts` never checks `name` or `tagline` length.
  2. `src/Jeopardy/contentValidation.ts` does not check category title length (`<= 60` chars), even though `isCustomQuestion()` enforces `d.category.size() <= 60`.
  3. `customTopicId()` in both `customTopics.ts` files passes through `content.id` unsanitized when it starts with `"custom-"`.
  4. `"group": "university"` did not exist in hardcoded `GROUPS` (`src/Jeopardy/topics.ts`), silently falling back to `coding`.
  5. Both `UploadTopicModal` components swallow the specific Firestore error code into a generic Spanish hint.

---

## 2. Firebase Connection Analysis (Plugin vs. Service Account)

- **Browser App (`UploadTopicModal`)**: Must stay on the Web SDK + `firestore.rules` (never bundle a Service Account in React/Vite). Optionally upgrade the client PIN gate to Firebase Auth (still Spark-free).
- **Antigravity Firebase Plugin (`antigravity-plugins-official/plugin/firebase`)**: Installed — use for inspecting live rules/Firestore state, authoring/auditing rules, and deploying safely without rules drift.
- **Service Account / `firebase-admin` (Node.js only)**: Best for local CLI scripts (`scripts/seed-questions.ts`, `scripts/seed-tingo.ts`) via ADC (`gcloud auth application-default login`) or an external `GOOGLE_APPLICATION_CREDENTIALS` path outside Git, eliminating the 3-step `allow write: if true` rules dance.

---

## 3. Preservation Guarantees (Zero Regressions)

- All existing routes (`/`, `/host`, `/host/:code`, `/play/:code`, `/join`, `/local`, `/tingo/*`) and live gameplay/scoring/power-up mechanics remain **unchanged**.
- All 7 built-in `GROUPS` and 28 built-in `TOPICS` stay intact and read-only; seeded banks (`questions`, `tingo_questions` without `custom-` prefix) stay locked.
- Existing `custom_topics` documents in Firestore continue working without migration.
- New editor/manager UI is **lazy-loaded** (`React.lazy`) so the player phone bundle stays light.
- Module isolation between `src/Jeopardy` and `src/TingoTango` (zero cross-imports) is preserved.

---

## 4. Milestones

### Milestone 1 — Smart Validation, Error Diagnostics & Fix Tips
**Goal:** Eliminate silent rule mismatches and provide clear Spanish feedback + fix recommendations before and during upload.

- **Structured diagnostics (`src/Jeopardy/contentValidation.ts`)**:
  - Keep `validateTopic()` backward-compatible for `scripts/seed-questions.ts` and `round-test.ts`.
  - Add `analyzeTopicUpload(content, meta)` returning typed `ValidationIssue[]` (`severity: "error" | "warning"`, `field`, `location`, `message`, `tip`).
  - Enforce 1:1 parity with `firestore.rules`:
    - `name`: 1–60 chars; `tagline`: 0–120 chars; `group`: 1–30 chars (warn if not in available groups)
    - `category`: 1–60 chars, non-empty
    - `question`: 1–500 chars; `answer` / `wrong[0..2]`: 1–300 chars; `code`: ≤ 1000 chars
    - Total questions: ≤ 400 (safely below Firestore's 500-op batch cap)
  - Extract line/column + common fix tips on `JSON.parse` syntax errors (trailing commas, unescaped quotes, missing braces).
- **Smarter upload UI (`src/Jeopardy/multiplayer/setup/UploadTopicModal.tsx`)**:
  - Live character counters (`28/60`, `124/120` in red) and inline errors/tips on `2 · Detalles`, blocking submit when limits are exceeded.
  - 1-click quick-fix helpers where safe (e.g., trim long `tagline`/`name`).
  - Grouped error & warning cards with **💡 Consejo** tips (including word/char breakdown on length-giveaway warnings).
  - Add `explainFirebaseError(err, payload)` mapping Firestore error codes (`permission-denied`, `unavailable`, `resource-exhausted`, etc.) to plain-Spanish causes and next steps.
- **Sanitize IDs (`src/Jeopardy/multiplayer/customTopics.ts`)**:
  - Normalize `customTopicId()` through `slug()` even when `id` starts with `"custom-"`.
- **Deploy safeguard (`package.json`)**:
  - Add `"deploy:rules": "npx -y firebase-tools@latest deploy --only firestore:rules"` (and decide whether `"deploy"` should deploy `hosting,firestore:rules` together).
- **Verification**: Paste `"UPB Medellín y Carreras Tech"` JSON → flags 124/120 tagline + unknown `"university"` group + offers quick-fix → uploads cleanly; lint, build, and `npm run test:jeopardy` pass.

---

### Milestone 2 — Create, Edit & Delete Custom Categories (Top-Level Groups)
**Goal:** Allow teachers to create, rename/re-emoji, and delete top-level categories (e.g., `🎓 Universidad`) live from the app without code edits or deploys.

- **Data model (`custom_groups/{id}`)**:
  - `{ id: "custom-<slug>", emoji: string (1–8), name: string (1–30), createdAt: number }`.
- **Security rules (`firestore.rules`)**:
  - Author with `firestore-rules-author` subagent: public read; `create, update, delete` restricted to `^custom-.*` with strict shape validation (`isCustomGroup`) and `request.resource.data.id == id`.
- **State & CRUD (`src/Jeopardy/multiplayer/customGroups.ts`)**:
  - Shared `onSnapshot` listener + `useCustomGroups()` + `useAllGroups()` merging built-in `GROUPS` with `custom_groups`.
  - `saveCustomGroup()` and `deleteCustomGroup(id, reassignToGroupId?)` (safely moves any topics using a deleted group so none are orphaned).
- **UI integration**:
  - Wire `allGroups` into `HostSetup.tsx`, `CategoryStep.tsx`, `TopicStep.tsx`, and `UploadTopicModal.tsx`.
  - Add a Categories Manager tab (emoji picker + name input with 30-char counter; built-in groups badged `Oficial` / read-only; custom groups editable/deletable).
  - Add 1-click **"➕ Crear categoría '<name>'"** shortcut when an uploaded JSON references an unknown `group`.
- **Verification**: Create/rename/delete custom groups live; confirm reassignment prevents orphaned topics; add rules assertions to `round-test.ts`.

---

### Milestone 3 — Review & Edit Uploaded Topics and Questions (In-App Studio)
**Goal:** Inspect, edit, fix, add, delete, and export uploaded custom topics and questions directly in the browser.

- **Lazy-loaded studio (`src/Jeopardy/multiplayer/setup/TopicEditorModal.tsx`)**:
  - Opened from `✏️ Editar` on any custom topic in `📚 Subidos` (and from the Host Setup menu).
- **Topic Metadata Bar**:
  - Edit `name` (60-char counter), `tagline` (120-char counter), `group` (from `allGroups` + inline new category), and `✨ Nuevo` badge. Fast metadata-only save via `updateDoc` when questions haven't changed.
- **Board-Structured Question Reviewer & Editor**:
  - Navigate by the **5 Categories** (with inline category rename + 60-char counter) and **5 Difficulty Levels** (`200`–`1000`), showing question count badges and ⚠️ issue indicators.
  - Edit `question` (500), optional `code` (1000), `answer` (300), and 3 `wrong` options (300) with live per-question validation, character counters, and length-balance feedback + tips.
  - Actions: **➕ Agregar pregunta**, **🗑 Eliminar pregunta** (warns if level drops below 2), **↕️ Mover nivel/categoría**.
- **Safe Save & Export**:
  - Unsaved-changes guard on close; full `analyzeTopicUpload()` check before committing; jump-to-error navigation.
  - **⬇ Exportar JSON** backup button.
  - Optional **📋 Duplicar tema** to clone a built-in seeded topic into an editable `custom-` copy while keeping the official bank locked.
- **Verification**: Edit a live custom topic (rename category, edit/add question), play a Jeopardy round with it, verify live validation blocks invalid saves, and verify JSON export re-imports cleanly.

---

### Milestone 4 — TingoTango Parity
**Goal:** Bring structured error diagnostics, fix tips, character counters, and flat-list question review/edit + JSON export to `src/TingoTango/contentValidation.ts` and `src/TingoTango/UploadTopicModal.tsx` (maintaining zero imports from `src/Jeopardy`).
- **Verification**: `npm run test:tingo`.

---

### Milestone 5 — Firebase Workflow & Security Upgrade (Optional)
- **5A (Recommended)**: Migrate `scripts/seed-questions.ts` and `scripts/seed-tingo.ts` to `firebase-admin` (ADC or external `GOOGLE_APPLICATION_CREDENTIALS`, never committed; add `*service-account*.json` / `*firebase-adminsdk*.json` to `.gitignore`) to eliminate the 3-step rules dance.
- **5B (Optional)**: Upgrade host PIN deterrent to Firebase Auth (Google/Email login) and enforce `request.auth` in `firestore.rules` for `custom_groups`, `custom_topics`, and `custom-*` question writes (free on Spark).

---

## 5. Open Decisions (To Confirm When Resuming)

1. **Execution order**: Start with **M1 → M2 → M3** (Jeopardy), then **M4** (TingoTango)? *(Recommended)*
2. **Built-in seeded topics**: Keep read-only with a **"📋 Duplicar para editar"** clone option *(Recommended)*, or only show custom uploaded topics in the editor?
3. **Milestone 5 scope**: **5A** (`firebase-admin` seed scripts), **5B** (Teacher Firebase Auth), both, or skip M5?
4. **Deploy script**: Update `npm run deploy` in `package.json` to deploy `hosting,firestore:rules` together *(Recommended)*?
