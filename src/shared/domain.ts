/** Domain DTOs shared by main and renderer (brief §7). Plain data only; no Node/Electron imports. */
import type { CreativePlan } from './concepts';
import type { JobState } from './job-state';
import type { AspectRatio } from './provider';
import type { ErrorCode } from './errors';
import { PodError } from './errors';

/** SKU rule (brief §5 A): after trim + uppercase, only A-Z 0-9 - _ ; 1..64 chars; no leading dot/separator. */
export const SKU_PATTERN = /^[A-Z0-9][A-Z0-9_-]{0,63}$/;

/** Windows reserved device names may not be used as folder names. */
const WINDOWS_RESERVED = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/;

/**
 * Normalizes and validates a SKU. Returns the normalized SKU or null when invalid.
 * Shared by renderer (live validation) and main (authoritative validation before any path use).
 */
export function normalizeSku(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const sku = raw.trim().toUpperCase();
  if (!SKU_PATTERN.test(sku)) return null;
  if (WINDOWS_RESERVED.test(sku)) return null;
  return sku;
}

/** Next free dated SKU `YYYYMMDD-NNN`, given the SKUs already taken that day. */
export function nextDatedSku(dateYmd: string, taken: readonly string[]): string {
  if (!/^\d{8}$/.test(dateYmd)) {
    throw new PodError('CONFIG_INVALID', 'Invalid date for SKU generation');
  }
  const pattern = new RegExp(`^${dateYmd}-(\\d{3,})$`, 'i');
  let highest = 0;
  for (const value of taken) {
    const match = pattern.exec(value);
    if (match) highest = Math.max(highest, Number(match[1]));
  }
  const suffix = String(highest + 1).padStart(3, '0');
  const result = `${dateYmd}-${suffix}`;
  if (!normalizeSku(result)) throw new PodError('CONFIG_INVALID', 'Generated SKU is invalid');
  return result;
}

export interface Category {
  id: string;
  label: string;
  /** Prompt category snippet group (prompts/categories/<group>.md). */
  promptGroup: 'apparel' | 'drinkware' | 'home-decor' | 'calendar' | 'gift-wrap' | 'blanket-fleece' | 'blanket-woven' | 'other';
}

/** Default company-managed category list; admins may edit (stored in settings). */
export const DEFAULT_CATEGORIES: Category[] = [
  { id: 't-shirt', label: 'T-shirt', promptGroup: 'apparel' },
  { id: 'hoodie', label: 'Hoodie', promptGroup: 'apparel' },
  { id: 'sweatshirt', label: 'Sweatshirt', promptGroup: 'apparel' },
  { id: 'tumbler', label: 'Tumbler', promptGroup: 'drinkware' },
  { id: 'mug', label: 'Mug', promptGroup: 'drinkware' },
  { id: 'pillow', label: 'Pillow', promptGroup: 'home-decor' },
  { id: 'poster', label: 'Poster', promptGroup: 'home-decor' },
  { id: 'desk-calendar', label: 'Desk Calendar', promptGroup: 'calendar' },
  { id: 'wrapping-paper', label: 'Wrapping Paper', promptGroup: 'gift-wrap' },
  { id: 'blanket', label: 'Blanket (fleece)', promptGroup: 'blanket-fleece' },
  { id: 'woven-blanket', label: 'Blanket (woven)', promptGroup: 'blanket-woven' },
];

/**
 * `interior_artwork` (Calendar only): local-only, job-linked, byte-identical copy of the interior page artwork.
 * Never sent to the provider; composited onto the generated video after download.
 */
export type AssetRole = 'source_image' | 'generated_video' | 'thumbnail' | 'prompt_snapshot' | 'interior_artwork';
export type ReviewStatus = 'pending' | 'approved' | 'rejected';
export type ImageMime = 'image/png' | 'image/jpeg' | 'image/webp';

export interface Product {
  id: string;
  sku: string;
  category: string;
  productName: string | null;
  createdAt: string; // ISO-8601
  updatedAt: string;
}

export interface Job {
  id: string;
  productId: string;
  skuSnapshot: string;
  employeeId: string;
  provider: 'muse';
  providerJobId: string | null;
  providerReferenceId: string | null;
  providerAssetId: string | null;
  sourceAssetId: string;
  promptTemplateId: string;
  promptTemplateVersion: string;
  promptSha256: string;
  promptOverridden: boolean;
  durationSeconds: number | null;
  aspectRatio: AspectRatio | null;
  state: JobState;
  /** Stable UUID; Idempotency-Key for the provider. Unique. */
  idempotencyKey: string;
  /** Generation attempt for the current clip; 0 before its initial submission. */
  attempt: number;
  /** This clip is being retried after a confirmed text-only/no-video reply. */
  outputMissingRecovery: boolean;
  /** Persisted earliest submission time for a reserved recovery attempt. */
  retryNotBefore: string | null;
  /** Job this one was regenerated from (new job + new key after explicit confirm). */
  regeneratedFromJobId: string | null;
  reviewStatus: ReviewStatus;
  submitIntentAt: string | null;
  acceptedAt: string | null;
  completedAt: string | null;
  errorCode: ErrorCode | null;
  safeErrorMessage: string | null;
  /**
   * Two-clip calendar jobs (`calendar-review-2clip`): 0 = clip A (front cover), 1 = clip B (inside page).
   * Montage jobs: original zero-based shot index, including shots that were skipped after exhausting retries.
   * Always 0 for single-clip jobs.
   */
  segment: number;
  /** Two-clip jobs: library-relative path of the downloaded clip A, set when the job moves on to clip B. */
  segmentAPath: string | null;
  /** Original shot slots; null means that shot has no saved output. */
  segmentClips: Array<SegmentClip | null>;
  failedMontageClips?: FailedMontageClip[];
  /** Persisted local export request/result; absent on jobs created before partial montage support. */
  partialMontageResult?: PartialMontageResult | null;
  /**
   * Concept-template jobs (`tshirt-concepts`): the creative plan the prompt was composed from (traceability +
   * anti-repeat). Regenerate copies it. null/absent for every other job.
   */
  creativePlan?: CreativePlan | null;
  createdAt: string;
  updatedAt: string;
}

export interface SegmentClip { path: string; providerJobId: string | null; providerAssetId: string | null; sha256: string; }

export interface FailedMontageClip {
  index: number;
  attempts: number;
  reason: 'OUTPUT_MISSING';
  providerJobId: string | null;
}

export interface PartialMontageResult {
  /** Zero-based indices into the original creative plan; never renumber the saved clips. */
  includedClipIndices: number[];
  failedClipIndex: number;
  reason: ErrorCode;
  targetDurationSeconds: number;
  outputDurationSeconds?: number;
  windows?: Array<{ fromSec: number; toSec: number }>;
}

export interface Asset {
  id: string;
  productId: string;
  jobId: string | null;
  role: AssetRole;
  /** Relative to the configured library root, forward slashes. Never absolute. */
  path: string;
  mime: string;
  bytes: number;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  sha256: string;
  createdAt: string;
}

/** Result of validating an image chosen/dropped by the employee. */
export interface ImageInfo {
  mime: ImageMime;
  width: number;
  height: number;
  bytes: number;
}
