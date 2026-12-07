import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { getConceptTemplateDef, isConceptPairValid, isConceptTemplateId, isMontagePlan, type CreativePlan } from '@shared/concepts';
import type { AppConfig } from '@shared/config';
import type { Asset, Job, ReviewStatus } from '@shared/domain';
import { normalizeSku } from '@shared/domain';
import { PodError, SAFE_ERROR_MESSAGES } from '@shared/errors';
import type { CreateJobInput, JobView } from '@shared/ipc';
import { canUseSavedClips, jobStateLabel, savedMontageResult } from '@shared/partial-montage';
import { CALENDAR_AI_TEMPLATE_ID, CALENDAR_TWO_CLIP_TEMPLATE_ID, splitMontagePrompt, splitTwoClipPrompt } from '@shared/prompt';
import type { MuseProvider, ProviderCapabilities, ProviderJob } from '@shared/provider';
import { ProviderError } from '@shared/provider';
import type {
  CalendarArtworkCompositor,
  CalendarCompositionReport,
  JobFilter,
  Logger,
  MediaLibrary,
  PodDatabase,
  PromptService,
  StoredFile,
} from '@shared/services';
import { newId, nowIso } from '../domain/ids';
import { canRetryJob, isTerminal, nextActionsFor } from '../domain/job-machine';
import { OUTPUT_MISSING_MAX_ATTEMPTS, OUTPUT_MISSING_RETRY_DELAY_MS } from '@shared/output-missing-recovery';
import { hashFile } from '../infra/media/hash';
import { buildReferenceBoard, type ReferenceBoardRenderer } from '../infra/media/reference-board';
import { createUnavailableStitcher, type VideoStitcher } from '../infra/media/stitch';
import { prepareUploadImage, type PreparedUploadImage, type UploadImageEncoder } from '../infra/media/upload-image';
import { nextPollDelay } from '../providers/muse/poll';
import type { ImageStagingService, StagedImageRecord } from './image-staging';
import { createUnavailableCompositor } from './unavailable-compositor';

export interface OrchestratorDeps {
  db: PodDatabase;
  media: MediaLibrary;
  prompts: PromptService;
  provider: MuseProvider;
  config: AppConfig;
  logger: Logger;
  imageStaging: ImageStagingService;
  compositor: CalendarArtworkCompositor;
  /**
   * Re-encodes a front cover that exceeds the provider upload limit (library original untouched).
   * Absent => oversized images are passed through and the provider rejects them as before.
   */
  imageEncoder?: UploadImageEncoder;
  /**
   * Builds the cover|interior reference board for calendar jobs where Muse draws the interior page
   * (template `calendar-review-ai`). Absent => such jobs fail before submit with a clear message.
   */
  boardRenderer?: ReferenceBoardRenderer;
  /** Joins clip A + clip B of two-clip calendar jobs. Absent => such jobs end DOWNLOAD_FAILED VIDEO_STITCH_FAILED. */
  stitcher?: VideoStitcher;
  /** Max concurrent active generations. Defaults to 1. */
  maxConcurrent?: number;
  /** Test seam; production uses the persisted five-second recovery delay. */
  outputMissingRetryDelayMs?: number;
}

const DEFAULT_CAPABILITIES: ProviderCapabilities = {
  canCancel: false,
  reportsProgress: false,
  supportedDurations: [],
  supportedAspectRatios: [],
  maxPromptChars: 4000,
  maxUploadBytes: 20 * 1024 * 1024,
};

/**
 * Idempotency key sent to the provider. The first attempt uses the job's key unchanged; a user retry (attempt >= 2,
 * only allowed after a failure the provider confirmed or that happened before submit) gets its own key, because
 * Muse4AI replays — or, with a new reference image, rejects with 422 idempotency_conflict — a reused key.
 * Retries of the same attempt (process restart, AMBIGUOUS reconcile) keep the same key, so nothing is double-sent.
 */
export function providerRequestId(job: Pick<Job, 'idempotencyKey' | 'attempt'> & { segment?: number }): string {
  // Clip B of a two-clip calendar job is a different provider request (other image, other prompt).
  const segment = job.segment ?? 0;
  const base = segment > 0 ? `${job.idempotencyKey}.${String.fromCharCode('a'.charCodeAt(0) + segment)}` : job.idempotencyKey;
  return job.attempt >= 2 ? `${base}.a${job.attempt}` : base;
}

/**
 * Two-clip calendar job: clip A = front cover only, clip B = inside page only, joined after download.
 * Each Muse request gets exactly ONE artwork, so the two designs cannot blend.
 */
export function isTwoClipJob(job: Pick<Job, 'promptTemplateId'>): boolean {
  return job.promptTemplateId === CALENDAR_TWO_CLIP_TEMPLATE_ID;
}

export function isMontageJob(job: Pick<Job, 'creativePlan'>): boolean {
  return Boolean(job.creativePlan && isMontagePlan(job.creativePlan));
}

export function clipCountOf(job: Pick<Job, 'promptTemplateId' | 'creativePlan'>): number {
  if (isTwoClipJob(job)) return 2;
  if (isMontageJob(job)) return job.creativePlan!.montage!.clips.length;
  return 1;
}

/** Calendar job whose interior page Muse draws itself (no local compositing). */
export function isAiInteriorJob(job: Pick<Job, 'promptTemplateId'>): boolean {
  return job.promptTemplateId === CALENDAR_AI_TEMPLATE_ID;
}

function removeQuietly(p: string | null): void {
  if (!p) return;
  try {
    fs.rmSync(p, { force: true });
  } catch {
    // temp file; the media library sweeps its temp folder anyway
  }
}

export class JobOrchestrator extends EventEmitter {
  private readonly db: PodDatabase;
  private readonly media: MediaLibrary;
  private readonly prompts: PromptService;
  private provider: MuseProvider;
  private config: AppConfig;
  private readonly logger: Logger;
  private readonly imageStaging: ImageStagingService;
  private readonly compositor: CalendarArtworkCompositor;
  private readonly imageEncoder: UploadImageEncoder | undefined;
  private readonly boardRenderer: ReferenceBoardRenderer | undefined;
  private readonly stitcher: VideoStitcher;
  private readonly maxConcurrent: number;
  private readonly outputMissingRetryDelayMs: number;

  private isProcessing = false;
  private hasPendingWork = false;
  private stopped = false;
  private pollAttempt = 0;
  private readonly jobProgress = new Map<string, number>();
  private sleepAbortController: AbortController | null = null;

  constructor(deps: OrchestratorDeps) {
    super();
    this.db = deps.db;
    this.media = deps.media;
    this.prompts = deps.prompts;
    this.provider = deps.provider;
    this.config = deps.config;
    this.logger = deps.logger;
    this.imageStaging = deps.imageStaging;
    this.compositor = deps.compositor ?? createUnavailableCompositor();
    this.imageEncoder = deps.imageEncoder;
    this.boardRenderer = deps.boardRenderer;
    this.stitcher = deps.stitcher ?? createUnavailableStitcher();
    this.maxConcurrent = deps.maxConcurrent ?? 1;
    this.outputMissingRetryDelayMs = deps.outputMissingRetryDelayMs ?? OUTPUT_MISSING_RETRY_DELAY_MS;
  }

  setProvider(provider: MuseProvider): void {
    this.provider = provider;
  }

  setConfig(config: AppConfig): void {
    this.config = config;
  }

  async getCapabilities(): Promise<ProviderCapabilities> {
    try {
      return await this.provider.getCapabilities();
    } catch {
      return DEFAULT_CAPABILITIES;
    }
  }

  /**
   * Startup recovery:
   * - QUEUED -> stays queued
   * - SUBMITTING -> AMBIGUOUS (we cannot know if it was sent)
   * - RUNNING -> resume polling
   * - DOWNLOADING -> retry download
   * Never resubmit.
   */
  async recover(): Promise<void> {
    const activeJobs = this.db.jobs.listActive();
    for (const job of activeJobs) {
      if (job.state === 'SUBMITTING') {
        this.db.jobs.transition(job.id, 'AMBIGUOUS', {
          errorCode: 'SUBMIT_AMBIGUOUS',
          safeErrorMessage: SAFE_ERROR_MESSAGES.SUBMIT_AMBIGUOUS,
        });
        this.logger.warn('job_recovered_ambiguous', {
          jobId: job.id,
          sku: job.skuSnapshot,
        });
        await this.emitJobUpdated(job.id);
      } else if (job.state === 'DOWNLOADING') {
        this.logger.info('job_recovered_downloading', {
          jobId: job.id,
          sku: job.skuSnapshot,
        });
      } else if (job.state === 'RUNNING') {
        this.logger.info('job_recovered_running', {
          jobId: job.id,
          sku: job.skuSnapshot,
        });
      }
    }

    this.scheduleProcessQueue();
  }

