import { isMultiShot, type CreativePlan } from '@shared/concepts';
import { applyPresetPatches } from './patches';
import type { LoadedConceptLibrary } from './library';

/**
 * Composes the body of a concept prompt from a loaded library and creative plan.
 * Returns the un-rendered template body containing {{category_rules}} in core (composed)
 * or no category slot (preset).
 */
export function composeConceptBody(
  lib: LoadedConceptLibrary,
  plan: CreativePlan,
  presetBody: string | null,
): string {
  const { manifest } = lib;
  const mode = manifest.modes.find((m) => m.id === plan.modeId);

  const sceneOpt = plan.sceneId ? manifest.options.scenes.find((o) => o.id === plan.sceneId) : undefined;
  const castOpt = plan.castId ? manifest.options.casts.find((o) => o.id === plan.castId) : undefined;
  const lightingOpt = plan.lightingId
    ? manifest.options.lighting.find((o) => o.id === plan.lightingId)
    : undefined;
  const moodOpt = plan.moodId ? manifest.options.moods.find((o) => o.id === plan.moodId) : undefined;

  // Preset mode
  if (mode?.preset !== undefined) {
    let cleanPresetBody = presetBody ? presetBody.replace(/\r?\n?\{\{\s*category_rules\s*\}\}/g, '').trim() : null;
    const presetScript = mode.scripts.find((s) => s.id === plan.scriptId);
    if (cleanPresetBody && presetScript?.presetPatches) {
      const patched = applyPresetPatches(cleanPresetBody, presetScript.presetPatches, (file) => lib.patchFiles?.[file] ?? '');
      if ('error' in patched) throw new Error(patched.error);
      cleanPresetBody = patched.text;
    }
    const variationText = lib.modeVariations[plan.modeId] ?? null;
    const parts = [
      // Rights first, before the company master, so the statement is the first thing the generator reads.
      lib.texts.rights ?? null,
      cleanPresetBody,
      variationText,
      castOpt?.text ?? null,
      sceneOpt ? (plan.extraLocations?.[0] ? `### LOCATION A\n\n${sceneOpt.text}\n\n### LOCATION B\n\n${manifest.options.scenes.find((s) => s.id === plan.extraLocations![0]!.sceneId)?.text ?? ''}` : sceneOpt.text) : null,
    ];

    return parts
      .filter((p): p is string => p !== null && p !== undefined && p.trim().length > 0)
      .map((p) => p.trim())
      .join('\n\n');
  }

  // Composed mode
  const modeBlock = lib.modeBlocks[plan.modeId];
  const opening = modeBlock?.opening ?? '';
  const core = lib.texts.core;
  const rules = modeBlock?.rules ?? '';

  const moodSection = moodOpt
    ? `${manifest.sections.mood}\n\n${moodOpt.text}`
    : null;

  const castSection = castOpt
    ? `${manifest.sections.cast}\n\n${castOpt.text}`
    : null;

  let environmentSection: string | null = null;
  if (sceneOpt || lightingOpt) {
    const extra = plan.extraLocations?.[0];
    const extraScene = extra ? manifest.options.scenes.find((o) => o.id === extra.sceneId) : undefined;
    const extraLighting = extra?.lightingId ? manifest.options.lighting.find((o) => o.id === extra.lightingId) : undefined;
    if (extraScene) {
      environmentSection = `${manifest.sections.environment}\n\n### LOCATION A\n\n${sceneOpt?.text ?? ''}${lightingOpt ? `\n\n${lightingOpt.text}` : ''}\n\n### LOCATION B\n\n${extraScene.text}${extraLighting ? `\n\n${extraLighting.text}` : ''}`;
    } else {
    const envTexts = [sceneOpt?.text, lightingOpt?.text]
      .filter((t): t is string => Boolean(t && t.trim().length > 0))
      .map((t) => t.trim());
    if (envTexts.length > 0) {
      environmentSection = `${manifest.sections.environment}\n\n${envTexts.join('\n\n')}`;
    }
    }
  }

  const scriptText = lib.getScriptText(plan.modeId, plan.scriptId) ?? '';
  // Lean layout (the library declares `blocks.craft`): what the product and print must be comes straight after the
  // rights statement, hands/physics/look follow the script, and each mode's avoid lines continue the shared list.
  // Without a craft block the original order is kept.
  const lean = lib.texts.craft !== undefined;
  const negativesAndAvoid = lean
    ? `${lib.texts.negatives.trim()}\n${modeBlock?.avoid ?? ''}`
    : `${lib.texts.negatives}\n\n${modeBlock?.avoid ?? ''}`;
  const output = isMultiShot(plan.shotStructure) ? (lib.texts.outputMultiShot ?? lib.texts.output) : lib.texts.output;

  const parts = [
    // Same statement, same position, for every composed mode and every montage clip. A composed prompt has over
    // 12,000 characters to spare, so it also carries the longer detail; the preset path above cannot, because the
    // company Master leaves it barely 250 under the limit.
    lib.texts.rights ?? null,
    lib.texts.rightsDetail ?? null,
    lean ? core : null,
    opening,
    lean ? null : core,
    rules,
    moodSection,
    castSection,
    environmentSection,
    scriptText,
    lean ? lib.texts.craft! : null,
    negativesAndAvoid,
    output,
  ];

  return parts
    .filter((p): p is string => p !== null && p !== undefined && p.trim().length > 0)
    .map((p) => p.trim())
    .join('\n\n');
}
