# TS-5 — Montage: one T-shirt video stitched from 2–4 single-take clips

Read first, in this order:
1. `docs/tasks/COMMON.md`;
2. `docs/tasks/TS-COMMON.md` (its rules apply, with the overrides below);
3. `docs/prompts/tshirt-concepts.md`;
4. `docs/tasks/TS-4-multishot.md`, which describes the shot-class engine this task builds on.

## Why

TS-4 asked Muse for 3–4 shots joined by hard cuts inside one generation. Live tests show that Muse ignores the cuts:
every generation is one continuous 10-second take. The way that works is to make several generations and stitch them
together.

The app already does this for one category. The two-clip desk-calendar template (`calendar-review-2clip`) generates
clip A, then clip B, and joins them with `VideoStitcher`. This task generalises that pipeline to N clips (2–4) for
the T-shirt concept template:
- A **montage plan** lists 2–4 clips. Each clip is a normal single-take plan of a different presentation mode.
- Each clip prompt is exactly the single-take prompt that mode already produces. There is no new prompt text.
- The job generates the clips one after another: one Muse generation each, with the same mockup image each time. It
  keeps a time window of each 10-second clip and joins the windows with hard cuts into one video.

The Muse provider and its payload stay untouched: one prompt plus one image per generation, and no new request fields.

## Overrides of TS-COMMON for this task

- **This task owns the contract changes in §1.** Edit `src/shared/*` exactly as specified there, and nothing else in
  `src/shared`. The only other allowed shared edits are comments: the comments on `Job.segment` and on the
  `DOWNLOADING` transition in `job-state.ts` may mention montage jobs.
- **Scope:**
  - the shared files from §1;
  - `src/main/prompts/**`;
  - `src/main/app/job-orchestrator.ts`;
  - `src/main/infra/media/stitch.ts`;
  - `src/main/infra/db/migrations.ts` and `src/main/infra/db/repositories/job-repository.ts`;
  - `src/main/ipc/**`, only to pass the new validate field;
  - `src/renderer/**`;
  - `test/helpers/**` (new);
  - `docs/prompts/tshirt-concepts.md`;
  - tests.
- **Do not touch:**
  - the Muse provider (`src/main/providers/**`);
  - the compositor;
  - `src/main/app/container.ts`: the stitcher wiring stays as it is;
  - the tracked placeholder library `prompts/concepts/tshirt/**`. The TS-4 tests depend on it, so montage tests use
    the fixture from §10.
- **The calendar flow does not change.** These keep their exact behaviour and output, and all calendar tests stay green
  without edits:
  - `isTwoClipJob`, `finishClipA`, `splitTwoClipPrompt`, `TWO_CLIP_MARKER`;
  - `segmentAPath`;
  - `buildStitchArgs` and `VideoStitcher.stitch`.
- **Existing tests:**
  - You may update an existing test only where the new `Job.segmentClips` field or the new `montage_valid` check id
    changes an expected value, for example a `toEqual` on a whole Job object.
  - Never weaken an assertion.
  - Existing planner tests on the placeholder library must pass unchanged.
- **Company files:** never create anything under `prompts/company/`. The lead writes the company library's montage
  settings after the merge.

## 1. Contract (`src/shared`)

`concepts.ts`:
- **Clip limits:** `MONTAGE_MIN_CLIPS = 2` and `MONTAGE_MAX_CLIPS = 4`.
- **`ConceptMontageWindowSchema`:** `z.object({ from: z.number().min(0).max(60), to: z.number().min(0).max(60) })`,
  refined so that `to - from >= 1`. The values are seconds inside the 10-second source clip. Type:
  `ConceptMontageWindow`.
- **`ConceptScriptSchema`** gains `montageWindow?: ConceptMontageWindow`.
- **`ConceptMontageRecipeSchema`:**
  - `id: ConceptIdSchema`;
  - `label`: string, 1..100 characters;
  - `weight`: number, 0..1000;
  - `clips`: an array of 2..4 items, each `{ modes: ConceptIdSchema[] }` with 1..20 modes.

  Type: `ConceptMontageRecipe`.
