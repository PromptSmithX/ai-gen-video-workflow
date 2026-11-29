import { SHOT_COUNTS, type ConceptDescription, type CreativePlan, type CreativePlanLabels } from '@shared/concepts';
import type { LoadedConceptLibrary } from './library';

/**
 * Returns human-readable labels and a chip summary for a creative plan.
 * An unknown id falls back to the raw id.
 */
export function describePlan(lib: LoadedConceptLibrary, plan: CreativePlan): ConceptDescription {
  const { manifest } = lib;
  const mode = manifest.modes.find((m) => m.id === plan.modeId);
  const script = mode?.scripts.find((s) => s.id === plan.scriptId);

  const sceneOpt = plan.sceneId ? manifest.options.scenes.find((o) => o.id === plan.sceneId) : undefined;
  const castOpt = plan.castId ? manifest.options.casts.find((o) => o.id === plan.castId) : undefined;
  const lightingOpt = plan.lightingId
    ? manifest.options.lighting.find((o) => o.id === plan.lightingId)
    : undefined;
  const moodOpt = plan.moodId ? manifest.options.moods.find((o) => o.id === plan.moodId) : undefined;
  const extraScenes = (plan.extraLocations ?? []).map((x) => manifest.options.scenes.find((o) => o.id === x.sceneId)?.label ?? x.sceneId);

  const labels: CreativePlanLabels = {
    mode: mode?.label ?? plan.modeId,
    script: script?.label ?? plan.scriptId,
    scene: plan.sceneId ? (sceneOpt?.label ?? plan.sceneId) : null,
    cast: plan.castId ? (castOpt?.label ?? plan.castId) : null,
    lighting: plan.lightingId ? (lightingOpt?.label ?? plan.lightingId) : null,
    mood: plan.moodId ? (moodOpt?.label ?? plan.moodId) : null,
    shots: SHOT_COUNTS[plan.shotStructure] === 1 ? '1 shot' : `${SHOT_COUNTS[plan.shotStructure]} shots`,
    extraScenes,
  };

  const sceneSummary = labels.scene && extraScenes.length ? `${labels.scene} → ${extraScenes[0]}` : labels.scene;
  const summary = [labels.mode, labels.shots === '1 shot' ? null : labels.shots, sceneSummary, labels.cast, labels.lighting]
    .filter((s): s is string => Boolean(s && s.length > 0))
    .join(' · ');

  return {
    summary,
    labels,
  };
}
