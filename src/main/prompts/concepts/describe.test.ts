import { describe, expect, it } from 'vitest';
import path from 'node:path';
import type { CreativePlan } from '@shared/concepts';
import { loadConceptLibrary } from './library';
import { describePlan } from './describe';

describe('describePlan multishot labels', () => {
  it('labels shots and extra scenes while preserving single summary', () => {
    const loaded = loadConceptLibrary(path.resolve(__dirname, '../../../../prompts/concepts/tshirt'));
    if (!('library' in loaded)) throw new Error('library missing');
    const base: CreativePlan = { libraryId: loaded.library.manifest.id, libraryVersion: loaded.library.manifest.version, seed: 1, modeId: 'flat-lay', scriptId: 'smooth-and-point', sceneId: 'bed-surface', castId: 'hands-only', lightingId: 'window-daylight', moodId: 'calm-showcase', shotStructure: 'single', forcedMode: false };
    const single = describePlan(loaded.library, base);
    expect(single.summary).toBe('Flat Lay Product Review · Bed surface · Hands only · Soft window daylight');
    const multi = describePlan(loaded.library, { ...base, shotStructure: 'three-shot', extraLocations: [{ sceneId: 'tabletop', lightingId: 'neutral-bright' }] });
    expect(multi.labels.shots).toBe('3 shots');
    expect(multi.labels.extraScenes).toEqual(['Wooden tabletop']);
    expect(multi.summary).toContain('3 shots');
    expect(multi.summary).toContain('Bed surface → Wooden tabletop');
  });
});
