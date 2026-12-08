/**
 * Concept composition ("Prompt Composition System") shared contracts.
 *
 * A concept-template prompt is not one fixed text. Main picks ONE presentation mode (weighted, with anti-repeat over
 * recent jobs), then only mode-compatible scene / cast / lighting / mood / script options, and composes the prompt
 * from a concept library in block order:
 *   opening → A product preservation core → B mode rules → C mood → D cast → E scene + lighting → F/G script
 *   → H negatives (library-wide + mode) → I output.
 * The chosen plan travels preview → createJob unchanged, so the previewed text is exactly the text that is sent, and
 * the plan is stored per job (traceability + anti-repeat). A preset mode (held-review) instead sends an existing
 * prompt template verbatim (company Master V3.2) plus a short cast/scene variation block.
 *
 * Library layout (see docs/prompts/tshirt-concepts.md): `<dir>/library.json` (ConceptLibraryManifestSchema) plus the
 * markdown files it references. One library per entry of CONCEPT_TEMPLATES (T-shirt, wrapping paper, blanket):
 * company library `prompts/company/concepts/<dir>/` (gitignored, proprietary), tracked placeholder
 * `prompts/concepts/<dir>/`.
 */
import { z } from 'zod';

/** Virtual template id. Listed by the PromptService only when a concept library is loaded. */
export const CONCEPT_TEMPLATE_ID = 'tshirt-concepts';
export const GIFTWRAP_CONCEPT_TEMPLATE_ID = 'giftwrap-concepts';
export const BLANKET_CONCEPT_TEMPLATE_ID = 'blanket-concepts';

export interface ConceptTemplateDef {
  /** Template id = library.json `id`. */
  id: string;
  /** Library folder name under prompts/company/concepts/ and prompts/concepts/. */
  dir: string;
  /** Category ids that use this template. */
  categoryIds: readonly string[];
  /** Short product label for UI. */
  label: string;
}

export const CONCEPT_TEMPLATES: readonly ConceptTemplateDef[] = [
  { id: CONCEPT_TEMPLATE_ID, dir: 'tshirt', categoryIds: ['t-shirt'], label: 'T-shirt' },
  { id: GIFTWRAP_CONCEPT_TEMPLATE_ID, dir: 'giftwrap', categoryIds: ['wrapping-paper'], label: 'Wrapping paper' },
  { id: BLANKET_CONCEPT_TEMPLATE_ID, dir: 'blanket', categoryIds: ['blanket', 'woven-blanket'], label: 'Blanket' },
];

/** Category labels used in concept pair error messages. */
const CONCEPT_CATEGORY_LABELS: Readonly<Record<string, string>> = {
  't-shirt': 'T-shirt',
  'wrapping-paper': 'Wrapping Paper',
  blanket: 'Blanket',
  'woven-blanket': 'Woven Blanket',
};

/** Category ids whose default template is the concept template. Every other category keeps its current default. */
export const CONCEPT_CATEGORY_IDS: readonly string[] = CONCEPT_TEMPLATES.flatMap((template) => [...template.categoryIds]);

export function isConceptTemplateId(id: string): boolean {
  return CONCEPT_TEMPLATES.some((template) => template.id === id);
}

export function isConceptCategory(categoryId: string): boolean {
  return CONCEPT_CATEGORY_IDS.includes(categoryId);
}

export function getConceptTemplateDef(id: string): ConceptTemplateDef | undefined {
  return CONCEPT_TEMPLATES.find((template) => template.id === id);
}

export function conceptTemplateIdForCategory(categoryId: string): string | null {
  return CONCEPT_TEMPLATES.find((template) => template.categoryIds.includes(categoryId))?.id ?? null;
}

export function isConceptPairValid(templateId: string, categoryId: string): boolean {
  return getConceptTemplateDef(templateId)?.categoryIds.includes(categoryId) ?? false;
}

export function isNonTshirtConceptTemplateId(id: string): boolean {
  return isConceptTemplateId(id) && id !== CONCEPT_TEMPLATE_ID;
}

