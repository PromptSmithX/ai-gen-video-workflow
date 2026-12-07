import fs from 'node:fs';
import path from 'node:path';
import { checkQuality } from '../main/prompts/quality';
import {
  CONCEPT_OPTION_KINDS,
  CONCEPT_TEMPLATE_ID,
  ConceptLibraryManifestSchema,
  ConceptWeightsSchema,
  CreativePlanSchema,
  isConceptCategory,
  isConceptTemplateId,
  conceptTemplateIdForCategory,
  isConceptPairValid,
  getConceptTemplateDef,
  type ConceptLibraryManifest,
  type ConceptMode,
  type ConceptOption,
  type ConceptOptionKind,
} from './concepts';

const PLACEHOLDER_DIR = path.resolve(__dirname, '../../prompts/concepts/tshirt');
const COMPANY_DIR = path.resolve(__dirname, '../../prompts/company/concepts/tshirt');
const MODE_MARKERS = ['<!-- OPENING -->', '<!-- RULES -->', '<!-- AVOID -->'] as const;

function readLibrary(dir: string): ConceptLibraryManifest {
  const raw: unknown = JSON.parse(fs.readFileSync(path.join(dir, 'library.json'), 'utf8'));
  return ConceptLibraryManifestSchema.parse(raw);
}

function read(dir: string, rel: string): string {
  const abs = path.resolve(dir, rel);
  expect(abs.startsWith(dir + path.sep)).toBe(true);
  expect(fs.existsSync(abs)).toBe(true);
  return fs.readFileSync(abs, 'utf8');
}

/** Splits a composed mode block into its OPENING / RULES / AVOID sections (markers on their own lines, in order). */
function modeSections(text: string): string[] {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const idx = MODE_MARKERS.map((m) => lines.indexOf(m));
  expect(idx.every((i) => i >= 0)).toBe(true);
  expect([...idx].sort((a, b) => a - b)).toEqual(idx);
  const all = text.split(/\r?\n/);
  return idx.map((start, k) => all.slice(start + 1, k + 1 < idx.length ? idx[k + 1] : all.length).join('\n').trim());
}

function optionById(lib: ConceptLibraryManifest, kind: ConceptOptionKind, id: string): ConceptOption | undefined {
  return lib.options[kind].find((o) => o.id === id);
}

function allowed(mode: ConceptMode, kind: ConceptOptionKind): string[] {
  return mode[kind];
}

function sharesTag(a: ConceptOption, b: ConceptOption, tags: string[]): boolean {
  const ta = a.tags.filter((t) => tags.includes(t));
  const tb = b.tags.filter((t) => tags.includes(t));
  return ta.length === 0 || tb.length === 0 || ta.some((t) => tb.includes(t));
}

