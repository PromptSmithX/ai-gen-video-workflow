import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createPromptService } from '../service';
import { loadConceptLibrary } from './library';

const root = path.resolve(__dirname, '../../../..');
const giftwrapDir = path.join(root, 'prompts/concepts/giftwrap');
const tshirtDir = path.join(root, 'prompts/concepts/tshirt');
const vars = { sku: 'GW-1', product_category: 'gift-wrap', product_name: 'Paper', review_style: 'casual' };
const makeService = (extra: Record<string, unknown> = {}) => createPromptService({
  builtinDir: path.join(root, 'prompts'), adminDir: fs.mkdtempSync(path.join(os.tmpdir(), 'gw-service-')),
  conceptLibraryDirs: { 'tshirt-concepts': tshirtDir, 'giftwrap-concepts': giftwrapDir },
  requiredMontageClips: 3, ...extra,
} as never);

describe('giftwrap concept service', () => {
  it('lists tshirt-concepts and giftwrap-concepts when both libraries load', () => {
    const ids = makeService().listTemplates().filter((template) => template.id.endsWith('-concepts')).map((template) => template.id);
    expect(ids).toEqual(['tshirt-concepts', 'giftwrap-concepts', 'blanket-concepts']);
  });

  it('renders every giftwrap mode and script within 32,000 chars with all 8 quality rules', () => {
    const manifest = loadConceptLibrary(giftwrapDir, 'giftwrap-concepts');
    expect('library' in manifest).toBe(true);
    if (!('library' in manifest)) return;
    const notesFirstLine = fs.readFileSync(path.join(root, 'prompts/categories/gift-wrap.md'), 'utf8').split(/\r?\n/, 1)[0]!;
    for (const mode of manifest.library.manifest.modes) {
      for (const script of mode.scripts) {
        const service = createPromptService({ builtinDir: path.join(root, 'prompts'), adminDir: fs.mkdtempSync(path.join(os.tmpdir(), 'gw-service-')), conceptLibraryDirs: { 'giftwrap-concepts': giftwrapDir } });
        const first = (values: string[]) => values[0] ?? null;
        const plan = { libraryId: 'giftwrap-concepts', libraryVersion: manifest.library.manifest.version, seed: 1, modeId: mode.id, scriptId: script.id, sceneId: first(mode.scenes), castId: first(mode.casts), lightingId: first(mode.lighting), moodId: first(mode.moods), shotStructure: script.shotStructure, forcedMode: true as const };
        const rendered = service.render({ templateId: 'giftwrap-concepts', categoryGroup: 'gift-wrap', maxChars: 32000, supportsDuration: true, supportsAspectRatio: true, variables: vars, concept: { plan } });
        const scriptHeading = script.file ? fs.readFileSync(path.join(giftwrapDir, script.file), 'utf8').split(/\r?\n/, 1)[0]! : '';
        expect(rendered.errors).toEqual([]);
        expect(rendered.quality.passed).toBe(true);
        expect(rendered.quality.checks).toHaveLength(8);
        expect(rendered.quality.checks.every((check) => check.passed)).toBe(true);
        expect(rendered.chars).toBeLessThanOrEqual(32000);
        expect(rendered.text).toContain(notesFirstLine);
        expect(rendered.text).toContain(scriptHeading);
      }
    }
  });

  it('giftwrap montage renders three clips from the library recipes', () => {
    const service = makeService();
    service.setConceptMultiShotShare(100, 'giftwrap-concepts');
    const manifest = loadConceptLibrary(giftwrapDir, 'giftwrap-concepts');
    if (!('library' in manifest) || !manifest.library.manifest.montage) throw new Error('giftwrap montage missing');
    const rendered = service.render({ templateId: 'giftwrap-concepts', categoryGroup: 'gift-wrap', maxChars: 32000, supportsDuration: true, supportsAspectRatio: true, variables: vars, concept: { seed: 2 } });
    expect(manifest.library.manifest.montage.recipes.some((candidate) => candidate.id === rendered.concept?.plan.montage?.recipeId)).toBe(true);
    expect(rendered.concept?.plan.montage?.clips).toHaveLength(3);
  });

  it('anti-repeat history is read per template', () => {
    const historyPlans = Array.from({ length: 20 }, () => ({ libraryId: 'giftwrap-concepts', libraryVersion: '1.0.0', seed: 1, modeId: 'desk-talk', scriptId: 'desk-talk-a', sceneId: null, castId: null, lightingId: null, moodId: null, shotStructure: 'single' as const, forcedMode: false }));
    const history = vi.fn((templateId: string) => templateId === 'giftwrap-concepts' ? historyPlans : []);
    const service = createPromptService({ builtinDir: path.join(root, 'prompts'), adminDir: fs.mkdtempSync(path.join(os.tmpdir(), 'gw-service-')), conceptLibraryDirs: { 'tshirt-concepts': tshirtDir, 'giftwrap-concepts': giftwrapDir }, conceptHistory: history });
    service.render({ templateId: 'giftwrap-concepts', categoryGroup: 'gift-wrap', maxChars: 32000, supportsDuration: true, supportsAspectRatio: true, variables: vars, concept: { seed: 3 } });
    service.render({ templateId: 'tshirt-concepts', categoryGroup: 'apparel', maxChars: 32000, supportsDuration: true, supportsAspectRatio: true, variables: vars, concept: { seed: 3 } });
    expect(history).toHaveBeenNthCalledWith(1, 'giftwrap-concepts');
    expect(history).toHaveBeenNthCalledWith(2, 'tshirt-concepts');
    const empty = createPromptService({ builtinDir: path.join(root, 'prompts'), adminDir: fs.mkdtempSync(path.join(os.tmpdir(), 'gw-service-')), conceptLibraryDirs: { 'tshirt-concepts': tshirtDir, 'giftwrap-concepts': giftwrapDir } });
    const counts = (target: typeof service) => Array.from({ length: 400 }, (_, seed) => target.render({ templateId: 'giftwrap-concepts', categoryGroup: 'gift-wrap', maxChars: 32000, supportsDuration: true, supportsAspectRatio: true, variables: vars, concept: { seed } }).concept?.plan.modeId).filter((id) => id === 'desk-talk').length;
    expect(counts(service)).toBeLessThan(counts(empty));
    for (let seed = 0; seed < 10; seed++) {
      const withHistory = service.render({ templateId: 'tshirt-concepts', categoryGroup: 'apparel', maxChars: 32000, supportsDuration: true, supportsAspectRatio: true, variables: vars, concept: { seed } });
      const withoutHistory = empty.render({ templateId: 'tshirt-concepts', categoryGroup: 'apparel', maxChars: 32000, supportsDuration: true, supportsAspectRatio: true, variables: vars, concept: { seed } });
      expect(withHistory.text).toBe(withoutHistory.text);
    }
  });

  it('weights and share set for giftwrap do not change T-shirt renders', () => {
    const baseline = makeService();
    const changed = makeService();
    for (let seed = 0; seed < 30; seed++) {
      const before = baseline.render({ templateId: 'tshirt-concepts', categoryGroup: 'apparel', maxChars: 32000, supportsDuration: true, supportsAspectRatio: true, variables: vars, concept: { seed } });
      changed.setConceptWeights({ 'desk-talk': 0 }, 'giftwrap-concepts');
      changed.setConceptMultiShotShare(0, 'giftwrap-concepts');
      const after = changed.render({ templateId: 'tshirt-concepts', categoryGroup: 'apparel', maxChars: 32000, supportsDuration: true, supportsAspectRatio: true, variables: vars, concept: { seed } });
      expect(after.text).toBe(before.text);
    }
    const giftwrap = createPromptService({ builtinDir: path.join(root, 'prompts'), adminDir: fs.mkdtempSync(path.join(os.tmpdir(), 'gw-service-')), conceptLibraryDirs: { 'giftwrap-concepts': giftwrapDir } });
    giftwrap.setConceptWeights({ 'desk-talk': 0 }, 'giftwrap-concepts');
    giftwrap.setConceptMultiShotShare(0, 'giftwrap-concepts');
    for (let seed = 0; seed < 30; seed++) {
      expect(giftwrap.render({ templateId: 'giftwrap-concepts', categoryGroup: 'gift-wrap', maxChars: 32000, supportsDuration: true, supportsAspectRatio: true, variables: vars, concept: { seed } }).concept?.plan.modeId).not.toBe('desk-talk');
    }
  });

  it('describeConcept routes by plan.libraryId', () => {
    const service = makeService();
    const rendered = service.render({ templateId: 'giftwrap-concepts', categoryGroup: 'gift-wrap', maxChars: 32000, supportsDuration: true, supportsAspectRatio: true, variables: vars, concept: { seed: 4 } });
    expect(service.describeConcept(rendered.concept!.plan)?.summary).toBe(rendered.concept!.summary);
  });

  it('a missing giftwrap library leaves the T-shirt template unchanged and warns only for giftwrap', () => {
    const service = createPromptService({ builtinDir: path.join(root, 'prompts'), adminDir: fs.mkdtempSync(path.join(os.tmpdir(), 'gw-service-')), conceptLibraryDirs: { 'giftwrap-concepts': path.join(root, 'missing-giftwrap') } });
    expect(service.listTemplates().some((template) => template.id === 'tshirt-concepts')).toBe(true);
    expect(service.listTemplates().some((template) => template.id === 'giftwrap-concepts')).toBe(false);
    expect(service.conceptLibraryWarnings['giftwrap-concepts']).toBeDefined();
    expect(service.conceptLibraryWarning).toBeNull();
  });

  it('render rejects a supplied plan whose libraryId differs from the template', () => {
    const service = makeService();
    const tshirt = service.render({ templateId: 'tshirt-concepts', categoryGroup: 'apparel', maxChars: 32000, supportsDuration: true, supportsAspectRatio: true, variables: vars, concept: { seed: 5 } });
    const result = service.render({ templateId: 'giftwrap-concepts', categoryGroup: 'gift-wrap', maxChars: 32000, supportsDuration: true, supportsAspectRatio: true, variables: vars, concept: { plan: tshirt.concept!.plan } });
    expect(result.text).toBe('');
    expect(result.errors).toContain('CONCEPT_PLAN_LIBRARY_MISMATCH');
  });

  it('listTemplates and describeConcept of a giftwrap plan do not change a following T-shirt render', () => {
    const service = makeService();
    const fresh = makeService();
    const giftwrap = service.render({ templateId: 'giftwrap-concepts', categoryGroup: 'gift-wrap', maxChars: 32000, supportsDuration: true, supportsAspectRatio: true, variables: vars, concept: { seed: 11 } });
    service.listTemplates();
    service.describeConcept(giftwrap.concept!.plan);
    const after = service.render({ templateId: 'tshirt-concepts', categoryGroup: 'apparel', maxChars: 32000, supportsDuration: true, supportsAspectRatio: true, variables: vars, concept: { seed: 12 } });
    const baseline = fresh.render({ templateId: 'tshirt-concepts', categoryGroup: 'apparel', maxChars: 32000, supportsDuration: true, supportsAspectRatio: true, variables: vars, concept: { seed: 12 } });
    expect(after.text).toBe(baseline.text);
    expect(after.concept?.plan).toEqual(baseline.concept?.plan);
  });
});