  /**
   * Creates a new video generation job or returns existing if clientRequestId was already used.
   */
  async createJob(input: CreateJobInput, employeeId: string): Promise<JobView> {
    const normalizedSku = normalizeSku(input.sku);
    if (!normalizedSku) {
      throw new PodError('INVALID_SKU');
    }

    const stagedSource = this.imageStaging.get(input.sourceToken);
    if (!stagedSource) {
      throw new PodError('INVALID_IMAGE', 'Staged image token expired or invalid');
    }

    const category = this.config.categories.find((c) => c.id === input.categoryId);
    if (!category) {
      throw new PodError('CONFIG_INVALID', 'Category not found in configuration');
    }

    if (isConceptTemplateId(input.templateId) && !isConceptPairValid(input.templateId, input.categoryId)) {
      throw new PodError(
        'INVALID_PROMPT',
        `The ${getConceptTemplateDef(input.templateId)?.label ?? 'Concept'} concept template is only available for its own category`,
      );
    }

    const isCalendar = category.promptGroup === 'calendar';
    let stagedArtwork: StagedImageRecord | null = null;
    if (isCalendar) {
      if (!input.interiorArtworkToken) {
        throw new PodError('INVALID_IMAGE', 'Interior artwork is required for Desk Calendar');
      }
      const staged = this.imageStaging.get(input.interiorArtworkToken);
      if (!staged) {
        throw new PodError('INVALID_IMAGE', 'Interior artwork token expired or invalid');
      }
      stagedArtwork = staged;
    }

    // Validate images before any import
    await this.media.validateImage(stagedSource.absPath);
    if (isCalendar && stagedArtwork) {
      await this.media.validateImage(stagedArtwork.absPath);
    }

    // Ensure template exists
    this.prompts.getTemplate(input.templateId, input.templateVersion);

    // Validate prompt override or render prompt template
    let promptText: string;
    let plan: CreativePlan | null = null;
    const promptOverridden = Boolean(input.promptOverride && input.promptOverride.trim().length > 0);

    if (isConceptTemplateId(input.templateId)) {
      const caps = await this.getCapabilities();
      const rendered = this.prompts.render({
        templateId: input.templateId,
        templateVersion: input.templateVersion,
        variables: {
          sku: normalizedSku,
          product_category: category.label,
          product_name: input.productName,
          source_image_filename: stagedSource.fileName,
          duration_seconds: input.durationSeconds,
          aspect_ratio: input.aspectRatio,
          review_style: input.reviewStyle,
        },
        categoryGroup: category.promptGroup,
        maxChars: this.config.promptMaxChars,
        supportsDuration: caps.supportedDurations.length > 0,
        supportsAspectRatio: caps.supportedAspectRatios.length > 0,
        concept: {
          plan: input.conceptPlan,
          seed: input.conceptSeed,
          forceModeId: input.conceptModeId,
        },
      });

      if (rendered.errors.length > 0 || !rendered.quality.passed) {
        const code = rendered.errors.some((e) => e.startsWith('PROMPT_TOO_LONG'))
          ? 'PROMPT_TOO_LONG'
          : 'INVALID_PROMPT';
        throw new PodError(code, rendered.errors[0] || 'Prompt rendering or quality check failed');
      }

      if (!rendered.concept?.plan) {
        throw new PodError('INVALID_PROMPT', 'Concept plan was not produced');
      }
      plan = rendered.concept.plan;

      if (promptOverridden) {
        const validated = plan && isMontagePlan(plan)
          ? this.prompts.validateClipPrompts(input.promptOverride!, plan.montage!.clips.length, this.config.promptMaxChars)
          : this.prompts.validatePrompt(input.promptOverride!, this.config.promptMaxChars);
        if (validated.errors.length > 0 || !validated.quality.passed) {
          const code = validated.errors.some((e) => e.startsWith('PROMPT_TOO_LONG'))
            ? 'PROMPT_TOO_LONG'
            : 'INVALID_PROMPT';
          throw new PodError(code, validated.errors[0] || 'Prompt quality check failed');
        }
        promptText = input.promptOverride!;
      } else {
        promptText = rendered.text;
      }
    } else {
      if (promptOverridden) {
        const validated = this.prompts.validatePrompt(input.promptOverride!, this.config.promptMaxChars);
        if (validated.errors.length > 0 || !validated.quality.passed) {
          const code = validated.errors.some((e) => e.startsWith('PROMPT_TOO_LONG'))
            ? 'PROMPT_TOO_LONG'
            : 'INVALID_PROMPT';
          throw new PodError(code, validated.errors[0] || 'Prompt quality check failed');
        }
        promptText = input.promptOverride!;
      } else {
        const caps = await this.getCapabilities();
        const rendered = this.prompts.render({
          templateId: input.templateId,
          templateVersion: input.templateVersion,
          variables: {
            sku: normalizedSku,
            product_category: category.label,
            product_name: input.productName,
            source_image_filename: stagedSource.fileName,
            duration_seconds: input.durationSeconds,
            aspect_ratio: input.aspectRatio,
            review_style: input.reviewStyle,
          },
          categoryGroup: category.promptGroup,
          maxChars: this.config.promptMaxChars,
          supportsDuration: caps.supportedDurations.length > 0,
          supportsAspectRatio: caps.supportedAspectRatios.length > 0,
        });

        if (rendered.errors.length > 0 || !rendered.quality.passed) {
          const code = rendered.errors.some((e) => e.startsWith('PROMPT_TOO_LONG'))
            ? 'PROMPT_TOO_LONG'
            : 'INVALID_PROMPT';
          throw new PodError(code, rendered.errors[0] || 'Prompt rendering or quality check failed');
        }
        promptText = rendered.text;
      }
    }

    if (input.templateId === CALENDAR_TWO_CLIP_TEMPLATE_ID && !splitTwoClipPrompt(promptText)) {
      throw new PodError('INVALID_PROMPT', 'Two-clip prompt must contain both clip A and clip B');
    }
    if (plan && isMontagePlan(plan) && !splitMontagePrompt(promptText, plan.montage!.clips.length)) {
      throw new PodError('INVALID_PROMPT', 'Montage prompt must contain every clip marker in order');
    }

    // Idempotency: return existing job if clientRequestId is already recorded
    const existing = this.db.jobs.findByIdempotencyKey(input.clientRequestId);
    if (existing) {
      return this.toJobView(existing);
    }

    // Perform async file operations before the single synchronous DB transaction
    const createdFiles: string[] = [];
    let sourceAssetFile: StoredFile | null = null;
    let artworkAssetFile: StoredFile | null = null;
    let promptSnapshotFile: StoredFile | null = null;

    const jobId = newId();
    let job: Job;
    try {
      sourceAssetFile = await this.media.importSourceImage(stagedSource.absPath, normalizedSku);
      createdFiles.push(sourceAssetFile.absPath);

      if (isCalendar && stagedArtwork) {
        artworkAssetFile = await this.media.importInteriorArtwork(stagedArtwork.absPath, normalizedSku);
        createdFiles.push(artworkAssetFile.absPath);
      }

      const snapshotLabel = plan
        ? `${input.templateVersion}${isMontagePlan(plan) ? '-montage' : `-${plan.modeId}`}`
        : (input.templateVersion || 'v1');
      promptSnapshotFile = await this.media.writePromptSnapshot(
        normalizedSku,
        snapshotLabel,
        promptText
      );
      createdFiles.push(promptSnapshotFile.absPath);

      job = this.db.transaction(() => {
        const product = this.db.products.upsertBySku({
          sku: normalizedSku,
          category: input.categoryId,
          productName: input.productName ?? null,
        });

        const sourceAsset = this.db.assets.insert({
          productId: product.id,
          jobId: null,
          role: 'source_image',
          path: sourceAssetFile!.relPath,
          mime: sourceAssetFile!.mime,
          bytes: sourceAssetFile!.bytes,
          width: sourceAssetFile!.width,
          height: sourceAssetFile!.height,
          durationMs: null,
          sha256: sourceAssetFile!.sha256,
        });

        const newJob = this.db.jobs.insert({
          id: jobId,
          productId: product.id,
          skuSnapshot: normalizedSku,
          employeeId,
          provider: 'muse',
          sourceAssetId: sourceAsset.id,
          promptTemplateId: input.templateId,
          promptTemplateVersion: input.templateVersion,
          promptSha256: promptSnapshotFile!.sha256,
          promptOverridden,
          durationSeconds: input.durationSeconds ?? null,
          aspectRatio: input.aspectRatio ?? null,
          idempotencyKey: input.clientRequestId,
          regeneratedFromJobId: null,
          creativePlan: plan,
        });

        if (isCalendar && artworkAssetFile) {
          this.db.assets.insert({
            productId: product.id,
            jobId: newJob.id,
            role: 'interior_artwork',
            path: artworkAssetFile.relPath,
            mime: artworkAssetFile.mime,
            bytes: artworkAssetFile.bytes,
            width: artworkAssetFile.width,
            height: artworkAssetFile.height,
            durationMs: null,
            sha256: artworkAssetFile.sha256,
          });
        }

        this.db.assets.insert({
          productId: product.id,
          jobId: newJob.id,
          role: 'prompt_snapshot',
          path: promptSnapshotFile!.relPath,
          mime: promptSnapshotFile!.mime,
          bytes: promptSnapshotFile!.bytes,
          width: null,
          height: null,
          durationMs: null,
          sha256: promptSnapshotFile!.sha256,
        });

        return newJob;
      });
    } catch (err) {
      // Best-effort cleanup of files if the transaction or file writing fails
      for (const filePath of createdFiles) {
        try {
          if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
        } catch {
          // ignore
        }
      }

      // Check if duplicate key from idempotency race
      const existingAfterRace = this.db.jobs.findByIdempotencyKey(input.clientRequestId);
      if (existingAfterRace) {
        return this.toJobView(existingAfterRace);
      }

      throw err;
    }

    this.logger.info('job_created', {
      jobId: job.id,
      sku: job.skuSnapshot,
      employeeId,
      ...(plan ? { conceptMode: plan.modeId } : {}),
      ...(plan && isMontagePlan(plan) ? { clips: plan.montage!.clips.length } : {}),
    });

    this.scheduleProcessQueue();
    const view = await this.toJobView(job);
    this.emit('job:updated', view);
    return view;
  }

  async listJobs(filter?: JobFilter): Promise<JobView[]> {
    const jobs = this.db.jobs.list(filter);
    const caps = await this.getCapabilities();
    return Promise.all(jobs.map((j) => this.toJobView(j, caps)));
  }

  async getJob(jobId: string): Promise<JobView> {
    const job = this.db.jobs.getById(jobId);
    if (!job) {
      throw new PodError('NOT_FOUND', 'Job not found');
    }
    return this.toJobView(job);
  }

  async retry(jobId: string, acknowledged: boolean): Promise<JobView> {
    if (!acknowledged) {
      throw new PodError('INVALID_STATE', 'Retry requires acknowledgement');
    }

    const job = this.db.jobs.getById(jobId);
    if (!job) {
      throw new PodError('NOT_FOUND', 'Job not found');
    }

    if (!canRetryJob(job)) {
      throw new PodError('INVALID_STATE', `Job in state ${job.state} (attempt ${job.attempt}) cannot be retried`);
    }

    const updated = job.errorCode === 'OUTPUT_MISSING'
      ? this.reserveOutputMissingRetry(job)
      : this.db.jobs.transition(job.id, 'QUEUED', {
          attempt: job.attempt + 1,
          errorCode: null,
          safeErrorMessage: null,
          outputMissingRecovery: false,
          retryNotBefore: null,
        });

    this.logger.info('job_retried', {
      jobId: updated.id,
      sku: updated.skuSnapshot,
      attempt: updated.attempt,
    });

    this.scheduleProcessQueue();
    await this.emitJobUpdated(updated.id);
    return this.toJobView(updated);
  }

