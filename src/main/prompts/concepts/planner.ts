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
  multiShotShare?: number | null;
  isScriptAvailable?: (modeId: string, scriptId: string) => boolean;
  preferredCastIds?: string[];
}

export type PlanConceptResult = CreativePlan | { error: string };

function shotStructureForCount(count: number): ShotStructure {
  if (count === 2) return 'two-shot';
  if (count === 3) return 'three-shot';
  return 'four-shot';
}

function sharesTag(a: ConceptOption, b: ConceptOption, tags: string[]): boolean {
  const ta = a.tags.filter((t) => tags.includes(t));
  const tb = b.tags.filter((t) => tags.includes(t));
  return ta.length === 0 || tb.length === 0 || ta.some((t) => tb.includes(t));
}

interface DrawnOptions {
  script: { id: string; shotStructure: ShotStructure; locations?: 1 | 2 };
  sceneId: string | null;
  lightingId: string | null;
  castId: string | null;
  moodId: string | null;
  extraLocations?: { sceneId: string; lightingId: string | null }[];
}

function planMontage(
  lib: LoadedConceptLibrary,
  input: PlanConceptInput,
  rng: () => number,
  recent: CreativePlan[],
): CreativePlan | null {
  const { manifest } = lib;
  if (!manifest.montage || input.forceModeId !== undefined || input.fixedModeId !== undefined) {
    return null;
  }

  const effectiveWeight = (modeId: string): number => {
    const mode = manifest.modes.find((item) => item.id === modeId);
    if (!mode || !input.isModeAvailable(modeId)) return 0;
    let weight = input.weights?.[modeId] ?? mode.weight;
    const index = recent.findIndex((plan) => plan.modeId === modeId);
    if (index === 0) weight *= manifest.antiRepeat.lastPenalty;
    else if (index > 0 && index < manifest.antiRepeat.recentCount) weight *= manifest.antiRepeat.recentPenalty;
    return weight;
  };

  const candidatesForSlot = (slot: { modes: string[] }): string[] => slot.modes.filter((id) => {
    const mode = manifest.modes.find((item) => item.id === id);
    return Boolean(
      mode &&
      effectiveWeight(id) > 0 &&
      mode.scripts.some(
        (script) =>
          script.shotStructure === 'single' &&
          script.weight > 0 &&
          (input.isScriptAvailable?.(id, script.id) ?? true),
      ),
    );
  });

  const availableRecipes = manifest.montage.recipes.filter((recipe) => {
    const sets = recipe.clips.map(candidatesForSlot);
    return recipe.weight > 0 && sets.every((set) => set.length > 0) && new Set(sets.flat()).size >= sets.length;
  });
  if (availableRecipes.length === 0) return null;

  const share = input.multiShotShare ?? manifest.shotMix?.multiShotShare ?? 0;
  if (share <= 0) return null;
  if (share < 100 && rng() * 100 >= share) return null;

  const recipeTotal = availableRecipes.reduce((sum, recipe) => sum + recipe.weight, 0);
  let recipeThreshold = rng() * recipeTotal;
  let recipe = availableRecipes[0]!;
  for (const candidate of availableRecipes) {
    recipeThreshold -= candidate.weight;
    if (recipeThreshold < 0) {
      recipe = candidate;
      break;
    }
  }

  const used = new Set<string>();
  const modeIds: string[] = [];
  for (const slot of recipe.clips) {
    const candidates = candidatesForSlot(slot).filter((id) => !used.has(id));
    if (candidates.length === 0) return null;
    const total = candidates.reduce((sum, id) => sum + effectiveWeight(id), 0);
    let threshold = rng() * total;
    let picked = candidates[0]!;
    for (const id of candidates) {
      threshold -= effectiveWeight(id);
      if (threshold < 0) {
        picked = id;
        break;
      }
    }
    used.add(picked);
    modeIds.push(picked);
  }

  const clips: NonNullable<CreativePlan['montage']>['clips'] = [];
  const preferredCastIds: string[] = [];
  for (let index = 0; index < modeIds.length; index += 1) {
    const clipResult = planConcept(lib, {
      ...input,
      seed: (input.seed + Math.imul(0x9e3779b9, index + 1)) >>> 0,
      fixedModeId: modeIds[index],
      forceModeId: undefined,
      preferredCastIds: [...preferredCastIds],
    });
    if ('error' in clipResult) return null;
    const mode = manifest.modes.find((item) => item.id === clipResult.modeId);
    const script = mode?.scripts.find((item) => item.id === clipResult.scriptId);
    if (!mode || !script) return null;
    clips.push({
      modeId: clipResult.modeId,
      scriptId: clipResult.scriptId,
      sceneId: clipResult.sceneId,
      castId: clipResult.castId,
      lightingId: clipResult.lightingId,
      moodId: clipResult.moodId,
      window: script.montageWindow ?? manifest.montage.defaultWindow,
    });
    if (clipResult.castId) preferredCastIds.unshift(clipResult.castId);
  }

  const first = clips[0]!;
  return {
    libraryId: manifest.id,
    libraryVersion: manifest.version,
    seed: input.seed,
    modeId: first.modeId,
    scriptId: first.scriptId,
    sceneId: first.sceneId,
    castId: first.castId,
    lightingId: first.lightingId,
    moodId: first.moodId,
    shotStructure: shotStructureForCount(clips.length),
    forcedMode: false,
    montage: { recipeId: recipe.id, clips },
  };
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

  const montage = planMontage(lib, input, rng, recent);
  if (montage) return montage;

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

  if (!selectedMode.scripts.some((s) => s.weight > 0 && (input.isScriptAvailable?.(selectedMode.id, s.id) ?? true))) {
    return { error: 'No concept script is available' };
  }

  const scriptAvailable = (s: { id: string }) => input.isScriptAvailable?.(selectedMode.id, s.id) ?? true;
  const drawOptions = (): DrawnOptions => {
    const available = selectedMode.scripts.filter((s) => s.weight > 0 && scriptAvailable(s));
    const multi = available.filter((s) => s.shotStructure !== 'single');
    const single = available.filter((s) => s.shotStructure === 'single');
    let candidates = manifest.montage ? single : available;
    const share = input.multiShotShare ?? manifest.shotMix?.multiShotShare ?? 0;
    if (!manifest.montage && multi.length > 0 && single.length > 0) candidates = rng() * 100 < share ? multi : single;
    // 3a. Script by weight (all 0 -> first script)
    let totalScriptWeight = 0;
    for (const s of candidates) {
      totalScriptWeight += s.weight;
    }

    if (candidates.length === 0) return { script: selectedMode.scripts[0] as { id: string; shotStructure: ShotStructure; locations?: 1 | 2 }, sceneId: null, lightingId: null, castId: null, moodId: null };
    let pickedScript = candidates[0]!;
    if (totalScriptWeight > 0) {
      const scriptThreshold = rng() * totalScriptWeight;
      let cumScript = 0;
      for (const s of candidates) {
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
        const preferred = kind === 'casts' ? input.preferredCastIds?.find((id) => compatibleIds.includes(id)) : undefined;
        const pickedId = preferred ?? compatibleIds[Math.floor(rng() * compatibleIds.length)]!;
        chosenIds[kind] = pickedId;
        chosenOptions[kind] = getOption(kind, pickedId);
      }
    }

    let extraLocations: { sceneId: string; lightingId: string | null }[] | undefined;
    if (pickedScript.locations === 2 && chosenIds.scenes) {
      const candidatesScenes = selectedMode.scenes.filter((id) => id !== chosenIds.scenes && (selectedMode.lighting.length === 0 || selectedMode.lighting.some((lid) => {
        const sc = getOption('scenes', id); const li = getOption('lighting', lid);
        return !!sc && !!li && manifest.compatibility.every((r) => r.kinds.includes('scenes') && r.kinds.includes('lighting') ? sharesTag(sc, li, r.tags) : true);
      })));
      if (candidatesScenes.length) {
        const sceneId = candidatesScenes[Math.floor(rng() * candidatesScenes.length)]!;
        const lights = selectedMode.lighting.filter((lid) => { const sc=getOption('scenes', sceneId); const li=getOption('lighting', lid); return !!sc && !!li && manifest.compatibility.every((r) => !r.kinds.includes('scenes') || !r.kinds.includes('lighting') || sharesTag(sc, li, r.tags)); });
        extraLocations = [{ sceneId, lightingId: lights.length ? lights[Math.floor(rng()*lights.length)]! : null }];
      } else {
        const sameClassSingles = candidates.filter((s) => (s.locations ?? 1) === 1);
        const otherClassSingles = available.filter((s) => (s.locations ?? 1) === 1 && !candidates.includes(s));
        const replacement = sameClassSingles[0] ?? otherClassSingles[0];
        if (replacement) pickedScript = replacement;
      }
    }
    return {
      script: {
        id: pickedScript.id,
        shotStructure: pickedScript.shotStructure as ShotStructure,
        locations: pickedScript.locations as 1 | 2 | undefined,
      },
      sceneId: chosenIds.scenes,
      lightingId: chosenIds.lighting,
      castId: chosenIds.casts,
      moodId: chosenIds.moods,
      extraLocations,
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
    ...(finalDraw.extraLocations ? { extraLocations: finalDraw.extraLocations } : {}),
  };
}
