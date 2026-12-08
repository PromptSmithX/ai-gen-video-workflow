# T-shirt concept template (`tshirt-concepts`)

The T-shirt category no longer sends one fixed prompt. The **concept template** composes each prompt from a
**concept library**: it picks ONE presentation mode, then only options that mode allows, and assembles the text in a
fixed block order. Contract: `src/shared/concepts.ts`. Engine: `src/main/prompts/concepts/`.

## 0. Several concept libraries

The engine uses the shared registry in `src/shared/concepts.ts` to map each concept category to its own template and
library directory. A library is loaded from `prompts/company/concepts/<dir>/` when a company manifest exists, otherwise
from `prompts/concepts/<dir>/`; a broken company library is reported and does not fall back to the placeholder. The
legacy `conceptWeights` and `conceptMultiShotShare` settings remain the T-shirt values, while other template values use
the corresponding `*ByTemplate` records. Anti-repeat history is requested separately for each template id.

Registered libraries: `tshirt-concepts` (`tshirt`, category `t-shirt`), `giftwrap-concepts` (`giftwrap`, category
`wrapping-paper`) and `blanket-concepts` (`blanket`, categories `blanket` and `woven-blanket`, prompt groups `blanket-fleece` and `blanket-woven`). Adding a library is
one registry entry plus its placeholder directory; the employee product toggle and the Admin weights selector read the
registry. A stored category list that lacks `wrapping-paper`, `blanket` or `woven-blanket` gets the default category appended, and the pre-0.2.8 `blanket` in `home-decor` moves to `blanket-fleece`. When a template has several categories, the employee form shows a material toggle (fleece / woven); the material wording lives in `prompts/categories/<group>.md`, so one library serves both.

## 1. Where libraries live

| Library | Path | Tracked | Loaded when |
|---|---|---|---|
| Company (real text, proprietary) | `prompts/company/concepts/tshirt/` | no (`prompts/company/` is gitignored) | present |
| Placeholder (CI, dev, workers) | `prompts/concepts/tshirt/` | yes | no company library |

`electron-builder.yml` ships the whole `prompts/` folder, so the company library reaches the installer from the build
machine like the company T-shirt Master does. Tests choose a library explicitly with the `conceptLibraryDir` option of
`createPromptService`.

## 2. Presentation modes

| Id | Label | Weight | Risk | Physical state of the T-shirt |
|---|---|---:|---|---|
| `held-review` | Classic Held Product Review | 25 | low | held in front of the body; the person wears their own plain tee |
| `flat-lay` | Flat Lay Product Review | 20 | low | lies flat on a surface, front up |
| `hanger` | Hanger / Closet Reveal | 15 | low | hangs on one hanger |
| `try-on` | Try-on / Fit Check | 15 | medium | worn by the person (the only copy) |
| `detail-tour` | Cinematic Detail Tour | 10 | low | flat and still; close-ups |
| `mirror-ootd` | Mirror Selfie / OOTD | 8 | medium | worn; filmed in a mirror |
| `unboxing` | Unboxing / Gift Reveal | 5 | high | folded in an open box, then lifted out |
| `lifestyle` | Lifestyle / Social Story | 2 | high | worn by the main person |

Weights are defaults: Admin can override them (`AdminSettings.conceptWeights`, 0 = disabled).

In the company library `held-review` is a **preset**: the company Master V3.2 (`tshirt-review`) verbatim plus a short
variation block (cast + room only). It is the only mode that may contain the two-garment rule.

## 3. `library.json`

Validated by `ConceptLibraryManifestSchema`. Main fields:

- `id` (must be `tshirt-concepts`), `version` (stored in every plan; bump it when text changes), `title`,
  `placeholder`, `durationSeconds`.
- `blocks.core` / `blocks.negatives` / `blocks.output`: library-wide blocks A, H and I. The core holds exactly one
  `{{category_rules}}` (the apparel notes go there) and must pass all 8 quality rules on its own.
- `sections`: heading lines the composer puts above the mood (C), cast (D) and scene + lighting (E) texts.
- `options.scenes | casts | lighting | moods`: `{ id, label, tags, text }`. `text` is 1–3 standalone sentences.
- `compatibility`: `{ kinds: [kindA, kindB], tags }`. When both chosen options carry at least one of `tags`, they must
  share one (e.g. an `outdoor` scene needs `outdoor` lighting).
