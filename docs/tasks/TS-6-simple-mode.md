# TS-6 — Simple mode for non-admin users: auto SKU, one hidden template

Read `docs/tasks/TS-COMMON.md` and `docs/tasks/COMMON.md` first.

## Why

Employees get a packaged build where **nobody is an admin** (`POD_ADMIN_USERS` is empty, so `container.isAdmin()` is
`false` in a packaged app; in dev an empty list means everyone *is* an admin — see
`src/main/infra/config/index.ts:127-131`, `:370-378`).

For those users the Create screen must become a short form: drop the mockup in, the SKU is filled in for them, press
Generate. They must not choose a template, must not see or edit the prompt text, and must only get the T-shirt flow.

**Admins keep today's screen exactly as it is.** Nothing about the admin experience may change.

Throughout this spec, **simple mode** means `!isAdmin`.

The prompt text is proprietary. Hiding it in the UI is not enough: it currently travels to the renderer over IPC, and
`promptsGetTemplate` hands out the full template **body** to any caller. Section 3 is the part that actually enforces
this; section 4 is only the visible half.

## 1. Contracts

### 1.1 `src/shared/domain.ts`

```ts
/** Next free dated SKU `YYYYMMDD-NNN`, given the SKUs already taken that day. */
export function nextDatedSku(dateYmd: string, taken: readonly string[]): string
```

- `dateYmd` is 8 digits. Anything else throws `PodError('CONFIG_INVALID', …)`.
- Among `taken`, consider only entries matching `^<dateYmd>-(\d{3,})$` (compare case-insensitively). Take the highest
  suffix, return that plus one, zero-padded to 3.
- No match → `<dateYmd>-001`.
- Past `999` the suffix simply grows to 4 digits (`1000`), no padding games.
- The result must always satisfy the existing `SKU_PATTERN` and `normalizeSku` in the same file.

### 1.2 `src/shared/ipc.ts` + preload

Add one channel, `jobsNextSku` (`'jobs:nextSku'`), no input, result `{ sku: string }`. Expose it in the preload as
`api.jobs.nextSku()`. It is **not** admin-only — every user needs it.

## 2. Main: computing the next SKU

1. `src/main/infra/db/repositories/job-repository.ts` — add
   `listSkusForDatePrefix(prefix: string): string[]`, a `SELECT DISTINCT sku FROM jobs WHERE sku LIKE ?` with the
   parameter `` `${prefix}-%` ``.
2. `src/main/app/container.ts` — add `nextSku(): string`, which takes today's local-time `YYYYMMDD` and returns
   `nextDatedSku(ymd, this.db.jobs.listSkusForDatePrefix(ymd))`. Local time, not UTC: it is the employee's day.
3. Register the handler in `src/main/ipc/register.ts`.

A SKU that collides with an existing library folder is acceptable — `storeVideo` already versions the file names per
SKU — so do not add a filesystem scan.

## 3. Main: the prompt must not leave the main process for a non-admin

All of this is in `src/main/ipc/register.ts`. `registerIpcHandler` already supports `adminOnly: true, isAdmin`; use the
same pattern and the same error code the existing admin-only handlers produce.

1. **`IPC.promptsGetTemplate`** (`register.ts:132-138`) → add `adminOnly: true, isAdmin`. Today it returns the full
   template body to any caller. This is the biggest hole.
2. **`IPC.promptsValidate`** (`register.ts:174-192`) → add `adminOnly: true, isAdmin`. Only the admin override editor
   calls it, and it echoes the submitted text straight back.
3. **`IPC.promptsPreview`** (`register.ts:140-172`) → when `!container.isAdmin()`, return the rendered prompt with
   `text` replaced by `''`. Everything else stays **real and unchanged**: `chars` keeps the true character count,
   `quality`, `errors`, `concept`, `templateId`, `templateVersion` and `isPlaceholder` are untouched.
   - Inspect `QualityCheck` in `src/shared/prompt.ts`. If any of its fields can carry an excerpt of the prompt, blank
     that field for non-admins too. If the checks are only ids, labels, booleans and counts, leave them as they are.
     Say in your report which you found.
4. **`createJob`** → a non-admin may not send a prompt override. In the `jobsCreate` handler, before the orchestrator
   is called: if `input.promptOverride` is a non-empty string and `!container.isAdmin()`, throw the same admin-refusal
   error the `adminOnly` handlers use. Nothing may be written to disk or to the DB before that throw.

**Non-negotiable:** blanking `text` must not weaken a single check. A non-admin preview whose quality checks fail must
still report `quality.passed === false`, and generation must stay blocked exactly as it is today.

## 4. Renderer: the Create screen in simple mode

`src/renderer/src/screens/CreateVideo.tsx` already receives `isAdmin` (`src/renderer/src/App.tsx:164`). Derive
`const simple = !isAdmin;`.

When `simple` is true:

