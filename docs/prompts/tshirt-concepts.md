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

The split is forced by the budget below: `held-review` is the only preset mode and the Master leaves it 243
characters, while every composed mode has over 12,000 free. It is also where the problem is — the two montage jobs
that failed on 2026-11-30 lost their `hanger` and `detail-tour` clips, both composed, while `held-review` went
through both times. `hanger` has no person in frame at all, so the refusal follows the printed artwork, not the
presence of a model, and any clip can be hit.

### Garment fidelity: the prompt contradicts the reference image

The library is written for a T-shirt, but the same flow is used for sweatshirts, hoodies and long-sleeve shirts,
because the concept engine only applies to the `t-shirt` category and TS-6 hides the others from a non-admin. So a
long-sleeve sweatshirt is described to the generator as a "T-shirt" — a word that appears **52 times in the company
Master and 201 times in the library** — while the reference image shows something else. Muse followed the words and
returned short sleeves (SKU 232523124, a dark-grey crewneck sweatshirt).

Nothing in either the Master or the library told it otherwise: "exact garment", "garment type", "same garment",
"as shown" and "do not change" each appear **zero** times. The Master mentions sleeves 29 times, but only to describe
how to film them. Every preservation rule in the prompt protects the printed **artwork**, none protects the
**garment**.

The rights blocks now carry the missing instruction: the short one states that the garment in the reference image
must be matched including sleeve length, and the detail block adds that where the notes call the product a T-shirt
that should be read as whatever the reference image shows. Overriding the word this way is cheaper than rewriting the
Master, and it covers every future product rather than one sweatshirt. It is still only wording against a much larger
weight of wording, so if garments keep drifting the real fix is to let the user pick the garment type and make the
library's "T-shirt" a variable.

Note that `product_name` cannot help here: the concept prompts contain no placeholders at all (the Master has zero
`{{ }}` and `core.md` has exactly one, `{{category_rules}}`), so what the user types in that field never reaches a
T-shirt prompt.

**The limit is nearly full.** With the block in place the longest company prompt is 31,757 of 32,000 characters: a
margin of **243**. The long one is `held-review`, which is the company Master plus its variation, cast and scene
options, plus the category rules the renderer substitutes into `core`. Before the rights block the margin was 424,
so the Master alone already sat close to the ceiling.

Anything added to the Master, to a cast or scene option, to the apparel category snippet, or to the rights block
itself comes out of those 243 characters. The exhaustive test
`'the company rights block leaves headroom under the 32,000 character limit'` fails below a margin of 150 and prints
the real number, so this is caught at `npm test` rather than at generation time.
