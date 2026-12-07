# GW-1 — Concept engine: more than one concept library (wrapping paper next to T-shirt)

You own every section of this task. Do not hand anything back to the coordinator, do not leave TODOs, do not report
"contracts done, please integrate". Make one commit per step below (6 commits), with readable, normally formatted code
(no 300-character one-liners). When you finish, report: the commit list, `npm test` totals before and after, and the
output of typecheck, lint and build.

## Why

The concept engine (`src/main/prompts/concepts/`, `src/main/prompts/service.ts`) serves exactly one library, the
T-shirt one (`tshirt-concepts`). The company now also sells **wrapping paper** and needs the same kind of varied,
auto-composed videos for it, from a second library `giftwrap-concepts`. The engine must serve both. **The T-shirt
behaviour must not change by a single byte.**

## Hard rules (a branch that breaks any of these is rejected)

1. Do **not** edit, move or reformat any of these:
   - `prompts/concepts/tshirt/**`, `prompts/categories/apparel.md`
   - `prompts/company/**` (gitignored, may not exist in your worktree — never create it)
   - `test/golden/tshirt-concepts.golden.json`
   - `src/main/prompts/concepts/tshirt-golden.test.ts`
   - `prompts/concepts/giftwrap/**` and `prompts/categories/gift-wrap.md` (written by the lead; read them, use them in
     tests, do not change them)
2. `npx vitest run src/main/prompts/concepts/tshirt-golden.test.ts` must pass unchanged after **every** commit. Never
   set `UPDATE_TSHIRT_GOLDEN`. If it fails, your change altered T-shirt output: fix the code, not the golden.
3. Every existing test keeps passing without edits to its assertions. You may only change an existing test's setup
   when an API you were told to change requires it (say which in the report).
4. Old settings keys `conceptWeights` and `conceptMultiShotShare` keep meaning "the T-shirt library". Stored jobs whose
   `creativePlan.libraryId` is `tshirt-concepts` keep working (describe, regenerate, anti-repeat).
5. A test must fail if the feature it names breaks. No `expect(true)`, no tautologies, no test that only checks that a
   function exists.

## Step 1 — Registry (`src/shared/concepts.ts`)

```ts
export interface ConceptTemplateDef {
  /** Template id = library.json `id`. */
  id: string;
  /** Library folder name under prompts/company/concepts/ and prompts/concepts/. */
  dir: string;
  /** Category ids that use this template. */
  categoryIds: readonly string[];
  /** Short product label for UI (simple-mode toggle, Admin selector). */
  label: string;
}

export const CONCEPT_TEMPLATES: readonly ConceptTemplateDef[] = [
  { id: 'tshirt-concepts', dir: 'tshirt', categoryIds: ['t-shirt'], label: 'T-shirt' },
  { id: 'giftwrap-concepts', dir: 'giftwrap', categoryIds: ['wrapping-paper'], label: 'Wrapping paper' },
];
export const GIFTWRAP_CONCEPT_TEMPLATE_ID = 'giftwrap-concepts';
```

- Keep `CONCEPT_TEMPLATE_ID = 'tshirt-concepts'` (it now means "the T-shirt concept template").
- `CONCEPT_CATEGORY_IDS` = all registry category ids.
- `isConceptTemplateId(id)` → true for any registry id. `isConceptCategory(categoryId)` → true for any registry
  category.
- New: `getConceptTemplateDef(id): ConceptTemplateDef | undefined`,
  `conceptTemplateIdForCategory(categoryId): string | null`,
  `isConceptPairValid(templateId, categoryId): boolean` (template is a concept template AND the category belongs to
  **that** template; T-shirt template + wrapping-paper category is invalid and vice versa).
- Update the header comment of the file (no longer "T-shirt only").

## Step 2 — Loader and service (`src/main/prompts/concepts/library.ts`, `src/main/prompts/service.ts`)

- `loadConceptLibrary(dir, expectedId = CONCEPT_TEMPLATE_ID)`: the id check at `library.ts:217` compares with
  `expectedId`. The warning text names the expected id.
- `createPromptService` options:
  - keep `conceptLibraryDir?: string | null` = the T-shirt library override (existing tests use it);
  - add `conceptLibraryDirs?: Record<string, string | null>` = per-template override for any registry id
    (`conceptLibraryDirs['tshirt-concepts']` wins over `conceptLibraryDir` if both given);
  - `conceptHistory?: (templateId: string) => CreativePlan[]` — called with the template being rendered. Existing
    callers that ignore the argument keep working.
