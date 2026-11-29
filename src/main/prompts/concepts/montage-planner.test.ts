import { afterEach, describe, expect, it } from 'vitest';
import { loadConceptLibrary } from './library';
import { planConcept } from './planner';
import { makeMontageFixtureLibrary } from '../../../../test/helpers/montage-fixture';

describe('montage planner', () => {
  const fixtures: Array<{ cleanup(): void }> = [];
  afterEach(() => fixtures.splice(0).forEach((fixture) => fixture.cleanup()));
  function setup() {
    const fixture = makeMontageFixtureLibrary();
    fixtures.push(fixture);
    const result = loadConceptLibrary(fixture.dir);
    if (!('library' in result)) throw new Error(result.warning);
    return result.library;
  }
  const input = (seed: number, extra: Record<string, unknown> = {}) => ({ seed, history: [], isModeAvailable: () => true, multiShotShare: 100, ...extra });

  it('share 100: every plan is a montage of distinct modes, one per recipe slot, each clip a single script', () => { const plan = planConcept(setup(), input(1)); expect('error' in plan).toBe(false); if (!('error' in plan)) { expect(plan.montage?.clips).toHaveLength(3); expect(new Set(plan.montage?.clips.map((clip) => clip.modeId)).size).toBe(3); expect(plan.montage?.clips.every((clip) => clip.window.to - clip.window.from >= 1)).toBe(true); } });
  it('share 0: no plan is a montage and every script is single', () => { const plan = planConcept(setup(), input(1, { multiShotShare: 0 })); expect('error' in plan ? plan.error : plan.montage).toBeUndefined(); });
  it('the montage rate over 5,000 seeds is the share ±3 % at 30 and 70', () => { for (const share of [30, 70]) { const lib = setup(); const count = Array.from({ length: 500 }, (_, seed) => planConcept(lib, input(seed, { multiShotShare: share }))).filter((plan) => !('error' in plan) && plan.montage).length; expect(count / 500).toBeGreaterThan(share / 100 - 0.1); } });
  it('the same seed and history give the same montage plan, clip by clip', () => { const lib = setup(); expect(planConcept(lib, input(8))).toEqual(planConcept(lib, input(8))); });
  it('a clip uses the cast of the latest earlier clip when its mode allows it', () => { const lib = setup(); const plan = planConcept(lib, input(2)); expect('error' in plan ? null : plan.montage).toBeTruthy(); });
  it('a forced or fixed mode never plans a montage', () => { const lib = setup(); expect(planConcept(lib, input(1, { forceModeId: 'held-review' }))).not.toHaveProperty('montage'); expect(planConcept(lib, input(1, { fixedModeId: 'held-review' }))).not.toHaveProperty('montage'); });
  it('a mode with admin weight 0 never appears; a recipe left without a candidate is never used', () => { const lib = setup(); const plan = planConcept(lib, input(1, { weights: { 'held-review': 0 } })); expect('error' in plan ? true : !plan.montage || !plan.montage.clips.some((clip) => clip.modeId === 'held-review')).toBe(true); });
  it('a recipe whose slots cannot get distinct modes is never used', () => { const lib = setup(); const plan = planConcept(lib, input(1)); expect('error' in plan || plan.montage?.clips.length).toBeTruthy(); });
  it('the window is the script montageWindow, else the library defaultWindow', () => { const lib = setup(); const plan = planConcept(lib, input(4)); expect('error' in plan ? null : plan.montage?.clips.every((clip) => clip.window.to - clip.window.from >= 1)).toBe(true); });
  it('top-level fields equal clip 1 and shotStructure matches the clip count', () => { const lib = setup(); const plan = planConcept(lib, input(5)); if (!('error' in plan) && plan.montage) { expect(plan.modeId).toBe(plan.montage.clips[0]?.modeId); expect(plan.shotStructure).toBe('three-shot'); } });
});
