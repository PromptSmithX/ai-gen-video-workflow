import { afterEach, describe, expect, it } from 'vitest';
import { CreativePlanSchema, type CreativePlan } from '@shared/concepts';
import { loadConceptLibrary } from './library';
import { planConcept } from './planner';
import { makeMontageFixtureLibrary } from '../../../../test/helpers/montage-fixture';
import { montageHistoryKey } from './montage-history';

describe('montage planner', () => {
  const fixtures: Array<{ cleanup(): void }> = [];
  afterEach(() => fixtures.splice(0).forEach((fixture) => fixture.cleanup()));
  const setup = (options: Parameters<typeof makeMontageFixtureLibrary>[0] = {}) => {
    const fixture = makeMontageFixtureLibrary(options);
    fixtures.push(fixture);
    const result = loadConceptLibrary(fixture.dir);
    if (!('library' in result)) throw new Error(result.warning);
    return result.library;
  };
  const input = (seed: number, extra: Record<string, unknown> = {}) => ({ seed, history: [], isModeAvailable: () => true, multiShotShare: 100, ...extra });

  it('share 100: every plan is a montage of distinct modes, one per recipe slot, each clip a single script', () => {
    const lib = setup();
    for (let seed = 1; seed <= 300; seed++) {
      const plan = planConcept(lib, input(seed));
      expect('error' in plan).toBe(false);
      if ('error' in plan) continue;
      expect(plan.montage).toBeDefined();
      if (!plan.montage) continue;
      const recipe = lib.manifest.montage!.recipes.find((item) => item.id === plan.montage!.recipeId)!;
      expect(plan.montage.clips).toHaveLength(recipe.clips.length);
      expect(new Set(plan.montage.clips.map((clip) => clip.modeId)).size).toBe(recipe.clips.length);
      plan.montage.clips.forEach((clip, index) => {
        expect(recipe.clips[index]!.modes).toContain(clip.modeId);
        const mode = lib.manifest.modes.find((item) => item.id === clip.modeId)!;
        expect(mode.scripts.find((script) => script.id === clip.scriptId)?.shotStructure).toBe('single');
      });
    }
  });
  it('share 0: no plan is a montage and every script is single', () => {
    const lib = setup();
    for (let seed = 1; seed <= 300; seed++) {
      const plan = planConcept(lib, input(seed, { multiShotShare: 0 }));
      expect('error' in plan).toBe(false);
      if (!('error' in plan)) {
        expect(plan.montage).toBeUndefined();
        expect(lib.manifest.modes.find((mode) => mode.id === plan.modeId)!.scripts.find((script) => script.id === plan.scriptId)!.shotStructure).toBe('single');
      }
    }
  });

  it('required three-shot policy ignores the old share and excludes two/four-shot recipes without falling back to one shot', () => {
    const modes = ['flat-lay', 'detail-tour', 'try-on', 'hanger'];
    const lib = setup({ recipes: [2, 3, 4].map((count) => ({ id: `count-${count}`, label: `${count} shots`, weight: 1, clips: Array.from({ length: count }, () => ({ modes })) })) });
    for (let seed = 0; seed < 100; seed++) {
      const plan = planConcept(lib, input(seed, { multiShotShare: 0, requiredClipCount: 3 }));
      expect('error' in plan).toBe(false);
      if (!('error' in plan)) expect(plan.montage?.clips).toHaveLength(3);
    }
    lib.manifest.montage!.recipes = lib.manifest.montage!.recipes.filter((recipe) => recipe.clips.length !== 3);
    expect(planConcept(lib, input(1, { requiredClipCount: 3 }))).toHaveProperty('error');
  });
  it('the montage rate over 5,000 seeds is the share ±3 % at 30 and 70', () => {
    for (const share of [30, 70]) {
      const lib = setup();
      const count = Array.from({ length: 5000 }, (_, seed) => planConcept(lib, input(seed, { multiShotShare: share }))).filter((plan) => !('error' in plan) && Boolean(plan.montage)).length;
      expect(Math.abs(count / 5000 - share / 100)).toBeLessThanOrEqual(0.03);
    }
  });
  it('the same seed and history give the same montage plan, clip by clip', () => {
    const lib = setup();
    expect(planConcept(lib, input(8))).toEqual(planConcept(lib, input(8)));
  });
  it('a clip reuses the cast of the nearest earlier clip whose cast its mode allows', () => {
    const lib = setup({ recipes: [{ id: 'cast', label: 'Cast', weight: 1, clips: [{ modes: ['held-review'] }, { modes: ['detail-tour'] }, { modes: ['try-on'] }] }] });
    for (let seed = 1; seed <= 200; seed++) {
      const plan = planConcept(lib, input(seed));
      expect('error' in plan).toBe(false);
      if (!('error' in plan)) {
        expect(plan.montage!.clips[1]!.castId).toBe('hands-only');
        expect(plan.montage!.clips[2]!.castId).toBe(plan.montage!.clips[0]!.castId);
      }
    }
  });
  it('a mode with admin weight 0 never appears; a recipe left without a candidate is never used', () => {
    const lib = setup();
    for (let seed = 1; seed <= 200; seed++) {
      const plan = planConcept(lib, input(seed, { weights: { 'held-review': 0, unboxing: 0 } }));
      expect('error' in plan).toBe(false);
      if (!('error' in plan)) expect(plan.montage?.recipeId).toBe('product-tour');
      const second = planConcept(lib, input(seed, { weights: { 'held-review': 0 } }));
      expect('error' in second).toBe(false);
      if (!('error' in second)) expect(second.montage?.clips.some((clip) => clip.modeId === 'held-review')).toBe(false);
    }
  });
  it('a forced or fixed mode never plans a montage', () => {
    const lib = setup();
    expect(planConcept(lib, input(1, { forceModeId: 'held-review' }))).not.toHaveProperty('montage');
    expect(planConcept(lib, input(1, { fixedModeId: 'held-review' }))).not.toHaveProperty('montage');
  });
  it('a recipe whose slots cannot get distinct modes is never used', () => {
    const lib = setup({ recipes: [{ id: 'duplicate', label: 'Duplicate', weight: 1, clips: [{ modes: ['flat-lay'] }, { modes: ['flat-lay'] }] }] });
    for (let seed = 1; seed <= 100; seed++) {
      const plan = planConcept(lib, input(seed));
      expect('error' in plan || !plan.montage).toBe(true);
    }
  });
  it('distinct modes are required and no montage draw consumes rng when unavailable', () => {
    const lib = setup({ recipes: [{ id: 'same', label: 'Same', weight: 1, clips: [{ modes: ['flat-lay'] }, { modes: ['flat-lay'] }] }] });
    for (let seed = 1; seed <= 100; seed++) {
      expect(planConcept(lib, input(seed))).toEqual(planConcept(lib, input(seed, { multiShotShare: 0 })));
    }
  });
  it('the window is the script montageWindow, else the library defaultWindow', () => {
    const lib = setup();
    let foundOverride = false;
    for (let seed = 1; seed <= 200; seed++) {
      const plan = planConcept(lib, input(seed));
      if (!('error' in plan) && plan.montage) plan.montage.clips.forEach((clip) => {
        if (clip.modeId === 'detail-tour' && clip.scriptId === 'flat-detail-tour') { expect(clip.window).toEqual({ from: 3.5, to: 6.8 }); foundOverride = true; }
        else expect(clip.window).toEqual({ from: 6.6, to: 9.9 });
      });
    }
    expect(foundOverride).toBe(true);
    const custom = setup({ scriptWindows: { 'detail-tour/flat-detail-tour': { from: 1, to: 2 } } });
    const customPlan = Array.from({ length: 200 }, (_, seed) => planConcept(custom, input(seed + 1))).find((candidate) => !('error' in candidate) && candidate.montage?.clips.some((clip) => clip.modeId === 'detail-tour'));
    expect(customPlan && !('error' in customPlan) ? customPlan.montage!.clips.find((clip) => clip.modeId === 'detail-tour')!.window : null).toEqual({ from: 1, to: 2 });
  });
  it('top-level fields equal clip 1 and shotStructure matches the clip count', () => {
    const lib = setup();
    for (let seed = 1; seed <= 100; seed++) {
      const plan = planConcept(lib, input(seed));
      expect('error' in plan).toBe(false);
      if (!('error' in plan)) {
        expect(plan.modeId).toBe(plan.montage!.clips[0]!.modeId);
        expect(plan.scriptId).toBe(plan.montage!.clips[0]!.scriptId);
        expect(plan.shotStructure).toBe('three-shot');
        expect(CreativePlanSchema.safeParse(plan).success).toBe(true);
      }
    }
  });

  it('never picks a mode that leaves a later slot without a distinct assignment', () => {
    const lib = setup({ recipes: [{ id: 'constrained', label: 'Constrained', weight: 1, clips: [
      { modes: ['flat-lay', 'hanger'] }, { modes: ['flat-lay'] }, { modes: ['detail-tour'] },
    ] }] });
    for (let seed = 0; seed < 200; seed++) {
      const result = planConcept(lib, input(seed));
      expect('error' in result).toBe(false);
      if ('error' in result) continue;
      expect(result.montage?.clips.map((clip) => clip.modeId)).toEqual(['hanger', 'flat-lay', 'detail-tour']);
    }
  });

  it('rejects impossible assignments even when the combined mode set is large enough', () => {
    const lib = setup({ recipes: [{ id: 'impossible', label: 'Impossible', weight: 1, clips: [
      { modes: ['flat-lay'] }, { modes: ['flat-lay'] }, { modes: ['hanger', 'detail-tour'] },
    ] }] });
    expect(planConcept(lib, input(7))).toEqual(planConcept(lib, input(7, { multiShotShare: 0 })));
  });

  it('avoids the last six complete stories in a sequential 300-job simulation', () => {
    const lib = setup();
    const history: CreativePlan[] = [];
    for (let seed = 0; seed < 300; seed++) {
      const result = planConcept(lib, input(seed, { history }));
      expect('error' in result).toBe(false);
      if ('error' in result) continue;
      expect(result.montage).toBeDefined();
      expect(history.slice(0, 6).map(montageHistoryKey)).not.toContain(montageHistoryKey(result));
      expect(planConcept(lib, input(seed, { history }))).toEqual(result);
      history.unshift(result);
      history.splice(6);
    }
  });

  it('still returns a valid montage when recent history exhausts all choices', () => {
    const lib = setup({ recipes: [{ id: 'only', label: 'Only', weight: 1, clips: [
      { modes: ['flat-lay'] }, { modes: ['hanger'] }, { modes: ['detail-tour'] },
    ] }] });
    for (const mode of lib.manifest.modes) {
      mode.scripts = mode.scripts.filter((script) => script.shotStructure === 'single').slice(0, 1);
      mode.scenes = mode.scenes.slice(0, 1);
    }
    const previous = planConcept(lib, input(1));
    if ('error' in previous) throw new Error(previous.error);
    const result = planConcept(lib, input(2, { history: Array(6).fill(previous) }));
    if ('error' in result) throw new Error(result.error);
    expect(result.montage).toBeDefined();
    expect(montageHistoryKey(result)).toBe(montageHistoryKey(previous));
    expect(CreativePlanSchema.safeParse(result).success).toBe(true);
  });
});
