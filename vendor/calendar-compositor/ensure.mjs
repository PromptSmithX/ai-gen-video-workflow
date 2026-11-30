// `npm run dist` guard: refuse to package unless the compositor sidecar is present AND its binaries actually run.
//
// Two separate failures this catches:
//
// 1. Missing folder. A missing `extraResources` source is only a warning in electron-builder
//    (app-builder-lib/out/fileMatcher.js: "file source doesn't exist"), so without this check `npm run dist`
//    happily produces a normal-looking installer with no calendar-compositor/ folder. 0.1.0 shipped that way.
//
// 2. Present but unrunnable. 0.2.0 shipped ffmpeg.exe and ffprobe.exe without the DLLs of the shared ffmpeg build
//    they come from. On the build machine they still ran, because C:\ffmpeg\bin is on the machine PATH; on a clean
//    machine they died with 0xC0000135 STATUS_DLL_NOT_FOUND and no montage could be stitched. So existence is not
//    enough: we execute each binary with a PATH stripped down to the system directories, which is as close to a
//    clean machine as the build host can get.
//
// This refuses instead of building, because tools/calendar-compositor/build.ps1 needs Python, PyInstaller and an
// ffmpeg build on the machine; a build host missing those must be told, not silently worked around.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = path.join(here, 'dist', 'calendar-compositor');
const needed = ['calendar-compositor.exe', 'ffmpeg.exe', 'ffprobe.exe'];

const missing = needed.filter((name) => !fs.existsSync(path.join(dir, name)));
if (missing.length > 0) {
  console.error(`calendar-compositor is not built: ${missing.join(', ')} missing in ${dir}`);
  console.error('Run `npm run build:compositor` first (needs Python + PyInstaller + ffmpeg).');
  process.exit(1);
}

/** PATH as a machine without ffmpeg installed would have it: system directories only. */
function systemOnlyPath() {
  const root = process.env['SystemRoot'] ?? 'C:\\Windows';
  return [path.join(root, 'system32'), root, path.join(root, 'System32', 'Wbem')].join(path.delimiter);
}

/** Runs `<exe> -version` with no user PATH. Returns null when it ran, or a reason when it did not. */
function whyNotRunnable(exePath) {
  try {
    execFileSync(exePath, ['-version'], {
      stdio: 'ignore',
      timeout: 20_000,
      env: { ...process.env, PATH: systemOnlyPath(), Path: systemOnlyPath() },
    });
    return null;
  } catch (err) {
    const status = typeof err?.status === 'number' ? err.status : null;
    // 0xC0000135 arrives as -1073741515 (or 3221225781 unsigned): the loader could not find a dependent DLL.
    if (status === -1073741515 || status === 3221225781) {
      return 'a dependent DLL is missing (0xC0000135). A shared ffmpeg build needs its av*/sw* DLLs beside the exe.';
    }
    if (err?.code === 'ETIMEDOUT') return 'it did not respond within 20 s.';
    return `exit status ${status ?? err?.code ?? 'unknown'}.`;
  }
}

for (const exe of ['ffmpeg.exe', 'ffprobe.exe']) {
  const reason = whyNotRunnable(path.join(dir, exe));
  if (reason !== null) {
    console.error(`${exe} is present but cannot run on a machine without ffmpeg installed: ${reason}`);
    console.error(`Checked: ${path.join(dir, exe)}`);
    console.error('Re-run `npm run build:compositor`; it copies the ffmpeg DLLs next to the executables.');
    process.exit(1);
  }
}