export function conceptPairErrorMessage(templateId: string, categoryId: string): string {
  if (templateId === CONCEPT_TEMPLATE_ID) {
    return 'The T-shirt concept template is only available for the T-shirt category';
  }
  const template = getConceptTemplateDef(templateId);
  const ownCategoryId = template?.categoryIds[0] ?? categoryId;
  const categoryLabel = CONCEPT_CATEGORY_LABELS[ownCategoryId] ?? ownCategoryId;
  return `The ${template?.label ?? 'Concept'} concept template is only available for the ${categoryLabel} category`;
}

/** Shot structures. Phase 1 libraries use only 'single' (one continuous take per Muse generation). */
export const SHOT_STRUCTURES = ['single', 'two-shot', 'three-shot', 'four-shot'] as const;
export type ShotStructure = (typeof SHOT_STRUCTURES)[number];
export const SHOT_COUNTS: Record<ShotStructure, number> = { single: 1, 'two-shot': 2, 'three-shot': 3, 'four-shot': 4 };
export function isMultiShot(s: ShotStructure): boolean { return s !== 'single'; }
export const MONTAGE_MIN_CLIPS = 2;
export const MONTAGE_MAX_CLIPS = 4;
export const ConceptMontageWindowSchema = z.object({ from: z.number().min(0).max(60), to: z.number().min(0).max(60) }).refine((w) => w.to - w.from >= 1);
export type ConceptMontageWindow = z.infer<typeof ConceptMontageWindowSchema>;

/** Relative artwork / continuity risk of a mode; informational (Admin). */
export const CONCEPT_RISKS = ['low', 'medium', 'high'] as const;
export type ConceptRisk = (typeof CONCEPT_RISKS)[number];

/** Option kinds a mode can allow. A mode with an empty list for a kind gets `null` for it in the plan. */
export const CONCEPT_OPTION_KINDS = ['scenes', 'casts', 'lighting', 'moods'] as const;
export type ConceptOptionKind = (typeof CONCEPT_OPTION_KINDS)[number];

/** Ids in library.json and plans: lowercase kebab-case, ≤ 64 chars. */
export const ConceptIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);

/** A markdown file inside the library dir: kebab-case segments joined by '/', ending in .md (no '..', no root). */
export const ConceptFileSchema = z
  .string()
  .max(200)
  .regex(/^[a-z0-9][a-z0-9-]*(\/[a-z0-9][a-z0-9-]*)*\.md$/);

export const CONCEPT_SEED_MAX = 0xffffffff;
/** Planner seed (uint32). The renderer draws one with crypto.getRandomValues; main draws one when none is given. */
export const ConceptSeedSchema = z.number().int().min(0).max(CONCEPT_SEED_MAX);
export const ConceptPresetPatchSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('replaceLine'), find: z.string().min(1).max(500), replace: z.string().min(1).max(500) }),
  z.object({ op: z.literal('replaceToEnd'), fromLine: z.string().min(1).max(300), file: ConceptFileSchema }),
]);
export type ConceptPresetPatch = z.infer<typeof ConceptPresetPatchSchema>;
export const ConceptExtraLocationSchema = z.object({ sceneId: ConceptIdSchema, lightingId: ConceptIdSchema.nullable() });
export type ConceptExtraLocation = z.infer<typeof ConceptExtraLocationSchema>;
export const ConceptMontageClipSchema = z.object({ modeId: ConceptIdSchema, scriptId: ConceptIdSchema, sceneId: ConceptIdSchema.nullable(), castId: ConceptIdSchema.nullable(), lightingId: ConceptIdSchema.nullable(), moodId: ConceptIdSchema.nullable(), window: ConceptMontageWindowSchema });
export type ConceptMontageClip = z.infer<typeof ConceptMontageClipSchema>;
export interface ConceptShotMixSummary { defaultShare: number; share: number; montage: boolean; requiredClips?: 3; }

/** Admin weight overrides: mode id → weight (0 = disabled). Modes missing here keep their library weight. */
export const ConceptWeightsSchema = z.record(ConceptIdSchema, z.number().min(0).max(1000));
export type ConceptWeights = z.infer<typeof ConceptWeightsSchema>;

