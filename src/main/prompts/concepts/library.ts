import fs from 'node:fs';
import path from 'node:path';
import {
  CONCEPT_OPTION_KINDS,
  CONCEPT_TEMPLATE_ID,
  ConceptLibraryManifestSchema,
  type ConceptLibraryManifest,
  type ConceptMode,
  type ConceptOption,
  type ConceptOptionKind,
} from '@shared/concepts';

const FIXED_WARNING = 'Concept library could not be loaded';
const MAX_FILE_BYTES = 64 * 1024; // 64 KiB
const MODE_MARKERS = ['<!-- OPENING -->', '<!-- RULES -->', '<!-- AVOID -->'] as const;

export interface ModeBlockSections {
  opening: string;
  rules: string;
  avoid: string;
}

export interface LoadedConceptLibrary {
  manifest: ConceptLibraryManifest;
  texts: {
    core: string;
    negatives: string;
    output: string;
    outputMultiShot?: string;
    /** Rights/licensing statement placed before everything else; absent when the library declares no such block. */
    rights?: string;
    /** Longer rights statement, appended to `rights` for composed modes only (a preset mode has no room). */
    rightsDetail?: string;
    /** Craft block of the lean layout; absent in libraries that use the original composed order. */
    craft?: string;
  };
  modeBlocks: Record<string, ModeBlockSections>;
  modeVariations: Record<string, string>;
  patchFiles?: Record<string, string>;
  scriptTexts: Record<string, string>;
  getScriptText(modeId: string, scriptId: string): string | undefined;
}

export type LoadConceptLibraryResult =
  | { library: LoadedConceptLibrary }
  | { warning: string };

function readFileSafe(baseDir: string, relPath: string): string {
  if (path.isAbsolute(relPath)) {
    throw new Error('Absolute path not allowed');
  }

  const resolved = path.resolve(baseDir, relPath);
  const realFile = fs.realpathSync(resolved);

  const relative = path.relative(baseDir, realFile);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('Path traversal outside base directory');
  }

  const stat = fs.statSync(realFile);
  if (stat.size > MAX_FILE_BYTES) {
    throw new Error('File exceeds 64 KiB');
  }

  let content = fs.readFileSync(realFile, 'utf8');
  if (content.charCodeAt(0) === 0xfeff) {
    content = content.slice(1);
  }
  return content.replace(/\r\n/g, '\n');
}

function sharesTag(a: ConceptOption, b: ConceptOption, tags: string[]): boolean {
  const ta = a.tags.filter((t) => tags.includes(t));
  const tb = b.tags.filter((t) => tags.includes(t));
  return ta.length === 0 || tb.length === 0 || ta.some((t) => tb.includes(t));
}

function hasCompatibleCombination(mode: ConceptMode, manifest: ConceptLibraryManifest): boolean {
  const scenes = mode.scenes.length > 0 ? mode.scenes : [null];
  const lightings = mode.lighting.length > 0 ? mode.lighting : [null];
  const casts = mode.casts.length > 0 ? mode.casts : [null];
  const moods = mode.moods.length > 0 ? mode.moods : [null];

  const getOption = (kind: ConceptOptionKind, id: string | null): ConceptOption | undefined => {
    if (!id) return undefined;
    return manifest.options[kind].find((o) => o.id === id);
  };

  for (const sc of scenes) {
    const oSc = getOption('scenes', sc);
    for (const li of lightings) {
      const oLi = getOption('lighting', li);
      for (const ca of casts) {
        const oCa = getOption('casts', ca);
        for (const mo of moods) {
          const oMo = getOption('moods', mo);
          const chosen: Record<ConceptOptionKind, ConceptOption | undefined> = {
            scenes: oSc,
            lighting: oLi,
            casts: oCa,
            moods: oMo,
          };
          const ok = manifest.compatibility.every((rule) => {
            const optA = chosen[rule.kinds[0]];
            const optB = chosen[rule.kinds[1]];
            if (!optA || !optB) return true;
            return sharesTag(optA, optB, rule.tags);
          });
          if (ok) return true;
        }
      }
    }
  }
  return false;
}

function parseModeBlock(blockText: string): ModeBlockSections {
  const lines = blockText.split('\n');
  const markerIndices: number[] = [];

  for (const marker of MODE_MARKERS) {
    const count = blockText.split(marker).length - 1;
    if (count !== 1) {
      throw new Error(`Marker ${marker} must appear exactly once`);
    }
  }

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i]?.trim();
    if (MODE_MARKERS.includes(trimmed as (typeof MODE_MARKERS)[number])) {
      markerIndices.push(i);
    }
  }

  if (markerIndices.length !== 3) {
    throw new Error('Mode block must contain all 3 markers on their own lines');
  }

  const [idxOpening, idxRules, idxAvoid] = markerIndices as [number, number, number];
  if (!(idxOpening < idxRules && idxRules < idxAvoid)) {
    throw new Error('Markers must appear in OPENING, RULES, AVOID order');
  }

  const opening = lines.slice(idxOpening + 1, idxRules).join('\n').trim();
  const rules = lines.slice(idxRules + 1, idxAvoid).join('\n').trim();
  const avoid = lines.slice(idxAvoid + 1).join('\n').trim();

  if (!opening || !rules || !avoid) {
    throw new Error('Mode block sections must be non-empty');
  }

  return { opening, rules, avoid };
}