- Replace the single `loadedLib` / `conceptLibraryWarning` / `conceptWeights` / `conceptMultiShotShare` with one state
  object per registry template. Loading rule per template, unchanged from today's T-shirt rule
  (`service.ts:289-323`): explicit override → `<builtinDir>/company/concepts/<dir>` if its `library.json` exists (a
  company library that fails to load gives no template + a warning, never the placeholder) → else
  `<builtinDir>/concepts/<dir>`.
- The `requiredMontageClips` fallback recipe (`service.ts:324-331`) applies to every loaded library without a
  `montage` block. Name the recipe `three-shot-<dir>` for non-T-shirt libraries; the T-shirt one stays
  `three-shot-apparel` (golden test).
- Every place that now uses `CONCEPT_TEMPLATE_ID` / `loadedLib` inside `listTemplates`, `getTemplate`, `render`,
  `validate`, preview, `renderConceptPlan`, the overview body, `describeConcept`, mode availability, patches, etc.
  works on the library of the template being handled. `describeConcept(plan)` picks the library by
  `plan.libraryId`. `listTemplates()` lists one concept summary per loaded library (T-shirt first, then registry
  order).
- The held-review fallback at `service.ts:798` and `planner.ts:233` stay as they are.
- `conceptLibraryWarning` (property): keep it for T-shirt; add `conceptLibraryWarnings: Record<string, string>`.
- `setConceptWeights(weights, templateId = CONCEPT_TEMPLATE_ID)` and
  `setConceptMultiShotShare(share, templateId = CONCEPT_TEMPLATE_ID)`: per template, no leakage between templates.
- Update `src/shared/services.ts` (the `PromptService` interface and its comments) to match.

## Step 3 — Settings and container

- `src/shared/config.ts` `AdminSettings`: add
  `conceptWeightsByTemplate?: Record<string, ConceptWeights> | null` and
  `conceptMultiShotShareByTemplate?: Record<string, number | null> | null`. Keys are non-T-shirt registry ids; T-shirt
  stays in the old keys. Zod in `src/shared/ipc.ts` (reject unknown template ids, share 0–100 int).
- `src/main/app/container.ts`:
  - `conceptHistory: (templateId) => this.db.jobs.listRecentCreativePlans(templateId, 200)` (`container.ts:169`);
  - push the per-template weights/share at startup and after `updateSettings` (`container.ts:171-172, 285-345`);
  - log every entry of `conceptLibraryWarnings`.

## Step 4 — Category, guards, orchestrator

- New prompt group `gift-wrap`: `src/shared/domain.ts:47`, `src/main/infra/config/index.ts:109`,
  `src/shared/ipc.ts:180`, the Admin "new category" `<select>` (`Admin.tsx:956` area) with label "Gift wrap".
- `DEFAULT_CATEGORIES` gets `{ id: 'wrapping-paper', label: 'Wrapping Paper', promptGroup: 'gift-wrap' }` (append at the
  end).
- `src/main/infra/config/index.ts:381-404`: when settings hold a stored category list, append the default
  `wrapping-paper` category if the list has neither id `wrapping-paper` nor any category with promptGroup `gift-wrap`
  (same rule as desk-calendar; keep the desk-calendar logic as is).
- `src/main/ipc/concept-guard.ts` and `src/main/app/job-orchestrator.ts:228`: use `isConceptPairValid`. Message:
  `The <label> concept template is only available for its own category`.
- Check the rest of the job pipeline (montage segments, stitching, retries, metadata) for anything that assumes the
  T-shirt template id; there should be nothing — if you find something, route it through the plan's `libraryId`.

## Step 5 — UI (`src/renderer/src`)

- `create-video-logic.ts`: `findConceptTemplate(templates, templateId = CONCEPT_TEMPLATE_ID)`;
  `pickTemplateForCategory` picks the concept template **of the new category** (`conceptTemplateIdForCategory`).