/** The creative choices one concept-template prompt was composed from. */
export const CreativePlanSchema = z.object({
  /** Manifest id (= CONCEPT_TEMPLATE_ID). */
  libraryId: ConceptIdSchema,
  /** Manifest version the plan was made with; a plan from another version is rejected at createJob. */
  libraryVersion: z.string().min(1).max(50),
  seed: ConceptSeedSchema,
  modeId: ConceptIdSchema,
  scriptId: ConceptIdSchema,
  sceneId: ConceptIdSchema.nullable(),
  castId: ConceptIdSchema.nullable(),
  lightingId: ConceptIdSchema.nullable(),
  moodId: ConceptIdSchema.nullable(),
  shotStructure: z.enum(SHOT_STRUCTURES),
  /** True when an admin forced the mode for testing: weights and anti-repeat were skipped for the mode pick. */
  forcedMode: z.boolean(),
  extraLocations: z.array(ConceptExtraLocationSchema).max(1).optional(),
  montage: z.object({ recipeId: ConceptIdSchema, clips: z.array(ConceptMontageClipSchema).min(2).max(4) }).optional(),
});
export type CreativePlan = z.infer<typeof CreativePlanSchema>;

/** Human-readable labels of a plan, from the library. An id the library no longer has falls back to the raw id. */
export interface CreativePlanLabels {
  mode: string;
  script: string;
  scene: string | null;
  cast: string | null;
  lighting: string | null;
  mood: string | null;
  shots?: string;
  extraScenes?: string[];
  clips?: Array<{ mode: string; script: string; scene: string | null; cast: string | null }>;
}

export interface ConceptDescription {
  /** One line for chips, e.g. "Flat Lay Product Review · Bed surface · Hands only · Soft window daylight". */
  summary: string;
  labels: CreativePlanLabels;
}

/** Pre-send checklist (spec §14), evaluated on every concept render. */
export type ConceptCheckId =
  | 'library_matches'
  | 'mode_available'
  | 'script_in_mode'
  | 'options_allowed'
  | 'options_compatible'
  | 'shot_structure_allowed'
  | 'no_forbidden_phrases'
  | 'within_length'
  | 'quality_passed'
  | 'montage_valid';
  
  
  

export interface ConceptCheck {
  id: ConceptCheckId;
  label: string;
  passed: boolean;
}

export interface ConceptCheckReport {
  passed: boolean;
  checks: ConceptCheck[];
}

/** Returned next to the text by a concept-template render (`RenderedPrompt.concept`). */
export interface ConceptView extends ConceptDescription {
  plan: CreativePlan;
  checks: ConceptCheckReport;
  clipChars?: number[];
}

/** A mode as listed for the template picker and Admin (`PromptTemplateSummary.conceptModes`). */
export interface ConceptModeSummary {
  id: string;
  label: string;
  risk: ConceptRisk;
  /** Weight in library.json. */
  defaultWeight: number;
  /** Effective weight after the admin override; 0 = disabled. */
  weight: number;
  /** False when the mode cannot be composed here (e.g. its preset template is not loaded). */
  available: boolean;
}

// ------------------------------------------------ library.json ------------------------------------------------
// Structural schema only. The loader (src/main/prompts/concepts) additionally enforces: unique ids per list,
// manifest id === CONCEPT_TEMPLATE_ID, every id a mode allows exists in `options`, every composed mode's scripts
// have a `file`, every file exists inside the library dir, and no `{{…}}` in any text except exactly one
// `{{category_rules}}` in the core block.

export const ConceptOptionSchema = z.object({
  id: ConceptIdSchema,
  label: z.string().min(1).max(100),
  /** Compatibility tags, e.g. indoor | outdoor (see `compatibility`). */
  tags: z.array(ConceptIdSchema).max(10),
  /** 1–3 standalone sentences, inserted verbatim. */
  text: z.string().min(1).max(2000),
});
export type ConceptOption = z.infer<typeof ConceptOptionSchema>;