- **`ConceptLibraryManifestSchema`** gains an optional `montage`:
  - `sourceSeconds`: number, greater than 0 and at most 60;
  - `defaultWindow: ConceptMontageWindow`;
  - `recipes: ConceptMontageRecipe[]`, with 1..20 items.
- **`ConceptMontageClipSchema`:** all ids are `ConceptIdSchema`. Type: `ConceptMontageClip`.
  - `modeId` and `scriptId`;
  - `sceneId`, `castId`, `lightingId` and `moodId`, each nullable;
  - `window: ConceptMontageWindowSchema`.
- **`CreativePlanSchema`** gains `montage?: { recipeId: ConceptIdSchema, clips: ConceptMontageClip[] }`, with 2..4
  clips. An absent `montage` means a normal plan, so stored plans stay valid.
- **`isMontagePlan(plan): boolean`** returns `(plan.montage?.clips.length ?? 0) >= MONTAGE_MIN_CLIPS`.
- **`montageClipPlan(plan, index): CreativePlan`** returns the single-take plan of clip `index`:
  - `libraryId`, `libraryVersion` and `seed` from `plan`;
  - the clip's `modeId`, `scriptId`, `sceneId`, `castId`, `lightingId` and `moodId`;
  - `shotStructure: 'single'` and `forcedMode: false`;
  - no `extraLocations` and no `montage`.
- **`CreativePlanLabels`** gains `clips?: Array<{ mode: string; script: string; scene: string | null; cast: string | null }>`.
  It is set on montage plans only.
- **`ConceptView`** gains `clipChars?: number[]`. It is set on montage plans only, and holds the character count of
  each clip prompt in order.
- **`ConceptCheckId`** gains `'montage_valid'`.
- **`ConceptShotMixSummary`** gains `montage: boolean`, which is true when the library defines `montage`.

`prompt.ts`:
- **`MONTAGE_PROMPT_MAX_CHARS`** = `MONTAGE_MAX_CLIPS * PROMPT_TEXT_MAX_CHARS + 1000`.
- **`montageClipMarker(n, total)`** returns `===== CLIP <n>/<total> =====`.
- **`joinMontagePrompt(parts: string[]): string`.** For each part `i` (1-based), write the marker line, an empty line
  and the trimmed part. Parts are separated by one empty line. For two parts the result is
  `"===== CLIP 1/2 =====\n\nA\n\n===== CLIP 2/2 =====\n\nB"`.
- **`splitMontagePrompt(text: string, expected: number): string[] | null`.**
  - It converts CRLF to LF first.
  - A marker line is a line whose `trim()` matches `/^===== CLIP (\d+)\/(\d+) =====$/`.
  - It returns the trimmed parts only when all of these hold; otherwise it returns `null`:
    - there are exactly `expected` marker lines;
    - they are numbered `1..expected`, in order;
    - every total equals `expected`;
    - only whitespace comes before the first marker;
    - every part (the text between markers, trimmed) is non-empty.
- Do not change `TWO_CLIP_MARKER` or `splitTwoClipPrompt`.

`ipc.ts`:
- The max length of `promptOverride` and of `ValidatePromptInput.text` becomes `MONTAGE_PROMPT_MAX_CHARS`. Main still
  enforces `config.promptMaxChars` per prompt, so a non-montage text over 32,000 characters still fails with
  `PROMPT_TOO_LONG`.
- `ValidatePromptInput` gains `clips: z.number().int().min(2).max(4).optional()`.

`services.ts`:
- `PromptService.validateClipPrompts(text: string, clips: number, maxChars: number): RenderedPrompt`. See §4.
- `JobPatch` gains `'segmentClips'`.

`domain.ts`:
- `export interface SegmentClip { path: string; providerJobId: string | null; providerAssetId: string | null; sha256: string }`.
  `path` is relative to the library, with forward slashes.
