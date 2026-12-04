import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { PodError } from '@shared/errors';
import type { Logger } from '@shared/services';

/**
 * Joins clip A (front cover) and clip B (inside page) of a two-clip calendar job into one MP4 with a hard cut.
 * Clip B is scaled/padded to clip A's frame size and frame rate; a clip without audio gets silence so the
 * concat filter always has one audio stream per segment. Uses the ffmpeg/ffprobe bundled with the compositor.
 */
export interface VideoStitcher {
  stitch(input: { firstPath: string; secondPath: string; outputPath: string }): Promise<void>;
  stitchClips(input: { inputs: StitchClipInput[]; outputPath: string; savedClips?: boolean }): Promise<StitchResult | void>;
}
export interface StitchClipInput { path: string; fromSec: number; toSec: number; }
export interface StitchResult { durationSeconds: number; windows: Array<{ fromSec: number; toSec: number }>; }

/** Saved clips exclude the reference-image intro and keep natural playback speed. */
export function savedClipWindow(input: Pick<StitchClipInput, 'fromSec' | 'toSec'>, durationSec: number, count: number): { fromSec: number; toSec: number } {
  if (count === 1) {
    if (durationSec - 2 < 0.5) throw new PodError('VIDEO_STITCH_FAILED', 'The saved clip has no usable footage after its first two seconds.');
    return { fromSec: 2, toSec: durationSec };
  }
  const length = 10 / count;
  if (durationSec < 2 + length) throw new PodError('VIDEO_STITCH_FAILED', 'A saved clip is too short to export a ten-second video after removing its first two seconds.');
  const center = (input.fromSec + input.toSec) / 2;
  const fromSec = Math.max(2, Math.min(center - length / 2, durationSec - length));
  return { fromSec, toSec: fromSec + length };
}

export interface ProbedClip {
  width: number;
  height: number;
  fps: number;
  durationSec: number;
  hasAudio: boolean;
}
export function buildClipStitchArgs(opts: { inputs: Array<StitchClipInput & { probe: ProbedClip }>; outputPath: string }): string[] {
  const first = opts.inputs[0]!.probe;
  const w = even(first.width);
  const h = even(first.height);
  const fps = String(first.fps > 0 && first.fps <= 120 ? first.fps : 24);
  const filters: string[] = [];
  opts.inputs.forEach((input, index) => {
    const from = input.fromSec.toFixed(3);
    const to = input.toSec.toFixed(3);
    const duration = (input.toSec - input.fromSec).toFixed(3);
    filters.push(
      `[${index}:v]trim=start=${from}:end=${to},setpts=PTS-STARTPTS,scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${fps},format=yuv420p[v${index}]`,
    );
    if (input.probe.hasAudio) {
      const fadeOut = Math.max(0, input.toSec - input.fromSec - 0.03).toFixed(3);
      filters.push(
        `[${index}:a]atrim=start=${from}:end=${to},asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,afade=t=in:st=0:d=0.03,afade=t=out:st=${fadeOut}:d=0.03[a${index}]`,
      );
    } else {
      filters.push(`anullsrc=r=48000:cl=stereo,atrim=duration=${duration}[a${index}]`);
    }
  });
  filters.push(`${opts.inputs.map((_, index) => `[v${index}][a${index}]`).join('')}concat=n=${opts.inputs.length}:v=1:a=1[v][a]`);
  return [
    '-y',
    '-loglevel',
    'error',
    ...opts.inputs.flatMap((input) => ['-i', input.path]),
    '-filter_complex',
    filters.join(';'),
    '-map', '[v]', '-map', '[a]', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', '-f', 'mp4', opts.outputPath,
  ];
}

const even = (n: number): number => Math.max(2, Math.round(n / 2) * 2);

