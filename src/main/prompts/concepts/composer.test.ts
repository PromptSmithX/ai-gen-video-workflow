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

    // Compose test: the rights block comes first, then the template's body verbatim.
    const defaultProductReview = service.getTemplate('product-review');
    const loadedCustomLib = (loadConceptLibrary(customLibDir) as { library: LoadedConceptLibrary }).library;
    const rawComposed = composeConceptBody(loadedCustomLib, presetPlan, defaultProductReview.body);
    const cleanBody = defaultProductReview.body.replace(/\r?\n?\{\{\s*category_rules\s*\}\}/g, '').trim();
    const rights = loadedCustomLib.texts.rights?.trim();
    expect(rights, 'the custom library inherits the rights block').toBeDefined();
    expect(rawComposed.startsWith(`${rights}\n\n${cleanBody}`)).toBe(true);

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
  it('the rights block is the first thing in every composed prompt', () => {
    const rights = lib.texts.rights;
    expect(rights, 'the placeholder library declares a rights block').toBeDefined();

    for (const mode of lib.manifest.modes) {
      const script = mode.scripts[0]!;
      const plan: CreativePlan = {
        libraryId: lib.manifest.id,
        libraryVersion: lib.manifest.version,
        seed: 7,
        modeId: mode.id,
        scriptId: script.id,
        sceneId: mode.scenes[0] ?? null,
        castId: mode.casts[0] ?? null,
        lightingId: mode.lighting[0] ?? null,
        moodId: mode.moods[0] ?? null,
        shotStructure: 'single',
        forcedMode: false,
      };
      const body = composeConceptBody(lib, plan, 'PRESET BODY');
      expect(body.startsWith(rights!.trim()), `mode ${mode.id} must open with the rights block`).toBe(true);
    }
  });

  it('a library without a rights block renders exactly as before', () => {
    const withoutRights: LoadedConceptLibrary = {
      ...lib,
      texts: { core: lib.texts.core, negatives: lib.texts.negatives, output: lib.texts.output },
    };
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

    const body = composeConceptBody(withoutRights, plan, null);

    expect(body.startsWith(lib.texts.rights!.trim())).toBe(false);
    expect(body.startsWith(lib.modeBlocks['flat-lay']!.opening.trim())).toBe(true);
  });
  it('a composed prompt opens with the rights block and the rights detail right after it', () => {
    const rights = lib.texts.rights?.trim();
    const detail = lib.texts.rightsDetail?.trim();
    expect(rights, 'the placeholder library declares a rights block').toBeDefined();
    expect(detail, 'the placeholder library declares a rights detail block').toBeDefined();

    const composed = lib.manifest.modes.find((m) => m.preset === undefined);
    expect(composed, 'the placeholder library has a composed mode').toBeDefined();
    const plan: CreativePlan = {
      libraryId: lib.manifest.id,
      libraryVersion: lib.manifest.version,
      seed: 3,
      modeId: composed!.id,
      scriptId: composed!.scripts[0]!.id,
      sceneId: composed!.scenes[0] ?? null,
      castId: composed!.casts[0] ?? null,
      lightingId: composed!.lighting[0] ?? null,
      moodId: composed!.moods[0] ?? null,
      shotStructure: 'single',
      forcedMode: false,
    };

    const body = composeConceptBody(lib, plan, null);

    expect(body.startsWith(`${rights}

${detail}

`)).toBe(true);
  });

  it('a preset prompt keeps the short rights block and never carries the rights detail', () => {
    const rights = lib.texts.rights!.trim();
    const detail = lib.texts.rightsDetail!.trim();
    const presetLib: LoadedConceptLibrary = {
      ...lib,
      manifest: {
        ...lib.manifest,
        modes: lib.manifest.modes.map((m, i) =>
          i === 0 ? { ...m, preset: { templateId: 'product-review', variation: 'variation.md' } } : m
        ),
      },
    };
    const mode = presetLib.manifest.modes[0]!;
    const plan: CreativePlan = {
      libraryId: lib.manifest.id,
      libraryVersion: lib.manifest.version,
      seed: 5,
      modeId: mode.id,
      scriptId: mode.scripts[0]!.id,
      sceneId: mode.scenes[0] ?? null,
      castId: mode.casts[0] ?? null,
      lightingId: mode.lighting[0] ?? null,
      moodId: mode.moods[0] ?? null,
      shotStructure: 'single',
      forcedMode: false,
    };

    const body = composeConceptBody(presetLib, plan, 'THE MASTER BODY');

    expect(body.startsWith(`${rights}

THE MASTER BODY`)).toBe(true);
    expect(body).not.toContain(detail);
  });

  it('a library without a rights detail block renders exactly as before', () => {
    const withoutDetail: LoadedConceptLibrary = {
      ...lib,
      texts: {
        core: lib.texts.core,
        negatives: lib.texts.negatives,
        output: lib.texts.output,
        rights: lib.texts.rights!,
      },
    };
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

    const body = composeConceptBody(withoutDetail, plan, null);

    expect(body.startsWith(`${lib.texts.rights!.trim()}

`)).toBe(true);
    expect(body).not.toContain(lib.texts.rightsDetail!.trim());
  });
  it('with a craft block, core precedes the opening, craft follows the script, and mode avoid lines continue the shared list', () => {
    // Fixture: the placeholder library copied to a temp dir with a craft block declared, loaded through the real loader.
    const dir = path.join(tempBaseDir, 'lean');
    fs.cpSync(PLACEHOLDER_DIR, dir, { recursive: true });
    const craftText = '## HANDS AND FABRIC\n\nFixture craft block for the lean layout.';
    fs.writeFileSync(path.join(dir, 'craft.md'), craftText);
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'library.json'), 'utf8'));
    manifest.blocks.craft = 'craft.md';
    fs.writeFileSync(path.join(dir, 'library.json'), JSON.stringify(manifest, null, 2));
    const res = loadConceptLibrary(dir);
    if (!('library' in res)) throw new Error(res.warning);
    const leanLib = res.library;
    expect(leanLib.texts.craft).toBe(craftText);

    const plan: CreativePlan = {
      libraryId: leanLib.manifest.id,
      libraryVersion: leanLib.manifest.version,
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
    const body = composeConceptBody(leanLib, plan, null);
    const modeBlock = leanLib.modeBlocks['flat-lay']!;
    const idx = (text: string) => body.indexOf(text.trim());
    const order = [
      idx(leanLib.texts.rights!),
      idx(leanLib.texts.core.split('{{category_rules}}')[0]!),
      idx(modeBlock.opening),
      idx(modeBlock.rules),
      idx(leanLib.manifest.sections.mood),
      idx(leanLib.manifest.sections.cast),
      idx(leanLib.manifest.sections.environment),
      idx(leanLib.getScriptText('flat-lay', 'smooth-and-point')!),
      idx(craftText),
      idx(leanLib.texts.negatives),
      idx(modeBlock.avoid),
      idx(leanLib.texts.output),
    ];
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(body).toContain(`${leanLib.texts.negatives.trim()}\n${modeBlock.avoid.trim()}`);

    // The same library without the craft block keeps the original order: opening before core, no craft text.
    const original = composeConceptBody(lib, plan, null);
    expect(original.indexOf(lib.modeBlocks['flat-lay']!.opening.trim())).toBeLessThan(original.indexOf(lib.texts.core.split('{{category_rules}}')[0]!.trim()));
    expect(original).not.toContain(craftText);
  });
});
