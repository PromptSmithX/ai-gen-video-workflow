/**
 * Main-process module contracts. Type-only: implemented by the infra/prompt/provider modules and consumed by
 * the job orchestrator + IPC layer. Changing these requires the lead's approval.
 */
import type { ConceptDescription, ConceptWeights, CreativePlan } from './concepts';
import type { AppConfig } from './config';
import type { Asset, ImageInfo, Job, Product, ReviewStatus } from './domain';
import type { ErrorCode } from './errors';
import type { JobState } from './job-state';
import type { MuseProvider } from './provider';
import type {
  PromptTemplate,
  PromptTemplateSummary,
  PromptVariables,
  QualityReport,
  RenderedPrompt,
} from './prompt';

// ---------------------------------------------------------------------------------------------------------------
// Database (src/main/infra/db) — factory: `openDatabase(filePath: string): PodDatabase`
// ---------------------------------------------------------------------------------------------------------------

export interface ProductRepository {
  /** Insert or update category/productName for a normalized SKU. */
  upsertBySku(input: { sku: string; category: string; productName: string | null }): Product;
  getById(id: string): Product | null;
  getBySku(sku: string): Product | null;
  list(): Product[];
}

export type NewJob = Omit<
  Job,
  | 'createdAt'
  | 'updatedAt'
  | 'providerJobId'
  | 'providerReferenceId'
  | 'providerAssetId'
  | 'submitIntentAt'
  | 'acceptedAt'
  | 'completedAt'
  | 'errorCode'
  | 'safeErrorMessage'
  | 'reviewStatus'
  | 'attempt'
  | 'outputMissingRecovery'
  | 'retryNotBefore'
  | 'state'
  | 'partialMontageResult'
  | 'failedMontageClips'
  | 'segment'
  | 'segmentAPath'
  | 'segmentClips'
> & { state?: JobState };

export type JobPatch = Partial<
  Pick<
    Job,
    | 'providerJobId'
    | 'providerReferenceId'
    | 'providerAssetId'
    | 'submitIntentAt'
    | 'acceptedAt'
    | 'completedAt'
    | 'errorCode'
    | 'safeErrorMessage'
    | 'attempt'
    | 'outputMissingRecovery'
    | 'retryNotBefore'
    | 'reviewStatus'
    | 'segment'
    | 'segmentAPath'
    | 'segmentClips'
    | 'partialMontageResult'
    | 'failedMontageClips'
  >
>;

export interface JobFilter {
  sku?: string;
  category?: string;
  employeeId?: string;
  states?: JobState[];
  templateVersion?: string;
  reviewStatus?: ReviewStatus;
  /** ISO dates, inclusive. */
  from?: string;
  to?: string;
  limit?: number;
  offset?: number;
}

export interface JobRepository {
  /** Inserts a QUEUED job (or given state). Throws PodError('INVALID_STATE') on duplicate idempotencyKey. */
  insert(job: NewJob): Job;
  getById(id: string): Job | null;
  findByIdempotencyKey(key: string): Job | null;
  /** Jobs in ACTIVE_JOB_STATES, oldest first. */
  listActive(): Job[];
  /** Newest first. */
  list(filter?: JobFilter): Job[];
  /**
   * Atomically moves a job from its current state to `to` (validated with canTransition) and applies `patch`.
   * Throws PodError('INVALID_STATE') if the transition is not allowed or the job changed concurrently.
   */
  transition(id: string, to: JobState, patch?: JobPatch): Job;
  /** Updates non-state fields only. */
  update(id: string, patch: JobPatch): Job;
  /**
   * Creative plans of the most recent jobs made with prompt template `templateId`, newest first, at most `limit`.
     * Includes queued/in-flight, ambiguous, succeeded and download-failed jobs across all SKUs.
     * Cancelled/other terminal failures and missing/invalid plans are skipped before counting the limit.
     * Feeds the concept planner's anti-repeat; previews never reserve history.
   */
  listRecentCreativePlans(templateId: string, limit: number): CreativePlan[];
  listSkusForDatePrefix(prefix: string): string[];
}

export interface AssetRepository {
  insert(asset: Omit<Asset, 'id' | 'createdAt'>): Asset;
  getById(id: string): Asset | null;
  listByJob(jobId: string): Asset[];
  listByProduct(productId: string): Asset[];
  delete(id: string): void;
}

