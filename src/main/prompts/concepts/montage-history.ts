import type { CreativePlan } from '@shared/concepts';

export const MONTAGE_HISTORY_WINDOW = 6;
export const MONTAGE_CANDIDATE_ATTEMPTS = 64;

type ClipIdentity = Pick<CreativePlan, 'modeId' | 'scriptId' | 'sceneId'>;

function clipsOf(plan: CreativePlan): ClipIdentity[] {
  return plan.montage?.clips ?? [plan];
}

/** Cast, lighting, recipe and seed changes do not make a new story. Order does. */
export function montageHistoryKey(plan: CreativePlan): string {
  return JSON.stringify(clipsOf(plan).map((clip) => [clip.modeId, clip.scriptId, clip.sceneId]));
}

export function montageRepeatScore(candidate: CreativePlan, history: CreativePlan[]): number {
  const clips = clipsOf(candidate);
  const scenes = new Set(clips.map((clip) => clip.sceneId).filter((id) => id !== null));
  return history.slice(0, MONTAGE_HISTORY_WINDOW).reduce((total, previous, index) => {
    const oldClips = clipsOf(previous);
    let score = clips.length === oldClips.length && clips.every((clip, i) => clip.modeId === oldClips[i]!.modeId) ? 30 : 0;
    clips.forEach((clip, i) => {
      const old = oldClips[i];
      if (old && clip.modeId === old.modeId && clip.scriptId === old.scriptId) {
        score += 3;
        if (clip.sceneId === old.sceneId) score += 8;
      }
    });
    const oldScenes = new Set(oldClips.map((clip) => clip.sceneId).filter((id) => id !== null));
    for (const scene of scenes) if (oldScenes.has(scene)) score += 2;
    return total + score * (MONTAGE_HISTORY_WINDOW - index);
  }, 0);
}

/** Bounded sampling may exhaust a small library. Relax the oldest reservation first. */
export function selectMontageCandidate(candidates: CreativePlan[], history: CreativePlan[]): CreativePlan | null {
  const recent = history.slice(0, MONTAGE_HISTORY_WINDOW);
  const ranked = candidates.map((plan) => ({ plan, key: montageHistoryKey(plan), score: montageRepeatScore(plan, recent) }));
  for (let count = recent.length; count >= 0; count--) {
    const blocked = new Set(recent.slice(0, count).map(montageHistoryKey));
    let best: (typeof ranked)[number] | undefined;
    for (const candidate of ranked) {
      if (!blocked.has(candidate.key) && (!best || candidate.score < best.score)) best = candidate;
    }
    if (best) return best.plan;
  }
  return null;
}
