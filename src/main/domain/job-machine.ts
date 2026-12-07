import type { Job } from '@shared/domain';
import { PodError } from '@shared/errors';
import type { JobNextAction } from '@shared/ipc';
import {
  ACTIVE_JOB_STATES,
  canTransition,
  TERMINAL_JOB_STATES,
  type JobState,
} from '@shared/job-state';
import type { ProviderCapabilities } from '@shared/provider';
import { OUTPUT_MISSING_MAX_ATTEMPTS } from '@shared/output-missing-recovery';
import { canUseSavedClips } from '@shared/partial-montage';

export function canRetryJob(job: Pick<Job, 'state' | 'attempt'> & Partial<Pick<Job, 'errorCode' | 'outputMissingRecovery'>>): boolean {
  const recovery = job.errorCode === 'OUTPUT_MISSING' || job.outputMissingRecovery;
  if (recovery && job.attempt >= OUTPUT_MISSING_MAX_ATTEMPTS) return false;
  return job.state === 'FAILED_RETRYABLE' ||
    (job.state === 'FAILED_PROVIDER' && job.attempt < (job.errorCode === 'OUTPUT_MISSING' ? OUTPUT_MISSING_MAX_ATTEMPTS : 2));
}

/**
 * Asserts that a state transition is allowed; throws PodError('INVALID_STATE') if not.
 */
export function assertTransition(from: JobState, to: JobState): void {
  if (!canTransition(from, to)) {
    throw new PodError('INVALID_STATE', `Cannot transition job from ${from} to ${to}`);
  }
}

/**
 * Checks whether a job state is terminal.
 */
export function isTerminal(state: JobState): boolean {
  return (TERMINAL_JOB_STATES as readonly JobState[]).includes(state);
}

/**
 * Checks whether a job state is active (in flight).
 */
export function isActive(state: JobState): boolean {
  return (ACTIVE_JOB_STATES as readonly JobState[]).includes(state);
}

/**
 * Determines available next actions for a job according to rules:
 * - FAILED_RETRYABLE -> retry
 * - FAILED_PROVIDER -> one initial attempt plus four retries for OUTPUT_MISSING; one manual retry for other provider errors
 * - AMBIGUOUS -> check_ambiguous
 * - DOWNLOAD_FAILED -> retry_download
 * - SUCCEEDED / FAILED_REFUSED / FAILED_QUOTA / CANCELLED -> regenerate
 * - QUEUED recovery wait -> local cancel; otherwise QUEUED / RUNNING require provider cancellation
 * - else -> none
 */
export function nextActionsFor(
  job: Pick<Job, 'state' | 'attempt'> & Partial<Pick<Job, 'errorCode' | 'outputMissingRecovery' | 'retryNotBefore' | 'creativePlan' | 'segmentClips' | 'segment'>>,
  capabilities?: ProviderCapabilities | null,
): JobNextAction[] {
  if (canUseSavedClips(job)) return ['use_saved_clips', 'regenerate'];
  switch (job.state) {
    case 'FAILED_RETRYABLE':
      return canRetryJob(job) ? ['retry'] : ['regenerate'];

    case 'FAILED_PROVIDER':
      if (canRetryJob(job)) {
        return ['retry', 'regenerate'];
      }
      return ['regenerate'];

    case 'AMBIGUOUS':
      return ['check_ambiguous'];

    case 'DOWNLOAD_FAILED':
      return ['retry_download'];

    case 'SUCCEEDED':
    case 'FAILED_REFUSED':
    case 'FAILED_QUOTA':
    case 'CANCELLED':
      return ['regenerate'];

    case 'QUEUED':
      if (job.outputMissingRecovery && job.retryNotBefore) return ['cancel'];
      return capabilities?.canCancel ? ['cancel'] : ['none'];
    case 'RUNNING':
      if (capabilities?.canCancel) {
        return ['cancel'];
      }
      return ['none'];

    default:
      return ['none'];
  }
}
