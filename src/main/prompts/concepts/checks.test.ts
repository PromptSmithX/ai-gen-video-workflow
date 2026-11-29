import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { CreativePlan } from '@shared/concepts';
import { checkConceptPlan } from './checks';
import { composeConceptBody } from './composer';
import { loadConceptLibrary } from './library';

const PLACEHOLDER_DIR = path.resolve(__dirname, '../../../../prompts/concepts/tshirt');

describe('concepts/checks', () => {
  const libRes = loadConceptLibrary(PLACEHOLDER_DIR);
  if (!('library' in libRes)) {
    throw new Error('Placeholder library could not be loaded');
  }
  const lib = libRes.library;
  const isAvailable = (_id: string): boolean => true;

  const validPlan: CreativePlan = {
    libraryId: lib.manifest.id,
    libraryVersion: lib.manifest.version,
    seed: 10,
    modeId: 'flat-lay',
    scriptId: 'smooth-and-point',
    sceneId: 'bed-surface',
    castId: 'hands-only',
    lightingId: 'window-daylight',
    moodId: 'calm-showcase',
    shotStructure: 'single',
    forcedMode: false,
  };

  const validOpts = {
    text: 'A clean video text without forbidden phrases.',
    maxChars: 1000,
    quality: { passed: true, checks: [] },
    isModeAvailable: isAvailable,
  };

  it('all 9 checks pass on a good plan and good text', () => {
    const report = checkConceptPlan(lib, validPlan, validOpts);
    expect(report.passed).toBe(true);
    expect(report.checks).toHaveLength(9);
    for (const c of report.checks) {
      expect(c.passed, `Check ${c.id} should have passed`).toBe(true);
    }
  });

  it('check 1: library_matches fails on version mismatch', () => {
    const plan = { ...validPlan, libraryVersion: 'wrong-v2' };
    const report = checkConceptPlan(lib, plan, validOpts);
    const check = report.checks.find((c) => c.id === 'library_matches')!;
    expect(check.passed).toBe(false);
  });

  it('check 2: mode_available fails when isModeAvailable returns false', () => {
    const report = checkConceptPlan(lib, validPlan, {
      ...validOpts,
      isModeAvailable: (id) => id !== 'flat-lay',
    });
    const check = report.checks.find((c) => c.id === 'mode_available')!;
    expect(check.passed).toBe(false);
  });

  it('check 3: script_in_mode fails when script is not in mode', () => {
    const plan = { ...validPlan, scriptId: 'rack-reveal' }; // script from hanger mode
    const report = checkConceptPlan(lib, plan, validOpts);
    const check = report.checks.find((c) => c.id === 'script_in_mode')!;
    expect(check.passed).toBe(false);
  });

  it('check 4: options_allowed fails when option is not in mode allowed list', () => {
    const plan = { ...validPlan, sceneId: 'patio' }; // patio is outdoor, not in flat-lay
    const report = checkConceptPlan(lib, plan, validOpts);
    const check = report.checks.find((c) => c.id === 'options_allowed')!;
    expect(check.passed).toBe(false);
  });

  it('check 5: options_compatible fails when options violate compatibility rule', () => {
    // try-on mode allows both 'patio' (outdoor) and 'window-daylight' (indoor)
    const incompatiblePlan: CreativePlan = {
      libraryId: lib.manifest.id,
      libraryVersion: lib.manifest.version,
      seed: 10,
      modeId: 'try-on',
      scriptId: 'front-fit-check',
      sceneId: 'patio', // outdoor
      castId: 'woman',
      lightingId: 'window-daylight', // indoor
      moodId: 'outfit-check',
      shotStructure: 'single',
      forcedMode: false,
    };
    const report = checkConceptPlan(lib, incompatiblePlan, validOpts);
    const check = report.checks.find((c) => c.id === 'options_compatible')!;
    expect(check.passed).toBe(false);
  });

  it('check 6: shot_structure_allowed fails when shot structure does not match script', () => {
    const plan: CreativePlan = { ...validPlan, shotStructure: 'two-shot' };
    const report = checkConceptPlan(lib, plan, validOpts);
    const check = report.checks.find((c) => c.id === 'shot_structure_allowed')!;
    expect(check.passed).toBe(false);
  });

  it('check 7: no_forbidden_phrases fails when forbidden phrases appear', () => {
    // composed mode contains composedForbiddenPhrases e.g. "two separate garments"
    const reportComposed = checkConceptPlan(lib, validPlan, {
      ...validOpts,
      text: 'This video presents two separate garments for review.',
    });
    const check1 = reportComposed.checks.find((c) => c.id === 'no_forbidden_phrases')!;
    expect(check1.passed).toBe(false);

    // flat-lay specific forbidden phrase: "wearing the T-shirt"
    const reportMode = checkConceptPlan(lib, validPlan, {
      ...validOpts,
      text: 'The model is wearing the T-shirt while standing.',
    });
    const check2 = reportMode.checks.find((c) => c.id === 'no_forbidden_phrases')!;
    expect(check2.passed).toBe(false);
  });

  it('check 8: within_length fails when text exceeds maxChars', () => {
    const report = checkConceptPlan(lib, validPlan, {
      ...validOpts,
      text: 'A'.repeat(500),
      maxChars: 400,
    });
    const check = report.checks.find((c) => c.id === 'within_length')!;
    expect(check.passed).toBe(false);
  });

  it('check 9: quality_passed fails when quality.passed is false', () => {
    const report = checkConceptPlan(lib, validPlan, {
      ...validOpts,
      quality: { passed: false, checks: [] },
    });
    const check = report.checks.find((c) => c.id === 'quality_passed')!;
    expect(check.passed).toBe(false);
  });

  it('options_allowed fails when the extra scene equals the main scene', () => { const c = checkConceptPlan(lib, { ...validPlan, scriptId: 'multi-flat', shotStructure: 'three-shot', extraLocations: [{ sceneId: 'bed-surface', lightingId: 'window-daylight' }] }, validOpts); expect(c.checks.find((x) => x.id === 'options_allowed')?.passed).toBe(false); });
  it('options_allowed fails when the extra scene is not in mode.scenes', () => { const c = checkConceptPlan(lib, { ...validPlan, scriptId: 'multi-flat', shotStructure: 'three-shot', extraLocations: [{ sceneId: 'bedroom', lightingId: 'window-daylight' }] }, validOpts); expect(c.checks.find((x) => x.id === 'options_allowed')?.passed).toBe(false); });
  it('options_allowed fails when the extra lighting is not allowed by the mode', () => { const c = checkConceptPlan(lib, { ...validPlan, scriptId: 'multi-flat', shotStructure: 'three-shot', extraLocations: [{ sceneId: 'tabletop', lightingId: 'warm-ambient' }] }, validOpts); expect(c.checks.find((x) => x.id === 'options_allowed')?.passed).toBe(false); });
  it('options_allowed fails when extraLocations does not match script.locations', () => { const c = checkConceptPlan(lib, { ...validPlan, extraLocations: [{ sceneId: 'tabletop', lightingId: 'neutral-bright' }] }, validOpts); expect(c.checks.find((x) => x.id === 'options_allowed')?.passed).toBe(false); });
  it('options_compatible fails for an extra scene with tag-incompatible lighting', () => { const c = checkConceptPlan(lib, { ...validPlan, scriptId: 'multi-flat', shotStructure: 'three-shot', extraLocations: [{ sceneId: 'tabletop', lightingId: 'outdoor-daylight' }] }, validOpts); expect(c.checks.find((x) => x.id === 'options_compatible')?.passed).toBe(false); });
  it('script_in_mode fails for an unavailable script', () => { const c = checkConceptPlan(lib, validPlan, { ...validOpts, isScriptAvailable: () => false }); expect(c.checks.find((x) => x.id === 'script_in_mode')?.passed).toBe(false); });
  it('no_forbidden_phrases applies shotForbiddenPhrases.single to single plans and .multi to multi-shot plans', () => { const single = checkConceptPlan(lib, validPlan, { ...validOpts, text: 'HARD CUT' }); const multi = checkConceptPlan(lib, { ...validPlan, scriptId: 'multi-flat', shotStructure: 'three-shot' }, { ...validOpts, text: 'no scene cuts' }); expect(single.checks.find((x) => x.id === 'no_forbidden_phrases')?.passed).toBe(false); expect(multi.checks.find((x) => x.id === 'no_forbidden_phrases')?.passed).toBe(false); });
  it('uses outputMultiShot for multi-shot plans and output for single plans', () => { const one = composeConceptBody(lib, validPlan, null); const many = composeConceptBody(lib, { ...validPlan, scriptId: 'multi-flat', shotStructure: 'three-shot' }, null); expect(one).toContain(lib.texts.output.trim()); expect(many).toContain(lib.texts.outputMultiShot!.trim()); });
  it('lays out LOCATION A and LOCATION B in the environment section for an extra location', () => { const body = composeConceptBody(lib, { ...validPlan, scriptId: 'multi-flat', shotStructure: 'three-shot', extraLocations: [{ sceneId: 'tabletop', lightingId: 'neutral-bright' }] }, null); expect(body).toContain('LOCATION A'); expect(body).toContain('LOCATION B'); });
  it('keeps the single-location environment section in the v1 layout (no LOCATION headings)', () => { expect(composeConceptBody(lib, validPlan, null)).not.toContain('LOCATION A'); });
});
