import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PodError } from '@shared/errors';
import {
  CONCEPT_TEMPLATE_ID,
  CONCEPT_TEMPLATES,
  isConceptTemplateId,
  ConceptWeightsSchema,
  type ConceptDescription,
  type ConceptModeSummary,
  type ConceptWeights,
  type CreativePlan,
  isMontagePlan,
  montageClipPlan,
} from '@shared/concepts';
import {
  CALENDAR_AI_TEMPLATE_ID,
  CALENDAR_TWO_CLIP_TEMPLATE_ID,
  joinMontagePrompt,
  type PromptTemplate,
  type PromptTemplateSummary,
  type RenderedPrompt,
} from '@shared/prompt';
import type { PromptService, RenderArgs } from '@shared/services';
import {
  checkConceptPlan,
  composeConceptBody,
  createRng,
  describePlan,
  loadConceptLibrary,
  nextSeed,
  planConcept,
  randomSeed,
  validatePlanStructure,
  applyPresetPatches,
  type LoadedConceptLibrary,
} from './concepts';
import { splitMontagePrompt } from '@shared/prompt';
import { parseFrontmatter, serializeFrontmatter } from './frontmatter';
import { validatePrompt } from './quality';
import { renderPrompt } from './renderer';

export interface CreatePromptServiceOptions {
  builtinDir: string;
  adminDir: string;
  companyMasterPath?: string | null;
  conceptLibraryDir?: string | null;
  conceptLibraryDirs?: Record<string, string | null>;
  conceptHistory?: (templateId: string) => CreativePlan[];
  /** Desktop apparel videos always plan exactly three independently generated shots. */
  requiredMontageClips?: 3;
}

export interface PromptServiceInstance extends PromptService {
  readonly companyFileWarning?: string | null;
  readonly hasCompanyWarning: boolean;
  readonly conceptLibraryWarning: string | null;
  readonly conceptLibraryWarnings: Record<string, string>;
}

type StoredTemplate = PromptTemplate;

function loadDefaultSelections(adminDir: string): Record<string, string> {
  const defaultPath = path.join(adminDir, 'default.json');
  try {
    if (fs.existsSync(defaultPath)) {
      const raw = fs.readFileSync(defaultPath, 'utf8');
      const parsed = JSON.parse(raw);
      if (typeof parsed === 'object' && parsed !== null) {
        return parsed as Record<string, string>;
      }
    }
  } catch {
    // Ignore unreadable or corrupt default.json
  }
  return {};
}

function persistDefaultSelection(adminDir: string, id: string, version: string): void {
  fs.mkdirSync(adminDir, { recursive: true });
  const defaultPath = path.join(adminDir, 'default.json');
  const defaults = loadDefaultSelections(adminDir);
  defaults[id] = version;
  fs.writeFileSync(defaultPath, JSON.stringify(defaults, null, 2), 'utf8');
}

function generateOverviewBody(manifest: LoadedConceptLibrary['manifest'], weights: ConceptWeights | null, share?: number | null): string {
  const lines: string[] = [manifest.title, manifest.version, `Multi-shot share: ${share ?? manifest.shotMix?.multiShotShare ?? 0}%`];
  if (manifest.montage) {
    lines.push(`Montage source seconds: ${manifest.montage.sourceSeconds}`);
    lines.push(`Montage default window: ${manifest.montage.defaultWindow.from}-${manifest.montage.defaultWindow.to}`);
    for (const recipe of manifest.montage.recipes) {
      lines.push(`Montage recipe ${recipe.id} · ${recipe.label} · weight: ${recipe.weight}`);
      recipe.clips.forEach((slot, index) => lines.push(`  clip ${index + 1}: ${slot.modes.join(', ')}`));
    }
  }

  for (const mode of manifest.modes) {
    const effectiveWeight = weights?.[mode.id] ?? mode.weight;
    const single = mode.scripts.filter((s) => s.shotStructure === 'single').length;
    const multi = mode.scripts.length - single;
    const desc = mode.preset ? `preset ${mode.preset.templateId}` : `${mode.scripts.length} scripts (single: ${single}, multi: ${multi})`;
    lines.push(`${mode.label} · weight: ${effectiveWeight} · risk: ${mode.risk} · ${desc}`);
  }

  lines.push('Edit the library files, not this text.');
  return lines.join('\n');
}

/**
 * Creates the PromptService manager for loading, rendering, versioning,
 * and validating prompt templates.
 */
