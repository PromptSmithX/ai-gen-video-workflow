# GW-1 review — round 1: NOT accepted

You own every item below. Do not hand anything to the coordinator. One commit per numbered item (items 1–2 may share
a commit). Normal, readable formatting: no new one-line functions longer than ~120 characters, extract named helpers.
Keep all hard rules of `docs/tasks/GW-1-multi-library.md` (protected files, golden test, no `UPDATE_TSHIRT_GOLDEN`).

What is good and stays: the registry, the per-template loading loop, per-template history, the category append, the
simple-mode toggle markup. The six commits are fine as history; add new commits on top.

## Blocking

### 1. None of the 18 required tests exist
`git diff dev --stat` shows zero test files. The spec's 18 `it()` titles are mandatory, with those exact titles, in
the files named there. Each must fail if its feature breaks (e.g. test 8 must compare T-shirt texts before and after
setting giftwrap weights; test 7 must assert the spy was called with `'giftwrap-concepts'`). No `expect(true)`, no
"function exists" tests. Report each title with its file path.

### 2. Existing tests: 6 fail in your worktree (55 files, 555 passed / 6 failed / 8 skipped)
- `concept-guard.test.ts` and `test/e2e/concepts-orchestrator.test.ts` expect the old message. **The spec was wrong
  there — keep the old message.** For `tshirt-concepts` throw exactly
  `The T-shirt concept template is only available for the T-shirt category` (unchanged). For other templates use
  `The <template label> concept template is only available for the <category label> category` (e.g. "Wrapping paper"
  / "Wrapping Paper"). Put the message in one helper in `src/shared/concepts.ts` used by both the guard and the
  orchestrator. Do not edit those two tests.
- `config.test.ts` (4 tests about stored category lists): the new `wrapping-paper` append is intended. You are allowed
  to update only the expected lists in those 4 tests to include `wrapping-paper` appended **after** desk-calendar
  handling; keep every desk-calendar assertion. Say so in the report.
- After this, `npm test` in the worktree must be 0 failed.

### 3. Bug — Admin weights for the wrapper corrupt the T-shirt weights
`Admin.tsx`:
- The library `<select>` `onChange` calls `setConceptWeights(conceptWeightsByTemplate[id])`, overwriting the
  **T-shirt** state with wrapper values. Switching back keeps them; saving T-shirt then writes wrapper values (mode ids
  like `held-review` and `detail-tour` exist in both libraries).
- The weight `<input>` `onChange` (≈ line 875) always writes `setConceptWeights` (T-shirt state), while the table and
  save read `conceptWeightsByTemplate[selected]` for the wrapper → wrapper edits are lost and T-shirt state is changed.
- The share field has the same problem (switching sets the T-shirt share field from the effective share).
Fix: two helpers `weightsFor(templateId)` / `updateWeightsFor(templateId, updater)` (and the same for share). The
T-shirt state (`conceptWeights`, `conceptMultiShotShare`) is never touched while another library is selected.
Reset for the wrapper removes its key from the record (not `{}`).
Tests (add to `Admin.test.tsx`, besides required test 18):
- `editing giftwrap weights leaves the t-shirt weights unchanged after switching back`
- `switching the concept library selector does not change the saved t-shirt share`

### 4. Bug — resetting wrapper settings never reaches the prompt service
`container.ts` only loops over keys present in `conceptWeightsByTemplate` / `conceptMultiShotShareByTemplate`. When a
key is removed (or the record becomes null) the service keeps the old values until restart. Loop over **every
non-T-shirt registry id** and call `setConceptWeights(record?.[id] ?? null, id)` /
`setConceptMultiShotShare(record?.[id] ?? null, id)`, at startup and after `updateSettings`. Extract one private
method used by both places. Required test 14 must cover set → reset → the service is back to library weights.

### 5. Bug — a supplied plan from another library is rendered under the wrong template
`render()` with `templateId: 'giftwrap-concepts'` and `concept.plan.libraryId: 'tshirt-concepts'` calls
`activate(plan.libraryId)` and renders the T-shirt text while the job is stored as a wrapper job. A plan with an unknown
`libraryId` makes `loadedLib` null and then crashes in `validatePlanStructure(loadedLib, …)`.
Fix: if `plan.libraryId !== args.templateId`, return an error result (`text: ''`, error
`CONCEPT_PLAN_LIBRARY_MISMATCH`) without rendering. `renderConceptPlan` must not switch library on its own.
Test: `render rejects a supplied plan whose libraryId differs from the template`.

### 6. Hidden global state (`activate`)
`activate()` changes `loadedLib` / weights / share for everything that runs after it, so results depend on which
method ran last (e.g. `listTemplates()` ends with the wrapper active; `validateClipPrompts` then reports
`templateId: 'giftwrap-concepts'` for a T-shirt prompt). Rules:
- every public method that touches concept state activates its own template at entry (as `render` does);
- `validatePrompt` / `validateClipPrompts` must not read `activeTemplateId` (return `''`, as the IPC handler does);
- `listTemplates()`, `describeConcept()` and `getTemplate()` restore the previously active template before returning
  (or, better, use a local `const lib = libraries.get(id)` and don't activate at all).
Test: `listTemplates and describeConcept of a giftwrap plan do not change a following T-shirt render` (same seed,
same text and plan as a fresh service).

## Minor (fix in the same round)
7. `library.ts`: keep the old `FIXED_WARNING` text when `expectedId` is the T-shirt id; the new id-specific text only
   for other ids.
8. `ipc.ts`: the two `.refine(...)` one-liners → one named helper `isNonTshirtConceptTemplateId(id)` in
   `src/shared/concepts.ts`, used in both schemas and in Admin (no hard-coded `'tshirt-concepts'` strings in Admin —
   use `CONCEPT_TEMPLATE_ID`).
9. `service.ts`: the `montage_valid` check label says "Apparel videos require exactly three shots" also for the
   wrapper — use "Concept videos require exactly three shots" **only if** no existing test or the golden test asserts
   the old label; otherwise leave it.

## Done when
- `npm test` 0 failed; `npm run typecheck`, `npm run lint`, `npm run build` green.
- `npx vitest run src/main/prompts/concepts/tshirt-golden.test.ts` passes.
- `git diff dev -- prompts/concepts/tshirt prompts/categories/apparel.md test/golden src/main/prompts/concepts/tshirt-golden.test.ts prompts/concepts/giftwrap prompts/categories/gift-wrap.md`
  is empty.
- Report: commit list, the 18 + 4 new test titles with file paths, test totals before (555 passed / 6 failed / 8
  skipped) and after, and which existing tests you edited (only the 4 config tests are allowed).
