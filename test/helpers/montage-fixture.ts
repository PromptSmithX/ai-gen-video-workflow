import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ConceptMontageRecipe, ConceptMontageWindow } from '@shared/concepts';

const source = path.resolve(__dirname, '../../prompts/concepts/tshirt');

export function makeMontageFixtureLibrary(opts: {
  recipes?: ConceptMontageRecipe[];
  defaultWindow?: ConceptMontageWindow;
  scriptWindows?: Record<string, ConceptMontageWindow>;
} = {}): { dir: string; cleanup(): void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pod-montage-'));
  fs.cpSync(source, dir, { recursive: true });
  const file = path.join(dir, 'library.json');
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
  const defaultWindow = opts.defaultWindow ?? { from: 6.6, to: 9.9 };
  const recipes = opts.recipes ?? [
    { id: 'review-story', label: 'Review story', weight: 3, clips: [{ modes: ['held-review', 'unboxing'] }, { modes: ['detail-tour', 'flat-lay'] }, { modes: ['try-on', 'mirror-ootd', 'hanger'] }] },
    { id: 'product-tour', label: 'Product tour', weight: 1, clips: [{ modes: ['flat-lay'] }, { modes: ['hanger'] }, { modes: ['detail-tour'] }] },
  ];
  manifest.version = 'placeholder-v2-montage';
  manifest.montage = { sourceSeconds: 10, defaultWindow, recipes };
  const modes = manifest.modes as Array<Record<string, unknown>>;
  for (const mode of modes) {
    const scripts = mode.scripts as Array<Record<string, unknown>>;
    for (const script of scripts) {
      const key = `${mode.id as string}/${script.id as string}`;
      const window = opts.scriptWindows?.[key] ?? (key === 'detail-tour/flat-detail-tour' ? { from: 3.5, to: 6.8 } : undefined);
      if (window) script.montageWindow = window;
    }
  }
  fs.writeFileSync(file, JSON.stringify(manifest, null, 2));
  return { dir, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
