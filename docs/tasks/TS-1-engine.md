# TS-1 — Concept engine: library loader, planner, composer, checks, PromptService integration

Read `docs/tasks/COMMON.md`, then `docs/tasks/TS-COMMON.md`, then `docs/prompts/tshirt-concepts.md` (all of it). Also
read `docs/tasks/W2-prompts.md` and the existing code in `src/main/prompts/` (`service.ts`, `renderer.ts`,
`quality.ts`, `prompts.test.ts`) and `src/shared/concepts.ts` + `src/shared/concepts.test.ts`.

## You own
- `src/main/prompts/**` (new folder `src/main/prompts/concepts/`)

## Build

All modules are pure and deterministic: no `Math.random`, no clock, no logging of prompt text.

1. **`concepts/rng.ts`**
   - `createRng(seed: number): () => number` is mulberry32 and returns floats in [0, 1).
   - `randomSeed(): number` uses `crypto.randomInt(0, 2 ** 32)`.
   - `nextSeed(rng): number` returns `Math.floor(rng() * 2 ** 32)`.

2. **`concepts/library.ts`: `loadConceptLibrary(dir)`**
   - Returns `{ library: LoadedConceptLibrary } | { warning: string }`.
   - Read `library.json`, parse it with `ConceptLibraryManifestSchema`, then enforce:
     - `manifest.id === CONCEPT_TEMPLATE_ID`;
     - unique ids for modes, for each option kind, and for each mode's scripts;
     - every id a mode allows exists in `options.<kind>`;
     - a composed mode (`block`) has a block file with the three markers `<!-- OPENING -->`, `<!-- RULES -->`,
       `<!-- AVOID -->`, each on its own line, in that order, with non-empty sections. Marker lines are dropped;
     - every script of a composed mode has a `file`; a preset mode has its `variation` file;
     - `script.shotStructure ∈ mode.shotStructures`;
     - `core` contains exactly one `{{category_rules}}`. No other `{{` or `}}` appears anywhere (rest of core,
       negatives, output, sections, scripts, variation, option texts);
     - every mode has at least one combination that satisfies `compatibility`.
   - File safety:
     - resolve each file inside `fs.realpathSync(dir)` and reject anything that resolves outside it
       (`..`, absolute, symlink or junction);
     - each file is at most 64 KiB; strip a UTF-8 BOM; normalize `\r\n` to `\n`.
   - Any failure returns the fixed warning `'Concept library could not be loaded'`. Never put paths or raw errors in
     it.
   - `LoadedConceptLibrary` holds the manifest, the texts (`core`, `negatives`, `output`), each composed mode's
     `{ opening, rules, avoid }`, each preset mode's variation text, and each script's text keyed by mode + script
     id.

3. **`concepts/planner.ts`: `planConcept(lib, input)`**
   - `input: { seed, history, weights, forceModeId?, fixedModeId?, isModeAvailable }` returns `CreativePlan` or
     `{ error }`.
   - Steps (one `createRng(seed)` stream, consumed in this fixed order):
     1. `recent = history.filter(p => p.libraryId === manifest.id).slice(0, antiRepeat.window)`, newest first.
     2. **Mode.**
        - `forceModeId`: that mode, `forcedMode: true`. Unknown or unavailable → `{ error }`.
        - `fixedModeId` (internal fallback, see step 6 of §4): that mode, `forcedMode: false`.
        - Otherwise, the weight is `weights?.[id] ?? mode.weight`, or 0 when `!isModeAvailable(id)`. Let `i` be the
          index of the first plan in `recent` with this mode. `i === 0` → × `lastPenalty`;
          `0 < i < recentCount` → × `recentPenalty`. Then pick by weight with `rng()`.
        - Total weight 0 → `held-review` if available, else the first available mode in manifest order. None
          available → `{ error: 'No concept mode is available' }`.
     3. **Options**, up to `antiRepeat.comboAttempts` draws:
        - script by `weight` (all 0 → first script);
        - then scene, lighting, cast and mood in that order. Each one is picked uniformly
          (`list[Math.floor(rng() * list.length)]`) from the mode's allowed ids, after removing ids that break a
          `compatibility` rule with an option already chosen;
        - an empty allowed list gives `null`;
        - accept the first draw whose `${mode}|${script}|${scene}|${cast}` is not in the newest
          `antiRepeat.comboWindow` plans of `recent`. If every draw collides, use the first draw.
     4. `shotStructure = script.shotStructure`. `libraryId` / `libraryVersion` come from the manifest. `seed` is the
        input seed.
   - Same inputs ⇒ the same plan, always.

