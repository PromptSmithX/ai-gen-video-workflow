import type { Job, PartialMontageResult } from './domain';
import { JOB_STATE_LABELS } from './job-state';

type MontageJob = Pick<Job, 'creativePlan' | 'segmentClips' | 'segment' | 'errorCode' | 'failedMontageClips'>;

/** A saved clip remains associated with its original plan slot. No filesystem access here. */
export function savedMontageResult(job: MontageJob): PartialMontageResult | null {
  const clips = job.creativePlan?.montage?.clips;
  if (!clips) return null;
  const includedClipIndices = clips.flatMap((_, index) => job.segmentClips[index] ? [index] : []);
  if (includedClipIndices.length === 0 || includedClipIndices.length >= clips.length) return null;
  return {
    includedClipIndices,
    failedClipIndex: job.failedMontageClips?.[0]?.index ?? job.segment,
    reason: job.errorCode ?? 'OUTPUT_MISSING',
    targetDurationSeconds: includedClipIndices.length === 1 ? 8 : includedClipIndices.length === 2 ? 10 :
      includedClipIndices.reduce((sum, index) => sum + clips[index]!.window.to - clips[index]!.window.from, 0),
  };
}

export function canUseSavedClips(job: Pick<Job, 'state'> & Partial<MontageJob>): boolean {
  return job.state === 'FAILED_PROVIDER' && job.errorCode === 'OUTPUT_MISSING' &&
    Boolean(job.creativePlan && job.segmentClips && savedMontageResult(job as MontageJob));
}

export function jobStateLabel(job: Pick<Job, 'state' | 'creativePlan' | 'partialMontageResult'>): string {
  if (job.partialMontageResult) {
    if (job.state === 'DOWNLOADING') return 'Preparing saved shots';
    if (job.state === 'SUCCEEDED') {
      return `Completed · ${job.partialMontageResult.includedClipIndices.length}/${job.creativePlan?.montage?.clips.length ?? 0} shots`;
    }
  }
  return JOB_STATE_LABELS[job.state];
}