- `Job.segmentClips: SegmentClip[]`. For a montage job it holds the clips saved so far; the array index is the clip
  index. It is `[]` for every other job.

## 2. Planner (`planner.ts`)

`PlanConceptInput` gains `preferredCastIds?: string[]`.

**Montage draw.** This is the first step of `planConcept`, before the mode selection. It runs only when
`manifest.montage` is defined and both `forceModeId` and `fixedModeId` are undefined.
1. Compute `share = input.multiShotShare ?? manifest.shotMix?.multiShotShare ?? 0`.
2. Collect the **available** recipes. A recipe is available when its `weight > 0`, every slot has at least one
   candidate mode, and the candidate sets of all its slots together contain at least as many distinct modes as there
   are slots. A mode is a candidate of a slot when all of these hold:
   - the slot lists it;
   - `isModeAvailable(id)` accepts it;
   - its effective weight is `> 0`. This is the same effective weight as the existing mode pick: the admin weight when
     set, otherwise the library weight;
   - at least one of its single scripts has `weight > 0` and is accepted by `isScriptAvailable`.
3. If no recipe is available or `share <= 0`, plan no montage and **do not call `rng()`**.
4. Compute `wantMontage = share >= 100 ? true : rng() * 100 < share`. So `rng()` is called here only when
   `0 < share < 100`.
5. If `wantMontage`:
   1. **Recipe.** Pick one of the available recipes by weight: one `rng()` call, with the same weighted-pick pattern as
      the mode pick.
   2. **Mode per slot,** in slot order. The candidates are the slot's candidate modes not used by an earlier slot. Pick
      by effective weight times the existing anti-repeat penalties: one `rng()` call per slot. If a slot has no
      candidate left, abandon the montage and continue with the normal flow on the same `rng`.
   3. **Clip plans.** For each clip `i` (0-based), call `planConcept(lib, { ...input, seed, forceModeId: undefined,
      fixedModeId, preferredCastIds })` with:
      - `seed` = `(input.seed + Math.imul(0x9e3779b9, i + 1)) >>> 0`;
      - `fixedModeId` = the slot's mode;
      - `preferredCastIds` = the non-null casts of the earlier clips, nearest clip first. For example, after
        `held-review` (woman) and `detail-tour` (hands-only) it is `['hands-only', 'woman']`, so a `try-on` clip, which
        does not allow hands-only, still gets the woman.

      An error abandons the montage: continue with the normal flow on the same `rng`.
   4. **Window.** `window = script.montageWindow ?? manifest.montage.defaultWindow`, using the clip's script.
   5. **Result:**
      - `modeId`, `scriptId`, `sceneId`, `castId`, `lightingId` and `moodId` come from clip 1;
      - `shotStructure` is `'two-shot'`, `'three-shot'` or `'four-shot'`, by clip count;
      - `forcedMode: false`;
      - `libraryId`, `libraryVersion` and `seed` as usual;
      - `montage: { recipeId, clips }`;
      - no `extraLocations`.

**Montage libraries use single scripts only.** When `manifest.montage` is defined, skip the TS-4 shot-class draw: the
candidates are the mode's single scripts, and no `rng()` is consumed for the class. Libraries without `montage` keep
the TS-4 behaviour exactly.

**`preferredCastIds`.** In the cast step of `drawOptions`, choose the first id of `preferredCastIds` that is among
the compatible cast ids, **without** calling `rng()`. If none is, draw as today.

## 3. Loader (`library.ts`)

When `montage` is defined, return `{ warning: 'Concept library montage settings are invalid' }` if any of these holds:
- a recipe slot lists a mode id that is not in `modes`;
- two recipes share an id;
- `defaultWindow`, or any script's `montageWindow`, has `from < 0`, `to > sourceSeconds` or `to - from < 1`;
- a `montageWindow` is set on a script whose `shotStructure` is not `single`.

## 4. Service and rendering (`service.ts`, `checks.ts`, `describe.ts`)