  async regenerate(jobId: string, confirmed: boolean, clientRequestId: string): Promise<JobView> {
    if (!confirmed) {
      throw new PodError('INVALID_STATE', 'Regeneration requires confirmation');
    }

    const original = this.db.jobs.getById(jobId);
    if (!original) {
      throw new PodError('NOT_FOUND', 'Original job not found');
    }

    if (!isTerminal(original.state)) {
      throw new PodError('INVALID_STATE', 'Cannot regenerate a non-terminal job');
    }

    const originalSnapshot = this.findPromptSnapshotAsset(original);
    if (!originalSnapshot) {
      throw new PodError('INVALID_STATE', 'Original prompt snapshot missing');
    }

    const originalArtwork = this.findInteriorArtworkAsset(original);
    const product = this.db.products.getById(original.productId);
    const category = this.config.categories.find((c) => c.id === product?.category);
    const isCalendar = originalArtwork !== undefined || category?.promptGroup === 'calendar';

    if (isCalendar) {
      if (!originalArtwork) {
        throw new PodError('NOT_FOUND', 'Original interior artwork asset missing');
      }

      let artworkAbsPath: string;
      try {
        artworkAbsPath = this.media.resolve(originalArtwork.path);
      } catch {
        throw new PodError('NOT_FOUND', 'Original interior artwork file missing');
      }

      if (!fs.existsSync(artworkAbsPath)) {
        throw new PodError('NOT_FOUND', 'Original interior artwork file missing');
      }

      const calculatedSha256 = await hashFile(artworkAbsPath);
      if (calculatedSha256 !== originalArtwork.sha256) {
        throw new PodError('INVALID_IMAGE', 'Original interior artwork hash mismatch');
      }
    }

    const newJobId = newId();
    const newJob = this.db.transaction(() => {
      const inserted = this.db.jobs.insert({
        id: newJobId,
        productId: original.productId,
        skuSnapshot: original.skuSnapshot,
        employeeId: original.employeeId,
        provider: 'muse',
        sourceAssetId: original.sourceAssetId,
        promptTemplateId: original.promptTemplateId,
        promptTemplateVersion: original.promptTemplateVersion,
        promptSha256: original.promptSha256,
        promptOverridden: original.promptOverridden,
        durationSeconds: original.durationSeconds,
        aspectRatio: original.aspectRatio,
        idempotencyKey: clientRequestId,
        regeneratedFromJobId: original.id,
        creativePlan: original.creativePlan ?? null,
      });
      // The regenerated job reuses the original prompt snapshot file (same text, same sha256).
      this.db.assets.insert({
        productId: originalSnapshot.productId,
        jobId: inserted.id,
        role: 'prompt_snapshot',
        path: originalSnapshot.path,
        mime: originalSnapshot.mime,
        bytes: originalSnapshot.bytes,
        width: null,
        height: null,
        durationMs: null,
        sha256: originalSnapshot.sha256,
      });
      if (isCalendar && originalArtwork) {
        this.db.assets.insert({
          productId: originalArtwork.productId,
          jobId: inserted.id,
          role: 'interior_artwork',
          path: originalArtwork.path,
          mime: originalArtwork.mime,
          bytes: originalArtwork.bytes,
          width: originalArtwork.width,
          height: originalArtwork.height,
          durationMs: null,
          sha256: originalArtwork.sha256,
        });
      }
      return inserted;
    });

    this.logger.info('job_regenerated', {
      jobId: newJob.id,
      originalJobId: original.id,
      sku: newJob.skuSnapshot,
    });

    this.scheduleProcessQueue();
    await this.emitJobUpdated(newJob.id);
    return this.toJobView(newJob);
  }

  async resolveAmbiguous(jobId: string, resolution: 'check_again' | 'mark_failed'): Promise<JobView> {
    const job = this.db.jobs.getById(jobId);
    if (!job) {
      throw new PodError('NOT_FOUND', 'Job not found');
    }

    if (job.state !== 'AMBIGUOUS') {
      throw new PodError('INVALID_STATE', `Job is in state ${job.state}, expected AMBIGUOUS`);
    }

    if (resolution === 'check_again') {
      // Never resubmits. With a provider job id we can simply re-read the job (e.g. Muse4AI "needs_review"
      // that a person resolved in Muse4AI); without one, only an id lookup could reconcile it.
      let found: ProviderJob | null = null;
      try {
        if (job.providerJobId) {
          found = await this.provider.getJob(job.providerJobId);
        } else if (this.provider.findJobByRequestId) {
          found = await this.provider.findJobByRequestId(providerRequestId(job));
        }
      } catch {
        found = null; // Stay in AMBIGUOUS if provider query fails
      }
      if (found && (found.state === 'running' || found.state === 'queued' || found.state === 'succeeded')) {
        const updated = this.db.jobs.transition(job.id, 'RUNNING', {
          providerJobId: found.providerJobId || job.providerJobId,
          providerReferenceId: found.providerReferenceId ?? job.providerReferenceId ?? null,
          acceptedAt: job.acceptedAt ?? nowIso(),
          errorCode: null,
          safeErrorMessage: null,
        });
        this.logger.info('job_ambiguous_reconciled', {
          jobId: updated.id,
          providerJobId: updated.providerJobId,
        });
        this.scheduleProcessQueue();
        await this.emitJobUpdated(updated.id);
        return this.toJobView(updated);
      }
      if (found && (found.state === 'failed' || found.state === 'cancelled')) {
        const updated =
          found.state === 'cancelled'
            ? this.db.jobs.transition(job.id, 'CANCELLED')
            : this.db.jobs.transition(job.id, 'FAILED_PROVIDER', {
                errorCode: found.errorCode ?? 'PROVIDER_ERROR',
                safeErrorMessage: found.safeMessage ?? SAFE_ERROR_MESSAGES.PROVIDER_ERROR,
              });
        await this.emitJobUpdated(updated.id);
        return this.toJobView(updated);
      }
      // Still unknown -> stays in AMBIGUOUS
      return this.toJobView(job);
    } else {
      // resolution === 'mark_failed'
      const updated = this.db.jobs.transition(job.id, 'FAILED_PROVIDER', {
        errorCode: 'PROVIDER_ERROR',
        safeErrorMessage: 'Marked failed by user.',
      });
      this.logger.info('job_ambiguous_marked_failed', {
        jobId: updated.id,
        sku: updated.skuSnapshot,
      });
      await this.emitJobUpdated(updated.id);
      return this.toJobView(updated);
    }
  }

  async retryDownload(jobId: string): Promise<JobView> {
    const job = this.db.jobs.getById(jobId);
    if (!job) {
      throw new PodError('NOT_FOUND', 'Job not found');
    }

    if (job.state !== 'DOWNLOAD_FAILED') {
      throw new PodError('INVALID_STATE', `Job is in state ${job.state}, expected DOWNLOAD_FAILED`);
    }

    const updated = this.db.jobs.transition(job.id, 'DOWNLOADING', {
      errorCode: null,
      safeErrorMessage: null,
    });

    this.logger.info('job_retry_download', {
      jobId: updated.id,
      sku: updated.skuSnapshot,
    });

    this.scheduleProcessQueue();
    await this.emitJobUpdated(updated.id);
    return this.toJobView(updated);
  }

  private reserveSavedMontageExport(job: Job): Job {
    const result = savedMontageResult(job);
    if (!result) throw new PodError('INVALID_STATE', 'No saved shots are available for this montage.');
    return this.db.jobs.transition(job.id, 'DOWNLOADING', {
      partialMontageResult: result,
      retryNotBefore: null,
      outputMissingRecovery: false,
      errorCode: null,
      safeErrorMessage: null,
    });
  }

  async useSavedClips(jobId: string): Promise<JobView> {
    const job = this.db.jobs.getById(jobId);
    if (!job) throw new PodError('NOT_FOUND', 'Job not found');
    if (job.partialMontageResult) {
      if (job.state === 'DOWNLOAD_FAILED') return this.retryDownload(jobId);
      if (job.state === 'DOWNLOADING' || job.state === 'SUCCEEDED') return this.toJobView(job);
    }
    if (!canUseSavedClips(job)) throw new PodError('INVALID_STATE', 'This job has no saved shots available for export.');
    const updated = this.reserveSavedMontageExport(job);
    this.logger.info('job_saved_montage_reserved', { jobId: job.id, sku: job.skuSnapshot, clips: updated.partialMontageResult!.includedClipIndices.length });
    this.scheduleProcessQueue();
    await this.emitJobUpdated(jobId);
    return this.toJobView(this.db.jobs.getById(jobId)!);
  }

  private async handleSavedMontageExport(job: Job): Promise<void> {
    const result = job.partialMontageResult!;
    const outputPath = this.media.newTempPath();
    try {
      const inputs = [];
      for (const index of result.includedClipIndices) {
        const clip = job.segmentClips[index];
        const planned = job.creativePlan?.montage?.clips[index];
        if (!clip || !planned) throw new PodError('NOT_FOUND', 'A saved shot is missing from this montage.');
        const absPath = this.media.resolve(clip.path);
        if (!fs.existsSync(absPath) || await hashFile(absPath) !== clip.sha256) {
          throw new PodError('NOT_FOUND', 'A saved shot is missing or has changed. Restore the original clip and retry the export.');
        }
        inputs.push({ path: absPath, fromSec: planned.window.from, toSec: planned.window.to });
      }
      const exported = await this.stitcher.stitchClips({ inputs, outputPath, savedClips: inputs.length <= 2 });
      const updated = exported ? this.db.jobs.update(job.id, {
        partialMontageResult: { ...result, outputDurationSeconds: exported.durationSeconds, windows: exported.windows },
      }) : job;
      await this.storeCompletedVideo(updated, outputPath, job.segmentClips, true, null);
    } catch (err) {
      const current = this.db.jobs.getById(job.id);
      if (current?.state === 'DOWNLOADING') {
        this.db.jobs.transition(job.id, 'DOWNLOAD_FAILED', {
          errorCode: err instanceof PodError ? err.code : 'VIDEO_STITCH_FAILED',
          safeErrorMessage: err instanceof PodError ? err.safeMessage : SAFE_ERROR_MESSAGES.VIDEO_STITCH_FAILED,
        });
        this.logger.error('saved_montage_export_failed', { jobId: job.id, sku: job.skuSnapshot });
        await this.emitJobUpdated(job.id);
      }
    } finally {
      removeQuietly(outputPath);
    }
  }