1. **SKU** (`CreateVideo.tsx:798-815`). On mount, call `api.jobs.nextSku()` and put the result in `rawSku`. Render the
   input `readOnly`, with the new hint string under it instead of the normalize/invalid messages. After a successful
   create, fetch the next SKU again and refill. If that call ever fails, leave the field empty and editable — never
   block the screen on it.
2. **Category** (`:828-843`). Hide the `<select>`. Use the `t-shirt` category only and keep it selected. If
   `listCategories` has no `t-shirt`, show the new "not available" string and disable Generate.
3. **Template** (`:845-868`). Hide the `<select>` and the placeholder badge. Auto-select with the existing
   `findConceptTemplate(templates)`. If there is none, show the same "not available" string and disable Generate.
4. **Prompt preview card** (`:1035-1180`). Do not render any of it: no textarea, no Edit/Cancel/Reset buttons, no
   character count, no error list, no checklist.
5. In its place show **one** line, and only when the preview reports `errors.length > 0` or `quality.passed === false`:
   the new `promptBlocked` string. Generate stays disabled on exactly the conditions that disable it today. Never print
   a check name, an error string, or any prompt text.
6. **Keep the concept card.** It shows mode labels and per-clip character counts, not prompt text.
7. `promptOverride` and `isEditingPrompt` must never be set in simple mode, and `createJob` must be called without a
   `promptOverride`.

Hide the other categories **only** in the renderer. Do not touch `container.config.categories`, and do not block
non-T-shirt categories in main: the desk-calendar flow and all of its tests must keep working untouched.

## 5. i18n

`src/renderer/src/i18n/en.ts`, under `create.form`:

- `skuAuto` — short hint for the read-only field, e.g. `'Generated automatically'`.
- `promptBlocked` — `'This video cannot be generated with the current settings. Please contact an administrator.'`
- `conceptCategoryMissing` — a one-line "T-shirt videos are not available on this installation; contact an
  administrator" message.

## 6. Tests

Exact `it()` titles, all of them able to fail.

### `src/shared/domain.test.ts`

1. `it('nextDatedSku returns YYYYMMDD-001 when no SKU is taken for that day')`
2. `it('nextDatedSku returns one past the highest taken suffix and ignores other days and malformed SKUs')`
3. `it('nextDatedSku goes to four digits past 999 and always returns a SKU normalizeSku accepts')`

### `test/e2e/simple-mode-ipc.test.ts` (new)

Copy the stack from `test/e2e/concepts-orchestrator.test.ts`. Build it twice — once where `container.isAdmin()` is
true, once where it is false. Work out how that flag is driven (`POD_ADMIN_USERS`, `isDev`) and set it per case rather
than stubbing `isAdmin` itself.

4. `it('promptsPreview returns the full text for an admin and an empty text for a non-admin, with the same chars, quality and errors')`
5. `it('promptsGetTemplate and promptsValidate are refused for a non-admin')`
6. `it('createJob with a promptOverride is refused for a non-admin and no job, prompt file or asset is written')`
7. `it('createJob still succeeds for a non-admin without an override and the bridge receives the full rendered prompt')`
8. `it('a non-admin preview whose quality checks fail still reports quality.passed false with an empty text')`

For 7, assert against the mock bridge's recorded request body, the way `concepts-orchestrator.test.ts` does.

### `src/main/app/` — next SKU

9. `it('nextSku skips the suffixes already used by jobs of the same day')`
10. `it('nextSku starts at 001 on a day with no jobs')`

### `src/renderer/src/screens/CreateVideo.test.tsx` (extend)

11. `it('simple mode prefills a read-only SKU and hides the category, template and prompt preview cards')`
12. `it('simple mode shows one generic blocked line and disables Generate when the preview reports a failing check, without printing any check name')`
13. `it('simple mode creates the job without a promptOverride and refills the SKU afterwards')`
14. `it('admin mode still shows the category select, template select, prompt textarea and Edit Prompt button')`

## 7. Done criteria

- `npm run typecheck`, `npm run lint` and `npm test` all green. The only pre-existing lint warning that may remain is
  the CreateVideo `react-hooks/exhaustive-deps` one.
- The suite's test count goes up by exactly the 14 tests above. No existing test may be deleted, skipped or weakened.
  Report the count before and after.
- Nothing under `prompts/` is edited, and no company prompt text appears anywhere in your diff — including test
  expectations. Derive any expected string at runtime from the loaded template or library.
- **You own every section, 1 through 6.** Do not hand any part back to the coordinator, and do not stop after one
  section: keep working until all of it is implemented and the whole suite is green.

## Report

- The `npm test` summary lines, before and after.
- Every `it()` title you added, with `file:line`.
- `git diff --stat` against the branch point.
- What `QualityCheck` turned out to contain (section 3.3).
- Anything you changed beyond this spec, and why.
