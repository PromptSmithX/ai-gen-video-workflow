// `npm run dist` guard: refuse to package without the compositor sidecar.
//
// A missing `extraResources` source is only a warning in electron-builder
// (app-builder-lib/out/fileMatcher.js: "file source doesn't exist"), so without this check `npm run dist`
// happily produces a normal-looking installer with no calendar-compositor/ folder. At runtime the app then
// logs `video_stitcher_unavailable` / `calendar_compositor_unavailable` and both T-shirt montage stitching
// and calendar compositing fail, because ffmpeg.exe and ffprobe.exe ship inside that folder
// (see src/main/app/container.ts createStitcher / createCompositor). Version 0.1.0 shipped exactly that way.
//
// This refuses instead of building, because tools/calendar-compositor/build.ps1 needs Python, PyInstaller and
// an ffmpeg build on the machine; a build host missing those must be told, not silently worked around.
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