  async cancel(jobId: string): Promise<JobView> {
    const job = this.db.jobs.getById(jobId);
    if (!job) {
      throw new PodError('NOT_FOUND', 'Job not found');
    }

    if (job.state !== 'QUEUED' && job.state !== 'RUNNING') {
      throw new PodError('INVALID_STATE', `Cannot cancel job in state ${job.state}`);
    }

    const localRecoveryWait = job.state === 'QUEUED' && job.outputMissingRecovery && job.retryNotBefore !== null;
    if (!localRecoveryWait && !(await this.getCapabilities()).canCancel) {
      throw new PodError('INVALID_STATE', 'Cancellation is not supported by the provider');
    }

    if (job.state === 'RUNNING' && job.providerJobId && this.provider.cancelJob) {
      try {
        await this.provider.cancelJob(job.providerJobId);
      } catch (err: unknown) {
        const code = err instanceof PodError ? err.code : 'PROVIDER_ERROR';
        this.logger.warn('job_cancel_provider_failed', {
          jobId: job.id,
          code,
        });
        throw new PodError('PROVIDER_ERROR', 'Failed to cancel job with provider');
      }
    }

    const updated = this.db.jobs.transition(job.id, 'CANCELLED', { retryNotBefore: null, outputMissingRecovery: false });
    this.abortSleep();
    this.logger.info('job_cancelled', {
      jobId: updated.id,
      sku: updated.skuSnapshot,
    });
    await this.emitJobUpdated(updated.id);
    return this.toJobView(updated);
  }

  setReview(jobId: string, status: ReviewStatus): JobView {
    const job = this.db.jobs.getById(jobId);
    if (!job) {
      throw new PodError('NOT_FOUND', 'Job not found');
    }

    const updated = this.db.jobs.update(job.id, { reviewStatus: status });
    void this.emitJobUpdated(updated.id);
    return this.toJobViewSync(updated);
  }

  stop(): void {
    this.stopped = true;
    this.abortSleep();
  }

  private abortSleep(): void {
    if (this.sleepAbortController) {
      this.sleepAbortController.abort();
      this.sleepAbortController = null;
    }
  }

  private async sleep(ms: number): Promise<void> {
    if (ms <= 0) return;
    this.sleepAbortController = new AbortController();
    const { signal } = this.sleepAbortController;

    return new Promise<void>((resolve) => {
      const timeout = setTimeout(() => {
        resolve();
      }, ms);

      signal.addEventListener('abort', () => {
        clearTimeout(timeout);
        resolve();
      });
    }).finally(() => {
      this.sleepAbortController = null;
    });
  }

  private scheduleProcessQueue(): void {
    this.hasPendingWork = true;
    if (this.isProcessing || this.stopped) return;
    void this.processQueue();
  }

  /**
   * Authoritative single-flight worker loop: at most `maxConcurrent` (1) provider generation.
   */
  private async processQueue(): Promise<void> {
    if (this.isProcessing || this.stopped) return;
    this.isProcessing = true;

    try {
      while (!this.stopped) {
        this.hasPendingWork = false;
        const activeJobs = this.db.jobs.listActive();

        // 1. Process any job currently in DOWNLOADING state
        const downloadingJob = activeJobs.find((j) => j.state === 'DOWNLOADING');
        if (downloadingJob) {
          try {
            await this.handleDownloading(downloadingJob);
          } catch (err) {
            this.logger.error('download_handler_error', {
              jobId: downloadingJob.id,
              error: (err as PodError)?.code ?? 'DOWNLOAD_FAILED',
            });
            try {
              this.db.jobs.transition(downloadingJob.id, 'DOWNLOAD_FAILED', {
                errorCode: 'DOWNLOAD_FAILED',
                safeErrorMessage: SAFE_ERROR_MESSAGES.DOWNLOAD_FAILED,
              });
              await this.emitJobUpdated(downloadingJob.id);
            } catch {
              // ignore
            }
            await this.sleep(100);
          }
          continue;
        }

        // 2. Poll any job currently in RUNNING state
        const runningJob = activeJobs.find((j) => j.state === 'RUNNING');
        if (runningJob) {
          try {
            await this.handleRunning(runningJob);
          } catch (err) {
            this.logger.error('running_handler_error', {
              jobId: runningJob.id,
              error: (err as PodError)?.code ?? 'PROVIDER_ERROR',
            });
            // RUNNING stays RUNNING per spec, backoff sleep so loop doesn't spin
            await this.sleep(250);
          }
          continue;
        }

        // 3. Handle leftover SUBMITTING job (reconcile to AMBIGUOUS)
        const submittingJob = activeJobs.find((j) => j.state === 'SUBMITTING');
        if (submittingJob) {
          try {
            this.db.jobs.transition(submittingJob.id, 'AMBIGUOUS', {
              errorCode: 'SUBMIT_AMBIGUOUS',
              safeErrorMessage: SAFE_ERROR_MESSAGES.SUBMIT_AMBIGUOUS,
            });
            await this.emitJobUpdated(submittingJob.id);
          } catch (err) {
            this.logger.error('submitting_reconcile_error', {
              jobId: submittingJob.id,
              error: (err as PodError)?.code ?? 'DB_ERROR',
            });
            await this.sleep(100);
          }
          continue;
        }

        // 4. Submit oldest QUEUED job (single flight: at most 1 generation)
        const queued = activeJobs.filter((j) => j.state === 'QUEUED');
        const queuedJob = queued.find((j) => !j.retryNotBefore || Date.parse(j.retryNotBefore) <= Date.now());
        if (queuedJob) {
          try {
            await this.handleSubmit(queuedJob);
          } catch (err) {
            this.logger.error('submit_handler_error', {
              jobId: queuedJob.id,
              error: (err as PodError)?.code ?? 'PROVIDER_ERROR',
            });
            try {
              const current = this.db.jobs.getById(queuedJob.id);
              if (current?.state === 'SUBMITTING') {
                this.db.jobs.transition(current.id, 'AMBIGUOUS', {
                  errorCode: 'SUBMIT_AMBIGUOUS',
                  safeErrorMessage: SAFE_ERROR_MESSAGES.SUBMIT_AMBIGUOUS,
                });
                await this.emitJobUpdated(current.id);
              } else if (current?.state === 'QUEUED') {
                this.db.jobs.transition(current.id, 'FAILED_RETRYABLE', {
                  errorCode: 'PROVIDER_ERROR',
                  safeErrorMessage: SAFE_ERROR_MESSAGES.PROVIDER_ERROR,
                });
                await this.emitJobUpdated(current.id);
              }
            } catch {
              // ignore
            }
            await this.sleep(100);
          }
          continue;
        }

        if (queued.length > 0) {
          const next = Math.min(...queued.map((j) => Date.parse(j.retryNotBefore!)));
          await this.sleep(Math.max(1, next - Date.now()));
          continue;
        }

        // If more work was scheduled while finishing up, check again
        if (this.hasPendingWork) {
          continue;
        }

        // No more active jobs to process
        break;
      }
    } catch (err) {
      this.logger.error('worker_loop_error', { error: String(err) });
    } finally {
      this.isProcessing = false;
      if (this.hasPendingWork && !this.stopped) {
        this.scheduleProcessQueue();
      }
    }
  }

  /**
   * Prompt snapshot for a job. Regenerated jobs created before the snapshot row was copied have none of
   * their own, so walk back through `regeneratedFromJobId` (bounded). The caller still verifies sha256.
   */
  private findPromptSnapshotAsset(job: Job): Asset | undefined {
    let current: Job | undefined = job;
    for (let depth = 0; current && depth < 10; depth++) {
      const found = this.db.assets.listByJob(current.id).find((a) => a.role === 'prompt_snapshot');
      if (found) return found;
      if (!current.regeneratedFromJobId) return undefined;
      current = this.db.jobs.getById(current.regeneratedFromJobId) ?? undefined;
    }
    return undefined;
  }

  /**
   * Interior artwork asset for a job. For regenerated jobs, walk back through `regeneratedFromJobId`
   * if needed (though regenerate inserts an interior_artwork asset for the new job).
   */
  private findInteriorArtworkAsset(job: Job): Asset | undefined {
    let current: Job | undefined = job;
    for (let depth = 0; current && depth < 10; depth++) {
      const found = this.db.assets.listByJob(current.id).find((a) => a.role === 'interior_artwork');
      if (found) return found;
      if (!current.regeneratedFromJobId) return undefined;
      current = this.db.jobs.getById(current.regeneratedFromJobId) ?? undefined;
    }
    return undefined;
  }

  /**
   * Determines if a job is a calendar job and finds its interior artwork asset.
   * A job is a calendar job if it already has an interior_artwork asset or its current category promptGroup is 'calendar'.
   */
  private jobCalendarInfo(job: Job): { isCalendar: boolean; artwork: Asset | undefined } {
    const artwork = this.db.assets.listByJob(job.id).find((a) => a.role === 'interior_artwork');
    const product = this.db.products.getById(job.productId);
    const category = this.config.categories.find((c) => c.id === product?.category);
    const isCalendar = artwork !== undefined || category?.promptGroup === 'calendar';
    return { isCalendar, artwork };
  }

