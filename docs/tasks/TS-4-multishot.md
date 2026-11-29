# TS-4 — Multi-shot concepts: 3–4 shots in one Muse generation

Read first: `docs/tasks/COMMON.md`, then `docs/tasks/TS-COMMON.md` (its rules apply, with the overrides below), then
`docs/prompts/tshirt-concepts.md`.

## Goal

Today every T-shirt concept script is one continuous 10-second take. This task adds:
- **Multi-shot scripts:** 3 or 4 shots joined by hard cuts, all inside ONE Muse generation.
- **Optional location changes** between shots.

The planner picks single or multi-shot with an admin-tunable **multi-shot share**. The libraries set the default to
70 %.

The Muse provider and its payload stay untouched: one prompt plus one image per generation, and no new request
fields.

## Overrides of TS-COMMON for this task

- **This task owns the contract changes in §1.** Edit `src/shared/*` exactly as specified there, and nothing else in
  `src/shared`.
- **Scope:**
  - the shared files from §1;
  - `src/main/prompts/**`;
  - `src/main/app/container.ts` (settings wiring only);
  - `src/renderer/**`;
  - `prompts/concepts/tshirt/**` (the placeholder library; this task may extend it as in §9);
  - `docs/prompts/tshirt-concepts.md`;
  - tests.
- **Do not touch** the orchestrator, the DB, migrations or the provider. No migration is needed: plans are stored as
  JSON in `jobs.creative_plan_json`.
- **Existing tests:** you may update an existing test only where one of these changes its expected value:
  - the new optional label fields;
  - the new summary text;
  - the new planner draw in §2.

  Never weaken an assertion.
- **Company files:** the company library is not in your worktree. Never create anything under `prompts/company/`.
  The company held-review multi-shot script and its patches are written by the lead.

## 1. Contract (`src/shared`)

`concepts.ts`:
- **Shot structures:**
  - `SHOT_STRUCTURES = ['single', 'two-shot', 'three-shot', 'four-shot']`;
  - `SHOT_COUNTS: Record<ShotStructure, number>` = 1 / 2 / 3 / 4;
  - `isMultiShot(s)`, which returns `s !== 'single'`.
- **`ConceptPresetPatchSchema`:** a zod discriminated union on `op`:
  - `{ op: 'replaceLine', find: string 1..500, replace: string 1..500 }`;
  - `{ op: 'replaceToEnd', fromLine: string 1..300, file: ConceptFileSchema }`.
- **`ConceptScriptSchema`** gains two optional fields:
  - `locations?: 1 | 2` (int 1..2; undefined means 1);
  - `presetPatches?: ConceptPresetPatch[]` (max 20; only valid on scripts of a preset mode).
- **`ConceptExtraLocationSchema`:** `{ sceneId: ConceptIdSchema, lightingId: ConceptIdSchema.nullable() }`.
- **`CreativePlanSchema`** gains `extraLocations?: ConceptExtraLocation[]` (max 1). Absent or `[]` means a single
  location, so stored plans stay valid.
- **`CreativePlanLabels`** gains two optional fields:
  - `shots?: string`, either `"1 shot"` or `"<n> shots"`;
  - `extraScenes?: string[]`, the labels of the extra locations in order.
- **`ConceptLibraryManifestSchema`** gains three optional fields:
  - `blocks.outputMultiShot?: ConceptFile`;
  - `shotMix?: { multiShotShare: int 0..100 }`;
  - `shotForbiddenPhrases?: { single: string[], multi: string[] }` (each phrase 1..200 characters, at most 50 per
    list, each list defaulting to `[]`).
- **`ConceptShotMixSummary`:** `{ defaultShare: number; share: number }`.

`prompt.ts`:
- `PromptTemplateSummary.conceptShotMix?: ConceptShotMixSummary`, set on the concept template only.

`services.ts`:
- `PromptService.setConceptMultiShotShare(share: number | null): void`. `null` means the library default. Anything
  that is not an integer in 0..100 is treated as `null`.

`config.ts`:
- `AdminSettings.conceptMultiShotShare?: number | null`. Document it like `conceptWeights`.

`ipc.ts`:
- `UpdateSettingsInput` gains `conceptMultiShotShare`: `z.number().int().min(0).max(100).nullable()`, optional,
  following the `conceptWeights` pattern.
- Expose the field wherever the settings view exposes `conceptWeights`.

## 2. Planner (`src/main/prompts/concepts/planner.ts`)

`PlanConceptInput` gains:
- `multiShotShare?: number | null`;
- `isScriptAvailable?: (modeId, scriptId) => boolean` (default: every script is available).

