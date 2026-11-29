import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CreativePlan } from '@shared/concepts';
import { createPromptService } from '../service';
import { composeConceptBody } from './composer';
import { loadConceptLibrary, type LoadedConceptLibrary } from './library';

const PLACEHOLDER_DIR = path.resolve(__dirname, '../../../../prompts/concepts/tshirt');

describe('concepts/composer', () => {
  let tempBaseDir: string;

  beforeEach(() => {
    tempBaseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pod-comp-test-'));
  });

  afterEach(() => {
    if (fs.existsSync(tempBaseDir)) {
      fs.rmSync(tempBaseDir, { recursive: true, force: true });
    }
  });

  const libRes = loadConceptLibrary(PLACEHOLDER_DIR);
  if (!('library' in libRes)) {
    throw new Error('Placeholder library could not be loaded');
  }
  const lib = libRes.library;

  it('block order is asserted by the index of each part in the text', () => {
    const plan: CreativePlan = {
      libraryId: lib.manifest.id,
      libraryVersion: lib.manifest.version,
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

    const body = composeConceptBody(lib, plan, null);

    const modeBlock = lib.modeBlocks['flat-lay']!;
    const openingIdx = body.indexOf(modeBlock.opening.trim());
    const coreIdx = body.indexOf(lib.texts.core.trim());
    const rulesIdx = body.indexOf(modeBlock.rules.trim());
    const moodIdx = body.indexOf(lib.manifest.sections.mood.trim());
    const castIdx = body.indexOf(lib.manifest.sections.cast.trim());
    const envIdx = body.indexOf(lib.manifest.sections.environment.trim());
    const scriptText = lib.getScriptText('flat-lay', 'smooth-and-point')!.trim();
    const scriptIdx = body.indexOf(scriptText);
    const negativesIdx = body.indexOf(lib.texts.negatives.trim());
    const avoidIdx = body.indexOf(modeBlock.avoid.trim());
    const outputIdx = body.indexOf(lib.texts.output.trim());

    expect(openingIdx).toBeGreaterThanOrEqual(0);
    expect(coreIdx).toBeGreaterThan(openingIdx);
    expect(rulesIdx).toBeGreaterThan(coreIdx);
    expect(moodIdx).toBeGreaterThan(rulesIdx);
    expect(castIdx).toBeGreaterThan(moodIdx);
    expect(envIdx).toBeGreaterThan(castIdx);
    expect(scriptIdx).toBeGreaterThan(envIdx);
    expect(negativesIdx).toBeGreaterThan(scriptIdx);
    expect(avoidIdx).toBeGreaterThan(negativesIdx);
    expect(outputIdx).toBeGreaterThan(avoidIdx);
  });

  it('apparel notes appear at the core slot in rendered prompt', () => {
    const service = createPromptService({
      builtinDir: path.resolve(__dirname, '../../../../prompts'),
      adminDir: path.join(tempBaseDir, 'admin'),
      conceptLibraryDir: PLACEHOLDER_DIR,
    });

    const plan: CreativePlan = {
      libraryId: lib.manifest.id,
      libraryVersion: lib.manifest.version,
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

    const rendered = service.render({
      templateId: 'tshirt-concepts',
      variables: {
        sku: 'TS-001',
        product_category: 'apparel',
      },
      categoryGroup: 'apparel',
      maxChars: 32000,
      supportsDuration: false,
      supportsAspectRatio: false,
      concept: { plan },
    });

    expect(rendered.errors).toEqual([]);
    expect(rendered.text).not.toContain('{{category_rules}}');
    expect(rendered.text).toContain('Category handling notes (Apparel)');

    const modeBlock = lib.modeBlocks['flat-lay']!;
    const apparelIdx = rendered.text.indexOf('Category handling notes (Apparel)');
    const openingIdx = rendered.text.indexOf(modeBlock.opening);
    const rulesIdx = rendered.text.indexOf(modeBlock.rules);

    expect(apparelIdx).toBeGreaterThan(openingIdx);
    expect(apparelIdx).toBeLessThan(rulesIdx);
  });

  it('preset mode starts with preset body verbatim, ends with apparel notes, and includes variation, cast, scene', () => {
    const customLibDir = path.join(tempBaseDir, 'preset-lib');
    fs.cpSync(PLACEHOLDER_DIR, customLibDir, { recursive: true });

    // Modify manifest: change held-review to preset mode
    const manifestPath = path.join(customLibDir, 'library.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

    const heldReview = manifest.modes.find((m: { id: string }) => m.id === 'held-review');
    delete heldReview.block;
    heldReview.preset = {
      templateId: 'product-review',
      variation: 'variation.md',
    };
    fs.writeFileSync(manifestPath, JSON.stringify(manifest), 'utf8');

    // Create variation.md
    fs.writeFileSync(
      path.join(customLibDir, 'variation.md'),
      'PLACEHOLDER variation: presenter in a clean studio room.',
      'utf8',
    );

    const builtinDir = path.resolve(__dirname, '../../../../prompts');
    const service = createPromptService({
      builtinDir,
      adminDir: path.join(tempBaseDir, 'admin'),
      conceptLibraryDir: customLibDir,
    });

    const presetPlan: CreativePlan = {
      libraryId: manifest.id,
      libraryVersion: manifest.version,
      seed: 123,
      modeId: 'held-review',
      scriptId: 'held-basic',
      sceneId: 'bedroom',
      castId: 'woman',
      lightingId: null,
      moodId: null,
      shotStructure: 'single',
      forcedMode: true,
    };

    // Compose test: starts with template's body
    const defaultProductReview = service.getTemplate('product-review');
    const loadedCustomLib = (loadConceptLibrary(customLibDir) as { library: LoadedConceptLibrary }).library;
    const rawComposed = composeConceptBody(loadedCustomLib, presetPlan, defaultProductReview.body);
    const cleanBody = defaultProductReview.body.replace(/\r?\n?\{\{\s*category_rules\s*\}\}/g, '').trim();
    expect(rawComposed.startsWith(cleanBody)).toBe(true);

    const rendered = service.render({
      templateId: 'tshirt-concepts',
      variables: {
        sku: 'PRESET-TEE-01',
        product_category: 'apparel',
      },
      categoryGroup: 'apparel',
      maxChars: 32000,
      supportsDuration: false,
      supportsAspectRatio: false,
      concept: { plan: presetPlan },
    });

    expect(rendered.errors).toEqual([]);

    // Check rendered pieces
    expect(rendered.text).toContain('Product SKU: PRESET-TEE-01');
    expect(rendered.text).toContain('PLACEHOLDER variation: presenter in a clean studio room.');
    expect(rendered.text).toContain('PLACEHOLDER cast: one young adult woman.');
    expect(rendered.text).toContain('PLACEHOLDER scene: a tidy bedroom with neutral bedding.');

    // Ends with apparel notes
    const expectedApparel = fs
      .readFileSync(path.join(builtinDir, 'categories/apparel.md'), 'utf8')
      .replace(/\r\n/g, '\n')
      .trim();
    expect(rendered.text.trim().endsWith(expectedApparel)).toBe(true);
  });
});