  private async handleSubmit(job: Job): Promise<void> {
    // 1. Resolve source asset file BEFORE transitioning to SUBMITTING
    const sourceAsset = this.db.assets.getById(job.sourceAssetId);
    let sourceAbsPath: string | null = null;
    if (sourceAsset) {
      const p = this.media.resolve(sourceAsset.path);
      if (fs.existsSync(p)) {
        sourceAbsPath = p;
      }
    }
    if (!sourceAsset || !sourceAbsPath) {
      this.db.jobs.transition(job.id, 'FAILED_RETRYABLE', {
        errorCode: 'NOT_FOUND',
        safeErrorMessage: 'Source image asset missing',
      });
      await this.emitJobUpdated(job.id);
      return;
    }

    // 2. Resolve and verify prompt snapshot text BEFORE transitioning to SUBMITTING
    const promptAsset = this.findPromptSnapshotAsset(job);
    let promptText: string | null = null;
    if (promptAsset) {
      const promptAbsPath = this.media.resolve(promptAsset.path);
      try {
        if (fs.existsSync(promptAbsPath)) {
          promptText = fs.readFileSync(promptAbsPath, 'utf-8');
        }
      } catch {
        promptText = null;
      }
    }

    if (promptText === null || !promptAsset) {
      this.db.jobs.transition(job.id, 'FAILED_RETRYABLE', {
        errorCode: 'INVALID_PROMPT',
        safeErrorMessage: 'Prompt snapshot file unreadable or missing',
      });
      await this.emitJobUpdated(job.id);
      return;
    }

    if (promptText.trim().length === 0) {
      this.db.jobs.transition(job.id, 'FAILED_RETRYABLE', {
        errorCode: 'INVALID_PROMPT',
        safeErrorMessage: 'Prompt text is empty',
      });
      await this.emitJobUpdated(job.id);
      return;
    }

    const calculatedSha256 = crypto.createHash('sha256').update(promptText, 'utf-8').digest('hex');
    if (calculatedSha256 !== job.promptSha256) {
      this.db.jobs.transition(job.id, 'FAILED_RETRYABLE', {
        errorCode: 'INVALID_PROMPT',
        safeErrorMessage: 'Prompt snapshot hash mismatch',
      });
      await this.emitJobUpdated(job.id);
      return;
    }

    // 2b. Fit the reference image into the provider upload limit BEFORE SUBMITTING (failure => not sent).
    // Calendar jobs where Muse draws the interior page send ONE board image: cover left, interior artwork right.
    // Two-clip jobs: clip A sends the cover with prompt A; clip B sends ONLY the interior artwork with prompt B.
    let promptToSend = promptText;
    if (isTwoClipJob(job)) {
      const parts = splitTwoClipPrompt(promptText);
      if (!parts) {
        this.db.jobs.transition(job.id, 'FAILED_RETRYABLE', {
          errorCode: 'INVALID_PROMPT',
          safeErrorMessage: 'Two-clip prompt must contain both clip A and clip B',
        });
        await this.emitJobUpdated(job.id);
        return;
      }
      promptToSend = job.segment >= 1 ? parts.b : parts.a;
    } else if (isMontageJob(job)) {
      const parts = splitMontagePrompt(promptText, clipCountOf(job));
      if (!parts || job.segment >= parts.length) {
        this.db.jobs.transition(job.id, 'FAILED_RETRYABLE', {
          errorCode: 'INVALID_PROMPT',
          safeErrorMessage: 'Montage prompt must contain every clip marker in order',
        });
        await this.emitJobUpdated(job.id);
        return;
      }
      promptToSend = parts[job.segment]!;
    }

    let upload: PreparedUploadImage;
    let boardPath: string | null = null;
    try {
      let refPath = sourceAbsPath;
      let refName = path.basename(sourceAsset.path);
      if (isTwoClipJob(job) && job.segment >= 1) {
        const artwork = this.jobCalendarInfo(job).artwork;
        const artworkAbs = artwork ? this.media.resolve(artwork.path) : null;
        if (!artwork || !artworkAbs || !fs.existsSync(artworkAbs)) {
          throw new PodError('NOT_FOUND', 'Interior artwork file missing');
        }
        refPath = artworkAbs;
        refName = path.basename(artwork.path);
      } else if (isAiInteriorJob(job)) {
        const artwork = this.jobCalendarInfo(job).artwork;
        const artworkAbs = artwork ? this.media.resolve(artwork.path) : null;
        if (!artworkAbs || !fs.existsSync(artworkAbs)) {
          throw new PodError('NOT_FOUND', 'Interior artwork file missing');
        }
        if (!this.boardRenderer) {
          throw new PodError('INVALID_IMAGE', 'Reference board renderer unavailable');
        }
        boardPath = this.media.newTempPath();
        buildReferenceBoard({
          coverPath: sourceAbsPath,
          interiorPath: artworkAbs,
          outPath: boardPath,
          renderer: this.boardRenderer,
        });
        refPath = boardPath;
        refName = `${job.skuSnapshot}-reference-board.jpg`;
        this.logger.info('calendar_reference_board_built', { jobId: job.id, sku: job.skuSnapshot });
      }
      const caps = await this.getCapabilities();
      upload = await prepareUploadImage({
        srcPath: refPath,
        fileName: refName,
        maxBytes: caps.maxUploadBytes,
        newTempPath: () => this.media.newTempPath(),
        encoder: this.imageEncoder,
      });
    } catch (err) {
      removeQuietly(boardPath);
      const code = err instanceof PodError ? err.code : 'INVALID_IMAGE';
      this.db.jobs.transition(job.id, 'FAILED_RETRYABLE', {
        errorCode: code,
        safeErrorMessage: err instanceof PodError ? err.safeMessage : SAFE_ERROR_MESSAGES.INVALID_IMAGE,
      });
      this.logger.warn('source_image_prepare_failed', { jobId: job.id, sku: job.skuSnapshot, code });
      await this.emitJobUpdated(job.id);
      return;
    }
    if (upload.transcoded) {
      this.logger.info('source_image_transcoded', {
        jobId: job.id,
        sku: job.skuSnapshot,
        originalBytes: upload.originalBytes,
        uploadBytes: upload.uploadBytes,
        width: upload.width,
        height: upload.height,
        quality: upload.quality,
      });
    }

    try {
      // Preparation is asynchronous: Cancel/Stop must win before a request is reserved or sent.
      const current = this.db.jobs.getById(job.id);
      if (this.stopped || current?.state !== 'QUEUED' || current.attempt !== job.attempt) return;
      await this.submitPrepared(job, upload, promptToSend);
    } finally {
      upload.cleanup();
      removeQuietly(boardPath);
    }
  }

  /** A new attempt is reserved durably before it can reach the provider. */
  private reserveOutputMissingRetry(job: Job): Job {
    return this.db.jobs.transition(job.id, 'QUEUED', {
      attempt: Math.max(1, job.attempt) + 1,
      outputMissingRecovery: true,
      retryNotBefore: new Date(Date.now() + this.outputMissingRetryDelayMs).toISOString(),
      providerJobId: null,
      providerReferenceId: null,
      providerAssetId: null,
      submitIntentAt: null,
      acceptedAt: null,
      completedAt: null,
      errorCode: null,
      safeErrorMessage: null,
    });
  }

  /** Called only for a confirmed terminal provider reply, never for a transport exception. */
  private async recoverOutputMissing(job: Job, result: ProviderJob): Promise<void> {
    const current = this.db.jobs.getById(job.id);
    if (!current || (current.state !== 'SUBMITTING' && current.state !== 'RUNNING')) return;
    const exhausted = current.attempt >= OUTPUT_MISSING_MAX_ATTEMPTS;
    const updated = this.db.transaction(() => {
      const failed = this.db.jobs.transition(current.id, 'FAILED_PROVIDER', {
        providerJobId: result.providerJobId || current.providerJobId,
        providerReferenceId: result.providerReferenceId ?? current.providerReferenceId,
        providerAssetId: null,
        retryNotBefore: null,
        errorCode: 'OUTPUT_MISSING',
        safeErrorMessage: exhausted
          ? `Muse did not create a video after ${current.attempt} attempts. ${current.segmentClips.length > 0 ? "Completed clips were kept." : "No shots were completed."}`
          : SAFE_ERROR_MESSAGES.OUTPUT_MISSING,
      });
      if (!exhausted) return this.reserveOutputMissingRetry(failed);
      if (!isMontageJob(failed)) return failed;
      const recorded = this.db.jobs.update(failed.id, {
        failedMontageClips: [...(failed.failedMontageClips ?? []), {
          index: failed.segment,
          attempts: failed.attempt,
          reason: 'OUTPUT_MISSING',
          providerJobId: failed.providerJobId,
        }],
      });
      if (recorded.segment < clipCountOf(recorded) - 1) return this.queueNextMontageClip(recorded);
      if (savedMontageResult(recorded)) return this.reserveSavedMontageExport(recorded);
      return this.db.jobs.update(recorded.id, {
        safeErrorMessage: `Muse did not create any video. All ${clipCountOf(recorded)} shots were tried; each failed shot used its initial attempt and ${OUTPUT_MISSING_MAX_ATTEMPTS - 1} retries.`,
      });
    });
    this.pollAttempt = 0;
    this.jobProgress.delete(job.id);
    this.logger.info(updated.segment !== current.segment ? 'montage_shot_skipped' : updated.partialMontageResult ? 'job_saved_montage_reserved' : exhausted ? 'job_output_missing_exhausted' : 'job_output_missing_retry_scheduled', {
      jobId: job.id, sku: job.skuSnapshot, segment: job.segment,
      attempt: exhausted ? current.attempt : updated.attempt,
      ...(updated.segment !== current.segment ? { nextSegment: updated.segment } : {}),
      failedProviderJobId: result.providerJobId || current.providerJobId,
    });
    await this.emitJobUpdated(updated.id);
  }