/**
 * Loads and validates a concept library from directory `dir`.
 * Pure and deterministic. Returns `{ library }` on success, or `{ warning }` on any failure.
 */
export function loadConceptLibrary(dir: string, expectedId = CONCEPT_TEMPLATE_ID): LoadConceptLibraryResult {
  try {
    if (!dir || typeof dir !== 'string') {
      return { warning: FIXED_WARNING };
    }

    if (!fs.existsSync(dir)) {
      return { warning: FIXED_WARNING };
    }

    const realBaseDir = fs.realpathSync(dir);

    // Read library.json safely
    const rawJson = readFileSafe(realBaseDir, 'library.json');
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawJson);
    } catch {
      return { warning: FIXED_WARNING };
    }

    const parseResult = ConceptLibraryManifestSchema.safeParse(parsedJson);
    if (!parseResult.success) {
      const montageIssue = parseResult.error.issues.some((issue) => issue.path[0] === 'montage' || issue.path.includes('montageWindow'));
      if (montageIssue) {
        return { warning: 'Concept library montage settings are invalid' };
      }
      return { warning: FIXED_WARNING };
    }
    const manifest = parseResult.data;

    if (manifest.montage) {
      const modeIds = new Set(manifest.modes.map((mode) => mode.id));
      if (new Set(manifest.montage.recipes.map((recipe) => recipe.id)).size !== manifest.montage.recipes.length) {
        return { warning: 'Concept library montage settings are invalid' };
      }
      const validWindow = (window: { from: number; to: number }): boolean =>
        window.from >= 0 && window.to <= manifest.montage!.sourceSeconds && window.to - window.from >= 1;
      if (!validWindow(manifest.montage.defaultWindow)) {
        return { warning: 'Concept library montage settings are invalid' };
      }
      for (const recipe of manifest.montage.recipes) {
        for (const slot of recipe.clips) {
          if (slot.modes.some((modeId) => !modeIds.has(modeId))) {
            return { warning: 'Concept library montage settings are invalid' };
          }
        }
      }
      for (const mode of manifest.modes) {
        for (const script of mode.scripts) {
          if (script.montageWindow && (!validWindow(script.montageWindow) || script.shotStructure !== 'single')) {
            return { warning: 'Concept library montage settings are invalid' };
          }
        }
      }
    }

    if (manifest.id !== expectedId) {
      return { warning: expectedId === CONCEPT_TEMPLATE_ID ? FIXED_WARNING : `Concept library id must be ${expectedId}` };
    }

    // Unique ids for modes
    const modeIds = manifest.modes.map((m) => m.id);
    if (new Set(modeIds).size !== modeIds.length) {
      return { warning: FIXED_WARNING };
    }

    // Unique ids for each option kind
    for (const kind of CONCEPT_OPTION_KINDS) {
      const optIds = manifest.options[kind].map((o) => o.id);
      if (new Set(optIds).size !== optIds.length) {
        return { warning: FIXED_WARNING };
      }
    }

    // Unique ids for each mode's scripts
    for (const mode of manifest.modes) {
      const scriptIds = mode.scripts.map((s) => s.id);
      if (new Set(scriptIds).size !== scriptIds.length) {
        return { warning: FIXED_WARNING };
      }
    }

    // Every id a mode allows exists in options.<kind>
    for (const mode of manifest.modes) {
      for (const kind of CONCEPT_OPTION_KINDS) {
        const allowedIds = mode[kind];
        for (const id of allowedIds) {
          if (!manifest.options[kind].some((o) => o.id === id)) {
            return { warning: FIXED_WARNING };
          }
        }
      }
    }

    // script.shotStructure in mode.shotStructures
    for (const mode of manifest.modes) {
      for (const script of mode.scripts) {
        if (!mode.shotStructures.includes(script.shotStructure)) {
          return { warning: FIXED_WARNING };
        }
      }
    }

    // Read blocks.core, negatives, output
    const coreText = readFileSafe(realBaseDir, manifest.blocks.core);
    const negativesText = readFileSafe(realBaseDir, manifest.blocks.negatives);
    const outputText = readFileSafe(realBaseDir, manifest.blocks.output);
    const outputMultiShot = manifest.blocks.outputMultiShot ? readFileSafe(realBaseDir, manifest.blocks.outputMultiShot) : undefined;
    const rights = manifest.blocks.rights ? readFileSafe(realBaseDir, manifest.blocks.rights) : undefined;
    const rightsDetail = manifest.blocks.rightsDetail ? readFileSafe(realBaseDir, manifest.blocks.rightsDetail) : undefined;
    const craft = manifest.blocks.craft ? readFileSafe(realBaseDir, manifest.blocks.craft) : undefined;

    // core contains exactly one {{category_rules}}
    const coreMatches = coreText.match(/\{\{\s*category_rules\s*\}\}/g);
    if (!coreMatches || coreMatches.length !== 1) {
      return { warning: FIXED_WARNING };
    }
    const coreRest = coreText.replace(/\{\{\s*category_rules\s*\}\}/, '');
    if (coreRest.includes('{{') || coreRest.includes('}}')) {
      return { warning: FIXED_WARNING };
    }

    // No other {{ or }} anywhere
    const textsToCheck: string[] = [
      negativesText,
      outputText,
      ...(outputMultiShot ? [outputMultiShot] : []),
      ...(craft ? [craft] : []),
      manifest.sections.mood,
      manifest.sections.cast,
      manifest.sections.environment,
    ];

    for (const kind of CONCEPT_OPTION_KINDS) {
      for (const opt of manifest.options[kind]) {
        textsToCheck.push(opt.text);
      }
    }

    const modeBlocks: Record<string, ModeBlockSections> = {};
    const modeVariations: Record<string, string> = {};
    const scriptTexts: Record<string, string> = {};
    const patchFiles: Record<string, string> = {};

    for (const mode of manifest.modes) {
      if (mode.block) {
        const blockRaw = readFileSafe(realBaseDir, mode.block);
        textsToCheck.push(blockRaw);
        const sections = parseModeBlock(blockRaw);
        modeBlocks[mode.id] = sections;

        for (const script of mode.scripts) {
          if (!script.file) {
            return { warning: FIXED_WARNING };
          }
          const sText = readFileSafe(realBaseDir, script.file);
          textsToCheck.push(sText);
          scriptTexts[`${mode.id}/${script.id}`] = sText;
          if (script.shotStructure !== 'single' && !manifest.blocks.outputMultiShot) return { warning: 'Concept library missing outputMultiShot for multi-shot script' };
          if (script.presetPatches) return { warning: 'Preset patches are only valid on preset modes' };
          if (script.locations === 2 && mode.scenes.length < 2) return { warning: 'A two-location script requires at least two scenes' };
        }
      } else if (mode.preset) {
        if (!mode.preset.variation) {
          return { warning: FIXED_WARNING };
        }
        const varText = readFileSafe(realBaseDir, mode.preset.variation);
        textsToCheck.push(varText);
        modeVariations[mode.id] = varText;

        for (const script of mode.scripts) {
          if (script.file) {
            const sText = readFileSafe(realBaseDir, script.file);
            textsToCheck.push(sText);
            scriptTexts[`${mode.id}/${script.id}`] = sText;
          }
          if (script.shotStructure !== 'single' && !manifest.blocks.outputMultiShot) return { warning: 'Concept library missing outputMultiShot for multi-shot script' };
          if (script.presetPatches) for (const patch of script.presetPatches) if (patch.op === 'replaceToEnd') patchFiles[patch.file] = readFileSafe(realBaseDir, patch.file);
          if (script.locations === 2 && mode.scenes.length < 2) return { warning: 'A two-location script requires at least two scenes' };
        }
      } else {
        return { warning: FIXED_WARNING };
      }

      // Check mode compatibility: every mode has at least one combination that satisfies compatibility
      if (!hasCompatibleCombination(mode, manifest)) {
        return { warning: FIXED_WARNING };
      }
    }

    for (const t of textsToCheck) {
      if (t.includes('{{') || t.includes('}}')) {
        return { warning: FIXED_WARNING };
      }
    }

    return {
      library: {
        manifest,
        texts: {
          core: coreText,
          negatives: negativesText,
          output: outputText,
          ...(outputMultiShot ? { outputMultiShot } : {}),
          ...(rights ? { rights } : {}),
          ...(rightsDetail ? { rightsDetail } : {}),
          ...(craft ? { craft } : {}),
        },
        modeBlocks,
        modeVariations,
        scriptTexts,
        patchFiles,
        getScriptText(modeId: string, scriptId: string): string | undefined {
          return scriptTexts[`${modeId}/${scriptId}`];
        },
      },
    };
  } catch {
    return { warning: FIXED_WARNING };
  }
}