4. **`concepts/checks.ts`**
   - `validatePlanStructure(lib, plan, isModeAvailable) → ConceptCheck[]` covers:
     - `library_matches`: id and version;
     - `mode_available`: the mode exists and is available. A forced plan may use a weight-0 mode, but never an
       unavailable one;
     - `script_in_mode`;
     - `options_allowed`: each non-null id is in the mode's list; null only when that list is empty;
     - `options_compatible`;
     - `shot_structure_allowed`: equals `script.shotStructure` and is in `mode.shotStructures`.
   - `checkConceptPlan(lib, plan, { text, maxChars, quality, isModeAvailable }) → ConceptCheckReport` returns the
     six checks above plus three more, always in the `ConceptCheckId` order:
     - `no_forbidden_phrases`, case-insensitive on the final text. A composed mode uses
       `composedForbiddenPhrases` ∪ `mode.forbiddenPhrases`; a preset mode uses only `mode.forbiddenPhrases`;
     - `within_length`: `text.length ≤ maxChars`;
     - `quality_passed`: `quality.passed`.
   - Labels are short English sentences (e.g. "No wording from other presentation modes").

5. **`concepts/composer.ts`: `composeConceptBody(lib, plan, presetBody: string | null): string`**
   - **Preset mode:** `[presetBody, variation, cast.text, scene.text]`, nulls dropped, trimmed, joined with blank
     lines. There is no `{{category_rules}}`, so the renderer appends the apparel notes at the end, as it does today.
   - **Composed mode:**
     `[opening, core, rules, mood && sections.mood + '\n\n' + mood.text, cast && sections.cast + '\n\n' + cast.text,
     (scene || lighting) && sections.environment + '\n\n' + [scene.text, lighting.text].join('\n\n'), script,
     negatives + '\n\n' + avoid, output]`, nulls dropped, trimmed, joined with `'\n\n'`.

6. **`concepts/describe.ts`: `describePlan(lib, plan): ConceptDescription`**
   - Labels come from the library; an unknown id falls back to the raw id.
   - `summary = [mode, scene, cast, lighting].filter(Boolean).join(' · ')`.

7. **`service.ts` integration** (replace the `TODO(TS-1)` stubs)
   - **New options:** `conceptLibraryDir?: string | null` and `conceptHistory?: () => CreativePlan[]`.
     - `null` means no library.
     - A string means that dir.
     - `undefined` means `<builtinDir>/company/concepts/tshirt` if its `library.json` exists, else
       `<builtinDir>/concepts/tshirt` if that one exists.
     - A company library that exists but fails to load gives **no** concept template plus the warning. It must never
       fall back to the placeholder.
     - Expose `readonly conceptLibraryWarning: string | null` on `PromptServiceInstance`.
   - **Virtual template.** Keep it out of the `templates` array, so default resolution and admin versioning are
     untouched.
     - `listTemplates()` appends `{ id: CONCEPT_TEMPLATE_ID, version, title, isPlaceholder: manifest.placeholder,
       source: placeholder ? 'builtin' : 'company', isDefault: true, createdAt: null, note, conceptModes }`.
     - `conceptModes` reflects the current `setConceptWeights` and preset availability. A preset mode is available
       when a template with `preset.templateId` is loaded.
   - **`getTemplate(CONCEPT_TEMPLATE_ID, v?)`**
     - A `v` that differs from `manifest.version` throws `TEMPLATE_NOT_FOUND`.
     - `body` is a generated read-only overview: title, version, then one line per mode with label, weight, risk and
       "preset tshirt-review" or the number of scripts, ending with "Edit the library files, not this text". No
       `{{`.
   - **`render(args)` for the concept template.** Other templates are unchanged.
     1. With no library, return `errors: ['Concept library is not loaded']` and `text: ''`.
     2. When `args.concept.plan` is given, run `validatePlanStructure`. If any check fails, return `text: ''`,
        `errors: ['Concept plan is no longer valid — refresh the preview']`, and `concept` with those checks.
        **Never re-plan a supplied plan.**
     3. Otherwise plan with these inputs:
        - `seed = args.concept?.seed ?? randomSeed()`;
        - `history = conceptHistory?.() ?? []`;
        - the current weights;
        - `forceModeId`.
     4. Compose the body, then run the existing `renderPrompt`:
        - same variables, `maxChars` and duration/aspect handling as every template;
        - `categorySnippet` is the apparel notes, loaded via `loadCategorySnippet(args.categoryGroup)`.
     5. Run `checkConceptPlan`.
     6. If the plan was planned here (not supplied, not forced) and the checks fail:
        - re-plan up to 5 times, with seeds from `nextSeed(createRng(seed))`;
        - then try `fixedModeId: 'held-review'`;
        - keep the first plan that passes.
     7. Return `{ ...rendered, templateId: CONCEPT_TEMPLATE_ID, templateVersion: manifest.version,
        isPlaceholder: manifest.placeholder, concept: { plan, ...describePlan(lib, plan), checks } }`. When the
        checks still fail, also append `CONCEPT_CHECK_FAILED: <failed ids>` to `errors`.
   - **Other methods:**
     - `setConceptWeights(w)` stores the weights after `ConceptWeightsSchema.safeParse`; invalid input becomes
       `null`.
     - `describeConcept(plan)` returns `describePlan` when a library with `plan.libraryId` is loaded, else `null`.
     - `saveTemplateVersion({ id: CONCEPT_TEMPLATE_ID, … })` throws
       `PodError('INVALID_STATE', 'The concept template is edited as library files, not in Admin')`.
     - `setDefault(CONCEPT_TEMPLATE_ID, manifest.version)` is a no-op; any other version throws
       `TEMPLATE_NOT_FOUND`.
   - **Determinism:** rendering with `concept.plan = previous.concept.plan` gives exactly the previous text. That is
     the preview == sent guarantee.