  private async submitPrepared(job: Job, upload: PreparedUploadImage, promptText: string): Promise<void> {
    // 3. Persist SUBMITTING + submitIntentAt before calling provider.generateVideo
    const now = nowIso();
    const updated = this.db.jobs.transition(job.id, 'SUBMITTING', {
      submitIntentAt: now,
      attempt: job.attempt === 0 ? 1 : job.attempt,
      retryNotBefore: null,
    });
    this.logger.info('job_submitting', {
      jobId: updated.id,
      sku: updated.skuSnapshot,
      ...(clipCountOf(updated) > 1 ? { segment: updated.segment } : {}),
      attempt: updated.attempt,
      retry: Math.max(0, updated.attempt - 1),
    });
    await this.emitJobUpdated(updated.id);

    try {
      const res = await this.provider.generateVideo({
        sku: updated.skuSnapshot,
        sourceImagePath: upload.path,
        sourceFileName: upload.fileName,
        prompt: promptText,
        requestId: providerRequestId(updated),
        durationSeconds: updated.durationSeconds ?? undefined,
        aspectRatio: updated.aspectRatio ?? undefined,
      });

      if (res.state === 'ambiguous') {
        this.db.jobs.transition(updated.id, 'AMBIGUOUS', {
          providerJobId: res.providerJobId || null,
          providerReferenceId: res.providerReferenceId || null,
          errorCode: 'SUBMIT_AMBIGUOUS',
          safeErrorMessage: SAFE_ERROR_MESSAGES.SUBMIT_AMBIGUOUS,
        });
        this.logger.warn('job_submit_ambiguous', {
          jobId: updated.id,
          sku: updated.skuSnapshot,
        });
      } else if (res.state === 'failed') {
        const code = res.errorCode ?? 'PROVIDER_ERROR';
        if (code === 'OUTPUT_MISSING') {
          await this.recoverOutputMissing(updated, res);
          return;
        }
        if (code === 'QUOTA_LIMITED') {
          this.db.jobs.transition(updated.id, 'FAILED_QUOTA', {
            providerJobId: res.providerJobId || null,
            providerReferenceId: res.providerReferenceId || null,
            errorCode: 'QUOTA_LIMITED',
            safeErrorMessage: res.safeMessage ?? SAFE_ERROR_MESSAGES.QUOTA_LIMITED,
          });
        } else if (code === 'CONTENT_REFUSED') {
          this.db.jobs.transition(updated.id, 'FAILED_REFUSED', {
            providerJobId: res.providerJobId || null,
            providerReferenceId: res.providerReferenceId || null,
            errorCode: 'CONTENT_REFUSED',
            safeErrorMessage: res.safeMessage ?? SAFE_ERROR_MESSAGES.CONTENT_REFUSED,
          });
        } else {
          this.db.jobs.transition(updated.id, 'FAILED_PROVIDER', {
            providerJobId: res.providerJobId || null,
            providerReferenceId: res.providerReferenceId || null,
            errorCode: code,
            safeErrorMessage: res.safeMessage ?? SAFE_ERROR_MESSAGES.PROVIDER_ERROR,
          });
        }
      } else {
        // Confirmed acceptance: running or queued
        this.pollAttempt = 0;
        this.db.jobs.transition(updated.id, 'RUNNING', {
          providerJobId: res.providerJobId,
          providerReferenceId: res.providerReferenceId ?? null,
          acceptedAt: nowIso(),
        });
        this.logger.info('job_running', {
          jobId: updated.id,
          sku: updated.skuSnapshot,
        });
      }
      await this.emitJobUpdated(updated.id);
    } catch (err: unknown) {
      if (err instanceof ProviderError) {
        if (err.code === 'QUOTA_LIMITED') {
          this.db.jobs.transition(updated.id, 'FAILED_QUOTA', {
            errorCode: 'QUOTA_LIMITED',
            safeErrorMessage: err.safeMessage,
          });
        } else if (err.code === 'CONTENT_REFUSED') {
          this.db.jobs.transition(updated.id, 'FAILED_REFUSED', {
            errorCode: 'CONTENT_REFUSED',
            safeErrorMessage: err.safeMessage,
          });
        } else if (err.phase === 'before_submit') {
          this.db.jobs.transition(updated.id, 'FAILED_RETRYABLE', {
            errorCode: err.code,
            safeErrorMessage: err.safeMessage,
          });
        } else {
          // after_submit or unknown -> AMBIGUOUS (never automatic resubmit)
          this.db.jobs.transition(updated.id, 'AMBIGUOUS', {
            errorCode: 'SUBMIT_AMBIGUOUS',
            safeErrorMessage: SAFE_ERROR_MESSAGES.SUBMIT_AMBIGUOUS,
          });
        }
      } else {
        this.db.jobs.transition(updated.id, 'AMBIGUOUS', {
          errorCode: 'SUBMIT_AMBIGUOUS',
          safeErrorMessage: SAFE_ERROR_MESSAGES.SUBMIT_AMBIGUOUS,
        });
      }
      await this.emitJobUpdated(updated.id);
    }
  }

  private async handleRunning(job: Job): Promise<void> {
    if (!job.providerJobId) {
      this.db.jobs.transition(job.id, 'AMBIGUOUS', {
        errorCode: 'SUBMIT_AMBIGUOUS',
        safeErrorMessage: SAFE_ERROR_MESSAGES.SUBMIT_AMBIGUOUS,
      });
      await this.emitJobUpdated(job.id);
      return;
    }

    try {
      const providerJob = await this.provider.getJob(job.providerJobId);

      // Clear any prior transient connection error note on successful poll
      if (job.safeErrorMessage) {
        this.db.jobs.update(job.id, {
          safeErrorMessage: null,
          errorCode: null,
        });
        job.safeErrorMessage = null;
        job.errorCode = null;
      }

      if (typeof providerJob.progress === 'number') {
        this.jobProgress.set(job.id, providerJob.progress);
        await this.emitJobUpdated(job.id);
      }

      if (providerJob.state === 'running' || providerJob.state === 'queued') {
        const delay = nextPollDelay(
          this.pollAttempt,
          this.config.pollIntervalMs,
          this.config.pollMaxIntervalMs
        );
        this.pollAttempt++;
        await this.sleep(delay);
        return;
      }

      this.pollAttempt = 0;
      this.jobProgress.delete(job.id);

      if (providerJob.state === 'succeeded') {
        this.db.jobs.transition(job.id, 'DOWNLOADING', {
          providerAssetId: providerJob.providerAssetId ?? null,
        });
        this.logger.info('job_generating_completed', {
          jobId: job.id,
          sku: job.skuSnapshot,
        });
        await this.emitJobUpdated(job.id);
      } else if (providerJob.state === 'failed') {
        const code = providerJob.errorCode ?? 'PROVIDER_ERROR';
        if (code === 'OUTPUT_MISSING') {
          await this.recoverOutputMissing(job, providerJob);
          return;
        }
        if (code === 'QUOTA_LIMITED') {
          this.db.jobs.transition(job.id, 'FAILED_QUOTA', {
            errorCode: 'QUOTA_LIMITED',
            safeErrorMessage: providerJob.safeMessage ?? SAFE_ERROR_MESSAGES.QUOTA_LIMITED,
          });
        } else if (code === 'CONTENT_REFUSED') {
          this.db.jobs.transition(job.id, 'FAILED_REFUSED', {
            errorCode: 'CONTENT_REFUSED',
            safeErrorMessage: providerJob.safeMessage ?? SAFE_ERROR_MESSAGES.CONTENT_REFUSED,
          });
        } else {
          this.db.jobs.transition(job.id, 'FAILED_PROVIDER', {
            errorCode: code,
            safeErrorMessage: providerJob.safeMessage ?? SAFE_ERROR_MESSAGES.PROVIDER_ERROR,
          });
        }
        await this.emitJobUpdated(job.id);
      } else if (providerJob.state === 'cancelled') {
        this.db.jobs.transition(job.id, 'CANCELLED');
        await this.emitJobUpdated(job.id);
      } else {
        // 'ambiguous' (e.g. Muse4AI needs_review) or any state we cannot interpret: stop polling and let a
        // person check — never resubmit.
        this.db.jobs.transition(job.id, 'AMBIGUOUS', {
          errorCode: providerJob.errorCode ?? 'SUBMIT_AMBIGUOUS',
          safeErrorMessage: providerJob.safeMessage ?? SAFE_ERROR_MESSAGES.SUBMIT_AMBIGUOUS,
        });
        this.logger.warn('job_poll_ambiguous', { jobId: job.id, sku: job.skuSnapshot });
        await this.emitJobUpdated(job.id);
      }
    } catch (err: unknown) {
      if (err instanceof ProviderError) {
        if (err.code === 'QUOTA_LIMITED') {
          this.pollAttempt = 0;
          this.jobProgress.delete(job.id);
          this.db.jobs.transition(job.id, 'FAILED_QUOTA', {
            errorCode: 'QUOTA_LIMITED',
            safeErrorMessage: err.safeMessage,
          });
          await this.emitJobUpdated(job.id);
          return;
        }
        if (err.code === 'CONTENT_REFUSED') {
          this.pollAttempt = 0;
          this.jobProgress.delete(job.id);
          this.db.jobs.transition(job.id, 'FAILED_REFUSED', {
            errorCode: 'CONTENT_REFUSED',
            safeErrorMessage: err.safeMessage,
          });
          await this.emitJobUpdated(job.id);
          return;
        }
        if (err.code === 'NOT_FOUND' || (err as { statusCode?: number }).statusCode === 404) {
          this.pollAttempt = 0;
          this.jobProgress.delete(job.id);
          this.db.jobs.transition(job.id, 'AMBIGUOUS', {
            errorCode: 'NOT_FOUND',
            safeErrorMessage: 'Provider job not found during polling — state ambiguous',
          });
          await this.emitJobUpdated(job.id);
          return;
        }
      }

      // Transient polling error (bridge down, timeout, 5xx, network drop, etc.):
      // Keep the job RUNNING, record a safe note, and back off
      const note = 'Connection to the Muse bridge lost — still checking';
      this.db.jobs.update(job.id, {
        safeErrorMessage: note,
      });
      job.safeErrorMessage = note;
      await this.emitJobUpdated(job.id);

      const delay = nextPollDelay(
        this.pollAttempt,
        this.config.pollIntervalMs,
        this.config.pollMaxIntervalMs
      );
      this.pollAttempt++;
      await this.sleep(delay);
    }
  }

  /** Saves clip A under `<sku>/segments/` and re-queues the same job for clip B. */
  private async finishClipA(job: Job, downloadedPath: string): Promise<void> {
    try {
      // SKU folders are `<root>/<normalized sku>`; skuSnapshot is already normalized.
      const rel = `${job.skuSnapshot}/segments/${job.id}-a.mp4`;
      fs.mkdirSync(path.join(this.media.skuDir(job.skuSnapshot), 'segments'), { recursive: true });
      const abs = this.media.resolve(rel);
      fs.copyFileSync(downloadedPath, abs);
      this.db.jobs.transition(job.id, 'QUEUED', {
        segment: 1,
        segmentAPath: rel,
        providerJobId: null,
        providerReferenceId: null,
        providerAssetId: null,
        submitIntentAt: null,
        acceptedAt: null,
        errorCode: null,
        safeErrorMessage: null,
        attempt: 0,
        outputMissingRecovery: false,
        retryNotBefore: null,
      });
      this.logger.info('two_clip_segment_a_saved', { jobId: job.id, sku: job.skuSnapshot });
    } catch {
      this.db.jobs.transition(job.id, 'DOWNLOAD_FAILED', {
        errorCode: 'DOWNLOAD_FAILED',
        safeErrorMessage: SAFE_ERROR_MESSAGES.DOWNLOAD_FAILED,
      });
      this.logger.error('two_clip_segment_a_store_failed', { jobId: job.id, sku: job.skuSnapshot });
    }
    await this.emitJobUpdated(job.id);
    this.scheduleProcessQueue();
  }

  private queueNextMontageClip(job: Job): Job {
    return this.db.jobs.transition(job.id, 'QUEUED', {
      segment: job.segment + 1,
      segmentClips: job.segmentClips,
      providerJobId: null,
      providerReferenceId: null,
      providerAssetId: null,
      submitIntentAt: null,
      acceptedAt: null,
      errorCode: null,
      safeErrorMessage: null,
      attempt: 0,
      outputMissingRecovery: false,
      retryNotBefore: null,
    });
  }

