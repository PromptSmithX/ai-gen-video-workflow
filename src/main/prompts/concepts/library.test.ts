import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createPromptService } from '../service';
import { loadConceptLibrary } from './library';

const PLACEHOLDER_DIR = path.resolve(__dirname, '../../../../prompts/concepts/tshirt');

describe('concepts/library loader', () => {
  let tempBaseDir: string;

  beforeEach(() => {
    tempBaseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pod-lib-test-'));
  });

  afterEach(() => {
    if (fs.existsSync(tempBaseDir)) {
      fs.rmSync(tempBaseDir, { recursive: true, force: true });
    }
  });

  function copyPlaceholderLib(): string {
    const dest = path.join(tempBaseDir, 'library');
    fs.cpSync(PLACEHOLDER_DIR, dest, { recursive: true });
    return dest;
  }

  it('loads the tracked placeholder library successfully', () => {
    const res = loadConceptLibrary(PLACEHOLDER_DIR);
    expect('library' in res).toBe(true);
    if ('library' in res) {
      expect(res.library.manifest.id).toBe('tshirt-concepts');
      expect(res.library.manifest.placeholder).toBe(true);
      expect(res.library.manifest.modes).toHaveLength(8);
      expect(res.library.texts.core).toContain('{{category_rules}}');
    }
  });

  it('loadConceptLibrary accepts the giftwrap placeholder only when giftwrap-concepts is expected', () => {
    const giftwrapDir = path.resolve(__dirname, '../../../../prompts/concepts/giftwrap');
    const accepted = loadConceptLibrary(giftwrapDir, 'giftwrap-concepts');
    const rejected = loadConceptLibrary(giftwrapDir, 'tshirt-concepts');
    expect('library' in accepted && accepted.library.manifest.id).toBe('giftwrap-concepts');
    expect(rejected).toEqual({ warning: 'Concept library could not be loaded' });
  });

  it('fails with fixed warning on a broken manifest', () => {
    const dir = copyPlaceholderLib();
    const manifestPath = path.join(dir, 'library.json');
    fs.writeFileSync(manifestPath, '{ "broken": json', 'utf8');

    const res = loadConceptLibrary(dir);
    expect(res).toEqual({ warning: 'Concept library could not be loaded' });
  });

  it('fails with fixed warning on an unknown option id in a mode', () => {
    const dir = copyPlaceholderLib();
    const manifestPath = path.join(dir, 'library.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    manifest.modes[0].scenes.push('unknown-scene-id-123');
    fs.writeFileSync(manifestPath, JSON.stringify(manifest), 'utf8');

    const res = loadConceptLibrary(dir);
    expect(res).toEqual({ warning: 'Concept library could not be loaded' });
  });

  it('fails with fixed warning on a missing file', () => {
    const dir = copyPlaceholderLib();
    const missingFile = path.join(dir, 'modes/flat-lay.md');
    fs.rmSync(missingFile);

    const res = loadConceptLibrary(dir);
    expect(res).toEqual({ warning: 'Concept library could not be loaded' });
  });

  it('fails with fixed warning on ../ in a path', () => {
    const dir = copyPlaceholderLib();
    const manifestPath = path.join(dir, 'library.json');
    const raw = fs.readFileSync(manifestPath, 'utf8');
    const hacked = raw.replace('"modes/flat-lay.md"', '"../flat-lay.md"');
    fs.writeFileSync(manifestPath, hacked, 'utf8');

    const res = loadConceptLibrary(dir);
    expect(res).toEqual({ warning: 'Concept library could not be loaded' });
  });

  it('fails with fixed warning on {{sku}} in a script', () => {
    const dir = copyPlaceholderLib();
    const scriptPath = path.join(dir, 'scripts/flat-lay/smooth-and-point.md');
    const content = fs.readFileSync(scriptPath, 'utf8');
    fs.writeFileSync(scriptPath, `${content}\nExtra placeholder: {{sku}}`, 'utf8');

    const res = loadConceptLibrary(dir);
    expect(res).toEqual({ warning: 'Concept library could not be loaded' });
  });

  it('fails with fixed warning on a second {{category_rules}} in core', () => {
    const dir = copyPlaceholderLib();
    const corePath = path.join(dir, 'core.md');
    const content = fs.readFileSync(corePath, 'utf8');
    fs.writeFileSync(corePath, `${content}\nSecond slot: {{category_rules}}`, 'utf8');

    const res = loadConceptLibrary(dir);
    expect(res).toEqual({ warning: 'Concept library could not be loaded' });
  });

  it('fails with fixed warning on a missing marker in a mode block file', () => {
    const dir = copyPlaceholderLib();
    const blockPath = path.join(dir, 'modes/flat-lay.md');
    const content = fs.readFileSync(blockPath, 'utf8');
    const broken = content.replace('<!-- AVOID -->', '<!-- MISSING -->');
    fs.writeFileSync(blockPath, broken, 'utf8');

    const res = loadConceptLibrary(dir);
    expect(res).toEqual({ warning: 'Concept library could not be loaded' });
  });

  it('fails with fixed warning on a mode with no compatible combination', () => {
    const dir = copyPlaceholderLib();
    const manifestPath = path.join(dir, 'library.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    // Make mode 0 have outdoor scene only but indoor lighting only
    manifest.modes[0].scenes = ['patio']; // outdoor tag
    manifest.modes[0].lighting = ['window-daylight']; // indoor tag
    fs.writeFileSync(manifestPath, JSON.stringify(manifest), 'utf8');

    const res = loadConceptLibrary(dir);
    expect(res).toEqual({ warning: 'Concept library could not be loaded' });
  });

  it('a broken company dir next to a valid placeholder gives no concept template (no fallback)', () => {
    const builtinDir = path.join(tempBaseDir, 'prompts');
    const companyDir = path.join(builtinDir, 'company', 'concepts', 'tshirt');
    const placeholderDir = path.join(builtinDir, 'concepts', 'tshirt');
    const adminDir = path.join(tempBaseDir, 'admin');

    fs.mkdirSync(companyDir, { recursive: true });
    fs.cpSync(PLACEHOLDER_DIR, placeholderDir, { recursive: true });

    // Put a broken library.json in companyDir
    fs.writeFileSync(path.join(companyDir, 'library.json'), '{ broken json', 'utf8');

    const service = createPromptService({
      builtinDir,
      adminDir,
      conceptLibraryDir: undefined,
    });

    expect(service.conceptLibraryWarning).toBe('Concept library could not be loaded');
    const templates = service.listTemplates();
    expect(templates.some((t) => t.id === 'tshirt-concepts')).toBe(false);
  });
});
