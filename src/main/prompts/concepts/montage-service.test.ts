import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { joinMontagePrompt, splitMontagePrompt } from '@shared/prompt';
import { createPromptService } from '../service';
import { loadConceptLibrary } from './library';
import { montageClipPlan, type CreativePlan } from '@shared/concepts';
import { makeMontageFixtureLibrary } from '../../../../test/helpers/montage-fixture';

const CONCEPT_TEMPLATE_ID = 'tshirt-concepts';
const variables = { sku: 'MONTAGE-TEE-001', product_category: 'apparel', product_name: 'Classic Vintage Cotton Tee', review_style: 'casual customer' };

describe('montage service', () => {
  const fixtures: Array<{ cleanup(): void }> = [];
  afterEach(() => fixtures.splice(0).forEach((fixture) => fixture.cleanup()));

  function setup(history: CreativePlan[] = []) {
    const fixture = makeMontageFixtureLibrary();
    fixtures.push(fixture);
    const adminDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pod-montage-admin-'));
    const service = createPromptService({ builtinDir: path.resolve('prompts'), adminDir, conceptLibraryDir: fixture.dir, conceptHistory: () => history });
    service.setConceptMultiShotShare(100);
    const args = { templateId: CONCEPT_TEMPLATE_ID, variables, categoryGroup: 'apparel', maxChars: 32000, supportsDuration: true, supportsAspectRatio: true } as const;
    return { fixture, service, args };
  }

  it('each clip text equals the single-take render of its clip plan, joined with clip markers', () => {
    const { service, args } = setup();
    const rendered = service.render({ ...args, concept: { seed: 42 } });
    const plan = rendered.concept!.plan;
    const parts = splitMontagePrompt(rendered.text, 3);
    expect(plan.montage?.clips).toHaveLength(3);
    expect(parts).not.toBeNull();
    expect(parts).toHaveLength(3);
    parts!.forEach((part, index) => expect(part).toBe(service.render({ ...args, concept: { plan: montageClipPlan(plan, index) } }).text));
    expect(rendered.text).toBe(joinMontagePrompt(parts!));
  });

  it('desktop policy always renders three shots despite old share settings, and refuses a supplied one-shot plan', () => {
    const { fixture, args } = setup();
    const service = createPromptService({ builtinDir: path.resolve('prompts'), adminDir: path.join(fixture.dir, 'policy-admin'), conceptLibraryDir: fixture.dir, requiredMontageClips: 3 });
    for (const share of [0, 30, 70, 100]) {
      service.setConceptMultiShotShare(share);
      for (let seed = 0; seed < 12; seed++) {
        const preview = service.render({ ...args, concept: { seed } });
        expect(preview.errors).toEqual([]);
        expect(preview.concept!.plan.montage!.clips).toHaveLength(3);
        expect(splitMontagePrompt(preview.text, 3)).toHaveLength(3);
        expect(service.render({ ...args, concept: { plan: preview.concept!.plan } }).text).toBe(preview.text);
      }
    }
    const summary = service.listTemplates().find((item) => item.id === CONCEPT_TEMPLATE_ID)!;
    expect(summary.conceptShotMix).toMatchObject({ share: 100, requiredClips: 3 });
    const plan = service.render({ ...args, concept: { seed: 42 } }).concept!.plan;
    expect(service.render({ ...args, concept: { plan: montageClipPlan(plan, 0) } }).errors.length).toBeGreaterThan(0);
  });

  it('desktop policy provides a three-shot recipe when only the placeholder library is installed', () => {
    const { fixture, args } = setup();
    const service = createPromptService({ builtinDir: path.resolve('prompts'), adminDir: path.join(fixture.dir, 'fallback-admin'), conceptLibraryDir: path.resolve('prompts/concepts/tshirt'), requiredMontageClips: 3 });
    service.setConceptMultiShotShare(0);
    const rendered = service.render({ ...args, concept: { seed: 21 } });
    expect(rendered.errors).toEqual([]);
    expect(rendered.concept!.plan.montage!.clips).toHaveLength(3);
  });

  it('a clip over maxChars fails with a suffixed PROMPT_TOO_LONG error while the total may exceed maxChars; chars is the longest clip', () => {
    const { service, args } = setup();
    const initial = service.render({ ...args, concept: { seed: 42 } });
    const plan = initial.concept!.plan;
    const parts = splitMontagePrompt(initial.text, 3)!;
    const longest = Math.max(...parts.map((part) => part.length));
    const longestIndex = parts.findIndex((part) => part.length === longest) + 1;
    const tooShort = service.render({ ...args, maxChars: longest - 1, concept: { plan } });
    expect(tooShort.errors.filter((error) => /^PROMPT_TOO_LONG.*\(clip \d\/3\)$/.test(error))).toEqual([expect.stringMatching(new RegExp(`\\(clip ${longestIndex}\\/3\\)$`))]);
    expect(tooShort.errors.some((error) => error.startsWith('CONCEPT_CHECK_FAILED') && error.includes('within_length'))).toBe(true);
    const exact = service.render({ ...args, maxChars: longest, concept: { plan } });
    expect(exact.errors).toEqual([]);
    expect(exact.text.length).toBeGreaterThan(longest);
    expect(exact.chars).toBe(longest);
  });

  it('a supplied montage plan renders byte-identically (preview == sent)', () => {
    const { service, args } = setup();
    const preview = service.render({ ...args, concept: { seed: 42 } });
    expect(service.render({ ...args, concept: { plan: preview.concept!.plan } }).text).toBe(preview.text);
  });

  it('keeps a supplied preview unchanged when newly reserved jobs alter the next draw', () => {
    const history: CreativePlan[] = [];
    const { service, args } = setup(history);
    const preview = service.render({ ...args, concept: { seed: 42 } });
    const plan = preview.concept!.plan;
    history.unshift(plan);
    const next = service.render({ ...args, concept: { seed: 42 } });
    expect(next.concept!.plan).not.toEqual(plan);
    expect(service.render({ ...args, concept: { plan } }).text).toBe(preview.text);
    expect(history).toHaveLength(1);
  });

  it('a supplied plan whose clip mode is not in its recipe slot fails montage_valid', () => {
    const { service, args } = setup();
    const plan = structuredClone(service.render({ ...args, concept: { seed: 42 } }).concept!.plan);
    plan.montage!.clips[1]!.modeId = 'lifestyle';
    const result = service.render({ ...args, concept: { plan } });
    expect(result.text).toBe('');
    expect(result.errors).toEqual(['Concept plan is no longer valid — refresh the preview']);
    expect(result.concept?.checks.checks.find((check) => check.id === 'montage_valid')?.passed).toBe(false);
  });

  it('clipChars lists every clip length in order', () => {
    const { service, args } = setup();
    const result = service.render({ ...args, concept: { seed: 42 } });
    expect(result.concept?.clipChars).toEqual(splitMontagePrompt(result.text, 3)!.map((part) => part.length));
  });

  it('validateClipPrompts validates every clip and rejects a wrong marker count', () => {
    const { service, args } = setup();
    const rendered = service.render({ ...args, concept: { seed: 42 } });
    expect(service.validateClipPrompts(rendered.text, 3, 32000).errors).toEqual([]);
    expect(service.validateClipPrompts(rendered.text, 2, 32000).errors).toEqual(['Montage prompt must contain every clip marker in order']);
    const parts = splitMontagePrompt(rendered.text, 3)!;
    parts[1] += 'x'.repeat(32001);
    const padded = service.validateClipPrompts(joinMontagePrompt(parts), 3, 32000);
    expect(padded.errors.filter((error) => /^PROMPT_TOO_LONG.*\(clip 2\/3\)$/.test(error))).toHaveLength(1);
  });

  it('describe: montage summary and labels.clips', () => {
    const { service, args, fixture } = setup();
    const result = service.render({ ...args, concept: { seed: 42 } });
    const libResult = loadConceptLibrary(fixture.dir);
    if (!('library' in libResult)) throw new Error(libResult.warning);
    const plan = result.concept!.plan;
    const labels = plan.montage!.clips.map((clip) => {
      const mode = libResult.library.manifest.modes.find((item) => item.id === clip.modeId)!;
      return { mode: mode.label, cast: clip.castId ? libResult.library.manifest.options.casts.find((item) => item.id === clip.castId)?.label ?? clip.castId : null };
    });
    const firstCast = labels.find((label) => label.cast)?.cast;
    expect(result.concept!.summary).toBe(['Montage', '3 clips', labels.map((label) => label.mode).join(' → '), firstCast].filter(Boolean).join(' · '));
    expect(result.concept!.labels.shots).toBe('3 clips');
    expect(result.concept!.labels.clips?.map((clip) => clip.mode)).toEqual(labels.map((label) => label.mode));
  });

  it('conceptShotMix.montage is true for the fixture and false for the placeholder library', () => {
    const { service } = setup();
    expect(service.listTemplates().find((template) => template.id === CONCEPT_TEMPLATE_ID)?.conceptShotMix?.montage).toBe(true);
    const adminDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pod-placeholder-admin-'));
    const placeholder = createPromptService({ builtinDir: path.resolve('prompts'), adminDir, conceptLibraryDir: path.resolve('prompts/concepts/tshirt') });
    expect(placeholder.listTemplates().find((template) => template.id === CONCEPT_TEMPLATE_ID)?.conceptShotMix?.montage).toBe(false);
  });
});