Mode selection is unchanged. Inside every draw (the existing `drawOptions`, so anti-repeat redraws behave the same),
work in this exact order:
1. **Shot class.**
   - Compute `share = input.multiShotShare ?? manifest.shotMix?.multiShotShare ?? 0`.
   - **Only if** the selected mode has available, weight > 0 scripts of both classes, consume one draw:
     `wantMulti = rng() * 100 < share`.
   - Otherwise do not call `rng()`. The class is whichever class exists, so libraries without multi-shot scripts plan
     exactly as before.
2. **Script.** Pick from the available, weight > 0 scripts of that class, using the existing weighted pick. If the
   class is empty, use the other class. If both are empty, return the existing error.
3. **Options.** Scenes, then lighting, then casts, then moods, exactly as today.
4. **Extra location.** Only when `script.locations === 2`:
   - Candidates are the mode's scenes other than the chosen scene, keeping only those for which a compatible
     lighting exists. A scene qualifies automatically when the mode's lighting list is empty.
   - If there is a candidate, pick one uniformly. Then pick its lighting uniformly among the compatible lighting of
     the mode, or set it to `null` when the mode lists no lighting.
   - If there is no candidate, redraw the script among the same class's scripts with one location, then the other
     class's.
5. **Result.** Set `extraLocations` only when it is non-empty. A single-location plan keeps today's exact shape.

The anti-repeat combo key and `forcedMode` are unchanged. There is no forcing of the shot class: for testing, an
admin sets the share to 0 or 100.

## 3. Preset patches and script availability

Add a pure `applyPresetPatches(body, patches, readFile)` in `src/main/prompts/concepts/`, returning
`{ text } | { error }`. It works on the body with CRLF converted to LF, split into lines, and applies the patches in
array order to the evolving text:
- **`replaceLine`:** exactly one line whose `trimEnd()` equals `find`. That line is replaced by `replace`.
- **`replaceToEnd`:** exactly one line whose `trimEnd()` equals `fromLine`. That line and every line after it are
  replaced by the patch file's text, trimmed.
- **Errors:** zero matches or more than one match is an error. The error must not quote the body.

Availability, in `service.ts`:
- A preset-mode script with `presetPatches` is available only if `applyPresetPatches` succeeds on the current preset
  body.
- A mode is available while at least one of its scripts is available, on top of the existing preset check.
- When a patched script is disabled, set the existing safe `conceptLibraryWarning` (only if it is empty) to
  `"A multi-shot script was disabled because its preset text changed"`. Include no paths and no text.
- Pass the availability function to every planning call.

The loader (`library.ts`) reads `blocks.outputMultiShot` and every `replaceToEnd.file` with the existing path
safety. It also validates and rejects the library with a clear error when:
- a multi-shot script exists in a composed mode but `outputMultiShot` is missing;
- `presetPatches` appears on a script of a composed mode;
- a script has `locations: 2` while its mode has fewer than 2 scenes.

## 4. Composer (`composer.ts`)

Composed branch:
- **Output block:** `texts.output` for a `single` plan, otherwise `texts.outputMultiShot`.
- **Environment with an extra location:** the section becomes the following. Omit a lighting that is null.
  ```
  <sections.environment>

  ### LOCATION A

  <scene A text>

  <lighting A text>

  ### LOCATION B

  <scene B text>

  <lighting B text>
  ```
- **Without an extra location:** the output must be byte-identical to today.

Preset branch:
- Apply the script's `presetPatches` to the preset body first.
- With an extra location, replace the single scene text with
  `### LOCATION A\n\n<scene A text>\n\n### LOCATION B\n\n<scene B text>`, placed after the cast text.
- Without patches and without an extra location, the output must be byte-identical to today.

## 5. Checks (`checks.ts`)

- **`options_allowed`** also requires all of the following:
  - extra scenes are in `mode.scenes`;
  - extra lighting is in `mode.lighting`, or `null` when the mode lists none;
  - the extra scene differs from the main scene;
  - `extraLocations.length === (script.locations ?? 1) - 1`.
- **`options_compatible`:** every extra (scene, lighting) pair satisfies the compatibility rules.
- **`script_in_mode`:** also fails when the script is unavailable.
- **`no_forbidden_phrases`:** also applies `shotForbiddenPhrases.single` to single plans and
  `shotForbiddenPhrases.multi` to multi-shot plans, in both composed and preset modes.

## 6. Labels (`describe.ts`)

- `labels.shots` comes from `SHOT_COUNTS`.
- `labels.extraScenes` comes from the extra scene labels.
- `summary`:
  - unchanged for single-shot, single-location plans;
  - for multi-shot plans, insert ` · <n> shots` right after the mode label;
  - with an extra location, the scene part reads `Scene A → Scene B`.

## 7. Service and settings

