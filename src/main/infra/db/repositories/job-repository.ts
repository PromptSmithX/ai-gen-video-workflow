import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { z } from 'zod';
import { CreativePlanSchema, type CreativePlan } from '@shared/concepts';
import type { Job, SegmentClip } from '@shared/domain';
import { PodError, type ErrorCode } from '@shared/errors';
import { canTransition, type JobState } from '@shared/job-state';
import type { JobFilter, JobPatch, JobRepository, NewJob } from '@shared/services';
import type { AspectRatio } from '@shared/provider';
import { nowIso } from '../../../domain/ids';

interface JobRow {
  id: string;
  product_id: string;
  sku_snapshot: string;
  employee_id: string;
  provider: 'muse';
  provider_job_id: string | null;
  provider_reference_id: string | null;
  provider_asset_id: string | null;
  source_asset_id: string;
  prompt_template_id: string;
  prompt_template_version: string;
  prompt_sha256: string;
  prompt_overridden: number;
  duration_seconds: number | null;
  aspect_ratio: string | null;
  state: JobState;
  idempotency_key: string;
  attempt: number;
  output_missing_recovery: number;
  retry_not_before: string | null;
  regenerated_from_job_id: string | null;
  review_status: 'pending' | 'approved' | 'rejected';
  submit_intent_at: string | null;
  accepted_at: string | null;
  completed_at: string | null;
  error_code: string | null;
  safe_error_message: string | null;
  segment: number | null;
  segment_a_path: string | null;
  segment_clips_json: string | null;
  partial_montage_result_json: string | null;
  failed_montage_clips_json: string | null;
  creative_mode: string | null;
  creative_plan_json: string | null;
  created_at: string;
  updated_at: string;
}

const partialMontageResultSchema = z.object({
  includedClipIndices: z.array(z.number().int().min(0).max(3)).min(1).max(3)
    .refine((indices) => indices.every((index, offset) => offset === 0 || index > indices[offset - 1]!)),
  failedClipIndex: z.number().int().min(0).max(3),
  reason: z.literal('OUTPUT_MISSING'),
  targetDurationSeconds: z.number().positive().max(10),
  outputDurationSeconds: z.number().positive().optional(),
  windows: z.array(z.object({ fromSec: z.number().min(0), toSec: z.number().positive() })).optional(),
});

const failedMontageClipsSchema = z.array(z.object({
  index: z.number().int().min(0).max(3),
  attempts: z.number().int().positive(),
  reason: z.literal('OUTPUT_MISSING'),
  providerJobId: z.string().nullable(),
}));

