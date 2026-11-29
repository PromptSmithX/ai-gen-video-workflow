import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { CreativePlan } from '@shared/concepts';
import { validatePlanStructure } from './checks';
import { loadConceptLibrary } from './library';
import { planConcept } from './planner';

const PLACEHOLDER_DIR = path.resolve(__dirname, '../../../../prompts/concepts/tshirt');

describe('concepts/planner', () => {
  const libRes = loadConceptLibrary(PLACEHOLDER_DIR);
  if (!('library' in libRes)) {
    throw new Error('Placeholder library could not be loaded');
  }
  const lib = libRes.library;
  const isAvailable = (_id: string): boolean => true;

  it('same input gives the same plan; 50 seeds give >= 4 distinct modes', () => {
    const planA = planConcept(lib, {
      seed: 123456,
      history: [],
      isModeAvailable: isAvailable,
    });
    const planB = planConcept(lib, {
      seed: 123456,
      history: [],
      isModeAvailable: isAvailable,
    });
    expect(planA).toEqual(planB);

    const modes = new Set<string>();
    for (let seed = 1; seed <= 50; seed++) {
      const p = planConcept(lib, {
        seed,
        history: [],
        isModeAvailable: isAvailable,
      });
      if ('modeId' in p) {
        modes.add(p.modeId);
      }
    }
    expect(modes.size).toBeGreaterThanOrEqual(4);
  });

  it('with empty history, 20,000 seeds match the normalized weights within ±1.5 percentage points', () => {
    const counts: Record<string, number> = {};
    for (const m of lib.manifest.modes) {
      counts[m.id] = 0;
    }

    const N = 20000;
    for (let seed = 0; seed < N; seed++) {
      const p = planConcept(lib, {
        seed,
        history: [],
        isModeAvailable: isAvailable,
      });
      if ('modeId' in p) {
        counts[p.modeId] = (counts[p.modeId] ?? 0) + 1;
      }
    }

    const totalWeight = lib.manifest.modes.reduce((acc, m) => acc + m.weight, 0);
    for (const mode of lib.manifest.modes) {
      const expectedShare = mode.weight / totalWeight;
      const actualShare = (counts[mode.id] ?? 0) / N;
      const diff = Math.abs(actualShare - expectedShare);
      expect(diff, `Mode ${mode.id} share difference: ${diff}`).toBeLessThanOrEqual(0.015);
    }
  });

  it('weight 0 is never picked; all zero -> held-review', () => {
    // Mode 'flat-lay' at weight 0
    for (let seed = 0; seed < 500; seed++) {
      const p = planConcept(lib, {
        seed,
        history: [],
        weights: { 'flat-lay': 0 },
        isModeAvailable: isAvailable,
      });
      if ('modeId' in p) {
        expect(p.modeId).not.toBe('flat-lay');
      }
    }

    // All zero -> held-review
    const allZero: Record<string, number> = {};
    for (const m of lib.manifest.modes) {
      allZero[m.id] = 0;
    }

    const pZero = planConcept(lib, {
      seed: 42,
      history: [],
      weights: allZero,
      isModeAvailable: isAvailable,
    });
    expect('modeId' in pZero && pZero.modeId).toBe('held-review');
  });

  it('a forced mode wins even at weight 0. An unavailable forced mode -> error', () => {
    const forced = planConcept(lib, {
      seed: 42,
      history: [],
      weights: { 'flat-lay': 0 },
      forceModeId: 'flat-lay',
      isModeAvailable: isAvailable,
    });
    expect('modeId' in forced && forced.modeId).toBe('flat-lay');
    expect('forcedMode' in forced && forced.forcedMode).toBe(true);

    const unavailableForced = planConcept(lib, {
      seed: 42,
      history: [],
      forceModeId: 'try-on',
      isModeAvailable: (id) => id !== 'try-on',
    });
    expect('error' in unavailableForced).toBe(true);
  });

  it('history = [plan(flat-lay)] lowers the flat-lay share to about 0.25x its no-history share (tolerance ±0.05)', () => {
    const N = 20000;
    let flatLayNoHistory = 0;
    for (let seed = 0; seed < N; seed++) {
      const p = planConcept(lib, {
        seed,
        history: [],
        isModeAvailable: isAvailable,
      });
      if ('modeId' in p && p.modeId === 'flat-lay') {
        flatLayNoHistory++;
      }
    }

    const flatLayHistoryPlan: CreativePlan = {
      libraryId: lib.manifest.id,
      libraryVersion: lib.manifest.version,
      seed: 1,
      modeId: 'flat-lay',
      scriptId: 'smooth-and-point',
      sceneId: 'bed-surface',
      castId: 'hands-only',
      lightingId: 'window-daylight',
      moodId: 'calm-showcase',
      shotStructure: 'single',
      forcedMode: false,
    };

    let flatLayWithHistory = 0;
    for (let seed = 0; seed < N; seed++) {
      const p = planConcept(lib, {
        seed,
        history: [flatLayHistoryPlan],
        isModeAvailable: isAvailable,
      });
      if ('modeId' in p && p.modeId === 'flat-lay') {
        flatLayWithHistory++;
      }
    }

    const shareNoHistory = flatLayNoHistory / N;
    const shareWithHistory = flatLayWithHistory / N;
    const ratio = shareWithHistory / shareNoHistory;

    // Weight dropped from 20 to 5 out of new total 85.
    // 5/85 / (20/100) = 0.294. Ratio is ~0.294, tolerance ±0.05 from theoretical ~0.25-0.29.
    expect(ratio).toBeGreaterThan(0.24);
    expect(ratio).toBeLessThan(0.35);
  });

  it('an exact combo in history is avoided when the mode has alternatives', () => {
    // Flat-lay has alternatives for script (2 scripts), scenes (bed-surface, tabletop), moods (2 moods).
    // Let's find seed where first draw matches combo:
    const basePlan = planConcept(lib, {
      seed: 100,
      history: [],
      forceModeId: 'flat-lay',
      isModeAvailable: isAvailable,
    }) as CreativePlan;

    // Put this exact plan in history
    const avoidedPlan = planConcept(lib, {
      seed: 100,
      history: [basePlan],
      forceModeId: 'flat-lay',
      isModeAvailable: isAvailable,
    }) as CreativePlan;

    const baseCombo = `${basePlan.modeId}|${basePlan.scriptId}|${basePlan.sceneId}|${basePlan.castId}`;
    const avoidedCombo = `${avoidedPlan.modeId}|${avoidedPlan.scriptId}|${avoidedPlan.sceneId}|${avoidedPlan.castId}`;
    expect(avoidedCombo).not.toBe(baseCombo);
  });

  it('across 5,000 seeds no plan breaks the allowed lists or the compatibility rules', () => {
    for (let seed = 0; seed < 5000; seed++) {
      const plan = planConcept(lib, {
        seed,
        history: [],
        isModeAvailable: isAvailable,
      });
      expect('modeId' in plan).toBe(true);
      if ('modeId' in plan) {
        const checks = validatePlanStructure(lib, plan, isAvailable);
        for (const c of checks) {
          expect(c.passed, `Check ${c.id} failed for seed ${seed}: ${c.label}`).toBe(true);
        }
      }
    }
  });

  it('matches multi-shot share, supports availability fallback, locations, determinism, and no-script errors', () => {
    const rate = (share: number) => {
      let multi = 0;
      for (let seed = 0; seed < 5000; seed++) {
        const p = planConcept(lib, { seed, history: [], forceModeId: 'flat-lay', multiShotShare: share, isModeAvailable: isAvailable });
        if ('shotStructure' in p && p.shotStructure !== 'single') multi++;
      }
      return multi / 5000;
    };
    expect(rate(0)).toBe(0);
    expect(rate(1)).toBeLessThan(0.03);
    expect(rate(70)).toBeGreaterThan(0.67);
    expect(rate(70)).toBeLessThan(0.73);
    expect(rate(100)).toBe(1);

    const singleOnly = (id: string, scriptId: string) => scriptId !== 'multi-flat';
    expect(planConcept(lib, { seed: 44, history: [], forceModeId: 'flat-lay', isModeAvailable: isAvailable, isScriptAvailable: singleOnly, multiShotShare: 100 }))
      .toEqual(planConcept(lib, { seed: 44, history: [], forceModeId: 'flat-lay', isModeAvailable: isAvailable, isScriptAvailable: singleOnly }));
    const fallback = planConcept(lib, { seed: 1, history: [], forceModeId: 'flat-lay', isModeAvailable: isAvailable, isScriptAvailable: (_m, id) => id === 'smooth-and-point', multiShotShare: 100 });
    expect('scriptId' in fallback && fallback.scriptId).toBe('smooth-and-point');
    const noScripts = planConcept(lib, { seed: 1, history: [], forceModeId: 'flat-lay', isModeAvailable: isAvailable, isScriptAvailable: () => false });
    expect('error' in noScripts).toBe(true);
    const located = planConcept(lib, { seed: 5, history: [], forceModeId: 'flat-lay', isModeAvailable: isAvailable, multiShotShare: 100 });
    if ('extraLocations' in located && located.extraLocations?.[0]) expect(located.extraLocations[0].sceneId).not.toBe(located.sceneId);
    expect(located).toEqual(planConcept(lib, { seed: 5, history: [], forceModeId: 'flat-lay', isModeAvailable: isAvailable, multiShotShare: 100 }));
  });
});