- Implement `setConceptMultiShotShare`.
- `listTemplates()` sets `conceptShotMix: { defaultShare: manifest.shotMix?.multiShotShare ?? 0, share: <effective> }`
  on the concept template.
- Every planning path must pass the effective share and script availability: preview, createJob without a plan,
  retries and the held-review fallback.
- `generateOverviewBody` must also list the share and each mode's script counts by class (single and multi).
- `container.ts`:
  - add `conceptMultiShotShare` to `getEffectiveAdminSettings` and to `updateSettings`; both list their fields one
    by one, next to `conceptWeights`;
  - call `prompts.setConceptMultiShotShare(...)` at startup and after every update, in the same places as
    `setConceptWeights`.

## 8. UI (`src/renderer`)

- **Admin → concept card:**
  - Add a number input labelled **"Multi-shot share (%)"** (0–100). Its placeholder or hint shows
    `conceptShotMix.defaultShare`.
  - Save calls `updateSettings({ conceptMultiShotShare })`; Reset sends `null`.
  - In the stats, add rows for **1 shot** and **Multi-shot** with total, approved and rejected counts. Group by
    `labels.shots`; treat a missing value as `"1 shot"`.
- **CreateVideo concept card:** show `labels.shots`, and the scenes as `A → B` when there is an extra location.
- **Queue and Library:** they already show `summary`, so no other change is needed there.
- Add keys to `en.ts`, and support the setting and the labels in `fake-api.ts`.

## 9. Placeholder library (`prompts/concepts/tshirt/`)

Bump `version` to `placeholder-v2`. Keep the PLACEHOLDER conventions of the existing files: short text, banner rules.

Add:
- `output-multishot.md`, which must contain `HARD CUT`, plus `blocks.outputMultiShot`;
- `"shotMix": { "multiShotShare": 70 }`;
- `"shotForbiddenPhrases": { "single": ["HARD CUT"], "multi": ["continuous, uninterrupted", "no scene cuts"] }`;
- for every composed mode, one multi-shot script `scripts/<mode>/multi-*.md` with this structure:
  - `four-shot` for try-on and detail-tour;
  - `three-shot` for the other modes.
- one more `locations: 2` script each for flat-lay, hanger, try-on, mirror-ootd and lifestyle.

Also:
- Add the new structures to each mode's `shotStructures`.
- No held-review multi-shot script in the placeholder. Its preset is the company Master, so held-review cannot
  render in CI anyway.
- Composed placeholder text must pass every check:
  - no single-take phrase in multi-shot texts;
  - no `HARD CUT` in single texts.

  If the existing placeholder single files contain a `multi` phrase that would appear in a multi-shot plan, move
  that sentence into the single scripts.

## 10. Docs

Update `docs/prompts/tshirt-concepts.md` with:
- the new manifest fields;
- the output block chosen by shot class;
- the LOCATION A / B layout;
- the planner order from §2;
- preset patches;
- the share setting.

## Required tests

- **Planner** (on the placeholder library):
  - over 5,000 seeds the multi-shot rate is about the share (±3 %) at share 0, 70 and 100;
  - a mode with only single scripts never draws the class and plans exactly as before;
  - the fallback to the other class works;
  - an extra scene always differs from the main scene and is tag-compatible with its lighting;
  - the same seed and history give the same plan.
- **`applyPresetPatches`:**
  - a `replaceLine` hit;
  - a miss and a duplicate, both errors;
  - `replaceToEnd`;
  - patches applied in order;
  - an error never contains body text.
- **Service** (synthetic preset body, via a test template):
  - a patched script renders the patched text;
  - a changed body disables only that script and sets the warning;
  - the unpatched single script still renders byte-identically.
- **Composer and checks:**
  - the output block matches the class;
  - LOCATION A / B layout;
  - every new `options_allowed`, `options_compatible`, `script_in_mode` and forbidden-phrase failure is detected.
- **Exhaustive placeholder test** (extend `exhaustive.test.ts`): every valid combination, including extra locations,
  is ≤ 32,000 chars, passes quality 8/8, has no forbidden phrase for its class, and renders deterministically.
  Keep the company `skipIf` test working; it must also iterate extra locations.
- **`describe`:** shots and extra scene labels; the single-shot summary is unchanged.
- **Settings:** `setConceptMultiShotShare` is applied at startup and after `updateSettings`. Follow the existing
  container and settings tests.
- **UI:**
  - the Admin share input saves `{ conceptMultiShotShare }` and Reset sends `null`;
  - the stats are split by shot class;
  - the concept card shows shots and `A → B`.

## Done criteria

- `npm run typecheck`, `npm run lint` and `npm test` are green in your worktree.
- All work is committed on your branch, and `git status` is clean **before** you report done. Do not push or merge.
- Your report lists the changed areas and the test counts, and anything you could not do.
