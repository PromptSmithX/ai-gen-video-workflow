import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConceptLibrary } from './library';
import { makeMontageFixtureLibrary } from '../../../../test/helpers/montage-fixture';

describe('montage library validation', () => {
  function mutate(mutator: (json: Record<string, unknown>) => void) { const fixture = makeMontageFixtureLibrary(); const file = path.join(fixture.dir, 'library.json'); const json = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>; mutator(json); fs.writeFileSync(file, JSON.stringify(json)); const result = loadConceptLibrary(fixture.dir); fixture.cleanup(); return result; }
  it('rejects a recipe slot with an unknown mode', () => { const result = mutate((json) => { (json.montage as { recipes: Array<{ clips: Array<{ modes: string[] }> }> }).recipes[0]!.clips[0]!.modes = ['missing']; }); expect(result).toEqual({ warning: 'Concept library montage settings are invalid' }); });
  it('rejects duplicate recipe ids', () => { const result = mutate((json) => { const recipes = (json.montage as { recipes: unknown[] }).recipes; recipes.push(recipes[0]); }); expect(result).toEqual({ warning: 'Concept library montage settings are invalid' }); });
  it('rejects a window outside sourceSeconds or shorter than 1 second', () => { const result = mutate((json) => { (json.montage as { defaultWindow: unknown }).defaultWindow = { from: 9.5, to: 10 }; }); expect(result).toEqual({ warning: 'Concept library montage settings are invalid' }); });
  it('rejects montageWindow on a multi-shot script', () => { const result = mutate((json) => { const mode = (json.modes as Array<{ scripts: Array<Record<string, unknown>> }>).find((item) => item.scripts.some((script) => script.shotStructure !== 'single')); const script = mode?.scripts.find((item) => item.shotStructure !== 'single'); if (script) script.montageWindow = { from: 1, to: 3 }; }); expect(result).toEqual({ warning: 'Concept library montage settings are invalid' }); });
  it('loads the fixture library with montage', () => { const fixture = makeMontageFixtureLibrary(); expect(loadConceptLibrary(fixture.dir)).toHaveProperty('library'); fixture.cleanup(); });
});
