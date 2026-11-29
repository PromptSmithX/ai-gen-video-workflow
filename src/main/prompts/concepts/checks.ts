import {
  type ConceptCheck,
  type ConceptCheckId,
  type ConceptCheckReport,
  type ConceptOption,
  type ConceptOptionKind,
  type CreativePlan,
  montageClipPlan,
} from '@shared/concepts';
import type { QualityReport } from '@shared/prompt';
import type { LoadedConceptLibrary } from './library';

export interface CheckConceptPlanOptions {
  text: string;
  maxChars: number;
  quality: QualityReport;
  isModeAvailable: (modeId: string) => boolean;
  isScriptAvailable?: (modeId: string, scriptId: string) => boolean;
}

const CHECK_LABELS: Record<ConceptCheckId, string> = {
  library_matches: 'Library ID and version match the loaded library',
  mode_available: 'Presentation mode exists and is available',
  script_in_mode: 'Script belongs to the selected presentation mode',
  options_allowed: 'Options are allowed for the selected presentation mode',
  options_compatible: 'Selected options satisfy compatibility rules',
  shot_structure_allowed: 'Shot structure matches script and is allowed by mode',
  no_forbidden_phrases: 'No forbidden phrases or wording from other modes',
  within_length: 'Prompt length is within character limit',
  quality_passed: 'Prompt passes all quality assurance checks',
  montage_valid: 'Montage clips match the library recipe',
};

function sharesTag(a: ConceptOption, b: ConceptOption, tags: string[]): boolean {
  const ta = a.tags.filter((t) => tags.includes(t));
  const tb = b.tags.filter((t) => tags.includes(t));
  return ta.length === 0 || tb.length === 0 || ta.some((t) => tb.includes(t));
}

function getPlanOptionId(plan: CreativePlan, kind: ConceptOptionKind): string | null {
  switch (kind) {
    case 'scenes':
      return plan.sceneId;
    case 'lighting':
      return plan.lightingId;
    case 'casts':
      return plan.castId;
    case 'moods':
      return plan.moodId;
  }
}

/**
 * Validates the structure and consistency of a CreativePlan against the loaded library.
 * Returns the first 6 ConceptCheck items in ConceptCheckId order.
 */
export function validatePlanStructure(
  lib: LoadedConceptLibrary,
  plan: CreativePlan,
  isModeAvailable: (modeId: string) => boolean,
  isScriptAvailable: (modeId: string, scriptId: string) => boolean = () => true,
): ConceptCheck[] {
  const { manifest } = lib;

  if (plan.montage) {
    const recipe = manifest.montage?.recipes.find((item) => item.id === plan.montage?.recipeId);
    const count = plan.montage.clips.length;
    let montageValid = Boolean(recipe && recipe.clips.length === count);
    if (recipe) {
      const modes = new Set<string>();
      for (let index = 0; index < count; index += 1) {
        const clip = plan.montage.clips[index]!;
        const slot = recipe.clips[index];
        const mode = manifest.modes.find((item) => item.id === clip.modeId);
        const script = mode?.scripts.find((item) => item.id === clip.scriptId);
        const expectedWindow = script && manifest.montage ? script.montageWindow ?? manifest.montage.defaultWindow : null;
        const invalidClip =
          !slot ||
          !slot.modes.includes(clip.modeId) ||
          modes.has(clip.modeId) ||
          !mode ||
          !script ||
          script.shotStructure !== 'single' ||
          !isScriptAvailable(clip.modeId, clip.scriptId) ||
          !expectedWindow ||
          clip.window.from !== expectedWindow.from ||
          clip.window.to !== expectedWindow.to;
        if (invalidClip) {
          montageValid = false;
        }
        modes.add(clip.modeId);
      }
      const first = plan.montage.clips[0];
      const expectedShotStructure = ({
        2: 'two-shot',
        3: 'three-shot',
        4: 'four-shot',
      } as Record<number, string>)[count];
      const matchesBasePlan = Boolean(
        first &&
          plan.modeId === first.modeId &&
          plan.scriptId === first.scriptId &&
          plan.sceneId === first.sceneId &&
          plan.castId === first.castId &&
          plan.lightingId === first.lightingId &&
          plan.moodId === first.moodId &&
          plan.shotStructure === expectedShotStructure,
      );
      montageValid = montageValid && matchesBasePlan;
    }
    const merged = plan.montage.clips.map((_, index) => validatePlanStructure(lib, montageClipPlan(plan, index), isModeAvailable, isScriptAvailable));
    const ids: ConceptCheckId[] = ['library_matches', 'mode_available', 'script_in_mode', 'options_allowed', 'options_compatible', 'shot_structure_allowed'];
    return [
      ...ids.map((id) => ({ id, label: CHECK_LABELS[id], passed: merged.every((checks) => checks.find((check) => check.id === id)?.passed ?? false) })),
      { id: 'montage_valid', label: CHECK_LABELS.montage_valid, passed: montageValid },
    ];
  }

  // 1. library_matches
  const libraryMatches = plan.libraryId === manifest.id && plan.libraryVersion === manifest.version;

  // 2. mode_available
  const mode = manifest.modes.find((m) => m.id === plan.modeId);
  const modeAvailable = mode !== undefined && isModeAvailable(plan.modeId);

  // 3. script_in_mode
  const script = mode?.scripts.find((s) => s.id === plan.scriptId);
  const scriptInMode = mode !== undefined && script !== undefined && isScriptAvailable(plan.modeId, plan.scriptId);

  // 4. options_allowed
  let optionsAllowed = mode !== undefined;
  if (mode) {
    const optionKinds: readonly ConceptOptionKind[] = ['scenes', 'lighting', 'casts', 'moods'];
    for (const kind of optionKinds) {
      const allowed = mode[kind];
      const planOptId = getPlanOptionId(plan, kind);
      if (allowed.length === 0) {
        if (planOptId !== null) {
          optionsAllowed = false;
          break;
        }
      } else {
        if (planOptId === null || !allowed.includes(planOptId)) {
          optionsAllowed = false;
          break;
        }
      }
    }
    const extra = plan.extraLocations ?? [];
    if (extra.length !== (script?.locations ?? 1) - 1) optionsAllowed = false;
    for (const x of extra) {
      if (!mode.scenes.includes(x.sceneId) || x.sceneId === plan.sceneId || (mode.lighting.length > 0 ? x.lightingId === null || !mode.lighting.includes(x.lightingId) : x.lightingId !== null)) optionsAllowed = false;
    }
  }

  // 5. options_compatible
  let optionsCompatible = true;
  for (const rule of manifest.compatibility) {
    const [ka, kb] = rule.kinds;
    const idA = getPlanOptionId(plan, ka);
    const idB = getPlanOptionId(plan, kb);
    if (idA !== null && idB !== null) {
      const optA = manifest.options[ka].find((o) => o.id === idA);
      const optB = manifest.options[kb].find((o) => o.id === idB);
      if (!optA || !optB || !sharesTag(optA, optB, rule.tags)) {
        optionsCompatible = false;
        break;
      }
    }
  }
  for (const x of plan.extraLocations ?? []) {
    const sc = manifest.options.scenes.find((o) => o.id === x.sceneId);
    const li = x.lightingId ? manifest.options.lighting.find((o) => o.id === x.lightingId) : undefined;
    for (const rule of manifest.compatibility) if (rule.kinds.includes('scenes') && rule.kinds.includes('lighting') && sc && li && !sharesTag(sc, li, rule.tags)) optionsCompatible = false;
  }

  // 6. shot_structure_allowed
  const shotStructureAllowed =
    mode !== undefined &&
    script !== undefined &&
    plan.shotStructure === script.shotStructure &&
    mode.shotStructures.includes(plan.shotStructure);

  return [
    {
      id: 'library_matches',
      label: CHECK_LABELS.library_matches,
      passed: libraryMatches,
    },
    {
      id: 'mode_available',
      label: CHECK_LABELS.mode_available,
      passed: modeAvailable,
    },
    {
      id: 'script_in_mode',
      label: CHECK_LABELS.script_in_mode,
      passed: scriptInMode,
    },
    {
      id: 'options_allowed',
      label: CHECK_LABELS.options_allowed,
      passed: optionsAllowed,
    },
    {
      id: 'options_compatible',
      label: CHECK_LABELS.options_compatible,
      passed: optionsCompatible,
    },
    {
      id: 'shot_structure_allowed',
      label: CHECK_LABELS.shot_structure_allowed,
      passed: shotStructureAllowed,
    },
  ];

}