8. **Exports.** Export the new pieces from `src/main/prompts/concepts/index.ts` and `src/main/prompts/index.ts`.

## Required tests (new `src/main/prompts/concepts/*.test.ts`; existing `prompts.test.ts` stays green)

All tests use the placeholder library through `conceptLibraryDir: path.resolve('prompts/concepts/tshirt')`, unless
they are the company test.

**rng**
- Deterministic sequences, values in [0, 1), and `randomSeed` stays within the uint32 range.

**Loader**
- The placeholder library loads.
- Each of these gives the fixed warning and no template, using temp-dir copies:
  - a broken manifest;
  - an unknown option id in a mode;
  - a missing file;
  - `../` in a path;
  - a `{{sku}}` in a script;
  - a second `{{category_rules}}`;
  - a missing marker;
  - a mode with no compatible combination.
- A broken company dir next to a valid placeholder → no concept template (no fallback).

**Planner**
- Same input gives the same plan; 50 seeds give ≥ 4 distinct modes.
- With empty history, 20,000 seeds match the normalized weights within ±1.5 percentage points.
- Weight 0 is never picked; all zero → `held-review`.
- A forced mode wins even at weight 0. An unavailable forced mode → error.
- `history = [plan(flat-lay)]` lowers the flat-lay share to about 0.25× its no-history share (tolerance ±0.05).
- An exact combo in history is avoided when the mode has alternatives.
- Across 5,000 seeds no plan breaks the allowed lists or the compatibility rules.

**Composer**
- The block order is asserted by the index of each part in the text.
- The apparel notes appear at the core's slot.
- A preset mode (build a temp library whose held-review is `preset: { templateId: 'product-review', … }`):
  - the text starts with that template's body verbatim and ends with the apparel notes;
  - the variation, cast and scene texts are present.

**Checks**
- Each of the 9 checks fails on a crafted plan or text and passes on a good one.

**Exhaustive (placeholder)**
- For every mode × script × allowed scene × cast × lighting × mood combination that satisfies the compatibility
  rules, render through the service with that plan:
  - `errors` is empty, `quality.passed` is true and `chars ≤ 32000`;
  - forbidden phrases are absent;
  - rendering again with the returned plan gives an identical text.

**Company** (`it.skipIf` when `prompts/company/concepts/tshirt/library.json` or
`prompts/company/tshirt-review-v2.md` is missing)
- Run the same exhaustive test with `companyMasterPath` set to the company Master.
- Held-review text starts with the `tshirt-review` body and contains its two-garment heading.
- No composed mode contains `composedForbiddenPhrases`.

**Service**
- `listTemplates()` includes the concept template with 8 `conceptModes`. Weights follow `setConceptWeights`, and a
  missing preset template shows the mode as `available: false`.
- The `getTemplate` overview has no `{{`.
- `saveTemplateVersion` is refused for the concept id.
- `describeConcept` returns labels and summary; with an unknown library id it returns `null`.
- A supplied plan with a wrong version, an unknown mode, a disallowed option or an incompatible pair gives the
  "no longer valid" error and is never re-planned.
- No concept library (`conceptLibraryDir: null`) → the template is absent and all existing behaviour is unchanged.

## Definition of done
`npm run typecheck`, `npm run lint`, `npm test` pass; only owned paths changed vs `dev`; `worker_done` report with test
counts and a short note on the planner's measured weight error.
