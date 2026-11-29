import { describe, expect, it } from 'vitest';
import { joinMontagePrompt, montageClipMarker, splitMontagePrompt } from './prompt';
import { montageClipPlan } from './concepts';

describe('montage prompt helpers', () => {
  it('joinMontagePrompt and splitMontagePrompt round-trip 2, 3 and 4 clips', () => { for (const parts of [['A', 'B'], ['A', 'B', 'C'], ['A', 'B', 'C', 'D']]) expect(splitMontagePrompt(joinMontagePrompt(parts), parts.length)).toEqual(parts); });
  it('splitMontagePrompt rejects a missing, duplicated, out-of-order or wrong-total marker, text before CLIP 1 and an empty clip', () => { expect(splitMontagePrompt('A', 2)).toBeNull(); expect(splitMontagePrompt(`${montageClipMarker(1, 2)}\n\nA\n\n${montageClipMarker(1, 2)}\n\nB`, 2)).toBeNull(); expect(splitMontagePrompt(`${montageClipMarker(2, 2)}\n\nA\n\n${montageClipMarker(1, 2)}\n\nB`, 2)).toBeNull(); expect(splitMontagePrompt(`prefix\n${joinMontagePrompt(['A', 'B'])}`, 2)).toBeNull(); expect(splitMontagePrompt(`${montageClipMarker(1, 2)}\n\nA\n\n${montageClipMarker(2, 2)}\n\n`, 2)).toBeNull(); });
  it('montageClipPlan returns the single-take plan of the clip', () => { const plan = { libraryId: 'tshirt-concepts', libraryVersion: 'v1', seed: 1, modeId: 'a', scriptId: 's', sceneId: null, castId: null, lightingId: null, moodId: null, shotStructure: 'two-shot' as const, forcedMode: false, montage: { recipeId: 'r', clips: [{ modeId: 'a', scriptId: 's', sceneId: null, castId: null, lightingId: null, moodId: null, window: { from: 1, to: 2 } }, { modeId: 'b', scriptId: 't', sceneId: null, castId: null, lightingId: null, moodId: null, window: { from: 2, to: 3 } }] } }; expect(montageClipPlan(plan, 1)).toMatchObject({ modeId: 'b', scriptId: 't', shotStructure: 'single', forcedMode: false }); });
});