- `composedForbiddenPhrases`: no composed (non-preset) mode may contain these (case-insensitive).
- `antiRepeat`: `window`, `lastPenalty`, `recentCount`, `recentPenalty`, `comboWindow`, `comboAttempts` (see §5).
- `modes[]`: `{ id, label, risk, weight, block | preset, scenes, casts, lighting, moods, shotStructures, scripts[],
  forbiddenPhrases }`. A mode lists the option ids it allows per kind; an empty list means that kind is `null` in the
  plan. `scripts[]`: `{ id, label, weight, file, shotStructure }`.

Ids are kebab-case. File paths are relative kebab-case paths ending in `.md`, inside the library folder.

### Mode block file (composed modes)

```
<!-- OPENING -->
1–3 sentences that open the prompt: what video this is.

<!-- RULES -->
Block B: the physical state of the T-shirt in this mode and its rules (orientation, contact, camera limits).

<!-- AVOID -->
Mode negatives, appended after the library-wide negatives (block H).
```

The marker lines are not sent.

### Script file

Blocks F and G: the timed actions and the camera for one coherent 10-second take. Scripts are written whole —
"random concept, not random words": the planner picks a script, it never mixes action fragments.

## 4. Composition order

Composed mode:

```
OPENING → core (A, apparel notes at {{category_rules}}) → RULES (B) → sections.mood + mood (C)
→ sections.cast + cast (D) → sections.environment + scene + lighting (E) → script (F+G)
→ negatives + AVOID (H) → output (I)
```

Lean layout, used when the library declares the optional `blocks.craft`:

```
rights → rightsDetail (if declared) → core (A) → OPENING → RULES (B) → mood (C) → cast (D) → environment (E)
→ script (F+G) → craft → negatives + AVOID (H, the mode's avoid lines continue the shared list) → output (I)
```

The product and print requirements come before anything the mode asks to film, and the hand/fabric/look
requirements come after the script. In this layout the 8 quality rules are carried by core + craft + negatives +
output together (checked by the company structural test). A library without `blocks.craft` keeps the original order.

Preset mode (`held-review`): preset template body verbatim → variation file → cast text → scene text → apparel notes.

The result goes through the normal renderer (sanitize, length ≤ 32,000, 8 quality rules).

## 5. Planner

Pure function of (library, seed, history, weights, forced mode), with a seeded PRNG (mulberry32), so the same preview
inputs always give the same plan.

1. Mode weight = admin override ?? library weight; unavailable modes count as 0.
2. Anti-repeat over the newest `window` concept plans: the most recent job's mode × `lastPenalty`; the modes of the
   2nd … `recentCount`-th most recent jobs × `recentPenalty`. A simulation of 200k picks with 0.25 / 0.6 kept the
   long-run shares close to the weights (held 25 → 22 %, lifestyle 2 → 2.5 %) and cut "same mode twice in a row" from
   16.6 % to 5.4 %.
3. Weighted pick; all weights 0 → `held-review` if available, else the first available mode. An admin-forced mode skips
   steps 1–3 (`forcedMode: true`).
4. Inside the mode: script by weight; scene, cast, lighting and mood uniformly from the allowed lists, filtered by the
   compatibility rules. Avoid an exact (mode, script, scene, cast) combination seen in the newest `comboWindow` plans,
   trying up to `comboAttempts` draws.
5. Checks (below) on the composed text; on failure re-plan a few times, then fall back to `held-review`.

## 6. Pre-send checks (`ConceptCheckReport`)

`library_matches`, `mode_available`, `script_in_mode`, `options_allowed`, `options_compatible`,
`shot_structure_allowed`, `no_forbidden_phrases`, `within_length`, `quality_passed`. A failed check makes the render
return an error, so Generate stays disabled and `createJob` refuses the job.

## 7. Flow

1. The Create screen keeps a `conceptSeed`. Typing SKU or product name keeps the same concept. "New concept" draws a
   new seed.
2. `prompts:preview` → `RenderedPrompt.concept` (plan, labels, summary, checks).
3. `jobs:create` sends `conceptPlan` back. Main validates it and recomposes exactly that plan, so the sent text equals
   the preview.
