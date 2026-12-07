/**
 * T-shirt regression gate. The T-shirt concept prompts must stay byte-identical while the engine learns to serve more
 * than one concept library (wrapping paper). Every case renders the T-shirt concept template the way the app does and
 * compares a SHA-256 of (plan JSON + full prompt text) with `test/golden/tshirt-concepts.golden.json`.
 *
 * Only hashes are stored, so no company text enters the repo. The company section runs only where the gitignored
 * company library exists (the build machine).
 *
 * Regenerate ONLY when the T-shirt text is changed on purpose: `UPDATE_TSHIRT_GOLDEN=1 npx vitest run tshirt-golden`.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ConceptWeights, CreativePlan } from '@shared/concepts';
import { createPromptService } from '../service';

const ROOT = path.resolve(__dirname, '../../../..');
const GOLDEN_FILE = path.join(ROOT, 'test/golden/tshirt-concepts.golden.json');
const PLACEHOLDER_DIR = path.join(ROOT, 'prompts/concepts/tshirt');
const COMPANY_DIR = path.join(ROOT, 'prompts/company/concepts/tshirt');
const COMPANY_MASTER = path.join(ROOT, 'prompts/company/tshirt-review-v2.md');
const TEMPLATE_ID = 'tshirt-concepts';
const SEEDS = 150;
const HISTORY_LIMIT = 200;
const UPDATE = process.env.UPDATE_TSHIRT_GOLDEN === '1';

const variables = {
  sku: 'GOLDEN-TEE-001',
  product_category: 'apparel',
  product_name: 'Golden Regression Tee',
  review_style: 'casual customer',
};

interface GoldenConfig {
  name: string;
  requiredMontageClips?: 3;
  share: number | null;
  weights: ConceptWeights | null;
}

const CONFIGS: GoldenConfig[] = [
  { name: 'app-required-3', requiredMontageClips: 3, share: null, weights: null },
  { name: 'share-0', share: 0, weights: null },
  { name: 'share-70', share: 70, weights: null },
  { name: 'share-100', share: 100, weights: null },
  { name: 'app-required-3-weights', requiredMontageClips: 3, share: null, weights: { 'held-review': 0, 'flat-lay': 50 } },
];

type GoldenSection = Record<string, string[]>;
type GoldenFile = Record<string, GoldenSection>;

function sha(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

/** Renders SEEDS prompts per config, each with the plans rendered before it as anti-repeat history (newest first). */
function renderSection(libraryDir: string, companyMasterPath: string | undefined): GoldenSection {
  const section: GoldenSection = {};
  for (const config of CONFIGS) {
    const history: CreativePlan[] = [];
    const adminDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pod-tshirt-golden-'));
    try {
      const service = createPromptService({
        builtinDir: path.join(ROOT, 'prompts'),
        adminDir,
        companyMasterPath,
        conceptLibraryDir: libraryDir,
        conceptHistory: () => history.slice(0, HISTORY_LIMIT),
        ...(config.requiredMontageClips ? { requiredMontageClips: config.requiredMontageClips } : {}),
      });
      service.setConceptWeights(config.weights);
      service.setConceptMultiShotShare(config.share);
      const hashes: string[] = [];
      const summary = service.listTemplates().find((t) => t.id === TEMPLATE_ID);
      expect(summary, `${config.name}: ${TEMPLATE_ID} listed`).toBeDefined();
      hashes.push(`summary:${sha(JSON.stringify(summary))}`);
      for (let seed = 0; seed < SEEDS; seed++) {
        const rendered = service.render({
          templateId: TEMPLATE_ID,
          variables,
          categoryGroup: 'apparel',
          maxChars: 32000,
          supportsDuration: true,
          supportsAspectRatio: true,
          concept: { seed },
        });
        expect(rendered.errors, `${config.name} seed ${seed}`).toEqual([]);
        const plan = rendered.concept!.plan;
        hashes.push(`${seed}:${sha(`${JSON.stringify(plan)}\n${rendered.text}`)}`);
        history.unshift(plan);
      }
      section[config.name] = hashes;
    } finally {
      fs.rmSync(adminDir, { recursive: true, force: true });
    }
  }
  return section;
}

function readGolden(): GoldenFile {
  return fs.existsSync(GOLDEN_FILE) ? (JSON.parse(fs.readFileSync(GOLDEN_FILE, 'utf8')) as GoldenFile) : {};
}

function checkSection(key: string, actual: GoldenSection): void {
  if (UPDATE) {
    const golden = readGolden();
    golden[key] = actual;
    fs.mkdirSync(path.dirname(GOLDEN_FILE), { recursive: true });
    fs.writeFileSync(GOLDEN_FILE, `${JSON.stringify(golden, null, 1)}\n`);
    return;
  }
  const expected = readGolden()[key];
  expect(expected, `golden section "${key}" missing from ${GOLDEN_FILE}`).toBeDefined();
  for (const config of CONFIGS) {
    const want = expected![config.name] ?? [];
    const got = actual[config.name] ?? [];
    const firstDiff = got.findIndex((line, i) => line !== want[i]);
    expect(firstDiff === -1 && got.length === want.length ? 'same' : `${config.name}: first difference at ${got[firstDiff] ?? 'length'}`).toBe('same');
  }
}

describe('T-shirt concept golden (must stay byte-identical)', () => {
  it('placeholder T-shirt library renders exactly the golden prompts', () => {
    checkSection('placeholder', renderSection(PLACEHOLDER_DIR, undefined));
  }, 120_000);

  it.skipIf(!fs.existsSync(path.join(COMPANY_DIR, 'library.json')) || !fs.existsSync(COMPANY_MASTER))(
    'company T-shirt library renders exactly the golden prompts',
    () => {
      checkSection('company', renderSection(COMPANY_DIR, COMPANY_MASTER));
    },
    240_000,
  );
});
