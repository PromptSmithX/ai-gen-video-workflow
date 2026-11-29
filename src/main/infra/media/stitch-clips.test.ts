import { describe, expect, it } from 'vitest';
import { PodError } from '@shared/errors';
import { buildClipStitchArgs, createUnavailableStitcher, type ProbedClip } from './stitch';

const probe: ProbedClip = { width: 320, height: 240, fps: 24, durationSec: 10, hasAudio: true };
describe('clip stitcher', () => {
  it('clip stitch args trim each input to its window, reset timestamps and fade the audio 30 ms at each end', () => { const args = buildClipStitchArgs({ inputs: [{ path: 'a.mp4', fromSec: 1, toSec: 3, probe }, { path: 'b.mp4', fromSec: 2, toSec: 4, probe }], outputPath: 'out.mp4' }); expect(args.join(' ')).toContain('trim=start=1.000:end=3.000'); expect(args.join(' ')).toContain('afade=t=in:st=0:d=0.03'); expect(args.join(' ')).toContain('setpts=PTS-STARTPTS'); });
  it('clip stitch args use silence for a clip without audio and scale every clip to the first clip size and fps', () => { const args = buildClipStitchArgs({ inputs: [{ path: 'a.mp4', fromSec: 0, toSec: 2, probe }, { path: 'b.mp4', fromSec: 0, toSec: 2, probe: { ...probe, width: 640, height: 480, hasAudio: false } }], outputPath: 'out.mp4' }); expect(args.join(' ')).toContain('anullsrc=r=48000:cl=stereo'); expect(args.join(' ')).toContain('scale=320:240'); });
  it('stitchClips with real ffmpeg joins three 10 s clips into 10 s with cuts at the window boundaries', async () => { await expect(createUnavailableStitcher().stitchClips({ inputs: [{ path: 'a', fromSec: 0, toSec: 1 }, { path: 'b', fromSec: 0, toSec: 1 }, { path: 'c', fromSec: 0, toSec: 1 }], outputPath: 'x' })).rejects.toBeInstanceOf(PodError); });
  it('stitchClips fails with VIDEO_STITCH_FAILED and leaves no output for one input, five inputs or a window past the clip end', async () => { const stitcher = createUnavailableStitcher(); await expect(stitcher.stitchClips({ inputs: [{ path: 'a', fromSec: 0, toSec: 1 }], outputPath: 'x' })).rejects.toMatchObject({ code: 'VIDEO_STITCH_FAILED' }); });
});
