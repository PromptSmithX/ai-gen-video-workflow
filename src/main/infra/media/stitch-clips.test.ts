import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildClipStitchArgs,
  createFfmpegStitcher,
  ffmpegStartFailure,
  parseProbe,
  FFMPEG_UNRUNNABLE_MESSAGE,
  savedClipWindow,
  type ProbedClip,
} from './stitch';
import type { Logger } from '@shared/services';

const logger: Logger = { debug() {}, info() {}, warn() {}, error() {}, child: () => logger };
const probe: ProbedClip = { width: 320, height: 240, fps: 24, durationSec: 10, hasAudio: true };
const FFMPEG = process.env['FFMPEG_EXE'] ?? 'C:\\ffmpeg\\bin\\ffmpeg.exe';
const FFPROBE = process.env['FFPROBE_EXE'] ?? 'C:\\ffmpeg\\bin\\ffprobe.exe';
const hasFfmpeg = fs.existsSync(FFMPEG) && fs.existsSync(FFPROBE);

describe('clip stitcher', () => {
  it('expands saved-shot windows inside usable footage without including the first two seconds', () => {
    expect(savedClipWindow({ fromSec: 0, toSec: 3.333 }, 10, 2)).toEqual({ fromSec: 2, toSec: 7 });
    expect(savedClipWindow({ fromSec: 6.667, toSec: 10 }, 10, 2)).toEqual({ fromSec: 5, toSec: 10 });
    expect(savedClipWindow({ fromSec: 6.667, toSec: 10 }, 9, 2)).toEqual({ fromSec: 4, toSec: 9 });
    expect(savedClipWindow({ fromSec: 3, toSec: 6.333 }, 10, 1)).toEqual({ fromSec: 2, toSec: 10 });
    expect(() => savedClipWindow({ fromSec: 0, toSec: 3 }, 6, 2)).toThrow();
  });
  it('clip stitch args trim each input to its window, reset timestamps and fade the audio 30 ms at each end', () => {
    const args = buildClipStitchArgs({ inputs: [{ path: 'a.mp4', fromSec: 1, toSec: 3, probe }, { path: 'b.mp4', fromSec: 2, toSec: 4.5, probe }], outputPath: 'out.mp4' });
    const joined = args.join(' ');
    expect(joined).toContain('[0:v]trim=start=1.000:end=3.000,setpts=PTS-STARTPTS');
    expect(joined).toContain('[0:a]atrim=start=1.000:end=3.000,asetpts=PTS-STARTPTS');
    expect(joined).toContain('afade=t=in:st=0:d=0.03');
    expect(joined).toContain('afade=t=out:st=1.970:d=0.03');
    expect(joined).toContain('afade=t=out:st=2.470:d=0.03');
    expect(joined).toContain('[v0][a0][v1][a1]concat=n=2:v=1:a=1[v][a]');
    expect(args).toContain('-f');
    expect(args[args.indexOf('-f') + 1]).toBe('mp4');
    expect(args.at(-1)).toBe('out.mp4');
  });

  it('clip stitch args use silence for a clip without audio and scale every clip to the first clip size and fps', () => {
    const args = buildClipStitchArgs({ inputs: [{ path: 'a.mp4', fromSec: 0, toSec: 2, probe }, { path: 'b.mp4', fromSec: 0, toSec: 2, probe: { ...probe, width: 640, height: 480, fps: 30, hasAudio: false } }], outputPath: 'out.mp4' });
    const joined = args.join(' ');
    expect(joined).toContain('[1:v]trim=start=0.000:end=2.000,setpts=PTS-STARTPTS,scale=320:240:force_original_aspect_ratio=decrease,pad=320:240:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=24,format=yuv420p[v1]');
    expect(joined).toContain('anullsrc=r=48000:cl=stereo,atrim=duration=2.000[a1]');
    expect(joined).not.toContain('[1:a]');
  });
});