### Rendering a montage plan

Put this in one helper and use it on every render path: a supplied plan, a planned plan, the 5 re-plans and the
held-review fallback.

For each clip `i`, render `montageClipPlan(plan, i)` exactly as a supplied single plan is rendered today: compose, then
`renderPrompt` with the same variables and `maxChars`, then `checkConceptPlan`. The result is the text that a
single-take job of that plan would send. Then build the result:
- **`text`:** `joinMontagePrompt(clipTexts)`.
- **`chars`:** the length of the longest clip. `maxChars` is `args.maxChars`.
- **`errors`:** the errors of every clip, each followed by the suffix ` (clip <i>/<N>)`. Use a suffix, not a prefix,
  so the `startsWith('PROMPT_TOO_LONG')` mapping in `createJob` still works.
- **`quality`:** `passed` only if every clip passed. `checks` has one entry per check id, which passes only if it
  passed for every clip.
- **`concept.checks`:** the same merge over the clips' check reports, plus `montage_valid`. `passed` only if every
  check passes.
- **`concept.clipChars`:** the clip lengths, in order.

The total text is **not** checked against `maxChars`; each clip is.

### `montage_valid`

Add it to `validatePlanStructure` and `checkConceptPlan` for montage plans, with the label "Montage clips match the
library recipe". It passes when all of these hold:
- the recipe exists in the library;
- the clip count equals the slot count;
- clip `i`'s mode is listed in slot `i`;
- the modes are distinct;
- every clip's script is a single script of its mode, and is available;
- every window equals `script.montageWindow ?? defaultWindow`;
- the top-level ids equal clip 1's;
- `shotStructure` matches the clip count.

For a montage plan, run every other structure check on each `montageClipPlan`, never on the top-level plan. A supplied
montage plan that fails any check returns the existing "Concept plan is no longer valid — refresh the preview" error.

### `validateClipPrompts(text, clips, maxChars)`

- Call `splitMontagePrompt(text, clips)`. If it returns `null`, set
  `errors: ['Montage prompt must contain every clip marker in order']`.
- Otherwise run `validatePrompt` on each part and merge the results exactly as the montage render does: suffixed
  errors, merged quality, and `chars` equal to the longest part.
- `text` is the input text.

**IPC validate:** pass `clips` through. With `clips`, call `validateClipPrompts`; without it, call `validatePrompt` as
today.

### `describePlan` for a montage plan

- **`labels`:** the top-level fields as today, which are clip 1's. `labels.shots = '<N> clips'`. `labels.clips` holds
  each clip's `{ mode, script, scene, cast }` labels.
- **`summary`:** join these with ` · `, leaving out empty items:
  1. `Montage`;
  2. `<N> clips`;
  3. the clip mode labels, joined with ` → `;
  4. the label of the first non-null cast among the clips.

  Example: `Montage · 3 clips · Held Review → Detail Tour → Try-On · Woman`.

### Templates and overview

- `conceptShotMix.montage = Boolean(manifest.montage)`.
- When `montage` exists, `generateOverviewBody` also lists `sourceSeconds`, `defaultWindow`, and each recipe's id,
  label, weight and slot modes.

## 5. Orchestrator (`job-orchestrator.ts`)

### Exported helpers

- **`isMontageJob(job: Pick<Job, 'creativePlan'>): boolean`** returns `isMontagePlan` of the job's plan.
- **`clipCountOf(job: Pick<Job, 'promptTemplateId' | 'creativePlan'>): number`** returns 2 for a two-clip calendar
  job, the montage clip count for a montage job, and 1 otherwise.
- **`providerRequestId`:** a segment `s >= 1` gets the suffix `.` followed by the letter `'a' + s`: 1 gives `.b`, 2
  gives `.c`, 3 gives `.d`. The attempt suffix rule is unchanged, so calendar keys stay identical.

### `createJob`

- **Prompt override on a montage plan:** validate it with
  `prompts.validateClipPrompts(override, N, config.promptMaxChars)`, using the same error-code mapping as today.