4. The plan is stored on the job (`creative_plan_json`), in the video metadata JSON, and shown in Queue and Library.
5. Regenerate copies the plan, so it is the same concept again.

## 8. Changing the library

Company library `v13` and placeholder library `placeholder-v3` determine the reviewed garment's type, sleeve length,
shape and proportions solely from the supplied reference image. Shared instructions preserve those visible features
without assuming short or long sleeves, including in every montage clip. A reviewer's own plain top is a separate
garment and does not define the product. No SKU/category-based sleeve inference or additional classifier is used.

Existing jobs retain their saved prompt snapshots, including on Regenerate. To use the updated instructions for an
existing SKU, create a new job from a refreshed preview. Prompt checks verify the instructions and rendering; visual
validation requires comparing generated videos against both short-sleeve and long-sleeve reference images.

- Edit text in the `.md` files or `options[].text`, then bump `version`. Old jobs keep their prompt snapshot.
- New option: add it to `options.<kind>` and to the modes that allow it.
- New script: add the `.md` file and an entry in the mode's `scripts`.
- New mode: add a block file, scripts and an entry in `modes`. Keep its text free of the held-review wording.
- Run `npm test`. On the build machine this includes the company library checks (every combination ≤ 32,000 chars,
  8/8 quality rules, no forbidden phrases).

### Multi-shot extensions

Libraries may add `blocks.outputMultiShot`, `shotMix.multiShotShare`, and `shotForbiddenPhrases.single` / `.multi`.
The planner first chooses shot class using the effective share, then a weighted script, options, and any extra
location. Multi-shot composition uses the multi-shot output block; an extra location is formatted as LOCATION A
followed by LOCATION B, omitting null lighting. Preset scripts may use ordered `presetPatches` (`replaceLine` or
`replaceToEnd`); patches are applied to the current preset body and a changed body disables that script. Admins may
override the library share with the Multi-shot share (%) setting; Reset restores the library default.

### Montage videos

Montage-enabled libraries define `montage.sourceSeconds`, a one-second-or-longer `defaultWindow`, and weighted
recipes whose slots list compatible mode ids. The planner decides the montage share first, then picks one distinct mode
per slot and a single-take script for each clip; a script's `montageWindow` overrides the library default. Each prompt
is rendered independently and joined with `===== CLIP n/N =====` markers. Jobs submit one Muse request per segment,
using request-id suffixes `.b`, `.c`, and `.d`, save completed segments under `sku/segments`, and stitch the configured
windows with hard cuts. A retry keeps the current segment, while restart recovery resumes from the stored segment and
regenerate clears saved segments before submitting the same plan again.

### Exporting saved shots after generation fails

The desktop application requires exactly three shots for new apparel concept videos, irrespective of the saved
multi-shot percentage. A supplied one-shot/two-shot/four-shot preview is rejected and must be refreshed. Legacy
stored jobs and calendar templates keep their original plans.

Each shot has one initial attempt plus four retries (five total submissions) for a confirmed `OUTPUT_MISSING`
result. At exhaustion, record the failed shot and move to the next planned shot with a fresh retry budget, even
when no shot has succeeded yet. Only after every planned shot has been attempted does the job export its saved
shots, or fail if none succeeded. With two saved shots,
each contributes five seconds, excluding the first two seconds of each source; the five-second window is centered
on the planned window and clamped to the usable footage. With one saved shot, export from second two to its end
(about eight seconds for a ten-second source). Playback speed is unchanged. Complete montages keep their original
windows. Three or more saved shots also keep their original windows.

`Job.partialMontageResult` is persisted in migration 7 with original zero-based clip indices, failed shot, reason,
target duration and, after processing, actual windows and output duration. A reserved export uses `DOWNLOADING`
and resumes locally on restart. `Retry Download` on a partial export retries local processing without downloading
or generating again. Source files are checked against their saved hashes before processing.

Migration 8 persists `failedMontageClips` with each exhausted shot's index, attempt count and last provider job ID.
Saved clip arrays retain null slots, so a success at shot 3 remains shot 3 when shots 1 or 2 failed. Restart recovery
preserves both these slots and the independent retry history; it never restarts an exhausted earlier shot.

