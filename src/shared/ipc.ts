/**
 * Renderer <-> main contract. The renderer only sees `window.api: PodApi` (exposed by src/preload).
 * Every call resolves to IpcResult<T>; main validates every payload with the zod schemas below.
 * The renderer never receives absolute file paths, tokens, cookies or prompt digests of other users.
 */
import { z } from 'zod';
import {
  ConceptIdSchema,
  ConceptSeedSchema,
  ConceptWeightsSchema,
  CreativePlanSchema,
  type ConceptDescription,
} from './concepts';
import { CONCEPT_TEMPLATES } from './concepts';
import type { AdminSettings, ProviderMode } from './config';
import type { Category, ImageInfo, Job, ReviewStatus } from './domain';
import type { IpcResult } from './errors';
import type { JobState } from './job-state';
import type { AspectRatio, ProviderCapabilities, ProviderConnectionState } from './provider';
import { MONTAGE_PROMPT_MAX_CHARS, PROMPT_TEXT_MAX_CHARS, type PromptTemplate, type PromptTemplateSummary, type RenderedPrompt } from './prompt';
import { ASPECT_RATIOS } from './provider';

export { IPC, MEDIA_PROTOCOL, type IpcChannel } from './ipc-channels';

// ------------------------------------------------- view models -------------------------------------------------

export interface AppInfo {
  version: string;
  employeeId: string;
  isAdmin: boolean;
  providerMode: ProviderMode;
  isDev: boolean;
}

export type PlatformCompatibility = 'compatible' | 'unverified' | 'not_compatible';

export interface ProviderStatus {
  mode: ProviderMode;
  state: ProviderConnectionState;
  capabilities: ProviderCapabilities | null;
  /** Origin recorded in config; null = not yet recorded (compatibility gate pending). */
  platformOrigin: string | null;
  bridgeBaseUrl: string | null;
  compatibility: PlatformCompatibility;
  hasApiKey: boolean;
  secretStoreAvailable: boolean;
  checkedAt: string;
  /** First-run setup of the bundled Muse4AI; absent when the bridge is managed by hand (dev / no bundle). */
  setup?: SetupStatus;
}

/** State of the Muse4AI copy POD starts and provisions itself. */
export interface SetupStatus {
  managed: true;
  /** starting = being launched/provisioned; outdated = another (unpatched) Muse4AI is running. */
  muse4ai: 'starting' | 'running' | 'outdated' | 'failed';
  /** Safe, user-facing detail for 'outdated' / 'failed'. */
  message: string | null;
}

/** A validated image staged in main; the renderer only holds the opaque token. */
export interface StagedImage {
  token: string;
  fileName: string;
  info: ImageInfo;
  /** pod-media://staged/<token> */
  previewUrl: string;
}

export type JobNextAction =
  | 'none'
  | 'retry' // Eligible failed submission; OUTPUT_MISSING has a four-retry per-shot limit.
  | 'check_ambiguous' // AMBIGUOUS: reconcile or mark failed — never auto resubmit
  | 'retry_download' // DOWNLOAD_FAILED
  | 'use_saved_clips' // Local-only export of an unsuccessful montage's saved clips.
  | 'regenerate' // terminal states: new job after explicit confirm
  | 'cancel'; // only when provider canCancel and job is RUNNING/QUEUED

export interface JobView {
  job: Job;
  stateLabel: string;
  category: string;
  productName: string | null;
  /** pod-media://asset/<id> */
  sourceUrl: string | null;
  videoUrl: string | null;
  videoAssetId: string | null;
  /** Calendar jobs only: pod-media://asset/<id> of the job's interior_artwork asset; null otherwise. */
  interiorArtworkUrl?: string | null;
  /** Concept-template jobs only: summary + labels of `job.creativePlan`; null/absent otherwise. */
  concept?: ConceptDescription | null;
  elapsedMs: number;
  /** Only when the provider genuinely reports it. */
  progress: number | null;
  nextActions: JobNextAction[];
}

export interface DiagnosticsPreview {
  /** Redacted text exactly as it would be exported. */
  content: string;
  generatedAt: string;
}

// ------------------------------------------------- input schemas -------------------------------------------------

const uuid = z.uuid();
const sku = z.string().trim().min(1).max(64);