/** Pure: ffmpeg arguments for the hard-cut concat. Exported for tests. */
export function buildStitchArgs(opts: {
  firstPath: string;
  secondPath: string;
  outputPath: string;
  first: ProbedClip;
  second: ProbedClip;
}): string[] {
  const w = even(opts.first.width);
  const h = even(opts.first.height);
  const fps = opts.first.fps > 0 && opts.first.fps <= 120 ? Number(opts.first.fps.toFixed(3)) : 24;
  const video = (i: number): string =>
    `[${i}:v]scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${fps},format=yuv420p[v${i}]`;
  const audio = (i: number, clip: ProbedClip): string =>
    clip.hasAudio
      ? `[${i}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[a${i}]`
      : `anullsrc=r=48000:cl=stereo,atrim=duration=${Math.max(0.1, clip.durationSec).toFixed(3)}[a${i}]`;
  const filter = [
    video(0),
    video(1),
    audio(0, opts.first),
    audio(1, opts.second),
    '[v0][a0][v1][a1]concat=n=2:v=1:a=1[v][a]',
  ].join(';');
  return [
    '-y',
    '-loglevel',
    'error',
    '-i',
    opts.firstPath,
    '-i',
    opts.secondPath,
    '-filter_complex',
    filter,
    '-map',
    '[v]',
    '-map',
    '[a]',
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '18',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '160k',
    '-movflags',
    '+faststart',
    // Explicit muxer: the caller writes to a temp file that may not end in .mp4.
    '-f',
    'mp4',
    opts.outputPath,
  ];
}

/** Pure: parses `ffprobe -show_streams -show_format -of json` output. */
export function parseProbe(json: string): ProbedClip {
  const data = JSON.parse(json) as {
    streams?: Array<Record<string, unknown>>;
    format?: { duration?: string };
  };
  const streams = data.streams ?? [];
  const v = streams.find((s) => s['codec_type'] === 'video');
  if (!v) throw new Error('no_video_stream');
  const [num, den] = String(v['r_frame_rate'] ?? '24/1').split('/');
  const fps = Number(den) > 0 ? Number(num) / Number(den) : Number(num);
  const duration = Number(v['duration'] ?? data.format?.duration ?? 0);
  return {
    width: Number(v['width']),
    height: Number(v['height']),
    fps: Number.isFinite(fps) && fps > 0 ? fps : 24,
    durationSec: Number.isFinite(duration) ? duration : 0,
    hasAudio: streams.some((s) => s['codec_type'] === 'audio'),
  };
}

/**
 * Windows reports "a dependent DLL could not be found" as 0xC0000135; Node surfaces it signed or unsigned
 * depending on the call path. 0.2.0 shipped a shared ffmpeg build without its DLLs and every stitch died here.
 */
const DLL_NOT_FOUND_STATUS = new Set([-1073741515, 3221225781]);

/**
 * Distinguishes "ffmpeg never started" from "ffmpeg ran and failed". The two need different answers: a failed run
 * is worth retrying, a binary that cannot load never will be.
 */
export function ffmpegStartFailure(err: unknown): 'missing_dll' | 'not_found' | null {
  const e = err as { code?: unknown } | null | undefined;
  if (!e) return null;
  if (typeof e.code === 'number' && DLL_NOT_FOUND_STATUS.has(e.code)) return 'missing_dll';
  if (e.code === 'ENOENT') return 'not_found';
  return null;
}

/** Shown instead of "retry the download" when the binary itself cannot load, because retrying cannot help. */
export const FFMPEG_UNRUNNABLE_MESSAGE =
  'This installation cannot run its video tools, so the clips could not be joined. Reinstalling the app fixes it; retrying the download will not.';

function run(exe: string, args: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      exe,
      args,
      { windowsHide: true, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8' },
      (err, stdout) => (err ? reject(err) : resolve(stdout))
    );
  });
}

