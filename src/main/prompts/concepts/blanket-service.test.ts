import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createPromptService } from '../service';
import { loadConceptLibrary } from './library';

const root = path.resolve(__dirname, '../../../..');
const blanketDir = path.join(root, 'prompts/concepts/blanket');
const companyBlanketDir = path.join(root, 'prompts/company/concepts/blanket');
const tshirtDir = path.join(root, 'prompts/concepts/tshirt');
const giftwrapDir = path.join(root, 'prompts/concepts/giftwrap');
const vars = { sku: 'BK-1', product_category: 'blanket', product_name: 'Throw', review_style: 'casual' };
const dirs = { 'tshirt-concepts': tshirtDir, 'giftwrap-concepts': giftwrapDir, 'blanket-concepts': blanketDir };
const makeService = (extra: Record<string, unknown> = {}) => createPromptService({
  builtinDir: path.join(root, 'prompts'), adminDir: fs.mkdtempSync(path.join(os.tmpdir(), 'bk-service-')),
  conceptLibraryDirs: dirs, requiredMontageClips: 3, ...extra,
} as never);
const renderArgs = (templateId: string, categoryGroup: string, concept: Record<string, unknown>) => ({
  templateId, categoryGroup, maxChars: 32000, supportsDuration: true, supportsAspectRatio: true, variables: vars, concept,
}) as never;

const GROUPS = ['blanket-fleece', 'blanket-woven'] as const;
/** The material notes of a blanket prompt group, line by line, read at runtime. */
const notesLines = (group: string): string[] =>
  fs.readFileSync(path.join(root, `prompts/categories/${group}.md`), 'utf8').split(/\r?\n/).filter(Boolean);

/** Renders every mode × script of a blanket library dir for one material group; checks length, quality and notes. */
function renderEveryScript(libraryDir: string, group: string): number {
  const loaded = loadConceptLibrary(libraryDir, 'blanket-concepts');
  if (!('library' in loaded)) throw new Error(`blanket library did not load: ${JSON.stringify(loaded)}`);
  const manifest = loaded.library.manifest;
  const notes = notesLines(group);
  const service = createPromptService({ builtinDir: path.join(root, 'prompts'), adminDir: fs.mkdtempSync(path.join(os.tmpdir(), 'bk-service-')), conceptLibraryDirs: { 'blanket-concepts': libraryDir } });
  let rendered = 0;
  for (const mode of manifest.modes) {
    for (const script of mode.scripts) {
      const first = (values: string[]) => values[0] ?? null;
      const plan = { libraryId: 'blanket-concepts', libraryVersion: manifest.version, seed: 1, modeId: mode.id, scriptId: script.id, sceneId: first(mode.scenes), castId: first(mode.casts), lightingId: first(mode.lighting), moodId: first(mode.moods), shotStructure: script.shotStructure, forcedMode: true as const };
      const result = service.render(renderArgs('blanket-concepts', group, { plan }));
      const scriptHeading = fs.readFileSync(path.join(libraryDir, script.file!), 'utf8').split(/\r?\n/, 1)[0]!;
      expect(result.errors, `${mode.id}/${script.id}`).toEqual([]);
      expect(result.quality.checks).toHaveLength(8);
      expect(result.quality.checks.filter((check) => !check.passed), `${mode.id}/${script.id}`).toEqual([]);
      expect(result.chars).toBeLessThanOrEqual(32000);
      for (const line of notes) expect(result.text).toContain(line);
      expect(result.text).toContain(scriptHeading);
      rendered++;
    }
  }
  return rendered;
}

