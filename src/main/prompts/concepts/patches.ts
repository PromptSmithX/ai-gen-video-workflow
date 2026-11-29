import type { ConceptPresetPatch } from '@shared/concepts';

export function applyPresetPatches(body: string, patches: ConceptPresetPatch[], readFile: (file: string) => string): { text: string } | { error: string } {
  let text = body.replace(/\r\n/g, '\n');
  for (const patch of patches) {
    const lines = text.split('\n');
    const needle = patch.op === 'replaceLine' ? patch.find : patch.fromLine;
    const matches = lines.flatMap((line, i) => line.trimEnd() === needle ? [i] : []);
    if (matches.length !== 1) return { error: `Patch line matched ${matches.length} times` };
    const idx = matches[0]!;
    if (patch.op === 'replaceLine') lines[idx] = patch.replace;
    else lines.splice(idx, lines.length - idx, readFile(patch.file).replace(/\r\n/g, '\n').trim());
    text = lines.join('\n');
  }
  return { text };
}
