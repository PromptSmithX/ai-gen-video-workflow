import {
  type ConceptOption,
  type ConceptOptionKind,
  type ConceptWeights,
  type CreativePlan,
  type ShotStructure,
} from '@shared/concepts';
import type { LoadedConceptLibrary } from './library';
import { createRng } from './rng';

export interface PlanConceptInput {
  seed: number;
  history: CreativePlan[];
  weights?: ConceptWeights | null;
  forceModeId?: string;
  fixedModeId?: string;
  isModeAvailable: (modeId: string) => boolean;
}

export type PlanConceptResult = CreativePlan | { error: string };

function sharesTag(a: ConceptOption, b: ConceptOption, tags: string[]): boolean {
  const ta = a.tags.filter((t) => tags.includes(t));
  const tb = b.tags.filter((t) => tags.includes(t));
  return ta.length === 0 || tb.length === 0 || ta.some((t) => tb.includes(t));
}

interface DrawnOptions {
  script: { id: string; shotStructure: ShotStructure };
  sceneId: string | null;
  lightingId: string | null;
  castId: string | null;
  moodId: string | null;
}

/**
 * Plans a creative plan from a loaded concept library and input settings.
 * Pure and deterministic mulberry32 stream starting from seed.
 */
export function planConcept(lib: LoadedConceptLibrary, input: PlanConceptInput): PlanConceptResult {
  const { manifest } = lib;
  const rng = createRng(input.seed);

  // 1. recent = history.filter(p => p.libraryId === manifest.id).slice(0, antiRepeat.window), newest first.
  const recent = input.history
    .filter((p) => p.libraryId === manifest.id)
    .slice(0, manifest.antiRepeat.window);

  // 2. Mode selection
  let selectedMode = manifest.modes[0]!;
  let forcedMode = false;

  if (input.forceModeId !== undefined) {
    const found = manifest.modes.find((m) => m.id === input.forceModeId);
    if (!found || !input.isModeAvailable(input.forceModeId)) {
      return { error: `Forced mode "${input.forceModeId}" is not available` };
    }
    selectedMode = found;
    forcedMode = true;
  } else if (input.fixedModeId !== undefined) {
    const found = manifest.modes.find((m) => m.id === input.fixedModeId);
    if (!found || !input.isModeAvailable(input.fixedModeId)) {
      return { error: `Fixed mode "${input.fixedModeId}" is not available` };
    }
    selectedMode = found;
    forcedMode = false;
  } else {
    const effectiveWeights: Record<string, number> = {};
    let totalWeight = 0;

    for (const mode of manifest.modes) {
      if (!input.isModeAvailable(mode.id)) {
        effectiveWeights[mode.id] = 0;
        continue;
      }

      let w = input.weights?.[mode.id] ?? mode.weight;
      if (w > 0) {
        const i = recent.findIndex((p) => p.modeId === mode.id);
        if (i === 0) {
          w *= manifest.antiRepeat.lastPenalty;
        } else if (i > 0 && i < manifest.antiRepeat.recentCount) {
          w *= manifest.antiRepeat.recentPenalty;
        }
      }
      effectiveWeights[mode.id] = w;
      totalWeight += w;
    }

    if (totalWeight <= 0) {
      const heldReview = manifest.modes.find((m) => m.id === 'held-review');
      if (heldReview && input.isModeAvailable('held-review')) {
        selectedMode = heldReview;
      } else {
        const firstAvailable = manifest.modes.find((m) => input.isModeAvailable(m.id));
        if (!firstAvailable) {
          return { error: 'No concept mode is available' };
        }
        selectedMode = firstAvailable;
      }
    } else {
      const threshold = rng() * totalWeight;
      let cumWeight = 0;
      let chosen = manifest.modes.find((m) => (effectiveWeights[m.id] ?? 0) > 0)!;

      for (const mode of manifest.modes) {
        const w = effectiveWeights[mode.id] ?? 0;
        if (w > 0) {
          cumWeight += w;
          if (threshold < cumWeight) {
            chosen = mode;
            break;
          }
        }
      }
      selectedMode = chosen;
    }
  }

  // 3. Options selection
  const comboWindow = recent.slice(0, manifest.antiRepeat.comboWindow);
  const recentComboKeys = new Set(
    comboWindow.map((p) => `${p.modeId}|${p.scriptId}|${p.sceneId}|${p.castId}`),
  );

  const getOption = (kind: ConceptOptionKind, id: string | null): ConceptOption | undefined => {
    if (!id) return undefined;
    return manifest.options[kind].find((o) => o.id === id);
  };

  const drawOptions = (): DrawnOptions => {
    // 3a. Script by weight (all 0 -> first script)
    let totalScriptWeight = 0;
    for (const s of selectedMode.scripts) {
      totalScriptWeight += s.weight;
    }

    let pickedScript = selectedMode.scripts[0]!;
    if (totalScriptWeight > 0) {
      const scriptThreshold = rng() * totalScriptWeight;
      let cumScript = 0;
      for (const s of selectedMode.scripts) {
        if (s.weight > 0) {
          cumScript += s.weight;
          if (scriptThreshold < cumScript) {
            pickedScript = s;
            break;
          }
        }
      }
    }

    // 3b. scene, lighting, cast, mood in that order
    const chosenOptions: Record<ConceptOptionKind, ConceptOption | undefined> = {
      scenes: undefined,
      lighting: undefined,
      casts: undefined,
      moods: undefined,
    };
    const chosenIds: Record<ConceptOptionKind, string | null> = {
      scenes: null,
      lighting: null,
      casts: null,
      moods: null,
    };

    const kindsInOrder: readonly ConceptOptionKind[] = ['scenes', 'lighting', 'casts', 'moods'];

    for (const kind of kindsInOrder) {
      const allowedList = selectedMode[kind];
      if (allowedList.length === 0) {
        chosenIds[kind] = null;
        chosenOptions[kind] = undefined;
        continue;
      }

      const compatibleIds = allowedList.filter((id) => {
        const cand = getOption(kind, id);
        if (!cand) return false;

        return manifest.compatibility.every((rule) => {
          const [ka, kb] = rule.kinds;
          if (ka !== kind && kb !== kind) return true;
          const otherKind = ka === kind ? kb : ka;
          const otherOption = chosenOptions[otherKind];
          if (!otherOption) return true;
          return sharesTag(cand, otherOption, rule.tags);
        });
      });

      if (compatibleIds.length === 0) {
        chosenIds[kind] = null;
        chosenOptions[kind] = undefined;
      } else {
        const pickedIdx = Math.floor(rng() * compatibleIds.length);
        const pickedId = compatibleIds[pickedIdx]!;
        chosenIds[kind] = pickedId;
        chosenOptions[kind] = getOption(kind, pickedId);
      }
    }

    return {
      script: {
        id: pickedScript.id,
        shotStructure: pickedScript.shotStructure as ShotStructure,
      },
      sceneId: chosenIds.scenes,
      lightingId: chosenIds.lighting,
      castId: chosenIds.casts,
      moodId: chosenIds.moods,
    };
  };

  const maxAttempts = Math.max(1, manifest.antiRepeat.comboAttempts);
  let acceptedDraw: DrawnOptions | null = null;
  let firstDraw: DrawnOptions | null = null;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const currentDraw = drawOptions();
    if (attempt === 0) {
      firstDraw = currentDraw;
    }

    const comboKey = `${selectedMode.id}|${currentDraw.script.id}|${currentDraw.sceneId}|${currentDraw.castId}`;
    if (!recentComboKeys.has(comboKey)) {
      acceptedDraw = currentDraw;
      break;
    }
  }

  const finalDraw = acceptedDraw ?? firstDraw!;

  return {
    libraryId: manifest.id,
    libraryVersion: manifest.version,
    seed: input.seed,
    modeId: selectedMode.id,
    scriptId: finalDraw.script.id,
    sceneId: finalDraw.sceneId,
    castId: finalDraw.castId,
    lightingId: finalDraw.lightingId,
    moodId: finalDraw.moodId,
    shotStructure: finalDraw.script.shotStructure,
    forcedMode,
  };
}
