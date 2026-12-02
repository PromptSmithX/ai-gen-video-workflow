import { describe, expect, it } from 'vitest';
import type { CreativePlan } from '@shared/concepts';
import { montageHistoryKey, montageRepeatScore, selectMontageCandidate } from './montage-history';

function plan(suffix = 'a'): CreativePlan {
  const clips = ['held-review', 'detail-tour', 'try-on'].map((modeId, i) => ({
    modeId, scriptId: `action-${i}`, sceneId: `room-${suffix}-${i}`, castId: 'woman',
    lightingId: 'window', moodId: null, window: { from: 3, to: 6.333 },
  }));
  return {
    libraryId: 'tshirt-concepts', libraryVersion: 'test', seed: 1,
    ...clips[0]!, shotStructure: 'three-shot', forcedMode: false,
    montage: { recipeId: 'story', clips },
  };
}

describe('montage history selection', () => {
  it('identifies every shot in order, ignoring cast, lighting, recipe, version and seed', () => {
    const original = plan();
    const cosmeticChange = structuredClone(original);
    cosmeticChange.seed = 99;
    cosmeticChange.libraryVersion = 'new-version';
    cosmeticChange.montage!.recipeId = 'another-recipe';
    for (const clip of cosmeticChange.montage!.clips) {
      clip.castId = 'man';
      clip.lightingId = 'lamp';
      clip.moodId = 'happy';
    }
    expect(montageHistoryKey(cosmeticChange)).toBe(montageHistoryKey(original));
    for (const index of [1, 2]) {
      const changed = structuredClone(original);
      changed.montage!.clips[index]!.scriptId = 'different-action';
      expect(montageHistoryKey(changed)).not.toBe(montageHistoryKey(original));
    }
    const reordered = structuredClone(original);
    reordered.montage!.clips.reverse();
    expect(montageHistoryKey(reordered)).not.toBe(montageHistoryKey(original));
  });

  it('rejects exact recent stories even when the actor and lighting change', () => {
    const recent = plan();
    const sameStory = structuredClone(recent);
    sameStory.montage!.clips[1]!.castId = 'man';
    sameStory.montage!.clips[2]!.lightingId = 'lamp';
    const newStory = plan('new');
    expect(selectMontageCandidate([sameStory, newStory], [recent])).toBe(newStory);
  });

  it('counts six whole jobs, not six clips, and ignores the seventh job', () => {
    const history = Array.from({ length: 7 }, (_, i) => plan(String(i)));
    expect(selectMontageCandidate([history[5]!, history[6]!], history)).toBe(history[6]);
  });

  it('prefers a different mode sequence and scene set over small cosmetic variations', () => {
    const previous = plan();
    const sameSequence = plan('new');
    const changedSequence = plan('new');
    changedSequence.montage!.clips.reverse();
    expect(montageRepeatScore(changedSequence, [previous])).toBeLessThan(montageRepeatScore(sameSequence, [previous]));
    expect(selectMontageCandidate([sameSequence, changedSequence], [previous])).toBe(changedSequence);
  });

  it('recognizes reused backgrounds even when they move to another slot', () => {
    const previous = plan();
    const reused = structuredClone(previous);
    reused.montage!.clips.reverse();
    const fresh = plan('new');
    fresh.montage!.clips.reverse();
    expect(montageRepeatScore(fresh, [previous])).toBeLessThan(montageRepeatScore(reused, [previous]));
  });

  it('weights recent usage more heavily and relaxes the oldest blocked job first', () => {
    const latest = plan('latest');
    const oldest = plan('oldest');
    expect(montageRepeatScore(latest, [latest, oldest])).toBeGreaterThan(montageRepeatScore(oldest, [latest, oldest]));
    expect(selectMontageCandidate([latest, oldest], [latest, oldest])).toBe(oldest);
    expect(selectMontageCandidate([latest], [latest])).toBe(latest);
  });

  it('keeps deterministic tie order, handles single-shot history and an empty candidate set', () => {
    const a = plan('a');
    const b = plan('b');
    const single = { ...a, montage: undefined, shotStructure: 'single' as const };
    expect(selectMontageCandidate([a, b], [])).toBe(a);
    expect(selectMontageCandidate([a, b], [single])).toBe(b);
    expect(selectMontageCandidate([], [a])).toBeNull();
  });

  it('does not treat absent scene ids as a shared background', () => {
    const previous = plan();
    previous.montage!.clips.forEach((clip) => { clip.sceneId = null; });
    const a = plan('a');
    const b = plan('b');
    a.montage!.clips.forEach((clip) => { clip.sceneId = null; clip.scriptId = 'new-action'; });
    b.montage!.clips.forEach((clip) => { clip.scriptId = 'new-action'; });
    expect(montageRepeatScore(a, [previous])).toBe(montageRepeatScore(b, [previous]));
  });
});