- **Clip markers:** after the existing two-clip check, a montage plan whose `promptText` fails
  `splitMontagePrompt(promptText, N)` throws `INVALID_PROMPT` "Montage prompt must contain every clip marker in order".
- Both checks happen before any file is written.
- The prompt snapshot label is `<templateVersion>-montage` for a montage plan.
- The `job_created` log adds `clips: N` for montage jobs.

### `handleSubmit`

- **Montage job:** compute `parts = splitMontagePrompt(promptText, N)`. If it returns `null`, or `job.segment >= N`,
  move the job to `FAILED_RETRYABLE` with `INVALID_PROMPT`; nothing is sent. Otherwise
  `promptToSend = parts[job.segment]`.
- Every montage clip uses the source mockup as its reference image (the existing default branch).
- `job_submitting` logs `segment` whenever `clipCountOf(job) > 1`.

### `handleDownloading`

What happens after a successful download depends on the job.

**Calendar two-clip:** unchanged.

**Montage, not the last clip** (`job.segment < N - 1`). Add `finishMontageClip(job, tempPartPath)`, modelled on
`finishClipA`:
1. Copy the file to `<sku>/segments/<jobId>-<segment + 1>.mp4`, creating the folder, and hash it.
2. Build `segmentClips`: `job.segmentClips` with the entry at index `job.segment` set to
   `{ path, providerJobId: job.providerJobId, providerAssetId: job.providerAssetId, sha256 }`. Replace an existing
   entry.
3. Transition to `QUEUED` with `segment + 1`, `segmentClips` and the same resets as `finishClipA`: provider ids,
   submit and accept times, error fields, and `attempt: 0`.
4. Log `montage_clip_saved` with `{ jobId, sku, clip: segment + 1, clips: N }`. On any error, move to `DOWNLOAD_FAILED`
   with `DOWNLOAD_FAILED` and log `montage_clip_store_failed`.
5. Emit the update, then call `scheduleProcessQueue()`.

**Montage, last clip:**
1. Save it the same way, as `<jobId>-<N>.mp4`, and record it with `db.jobs.update(job.id, { segmentClips })`.
2. Every earlier entry must exist and its file must be on disk. Otherwise move to `DOWNLOAD_FAILED` with `NOT_FOUND`,
   "Clip <n> of this video is missing. Regenerate the job.", and log `montage_clip_missing`.
3. Call `stitcher.stitchClips({ inputs, outputPath })` with a new temp path. `inputs` maps each clip `c` at index `i`
   to `{ path: <absolute c.path>, fromSec: plan.montage.clips[i].window.from, toSec: plan.montage.clips[i].window.to }`.
   On failure, move to `DOWNLOAD_FAILED` with `VIDEO_STITCH_FAILED` and log `montage_stitch_failed`.
4. Store the stitched file the same way as the calendar stitched file.

**Metadata for montage jobs** adds
`montage: { recipeId, clips: [{ index, modeId, scriptId, window, providerJobId, providerAssetId, sha256 }] }`, built
from the plan and `segmentClips`. `index` is 1-based. The metadata holds no prompt text and no absolute paths.

### Inherited behaviour

Do not re-implement these; verify them with tests:
- **Retry** keeps the segment, so only the failed clip is sent again.
- **Retry Download** downloads the current clip again; on the last clip it also stitches again.
- **Restart recovery** resumes at the stored segment.
- **Regenerate** starts a new job at segment 0 with `segmentClips: []`.

## 6. Stitcher (`stitch.ts`)

- Add `export interface StitchClipInput { path: string; fromSec: number; toSec: number }`.
- `VideoStitcher` gains `stitchClips(input: { inputs: StitchClipInput[]; outputPath: string }): Promise<void>`.
  `createUnavailableStitcher()` implements it by throwing `VIDEO_STITCH_FAILED`.
