import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ConceptOption, CreativePlan, ShotStructure } from '@shared/concepts';
import { createPromptService } from '../service';
import { loadConceptLibrary, type LoadedConceptLibrary } from './library';

const PLACEHOLDER_DIR = path.resolve(__dirname, '../../../../prompts/concepts/tshirt');
const COMPANY_DIR = path.resolve(__dirname, '../../../../prompts/company/concepts/tshirt');
const COMPANY_MASTER = path.resolve(__dirname, '../../../../prompts/company/tshirt-review-v2.md');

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

      // Held-review keeps the company Master: verbatim for single takes; for multi-shot scripts verbatim up to the
      // first presetPatches line, then the patched camera lines and the multi-shot §15.
      if (mode.id === 'held-review') {
        const master = service.getTemplate('tshirt-review').body.trim();
        expect(res.text).toContain('TWO INDEPENDENT GARMENTS');
        if (plan.shotStructure === 'single') {
          expect(res.text.startsWith(master)).toBe(true);
        } else {
          const firstPatched = master.indexOf('\n- Sudden framing changes.\n');
          expect(firstPatched).toBeGreaterThan(0);
          expect(res.text.startsWith(master.slice(0, firstPatched))).toBe(true);
          expect(res.text).toContain('MULTI-SHOT HANDS-ON REVIEW SEQUENCE');
          expect(res.text).toContain('- Cuts other than the planned hard cuts between shots.');
          expect(res.text).not.toContain('\n- Scene cuts.\n');
          expect(res.text).not.toContain('Create one continuous, uninterrupted');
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
});