export const ConceptScriptSchema = z.object({
  id: ConceptIdSchema,
  label: z.string().min(1).max(100),
  /** Relative pick weight inside the mode. */
  weight: z.number().min(0).max(1000),
  /** Actions + camera timeline (blocks F and G). Required in composed modes; a preset carries its own timeline. */
  file: ConceptFileSchema.optional(),
  shotStructure: z.enum(SHOT_STRUCTURES),
  locations: z.union([z.literal(1), z.literal(2)]).optional(),
  presetPatches: z.array(ConceptPresetPatchSchema).max(20).optional(),
  montageWindow: ConceptMontageWindowSchema.optional(),
});
export type ConceptScript = z.infer<typeof ConceptScriptSchema>;

export const ConceptMontageRecipeSchema = z.object({ id: ConceptIdSchema, label: z.string().min(1).max(100), weight: z.number().min(0).max(1000), clips: z.array(z.object({ modes: z.array(ConceptIdSchema).min(1).max(20) })).min(2).max(4) });
export type ConceptMontageRecipe = z.infer<typeof ConceptMontageRecipeSchema>;

export const ConceptModeSchema = z
  .object({
    id: ConceptIdSchema,
    label: z.string().min(1).max(100),
    risk: z.enum(CONCEPT_RISKS),
    /** Default pick weight (spec §8.2). */
    weight: z.number().min(0).max(1000),
    /**
     * Composed mode: markdown file with three sections, each opened by a marker line on its own:
     * `<!-- OPENING -->` (1–3 sentences that open the prompt), `<!-- RULES -->` (block B: physical state and rules)
     * and `<!-- AVOID -->` (mode negatives, appended to block H). Marker lines are not part of the prompt.
     */
    block: ConceptFileSchema.optional(),
    /**
     * Preset mode: the body of prompt template `templateId` verbatim (default version), then the `variation` file
     * and the chosen cast + scene texts. Unavailable when that template is not loaded.
     */
    preset: z.object({ templateId: ConceptIdSchema, variation: ConceptFileSchema }).optional(),
    scenes: z.array(ConceptIdSchema).max(30),
    casts: z.array(ConceptIdSchema).max(30),
    lighting: z.array(ConceptIdSchema).max(30),
    moods: z.array(ConceptIdSchema).max(30),
    shotStructures: z.array(z.enum(SHOT_STRUCTURES)).min(1),
    scripts: z.array(ConceptScriptSchema).min(1).max(10),
    /** Case-insensitive phrases this mode's composed text must not contain. */
    forbiddenPhrases: z.array(z.string().min(1).max(200)).max(50),
  })
  .refine((m) => (m.block === undefined) !== (m.preset === undefined), {
    message: 'A mode needs exactly one of "block" or "preset"',
  });
export type ConceptMode = z.infer<typeof ConceptModeSchema>;

/** When both chosen options (of the two kinds) carry at least one of `tags`, they must share one of them. */
export const ConceptCompatibilityRuleSchema = z.object({
  kinds: z.tuple([z.enum(CONCEPT_OPTION_KINDS), z.enum(CONCEPT_OPTION_KINDS)]),
  tags: z.array(ConceptIdSchema).min(1).max(10),
});
export type ConceptCompatibilityRule = z.infer<typeof ConceptCompatibilityRuleSchema>;

export const ConceptAntiRepeatSchema = z.object({
  /** How many recent concept jobs (newest first) the planner reads. */
  window: z.number().int().min(0).max(200),
  /** Weight multiplier for the mode of the most recent job. */
  lastPenalty: z.number().min(0).max(1),
  /** The 2nd … recentCount-th most recent jobs' modes get `recentPenalty`. */
  recentCount: z.number().int().min(0).max(50),
  recentPenalty: z.number().min(0).max(1),
  /** Avoid an exact (mode, script, scene, cast) combination seen in this many recent jobs… */
  comboWindow: z.number().int().min(0).max(200),
  /** …trying at most this many draws inside the chosen mode. */
  comboAttempts: z.number().int().min(1).max(100),
});
export type ConceptAntiRepeat = z.infer<typeof ConceptAntiRepeatSchema>;