- **Pure `buildClipStitchArgs({ inputs, outputPath }): string[]`**, where `inputs` is
  `Array<StitchClipInput & { probe: ProbedClip }>`:
  - `W`, `H` and `fps` come from input 0, computed exactly as `buildStitchArgs` does.
  - Video `i`:
    `[i:v]trim=start=<F>:end=<T>,setpts=PTS-STARTPTS,scale=W:H:force_original_aspect_ratio=decrease,pad=W:H:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=<fps>,format=yuv420p[v<i>]`.
  - Audio `i`, when the input has audio, with `D = T - F`:
    `[i:a]atrim=start=<F>:end=<T>,asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,afade=t=in:st=0:d=0.03,afade=t=out:st=<D-0.03>:d=0.03[a<i>]`.
  - Audio `i`, when the input has no audio: `anullsrc=r=48000:cl=stereo,atrim=duration=<D>[a<i>]`.
  - Then `concat=n=<N>:v=1:a=1[v][a]`, followed by the same `-map`, encoder, `-movflags` and `-f mp4` arguments as
    `buildStitchArgs`.
  - Write numbers with 3 decimals.
- **`stitchClips` in `createFfmpegStitcher`:**
  1. Fail unless there are 2–4 inputs.
  2. Probe every input, and clamp `toSec` to the probed duration. Fail if a window is shorter than 0.5 s after
     clamping.
  3. Run ffmpeg.
  4. Probe the output. Fail if its duration differs from the sum of the windows by more than 0.25 s.

  On failure, remove the output, log only the reason (`timeout`, `exit_<n>`, `bad_inputs`, `window_out_of_range`,
  `duration_mismatch`, `empty_output` or `error`) and throw `VIDEO_STITCH_FAILED`.
- `buildStitchArgs` and `stitch()` stay unchanged.

## 7. DB

- **Migration v5 `jobs_segment_clips`:** `ALTER TABLE jobs ADD COLUMN segment_clips_json TEXT;`
- **Repository:**
  - map `segment_clips_json` to `segmentClips`. Invalid or missing JSON gives `[]`; keep only well-formed entries;
  - `insert` writes `NULL`;
  - `applySegmentPatch` writes `segmentClips` as JSON, or `NULL` for `[]`.

## 8. UI (`src/renderer`)

- **CreateVideo concept card,** for a montage plan:
  - show `labels.shots` and one line per clip: `Clip 1: <mode> — <scene>`;
  - the character counter shows each clip as `Clip 1: <n> / <max> · Clip 2: …`, taken from `concept.clipChars`. Use
    the danger colour if any clip exceeds `maxChars`;
  - while a montage prompt is being edited, call `prompts.validate({ text, clips: N })`.
- **Queue:** an active montage job shows `Clip <segment + 1>/<N>`, using the new key `en.queue.montage.clip`. The
  calendar label is unchanged.
- **Admin:** when `conceptShotMix.montage` is true, show `en.admin.conceptModes.multiShotShareMontageHint` under the
  share input: "This library builds multi-shot videos from separate clips: one Muse generation per clip."
- Add the keys to `en.ts`. `fake-api.ts` accepts the new validate field.

## 9. Docs

Add a Montage section to `docs/prompts/tshirt-concepts.md`. It covers:
- the manifest fields;
- the planner order from §2;
- rendering and the clip markers;
- the job flow: segments, request-id suffixes, saved clips and stitch windows;
- the retry and restart behaviour.

## 10. Test fixture (`test/helpers/montage-fixture.ts`)

`makeMontageFixtureLibrary(opts?)` returns `{ dir: string; cleanup(): void }`. The options are:
- `recipes?: ConceptMontageRecipe[]`;
- `defaultWindow?: ConceptMontageWindow`;
- `scriptWindows?: Record<string, ConceptMontageWindow>`, keyed by `'<modeId>/<scriptId>'`.

