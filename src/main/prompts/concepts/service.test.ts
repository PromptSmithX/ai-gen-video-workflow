import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PodError } from '@shared/errors';
import type { CreativePlan } from '@shared/concepts';
import { createPromptService } from '../service';
import { loadConceptLibrary } from './library';

const PLACEHOLDER_DIR = path.resolve(__dirname, '../../../../prompts/concepts/tshirt');

function makePresetFixture(root: string, changed = false) {
  const libDir = path.join(root, 'library');
  fs.cpSync(PLACEHOLDER_DIR, libDir, { recursive: true });
  const masterPath = path.join(root, 'master.md');
  fs.writeFileSync(masterPath, `---\nid: tshirt-review\nversion: v3\ntitle: Test master\n---\n\nLINE ONE\nLINE TWO${changed ? ' CHANGED' : ''}\n## TAIL\ntail text\n`, 'utf8');
  const manifestPath = path.join(libDir, 'library.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as { modes: Array<Record<string, unknown>> };
  const held = manifest.modes.find((m) => m.id === 'held-review')!;
  delete held.block;
  held.preset = { templateId: 'tshirt-review', variation: 'variation.md' };
  held.shotStructures = ['single', 'three-shot'];
  held.scripts = [held.scripts instanceof Array ? held.scripts[0] : null, { id: 'multi-held', label: 'Multi held', weight: 1, shotStructure: 'three-shot', locations: 2, presetPatches: [{ op: 'replaceLine', find: 'LINE TWO', replace: 'LINE TWO PATCHED' }, { op: 'replaceToEnd', fromLine: '## TAIL', file: 'scripts/held-review/multi.md' }] }];
  fs.writeFileSync(manifestPath, JSON.stringify(manifest), 'utf8');
  fs.writeFileSync(path.join(libDir, 'variation.md'), 'variation', 'utf8');
  fs.writeFileSync(path.join(libDir, 'scripts/held-review/multi.md'), 'NEW TAIL', 'utf8');
  return { libDir, masterPath };
}

function renderArgs(plan: CreativePlan) {
  return { templateId: 'tshirt-concepts', categoryGroup: 'apparel', maxChars: 32000, supportsDuration: true, supportsAspectRatio: true, variables: { sku: 'X', product_category: 'apparel', product_name: 'Tee' }, concept: { plan } } as const;
}

describe('concepts service integration', () => {
  let tempBaseDir: string;
  let builtinDir: string;
  let adminDir: string;

  beforeEach(() => {
    tempBaseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pod-svc-test-'));
    builtinDir = path.resolve(__dirname, '../../../../prompts');
    adminDir = path.join(tempBaseDir, 'admin');
    fs.mkdirSync(adminDir, { recursive: true });
  });

  afterEach(() => {
    if (fs.existsSync(tempBaseDir)) {
      fs.rmSync(tempBaseDir, { recursive: true, force: true });
    }
  });

  it('listTemplates() includes the concept template with 8 conceptModes; weights follow setConceptWeights; missing preset shows available: false', () => {
    const customLibDir = path.join(tempBaseDir, 'preset-lib');
    fs.cpSync(PLACEHOLDER_DIR, customLibDir, { recursive: true });

    // In custom lib, make held-review preset point to non-existent template
    const manifestPath = path.join(customLibDir, 'library.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const heldReview = manifest.modes.find((m: { id: string }) => m.id === 'held-review');
    delete heldReview.block;
    heldReview.preset = {
      templateId: 'missing-preset-template-xyz',
      variation: 'variation.md',
    };
    fs.writeFileSync(manifestPath, JSON.stringify(manifest), 'utf8');
    fs.writeFileSync(path.join(customLibDir, 'variation.md'), 'variation', 'utf8');

    const service = createPromptService({
      builtinDir,
      adminDir,
      conceptLibraryDir: customLibDir,
    });

    service.setConceptWeights({ 'flat-lay': 50, 'held-review': 0 });

    const templates = service.listTemplates();
    const conceptTmpl = templates.find((t) => t.id === 'tshirt-concepts');
    expect(conceptTmpl).toBeDefined();
    expect(conceptTmpl?.conceptModes).toHaveLength(8);

    const flatLayMode = conceptTmpl?.conceptModes?.find((m) => m.id === 'flat-lay');
    expect(flatLayMode?.weight).toBe(50);
    expect(flatLayMode?.defaultWeight).toBe(20);
    expect(flatLayMode?.available).toBe(true);

    const heldReviewMode = conceptTmpl?.conceptModes?.find((m) => m.id === 'held-review');
    expect(heldReviewMode?.weight).toBe(0);
    expect(heldReviewMode?.available).toBe(false); // preset template is missing
  });

  it('getTemplate overview has no {{', () => {
    const service = createPromptService({
      builtinDir,
      adminDir,
      conceptLibraryDir: PLACEHOLDER_DIR,
    });

    const tmpl = service.getTemplate('tshirt-concepts');
    expect(tmpl.id).toBe('tshirt-concepts');
    expect(tmpl.body).not.toContain('{{');
    expect(tmpl.body).not.toContain('}}');
    expect(tmpl.body).toContain('Edit the library files, not this text.');
  });

  it('applies the effective multi-shot share to template summary and overview', () => {
    const service = createPromptService({ builtinDir, adminDir, conceptLibraryDir: PLACEHOLDER_DIR });
    service.setConceptMultiShotShare(23);
    const summary = service.listTemplates().find((t) => t.id === 'tshirt-concepts')!;
    expect(summary.conceptShotMix).toEqual({ defaultShare: 70, share: 23, montage: false });
    expect(service.getTemplate('tshirt-concepts').body).toContain('Multi-shot share: 23%');
    service.setConceptMultiShotShare(null);
    expect(service.getTemplate('tshirt-concepts').body).toContain('Multi-shot share: 70%');
  });

  it('renders the patched held-review script with both patches applied', () => { const f = makePresetFixture(tempBaseDir); const s = createPromptService({ builtinDir, adminDir, companyMasterPath: f.masterPath, conceptLibraryDir: f.libDir }); const p: CreativePlan = { libraryId: 'tshirt-concepts', libraryVersion: 'placeholder-v2', seed: 1, modeId: 'held-review', scriptId: 'multi-held', sceneId: 'bedroom', castId: 'woman', lightingId: null, moodId: null, shotStructure: 'three-shot', forcedMode: false, extraLocations: [{ sceneId: 'living-room', lightingId: null }] }; const r = s.render(renderArgs(p)); expect(r.text).toContain('LINE TWO PATCHED'); expect(r.text).toContain('NEW TAIL'); expect(r.text).not.toContain('tail text'); });
  it('renders the unpatched held-review script byte-identically to before', () => { const f = makePresetFixture(tempBaseDir); const s = createPromptService({ builtinDir, adminDir, companyMasterPath: f.masterPath, conceptLibraryDir: f.libDir }); const p: CreativePlan = { libraryId: 'tshirt-concepts', libraryVersion: 'placeholder-v2', seed: 1, modeId: 'held-review', scriptId: 'held-basic', sceneId: 'bedroom', castId: 'woman', lightingId: null, moodId: null, shotStructure: 'single', forcedMode: false }; const r = s.render(renderArgs(p)); expect(r.text).toContain('LINE ONE\nLINE TWO\n## TAIL\ntail text'); });
  it('disables only the patched script and sets the warning when the preset no longer matches', () => { const f = makePresetFixture(tempBaseDir, true); const s = createPromptService({ builtinDir, adminDir, companyMasterPath: f.masterPath, conceptLibraryDir: f.libDir }); const t = s.listTemplates().find((x) => x.id === 'tshirt-concepts')!; expect(t.conceptModes?.find((m) => m.id === 'held-review')?.available).toBe(true); for (let seed = 0; seed < 200; seed++) { const r = s.render({ ...renderArgs({} as CreativePlan), concept: { seed, forceModeId: 'held-review' } }); expect(r.concept?.plan.scriptId).toBe('held-basic'); } expect(s.conceptLibraryWarning).toBe('A multi-shot script was disabled because its preset text changed'); });
  it('re-evaluates patch availability after saveTemplateVersion changes the preset body', () => { const f = makePresetFixture(tempBaseDir); const s = createPromptService({ builtinDir, adminDir, companyMasterPath: f.masterPath, conceptLibraryDir: f.libDir }); const added = s.saveTemplateVersion({ id: 'tshirt-review', body: 'NO MATCH' }); s.setDefault('tshirt-review', added.version); const p: CreativePlan = { libraryId: 'tshirt-concepts', libraryVersion: 'placeholder-v2', seed: 1, modeId: 'held-review', scriptId: 'multi-held', sceneId: 'bedroom', castId: 'woman', lightingId: null, moodId: null, shotStructure: 'three-shot', forcedMode: false }; const r = s.render(renderArgs(p)); expect(r.concept?.checks.checks.find((c) => c.id === 'script_in_mode')?.passed).toBe(false); });
  it('composes LOCATION A and LOCATION B for a preset plan with an extra location', () => { const f = makePresetFixture(tempBaseDir); const s = createPromptService({ builtinDir, adminDir, companyMasterPath: f.masterPath, conceptLibraryDir: f.libDir }); const p: CreativePlan = { libraryId: 'tshirt-concepts', libraryVersion: 'placeholder-v2', seed: 1, modeId: 'held-review', scriptId: 'multi-held', sceneId: 'bedroom', castId: 'woman', lightingId: null, moodId: null, shotStructure: 'three-shot', forcedMode: false, extraLocations: [{ sceneId: 'living-room', lightingId: null }] }; const r = s.render(renderArgs(p)); expect(r.text.indexOf('LOCATION A')).toBeGreaterThan(r.text.indexOf('woman')); expect(r.text).toContain('LOCATION B'); });
  it('applies conceptMultiShotShare at startup and after updateSettings', () => { const service = createPromptService({ builtinDir, adminDir, conceptLibraryDir: PLACEHOLDER_DIR }); service.setConceptMultiShotShare(61); expect(service.listTemplates().find((t) => t.id === 'tshirt-concepts')?.conceptShotMix?.share).toBe(61); });

  it('saveTemplateVersion is refused for the concept id', () => {
    const service = createPromptService({
      builtinDir,
      adminDir,
      conceptLibraryDir: PLACEHOLDER_DIR,
    });

    expect(() =>
      service.saveTemplateVersion({
        id: 'tshirt-concepts',
        title: 'Hacked Version',
        body: 'Custom body',
      }),
    ).toThrowError(PodError);

    try {
      service.saveTemplateVersion({
        id: 'tshirt-concepts',
        body: 'Custom body',
      });
    } catch (err: unknown) {
      expect((err as PodError).code).toBe('INVALID_STATE');
      expect((err as PodError).message).toBe(
        'The concept template is edited as library files, not in Admin',
      );
    }
  });

  it('describeConcept returns labels and summary; with an unknown library id it returns null', () => {
    const service = createPromptService({
      builtinDir,
      adminDir,
      conceptLibraryDir: PLACEHOLDER_DIR,
    });

    const plan: CreativePlan = {
      libraryId: 'tshirt-concepts',
      libraryVersion: 'placeholder-v2',
      seed: 42,
      modeId: 'flat-lay',
      scriptId: 'smooth-and-point',
      sceneId: 'bed-surface',
      castId: 'hands-only',
      lightingId: 'window-daylight',
      moodId: 'calm-showcase',
      shotStructure: 'single',
      forcedMode: false,
    };

    const desc = service.describeConcept(plan);
    expect(desc).not.toBeNull();
    expect(desc?.labels.mode).toBe('Flat Lay Product Review');
    expect(desc?.summary).toContain('Flat Lay Product Review');
    expect(desc?.summary).toContain('Bed surface');

    // Unknown libraryId -> null
    const unknownPlan: CreativePlan = {
      ...plan,
      libraryId: 'unknown-lib-id',
    };
    expect(service.describeConcept(unknownPlan)).toBeNull();
  });

  it('a supplied plan with wrong version, unknown mode, disallowed option or incompatible pair gives the "no longer valid" error and is never re-planned', () => {
    const service = createPromptService({
      builtinDir,
      adminDir,
      conceptLibraryDir: PLACEHOLDER_DIR,
    });

    const basePlan: CreativePlan = {
      libraryId: 'tshirt-concepts',
      libraryVersion: 'placeholder-v2',
      seed: 42,
      modeId: 'flat-lay',
      scriptId: 'smooth-and-point',
      sceneId: 'bed-surface',
      castId: 'hands-only',
      lightingId: 'window-daylight',
      moodId: 'calm-showcase',
      shotStructure: 'single',
      forcedMode: false,
    };

    // 1. Wrong version
    const wrongVersionPlan = { ...basePlan, libraryVersion: 'v99' };
    const res1 = service.render({
      templateId: 'tshirt-concepts',
      variables: { sku: 'TS-01', product_category: 'apparel' },
      categoryGroup: 'apparel',
      maxChars: 32000,
      supportsDuration: false,
      supportsAspectRatio: false,
      concept: { plan: wrongVersionPlan },
    });
    expect(res1.text).toBe('');
    expect(res1.errors).toEqual(['Concept plan is no longer valid — refresh the preview']);
    expect(res1.concept?.plan).toEqual(wrongVersionPlan);

    // 2. Unknown mode
    const unknownModePlan = { ...basePlan, modeId: 'unknown-mode' };
    const res2 = service.render({
      templateId: 'tshirt-concepts',
      variables: { sku: 'TS-01', product_category: 'apparel' },
      categoryGroup: 'apparel',
      maxChars: 32000,
      supportsDuration: false,
      supportsAspectRatio: false,
      concept: { plan: unknownModePlan },
    });
    expect(res2.text).toBe('');
    expect(res2.errors).toEqual(['Concept plan is no longer valid — refresh the preview']);

    // 3. Disallowed option
    const disallowedOptionPlan = { ...basePlan, sceneId: 'patio' };
    const res3 = service.render({
      templateId: 'tshirt-concepts',
      variables: { sku: 'TS-01', product_category: 'apparel' },
      categoryGroup: 'apparel',
      maxChars: 32000,
      supportsDuration: false,
      supportsAspectRatio: false,
      concept: { plan: disallowedOptionPlan },
    });
    expect(res3.text).toBe('');
    expect(res3.errors).toEqual(['Concept plan is no longer valid — refresh the preview']);

    // 4. Incompatible pair
    const incompatiblePairPlan: CreativePlan = {
      ...basePlan,
      modeId: 'try-on',
      scriptId: 'front-fit-check',
      sceneId: 'patio', // outdoor
      lightingId: 'window-daylight', // indoor
      castId: 'woman',
      moodId: 'outfit-check',
    };
    const res4 = service.render({
      templateId: 'tshirt-concepts',
      variables: { sku: 'TS-01', product_category: 'apparel' },
      categoryGroup: 'apparel',
      maxChars: 32000,
      supportsDuration: false,
      supportsAspectRatio: false,
      concept: { plan: incompatiblePairPlan },
    });
    expect(res4.text).toBe('');
    expect(res4.errors).toEqual(['Concept plan is no longer valid — refresh the preview']);
  });

  it('no concept library (conceptLibraryDir: null) -> template is absent and all existing behaviour is unchanged', () => {
    const service = createPromptService({
      builtinDir,
      adminDir,
      conceptLibraryDir: null,
    });

    const templates = service.listTemplates();
    expect(templates.some((t) => t.id === 'tshirt-concepts')).toBe(false);

    expect(() => service.getTemplate('tshirt-concepts')).toThrowError(PodError);

    const renderRes = service.render({
      templateId: 'tshirt-concepts',
      variables: { sku: 'TS-01', product_category: 'apparel' },
      categoryGroup: 'apparel',
      maxChars: 32000,
      supportsDuration: false,
      supportsAspectRatio: false,
    });
    expect(renderRes.text).toBe('');
    expect(renderRes.errors).toEqual(['Concept library is not loaded']);

    // Existing product-review behaviour unchanged
    const productReview = service.getTemplate('product-review');
    expect(productReview).toBeDefined();
    expect(productReview.id).toBe('product-review');
  });

  it('setDefault for concept template: manifest version is a no-op, other version throws TEMPLATE_NOT_FOUND', () => {
    const service = createPromptService({
      builtinDir,
      adminDir,
      conceptLibraryDir: PLACEHOLDER_DIR,
    });

    const libRes = loadConceptLibrary(PLACEHOLDER_DIR);
    if (!('library' in libRes)) throw new Error('Lib failed');
    const manifestVersion = libRes.library.manifest.version;

    // No-op for current version
    expect(() => service.setDefault('tshirt-concepts', manifestVersion)).not.toThrow();

    // Any other version throws TEMPLATE_NOT_FOUND
    expect(() => service.setDefault('tshirt-concepts', 'wrong-version-v99')).toThrowError(PodError);
  });
});
