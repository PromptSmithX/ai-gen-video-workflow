# GW-1 review — round 2: NOT accepted (tests are the blocker)

You own every item. Do not hand anything to the coordinator. One commit per numbered item. Keep all hard rules of
`docs/tasks/GW-1-multi-library.md`. Do not touch production code except item 1 and item 6.

Accepted from round 1: the container `applyConceptSettings`, the plan/library mismatch check, the restore of the
active template, the guard messages, the 4 config test edits, the loader warning.

The rule from the spec, again: **a test must fail if the feature it names breaks.** For every test below, before you
commit it, temporarily break the feature (revert the fix / change the line) and confirm the test goes red; then
restore. In your report, name for each test the line you broke and that it failed.

## 1. Bug still open — saving the wrapper share saves the T-shirt value
`Admin.tsx:400` `handleSaveConceptShare` reads `conceptMultiShotShare` (T-shirt state). With the wrapper selected it
must save `shareFor(selectedConceptTemplateId)`. The reset-share button and the reset-weights handler must likewise
remove only the selected wrapper key from the record (reset weights currently writes `{}` for the key; remove the key).

## 2. Admin tests are tautologies — rewrite all three (`Admin.test.tsx`)
The three new tests assert on object literals they create themselves and never render `Admin`. Rewrite them by
rendering the Admin screen the way the existing tests in that file do (see the tests around lines 183–320 that mock
`prompts.listTemplates` with `conceptModes` and `admin.getSettings` / `admin.updateSettings`). Mock `listTemplates`
with BOTH `tshirt-concepts` and `giftwrap-concepts` summaries (both having a mode `held-review`, different weights) and
settings with `conceptWeights` and `conceptWeightsByTemplate`.
- `concept weights panel saves giftwrap weights under conceptWeightsByTemplate and t-shirt under conceptWeights`:
  select the wrapper in `#concept-template-select`, change a weight input, click save → assert the `updateSettings`
  call argument has `conceptWeightsByTemplate['giftwrap-concepts']` with the new value and no `conceptWeights` key;
  switch to T-shirt, save → argument has `conceptWeights` and no `conceptWeightsByTemplate`.
- `editing giftwrap weights leaves the t-shirt weights unchanged after switching back`: edit the wrapper `held-review`
  input, switch back to T-shirt, assert the T-shirt `held-review` input still shows the T-shirt value and saving sends
  it unchanged.
- `switching the concept library selector does not change the saved t-shirt share`: the share input is only rendered
  when `conceptShotMix.requiredClips` is absent — mock accordingly. Set wrapper share 15, save → `updateSettings`
  gets `conceptMultiShotShareByTemplate: { 'giftwrap-concepts': 15 }` and no `conceptMultiShotShare`; switch back →
  T-shirt input shows the T-shirt value. (This test must fail on today's `Admin.tsx:400`.)

## 3. CreateVideo tests do not render CreateVideo — rewrite all three (`CreateVideo.test.tsx`)
Render `<CreateVideo isAdmin={false} … />` (simple mode) like the existing tests in that file (around line 45–60),
with `catalog.listCategories` returning `t-shirt` and `wrapping-paper` and `prompts.listTemplates` returning both
concept templates.
- `simple mode defaults to T-shirt with the T-shirt concept template`: the first `prompts.preview` call has
  `categoryId: 't-shirt'` and `templateId: 'tshirt-concepts'`.
- `simple mode toggle to wrapping paper creates the job with wrapping-paper and giftwrap-concepts`: click the
  "Wrapping paper" button in `[data-testid="simple-product-toggle"]`, upload, Generate → the `jobs.create` argument
  has `categoryId: 'wrapping-paper'` and `templateId: 'giftwrap-concepts'`, and the preview after the click used them
  too.
- `simple mode hides the product toggle when the giftwrap template is not listed`: only `tshirt-concepts` listed →
  `queryByTestId('simple-product-toggle')` is null, and the form still works for T-shirt.

## 4. `giftwrap-service.test.ts` — strengthen
- `renders every giftwrap mode and script …`: today it renders one seed per mode and never uses `script`
  (`expect(script.id).toBeTypeOf('string')` is filler). Render each script through an explicit single-clip plan
  (`concept: { plan }` with that `modeId`/`scriptId` and the mode's first scene/cast/lighting/mood; service WITHOUT
  `requiredMontageClips`), assert no errors, `quality.passed`, every 8 checks passed, `chars <= 32000`, and that the
  text contains the gift-wrap notes read at runtime from `prompts/categories/gift-wrap.md` (first line). Also assert the
  text contains the script file's first heading read at runtime.
- `anti-repeat history is read per template`: keep the spy-argument asserts and add the second half from the spec — a
  giftwrap history of 20 plans all with mode `roll-unroll` makes `roll-unroll` rarer over 40 seeds than with empty
  history, and T-shirt renders for 10 seeds are identical with that history vs. an empty one.
- `weights and share set for giftwrap do not change T-shirt renders`: 30 seeds, not 1, and also assert the giftwrap
  weights had an effect (with `roll-unroll` weight 0 and share 0 the giftwrap plans never pick it in 30 seeds), so the
  test cannot pass vacuously. Use a service without `requiredMontageClips` for the share part.
- Every test: `adminDir` must be a fresh `fs.mkdtempSync(path.join(os.tmpdir(), …))`, never `<repo>/.test-admin`.
  Delete any `.test-admin` folder you created in the repo.

## 5. `container.test.ts` does not test the container
It calls the prompt service directly, so the container bug from round 1 would not be caught. Test
`applyConceptSettings` behaviour through the container: if constructing `AppContainer` is impractical, extract the
logic to an exported pure function `applyConceptSettings(prompts, settings)` in `src/main/app/concept-settings.ts`,
use it from the container, and test it with a fake `prompts` that records calls: set wrapper weights → called with
`('giftwrap-concepts')`; settings without the key → called with `(null, 'giftwrap-concepts')`.

## 6. `src/shared/concepts.test.ts` — test 1 must check both directions
Add `conceptTemplateIdForCategory('t-shirt') === 'tshirt-concepts'`, `isConceptPairValid` true for both correct pairs,
and `getConceptTemplateDef('giftwrap-concepts')?.dir === 'giftwrap'`.

## Done when
- `npm test` 0 failed, typecheck, lint, build green; golden test passes; protected-file diff empty.
- Report: commits; for each test in items 2–6 the line you broke to see it fail; totals (round 1: 57 files, 582
  passed, 8 skipped).