export interface SettingsRepository {
  get<T>(key: string): T | undefined;
  set<T>(key: string, value: T): void;
  delete(key: string): void;
}

export interface PodDatabase {
  readonly products: ProductRepository;
  readonly jobs: JobRepository;
  readonly assets: AssetRepository;
  readonly settings: SettingsRepository;
  transaction<T>(fn: () => T): T;
  /** Online backup to a file (used by backup/restore + tests). */
  backup(destPath: string): Promise<void>;
  close(): void;
}

// ---------------------------------------------------------------------------------------------------------------
// Media library (src/main/infra/media) — factory:
//   `createMediaLibrary(opts: { root: string; tempDir: string; maxSourceBytes: number; maxSourcePixels: number;
//                               maxVideoBytes: number }): MediaLibrary`
// ---------------------------------------------------------------------------------------------------------------

export interface StoredFile {
  /** Relative to library root, forward slashes. */
  relPath: string;
  absPath: string;
  mime: string;
  bytes: number;
  sha256: string;
  width: number | null;
  height: number | null;
}

export interface MediaLibrary {
  readonly root: string;
  /** Validates real signature (PNG/JPEG/WEBP), byte size and pixel count. Throws INVALID_IMAGE / IMAGE_TOO_LARGE. */
  validateImage(absPath: string): Promise<ImageInfo>;
  /** Byte-identical copy into <SKU>/source/<SKU>-original[-N].<ext>. Never recompresses. */
  importSourceImage(absPath: string, sku: string): Promise<StoredFile>;
  /**
   * Calendar interior artwork: same validation and path safety as importSourceImage, byte-identical copy into
   * <SKU>/source/<SKU>-interior-artwork[-N].<ext>, SHA-256 computed. Never resized/re-encoded.
   */
  importInteriorArtwork(absPath: string, sku: string): Promise<StoredFile>;
  /** Writes <SKU>/prompts/<SKU>-prompt-<label>.md */
  writePromptSnapshot(sku: string, label: string, text: string): Promise<StoredFile>;
  /** New unique temp file path (in the private temp dir) ending in `.part`. */
  newTempPath(): string;
  /**
   * Validates MP4 container signature + size, hashes it and atomically moves it to
   * <SKU>/videos/<SKU>-video-NNN.mp4 (next free NNN). Deletes the temp file on failure.
   * Throws PodError('DOWNLOAD_FAILED').
   */
  storeVideo(tempPartPath: string, sku: string): Promise<StoredFile>;
  /** Writes <SKU>/metadata/<baseName>.json (sanitized metadata only). */
  writeMetadata(sku: string, baseName: string, data: Record<string, unknown>): Promise<StoredFile>;
  /** Absolute path for a stored relative path; throws if it escapes the root (traversal/symlink/junction). */
  resolve(relPath: string): string;
  skuDir(sku: string): string;
}

// ---------------------------------------------------------------------------------------------------------------
// Prompts (src/main/prompts) — factory:
//   `createPromptService(opts: { builtinDir: string; adminDir: string; companyMasterPath: string | null;
//                                conceptLibraryDir?: string | null; conceptLibraryDirs?: Record<string, string | null>;
//                                conceptHistory?: (templateId: string) => CreativePlan[] }): PromptService`
//   conceptLibraryDir: undefined = auto (<builtinDir>/company/concepts/tshirt, else <builtinDir>/concepts/tshirt),
//   null = no concept library, string = that dir. conceptHistory: recent plans (newest first) for anti-repeat.
// ---------------------------------------------------------------------------------------------------------------

/** Concept-template render options (`RenderArgs.concept`). */
export interface ConceptRenderOptions {
  /** Planner seed (uint32). Omitted → main draws one. Ignored when `plan` is given. */
  seed?: number;
  /** A plan returned by an earlier render (preview): validated and recomposed exactly, never re-planned. */
  plan?: CreativePlan;
  /** Admin testing only: force this mode. The IPC layer drops it for non-admins. */
  forceModeId?: string;
}

export interface RenderArgs {
  templateId: string;
  /** Omit = default/latest version. */
  templateVersion?: string;
  variables: PromptVariables;
  /** prompts/categories/<group>.md appended per template rules. */
  categoryGroup: string;
  maxChars: number;
  supportsDuration: boolean;
  supportsAspectRatio: boolean;
  /** Concept template (`tshirt-concepts`) only; ignored for every other template. */
  concept?: ConceptRenderOptions;
}