function parsePartialMontageResult(json: string | null): Job['partialMontageResult'] {
  if (!json) return null;
  try {
    const parsed = partialMontageResultSchema.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function mapRow(row: JobRow): Job {
  let failedMontageClips: Job['failedMontageClips'] = [];
  try {
    failedMontageClips = failedMontageClipsSchema.parse(JSON.parse(row.failed_montage_clips_json ?? '[]'));
  } catch {
    // Older rows have no skipped shots.
  }
  let creativePlan: CreativePlan | null = null;
  if (row.creative_plan_json) {
    try {
      const parsed = JSON.parse(row.creative_plan_json);
      const res = CreativePlanSchema.safeParse(parsed);
      if (res.success) {
        creativePlan = res.data;
      }
    } catch {
      // null when the column is empty or invalid, and never throw on a bad row
    }
  }

  let segmentClips: Job['segmentClips'] = [];
  try {
    const raw = row.segment_clips_json ? JSON.parse(row.segment_clips_json) : [];
    if (Array.isArray(raw)) {
      segmentClips = raw.map((x): SegmentClip | null =>
          x &&
            typeof x.path === 'string' &&
            typeof x.sha256 === 'string' &&
            (typeof x.providerJobId === 'string' || x.providerJobId === null) &&
            (typeof x.providerAssetId === 'string' || x.providerAssetId === null) ? x : null,
      );
    }
  } catch {
    // Invalid JSON maps to an empty clip list.
  }
  return {
    id: row.id,
    productId: row.product_id,
    skuSnapshot: row.sku_snapshot,
    employeeId: row.employee_id,
    provider: 'muse',
    providerJobId: row.provider_job_id ?? null,
    providerReferenceId: row.provider_reference_id ?? null,
    providerAssetId: row.provider_asset_id ?? null,
    sourceAssetId: row.source_asset_id,
    promptTemplateId: row.prompt_template_id,
    promptTemplateVersion: row.prompt_template_version,
    promptSha256: row.prompt_sha256,
    promptOverridden: Boolean(row.prompt_overridden),
    durationSeconds: row.duration_seconds ?? null,
    aspectRatio: (row.aspect_ratio as AspectRatio) ?? null,
    state: row.state,
    idempotencyKey: row.idempotency_key,
    attempt: row.attempt,
    outputMissingRecovery: Boolean(row.output_missing_recovery),
    retryNotBefore: row.retry_not_before ?? null,
    regeneratedFromJobId: row.regenerated_from_job_id ?? null,
    reviewStatus: row.review_status,
    submitIntentAt: row.submit_intent_at ?? null,
    acceptedAt: row.accepted_at ?? null,
    completedAt: row.completed_at ?? null,
    errorCode: (row.error_code as ErrorCode) ?? null,
    safeErrorMessage: row.safe_error_message ?? null,
    segment: row.segment ?? 0,
    segmentAPath: row.segment_a_path ?? null,
    segmentClips,
    failedMontageClips,
    partialMontageResult: parsePartialMontageResult(row.partial_montage_result_json),
    creativePlan,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function applySegmentPatch(patch: JobPatch, setClauses: string[], params: unknown[]): void {
  if ('failedMontageClips' in patch) {
    setClauses.push('failed_montage_clips_json = ?');
    params.push(JSON.stringify(patch.failedMontageClips ?? []));
  }
  if ('partialMontageResult' in patch) {
    setClauses.push('partial_montage_result_json = ?');
    params.push(patch.partialMontageResult ? JSON.stringify(patch.partialMontageResult) : null);
  }
  if (patch.outputMissingRecovery !== undefined) {
    setClauses.push('output_missing_recovery = ?');
    params.push(patch.outputMissingRecovery ? 1 : 0);
  }
  if ('retryNotBefore' in patch) {
    setClauses.push('retry_not_before = ?');
    params.push(patch.retryNotBefore ?? null);
  }
  if ('segment' in patch && patch.segment !== undefined) {
    setClauses.push('segment = ?');
    params.push(patch.segment);
  }
  if ('segmentAPath' in patch) {
    setClauses.push('segment_a_path = ?');
    params.push(patch.segmentAPath ?? null);
  }
  if ('segmentClips' in patch) {
    const clips = patch.segmentClips as Job['segmentClips'] | undefined;
    setClauses.push('segment_clips_json = ?');
    params.push(clips?.length ? JSON.stringify(clips) : null);
  }
}

export class SqliteJobRepository implements JobRepository {
  constructor(private readonly db: DatabaseSync) {}

  listSkusForDatePrefix(prefix: string): string[] {
    const rows = this.db.prepare('SELECT DISTINCT sku_snapshot FROM jobs WHERE sku_snapshot LIKE ?').all(`${prefix}-%`) as Array<{ sku_snapshot: string }>;
    return rows.map((row) => row.sku_snapshot);
  }

  listRecentCreativePlans(templateId: string, limit: number): CreativePlan[] {
    if (!Number.isInteger(limit) || limit <= 0) return [];
    const stmt = this.db.prepare(`
      SELECT creative_plan_json FROM jobs
      WHERE prompt_template_id = ? AND creative_plan_json IS NOT NULL
        AND state IN ('QUEUED', 'SUBMITTING', 'RUNNING', 'DOWNLOADING', 'AMBIGUOUS', 'SUCCEEDED', 'DOWNLOAD_FAILED')
      ORDER BY created_at DESC, rowid DESC
    `);
    const rows = stmt.iterate(templateId) as unknown as Iterable<{ creative_plan_json: string }>;
    const plans: CreativePlan[] = [];
    for (const row of rows) {
      if (!row.creative_plan_json) continue;
      try {
        const parsed = JSON.parse(row.creative_plan_json);
        const res = CreativePlanSchema.safeParse(parsed);
        if (res.success) {
          plans.push(res.data);
          if (plans.length >= limit) break;
        }
      } catch {
        // skip invalid rows
      }
    }
    return plans;
  }

  insert(job: NewJob): Job {
    // Check if idempotency key already exists
    const existing = this.findByIdempotencyKey(job.idempotencyKey);
    if (existing) {
      throw new PodError('INVALID_STATE', 'Duplicate idempotency key');
    }

    const now = nowIso();
    const state = job.state ?? 'QUEUED';
    const attempt = 0;
    const reviewStatus = 'pending';
    const creativeMode = job.creativePlan ? job.creativePlan.modeId : null;
    const creativePlanJson = job.creativePlan ? JSON.stringify(job.creativePlan) : null;

    const stmt = this.db.prepare(`
      INSERT INTO jobs (
        id, product_id, sku_snapshot, employee_id, provider,
        provider_job_id, provider_reference_id, provider_asset_id,
        source_asset_id, prompt_template_id, prompt_template_version,
        prompt_sha256, prompt_overridden, duration_seconds, aspect_ratio,
        state, idempotency_key, attempt, regenerated_from_job_id,
        review_status, submit_intent_at, accepted_at, completed_at,
        error_code, safe_error_message, creative_mode, creative_plan_json,
        created_at, updated_at
      ) VALUES (
        ?, ?, ?, ?, ?,
        ?, ?, ?,
        ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?
      )
    `);

    try {
      stmt.run(
        job.id,
        job.productId,
        job.skuSnapshot,
        job.employeeId,
        'muse',
        null,
        null,
        null,
        job.sourceAssetId,
        job.promptTemplateId,
        job.promptTemplateVersion,
        job.promptSha256,
        job.promptOverridden ? 1 : 0,
        job.durationSeconds ?? null,
        job.aspectRatio ?? null,
        state,
        job.idempotencyKey,
        attempt,
        job.regeneratedFromJobId ?? null,
        reviewStatus,
        null,
        null,
        null,
        null,
        null,
        creativeMode,
        creativePlanJson,
        now,
        now,
      );
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('UNIQUE constraint failed') && msg.includes('idempotency_key')) {
        throw new PodError('INVALID_STATE', 'Duplicate idempotency key');
      }
      throw err;
    }

    return this.getById(job.id)!;
  }

  getById(id: string): Job | null {
    const stmt = this.db.prepare('SELECT * FROM jobs WHERE id = ?');
    const row = stmt.get(id) as unknown as JobRow | undefined;
    return row ? mapRow(row) : null;
  }

  findByIdempotencyKey(key: string): Job | null {
    const stmt = this.db.prepare('SELECT * FROM jobs WHERE idempotency_key = ?');
    const row = stmt.get(key) as unknown as JobRow | undefined;
    return row ? mapRow(row) : null;
  }

  listActive(): Job[] {
    const stmt = this.db.prepare(`
      SELECT * FROM jobs
      WHERE state IN ('QUEUED', 'SUBMITTING', 'RUNNING', 'DOWNLOADING')
      ORDER BY created_at ASC
    `);
    const rows = stmt.all() as unknown as JobRow[];
    return rows.map(mapRow);
  }

  list(filter?: JobFilter): Job[] {
    const conditions: string[] = [];
    const params: (string | number)[] = [];

    let joinProducts = false;

    if (filter?.category) {
      joinProducts = true;
      conditions.push('products.category = ?');
      params.push(filter.category);
    }

    if (filter?.sku) {
      conditions.push('jobs.sku_snapshot = ?');
      params.push(filter.sku);
    }

    if (filter?.employeeId) {
      conditions.push('jobs.employee_id = ?');
      params.push(filter.employeeId);
    }

    if (filter?.states && filter.states.length > 0) {
      const placeholders = filter.states.map(() => '?').join(', ');
      conditions.push(`jobs.state IN (${placeholders})`);
      for (const s of filter.states) {
        params.push(s);
      }
    }

    if (filter?.templateVersion) {
      conditions.push('jobs.prompt_template_version = ?');
      params.push(filter.templateVersion);
    }

    if (filter?.reviewStatus) {
      conditions.push('jobs.review_status = ?');
      params.push(filter.reviewStatus);
    }

    if (filter?.from) {
      conditions.push('jobs.created_at >= ?');
      params.push(filter.from);
    }

    if (filter?.to) {
      conditions.push('jobs.created_at <= ?');
      params.push(filter.to);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const fromClause = joinProducts
      ? 'FROM jobs JOIN products ON jobs.product_id = products.id'
      : 'FROM jobs';

    const limit = filter?.limit ?? 200;
    const offset = filter?.offset ?? 0;

    const sql = `
      SELECT jobs.* ${fromClause}
      ${whereClause}
      ORDER BY jobs.created_at DESC
      LIMIT ? OFFSET ?
    `;

    params.push(limit, offset);

    const stmt = this.db.prepare(sql);
    const rows = stmt.all(...params) as unknown as JobRow[];
    return rows.map(mapRow);
  }

  transition(id: string, to: JobState, patch?: JobPatch): Job {
    const current = this.getById(id);
    if (!current) {
      throw new PodError('NOT_FOUND', 'Job not found');
    }

    if (!canTransition(current.state, to)) {
      throw new PodError('INVALID_STATE', `Cannot transition job from ${current.state} to ${to}`);
    }

    const setClauses: string[] = ['state = ?', 'updated_at = ?'];
    const now = nowIso();
    const params: unknown[] = [to, now];

    if (patch) {
      if ('providerJobId' in patch) {
        setClauses.push('provider_job_id = ?');
        params.push(patch.providerJobId ?? null);
      }
      if ('providerReferenceId' in patch) {
        setClauses.push('provider_reference_id = ?');
        params.push(patch.providerReferenceId ?? null);
      }
      if ('providerAssetId' in patch) {
        setClauses.push('provider_asset_id = ?');
        params.push(patch.providerAssetId ?? null);
      }
      if ('submitIntentAt' in patch) {
        setClauses.push('submit_intent_at = ?');
        params.push(patch.submitIntentAt ?? null);
      }
      if ('acceptedAt' in patch) {
        setClauses.push('accepted_at = ?');
        params.push(patch.acceptedAt ?? null);
      }
      if ('completedAt' in patch) {
        setClauses.push('completed_at = ?');
        params.push(patch.completedAt ?? null);
      }
      if ('errorCode' in patch) {
        setClauses.push('error_code = ?');
        params.push(patch.errorCode ?? null);
      }
      if ('safeErrorMessage' in patch) {
        setClauses.push('safe_error_message = ?');
        params.push(patch.safeErrorMessage ?? null);
      }
      if ('attempt' in patch && patch.attempt !== undefined) {
        setClauses.push('attempt = ?');
        params.push(patch.attempt);
      }
      if ('reviewStatus' in patch && patch.reviewStatus !== undefined) {
        setClauses.push('review_status = ?');
        params.push(patch.reviewStatus);
      }
      applySegmentPatch(patch, setClauses, params);
    }

    // Atomic update expecting current.state
    const sql = `
      UPDATE jobs
      SET ${setClauses.join(', ')}
      WHERE id = ? AND state = ?
    `;
    params.push(id, current.state);

    const stmt = this.db.prepare(sql);
    const result = (stmt as StatementSync).run(...(params as Parameters<StatementSync['run']>));

    if (result.changes !== 1) {
      throw new PodError(
        'INVALID_STATE',
        `Job state changed concurrently or transition failed (expected state ${current.state})`,
      );
    }

    return this.getById(id)!;
  }

  update(id: string, patch: JobPatch): Job {
    const current = this.getById(id);
    if (!current) {
      throw new PodError('NOT_FOUND', 'Job not found');
    }

    const setClauses: string[] = ['updated_at = ?'];
    const now = nowIso();
    const params: unknown[] = [now];

    if ('providerJobId' in patch) {
      setClauses.push('provider_job_id = ?');
      params.push(patch.providerJobId ?? null);
    }
    if ('providerReferenceId' in patch) {
      setClauses.push('provider_reference_id = ?');
      params.push(patch.providerReferenceId ?? null);
    }
    if ('providerAssetId' in patch) {
      setClauses.push('provider_asset_id = ?');
      params.push(patch.providerAssetId ?? null);
    }
    if ('submitIntentAt' in patch) {
      setClauses.push('submit_intent_at = ?');
      params.push(patch.submitIntentAt ?? null);
    }
    if ('acceptedAt' in patch) {
      setClauses.push('accepted_at = ?');
      params.push(patch.acceptedAt ?? null);
    }
    if ('completedAt' in patch) {
      setClauses.push('completed_at = ?');
      params.push(patch.completedAt ?? null);
    }
    if ('errorCode' in patch) {
      setClauses.push('error_code = ?');
      params.push(patch.errorCode ?? null);
    }
    if ('safeErrorMessage' in patch) {
      setClauses.push('safe_error_message = ?');
      params.push(patch.safeErrorMessage ?? null);
    }
    if ('attempt' in patch && patch.attempt !== undefined) {
      setClauses.push('attempt = ?');
      params.push(patch.attempt);
    }
    if ('reviewStatus' in patch && patch.reviewStatus !== undefined) {
      setClauses.push('review_status = ?');
      params.push(patch.reviewStatus);
    }
    applySegmentPatch(patch, setClauses, params);

    const sql = `
      UPDATE jobs
      SET ${setClauses.join(', ')}
      WHERE id = ?
    `;
    params.push(id);

    const stmt = this.db.prepare(sql);
    (stmt as StatementSync).run(...(params as Parameters<StatementSync['run']>));

    return this.getById(id)!;
  }
}