/** Structural checks the loader also enforces; run on the tracked placeholder and (locally) the company library. */
function validateLibraryDir(dir: string): ConceptLibraryManifest {
  const lib = readLibrary(dir);
  expect(lib.id).toBe(CONCEPT_TEMPLATE_ID);

  const unique = (ids: string[]): void => expect(new Set(ids).size).toBe(ids.length);
  unique(lib.modes.map((m) => m.id));
  for (const kind of CONCEPT_OPTION_KINDS) unique(lib.options[kind].map((o) => o.id));

  const core = read(dir, lib.blocks.core);
  expect(core.match(/\{\{\s*category_rules\s*\}\}/g)?.length).toBe(1);
  expect(core.replace(/\{\{\s*category_rules\s*\}\}/, '')).not.toMatch(/\{\{|\}\}/);
  // The shared blocks carry all 8 quality rules, so every composed mode passes them whatever its mode text says:
  // the core alone in the original layout, or core + craft + negatives + output in the lean layout (blocks.craft).
  const sharedQualityText = lib.blocks.craft
    ? [core, read(dir, lib.blocks.craft), read(dir, lib.blocks.negatives), read(dir, lib.blocks.output)].join('\n\n')
    : core;
  expect(checkQuality(sharedQualityText.replace(/\{\{\s*category_rules\s*\}\}/, '')).checks.filter((c) => !c.passed)).toEqual([]);

  const shared = [read(dir, lib.blocks.negatives), read(dir, lib.blocks.output)];
  for (const kind of CONCEPT_OPTION_KINDS) for (const o of lib.options[kind]) shared.push(o.text);
  for (const t of shared) expect(t).not.toMatch(/\{\{|\}\}/);

  for (const mode of lib.modes) {
    unique(mode.scripts.map((s) => s.id));
    for (const kind of CONCEPT_OPTION_KINDS) {
      for (const id of allowed(mode, kind)) expect(optionById(lib, kind, id), `${mode.id} ${kind} ${id}`).toBeDefined();
    }
    for (const s of mode.scripts) expect(mode.shotStructures).toContain(s.shotStructure);

    // Every allowed scene must have at least one compatible lighting (and so on for every rule).
    for (const rule of lib.compatibility) {
      const [ka, kb] = rule.kinds;
      const as = allowed(mode, ka);
      const bs = allowed(mode, kb);
      if (as.length === 0 || bs.length === 0) continue;
      for (const a of as) {
        const oa = optionById(lib, ka, a)!;
        expect(
          bs.some((b) => sharesTag(oa, optionById(lib, kb, b)!, rule.tags)),
          `${mode.id}: ${ka} ${a} has no compatible ${kb}`,
        ).toBe(true);
      }
    }

    if (mode.preset) {
      expect(read(dir, mode.preset.variation)).not.toMatch(/\{\{|\}\}/);
      continue;
    }
    const block = read(dir, mode.block!);
    const sections = modeSections(block);
    expect(sections.every((s) => s.length > 0)).toBe(true);
    const texts = [block];
    for (const s of mode.scripts) {
      expect(s.file, `${mode.id}/${s.id} needs a file`).toBeDefined();
      texts.push(read(dir, s.file!));
    }
    for (const kind of CONCEPT_OPTION_KINDS) {
      for (const id of allowed(mode, kind)) texts.push(optionById(lib, kind, id)!.text);
    }
    for (const t of texts) expect(t).not.toMatch(/\{\{|\}\}/);
    const haystack = [core, ...shared.slice(0, 2), ...texts].join('\n').toLowerCase();
    for (const phrase of [...lib.composedForbiddenPhrases, ...mode.forbiddenPhrases]) {
      expect(haystack.includes(phrase.toLowerCase()), `${mode.id} contains "${phrase}"`).toBe(false);
    }
  }
  return lib;
}

describe('concept contracts', () => {
  it('identifies the concept template and category', () => {
    expect(isConceptTemplateId(CONCEPT_TEMPLATE_ID)).toBe(true);
    expect(isConceptTemplateId('tshirt-review')).toBe(false);
    expect(isConceptCategory('t-shirt')).toBe(true);
    expect(isConceptCategory('hoodie')).toBe(false);
  });

  it('validates creative plans and weights', () => {
    const plan = {
      libraryId: CONCEPT_TEMPLATE_ID,
      libraryVersion: 'v1',
      seed: 4294967295,
      modeId: 'flat-lay',
      scriptId: 'smooth-and-point',
      sceneId: 'bed-surface',
      castId: 'hands-only',
      lightingId: null,
      moodId: 'calm-showcase',
      shotStructure: 'single',
      forcedMode: false,
    };
    expect(CreativePlanSchema.parse(plan)).toEqual(plan);
    expect(CreativePlanSchema.safeParse({ ...plan, seed: -1 }).success).toBe(false);
    expect(CreativePlanSchema.safeParse({ ...plan, seed: 2 ** 32 }).success).toBe(false);
    expect(CreativePlanSchema.safeParse({ ...plan, modeId: '../x' }).success).toBe(false);
    expect(CreativePlanSchema.safeParse({ ...plan, shotStructure: 'five-shot' }).success).toBe(false);
    expect(ConceptWeightsSchema.parse({ 'flat-lay': 0, 'held-review': 30 })).toEqual({ 'flat-lay': 0, 'held-review': 30 });
    expect(ConceptWeightsSchema.safeParse({ 'flat-lay': -1 }).success).toBe(false);
    expect(ConceptWeightsSchema.safeParse({ 'Flat Lay': 1 }).success).toBe(false);
  });

  it('rejects a mode with both or neither of block / preset', () => {
    const lib = readLibrary(PLACEHOLDER_DIR);
    const mode = lib.modes[0]!;
    const bad = { ...lib, modes: [{ ...mode, preset: { templateId: 'tshirt-review', variation: 'x.md' } }] };
    expect(ConceptLibraryManifestSchema.safeParse(bad).success).toBe(false);
    const { block: _block, ...neither } = mode;
    expect(ConceptLibraryManifestSchema.safeParse({ ...lib, modes: [neither] }).success).toBe(false);
  });

  it('the tracked placeholder library is structurally valid and marked as a placeholder', () => {
    const lib = validateLibraryDir(PLACEHOLDER_DIR);
    expect(lib.placeholder).toBe(true);
    expect(lib.modes.map((m) => m.id)).toEqual([
      'held-review',
      'flat-lay',
      'hanger',
      'try-on',
      'detail-tour',
      'mirror-ootd',
      'unboxing',
      'lifestyle',
    ]);
    expect(lib.modes.map((m) => m.weight)).toEqual([25, 20, 15, 15, 10, 8, 5, 2]);
  });

  // The company library is proprietary (gitignored); check it only where it exists locally.
  it.skipIf(!fs.existsSync(path.join(COMPANY_DIR, 'library.json')))('the company concept library is structurally valid', () => {
    const lib = validateLibraryDir(COMPANY_DIR);
    expect(lib.placeholder).toBe(false);
    for (const mode of lib.modes) {
      if (mode.preset) expect(mode.preset.templateId).toBe('tshirt-review');
    }
  });
});

