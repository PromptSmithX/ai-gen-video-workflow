import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ConceptOption, CreativePlan, ShotStructure } from '@shared/concepts';
import { createPromptService } from '../service';
import { loadConceptLibrary, type LoadedConceptLibrary } from './library';
import { planConcept } from './planner';
import { makeMontageFixtureLibrary } from '../../../../test/helpers/montage-fixture';
import { splitMontagePrompt } from '@shared/prompt';

const PLACEHOLDER_DIR = path.resolve(__dirname, '../../../../prompts/concepts/tshirt');
const COMPANY_DIR = path.resolve(__dirname, '../../../../prompts/company/concepts/tshirt');
const COMPANY_MASTER = path.resolve(__dirname, '../../../../prompts/company/tshirt-review-v2.md');

/**
 * Every prompt now opens with the library's rights block. Asserts it is there and returns what follows, so the
 * checks below still compare the rest against the Master. The text is read from the library at runtime: nothing
 * proprietary is written into this repo.
 */
function stripRights(text: string, dir = COMPANY_DIR): string {
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'library.json'), 'utf8')) as {
    blocks: { rights?: string };
  };
  if (!manifest.blocks.rights) return text;
  const rights = fs.readFileSync(path.join(dir, manifest.blocks.rights), 'utf8').trim();
  expect(rights.length).toBeGreaterThan(0);
  expect(text.startsWith(`${rights}\n\n`)).toBe(true);
  return text.slice(rights.length + 2);
}

function sharesTag(a: ConceptOption, b: ConceptOption, tags: string[]): boolean {
  const ta = a.tags.filter((t) => tags.includes(t));
  const tb = b.tags.filter((t) => tags.includes(t));
  return ta.length === 0 || tb.length === 0 || ta.some((t) => tb.includes(t));
}

function generateCompatiblePlans(lib: LoadedConceptLibrary): CreativePlan[] {
  const { manifest } = lib;
  const plans: CreativePlan[] = [];

  for (const mode of manifest.modes) {
    const scenes = mode.scenes.length > 0 ? mode.scenes : [null];
    const lightings = mode.lighting.length > 0 ? mode.lighting : [null];
    const casts = mode.casts.length > 0 ? mode.casts : [null];
    const moods = mode.moods.length > 0 ? mode.moods : [null];

    for (const script of mode.scripts) {
      for (const sceneId of scenes) {
        const sceneOpt = sceneId ? manifest.options.scenes.find((o) => o.id === sceneId) : undefined;
        for (const lightingId of lightings) {
          const lightingOpt = lightingId
            ? manifest.options.lighting.find((o) => o.id === lightingId)
            : undefined;

          // Check scene <-> lighting compatibility
          const sceneLightingOk = manifest.compatibility.every((rule) => {
            const [ka, kb] = rule.kinds;
            if ((ka === 'scenes' && kb === 'lighting') || (ka === 'lighting' && kb === 'scenes')) {
              if (sceneOpt && lightingOpt) {
                return sharesTag(sceneOpt, lightingOpt, rule.tags);
              }
            }
            return true;
          });
          if (!sceneLightingOk) continue;

          for (const castId of casts) {
            const castOpt = castId ? manifest.options.casts.find((o) => o.id === castId) : undefined;
            for (const moodId of moods) {
              const moodOpt = moodId ? manifest.options.moods.find((o) => o.id === moodId) : undefined;

              const allCompatOk = manifest.compatibility.every((rule) => {
                const [ka, kb] = rule.kinds;
                const optsMap: Record<string, ConceptOption | undefined> = {
                  scenes: sceneOpt,
                  lighting: lightingOpt,
                  casts: castOpt,
                  moods: moodOpt,
                };
                const optA = optsMap[ka];
                const optB = optsMap[kb];
                if (optA && optB) {
                  return sharesTag(optA, optB, rule.tags);
                }
                return true;
              });
              if (!allCompatOk) continue;

              plans.push({
                libraryId: manifest.id,
                libraryVersion: manifest.version,
                seed: 42,
                modeId: mode.id,
                scriptId: script.id,
                sceneId,
                castId,
                lightingId,
                moodId,
                shotStructure: script.shotStructure as ShotStructure,
                forcedMode: false,
                ...(script.locations === 2 && sceneId ? { extraLocations: [{ sceneId: mode.scenes.find((id) => id !== sceneId)!, lightingId: mode.lighting.find((lid) => manifest.options.scenes.find((o) => o.id === mode.scenes.find((sid) => sid !== sceneId)!)!.tags.some((t) => manifest.options.lighting.find((o) => o.id === lid)!.tags.includes(t))) ?? null }] } : {}),
              });
            }
          }
        }
      }
    }
  }

  return plans;
}