- `CreateVideo.tsx` simple mode (non-admin):
  - a segmented toggle "T-shirt | Wrapping paper" (labels from the registry, strings in `i18n/en.ts`) above the image
    dropzone, `data-testid="simple-product-toggle"`; default T-shirt exactly as today;
  - a choice is shown only if its category exists and its concept template is listed; if only T-shirt is available
    the toggle is not rendered at all;
  - switching sets the category (`t-shirt` / `wrapping-paper`) and the matching concept template, draws a new
    `conceptSeed`, and refreshes the preview. Uploaded image and auto SKU are kept.
- Admin form: category picker already exists; choosing Wrapping Paper selects `giftwrap-concepts`.
- `Admin.tsx` concept panel (weights + multi-shot share, `Admin.tsx:82-113, 320-380, 800-830`): a selector for which
  concept template is being edited. T-shirt reads/writes the old keys; others read/write the `ByTemplate` records.
- `i18n/en.ts:325`: the "composed from library files" note names the right folder per template.
- `Library.tsx` / Queue: concept labels come from `describeConcept` of the plan's own library.
- `src/renderer/src/api/fake-api.ts`: list both concept templates and the new category so UI tests can use them.

## Step 6 — Docs

- `docs/prompts/tshirt-concepts.md`: add a short §0 "Several concept libraries" (registry, folder rule, settings keys,
  history per template). Describe the engine only — **never** copy text from any library.

## Required tests (exact `it()` titles; put them where the file name says)

`src/shared/concepts.test.ts` (new):
1. `registry maps t-shirt and wrapping-paper to their own concept templates`
2. `isConceptPairValid rejects a concept template paired with another template's category`

`src/main/prompts/concepts/library.test.ts`:
3. `loadConceptLibrary accepts the giftwrap placeholder only when giftwrap-concepts is expected`

`src/main/prompts/concepts/giftwrap-service.test.ts` (new; uses `prompts/concepts/giftwrap` and
`requiredMontageClips: 3`):
4. `lists tshirt-concepts and giftwrap-concepts when both libraries load`
5. `renders every giftwrap mode and script within 32,000 chars with all 8 quality rules` (force each mode, every
   script, check `errors` empty, `quality.passed`, each clip ≤ 32,000, and the gift-wrap category notes present — read
   the notes file at runtime, do not paste it)
6. `giftwrap montage renders three clips from the library recipes` (recipe ids read from the library json)
7. `anti-repeat history is read per template` (a `conceptHistory` spy: rendering giftwrap calls it with
   `giftwrap-concepts`, rendering T-shirt with `tshirt-concepts`; a giftwrap history full of one mode lowers that
   mode in giftwrap and leaves T-shirt plans identical to a render with empty history)
8. `weights and share set for giftwrap do not change T-shirt renders` (compare T-shirt text for 30 seeds before/after
   setting giftwrap weights/share)
9. `describeConcept routes by plan.libraryId`
10. `a missing giftwrap library leaves the T-shirt template unchanged and warns only for giftwrap` (override dir to a
    missing/broken folder)

`src/main/infra/config` tests:
11. `appends wrapping-paper to a stored category list that lacks it`
12. `keeps a stored list that already has a gift-wrap category untouched`

`src/main/ipc` / orchestrator tests:
13. `rejects giftwrap-concepts with the t-shirt category and tshirt-concepts with wrapping-paper`

`src/main/app/container` (or the settings IPC) tests:
14. `conceptWeightsByTemplate and conceptMultiShotShareByTemplate round-trip and reach the prompt service`

`src/renderer/src/screens/CreateVideo.test.tsx`:
15. `simple mode defaults to T-shirt with the T-shirt concept template`
16. `simple mode toggle to wrapping paper creates the job with wrapping-paper and giftwrap-concepts`
17. `simple mode hides the product toggle when the giftwrap template is not listed`

`src/renderer/src/screens/Admin.test.tsx`:
18. `concept weights panel saves giftwrap weights under conceptWeightsByTemplate and t-shirt under conceptWeights`

## Done when

- `npm test`, `npm run typecheck`, `npm run lint`, `npm run build` are green in your worktree.
- `tshirt-golden.test.ts` passes, and `git diff dev -- prompts/concepts/tshirt prompts/categories/apparel.md test/golden src/main/prompts/concepts/tshirt-golden.test.ts prompts/concepts/giftwrap prompts/categories/gift-wrap.md`
  is empty.
- The report lists the 18 tests above with their file paths, and the total test count before/after.