export interface PromptService {
  listTemplates(): PromptTemplateSummary[];
  /** Throws PodError('TEMPLATE_NOT_FOUND'). Omit version = default/latest. */
  getTemplate(id: string, version?: string): PromptTemplate;
  render(args: RenderArgs): RenderedPrompt;
  /** Validates an employee-edited prompt override. */
  validatePrompt(text: string, maxChars: number): { quality: QualityReport; errors: string[] };
  validateClipPrompts(text: string, clips: number, maxChars: number): RenderedPrompt;
  /** Admin: saves a NEW version (never overwrites). Refused for the concept template (edited as library files). */
  saveTemplateVersion(args: { id: string; title?: string; body: string; note?: string }): PromptTemplateSummary;
  setDefault(id: string, version: string): void;
  /** Admin weight overrides for concept modes (mode id → weight, 0 = disabled); null = library weights. */
  setConceptWeights(weights: ConceptWeights | null, templateId?: string): void;
  setConceptMultiShotShare(share: number | null, templateId?: string): void;
  /** Summary + labels of a stored plan (Queue / Library); null when no concept library with that id is loaded. */
  describeConcept(plan: CreativePlan): ConceptDescription | null;
}

// ---------------------------------------------------------------------------------------------------------------
// Secrets / logging / config (src/main/infra/{secrets,logging,config})
// ---------------------------------------------------------------------------------------------------------------

export type SecretName = 'bridge_api_key';

export interface SecretStore {
  /** False when OS encryption (DPAPI via safeStorage) is unavailable. */
  isAvailable(): boolean;
  get(name: SecretName): string | null;
  /** Throws PodError('SECRET_STORE_UNAVAILABLE') when encryption is unavailable. NO plaintext fallback. */
  set(name: SecretName, value: string): void;
  delete(name: SecretName): void;
}

export type LogValue = string | number | boolean | null | undefined;
export type LogFields = Record<string, LogValue>;

export interface Logger {
  debug(event: string, fields?: LogFields): void;
  info(event: string, fields?: LogFields): void;
  warn(event: string, fields?: LogFields): void;
  error(event: string, fields?: LogFields): void;
  child(fields: LogFields): Logger;
}

export interface ProviderFactoryDeps {
  config: AppConfig;
  /** Reads the bridge API key on demand (secret store first, then env in dev). Never cached in logs. */
  getApiKey: () => string | null;
  logger: Logger;
}

/** Signature of `createMuseProvider` in src/main/providers/muse/index.ts */
export type MuseProviderFactory = (deps: ProviderFactoryDeps) => MuseProvider;

/** Safe error info stored on a job. */
export interface JobFailure {
  code: ErrorCode;
  message: string;
}

// ---------------------------------------------------------------------------------------------------------------
// Calendar artwork compositor (src/main/infra/compositor) — main-process only, never exposed over IPC.
//   factory: `createCalendarCompositor(opts: { resourcesDir: string; tempDir: string; logger: Logger;
//                                               timeoutMs?: number }): CalendarArtworkCompositor`
// ---------------------------------------------------------------------------------------------------------------

export interface CalendarCompositionInput {
  /** Downloaded provider MP4 (temp file inside the private temp dir). */
  inputVideoPath: string;
  /** Resolved absolute path of the persisted interior_artwork asset (hash already verified by the caller). */
  artworkPath: string;
  /** Where the processed MP4 must be written (temp file inside the private temp dir). */
  outputVideoPath: string;
  sku: string;
  jobId: string;
}

export interface CalendarCompositionReport {
  /** true only when the artwork was composited and the quality gate passed. */
  applied: boolean;
  artworkSha256: string;
  processedFrames: number;
  /** Frames in which the artwork was drawn. */
  visibleFrames: number;
  /** visibleFrames / frames in which the page was expected to be open, 0..1. */
  trackingCoverage: number;
  lowConfidenceFrames: number;
  compositorVersion: string;
}

export interface CalendarArtworkCompositor {
  /**
   * Composites the artwork onto the blank interior page and writes outputVideoPath (audio preserved).
   * Throws PodError('CALENDAR_COMPOSITING_FAILED') when the page cannot be detected/tracked reliably,
   * on timeout, or on worker failure. Never writes a "successful" output with misaligned artwork.
   * Makes no network calls.
   */
  process(input: CalendarCompositionInput): Promise<CalendarCompositionReport>;
}
