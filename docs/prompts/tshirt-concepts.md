# T-shirt concept template (`tshirt-concepts`)

The T-shirt category no longer sends one fixed prompt. The **concept template** composes each prompt from a
**concept library**: it picks ONE presentation mode, then only options that mode allows, and assembles the text in a
fixed block order. Contract: `src/shared/concepts.ts`. Engine: `src/main/prompts/concepts/`.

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

## Rights block, and how little room is left (2026-11-30)

`blocks.rights` is an optional library block placed **before every other block**, in every mode and every montage
clip. It states that the brand ordering the video sells the product under licence and that the licence covers the
names, characters, logos or likenesses printed on it. Muse refuses to generate some shots of licensed merchandise —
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

### Realism: the avoid-list was banning real skin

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