export function createPromptService(opts: CreatePromptServiceOptions): PromptServiceInstance {
  const { builtinDir, adminDir, companyMasterPath, conceptLibraryDir, conceptLibraryDirs, conceptHistory } = opts;
  const templates: StoredTemplate[] = [];
  let companyFileWarning: string | null = null;
  let conceptLibraryWarning: string | null = null;
  const conceptLibraryWarnings: Record<string, string> = {};
  const libraries = new Map<string, LoadedConceptLibrary>();
  const conceptWeightsByTemplate = new Map<string, ConceptWeights | null>();
  const conceptMultiShotShareByTemplate = new Map<string, number | null>();
  let activeTemplateId = CONCEPT_TEMPLATE_ID;
  let loadedLib: LoadedConceptLibrary | null = null;
  let conceptWeights: ConceptWeights | null = null;
  let conceptMultiShotShare: number | null = null;
  const activate = (templateId: string): LoadedConceptLibrary | null => {
    activeTemplateId = templateId;
    loadedLib = libraries.get(templateId) ?? null;
    conceptWeights = conceptWeightsByTemplate.get(templateId) ?? null;
    conceptMultiShotShare = conceptMultiShotShareByTemplate.get(templateId) ?? null;
    return loadedLib;
  };
  const patchAvailability = new Map<string, boolean>();

  // 1. Load built-in templates from <builtinDir>/master/*.md or <builtinDir>/*.md
  const masterDir = path.join(builtinDir, 'master');
  const dirToScan = fs.existsSync(masterDir) ? masterDir : builtinDir;

  if (fs.existsSync(dirToScan)) {
    const files = fs.readdirSync(dirToScan);
    for (const file of files) {
      if (!file.endsWith('.md')) {
        continue;
      }
      const fullPath = path.join(dirToScan, file);
      try {
        const content = fs.readFileSync(fullPath, 'utf8');
        const defaultVersion = file.replace(/\.md$/, '').split('-').pop() ?? 'v1';
        const parsed = parseFrontmatter(content, {
          defaultId: 'product-review',
          defaultVersion,
          defaultPlaceholder: true,
        });

        templates.push({
          id: parsed.metadata.id,
          version: parsed.metadata.version,
          title: parsed.metadata.title,
          // Builtins are placeholders unless their frontmatter explicitly says `placeholder: false`.
          isPlaceholder: parsed.metadata.placeholder,
          source: 'builtin',
          isDefault: parsed.metadata.default,
          createdAt: parsed.metadata.createdAt,
          note: parsed.metadata.note,
          body: parsed.body,
        });
      } catch {
        // Skip unparseable builtin files
      }
    }
  }

  // 2. Load company master if specified
  let companyLoaded = false;
  if (companyMasterPath && companyMasterPath.trim() !== '') {
    try {
      if (fs.existsSync(companyMasterPath)) {
        const content = fs.readFileSync(companyMasterPath, 'utf8');
        const hash = createHash('sha256').update(content).digest('hex').slice(0, 8);
        const parsed = parseFrontmatter(content, {
          defaultId: 'product-review',
          defaultVersion: `company-${hash}`,
          defaultPlaceholder: false,
        });

        const targetId = parsed.metadata.id || 'product-review';
        let targetVersion = parsed.metadata.version || `company-${hash}`;

        // Ensure (id, version) is unique across sources; suffix with -company on collision
        if (templates.some((t) => t.id === targetId && t.version === targetVersion)) {
          targetVersion = `${targetVersion}-company`;
        }

        templates.push({
          id: targetId,
          version: targetVersion,
          title: parsed.metadata.title || 'Company Product Review',
          isPlaceholder: false,
          source: 'company',
          isDefault: true,
          createdAt: parsed.metadata.createdAt,
          note: parsed.metadata.note,
          body: parsed.body,
        });
        companyLoaded = true;
      } else {
        // Safe fixed string (no path, no sensitive info)
        companyFileWarning = 'Company Prompt Master file not found';
      }
    } catch {
      // Safe fixed string (no raw error message, no sensitive info)
      companyFileWarning = 'Company Prompt Master file could not be read';
    }
  }

  // 3. Load admin templates from <adminDir>/<id>/*.md
  if (fs.existsSync(adminDir)) {
    try {
      const entries = fs.readdirSync(adminDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) {
          continue;
        }
        const templateId = entry.name;
        const subDir = path.join(adminDir, templateId);
        const mdFiles = fs.readdirSync(subDir);
        for (const mdFile of mdFiles) {
          if (!mdFile.endsWith('.md')) {
            continue;
          }
          const fullPath = path.join(subDir, mdFile);
          try {
            const content = fs.readFileSync(fullPath, 'utf8');
            const defaultVer = mdFile.replace(/\.md$/, '');
            const parsed = parseFrontmatter(content, {
              defaultId: templateId,
              defaultVersion: defaultVer,
              defaultPlaceholder: false,
            });

            let adminVersion = parsed.metadata.version;
            if (templates.some((t) => t.id === parsed.metadata.id && t.version === adminVersion)) {
              adminVersion = `${adminVersion}-admin`;
            }

            templates.push({
              id: parsed.metadata.id,
              version: adminVersion,
              title: parsed.metadata.title,
              isPlaceholder: false,
              source: 'admin',
              isDefault: false,
              createdAt: parsed.metadata.createdAt,
              note: parsed.metadata.note,
              body: parsed.body,
            });
          } catch {
            // Skip unparseable admin file
          }
        }
      }
    } catch {
      // Admin dir scan failure
    }
  }

  // 4. Resolve default versions
  const defaultSelections = loadDefaultSelections(adminDir);
  const templateIds = Array.from(new Set(templates.map((t) => t.id)));

  for (const id of templateIds) {
    const matching = templates.filter((t) => t.id === id);
    const persistedDefaultVer = defaultSelections[id];

    if (persistedDefaultVer && matching.some((t) => t.version === persistedDefaultVer)) {
      for (const t of matching) {
        t.isDefault = t.version === persistedDefaultVer;
      }
    } else if (companyLoaded && matching.some((t) => t.source === 'company')) {
      // Company template wins as default
      for (const t of matching) {
        t.isDefault = t.source === 'company';
      }
    } else if (id === 'calendar-review') {
      // Only for calendar-review without a persisted admin default:
      // isDefault only if explicitly marked in frontmatter (builtin v1 has default: false -> not default)
      const explicitDefault = matching.find((t) => t.isDefault);
      for (const t of matching) {
        t.isDefault = explicitDefault ? t.version === explicitDefault.version : false;
      }
    } else {
      // Pick builtin template marked default, or v2, or latest version
      const explicitDefault = matching.find((t) => t.isDefault);
      const v2Default = matching.find((t) => t.version === 'v2');
      const targetDefault = explicitDefault ?? v2Default ?? matching[matching.length - 1];

      for (const t of matching) {
        t.isDefault = targetDefault ? t.version === targetDefault.version : false;
      }
    }
  }

  // 5. Load each registered concept library independently.
  for (const definition of CONCEPT_TEMPLATES) {
    const explicit = definition.id === CONCEPT_TEMPLATE_ID ? conceptLibraryDirs?.[definition.id] ?? conceptLibraryDir : conceptLibraryDirs?.[definition.id];
    let result: ReturnType<typeof loadConceptLibrary> | null = null;
    if (explicit !== undefined) {
      if (explicit !== null) result = loadConceptLibrary(explicit, definition.id);
    } else {
      const companyDir = path.join(builtinDir, 'company', 'concepts', definition.dir);
      const placeholderDir = path.join(builtinDir, 'concepts', definition.dir);
      if (fs.existsSync(path.join(companyDir, 'library.json'))) result = loadConceptLibrary(companyDir, definition.id);
      else if (fs.existsSync(path.join(placeholderDir, 'library.json'))) result = loadConceptLibrary(placeholderDir, definition.id);
    }
    if (result && 'library' in result) libraries.set(definition.id, result.library);
    else if (result && 'warning' in result) {
      conceptLibraryWarnings[definition.id] = result.warning;
      if (definition.id === CONCEPT_TEMPLATE_ID) conceptLibraryWarning = result.warning;
    }
  }
  activate(CONCEPT_TEMPLATE_ID);

  for (const definition of CONCEPT_TEMPLATES) {
    const library = libraries.get(definition.id);
    if (library && opts.requiredMontageClips && !library.manifest.montage) {
      const modes = library.manifest.modes.filter((mode) => mode.scripts.some((script) => script.shotStructure === 'single')).map((mode) => mode.id);
      library.manifest.montage = {
        sourceSeconds: 10,
        defaultWindow: { from: 6.667, to: 10 },
        recipes: [{ id: definition.id === CONCEPT_TEMPLATE_ID ? 'three-shot-apparel' : `three-shot-${definition.dir}`, label: `Three-shot ${definition.label.toLowerCase()} video`, weight: 1, clips: Array.from({ length: 3 }, () => ({ modes: [...modes] })) }],
      };
    }
  }

  function isModeAvailable(modeId: string): boolean {
    if (!loadedLib) return false;
    const mode = loadedLib.manifest.modes.find((m) => m.id === modeId);
    if (!mode) return false;
    if (mode.preset) {
      return templates.some((t) => t.id === mode.preset!.templateId) && mode.scripts.some((s) => isScriptAvailable(modeId, s.id));
    }
    return mode.scripts.some((s) => isScriptAvailable(modeId, s.id));
  }

  function isScriptAvailable(modeId: string, scriptId: string): boolean {
    if (!loadedLib) return false;
    const mode = loadedLib.manifest.modes.find((m) => m.id === modeId);
    const script = mode?.scripts.find((s) => s.id === scriptId);
    if (!mode || !script) return false;
    if (!mode.preset || !script.presetPatches) return true;
    const body = getPresetBody(modeId);
    const key = `${modeId}/${scriptId}/${body ?? ''}`;
    if (patchAvailability.has(key)) return patchAvailability.get(key)!;
    const result = body ? applyPresetPatches(body, script.presetPatches, (file) => loadedLib!.patchFiles?.[file] ?? '') : { error: 'missing preset' };
    const ok = 'text' in result;
    patchAvailability.set(key, ok);
    if (!ok && conceptLibraryWarning === null) conceptLibraryWarning = 'A multi-shot script was disabled because its preset text changed';
    return ok;
  }

  function evaluatePatchAvailability(): void {
    if (!loadedLib) return;
    for (const mode of loadedLib.manifest.modes) {
      if (!mode.preset) continue;
      for (const script of mode.scripts) isScriptAvailable(mode.id, script.id);
    }
  }

  const planInputs = (extra: Record<string, unknown> = {}) => ({
    multiShotShare: conceptMultiShotShare,
    requiredClipCount: opts.requiredMontageClips,
    isScriptAvailable,
    ...extra,
  });

  function getPresetBody(modeId: string): string | null {
    if (!loadedLib) return null;
    const mode = loadedLib.manifest.modes.find((m) => m.id === modeId);
    if (!mode?.preset) return null;
    try {
      const target =
        templates.find((t) => t.id === mode.preset!.templateId && t.isDefault) ??
        templates.find((t) => t.id === mode.preset!.templateId);
      return target?.body ?? null;
    } catch {
      return null;
    }
  }

  // Helper to load category snippet with path traversal defense
  function loadCategorySnippet(group: string): string | undefined {
    const safeGroupPattern = /^[a-z0-9-]{1,64}$/;
    const normalizedGroup = group.toLowerCase().replace(/\.md$/, '');
    const isValid = safeGroupPattern.test(normalizedGroup);

    const candidates: string[] = [];
    if (isValid) {
      candidates.push(
        path.join(builtinDir, 'categories', `${normalizedGroup}.md`),
        path.join(builtinDir, 'categories', 'other.md'),
      );
    } else {
      // Invalid group name (e.g. traversal attempt like '../../secret') -> immediately fall back to other.md
      candidates.push(path.join(builtinDir, 'categories', 'other.md'));
    }

    for (const cand of candidates) {
      if (fs.existsSync(cand)) {
        try {
          return fs.readFileSync(cand, 'utf8');
        } catch {
          // Ignore
        }
      }
    }
    return undefined;
  }

  evaluatePatchAvailability();

  const renderConceptPlan = (args: RenderArgs, plan: CreativePlan): RenderedPrompt => {
    if (!isMontagePlan(plan)) {
      const body = composeConceptBody(loadedLib!, plan, getPresetBody(plan.modeId));
      const rendered = renderPrompt({
        templateId: activeTemplateId,
        templateVersion: loadedLib!.manifest.version,
        templateBody: body,
        isPlaceholder: loadedLib!.manifest.placeholder,
        variables: args.variables,
        categorySnippet: loadCategorySnippet(args.categoryGroup),
        maxChars: args.maxChars,
        supportsDuration: args.supportsDuration,
        supportsAspectRatio: args.supportsAspectRatio,
      });
      const checks = checkConceptPlan(loadedLib!, plan, { text: rendered.text, maxChars: args.maxChars, quality: rendered.quality, isModeAvailable, isScriptAvailable });
      return { ...rendered, concept: { plan, ...describePlan(loadedLib!, plan), checks } };
    }
    const clips = plan.montage!.clips.map((_, index) => {
      const clipPlan = montageClipPlan(plan, index);
      const body = composeConceptBody(loadedLib!, clipPlan, getPresetBody(clipPlan.modeId));
      return renderPrompt({
        templateId: activeTemplateId,
        templateVersion: loadedLib!.manifest.version,
        templateBody: body,
        isPlaceholder: loadedLib!.manifest.placeholder,
        variables: args.variables,
        categorySnippet: loadCategorySnippet(args.categoryGroup),
        maxChars: args.maxChars,
        supportsDuration: args.supportsDuration,
        supportsAspectRatio: args.supportsAspectRatio,
      });
    });
    const text = joinMontagePrompt(clips.map((clip) => clip.text));
    const qualityChecks = clips[0]?.quality.checks.map((check) => ({
      ...check,
      passed: clips.every((clip) => clip.quality.checks.find((item) => item.rule === check.rule)?.passed ?? false),
    })) ?? [];
    const quality = { passed: clips.every((clip) => clip.quality.passed), checks: qualityChecks };
    const checks = checkConceptPlan(loadedLib!, plan, {
      text,
      maxChars: args.maxChars,
      quality,
      isModeAvailable,
      isScriptAvailable,
    });
    const errors = clips.flatMap((clip, index) => clip.errors.map((error) => `${error} (clip ${index + 1}/${clips.length})`));
    if (!checks.passed) {
      const failedIds = checks.checks.filter((check) => !check.passed).map((check) => check.id).join(', ');
      errors.push(`CONCEPT_CHECK_FAILED: ${failedIds}`);
    }
    return {
      text,
      chars: Math.max(...clips.map((clip) => clip.chars)),
      maxChars: args.maxChars,
      templateId: activeTemplateId,
      templateVersion: loadedLib!.manifest.version,
      isPlaceholder: loadedLib!.manifest.placeholder,
      quality,
      errors,
      concept: { plan, ...describePlan(loadedLib!, plan), checks, clipChars: clips.map((clip) => clip.chars) },
    };
  };

  return {
    get companyFileWarning() {
      return companyFileWarning;
    },
    get hasCompanyWarning() {
      return companyFileWarning !== null;
    },
    get conceptLibraryWarning() {
      return conceptLibraryWarning;
    },
    get conceptLibraryWarnings() {
      return { ...conceptLibraryWarnings };
    },

    listTemplates(): PromptTemplateSummary[] {
      const previousTemplateId = activeTemplateId;
      // Return summaries sorted by id, then by version
      const list: PromptTemplateSummary[] = templates
        .map((t) => ({
          id: t.id,
          version: t.version,
          title: t.title,
          isPlaceholder: t.isPlaceholder,
          source: t.source,
          isDefault: t.isDefault,
          createdAt: t.createdAt,
          note: t.note,
        }))
        .sort((a, b) => {
          if (a.id !== b.id) {
            return a.id.localeCompare(b.id);
          }
          return a.version.localeCompare(b.version, undefined, { numeric: true });
        });

      for (const definition of CONCEPT_TEMPLATES) {
        activate(definition.id);
        if (!loadedLib) continue;
        const conceptModes: ConceptModeSummary[] = loadedLib.manifest.modes.map((mode) => ({
          id: mode.id,
          label: mode.label,
          risk: mode.risk,
          defaultWeight: mode.weight,
          weight: conceptWeights?.[mode.id] ?? mode.weight,
          available: isModeAvailable(mode.id),
        }));

        list.push({
          id: definition.id,
          version: loadedLib.manifest.version,
          title: loadedLib.manifest.title,
          isPlaceholder: loadedLib.manifest.placeholder,
          source: loadedLib.manifest.placeholder ? 'builtin' : 'company',
          isDefault: true,
          createdAt: null,
          note: loadedLib.manifest.note ?? null,
          conceptModes,
          conceptShotMix: {
            defaultShare: opts.requiredMontageClips ? 100 : loadedLib.manifest.shotMix?.multiShotShare ?? 0,
            share: opts.requiredMontageClips ? 100 : conceptMultiShotShare ?? loadedLib.manifest.shotMix?.multiShotShare ?? 0,
            montage: Boolean(loadedLib.manifest.montage),
            ...(opts.requiredMontageClips ? { requiredClips: opts.requiredMontageClips } : {}),
          },
        });
      }

      activate(previousTemplateId);
      return list;
    },

    getTemplate(id: string, version?: string): PromptTemplate {
      const previousTemplateId = activeTemplateId;
      if (isConceptTemplateId(id)) {
        activate(id);
        if (!loadedLib) {
          throw new PodError('TEMPLATE_NOT_FOUND', `Template "${id}" was not found`);
        }
        if (version && version !== loadedLib.manifest.version) {
          throw new PodError(
            'TEMPLATE_NOT_FOUND',
            `Template "${id}" (version: ${version}) was not found`,
          );
        }
        const result: PromptTemplate = {
          id,
          version: loadedLib.manifest.version,
          title: loadedLib.manifest.title,
          isPlaceholder: loadedLib.manifest.placeholder,
          source: loadedLib.manifest.placeholder ? 'builtin' : 'company',
          isDefault: true,
          createdAt: null,
          note: loadedLib.manifest.note ?? null,
          body: generateOverviewBody(loadedLib.manifest, conceptWeights, opts.requiredMontageClips ? 100 : conceptMultiShotShare),
        };
        activate(previousTemplateId);
        return result;
      }

      let target: StoredTemplate | undefined;
      if (version) {
        target = templates.find((t) => t.id === id && t.version === version);
      } else {
        // Resolve to admin/company version if one exists, otherwise builtin v1 / default
        target =
          templates.find((t) => t.id === id && t.isDefault) ??
          templates.filter((t) => t.id === id && (t.source === 'admin' || t.source === 'company')).pop() ??
          templates.find((t) => t.id === id);
      }

      if (!target) {
        throw new PodError('TEMPLATE_NOT_FOUND', `Template "${id}" (version: ${version ?? 'default'}) was not found`);
      }

      return {
        id: target.id,
        version: target.version,
        title: target.title,
        isPlaceholder: target.isPlaceholder,
        source: target.source,
        isDefault: target.isDefault,
        createdAt: target.createdAt,
        note: target.note,
        body: target.body,
      };
    },

    render(args: RenderArgs): RenderedPrompt {
      if (isConceptTemplateId(args.templateId)) {
        activate(args.templateId);
        // 1. With no library, return errors: ['Concept library is not loaded'] and text: ''.
        if (!loadedLib) {
          return {
            text: '',
            chars: 0,
            maxChars: args.maxChars,
            templateId: activeTemplateId,
            templateVersion: args.templateVersion ?? 'unknown',
            isPlaceholder: true,
            quality: { passed: false, checks: [] },
            errors: ['Concept library is not loaded'],
          };
        }

        // 2. When args.concept.plan is given, run validatePlanStructure.
        // If any check fails, return text: '', errors: ['Concept plan is no longer valid — refresh the preview'],
        // and concept with those checks. Never re-plan a supplied plan.
        if (args.concept?.plan) {
          const plan = args.concept.plan;
          if (plan.libraryId !== args.templateId) {
            return {
              text: '', chars: 0, maxChars: args.maxChars,
              templateId: args.templateId, templateVersion: args.templateVersion ?? 'unknown',
              isPlaceholder: true, quality: { passed: false, checks: [] },
              errors: ['CONCEPT_PLAN_LIBRARY_MISMATCH'],
            };
          }
          activate(plan.libraryId);
          const structureChecks = validatePlanStructure(loadedLib, plan, isModeAvailable, isScriptAvailable);
          if (opts.requiredMontageClips && plan.montage?.clips.length !== opts.requiredMontageClips) {
            structureChecks.push({ id: 'montage_valid', label: 'Apparel videos require exactly three shots', passed: false });
          }
          if (structureChecks.some((c) => !c.passed)) {
            return {
              text: '',
              chars: 0,
              maxChars: args.maxChars,
              templateId: activeTemplateId,
              templateVersion: loadedLib.manifest.version,
              isPlaceholder: loadedLib.manifest.placeholder,
              quality: { passed: false, checks: [] },
              errors: ['Concept plan is no longer valid — refresh the preview'],
              concept: {
                plan,
                ...describePlan(loadedLib, plan),
                checks: {
                  passed: false,
                  checks: structureChecks,
                },
              },
            };
          }

          if (isMontagePlan(plan)) {
            return renderConceptPlan(args, plan);
          }

          // Plan is supplied and valid: compose and render directly, never re-plan.
          const presetBody = getPresetBody(plan.modeId);
          const body = composeConceptBody(loadedLib, plan, presetBody);
          const categorySnippet = loadCategorySnippet(args.categoryGroup);

          const rendered = renderPrompt({
            templateId: activeTemplateId,
            templateVersion: loadedLib.manifest.version,
            templateBody: body,
            isPlaceholder: loadedLib.manifest.placeholder,
            variables: args.variables,
            categorySnippet,
            maxChars: args.maxChars,
            supportsDuration: args.supportsDuration,
            supportsAspectRatio: args.supportsAspectRatio,
          });

          const checkReport = checkConceptPlan(loadedLib, plan, {
            text: rendered.text,
            maxChars: args.maxChars,
            quality: rendered.quality,
            isModeAvailable,
            isScriptAvailable,
          });

          if (!checkReport.passed) {
            const failedIds = checkReport.checks
              .filter((c) => !c.passed)
              .map((c) => c.id)
              .join(', ');
            rendered.errors.push(`CONCEPT_CHECK_FAILED: ${failedIds}`);
          }

          return {
            ...rendered,
            templateId: activeTemplateId,
            templateVersion: loadedLib.manifest.version,
            isPlaceholder: loadedLib.manifest.placeholder,
            concept: {
              plan,
              ...describePlan(loadedLib, plan),
              checks: checkReport,
            },
          };
        }

        // 3. Otherwise plan with inputs: seed, history, weights, forceModeId
        const seed = args.concept?.seed ?? randomSeed();
        const history = conceptHistory?.(activeTemplateId) ?? [];
        const planResult = planConcept(loadedLib, {
          seed,
          history,
          weights: conceptWeights,
          ...planInputs(),
          forceModeId: args.concept?.forceModeId,
          isModeAvailable,
          isScriptAvailable,
        });

        if ('error' in planResult) {
          return {
            text: '',
            chars: 0,
            maxChars: args.maxChars,
            templateId: activeTemplateId,
            templateVersion: loadedLib.manifest.version,
            isPlaceholder: loadedLib.manifest.placeholder,
            quality: { passed: false, checks: [] },
            errors: [planResult.error],
          };
        }

        let currentPlan = planResult;
        const categorySnippet = loadCategorySnippet(args.categoryGroup);
        let rendered: RenderedPrompt;
        if (isMontagePlan(currentPlan)) {
          rendered = renderConceptPlan(args, currentPlan);
        } else {
          const body = composeConceptBody(loadedLib, currentPlan, getPresetBody(currentPlan.modeId));
          rendered = renderPrompt({
          templateId: activeTemplateId,
          templateVersion: loadedLib.manifest.version,
          templateBody: body,
          isPlaceholder: loadedLib.manifest.placeholder,
          variables: args.variables,
          categorySnippet,
          maxChars: args.maxChars,
          supportsDuration: args.supportsDuration,
          supportsAspectRatio: args.supportsAspectRatio,
          });
        }

        let checkReport = rendered.concept?.checks ?? checkConceptPlan(loadedLib, currentPlan, {
          text: rendered.text,
          maxChars: args.maxChars,
          quality: rendered.quality,
          isModeAvailable,
        });

        // 6. If the plan was planned here (not supplied, not forced) and the checks fail:
        //    re-plan up to 5 times, with seeds from nextSeed(createRng(seed));
        //    then try fixedModeId: 'held-review'; keep the first plan that passes.
        if (!checkReport.passed && args.concept?.forceModeId === undefined) {
          const retryRng = createRng(seed);
          let passed = false;

          for (let attempt = 0; attempt < 5; attempt++) {
            const retrySeed = nextSeed(retryRng);
            const retryPlan = planConcept(loadedLib, {
              seed: retrySeed,
              history,
              weights: conceptWeights,
              ...planInputs(),
              isModeAvailable,
              isScriptAvailable,
            });

            if ('error' in retryPlan) {
              continue;
            }

            const retryRendered = isMontagePlan(retryPlan)
              ? renderConceptPlan(args, retryPlan)
              : renderPrompt({
                  templateId: activeTemplateId,
                  templateVersion: loadedLib.manifest.version,
                  templateBody: composeConceptBody(loadedLib, retryPlan, getPresetBody(retryPlan.modeId)),
                  isPlaceholder: loadedLib.manifest.placeholder,
                  variables: args.variables,
                  categorySnippet,
                  maxChars: args.maxChars,
                  supportsDuration: args.supportsDuration,
                  supportsAspectRatio: args.supportsAspectRatio,
                });
            const retryChecks = retryRendered.concept?.checks ?? checkConceptPlan(loadedLib, retryPlan, {
              text: retryRendered.text,
              maxChars: args.maxChars,
              quality: retryRendered.quality,
              isModeAvailable,
              isScriptAvailable,
            });

            if (retryChecks.passed) {
              currentPlan = retryPlan;
              rendered = retryRendered;
              checkReport = retryChecks;
              passed = true;
              break;
            }
          }

          if (!passed && !opts.requiredMontageClips && isModeAvailable('held-review')) {
            const heldSeed = nextSeed(retryRng);
            const heldPlan = planConcept(loadedLib, {
              seed: heldSeed,
              history,
              weights: conceptWeights,
              ...planInputs(),
              fixedModeId: 'held-review',
              isModeAvailable,
              isScriptAvailable,
            });

            if (!('error' in heldPlan)) {
              const heldRendered = renderPrompt({
                templateId: activeTemplateId,
                templateVersion: loadedLib.manifest.version,
                templateBody: composeConceptBody(loadedLib, heldPlan, getPresetBody(heldPlan.modeId)),
                isPlaceholder: loadedLib.manifest.placeholder,
                variables: args.variables,
                categorySnippet,
                maxChars: args.maxChars,
                supportsDuration: args.supportsDuration,
                supportsAspectRatio: args.supportsAspectRatio,
              });
              const heldChecks = checkConceptPlan(loadedLib, heldPlan, {
                text: heldRendered.text,
                maxChars: args.maxChars,
                quality: heldRendered.quality,
                isModeAvailable,
              });

              if (heldChecks.passed) {
                currentPlan = heldPlan;
                rendered = heldRendered;
                checkReport = heldChecks;
              }
            }
          }
        }

        // 7. When the checks still fail, also append CONCEPT_CHECK_FAILED: <failed ids> to errors.
        if (!checkReport.passed && !rendered.errors.some((error) => error.startsWith('CONCEPT_CHECK_FAILED:'))) {
          const failedIds = checkReport.checks
            .filter((c) => !c.passed)
            .map((c) => c.id)
            .join(', ');
          rendered.errors.push(`CONCEPT_CHECK_FAILED: ${failedIds}`);
        }

        return {
          ...rendered,
          templateId: activeTemplateId,
          templateVersion: loadedLib.manifest.version,
          isPlaceholder: loadedLib.manifest.placeholder,
          concept: {
            plan: currentPlan,
            ...describePlan(loadedLib, currentPlan),
            checks: checkReport,
            ...(rendered.concept?.clipChars ? { clipChars: rendered.concept.clipChars } : {}),
          },
        };
      }

      const template = this.getTemplate(args.templateId, args.templateVersion);
      // The calendar category notes describe the blank-page + compositing flow; the AI-interior template has its own
      // inside-page rules and must not receive "the interior page must be blank".
      const categorySnippet =
        template.id === CALENDAR_AI_TEMPLATE_ID || template.id === CALENDAR_TWO_CLIP_TEMPLATE_ID
          ? undefined
          : loadCategorySnippet(args.categoryGroup);

      return renderPrompt({
        templateId: template.id,
        templateVersion: template.version,
        templateBody: template.body,
        isPlaceholder: template.isPlaceholder,
        variables: args.variables,
        categorySnippet,
        maxChars: args.maxChars,
        supportsDuration: args.supportsDuration,
        supportsAspectRatio: args.supportsAspectRatio,
      });
    },

    validatePrompt(text: string, maxChars: number) {
      return validatePrompt(text, maxChars);
    },
    validateClipPrompts(text: string, clips: number, maxChars: number): RenderedPrompt {
      const parts = splitMontagePrompt(text, clips);
      if (!parts) {
        return {
          text,
          chars: 0,
          maxChars,
          templateId: '',
          templateVersion: 'unknown',
          isPlaceholder: true,
          quality: { passed: false, checks: [] },
          errors: ['Montage prompt must contain every clip marker in order'],
        };
      }
      const rs = parts.map((p) => validatePrompt(p, maxChars));
      const checks = rs[0]?.quality.checks.map((check) => ({
        ...check,
        passed: rs.every((result) => result.quality.checks.find((item) => item.rule === check.rule)?.passed),
      })) ?? [];
      const errors = rs.flatMap((result, index) => result.errors.map((error) => `${error} (clip ${index + 1}/${clips})`));
      return {
        text,
        chars: Math.max(...parts.map((part) => part.length)),
        maxChars,
        templateId: '',
        templateVersion: 'unknown',
        isPlaceholder: true,
        quality: { passed: rs.every((result) => result.quality.passed), checks },
        errors,
      };
    },

    saveTemplateVersion(args: { id: string; title?: string; body: string; note?: string }): PromptTemplateSummary {
      if (isConceptTemplateId(args.id)) {
        activate(args.id);
        throw new PodError(
          'INVALID_STATE',
          'The concept template is edited as library files, not in Admin',
        );
      }

      const matching = templates.filter((t) => t.id === args.id);

      // Determine next version number v<N+1>
      let maxN = 0;
      for (const t of matching) {
        const m = /^v(\d+)$/.exec(t.version);
        if (m && m[1]) {
          const num = parseInt(m[1], 10);
          if (num > maxN) {
            maxN = num;
          }
        }
      }
      let nextVersion = `v${maxN + 1}`;
      while (matching.some((t) => t.version === nextVersion)) {
        maxN++;
        nextVersion = `v${maxN + 1}`;
      }

      const title = args.title ?? (matching[0]?.title ?? args.id);
      const createdAt = new Date().toISOString().split('T')[0] ?? null;

      const serialized = serializeFrontmatter(
        {
          id: args.id,
          version: nextVersion,
          title,
          placeholder: false,
          createdAt,
          note: args.note ?? null,
          default: false,
        },
        args.body,
      );

      const targetDir = path.join(adminDir, args.id);
      fs.mkdirSync(targetDir, { recursive: true });
      const targetPath = path.join(targetDir, `${nextVersion}.md`);

      // Write with wx flag so we never overwrite an existing file
      fs.writeFileSync(targetPath, serialized, { flag: 'wx', encoding: 'utf8' });

      const newTemplate: StoredTemplate = {
        id: args.id,
        version: nextVersion,
        title,
        isPlaceholder: false,
        source: 'admin',
        isDefault: false,
        createdAt,
        note: args.note ?? null,
        body: args.body,
      };

      templates.push(newTemplate);
      evaluatePatchAvailability();

      return {
        id: newTemplate.id,
        version: newTemplate.version,
        title: newTemplate.title,
        isPlaceholder: newTemplate.isPlaceholder,
        source: newTemplate.source,
        isDefault: newTemplate.isDefault,
        createdAt: newTemplate.createdAt,
        note: newTemplate.note,
      };
    },

    setDefault(id: string, version: string): void {
      if (isConceptTemplateId(id)) {
        activate(id);
        if (!loadedLib || version !== loadedLib.manifest.version) {
          throw new PodError(
            'TEMPLATE_NOT_FOUND',
            `Cannot set default: template "${id}" version "${version}" not found`,
          );
        }
        return;
      }

      const target = templates.find((t) => t.id === id && t.version === version);
      if (!target) {
        throw new PodError('TEMPLATE_NOT_FOUND', `Cannot set default: template "${id}" version "${version}" not found`);
      }

      for (const t of templates) {
        if (t.id === id) {
          t.isDefault = t.version === version;
        }
      }

      evaluatePatchAvailability();
      persistDefaultSelection(adminDir, id, version);
    },

    setConceptWeights(weights: ConceptWeights | null, templateId = CONCEPT_TEMPLATE_ID): void {
      if (weights === null) {
        conceptWeightsByTemplate.set(templateId, null);
      } else {
        const parsed = ConceptWeightsSchema.safeParse(weights);
        conceptWeightsByTemplate.set(templateId, parsed.success ? parsed.data : null);
      }
      activate(activeTemplateId);
    },
    setConceptMultiShotShare(share: number | null, templateId = CONCEPT_TEMPLATE_ID): void {
      conceptMultiShotShareByTemplate.set(templateId, share !== null && Number.isInteger(share) && share >= 0 && share <= 100 ? share : null);
      activate(activeTemplateId);
    },

    describeConcept(plan: CreativePlan): ConceptDescription | null {
      const previousTemplateId = activeTemplateId;
      const library = activate(plan.libraryId);
      const result = library ? describePlan(library, plan) : null;
      activate(previousTemplateId);
      return result;
    },
  };
}