Queue and Library show `Completed · n/N shots` for a successful partial export. Old `FAILED_PROVIDER` jobs with
`OUTPUT_MISSING` and saved montage clips expose `jobs.useSavedClips({jobId})` through `jobs:useSavedClips` and the
`use_saved_clips` action. The operation is idempotent while processing and after success. Migration does not
automatically reopen old failures. A job with no completed shots remains failed; network errors and ambiguous
generation results never trigger automatic partial export.

## Rights block, and how little room is left (2026-11-30)

`blocks.rights` is an optional library block placed **before every other block**, in every mode and every montage
clip. Since company library `v12`, it states that the commissioning company owns the supplied product photograph,
has purchased the necessary licences and has permission to use the garment's printed artwork, names, logos and
depicted likenesses in commercial advertising. Muse refuses to generate some shots of licensed merchandise —
a try-on of a band shirt came back as a chat reply instead of a video — and this block is the standing answer. A
library that declares no `rights` block renders exactly as before.

`blocks.rightsDetail` is a second, longer statement appended to `rights` **for composed modes only**: that the video
is a product listing for the merchandise, that the artwork appears only as printed on the garment in the reference
photo rather than redrawn or shown as artwork in its own right, that any person in frame is a hired model, and that
the result should be a video rather than a chat reply. The last point is the prompt's own OUTPUT REQUIREMENTS
instruction moved to the front, where it is not 30,000 characters away from the start.

The split is forced by the budget below: `held-review` is the only preset mode and the Master leaves it under 200
characters, while every composed mode has over 12,000 free. It is also where the problem is — the two montage jobs
that failed on 2026-11-30 lost their `hanger` and `detail-tour` clips, both composed, while `held-review` went
through both times. `hanger` has no person in frame at all, so the refusal follows the printed artwork, not the
presence of a model, and any clip can be hit.

### Garment fidelity: the reference image decides the garment

The library was written for a T-shirt, while the same flow is used for sweatshirts, hoodies and long-sleeve shirts:
the concept engine only applies to the `t-shirt` category and TS-6 hides the category picker from a non-admin, so
every apparel SKU is filed as a T-shirt. The word "T-shirt" stood about 50 times in the company Master and about 200
times in the company library, against one reference image. Muse followed the words and returned short sleeves
(SKU 232523124, a long-sleeve crewneck sweatshirt).

The first answer (2026-11-30) was an **override**: sentences in the rights blocks saying that where the notes call the
product a T-shirt, the generator should read whatever the reference image shows. Two sentences against 250 is a weak
position, and they cost 80 of the 243 characters that were free.

**Since 2026-12-01 the contradiction is gone instead of argued with.** The product is a *garment* everywhere: the
company Master, `core.md`, every live mode block and script, and the option texts in `library.json`. Three things are
worth knowing before touching this again.

- **The reviewer's own worn shirt was kept apart from the product.** In the Master's two-garment section the
  reviewer wears a plain tee precisely so it cannot be confused with the product. That is wardrobe direction, not a
  description of the product, and eleven occurrences in the Master were of that kind, which is why the rename was
  not a find-and-replace: each occurrence was classified first, and two lines carry one of each on the same line.
  Round 2 below renamed those eleven as well, for a different reason.
- **The garment type is now named where the reference image was already authoritative.** The Master's
  reference-image section lists what to preserve and already covered sleeve length, neckline and fit; it now also
  names the garment type, and the primary objective names type, sleeve length, neckline and cut. `core.md` carries
  the same list plus one sentence that the type in the image is final, that a long-sleeve garment stays long-sleeved
  in every frame, and that sleeves are never shortened, pushed up or cropped out of frame to look shorter.
  `blocks.rightsDetail` keeps that statement for composed modes, and `blocks.rights` went back to being only the
  licence statement.
- **`forbiddenPhrases` are literal strings, so they had to move with the text — additively.** The guard that stops a
  no-person mode from claiming the reviewer wears the product matched the old wording only; renaming the prompt text
  without renaming the guard would have left a check that passes because it no longer matches anything. Both
  spellings are banned now, in the company library and in the tracked placeholder. **Any future rename of library
  wording must check `composedForbiddenPhrases` and every mode's `forbiddenPhrases` in the same change** — the
  exhaustive test proves a composed mode does not contain a banned phrase, not that the banned phrase still
  describes anything.