export const PromptPreviewInput = z.object({
  templateId: z.string().min(1).max(100),
  templateVersion: z.string().min(1).max(50).optional(),
  sku,
  categoryId: z.string().min(1).max(64),
  productName: z.string().trim().max(200).optional(),
  fileName: z.string().max(255).optional(),
  reviewStyle: z.string().trim().max(200).optional(),
  durationSeconds: z.number().int().positive().max(600).optional(),
  aspectRatio: z.enum(ASPECT_RATIOS).optional(),
  /** Concept template: planner seed, kept stable while the employee types (a new one = "New concept"). */
  conceptSeed: ConceptSeedSchema.optional(),
  /** Concept template, admins only (main ignores it for anyone else): force one mode for testing. */
  conceptModeId: ConceptIdSchema.optional(),
  /** Concept template: `RenderedPrompt.concept.plan` of the last preview; main recomposes exactly this plan. */
  conceptPlan: CreativePlanSchema.optional(),
});
export type PromptPreviewInput = z.infer<typeof PromptPreviewInput>;

export const CreateJobInput = PromptPreviewInput.extend({
  /** Generated by the renderer once per Generate click; becomes the job's idempotency key. */
  clientRequestId: uuid,
  /** Staged front image (Calendar: the front cover). The only image ever sent to the provider. */
  sourceToken: z.string().min(1).max(100),
  /**
   * Calendar only (category promptGroup === 'calendar'): staged interior artwork, kept local and composited after
   * download. Required for calendar categories; ignored by main for every other category.
   */
  interiorArtworkToken: z.string().min(1).max(100).optional(),
  templateVersion: z.string().min(1).max(50),
  /** Employee-edited prompt; validated by main. Omit = rendered template. */
  promptOverride: z.string().max(MONTAGE_PROMPT_MAX_CHARS).optional(),
});
export type CreateJobInput = z.infer<typeof CreateJobInput>;

export const JobListInput = z.object({
  sku: z.string().trim().max(64).optional(),
  categoryId: z.string().max(64).optional(),
  employeeId: z.string().max(200).optional(),
  states: z.array(z.string()).max(20).optional(),
  templateVersion: z.string().max(50).optional(),
  reviewStatus: z.enum(['pending', 'approved', 'rejected']).optional(),
  from: z.string().max(40).optional(),
  to: z.string().max(40).optional(),
  limit: z.number().int().positive().max(500).optional(),
  offset: z.number().int().nonnegative().optional(),
});
export type JobListInput = z.infer<typeof JobListInput>;

export const JobIdInput = z.object({ jobId: uuid });
export const RetryJobInput = z.object({ jobId: uuid, acknowledged: z.literal(true) });
export const RegenerateJobInput = z.object({ jobId: uuid, confirmed: z.literal(true), clientRequestId: uuid });
export const ResolveAmbiguousInput = z.object({
  jobId: uuid,
  /** 'check_again' = reconcile with provider (no submit). 'mark_failed' = user confirmed nothing was generated. */
  resolution: z.enum(['check_again', 'mark_failed']),
});
export const SetReviewInput = z.object({ jobId: uuid, status: z.enum(['pending', 'approved', 'rejected']) });
export const StagePathInput = z.object({ path: z.string().min(1).max(4096) });
export const GetTemplateInput = z.object({ id: z.string().min(1).max(100), version: z.string().max(50).optional() });
export const SaveTemplateVersionInput = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
  title: z.string().max(200).optional(),
  body: z.string().min(1).max(PROMPT_TEXT_MAX_CHARS),
  note: z.string().max(500).optional(),
});
export const SetDefaultTemplateInput = z.object({ id: z.string().min(1).max(100), version: z.string().min(1).max(50) });
export const ValidatePromptInput = z.object({ text: z.string().max(MONTAGE_PROMPT_MAX_CHARS), clips: z.number().int().min(2).max(4).optional() });

export const CategorySchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
  label: z.string().min(1).max(100),
  promptGroup: z.enum(['apparel', 'drinkware', 'home-decor', 'calendar', 'gift-wrap', 'other']),
});

export const UpdateSettingsInput = z
  .object({
    bridgeBaseUrl: z.string().max(200).nullable(),
    musePlatformOrigin: z.string().max(200).nullable(),
    libraryRoot: z.string().min(1).max(1024),
    logRetentionDays: z.number().int().min(1).max(365),
    categories: z.array(CategorySchema).min(1).max(200),
    adminUsers: z.array(z.string().min(1).max(200)).max(100),
    defaultTemplateId: z.string().max(100).nullable(),
    defaultTemplateVersion: z.string().max(50).nullable(),
    /** Concept mode weight overrides (mode id → 0..1000, 0 = disabled); null = library weights. */
    conceptWeights: ConceptWeightsSchema.nullable(),
    conceptWeightsByTemplate: z.record(z.string(), ConceptWeightsSchema).refine((value) => Object.keys(value).every((id) => CONCEPT_TEMPLATES.some((template) => template.id === id && id !== 'tshirt-concepts')), 'Unknown concept template').nullable().optional(),
    conceptMultiShotShare: z.number().int().min(0).max(100).nullable().optional(),
    conceptMultiShotShareByTemplate: z.record(z.string(), z.number().int().min(0).max(100).nullable()).refine((value) => Object.keys(value).every((id) => CONCEPT_TEMPLATES.some((template) => template.id === id && id !== 'tshirt-concepts')), 'Unknown concept template').nullable().optional(),
  })
  .partial();
