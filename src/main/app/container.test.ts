import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createPromptService } from '../prompts/service';

describe('concept settings wiring', () => {
  it('conceptWeightsByTemplate and conceptMultiShotShareByTemplate round-trip and reach the prompt service', () => {
    const root = path.resolve(__dirname, '../../..');
    const service = createPromptService({ builtinDir: path.join(root, 'prompts'), adminDir: path.join(root, '.test-admin'), conceptLibraryDirs: { 'giftwrap-concepts': path.join(root, 'prompts/concepts/giftwrap') } });
    service.setConceptWeights({ 'held-review': 0 }, 'giftwrap-concepts');
    service.setConceptMultiShotShare(100, 'giftwrap-concepts');
    const summary = service.listTemplates().find((template) => template.id === 'giftwrap-concepts');
    expect(summary?.conceptModes?.find((mode) => mode.id === 'held-review')?.weight).toBe(0);
    expect(summary?.conceptShotMix?.share).toBe(100);
    service.setConceptWeights(null, 'giftwrap-concepts');
    service.setConceptMultiShotShare(null, 'giftwrap-concepts');
    const reset = service.listTemplates().find((template) => template.id === 'giftwrap-concepts');
    expect(reset?.conceptModes?.find((mode) => mode.id === 'held-review')?.weight).not.toBe(0);
  });
});