export function createFfmpegStitcher(opts: {
  ffmpegExe: string;
  ffprobeExe: string;
  logger: Logger;
  timeoutMs?: number;
}): VideoStitcher {
  const timeoutMs = opts.timeoutMs ?? 5 * 60 * 1000;
  const probe = async (p: string): Promise<ProbedClip> =>
    parseProbe(await run(opts.ffprobeExe, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', p], 60_000));

  return {
    async stitch({ firstPath, secondPath, outputPath }) {
      try {
        const [first, second] = await Promise.all([probe(firstPath), probe(secondPath)]);
        await run(opts.ffmpegExe, buildStitchArgs({ firstPath, secondPath, outputPath, first, second }), timeoutMs);
        if (!fs.existsSync(outputPath) || fs.statSync(outputPath).size === 0) throw new Error('empty_output');
      } catch (err) {
        try {
          fs.rmSync(outputPath, { force: true });
        } catch {
          // ignore
        }
        // Never log paths or ffmpeg stderr (may contain paths); the error class is enough.
        const startFailure = ffmpegStartFailure(err);
        if (startFailure !== null) {
          opts.logger.error('video_stitch_failed', { reason: `ffmpeg_unrunnable_${startFailure}` });
          throw new PodError('VIDEO_STITCH_FAILED', FFMPEG_UNRUNNABLE_MESSAGE);
        }
        const e = err as { killed?: boolean; code?: unknown; message?: string };
        const reason = e.killed
          ? 'timeout'
          : typeof e.code === 'number'
            ? `exit_${e.code}`
            : e.message === 'empty_output' || e.message === 'no_video_stream'
              ? e.message
              : 'error';
        opts.logger.error('video_stitch_failed', { reason });
        if (err instanceof PodError) throw err;
        throw new PodError('VIDEO_STITCH_FAILED');
      }
    },
    async stitchClips({ inputs, outputPath, savedClips = false }) {
      let reason = 'error';
      try {
        const invalidInputCount = inputs.length < (savedClips ? 1 : 2) || inputs.length > 4;
        if (invalidInputCount) {
          reason = 'bad_inputs';
          throw new Error(reason);
        }
        const probed: Array<StitchClipInput & { probe: ProbedClip }> = [];
        for (const input of inputs) {
          const probeResult = await probe(input.path);
          const window = savedClips ? savedClipWindow(input, probeResult.durationSec, inputs.length) : { fromSec: input.fromSec, toSec: Math.min(input.toSec, probeResult.durationSec) };
          const invalidWindow = window.fromSec < 0 || window.toSec - window.fromSec < 0.5;
          if (invalidWindow) {
            reason = 'window_out_of_range';
            throw new Error(reason);
          }
          probed.push({ ...input, ...window, probe: probeResult });
        }
        await run(opts.ffmpegExe, buildClipStitchArgs({ inputs: probed, outputPath }), timeoutMs);
        if (!fs.existsSync(outputPath) || fs.statSync(outputPath).size === 0) {
          reason = 'empty_output';
          throw new Error(reason);
        }
        const outputProbe = await probe(outputPath);
        const expectedDuration = probed.reduce((sum, input) => sum + input.toSec - input.fromSec, 0);
        if (Math.abs(outputProbe.durationSec - expectedDuration) > 0.25) {
          reason = 'duration_mismatch';
          throw new Error(reason);
        }
        return { durationSeconds: outputProbe.durationSec, windows: probed.map(({ fromSec, toSec }) => ({ fromSec, toSec })) };
      } catch (err) {
        try {
          fs.rmSync(outputPath, { force: true });
        } catch {
          // Ignore cleanup failures.
        }
        const startFailure = ffmpegStartFailure(err);
        if (startFailure !== null) {
          opts.logger.error('video_stitch_failed', { reason: `ffmpeg_unrunnable_${startFailure}` });
          throw new PodError('VIDEO_STITCH_FAILED', FFMPEG_UNRUNNABLE_MESSAGE);
        }
        const error = err as { killed?: boolean; code?: unknown };
        if (error.killed) reason = 'timeout';
        else if (typeof error.code === 'number') reason = `exit_${error.code}`;
        opts.logger.error('video_stitch_failed', { reason });
        throw new PodError('VIDEO_STITCH_FAILED');
      }
    },
  };
}

export function createUnavailableStitcher(): VideoStitcher {
  return {
    async stitch() {
      throw new PodError('VIDEO_STITCH_FAILED');
    },
    async stitchClips() { throw new PodError('VIDEO_STITCH_FAILED'); },
  };
}