export const SetApiKeyInput = z.object({ apiKey: z.string().min(1).max(1024) });
/** login = open Muse4AI's Muse sign-in window; useBundled = close another Muse4AI and start the bundled one; signOut = remove the signed-in Muse account and reopen the sign-in window; retry = run setup again. */
export const SetupActionInput = z.object({ action: z.enum(['login', 'useBundled', 'signOut', 'retry']) });

// ------------------------------------------------- window.api -------------------------------------------------

export interface PodApi {
  app: {
    getInfo(): Promise<IpcResult<AppInfo>>;
  };
  provider: {
    getStatus(): Promise<IpcResult<ProviderStatus>>;
    testConnection(): Promise<IpcResult<ProviderStatus>>;
    setupAction(input: z.infer<typeof SetupActionInput>): Promise<IpcResult<ProviderStatus>>;
  };
  images: {
    /** Opens a native file dialog (PNG/JPEG/WEBP). null data = cancelled. */
    pick(): Promise<IpcResult<StagedImage | null>>;
    /** For drag & drop: preload resolves the File to a path via webUtils and stages it. */
    stageFile(file: File): Promise<IpcResult<StagedImage>>;
  };
  catalog: {
    listCategories(): Promise<IpcResult<Category[]>>;
  };
  prompts: {
    listTemplates(): Promise<IpcResult<PromptTemplateSummary[]>>;
    getTemplate(input: z.infer<typeof GetTemplateInput>): Promise<IpcResult<PromptTemplate>>;
    preview(input: PromptPreviewInput): Promise<IpcResult<RenderedPrompt>>;
    validate(input: z.infer<typeof ValidatePromptInput>): Promise<IpcResult<RenderedPrompt>>;
    saveVersion(input: z.infer<typeof SaveTemplateVersionInput>): Promise<IpcResult<PromptTemplateSummary>>;
    setDefault(input: z.infer<typeof SetDefaultTemplateInput>): Promise<IpcResult<void>>;
  };
  jobs: {
    nextSku?(): Promise<IpcResult<{ sku: string }>>;
    /** Idempotent per clientRequestId: a duplicate call returns the existing job. */
    create(input: CreateJobInput): Promise<IpcResult<JobView>>;
    list(input?: JobListInput): Promise<IpcResult<JobView[]>>;
    get(input: z.infer<typeof JobIdInput>): Promise<IpcResult<JobView>>;
    retry(input: z.infer<typeof RetryJobInput>): Promise<IpcResult<JobView>>;
    regenerate(input: z.infer<typeof RegenerateJobInput>): Promise<IpcResult<JobView>>;
    resolveAmbiguous(input: z.infer<typeof ResolveAmbiguousInput>): Promise<IpcResult<JobView>>;
    retryDownload(input: z.infer<typeof JobIdInput>): Promise<IpcResult<JobView>>;
    useSavedClips(input: z.infer<typeof JobIdInput>): Promise<IpcResult<JobView>>;
    cancel(input: z.infer<typeof JobIdInput>): Promise<IpcResult<JobView>>;
    setReview(input: z.infer<typeof SetReviewInput>): Promise<IpcResult<JobView>>;
    /** Push updates; returns unsubscribe. */
    onUpdated(listener: (view: JobView) => void): () => void;
  };
  library: {
    /** Opens the SKU folder in Explorer (never opens/executes the media file itself). */
    openFolder(input: z.infer<typeof JobIdInput>): Promise<IpcResult<void>>;
    /** Copies the video's absolute path to the clipboard (path never returned to the renderer). */
    copyPath(input: z.infer<typeof JobIdInput>): Promise<IpcResult<void>>;
  };
  admin: {
    getSettings(): Promise<IpcResult<AdminSettings>>;
    updateSettings(input: z.infer<typeof UpdateSettingsInput>): Promise<IpcResult<AdminSettings>>;
    setBridgeApiKey(input: z.infer<typeof SetApiKeyInput>): Promise<IpcResult<void>>;
    clearBridgeApiKey(): Promise<IpcResult<void>>;
    diagnosticsPreview(): Promise<IpcResult<DiagnosticsPreview>>;
    /** Shows a save dialog and writes the previewed, redacted diagnostics. */
    diagnosticsExport(): Promise<IpcResult<{ saved: boolean }>>;
    runCleanup(): Promise<IpcResult<{ removedLogFiles: number; removedTempFiles: number }>>;
  };
}

export type { AspectRatio, JobState, ReviewStatus };