describe('blanket concept service', () => {
  it('lists the blanket template after T-shirt and wrapping paper', () => {
    const ids = makeService().listTemplates().filter((template) => template.id.endsWith('-concepts')).map((template) => template.id);
    expect(ids).toEqual(['tshirt-concepts', 'giftwrap-concepts', 'blanket-concepts']);
  });

  it('renders every placeholder blanket mode and script within 32,000 chars with all 8 quality rules', () => {
    for (const group of GROUPS) expect(renderEveryScript(blanketDir, group)).toBeGreaterThanOrEqual(7);
  });

  it('fleece and woven renders of the same plan carry only their own material notes', () => {
    const service = makeService();
    const plan = service.render(renderArgs('blanket-concepts', 'blanket-fleece', { seed: 7 })).concept!.plan;
    const fleece = service.render(renderArgs('blanket-concepts', 'blanket-fleece', { plan }));
    const woven = service.render(renderArgs('blanket-concepts', 'blanket-woven', { plan }));
    const fleeceBody = notesLines('blanket-fleece')[1]!;
    const wovenBody = notesLines('blanket-woven')[1]!;
    expect(fleeceBody).not.toBe(wovenBody);
    expect(fleece.text).toContain(fleeceBody);
    expect(fleece.text).not.toContain(wovenBody);
    expect(woven.text).toContain(wovenBody);
    expect(woven.text).not.toContain(fleeceBody);
  });

  it.skipIf(!fs.existsSync(path.join(companyBlanketDir, 'library.json')))('renders every company blanket mode and script within 32,000 chars with all 8 quality rules', () => {
    for (const group of GROUPS) expect(renderEveryScript(companyBlanketDir, group)).toBeGreaterThanOrEqual(6);
  });

  it('blanket montage renders three clips from the library recipes', () => {
    const service = makeService();
    service.setConceptMultiShotShare(100, 'blanket-concepts');
    const loaded = loadConceptLibrary(blanketDir, 'blanket-concepts');
    if (!('library' in loaded) || !loaded.library.manifest.montage) throw new Error('blanket montage missing');
    const recipeIds = loaded.library.manifest.montage.recipes.map((recipe) => recipe.id);
    for (let seed = 0; seed < 10; seed++) {
      const rendered = service.render(renderArgs('blanket-concepts', 'blanket-fleece', { seed }));
      expect(rendered.errors).toEqual([]);
      expect(recipeIds).toContain(rendered.concept?.plan.montage?.recipeId);
      expect(rendered.concept?.plan.montage?.clips).toHaveLength(3);
    }
  });

  it('weights and share set for blanket do not change T-shirt or wrapping-paper renders', () => {
    const baseline = makeService();
    const changed = makeService();
    changed.setConceptWeights({ 'hold-up-show': 0 }, 'blanket-concepts');
    changed.setConceptMultiShotShare(0, 'blanket-concepts');
    for (let seed = 0; seed < 20; seed++) {
      for (const [templateId, group] of [['tshirt-concepts', 'apparel'], ['giftwrap-concepts', 'gift-wrap']] as const) {
        const before = baseline.render(renderArgs(templateId, group, { seed }));
        const after = changed.render(renderArgs(templateId, group, { seed }));
        expect(after.text).toBe(before.text);
      }
      const blanket = changed.render(renderArgs('blanket-concepts', 'blanket-fleece', { seed }));
      expect(blanket.concept?.plan.modeId).not.toBe('hold-up-show');
    }
  });

  it('describeConcept routes a blanket plan to the blanket library', () => {
    const service = makeService();
    const rendered = service.render(renderArgs('blanket-concepts', 'blanket-fleece', { seed: 4 }));
    expect(rendered.concept?.plan.libraryId).toBe('blanket-concepts');
    expect(service.describeConcept(rendered.concept!.plan)?.summary).toBe(rendered.concept!.summary);
  });

  it('a missing blanket library leaves T-shirt and wrapping paper listed and warns only for blanket', () => {
    const service = makeService({ conceptLibraryDirs: { ...dirs, 'blanket-concepts': path.join(root, 'missing-blanket') } });
    const ids = service.listTemplates().map((template) => template.id);
    expect(ids).toContain('tshirt-concepts');
    expect(ids).toContain('giftwrap-concepts');
    expect(ids).not.toContain('blanket-concepts');
    expect(Object.keys(service.conceptLibraryWarnings)).toEqual(['blanket-concepts']);
  });
});
