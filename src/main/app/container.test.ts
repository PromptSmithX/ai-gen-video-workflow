import { describe, expect, it } from 'vitest';
import { applyConceptSettings } from './concept-settings';

describe('concept settings wiring', () => {
  it('conceptWeightsByTemplate and conceptMultiShotShareByTemplate round-trip and reach the prompt service', () => {
    const calls: Array<{ kind: string; value: unknown; id?: string }> = [];
    const prompts = {
      setConceptWeights: (value: unknown, id?: string) => calls.push({ kind: 'weights', value, id }),
      setConceptMultiShotShare: (value: unknown, id?: string) => calls.push({ kind: 'share', value, id }),
    };
    applyConceptSettings(prompts, { conceptWeightsByTemplate: { 'giftwrap-concepts': { 'held-review': 0 } }, conceptMultiShotShareByTemplate: { 'giftwrap-concepts': 100 } });
    expect(calls).toContainEqual({ kind: 'weights', value: { 'held-review': 0 }, id: 'giftwrap-concepts' });
    applyConceptSettings(prompts, {});
    expect(calls).toContainEqual({ kind: 'weights', value: null, id: 'giftwrap-concepts' });
    expect(calls).toContainEqual({ kind: 'share', value: null, id: 'giftwrap-concepts' });
  });
});