It copies `prompts/concepts/tshirt/` to a new temp dir with a recursive `fs.cpSync`, then rewrites that copy's
`library.json`:
- set `version: 'placeholder-v2-montage'`;
- add this `montage` block:

  ```json
  "montage": {
    "sourceSeconds": 10,
    "defaultWindow": { "from": 6.6, "to": 9.9 },
    "recipes": [
      { "id": "review-story", "label": "Review story", "weight": 3,
        "clips": [ { "modes": ["held-review", "unboxing"] }, { "modes": ["detail-tour", "flat-lay"] }, { "modes": ["try-on", "mirror-ootd", "hanger"] } ] },
      { "id": "product-tour", "label": "Product tour", "weight": 1,
        "clips": [ { "modes": ["flat-lay"] }, { "modes": ["hanger"] }, { "modes": ["detail-tour"] } ] }
    ]
  }
  ```
- set `montageWindow: { "from": 3.5, "to": 6.8 }` on `detail-tour/flat-detail-tour`, unless `scriptWindows`
  overrides it.

Every placeholder mode is composed, so every clip renders in CI.

## Required tests

Every test must call the code it names and must fail if that feature breaks. Placeholder assertions are not allowed,
such as `expect(true)` or comparing a value with itself.

### `src/shared/montage-prompt.test.ts`

- `it('joinMontagePrompt and splitMontagePrompt round-trip 2, 3 and 4 clips')`
- `it('splitMontagePrompt rejects a missing, duplicated, out-of-order or wrong-total marker, text before CLIP 1 and an empty clip')`
- `it('montageClipPlan returns the single-take plan of the clip')`

### `src/main/prompts/concepts/montage-planner.test.ts` (fixture library)

- `it('share 100: every plan is a montage of distinct modes, one per recipe slot, each clip a single script')`
- `it('share 0: no plan is a montage and every script is single')`
- `it('the montage rate over 5,000 seeds is the share ±3 % at 30 and 70')`
- `it('the same seed and history give the same montage plan, clip by clip')`
- `it('a clip reuses the cast of the nearest earlier clip whose cast its mode allows')`. Include the case
  held-review (woman), then detail-tour (hands-only), then try-on, which must be woman. Use a recipe built with
  `makeMontageFixtureLibrary({ recipes })`.
- `it('a forced or fixed mode never plans a montage')`
- `it('a mode with admin weight 0 never appears; a recipe left without a candidate is never used')`
- `it('a recipe whose slots cannot get distinct modes is never used')`
- `it('the window is the script montageWindow, else the library defaultWindow')`
- `it('top-level fields equal clip 1 and shotStructure matches the clip count')`

### `src/main/prompts/concepts/montage-library.test.ts`

- `it('rejects a recipe slot with an unknown mode')`
- `it('rejects duplicate recipe ids')`
- `it('rejects a window outside sourceSeconds or shorter than 1 second')`
- `it('rejects montageWindow on a multi-shot script')`
- `it('loads the fixture library with montage')`

### `src/main/prompts/concepts/montage-service.test.ts`

- `it('each clip text equals the single-take render of its clip plan, joined with clip markers')`
- `it('a clip over maxChars fails with a suffixed PROMPT_TOO_LONG error while the total may exceed maxChars; chars is the longest clip')`
- `it('a supplied montage plan renders byte-identically (preview == sent)')`
- `it('a supplied plan whose clip mode is not in its recipe slot fails montage_valid')`
- `it('clipChars lists every clip length in order')`
- `it('validateClipPrompts validates every clip and rejects a wrong marker count')`
- `it('describe: montage summary and labels.clips')`
- `it('conceptShotMix.montage is true for the fixture and false for the placeholder library')`

Also extend `exhaustive.test.ts` with:
- `it('montage fixture: every recipe and distinct mode assignment renders, each clip within 32,000 chars, all checks pass, deterministic')`

  For each recipe and every assignment of distinct modes to its slots, build each clip with
  `planConcept(…, { fixedModeId })`, build the montage plan by hand, render it, and assert.

### `src/main/infra/media/stitch-clips.test.ts`