describe('concepts exhaustive test', () => {
  let tempBaseDir: string;
  let adminDir: string;
  let builtinDir: string;

  beforeEach(() => {
    tempBaseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pod-exh-test-'));
    adminDir = path.join(tempBaseDir, 'admin');
    builtinDir = path.resolve(__dirname, '../../../../prompts');
    fs.mkdirSync(adminDir, { recursive: true });
  });

  afterEach(() => {
    if (fs.existsSync(tempBaseDir)) {
      fs.rmSync(tempBaseDir, { recursive: true, force: true });
    }
  });

  it('placeholder library: renders every valid combination, checks quality, length, forbidden phrases, and determinism', () => {
    const libRes = loadConceptLibrary(PLACEHOLDER_DIR);
    if (!('library' in libRes)) throw new Error('Placeholder library failed');
    const lib = libRes.library;

    const service = createPromptService({
      builtinDir,
      adminDir,
      conceptLibraryDir: PLACEHOLDER_DIR,
    });

    const plans = generateCompatiblePlans(lib);
    expect(plans.length).toBeGreaterThan(50);

    for (const plan of plans) {
      const mode = lib.manifest.modes.find((m) => m.id === plan.modeId)!;
      const res = service.render({
        templateId: 'tshirt-concepts',
        variables: {
          sku: 'EXH-TEE-001',
          product_category: 'apparel',
          product_name: 'Classic Vintage Cotton Tee',
          review_style: 'casual customer',
        },
        categoryGroup: 'apparel',
        maxChars: 32000,
        supportsDuration: true,
        supportsAspectRatio: true,
        concept: { plan },
      });

      expect(res.errors, `Errors on mode ${plan.modeId} script ${plan.scriptId}`).toEqual([]);
      expect(res.quality.passed, `Quality failed on mode ${plan.modeId} script ${plan.scriptId}`).toBe(true);
      expect(res.chars).toBeLessThanOrEqual(32000);

      // Forbidden phrases check
      const lower = res.text.toLowerCase();
      const forbidden =
        mode.block !== undefined
          ? [...lib.manifest.composedForbiddenPhrases, ...mode.forbiddenPhrases]
          : mode.forbiddenPhrases;

      for (const phrase of forbidden) {
        expect(lower.includes(phrase.toLowerCase()), `Contains forbidden phrase: "${phrase}" in mode ${mode.id}`).toBe(false);
      }

      // Preview == sent determinism
      const secondRender = service.render({
        templateId: 'tshirt-concepts',
        variables: {
          sku: 'EXH-TEE-001',
          product_category: 'apparel',
          product_name: 'Classic Vintage Cotton Tee',
          review_style: 'casual customer',
        },
        categoryGroup: 'apparel',
        maxChars: 32000,
        supportsDuration: true,
        supportsAspectRatio: true,
        concept: { plan: res.concept!.plan },
      });

      expect(secondRender.text).toBe(res.text);
    }
  });

  it('montage fixture: every recipe and distinct mode assignment renders, each clip within 32,000 chars, all checks pass, deterministic', () => {
    const fixture = makeMontageFixtureLibrary();
    try {
      const loaded = loadConceptLibrary(fixture.dir);
      if (!('library' in loaded)) throw new Error(loaded.warning);
      const lib = loaded.library;
      const service = createPromptService({ builtinDir, adminDir, conceptLibraryDir: fixture.dir });
      service.setConceptMultiShotShare(100);
      let renderedCount = 0;
      for (const recipe of lib.manifest.montage!.recipes) {
        const assignments: string[][] = [];
        const visit = (index: number, selected: string[]) => {
          if (index === recipe.clips.length) {
            assignments.push([...selected]);
            return;
          }
          for (const modeId of recipe.clips[index]!.modes) if (!selected.includes(modeId)) visit(index + 1, [...selected, modeId]);
        };
        visit(0, []);
        for (const assignment of assignments) {
          const clips: CreativePlan[] = [];
          const clipsCastIds: string[] = [];
          assignment.forEach((modeId, index) => {
            const result = planConcept(lib, { seed: 7 + index, history: [], isModeAvailable: () => true, fixedModeId: modeId, preferredCastIds: clipsCastIds });
            if ('error' in result) throw new Error(result.error);
            clips.push(result);
            if (result.castId) clipsCastIds.unshift(result.castId);
          });
          const plan: CreativePlan = {
            ...clips[0]!,
            shotStructure: clips.length === 2 ? 'two-shot' : clips.length === 3 ? 'three-shot' : 'four-shot',
            forcedMode: false,
            montage: { recipeId: recipe.id, clips: clips.map((clip) => ({ modeId: clip.modeId, scriptId: clip.scriptId, sceneId: clip.sceneId, castId: clip.castId, lightingId: clip.lightingId, moodId: clip.moodId, window: lib.manifest.modes.find((mode) => mode.id === clip.modeId)!.scripts.find((script) => script.id === clip.scriptId)!.montageWindow ?? lib.manifest.montage!.defaultWindow })) },
          };
          const args = { templateId: 'tshirt-concepts', variables: { sku: 'EXH-MONTAGE-001', product_category: 'apparel', product_name: 'Classic Vintage Cotton Tee', review_style: 'casual customer' }, categoryGroup: 'apparel', maxChars: 32000, supportsDuration: true, supportsAspectRatio: true } as const;
          const result = service.render({ ...args, concept: { plan } });
          expect(result.errors).toEqual([]);
          expect(splitMontagePrompt(result.text, clips.length)!.every((part) => part.length <= 32000)).toBe(true);
          expect(result.concept?.checks.passed).toBe(true);
          expect(service.render({ ...args, concept: { plan } }).text).toBe(result.text);
          renderedCount += 1;
        }
      }
      expect(renderedCount).toBeGreaterThan(10);
    } finally {
      fixture.cleanup();
    }
  });

  const companyExists =
    fs.existsSync(path.join(COMPANY_DIR, 'library.json')) && fs.existsSync(COMPANY_MASTER);

  it.skipIf(!companyExists)('company library: exhaustive renders, held-review starts with master body, no composed forbidden phrases', () => {
    const libRes = loadConceptLibrary(COMPANY_DIR);
    if (!('library' in libRes)) throw new Error('Company library failed to load');
    const lib = libRes.library;

    const service = createPromptService({
      builtinDir,
      adminDir,
      companyMasterPath: COMPANY_MASTER,
      conceptLibraryDir: COMPANY_DIR,
    });

    const plans = generateCompatiblePlans(lib);
    expect(plans.length).toBeGreaterThan(50);

    for (const plan of plans) {
      const mode = lib.manifest.modes.find((m) => m.id === plan.modeId)!;
      const res = service.render({
        templateId: 'tshirt-concepts',
        variables: {
          sku: 'COMP-TEE-001',
          product_category: 'apparel',
          product_name: 'Company Official Tee',
          review_style: 'authentic customer',
        },
        categoryGroup: 'apparel',
        maxChars: 32000,
        supportsDuration: true,
        supportsAspectRatio: true,
        concept: { plan },
      });

      expect(res.errors, `Company errors on mode ${plan.modeId}`).toEqual([]);
      expect(res.quality.passed).toBe(true);
      expect(res.chars).toBeLessThanOrEqual(32000);

      const afterRights = stripRights(res.text);
      // The rights block leads every prompt, so held-review now reads: rights, then the company Master. The Master
      // itself is still verbatim when the script has no presetPatches, otherwise verbatim up to the first patched
      // line with every patch applied after it. Every expected string is read from the company Master and
      // library.json at runtime, so no proprietary text is hard-coded in this repo.
      if (mode.id === 'held-review') {
        const master = service.getTemplate('tshirt-review').body.trim();
        const patches = mode.scripts.find((s) => s.id === plan.scriptId)?.presetPatches ?? [];
        if (patches.length === 0) {
          expect(afterRights.startsWith(master)).toBe(true);
        } else {
          const firstLine = patches.find((p) => p.op === 'replaceLine')?.find;
          expect(firstLine, 'a patched script needs at least one replaceLine').toBeDefined();
          const firstPatched = master.indexOf(`\n${firstLine}\n`);
          expect(firstPatched).toBeGreaterThan(0);
          expect(afterRights.startsWith(master.slice(0, firstPatched))).toBe(true);
          for (const patch of patches) {
            if (patch.op === 'replaceLine') {
              expect(res.text).toContain(patch.replace);
              expect(res.text).not.toContain(`\n${patch.find}\n`);
            }
          }
        }
      } else {
        // No composed mode contains composedForbiddenPhrases
        const lower = res.text.toLowerCase();
        for (const phrase of lib.manifest.composedForbiddenPhrases) {
          expect(lower.includes(phrase.toLowerCase()), `Composed mode ${mode.id} has "${phrase}"`).toBe(false);
        }
      }

      // Determinism
      const secondRender = service.render({
        templateId: 'tshirt-concepts',
        variables: {
          sku: 'COMP-TEE-001',
          product_category: 'apparel',
          product_name: 'Company Official Tee',
          review_style: 'authentic customer',
        },
        categoryGroup: 'apparel',
        maxChars: 32000,
        supportsDuration: true,
        supportsAspectRatio: true,
        concept: { plan: res.concept!.plan },
      });

      expect(secondRender.text).toBe(res.text);
    }
  });

  it.skipIf(!companyExists)('the company rights block leaves headroom under the 32,000 character limit', () => {
    const libRes = loadConceptLibrary(COMPANY_DIR);
    if (!('library' in libRes)) throw new Error('Company library failed to load');
    const lib = libRes.library;
    const rights = lib.texts.rights?.trim();
    expect(rights, 'the company library declares a rights block').toBeDefined();

    const service = createPromptService({
      builtinDir,
      adminDir,
      companyMasterPath: COMPANY_MASTER,
      conceptLibraryDir: COMPANY_DIR,
    });

    let longest = 0;
    for (const plan of generateCompatiblePlans(lib)) {
      const res = service.render({
        templateId: 'tshirt-concepts',
        variables: { sku: 'SKU-0001', product_category: 'T-shirt', product_name: 'Test product' },
        categoryGroup: 'apparel',
        maxChars: 32000,
        supportsDuration: false,
        supportsAspectRatio: false,
        concept: { plan },
      });
      expect(res.errors).toEqual([]);
      expect(res.text.startsWith(rights!)).toBe(true);
      longest = Math.max(longest, res.chars);
    }

    // held-review is the long one: master + variation + cast + scene, and now the rights block on top of that.
    // Keep the margin visible, so a future rights block that eats it fails here with a number instead of a
    // generic "prompt too long" at generation time.
    const margin = 32000 - longest;
    expect(margin, `longest company prompt is ${longest} chars, only ${margin} under the limit`).toBeGreaterThan(150);
  });

  const companyHasMontage =
    companyExists &&
    Boolean((JSON.parse(fs.readFileSync(path.join(COMPANY_DIR, 'library.json'), 'utf8')) as { montage?: unknown }).montage);

  it.skipIf(!companyHasMontage)(
    'company library montage: every recipe and distinct mode assignment renders, clips are single takes within 32,000 chars, held-review clips keep the Master verbatim',
    () => {
      const loaded = loadConceptLibrary(COMPANY_DIR);
      if (!('library' in loaded)) throw new Error(loaded.warning);
      const lib = loaded.library;
      const service = createPromptService({
        builtinDir,
        adminDir,
        companyMasterPath: COMPANY_MASTER,
        conceptLibraryDir: COMPANY_DIR,
      });
      const master = service.getTemplate('tshirt-review').body.trim();
      const args = {
        templateId: 'tshirt-concepts',
        variables: {
          sku: 'COMP-MONTAGE-001',
          product_category: 'apparel',
          product_name: 'Company Official Tee',
          review_style: 'authentic customer',
        },
        categoryGroup: 'apparel',
        maxChars: 32000,
        supportsDuration: true,
        supportsAspectRatio: true,
      } as const;

      let rendered = 0;
      for (const recipe of lib.manifest.montage!.recipes) {
        const assignments: string[][] = [];
        const visit = (index: number, selected: string[]): void => {
          if (index === recipe.clips.length) {
            assignments.push([...selected]);
            return;
          }
          for (const modeId of recipe.clips[index]!.modes) {
            if (!selected.includes(modeId)) visit(index + 1, [...selected, modeId]);
          }
        };
        visit(0, []);

        for (const assignment of assignments) {
          const clips: CreativePlan[] = [];
          const preferredCastIds: string[] = [];
          assignment.forEach((modeId, index) => {
            const clip = planConcept(lib, {
              seed: 11 + index,
              history: [],
              isModeAvailable: () => true,
              fixedModeId: modeId,
              preferredCastIds: [...preferredCastIds],
            });
            if ('error' in clip) throw new Error(clip.error);
            clips.push(clip);
            if (clip.castId) preferredCastIds.unshift(clip.castId);
          });
          const plan: CreativePlan = {
            ...clips[0]!,
            shotStructure: clips.length === 2 ? 'two-shot' : clips.length === 3 ? 'three-shot' : 'four-shot',
            forcedMode: false,
            montage: {
              recipeId: recipe.id,
              clips: clips.map((clip) => {
                const script = lib.manifest.modes
                  .find((mode) => mode.id === clip.modeId)!
                  .scripts.find((s) => s.id === clip.scriptId)!;
                expect(script.shotStructure).toBe('single');
                return {
                  modeId: clip.modeId,
                  scriptId: clip.scriptId,
                  sceneId: clip.sceneId,
                  castId: clip.castId,
                  lightingId: clip.lightingId,
                  moodId: clip.moodId,
                  window: script.montageWindow ?? lib.manifest.montage!.defaultWindow,
                };
              }),
            },
          };

          const res = service.render({ ...args, concept: { plan } });
          expect(res.errors, `recipe ${recipe.id}: ${assignment.join(' > ')}`).toEqual([]);
          expect(res.concept?.checks.passed).toBe(true);
          const parts = splitMontagePrompt(res.text, clips.length);
          expect(parts).not.toBeNull();
          parts!.forEach((part, index) => {
            expect(part.length).toBeLessThanOrEqual(32000);
            expect(part).not.toContain('HARD CUT');
            // Every clip of a montage carries the rights block, and held-review keeps the Master right after it.
            const afterRights = stripRights(part);
            if (assignment[index] === 'held-review') expect(afterRights.startsWith(master)).toBe(true);
          });
          expect(service.render({ ...args, concept: { plan } }).text).toBe(res.text);
          rendered += 1;
        }
      }
      expect(rendered).toBeGreaterThan(5);
    },
  );
});
