import type { CreativePlan } from '@shared/concepts';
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
    const cleanPresetBody = presetBody ? presetBody.replace(/\r?\n?\{\{\s*category_rules\s*\}\}/g, '').trim() : null;
    const variationText = lib.modeVariations[plan.modeId] ?? null;
    const parts = [
      cleanPresetBody,
      variationText,
      castOpt?.text ?? null,
      sceneOpt?.text ?? null,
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
    const envTexts = [sceneOpt?.text, lightingOpt?.text]
      .filter((t): t is string => Boolean(t && t.trim().length > 0))
      .map((t) => t.trim());
    if (envTexts.length > 0) {
      environmentSection = `${manifest.sections.environment}\n\n${envTexts.join('\n\n')}`;
    }
  }

  const scriptText = lib.getScriptText(plan.modeId, plan.scriptId) ?? '';
  const negativesAndAvoid = `${lib.texts.negatives}\n\n${modeBlock?.avoid ?? ''}`;
  const output = lib.texts.output;

  const parts = [
    opening,
    core,
    rules,
    moodSection,
    castSection,
    environmentSection,
    scriptText,
    negativesAndAvoid,
    output,
  ];

  return parts
    .filter((p): p is string => p !== null && p !== undefined && p.trim().length > 0)
    .map((p) => p.trim())
    .join('\n\n');
}