export const ConceptLibraryManifestSchema = z.object({
  /** Must equal CONCEPT_TEMPLATE_ID. */
  id: ConceptIdSchema,
  version: z.string().regex(/^[A-Za-z0-9._-]{1,50}$/),
  title: z.string().min(1).max(200),
  /** True for the tracked placeholder library (UI shows [PLACEHOLDER]). */
  placeholder: z.boolean(),
  note: z.string().max(500).optional(),
  /** Seconds the scripts are written for (informational: Muse has no duration field). */
  durationSeconds: z.number().int().positive().max(60),
  /** Library-wide blocks: A (core, holds `{{category_rules}}`), H (negatives) and I (output). */
  blocks: z.object({
    core: ConceptFileSchema,
    negatives: ConceptFileSchema,
    output: ConceptFileSchema,
    outputMultiShot: ConceptFileSchema.optional(),
    /**
     * Optional block placed before every other block, in every mode and every montage clip: the standing
     * statement of who owns the product and under what licence its printed artwork is used. A library without
     * it renders exactly as before.
     */
    rights: ConceptFileSchema.optional(),
    /**
     * Longer rights statement appended to `rights`, for composed modes only. A preset mode carries the company
     * Master, which leaves barely 250 characters under the 32,000 limit; composed modes have over 12,000 free.
     */
    rightsDetail: ConceptFileSchema.optional(),
    /**
     * Optional craft block (hands, fabric physics, people, look and sound). When present, composed modes use the
     * lean layout: core directly after the rights blocks, before the mode opening, and craft after the script.
     * A library without it renders exactly as before.
     */
    craft: ConceptFileSchema.optional(),
  }),
  shotMix: z.object({ multiShotShare: z.number().int().min(0).max(100) }).optional(),
  shotForbiddenPhrases: z.object({ single: z.array(z.string().min(1).max(200)).max(50).default([]), multi: z.array(z.string().min(1).max(200)).max(50).default([]) }).optional(),
  montage: z.object({ sourceSeconds: z.number().positive().max(60), defaultWindow: ConceptMontageWindowSchema, recipes: z.array(ConceptMontageRecipeSchema).min(1).max(20) }).optional(),
  /** Heading lines the composer puts above the option texts of blocks C, D and E. */
  sections: z.object({
    mood: z.string().min(1).max(200),
    cast: z.string().min(1).max(200),
    environment: z.string().min(1).max(200),
  }),
  antiRepeat: ConceptAntiRepeatSchema,
  compatibility: z.array(ConceptCompatibilityRuleSchema).max(20),
  /** Case-insensitive phrases no composed (non-preset) mode may contain, e.g. the held-review two-garment wording. */
  composedForbiddenPhrases: z.array(z.string().min(1).max(200)).max(100),
  options: z.object({
    scenes: z.array(ConceptOptionSchema).max(50),
    casts: z.array(ConceptOptionSchema).max(50),
    lighting: z.array(ConceptOptionSchema).max(50),
    moods: z.array(ConceptOptionSchema).max(50),
  }),
  modes: z.array(ConceptModeSchema).min(1).max(20),
});
export type ConceptLibraryManifest = z.infer<typeof ConceptLibraryManifestSchema>;


export function isMontagePlan(plan: CreativePlan): boolean { return (plan.montage?.clips.length ?? 0) >= MONTAGE_MIN_CLIPS; }
export function montageClipPlan(plan: CreativePlan, index: number): CreativePlan {
  const c = plan.montage?.clips[index];
  if (!c) throw new Error('Montage clip index out of range');
  return { libraryId: plan.libraryId, libraryVersion: plan.libraryVersion, seed: plan.seed, modeId: c.modeId, scriptId: c.scriptId, sceneId: c.sceneId, castId: c.castId, lightingId: c.lightingId, moodId: c.moodId, shotStructure: 'single', forcedMode: false };
}