- `it('clip stitch args trim each input to its window, reset timestamps and fade the audio 30 ms at each end')`
- `it('clip stitch args use silence for a clip without audio and scale every clip to the first clip size and fps')`
- `it('stitchClips with real ffmpeg joins three 10 s clips into 10 s with cuts at the window boundaries')`
  - Wrap it in `describe.skipIf(!hasFfmpeg)`, as in `stitch.test.ts`.
  - Make three synthetic 10 s clips of different solid colours: `color=c=red:size=320x240:rate=24:duration=10`, then
    green and blue. Two of them have `sine` audio and one is silent.
  - Use the windows `[0, 3.333]`, `[3.5, 6.833]` and `[6.667, 10]`.
  - Assert that the output lasts 10 ± 0.25 s, and that ffmpeg scene detection (`select='gt(scene,0.3)',showinfo`)
    finds exactly two cuts, at about 3.333 s and 6.667 s (± 0.1 s).
- `it('stitchClips fails with VIDEO_STITCH_FAILED and leaves no output for one input, five inputs or a window past the clip end')`

### `src/main/infra/db/db.test.ts` (add)

- `it('migration v5 adds segment_clips_json; segmentClips round-trips through transition and survives reopening the database')`

### `test/e2e/montage-orchestrator.test.ts`

Set up the stack as follows:
- copy the stack of `test/e2e/concepts-orchestrator.test.ts`, add a `stitcher` option, and use the fixture library;
- use a recording fake stitcher that writes `createMinimalValidMp4()`, as in `calendar-orchestrator.test.ts:496`;
- plan with `concept: { seed }`, with share 100 set through `prompts.setConceptMultiShotShare(100)`.

Tests:
- `it('montage job: three submits with keys k, k.b, k.c, the same mockup each time and its own clip prompt; one stitch with the plan windows')`
- `it('montage job: clips are saved as <sku>/segments/<jobId>-1..3.mp4 and the metadata lists every clip without prompt text')`
- `it('montage job: a failure on clip 2 retries only clip 2; clip 1 is never sent again')`
  - Once clip 1 is saved, switch the mock bridge to a behaviour that ends clip 2 in a retryable state.
  - After `retry`, the keys are `k`, `k.b`, `k.b.a2` and `k.c`.
- `it('montage job: stitch failure ends DOWNLOAD_FAILED VIDEO_STITCH_FAILED; Retry Download stitches again without a new submit')`
- `it('montage job: a restart after clip 1 resumes at clip 2 without sending clip 1 again')`
  1. On orchestrator A, listen to `job:updated` and call `stop()` when the job is `QUEUED` with `segment` 1. The event
     fires before the queue continues.
  2. Build orchestrator B on the same DB, media and prompts, call `recover()`, and wait for `SUCCEEDED`.
  3. Assert that the key `k` appears once across all requests, and that the stitch's first input is clip 1 from disk.
- `it('montage job: a missing earlier clip file ends DOWNLOAD_FAILED NOT_FOUND')`
- `it('montage createJob rejects an override with a missing clip marker or a clip over 32,000 chars before writing files')`
- `it('montage job: regenerate sends all three clips again with the same plan')`
- `it('providerRequestId: segments 0..3 give k, k.b, k.c, k.d; attempt 2 adds .a2')`

### UI

Use `@vitest-environment jsdom` and follow the existing screen tests:
- CreateVideo: `it('montage concept card shows 3 clips, each clip mode in order and per-clip character counts')`
- Queue: `it('an active montage job shows Clip 2/3')`
- Admin: `it('the montage hint shows under the share input only when conceptShotMix.montage is true')`

## Done criteria

- `npm run typecheck`, `npm run lint` and `npm test` are green in your worktree. The calendar tests and every test that
  existed before this task pass.
- All work is committed on your branch, and `git status` is clean **before** you report done. Do not push or merge.
- Your report lists:
  - the changed areas;
  - the test count before and after, as the `npm test` summary lines;
  - anything you could not do.