/**
 * Checks a planned concept and its rendered text against all 9 checks in ConceptCheckId order.
 */
export function checkConceptPlan(
  lib: LoadedConceptLibrary,
  plan: CreativePlan,
  opts: CheckConceptPlanOptions,
): ConceptCheckReport {
  const { manifest } = lib;
  const structureChecks = validatePlanStructure(lib, plan, opts.isModeAvailable, opts.isScriptAvailable);

  if (plan.montage) {
    const parts = opts.text.split(/===== CLIP \d+\/\d+ =====/).slice(1).map((part) => part.trim());
    const clipReports = plan.montage.clips.map((_, index) =>
      checkConceptPlan(lib, montageClipPlan(plan, index), {
        ...opts,
        text: parts[index] ?? '',
      }),
    );
    const ids: ConceptCheckId[] = ['no_forbidden_phrases', 'within_length', 'quality_passed'];
    const checks = [
      ...structureChecks,
      ...ids.map((id) => ({ id, label: CHECK_LABELS[id], passed: clipReports.every((report) => report.checks.find((check) => check.id === id)?.passed ?? false) })),
    ];
    return { passed: checks.every((check) => check.passed), checks };
  }

  const mode = manifest.modes.find((m) => m.id === plan.modeId);

  // 7. no_forbidden_phrases
  let noForbiddenPhrases = true;
  const lowerText = opts.text.toLowerCase();

  const forbiddenList =
    mode?.block !== undefined
      ? [...manifest.composedForbiddenPhrases, ...(mode.forbiddenPhrases ?? [])]
      : (mode?.forbiddenPhrases ?? []);

  for (const phrase of forbiddenList) {
    if (lowerText.includes(phrase.toLowerCase())) {
      noForbiddenPhrases = false;
      break;
    }
  }
  for (const phrase of (plan.shotStructure === 'single' ? manifest.shotForbiddenPhrases?.single : manifest.shotForbiddenPhrases?.multi) ?? []) if (lowerText.includes(phrase.toLowerCase())) noForbiddenPhrases = false;

  // 8. within_length
  const withinLength = opts.text.length <= opts.maxChars;

  // 9. quality_passed
  const qualityPassed = opts.quality.passed;

  const checks: ConceptCheck[] = [
    ...structureChecks,
    {
      id: 'no_forbidden_phrases',
      label: CHECK_LABELS.no_forbidden_phrases,
      passed: noForbiddenPhrases,
    },
    {
      id: 'within_length',
      label: CHECK_LABELS.within_length,
      passed: withinLength,
    },
    {
      id: 'quality_passed',
      label: CHECK_LABELS.quality_passed,
      passed: qualityPassed,
    },
  ];

  return {
    passed: checks.every((c) => c.passed),
    checks,
  };
}