  private async finishMontageClip(job: Job, downloadedPath: string): Promise<void> {
    const count = clipCountOf(job);
    const rel = `${job.skuSnapshot}/segments/${job.id}-${job.segment + 1}.mp4`;
    try {
      fs.mkdirSync(path.join(this.media.skuDir(job.skuSnapshot), 'segments'), { recursive: true });
      const abs = this.media.resolve(rel);
      fs.copyFileSync(downloadedPath, abs);
      const sha256 = await hashFile(abs);
      const segmentClips = Array.from({ length: clipCountOf(job) }, (_, index) => job.segmentClips[index] ?? null);
      segmentClips[job.segment] = { path: rel, providerJobId: job.providerJobId, providerAssetId: job.providerAssetId, sha256 };
      const saved = this.db.jobs.update(job.id, { segmentClips });
      this.queueNextMontageClip(saved);
      this.logger.info('montage_clip_saved', { jobId: job.id, sku: job.skuSnapshot, clip: job.segment + 1, clips: count });
    } catch {
      this.db.jobs.transition(job.id, 'DOWNLOAD_FAILED', { errorCode: 'DOWNLOAD_FAILED', safeErrorMessage: SAFE_ERROR_MESSAGES.DOWNLOAD_FAILED });
      this.logger.error('montage_clip_store_failed', { jobId: job.id, sku: job.skuSnapshot });
    }
    await this.emitJobUpdated(job.id);
    this.scheduleProcessQueue();
  }

  private async handleDownloading(job: Job): Promise<void> {
    if (job.partialMontageResult) {
      await this.handleSavedMontageExport(job);
      return;
    }
    if (!job.providerJobId) {
      this.db.jobs.transition(job.id, 'DOWNLOAD_FAILED', {
        errorCode: 'DOWNLOAD_FAILED',
        safeErrorMessage: 'Missing provider job ID for download',
      });
      await this.emitJobUpdated(job.id);
      return;
    }

    const tempPartPath = this.media.newTempPath();
    let processedTempPath: string | null = null;

    try {
      // 1. Download output to temp file
      try {
        await this.provider.downloadOutput(job.providerJobId, tempPartPath, this.config.maxVideoBytes);
      } catch (err: unknown) {
        const code = err instanceof ProviderError ? err.code : 'DOWNLOAD_FAILED';
        const safeMessage = err instanceof PodError ? err.safeMessage : SAFE_ERROR_MESSAGES.DOWNLOAD_FAILED;
        this.db.jobs.transition(job.id, 'DOWNLOAD_FAILED', {
          errorCode: code,
          safeErrorMessage: safeMessage,
        });
        this.logger.error('job_download_failed', {
          jobId: job.id,
          sku: job.skuSnapshot,
          code,
        });
        await this.emitJobUpdated(job.id);
        return;
      }

      // Two-clip calendar job, clip A done: keep it in the library and queue clip B (no new generation of A).
      if (isTwoClipJob(job) && job.segment === 0) {
        await this.finishClipA(job, tempPartPath);
        return;
      }

      if (isMontageJob(job) && job.segment < clipCountOf(job) - 1) {
        await this.finishMontageClip(job, tempPartPath);
        return;
      }

      // Check calendar post-processing (artwork asset present or category is calendar)
      const { isCalendar, artwork: artworkAsset } = this.jobCalendarInfo(job);

      let videoFileToStore = tempPartPath;
      let compositionReport: CalendarCompositionReport | null = null;
      let stitched = false;
      let finalSegmentClips = job.segmentClips;

      if (isMontageJob(job)) {
        try {
          const plan = job.creativePlan!.montage!;
          const segmentClips = Array.from({ length: clipCountOf(job) }, (_, index) => job.segmentClips[index] ?? null);
          const rel = `${job.skuSnapshot}/segments/${job.id}-${job.segment + 1}.mp4`;
          fs.mkdirSync(path.join(this.media.skuDir(job.skuSnapshot), 'segments'), { recursive: true });
          const abs = this.media.resolve(rel);
          fs.copyFileSync(tempPartPath, abs);
          segmentClips[job.segment] = {
            path: rel,
            providerJobId: job.providerJobId,
            providerAssetId: job.providerAssetId,
            sha256: await hashFile(abs),
          };
          const saved = this.db.jobs.update(job.id, { segmentClips });
          if (saved.failedMontageClips?.length) {
            const partialMontageResult = savedMontageResult(saved);
            if (!partialMontageResult) throw new PodError('INVALID_STATE', 'Saved-shot export has no usable shots.');
            const exporting = this.db.jobs.update(job.id, { partialMontageResult });
            await this.handleSavedMontageExport(exporting);
            return;
          }
          const inputs = plan.clips.map((clip, index) => {
            const entry = segmentClips[index];
            if (!entry || !fs.existsSync(this.media.resolve(entry.path))) {
              throw new PodError('NOT_FOUND', `Clip ${index + 1} of this video is missing. Regenerate the job.`);
            }
            return { path: this.media.resolve(entry.path), fromSec: clip.window.from, toSec: clip.window.to };
          });
          processedTempPath = this.media.newTempPath();
          try {
            await this.stitcher.stitchClips({ inputs, outputPath: processedTempPath });
          } catch {
            this.db.jobs.transition(job.id, 'DOWNLOAD_FAILED', {
              errorCode: 'VIDEO_STITCH_FAILED',
              safeErrorMessage: SAFE_ERROR_MESSAGES.VIDEO_STITCH_FAILED,
            });
            this.logger.error('montage_stitch_failed', { jobId: job.id, sku: job.skuSnapshot });
            await this.emitJobUpdated(job.id);
            return;
          }
          this.db.jobs.update(job.id, { segmentClips });
          finalSegmentClips = segmentClips;
          videoFileToStore = processedTempPath;
          stitched = true;
        } catch (err) {
          const missing = err instanceof PodError && err.code === 'NOT_FOUND';
          this.db.jobs.transition(job.id, 'DOWNLOAD_FAILED', {
            errorCode: missing ? 'NOT_FOUND' : 'DOWNLOAD_FAILED',
            safeErrorMessage: missing ? err.safeMessage : SAFE_ERROR_MESSAGES.DOWNLOAD_FAILED,
          });
          this.logger.error(missing ? 'montage_clip_missing' : 'montage_clip_store_failed', {
            jobId: job.id,
            sku: job.skuSnapshot,
          });
          await this.emitJobUpdated(job.id);
          return;
        }
      } else if (isTwoClipJob(job)) {
        // Clip B done: join A + B (hard cut during the page turn). Retry Download re-downloads B and joins again.
        const aAbs = job.segmentAPath ? this.media.resolve(job.segmentAPath) : null;
        if (!aAbs || !fs.existsSync(aAbs)) {
          this.db.jobs.transition(job.id, 'DOWNLOAD_FAILED', {
            errorCode: 'NOT_FOUND',
            safeErrorMessage: 'Clip A of this calendar video is missing. Regenerate the job.',
          });
          this.logger.error('two_clip_segment_a_missing', { jobId: job.id, sku: job.skuSnapshot });
          await this.emitJobUpdated(job.id);
          return;
        }
        processedTempPath = this.media.newTempPath();
        try {
          await this.stitcher.stitch({ firstPath: aAbs, secondPath: tempPartPath, outputPath: processedTempPath });
        } catch (err: unknown) {
          this.db.jobs.transition(job.id, 'DOWNLOAD_FAILED', {
            errorCode: 'VIDEO_STITCH_FAILED',
            safeErrorMessage: err instanceof PodError ? err.safeMessage : SAFE_ERROR_MESSAGES.VIDEO_STITCH_FAILED,
          });
          this.logger.error('two_clip_stitch_failed', { jobId: job.id, sku: job.skuSnapshot });
          await this.emitJobUpdated(job.id);
          return;
        }
        videoFileToStore = processedTempPath;
        stitched = true;
      } else if (isCalendar && !isAiInteriorJob(job)) {
        // Muse already drew the interior page for `calendar-review-ai` jobs: nothing to composite.
        if (!artworkAsset) {
          this.db.jobs.transition(job.id, 'DOWNLOAD_FAILED', {
            errorCode: 'NOT_FOUND',
            safeErrorMessage: SAFE_ERROR_MESSAGES.NOT_FOUND,
          });
          this.logger.error('calendar_artwork_asset_missing', {
            jobId: job.id,
            sku: job.skuSnapshot,
          });
          await this.emitJobUpdated(job.id);
          return;
        }

        let artworkAbsPath: string;
        try {
          artworkAbsPath = this.media.resolve(artworkAsset.path);
        } catch {
          this.db.jobs.transition(job.id, 'DOWNLOAD_FAILED', {
            errorCode: 'NOT_FOUND',
            safeErrorMessage: SAFE_ERROR_MESSAGES.NOT_FOUND,
          });
          await this.emitJobUpdated(job.id);
          return;
        }

        if (!fs.existsSync(artworkAbsPath)) {
          this.db.jobs.transition(job.id, 'DOWNLOAD_FAILED', {
            errorCode: 'NOT_FOUND',
            safeErrorMessage: SAFE_ERROR_MESSAGES.NOT_FOUND,
          });
          this.logger.error('calendar_artwork_file_missing', {
            jobId: job.id,
            sku: job.skuSnapshot,
          });
          await this.emitJobUpdated(job.id);
          return;
        }

        const calculatedSha256 = await hashFile(artworkAbsPath);
        if (calculatedSha256 !== artworkAsset.sha256) {
          this.db.jobs.transition(job.id, 'DOWNLOAD_FAILED', {
            errorCode: 'CALENDAR_COMPOSITING_FAILED',
            safeErrorMessage: SAFE_ERROR_MESSAGES.CALENDAR_COMPOSITING_FAILED,
          });
          this.logger.error('calendar_artwork_hash_mismatch', {
            jobId: job.id,
            sku: job.skuSnapshot,
          });
          await this.emitJobUpdated(job.id);
          return;
        }

        processedTempPath = this.media.newTempPath();

        try {
          compositionReport = await this.compositor.process({
            inputVideoPath: tempPartPath,
            artworkPath: artworkAbsPath,
            outputVideoPath: processedTempPath,
            sku: job.skuSnapshot,
            jobId: job.id,
          });
        } catch (err: unknown) {
          const code = 'CALENDAR_COMPOSITING_FAILED';
          const safeMessage =
            err instanceof PodError ? err.safeMessage : SAFE_ERROR_MESSAGES.CALENDAR_COMPOSITING_FAILED;
          this.db.jobs.transition(job.id, 'DOWNLOAD_FAILED', {
            errorCode: code,
            safeErrorMessage: safeMessage,
          });
          this.logger.error('job_compositor_failed', {
            jobId: job.id,
            sku: job.skuSnapshot,
            code,
          });
          await this.emitJobUpdated(job.id);
          return;
        }

        videoFileToStore = processedTempPath;
      }

      await this.storeCompletedVideo(job, videoFileToStore, finalSegmentClips, stitched, compositionReport);
    } finally {
      try {
        if (fs.existsSync(tempPartPath)) fs.unlinkSync(tempPartPath);
      } catch {
        // ignore
      }
      if (processedTempPath) {
        try {
          if (fs.existsSync(processedTempPath)) fs.unlinkSync(processedTempPath);
        } catch {
          // ignore
        }
      }
    }
  }