describe('concept template registry', () => {
  it('registry maps t-shirt and wrapping-paper to their own concept templates', () => {
    expect(isConceptTemplateId('tshirt-concepts')).toBe(true);
    expect(isConceptCategory('wrapping-paper')).toBe(true);
    expect(conceptTemplateIdForCategory('t-shirt')).toBe('tshirt-concepts');
    expect(conceptTemplateIdForCategory('wrapping-paper')).toBe('giftwrap-concepts');
    expect(isConceptPairValid('tshirt-concepts', 't-shirt')).toBe(true);
    expect(isConceptPairValid('giftwrap-concepts', 'wrapping-paper')).toBe(true);
    expect(getConceptTemplateDef('giftwrap-concepts')?.dir).toBe('giftwrap');
  });

  it('registry maps blanket to blanket-concepts and rejects cross pairs', () => {
    expect(isConceptTemplateId('blanket-concepts')).toBe(true);
    expect(isConceptCategory('blanket')).toBe(true);
    expect(conceptTemplateIdForCategory('blanket')).toBe('blanket-concepts');
    expect(getConceptTemplateDef('blanket-concepts')?.dir).toBe('blanket');
    expect(isConceptPairValid('blanket-concepts', 'blanket')).toBe(true);
    expect(isConceptPairValid('blanket-concepts', 't-shirt')).toBe(false);
    expect(isConceptPairValid('blanket-concepts', 'wrapping-paper')).toBe(false);
    expect(isConceptPairValid(CONCEPT_TEMPLATE_ID, 'blanket')).toBe(false);
    expect(isConceptPairValid('giftwrap-concepts', 'blanket')).toBe(false);
  });

  it('woven-blanket uses the blanket concept template and no other', () => {
    expect(isConceptCategory('woven-blanket')).toBe(true);
    expect(conceptTemplateIdForCategory('woven-blanket')).toBe('blanket-concepts');
    expect(getConceptTemplateDef('blanket-concepts')?.categoryIds).toEqual(['blanket', 'woven-blanket']);
    expect(isConceptPairValid('blanket-concepts', 'woven-blanket')).toBe(true);
    expect(isConceptPairValid(CONCEPT_TEMPLATE_ID, 'woven-blanket')).toBe(false);
    expect(isConceptPairValid('giftwrap-concepts', 'woven-blanket')).toBe(false);
  });

  it("isConceptPairValid rejects a concept template paired with another template's category", () => {
    expect(isConceptPairValid(CONCEPT_TEMPLATE_ID, 'wrapping-paper')).toBe(false);
    expect(isConceptPairValid('giftwrap-concepts', 't-shirt')).toBe(false);
  });
});
