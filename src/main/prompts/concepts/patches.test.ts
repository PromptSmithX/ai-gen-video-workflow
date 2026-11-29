import { describe, expect, it } from 'vitest';
import { applyPresetPatches } from './patches';

describe('applyPresetPatches', () => {
  it('applies line, end, and ordered patches while hiding body text in errors', () => {
    expect(applyPresetPatches('A\nB\nC', [{ op: 'replaceLine', find: 'B', replace: 'X' }], () => '')).toEqual({ text: 'A\nX\nC' });
    expect(applyPresetPatches('A\nB\nC', [{ op: 'replaceToEnd', fromLine: 'B', file: 'tail.md' }], () => 'D\nE')).toEqual({ text: 'A\nD\nE' });
    expect(applyPresetPatches('A\nB', [{ op: 'replaceLine', find: 'B', replace: 'C' }, { op: 'replaceLine', find: 'C', replace: 'D' }], () => '')).toEqual({ text: 'A\nD' });
    const miss = applyPresetPatches('SECRET\nB', [{ op: 'replaceLine', find: 'Z', replace: 'X' }], () => '');
    const duplicate = applyPresetPatches('A\nA', [{ op: 'replaceLine', find: 'A', replace: 'X' }], () => '');
    expect('error' in miss).toBe(true);
    expect('error' in duplicate).toBe(true);
    expect(JSON.stringify(miss)).not.toContain('SECRET');
  });
});