  private async storeCompletedVideo(
    job: Job,
    videoFileToStore: string,
    finalSegmentClips: Job['segmentClips'],
    stitched: boolean,
    compositionReport: CalendarCompositionReport | null,
  ): Promise<void> {
    // 2. Validate and store video in SKU folder
    let storedVideo: StoredFile;
    try {
      storedVideo = await this.media.storeVideo(videoFileToStore, job.skuSnapshot);
    } catch (err: unknown) {
      const code = err instanceof PodError ? err.code : 'DOWNLOAD_FAILED';
      const safeMessage = err instanceof PodError ? err.safeMessage : SAFE_ERROR_MESSAGES.DOWNLOAD_FAILED;
      this.db.jobs.transition(job.id, 'DOWNLOAD_FAILED', {
        errorCode: code,
        safeErrorMessage: safeMessage,
      });
      this.logger.error('job_store_video_failed', {
        jobId: job.id,
        sku: job.skuSnapshot,
        code,
      });
      await this.emitJobUpdated(job.id);
      return;
    }

    // 3. Write sanitized metadata json (no prompt text, no absolute paths)
    const baseName = path.parse(storedVideo.relPath).name;
    const completedAt = nowIso();
    let conceptMetadata: Record<string, unknown> | undefined;
    if (job.creativePlan) {
      const desc = this.prompts.describeConcept(job.creativePlan);
      conceptMetadata = {
        ...job.creativePlan,
        summary: desc?.summary ?? '',
        labels: desc?.labels ?? {
          mode: job.creativePlan.modeId,
          script: job.creativePlan.scriptId,
          scene: job.creativePlan.sceneId,
          cast: job.creativePlan.castId,
          lighting: job.creativePlan.lightingId,
          mood: job.creativePlan.moodId,
        },
      };
    }

    const metadata: Record<string, unknown> = {
      jobId: job.id,
      productId: job.productId,
      sku: job.skuSnapshot,
      provider: job.provider,
      providerJobId: job.providerJobId,
      providerAssetId: job.providerAssetId,
      templateId: job.promptTemplateId,
      templateVersion: job.promptTemplateVersion,
      promptSha256: job.promptSha256,
      videoSha256: storedVideo.sha256,
      videoBytes: storedVideo.bytes,
      createdAt: job.createdAt,
      completedAt,
      ...(conceptMetadata ? { concept: conceptMetadata } : {}),
      ...(job.partialMontageResult ? { partialMontageResult: job.partialMontageResult } : {}),
      ...(job.failedMontageClips?.length ? { failedMontageClips: job.failedMontageClips } : {}),
      ...(stitched && isTwoClipJob(job) ? { twoClip: { clips: 2 } } : {}),
      ...(isMontageJob(job) ? {
        montage: {
          recipeId: job.creativePlan!.montage!.recipeId,
          clips: job.creativePlan!.montage!.clips.flatMap((clip, index) => job.partialMontageResult && !job.partialMontageResult.includedClipIndices.includes(index) ? [] : [{
            index: index + 1,
            modeId: clip.modeId,
            scriptId: clip.scriptId,
            window: clip.window,
            providerJobId: finalSegmentClips[index]?.providerJobId ?? null,
            providerAssetId: finalSegmentClips[index]?.providerAssetId ?? null,
            sha256: finalSegmentClips[index]?.sha256 ?? null,
          }]),
        },
      } : {}),
      ...(compositionReport
        ? {
            calendarPostProcess: {
              applied: compositionReport.applied,
              interiorArtworkSha256: compositionReport.artworkSha256,
              compositorVersion: compositionReport.compositorVersion,
              trackingCoverage: compositionReport.trackingCoverage,
              processedFrames: compositionReport.processedFrames,
              visibleFrames: compositionReport.visibleFrames,
              lowConfidenceFrames: compositionReport.lowConfidenceFrames,
            },
          }
        : {}),
    };
    try {
      await this.media.writeMetadata(job.skuSnapshot, baseName, metadata);
    } catch (err) {
      this.logger.warn('metadata_write_failed', {
        jobId: job.id,
        sku: job.skuSnapshot,
        error: (err as PodError)?.code ?? 'IO_ERROR',
      });
      // Non-critical: continue to SUCCEEDED
    }

    // 4. In a sync transaction: insert generated_video asset and set SUCCEEDED
    try {
      this.db.transaction(() => {
        this.db.assets.insert({
          productId: job.productId,
          jobId: job.id,
          role: 'generated_video',
          path: storedVideo.relPath,
          mime: 'video/mp4',
          bytes: storedVideo.bytes,
          width: storedVideo.width,
          height: storedVideo.height,
          durationMs: job.partialMontageResult?.outputDurationSeconds ? Math.round(job.partialMontageResult.outputDurationSeconds * 1000) : null,
          sha256: storedVideo.sha256,
        });
        this.db.jobs.transition(job.id, 'SUCCEEDED', {
          completedAt,
          errorCode: null,
          safeErrorMessage: null,
        });
      });
    } catch (err) {
      // Transaction failed: delete stored file and move to DOWNLOAD_FAILED
      try {
        if (fs.existsSync(storedVideo.absPath)) {
          fs.unlinkSync(storedVideo.absPath);
        }
      } catch {
        // ignore
      }
      this.db.jobs.transition(job.id, 'DOWNLOAD_FAILED', {
        errorCode: 'DOWNLOAD_FAILED',
        safeErrorMessage: SAFE_ERROR_MESSAGES.DOWNLOAD_FAILED,
      });
      this.logger.error('job_asset_insert_failed', {
        jobId: job.id,
        sku: job.skuSnapshot,
        error: (err as PodError)?.code ?? 'DB_ERROR',
      });
      await this.emitJobUpdated(job.id);
      return;
    }

    const elapsed = Math.max(0, new Date(completedAt).getTime() - new Date(job.createdAt).getTime());
    this.logger.info('job_succeeded', {
      jobId: job.id,
      sku: job.skuSnapshot,
      durationMs: elapsed,
    });
    await this.emitJobUpdated(job.id);
  }

  private async emitJobUpdated(jobId: string): Promise<void> {
    const job = this.db.jobs.getById(jobId);
    if (job) {
      const view = await this.toJobView(job);
      this.emit('job:updated', view);
    }
  }

  async toJobView(job: Job, capsOverride?: ProviderCapabilities): Promise<JobView> {
    const caps = capsOverride ?? (await this.getCapabilities());
    const product = this.db.products.getById(job.productId);
    const assets = this.db.assets.listByJob(job.id);
    const sourceAsset = this.db.assets.getById(job.sourceAssetId);
    const videoAsset = assets.find((a) => a.role === 'generated_video');
    const artworkAsset = assets.find((a) => a.role === 'interior_artwork');

    let elapsedMs: number;
    if (isTerminal(job.state)) {
      if (job.completedAt) {
        elapsedMs = Math.max(0, new Date(job.completedAt).getTime() - new Date(job.createdAt).getTime());
      } else {
        elapsedMs = Math.max(0, new Date(job.updatedAt).getTime() - new Date(job.createdAt).getTime());
      }
    } else {
      elapsedMs = Math.max(0, Date.now() - new Date(job.createdAt).getTime());
    }

    return {
      job,
      stateLabel: jobStateLabel(job),
      category: product?.category ?? '',
      productName: product?.productName ?? null,
      sourceUrl: sourceAsset ? `pod-media://asset/${sourceAsset.id}` : null,
      videoUrl: videoAsset ? `pod-media://asset/${videoAsset.id}` : null,
      videoAssetId: videoAsset?.id ?? null,
      interiorArtworkUrl: artworkAsset ? `pod-media://asset/${artworkAsset.id}` : null,
      concept: job.creativePlan ? this.prompts.describeConcept(job.creativePlan) : null,
      elapsedMs,
      progress: this.jobProgress.get(job.id) ?? null,
      nextActions: nextActionsFor(job, caps),
    };
  }

  private toJobViewSync(job: Job): JobView {
    const product = this.db.products.getById(job.productId);
    const assets = this.db.assets.listByJob(job.id);
    const sourceAsset = this.db.assets.getById(job.sourceAssetId);
    const videoAsset = assets.find((a) => a.role === 'generated_video');
    const artworkAsset = assets.find((a) => a.role === 'interior_artwork');

    let elapsedMs: number;
    if (isTerminal(job.state)) {
      if (job.completedAt) {
        elapsedMs = Math.max(0, new Date(job.completedAt).getTime() - new Date(job.createdAt).getTime());
      } else {
        elapsedMs = Math.max(0, new Date(job.updatedAt).getTime() - new Date(job.createdAt).getTime());
      }
    } else {
      elapsedMs = Math.max(0, Date.now() - new Date(job.createdAt).getTime());
    }

    return {
      job,
      stateLabel: jobStateLabel(job),
      category: product?.category ?? '',
      productName: product?.productName ?? null,
      sourceUrl: sourceAsset ? `pod-media://asset/${sourceAsset.id}` : null,
      videoUrl: videoAsset ? `pod-media://asset/${videoAsset.id}` : null,
      videoAssetId: videoAsset?.id ?? null,
      interiorArtworkUrl: artworkAsset ? `pod-media://asset/${artworkAsset.id}` : null,
      concept: job.creativePlan ? this.prompts.describeConcept(job.creativePlan) : null,
      elapsedMs,
      progress: this.jobProgress.get(job.id) ?? null,
      nextActions: nextActionsFor(job, null),
    };
  }
}