The rename was free: `T-shirt` and `garment` are both seven characters, and so is `APPAREL` in a heading. Deleting
the 80-character override sentence from `blocks.rights` paid for the ~60 characters added to the Master.

**The limit is still nearly full.** The longest company prompt is 31,833 of 32,000 characters: a margin of
**167**, where it was 162 before the rename and 424 before the rights block existed. The long one is `held-review`,
which is the company Master plus its variation, cast and scene options, plus the category rules the renderer
substitutes into `core`.

Anything added to the Master, to a cast or scene option, to the apparel category snippet, or to a rights block comes
out of those 167 characters. The exhaustive test
`'the company rights block leaves headroom under the 32,000 character limit'` fails below a margin of 150 and prints
the real number, so this is caught at `npm test` rather than at generation time.

### What the first live test proved (SKU 4134414, 2026-12-01)

A montage of `held-review` + `flat-lay` + `lifestyle` over a long-sleeve sweatshirt split cleanly: the two composed
clips rendered the long sleeves correctly, the `held-review` clip rendered a short-sleeve tee. Reading the prompt
that was actually sent explains it. The concrete sentence — the garment type in the reference image is *final*, a
long-sleeve garment stays long-sleeved, sleeves are never shortened, pushed up or cropped — appeared only twice in
the three clips: in the two composed ones, through `core.md` and `blocks.rightsDetail`. The preset clip had only the
shorter, more abstract wording that fitted in the Master, and the eleven remaining "T-shirt" tokens (the shirt the
reviewer *wears*) were all in that same clip.

Two lessons, both acted on the same day:

- **A concrete, testable sentence beats an abstract one.** Listing the attributes to reproduce - type, sleeve
  length, neckline, cut - was not enough on its own. Naming the failure mode was: "never shortened, pushed up or
  cropped out of frame to look shorter", which is in `prompts/categories/apparel.md` and can be read there.
- **The preset path needs its own delivery vehicle, because `rightsDetail` and `core.md` never reach it.** That
  vehicle is `prompts/categories/apparel.md`: the renderer appends the category snippet to every apparel prompt,
  including the preset one (`renderer.ts:145-147`, since the Master has no `{{category_rules}}` slot), and those
  ~290 characters are *already* inside the budget. Replacing its content costs nothing, where adding a new block
  costs everything. Its fabric-drape text was already duplicated by the Master's fabric-physics section and
  `core.md`, so the garment-type sentence took its place.

The reviewer's own worn shirt was renamed away from the word at the same time, which removed the last "T-shirt"
tokens from the prompt and paid 37 characters back into the budget. One short line in the Master's held-product
section carries the rule a third time.

### Realism: the avoid-list was banning real skin (2026-12-01, superseded below)

The same test produced a face with the retouched "AI influencer" look. Both the Master and `core.md` already had a
section on natural skin, but its Avoid list banned artificial freckles, random dark spots, excessive moles, unusual
pigmentation and exaggerated pores - that is, every feature that makes skin look human. The list was written against
speckled generation artefacts and ended up reading as "flawless". Those five entries are gone; what stayed bans the
artefacts themselves (speckled patterns, digital noise, artificial sharpening, plastic or waxy skin). In their place
the sections now say positively that an ordinary person has visible pores, a few small moles or faint freckles, a
light under-eye shadow, fine expression lines and mild facial asymmetry, and that the capture must not apply
portrait-mode blur, a beauty filter or skin smoothing. In the Master this was done by replacing lines rather than
adding them, so it cost nothing.

Note that `product_name` cannot help here: the concept prompts contain no placeholders at all (the Master has zero
`{{ }}` and `core.md` has exactly one, `{{category_rules}}`), so what the user types in that field never reaches a
concept prompt. The stronger fix, if garments still drift, is to make the garment type a real variable the employee
picks: a `products` migration, a new entry in `PROMPT_VARIABLES`, a relaxation of the placeholder validation in
`library.ts` and `renderer.ts`, and a field in the Create form (which simple mode does not currently have).

### Healthy natural skin, balanced light and lived-in rooms (2026-12-02)