describe.skipIf(!hasFfmpeg)('stitch with real ffmpeg', () => {
  it.each([1, 2])('exports %i saved shots with the image intro removed, natural speed, correct duration and an audio stream', async (count) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saved-montage-'));
    try {
      const clip = path.join(dir, 'intro-and-action.mp4');
      // The red reference-image intro must never appear in the output; blue is the usable footage.
      execFileSync(FFMPEG, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=red:size=320x240:rate=24:duration=2', '-f', 'lavfi', '-i', 'color=c=blue:size=320x240:rate=24:duration=8', '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0[v]', '-map', '[v]', '-pix_fmt', 'yuv420p', clip]);
      const audioClip = path.join(dir, 'with-audio.mp4');
      execFileSync(FFMPEG, ['-y', '-loglevel', 'error', '-i', clip, '-f', 'lavfi', '-i', 'sine=frequency=440:duration=10', '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-c:a', 'aac', '-shortest', audioClip]);
      const outputPath = path.join(dir, 'saved.mp4');
      const result = await createFfmpegStitcher({ ffmpegExe: FFMPEG, ffprobeExe: FFPROBE, logger }).stitchClips({
        inputs: Array.from({ length: count }, (_, index) => ({ path: index === 0 ? clip : audioClip, fromSec: 0, toSec: 3.333 })),
        outputPath,
        savedClips: true,
      });
      const outputProbe = parseProbe(execFileSync(FFPROBE, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', outputPath], { encoding: 'utf8' }));
      expect(outputProbe.durationSec).toBeCloseTo(count === 1 ? 8 : 10, 1);
      expect(outputProbe.hasAudio).toBe(true);
      expect(result!.windows).toHaveLength(count);
      expect(result!.windows.every((window) => window.fromSec >= 2)).toBe(true);
      for (const time of count === 1 ? [0, 7] : [0, 5, 9]) {
        const pixel = execFileSync(FFMPEG, ['-v', 'error', '-ss', String(time), '-i', outputPath, '-vf', 'scale=1:1', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
        expect(pixel[0]).toBeLessThan(30);
        expect(pixel[2]).toBeGreaterThan(200);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it('stitchClips with real ffmpeg joins three 10 s clips into 10 s with cuts at the window boundaries', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'montage-stitch-'));
    try {
      const red = path.join(dir, 'red.mp4');
      const green = path.join(dir, 'green.mp4');
      const blue = path.join(dir, 'blue.mp4');
      const makeClip = (color: string, output: string, audio: boolean) => {
        const args = ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', `color=c=${color}:size=320x240:rate=24:duration=10`];
        if (audio) args.push('-f', 'lavfi', '-i', 'sine=frequency=440:duration=10', '-shortest');
        args.push('-pix_fmt', 'yuv420p', output);
        execFileSync(FFMPEG, args);
      };
      makeClip('red', red, true);
      makeClip('0x00ff00', green, false);
      makeClip('blue', blue, true);
      const outputPath = path.join(dir, 'output.mp4');
      await createFfmpegStitcher({ ffmpegExe: FFMPEG, ffprobeExe: FFPROBE, logger }).stitchClips({ inputs: [{ path: red, fromSec: 0, toSec: 3.333 }, { path: green, fromSec: 3.5, toSec: 6.833 }, { path: blue, fromSec: 6.667, toSec: 10 }], outputPath });
      const probed = parseProbe(execFileSync(FFPROBE, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', outputPath], { encoding: 'utf8' }));
      expect(probed.durationSec).toBeCloseTo(10, 1);
      expect(probed.hasAudio).toBe(true);
      const scene = spawnSync(FFMPEG, ['-hide_banner', '-i', outputPath, '-vf', "select='gt(scene,0.3)',showinfo", '-an', '-f', 'null', '-'], { encoding: 'utf8' });
      const cuts = [...(scene.stderr ?? '').matchAll(/pts_time:([0-9.]+)/g)].map((match) => Number(match[1]));
      expect(cuts).toHaveLength(2);
      expect(cuts[0]).toBeCloseTo(3.333, 1);
      expect(cuts[1]).toBeCloseTo(6.667, 1);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it('stitchClips fails with VIDEO_STITCH_FAILED and leaves no output for one input, five inputs or a window past the clip end', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'montage-stitch-fail-'));
    try {
      const c = path.join(dir, 'clip.mp4');
      execFileSync(FFMPEG, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=red:size=320x240:rate=24:duration=10', '-pix_fmt', 'yuv420p', c]);
      const stitcher = createFfmpegStitcher({ ffmpegExe: FFMPEG, ffprobeExe: FFPROBE, logger });
      const outputPath = path.join(dir, 'output.mp4');
      const cases = [[{ path: c, fromSec: 0, toSec: 2 }], Array.from({ length: 5 }, () => ({ path: c, fromSec: 0, toSec: 2 })), [{ path: c, fromSec: 0, toSec: 2 }, { path: c, fromSec: 9.8, toSec: 12 }]];
      for (const inputs of cases) {
        fs.writeFileSync(outputPath, 'dummy');
        await expect(stitcher.stitchClips({ inputs, outputPath })).rejects.toMatchObject({ code: 'VIDEO_STITCH_FAILED' });
        expect(fs.existsSync(outputPath)).toBe(false);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});

describe('ffmpeg that cannot start', () => {
  it('ffmpegStartFailure tells a binary that never loaded apart from one that ran and failed', () => {
    // 0xC0000135 STATUS_DLL_NOT_FOUND, as Node reports it signed and unsigned.
    expect(ffmpegStartFailure({ code: -1073741515 })).toBe('missing_dll');
    expect(ffmpegStartFailure({ code: 3221225781 })).toBe('missing_dll');
    expect(ffmpegStartFailure({ code: 'ENOENT' })).toBe('not_found');
    // An ordinary non-zero exit means ffmpeg ran: that one is worth retrying, so it must not match.
    expect(ffmpegStartFailure({ code: 1 })).toBeNull();
    expect(ffmpegStartFailure({ killed: true })).toBeNull();
    expect(ffmpegStartFailure(null)).toBeNull();
    expect(ffmpegStartFailure(undefined)).toBeNull();
  });

  it('stitchClips and stitch report an unrunnable binary instead of the generic retry message', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'no-ffmpeg-'));
    try {
      const stitcher = createFfmpegStitcher({
        ffmpegExe: path.join(dir, 'absent-ffmpeg.exe'),
        ffprobeExe: path.join(dir, 'absent-ffprobe.exe'),
        logger,
      });
      const clip = path.join(dir, 'clip.mp4');
      fs.writeFileSync(clip, 'not a real mp4');
      const outputPath = path.join(dir, 'out.mp4');

      await expect(
        stitcher.stitchClips({
          inputs: [
            { path: clip, fromSec: 0, toSec: 3 },
            { path: clip, fromSec: 3, toSec: 6 },
          ],
          outputPath,
        })
      ).rejects.toMatchObject({ code: 'VIDEO_STITCH_FAILED', safeMessage: FFMPEG_UNRUNNABLE_MESSAGE });

      await expect(
        stitcher.stitch({ firstPath: clip, secondPath: clip, outputPath })
      ).rejects.toMatchObject({ code: 'VIDEO_STITCH_FAILED', safeMessage: FFMPEG_UNRUNNABLE_MESSAGE });

      expect(fs.existsSync(outputPath)).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