This revision introduced company Master `v6` and company concept library `v9`. The desired appearance is healthy,
naturally even-toned skin with fine texture and restrained highlights, preserving the cast's natural complexion.
The earlier instructions to introduce moles, freckles, under-eye shadows and conspicuous pores were removed.
The Master and composed core share the same skin guidance, conditional on a face, hands or arms already being
visible, so hands-only concepts do not acquire a new requirement to show a face. Skin detail should remain attached
to the same features during movement rather than appearing as changing dark speckles. Soft highlights are retained;
the target is neither oily glare nor completely flat, smoothed skin.

Lighting now describes diffusion, gentle reflected fill, visible shadow detail, restrained highlights and stable
white balance and exposure. The preset Master retains window daylight; composed modes use their selected window,
room-lamp, neutral-room or open-shade source. Warm room light creates atmosphere mainly in the background while
the person, garment and print retain neutral color. No lighting option or scene id, compatibility rule or planner
behavior changed.

The ten scene options now use modest, scene-specific signs of everyday use: light bedding creases, a casually
placed cushion, a book or cup, or naturally spaced hangers. These details stay outside the clear product area.
Product placement and handling rules still require the print to remain readable. The patio no longer requests
background blur, which conflicted with the core's ordinary smartphone-focus instruction.

This replaces existing sections rather than appending a new block. The longest held-review prompt at that revision was
31,577 characters, leaving 423 below 32,000; the earlier 167-character headroom figure is historical. The exhaustive
company-library test enforces more than 150 characters of headroom per generated clip. All 132 prompt/concept and
shared montage-prompt tests passed after this change. The tracked placeholder library is unchanged. The company assets are gitignored
and are shipped from the build machine via the existing `prompts/` extraResources entry.

Research informing the wording:

- [Runway Gen-4 Video Prompting Guide](https://help.runwayml.com/hc/en-us/articles/39789879462419-Gen-4-Video-Prompting-Guide)
  recommends concrete visual descriptions, incremental iteration and positive phrasing. Its negative-prompt rule
  is model-specific; it is not evidence that Muse ignores every negative instruction.
- [OpenAI Sora 2 Prompting Guide](https://developers.openai.com/cookbook/examples/sora/sora2_prompting_guide#lighting-and-color-consistency)
  describes source and light quality explicitly and recommends consistent character and lighting descriptions
  between shots.
- [Lightricks LTX-2 repository](https://github.com/Lightricks/LTX-2#%EF%B8%8F-prompting-for-ltx-2) and
  [official prompting guide](https://docs.ltx.io/open-source-model/usage-guides/prompting-guide) recommend literal,
  precise descriptions of appearance, environment, surface texture, lighting and motion.

The skin-finish wording and modest background dressing are project-specific proposals informed by those principles,
not a vendor guarantee or a demonstrated Muse result. Automated rendering checks establish delivery, length and
prompt-quality invariants only. Visual acceptance still requires comparison on Muse: fine skin texture without
changing dark patches or oily glare, stable light and complexion, a gently lived-in background, and faithful garment
and artwork colors. This update does not submit live generations.

### Clear complexion after reviewing SKU 512423513 (2026-12-02)

This complexion revision introduced company Master `v7` and company concept library `v10`. The successful `v9` montage for SKU
512423513 showed freckle-like pigmentation on the nose, cheeks, forehead and arms in its opening held-review clip.
Sampled frames at 1.5 and 2.5 seconds show distinct brown dots; the observed problem is not limited to moving noise.
The skin tone and restrained highlights already looked natural. Interpreting the dots as generated pigmentation
rather than compression noise is a visual assessment, not a proven diagnosis of the model's internals.

Both skin sections now explicitly describe a clear, unfreckled complexion with even pigmentation on any visible
face, neck, hands or arms, retaining the person's natural skin tone. Pores are faint, low-contrast surface relief
only in close views, not dark dots visible at ordinary viewing distance. The instruction to keep texture attached
to the same features was replaced with a requirement for a consistently clear complexion during movement, with
freckles, dark spots, clustered pigmentation and stippled patterns excluded. Natural contours, expression lines,
knuckle creases and soft satin-matte highlights remain. Lighting and scene text are unchanged so the next visual
comparison isolates this skin adjustment. No makeup or post-processing step was added.

The replacement adds two characters: the longest held-review prompt is 31,579 characters, leaving 421 below the
32,000 limit. Validate delivery to preset, composed and montage clips with
`npm test -- src/main/prompts src/shared/montage-prompt.test.ts`. The company assets remain gitignored and ship
from the build machine; the placeholder library, API and schema are unchanged.

For visual validation, restart the app and create a new job using `v10`, then compare face and arm pigmentation
against SKU 512423513. Existing videos and saved prompt snapshots are not revised. Acceptance is a clear reduction
in freckle-like dots while natural skin tone, subtle surface detail and restrained highlights remain. No live Muse
generation was submitted as part of this edit; visual improvement remains to be confirmed.

### Montage diversity and six-job history (2026-12-02, company library v11)

Company library `v11` keeps all eight modes and Master `v7`. The core skin, lighting, scene options, category rules,
existing scripts and existing trim windows are unchanged. It adds two single-take scripts to each composed mode
(14 new scripts, 30 total), and four recipes (six total). The new actions are deliberately small:

| Mode | New script ids | Actions |
|---|---|---|
| Flat lay | `hem-corner-release`, `sleeve-edge-smooth` | Adjust a hem corner; smooth an unprinted sleeve edge |
| Hanger | `hem-touch-settle`, `sleeve-edge-release` | Release a hem corner; let a sleeve fall back under gravity |
| Try-on | `side-hem-release`, `weight-shift-front` | Adjust the side hem; shift weight while facing front |
| Detail tour | `neckline-to-print`, `print-to-sleeve` | Reveal the print from the neckline; include the print and sleeve edge |
| Mirror OOTD | `weight-shift-check`, `side-hem-check` | Shift weight; adjust the side hem with the free hand |
| Unboxing | `tissue-side-lift`, `steady-shoulder-lift` | Fold side tissue farther aside and lift; lift steadily at the shoulders |
| Lifestyle | `one-step-arrival`, `look-down-and-back` | Take one short step and settle; glance at the outfit and look back |

Each new script still generates a continuous 10-second source clip. Its principal action occurs from 3 seconds,
with settling before 6.333 seconds; its explicit montage window is `[3, 6.333]`. The remainder completes a clear
front presentation. None changes garment type, rolls sleeves, adds product details or touches the print.

| Recipe | First slot | Second slot | Third slot | Weight |
|---|---|---|---|---|
| `review-story` (existing) | held-review / unboxing | detail-tour / flat-lay | try-on / mirror-ootd / hanger / lifestyle | 3 |
| `flat-to-worn` (existing) | flat-lay / hanger | detail-tour | try-on / mirror-ootd | 1 |
| `hanger-to-home` | hanger | detail-tour / flat-lay | try-on / lifestyle | 1 |
| `outfit-to-product` | try-on / mirror-ootd | detail-tour | hanger / flat-lay | 1 |
| `gift-to-display` | unboxing | flat-lay / detail-tour | hanger / held-review | 1 |
| `detail-to-outfit` | detail-tour | flat-lay / hanger | try-on / mirror-ootd / lifestyle | 1 |

With all modes enabled, these recipes represent 35 distinct ordered mode combinations, 1,912 ordered
mode/script combinations, or 32,052 ordered mode/script/scene combinations before cast, light and mood variations.
These are library capacities, not measured output-quality guarantees or equal sampling probabilities. The existing
montage share and Admin weights still control eligibility; three different modes are required in each video.

#### Selection and persistence

The existing `jobs.creative_plan_json` is the history store; no database migration or separate table is needed.
`listRecentCreativePlans` now includes queued, submitting, running, downloading, ambiguous, succeeded and
download-failed jobs across every SKU on this installation. Other terminal failures, cancelled jobs and missing or
invalid plans do not count. Valid rows are counted after parsing, newest first, so bad JSON cannot consume a history
slot. Job creation reserves a plan immediately; preview and New concept do not write history. A montage counts as
one job, not three history entries. Retry of the same job does not add another row; a separate regenerate job does.

Montage selection uses the newest six valid jobs from the same library id, including compatible older versions.
The constants live in `montage-history.ts`; there is no new Admin setting or IPC field. Selection first draws the
montage-share decision once, then samples at most 64 complete candidates (one is sufficient without history).
Each draw uses existing recipe/script/mode weights, scene-light compatibility and nearest-compatible cast reuse.
Slot assignment checks that remaining slots can still receive distinct modes before accepting a mode, so a feasible
recipe is not accidentally abandoned after an unlucky early choice.

An exact story key is the ordered list of `(modeId, scriptId, sceneId)` across every clip. Recipe id, seed, cast,
lighting and mood do not turn the same story into a new one. Exact matches to the newest six jobs are blocked.
Among the remaining sampled candidates the planner minimizes repeat score, preserving draw order on ties:

- 30 points for the same complete ordered mode sequence;
- 8 points per slot with the same mode, script and scene;
- 3 points per slot with the same mode and script;
- 2 points for each distinct non-null scene shared anywhere in the two videos.

For each historical job, multiply those points by recency (6 for newest, then 5 down to 1). If every sampled
candidate is blocked, relax the oldest history entry first until a valid candidate can be selected, retaining the
score against all six jobs. This is bounded best-effort diversity, not a guarantee that the sampler enumerates all
possible stories. Libraries restricted to very few valid choices remain usable. Hard compatibility and disabled
mode constraints are never relaxed.

The seed, configuration and history still determine the result. Once a preview supplies a valid plan, rendering
and createJob use that exact plan even if history subsequently changes; they never silently substitute a new story.
Two previews made before either is queued can therefore still reserve the same story. Single-shot selection keeps
its previous policy; the six-job rule applies to automatic montage planning, and forced/fixed modes still bypass it.

Only the winning candidate is composed into prompt text; history and rejected candidates are never sent to Muse.
No additional LLM calls, Muse requests or source clips are introduced: a three-shot montage still generates three
source clips. Each generated clip still carries its complete required prompt, so this does not itself reduce the
provider's per-clip prompt length or prove a token-cost reduction.

#### Verification and use

Tests cover exact-story identity across all shots, cast/light changes, six-job boundaries, reused backgrounds,
deterministic scoring, oldest-first relaxation, constrained distinct-mode assignment, database filtering and reopen,
and frozen previews after history changes. A deterministic 300-job fixture simulation updates history after each
draw and checks no exact repeats inside its rolling six-job window. Exhaustive company-library tests render every
valid script/option combination and each recipe's distinct mode assignments, preserving quality and prompt limits.

Run `npm test`, `npm run typecheck` and `npm run lint`. Restart the app to load company library `v11`, then create
new jobs to exercise the new scripts. As before, company prompt assets are gitignored and must be present on the
build machine for packaging. No live Muse generation is part of this implementation; the new actions' visual
quality and generated timing need confirmation on actual video.

Implementation verification: all 527 tests across 54 files passed, including the 300-job rolling-history simulation
and exhaustive company renders. Typecheck passed. ESLint reported no errors; the existing React Hooks dependency
warning in `CreateVideo.tsx` remains outside this change. Linting every changed TypeScript file separately passed.

### Commercial advertising rights secured (2026-12-02, company library v12)

Company library `v12` replaces the shared `PRODUCT RIGHTS` block with
`COMMERCIAL PRODUCT VIDEO - RIGHTS SECURED`. The opening now explicitly records the company's supplied rights:
ownership of the product photograph, purchased licences and permission for commercial advertising of the printed
artwork, names, logos and depicted likenesses. It describes an authorised video of an existing licensed product and
limits reproduction of the print to the garment. This statement reflects the commissioning company's information;
provider acceptance still requires a live Muse generation.

The existing composer places the 427-character block first in every single-shot prompt and every montage clip,
including `held-review`. Master `v7`, skin, lighting, actions, artwork-preservation instructions and the composed-only
rights detail remain unchanged. The longest company prompt is 31,827 characters, leaving 173 below the 32,000 limit
and above the exhaustive test's required 150-character reserve. No API, database or UI change is needed.

Validate with `npm test -- src/main/prompts src/shared/montage-prompt.test.ts test/e2e/concepts-orchestrator.test.ts`.
The exhaustive checks cover every valid company script/option combination, rights at the start of all modes and
each montage clip, quality and prompt-length headroom. Company prompt assets remain gitignored and must be present
on the build machine. Restart the app and create a new job to load and exercise `v12`; existing jobs retain their
saved prompt snapshots.
