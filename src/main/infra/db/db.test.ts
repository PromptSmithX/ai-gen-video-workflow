import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PodError } from '@shared/errors';
import { nextDatedSku } from '@shared/domain';
import type { NewJob, PodDatabase } from '@shared/services';
import { newId } from '../../domain/ids';
import { openDatabase, restoreFrom } from './index';
import { MIGRATIONS } from './migrations';

describe('Database and Repositories', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pod-db-test-'));
  });

  afterEach(() => {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  it('upgrades v5 jobs without retrying old failures and persists recovery metadata on reopen', () => {
    const dbPath = path.join(tmpDir, 'v5-recovery.db');
    const raw = new DatabaseSync(dbPath);
    raw.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)');
    for (const migration of MIGRATIONS.slice(0, 5)) {
      migration.up(raw);
      raw.prepare('INSERT INTO schema_migrations VALUES (?,?,?)').run(migration.version, migration.name, '2026-12-02T00:00:00Z');
    }
    raw.exec(`
      INSERT INTO products VALUES ('p-old','OLD-SKU','t-shirt',NULL,'2026-12-02','2026-12-02');
      INSERT INTO jobs (id,product_id,sku_snapshot,employee_id,provider,source_asset_id,
        prompt_template_id,prompt_template_version,prompt_sha256,prompt_overridden,state,idempotency_key,
        attempt,review_status,error_code,created_at,updated_at)
      VALUES ('old-job','p-old','OLD-SKU','emp','muse','source','product-review','v2','frozen-hash',0,
        'FAILED_PROVIDER','old-key',1,'pending','OUTPUT_MISSING','2026-12-02','2026-12-02');
    `);
    raw.close();
    const upgraded = openDatabase(dbPath);
    expect(upgraded.jobs.getById('old-job')).toMatchObject({ state: 'FAILED_PROVIDER', attempt: 1, outputMissingRecovery: false, retryNotBefore: null, promptSha256: 'frozen-hash' });
    const deadline = '2026-12-02T12:00:05.000Z';
    upgraded.jobs.transition('old-job', 'QUEUED', { outputMissingRecovery: true, retryNotBefore: deadline, attempt: 2 });
    upgraded.close();
    const reopened = openDatabase(dbPath);
    expect(reopened.jobs.getById('old-job')).toMatchObject({ state: 'QUEUED', attempt: 2, outputMissingRecovery: true, retryNotBefore: deadline, promptSha256: 'frozen-hash' });
    reopened.jobs.update('old-job', { outputMissingRecovery: false, retryNotBefore: null });
    expect(reopened.jobs.getById('old-job')).toMatchObject({ outputMissingRecovery: false, retryNotBefore: null });
    reopened.close();
  });

  it('migrates v6 jobs without reopening failures and persists a reserved partial export and its result', () => {
    const dbPath = path.join(tmpDir, 'v6-partial.db');
    const raw = new DatabaseSync(dbPath);
    raw.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)');
    for (const migration of MIGRATIONS.slice(0, 6)) {
      migration.up(raw);
      raw.prepare('INSERT INTO schema_migrations VALUES (?,?,?)').run(migration.version, migration.name, '2026-12-02');
    }
    raw.exec(`
      INSERT INTO products VALUES ('p','PARTIAL','t-shirt',NULL,'2026-12-02','2026-12-02');
      INSERT INTO jobs (id,product_id,sku_snapshot,employee_id,provider,source_asset_id,
        prompt_template_id,prompt_template_version,prompt_sha256,prompt_overridden,state,idempotency_key,
        attempt,review_status,error_code,created_at,updated_at)
      VALUES ('j','p','PARTIAL','emp','muse','source','tshirt-concepts','v12','frozen-hash',0,
        'FAILED_PROVIDER','key',4,'pending','OUTPUT_MISSING','2026-12-02','2026-12-02');
    `);
    raw.close();
    const upgraded = openDatabase(dbPath);
    expect(upgraded.jobs.getById('j')).toMatchObject({ state: 'FAILED_PROVIDER', partialMontageResult: null, attempt: 4, promptSha256: 'frozen-hash' });
    const result = { includedClipIndices: [0, 1], failedClipIndex: 2, reason: 'OUTPUT_MISSING' as const, targetDurationSeconds: 10 };
    upgraded.jobs.transition('j', 'DOWNLOADING', { partialMontageResult: result });
    upgraded.close();
    const reopened = openDatabase(dbPath);
    expect(reopened.jobs.getById('j')).toMatchObject({ state: 'DOWNLOADING', partialMontageResult: result, promptSha256: 'frozen-hash' });
    reopened.jobs.update('j', { partialMontageResult: { ...result, outputDurationSeconds: 10, windows: [{ fromSec: 2, toSec: 7 }, { fromSec: 5, toSec: 10 }] } });
    expect(reopened.jobs.getById('j')?.partialMontageResult?.windows).toHaveLength(2);
    const saved = { path: 'PARTIAL/segments/shot-2.mp4', providerJobId: 'p2', providerAssetId: 'a2', sha256: 'hash-2' };
    const failed = { index: 0, attempts: 5, reason: 'OUTPUT_MISSING' as const, providerJobId: 'failed-1' };
    reopened.jobs.update('j', { segmentClips: [null, saved, null], failedMontageClips: [failed] });
    reopened.close();
    const restored = openDatabase(dbPath);
    expect(restored.jobs.getById('j')?.segmentClips).toEqual([null, saved, null]);
    expect(restored.jobs.getById('j')?.failedMontageClips).toEqual([failed]);
    restored.close();
  });

  describe('Migrations', () => {
    it('applies migrations to fresh db, records version, and is idempotent on re-open', () => {
      const dbPath = path.join(tmpDir, 'test.db');
      const db1 = openDatabase(dbPath);

      // Verify schema_migrations table
      const rawDb = new DatabaseSync(dbPath);
      const rows = rawDb.prepare('SELECT version, name FROM schema_migrations ORDER BY version ASC').all() as Array<{
        version: number;
        name: string;
      }>;
      expect(rows).toHaveLength(MIGRATIONS.length);
      expect(rows[0]?.version).toBe(1);
      expect(rows[0]?.name).toBe('initial_schema');
      expect(rows[1]?.version).toBe(2);
      expect(rows[1]?.name).toBe('assets_interior_artwork_role');
      expect(rows[2]?.version).toBe(3);
      expect(rows[2]?.name).toBe('jobs_two_clip_segments');
      expect(rows[3]?.version).toBe(4);
      expect(rows[3]?.name).toBe('jobs_creative_plan');
      rawDb.close();
      db1.close();

      // Re-open
      const db2 = openDatabase(dbPath);
      const rawDb2 = new DatabaseSync(dbPath);
      const rows2 = rawDb2.prepare('SELECT version, name FROM schema_migrations ORDER BY version ASC').all() as Array<{
        version: number;
        name: string;
      }>;
      expect(rows2).toHaveLength(MIGRATIONS.length);
      expect(rows2[0]?.version).toBe(1);
      expect(rows2[1]?.version).toBe(2);
      expect(rows2[2]?.version).toBe(3);
      expect(rows2[3]?.version).toBe(4);
      rawDb2.close();
      db2.close();
    });

    it('migrates v1 database to v2: preserves all rows across 4 old roles, recreates indexes, allows interior_artwork and rejects invalid role', () => {
      const dbPath = path.join(tmpDir, 'v1_upgrade.db');
      const rawDb = new DatabaseSync(dbPath);
      rawDb.exec(`
        PRAGMA journal_mode = WAL;
        PRAGMA foreign_keys = ON;
      `);

      // Run v1 migration only
      MIGRATIONS[0]!.up(rawDb);
      rawDb.exec(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          version INTEGER PRIMARY KEY,
          name TEXT NOT NULL,
          applied_at TEXT NOT NULL
        );
        INSERT INTO schema_migrations (version, name, applied_at)
        VALUES (1, 'initial_schema', '${new Date().toISOString()}');
      `);

      // Insert product and job
      rawDb.exec(`
        INSERT INTO products (id, sku, category, product_name, created_at, updated_at)
        VALUES ('prod-1', 'SKU-001', 't-shirt', 'T-Shirt 1', '2026-11-25T00:00:00.000Z', '2026-11-25T00:00:00.000Z');

        INSERT INTO jobs (
          id, product_id, sku_snapshot, employee_id, provider, source_asset_id,
          prompt_template_id, prompt_template_version, prompt_sha256, prompt_overridden,
          state, idempotency_key, attempt, review_status, created_at, updated_at
        ) VALUES (
          'job-1', 'prod-1', 'SKU-001', 'emp-1', 'muse', 'asset-source',
          'tpl-1', 'v1', 'hash-prompt', 0,
          'QUEUED', 'key-1', 0, 'pending', '2026-11-25T00:00:00.000Z', '2026-11-25T00:00:00.000Z'
        );
      `);

      // Insert asset rows for all 4 old roles
      const oldAssets = [
        {
          id: 'asset-1',
          product_id: 'prod-1',
          job_id: null,
          role: 'source_image',
          path: 'SKU-001/source/orig.png',
          mime: 'image/png',
          bytes: 1234,
          width: 800,
          height: 600,
          duration_ms: null,
          sha256: 'sha-source',
          created_at: '2026-11-25T01:00:00.000Z',
        },
        {
          id: 'asset-2',
          product_id: 'prod-1',
          job_id: 'job-1',
          role: 'generated_video',
          path: 'SKU-001/videos/SKU-001-video-001.mp4',
          mime: 'video/mp4',
          bytes: 54321,
          width: null,
          height: null,
          duration_ms: 5000,
          sha256: 'sha-video',
          created_at: '2026-11-25T02:00:00.000Z',
        },
        {
          id: 'asset-3',
          product_id: 'prod-1',
          job_id: 'job-1',
          role: 'thumbnail',
          path: 'SKU-001/thumbnails/thumb.jpg',
          mime: 'image/jpeg',
          bytes: 432,
          width: 200,
          height: 150,
          duration_ms: null,
          sha256: 'sha-thumb',
          created_at: '2026-11-25T03:00:00.000Z',
        },
        {
          id: 'asset-4',
          product_id: 'prod-1',
          job_id: 'job-1',
          role: 'prompt_snapshot',
          path: 'SKU-001/prompts/prompt.md',
          mime: 'text/markdown',
          bytes: 50,
          width: null,
          height: null,
          duration_ms: null,
          sha256: 'sha-prompt',
          created_at: '2026-11-25T04:00:00.000Z',
        },
      ];

      const insertStmt = rawDb.prepare(`
        INSERT INTO assets (
          id, product_id, job_id, role, path, mime, bytes, width, height, duration_ms, sha256, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      for (const a of oldAssets) {
        insertStmt.run(
          a.id,
          a.product_id,
          a.job_id,
          a.role,
          a.path,
          a.mime,
          a.bytes,
          a.width,
          a.height,
          a.duration_ms,
          a.sha256,
          a.created_at,
        );
      }

      // Verify v1 rejects interior_artwork before migration
      expect(() => {
        insertStmt.run(
          'asset-cal-fail',
          'prod-1',
          'job-1',
          'interior_artwork',
          'SKU-001/source/art.png',
          'image/png',
          500,
          null,
          null,
          null,
          'sha-cal',
          '2026-11-25T05:00:00.000Z',
        );
      }).toThrow();

      rawDb.close();

      // Now open through openDatabase which runs runMigrations()
      const podDb = openDatabase(dbPath);

      // Verify schema_migrations now contains version 2
      const postDb = new DatabaseSync(dbPath);
      const migRows = postDb.prepare('SELECT version, name FROM schema_migrations ORDER BY version ASC').all() as Array<{
        version: number;
        name: string;
      }>;
      expect(migRows).toHaveLength(MIGRATIONS.length);
      expect(migRows[1]?.version).toBe(2);
      expect(migRows[1]?.name).toBe('assets_interior_artwork_role');

      // Verify every old asset row is identical across all columns
      const migratedAssets = postDb.prepare('SELECT * FROM assets ORDER BY id ASC').all();
      expect(migratedAssets).toEqual(oldAssets);

      // Verify indexes exist
      const indexRows = postDb.prepare(`
        SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'assets'
      `).all() as Array<{ name: string }>;
      const indexNames = indexRows.map((r) => r.name);
      expect(indexNames).toContain('idx_assets_product_id');
      expect(indexNames).toContain('idx_assets_job_id');

      // Verify inserting interior_artwork works now
      const newAsset = podDb.assets.insert({
        productId: 'prod-1',
        jobId: 'job-1',
        role: 'interior_artwork',
        path: 'SKU-001/source/SKU-001-interior-artwork.png',
        mime: 'image/png',
        bytes: 2048,
        width: 1024,
        height: 768,
        durationMs: null,
        sha256: 'sha-cal-valid',
      });
      expect(newAsset.id).toBeDefined();
      expect(newAsset.role).toBe('interior_artwork');

      // Verify round-tripping via repository
      const fetched = podDb.assets.getById(newAsset.id);
      expect(fetched).toEqual(newAsset);

      const jobAssets = podDb.assets.listByJob('job-1');
      expect(jobAssets.some((a) => a.role === 'interior_artwork')).toBe(true);

      const prodAssets = podDb.assets.listByProduct('prod-1');
      expect(prodAssets.some((a) => a.role === 'interior_artwork')).toBe(true);

      // Verify an unknown role still fails the CHECK constraint
      expect(() => {
        postDb.prepare(`
          INSERT INTO assets (
            id, product_id, job_id, role, path, mime, bytes, width, height, duration_ms, sha256, created_at
          ) VALUES (
            'asset-invalid', 'prod-1', 'job-1', 'unknown_role', 'p.png', 'image/png', 10, null, null, null, 'sha', '2026-11-25'
          )
        `).run();
      }).toThrow();

      postDb.close();
      podDb.close();

      // Verify re-opening is idempotent
      const reopenDb = openDatabase(dbPath);
      const reopenAssets = reopenDb.assets.listByProduct('prod-1');
      expect(reopenAssets).toHaveLength(5); // 4 old + 1 new interior_artwork
      reopenDb.close();
    });

    it('migrates v3 database to v4: preserves old jobs with creativePlan null, creates idx_jobs_creative_mode, and supports creativePlan', () => {
      const dbPath = path.join(tmpDir, 'v3_upgrade.db');
      const rawDb = new DatabaseSync(dbPath);
      rawDb.exec(`
        PRAGMA journal_mode = WAL;
        PRAGMA foreign_keys = ON;
      `);

      // Run v1, v2, v3
      MIGRATIONS[0]!.up(rawDb);
      MIGRATIONS[1]!.up(rawDb);
      MIGRATIONS[2]!.up(rawDb);
      rawDb.exec(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          version INTEGER PRIMARY KEY,
          name TEXT NOT NULL,
          applied_at TEXT NOT NULL
        );
        INSERT INTO schema_migrations (version, name, applied_at) VALUES
          (1, 'initial_schema', '${new Date().toISOString()}'),
          (2, 'assets_interior_artwork_role', '${new Date().toISOString()}'),
          (3, 'jobs_two_clip_segments', '${new Date().toISOString()}');
      `);

      // Insert product and job in v3
      rawDb.exec(`
        INSERT INTO products (id, sku, category, product_name, created_at, updated_at)
        VALUES ('prod-v3', 'SKU-V3', 't-shirt', 'Old Shirt', '2026-11-25T00:00:00.000Z', '2026-11-25T00:00:00.000Z');

        INSERT INTO jobs (
          id, product_id, sku_snapshot, employee_id, provider, source_asset_id,
          prompt_template_id, prompt_template_version, prompt_sha256, prompt_overridden,
          state, idempotency_key, attempt, review_status, segment, created_at, updated_at
        ) VALUES (
          'job-v3', 'prod-v3', 'SKU-V3', 'emp-1', 'muse', 'asset-source',
          'tshirt-review', 'v1', 'hash-prompt', 0,
          'QUEUED', 'key-v3', 0, 'pending', 0, '2026-11-25T00:00:00.000Z', '2026-11-25T00:00:00.000Z'
        );
      `);
      rawDb.close();

      // Open with openDatabase which runs migration v4
      const podDb = openDatabase(dbPath);

      // Verify old job row has creativePlan: null
      const oldJob = podDb.jobs.getById('job-v3');
      expect(oldJob).not.toBeNull();
      expect(oldJob?.creativePlan).toBeNull();

      // Verify index idx_jobs_creative_mode exists
      const postDb = new DatabaseSync(dbPath);
      const indexRows = postDb.prepare(`
        SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'jobs'
      `).all() as Array<{ name: string }>;
      const indexNames = indexRows.map((r) => r.name);
      expect(indexNames).toContain('idx_jobs_creative_mode');
      postDb.close();

      // Verify inserting new job with creativePlan works
      const plan = {
        libraryId: 'tshirt-concepts',
        libraryVersion: '1.0.0',
        seed: 12345,
        modeId: 'flat-lay',
        scriptId: 'smooth-and-point',
        sceneId: 'studio-table',
        castId: null,
        lightingId: 'natural-soft',
        moodId: 'clean-bright',
        shotStructure: 'single' as const,
        forcedMode: false,
      };

      const newJob = podDb.jobs.insert({
        id: 'job-v4',
        productId: 'prod-v3',
        skuSnapshot: 'SKU-V3',
        employeeId: 'emp-1',
        provider: 'muse',
        sourceAssetId: 'asset-source',
        promptTemplateId: 'tshirt-concepts',
        promptTemplateVersion: '1.0.0',
        promptSha256: 'hash-concept',
        promptOverridden: false,
        durationSeconds: 10,
        aspectRatio: '9:16',
        idempotencyKey: 'key-v4',
        regeneratedFromJobId: null,
        creativePlan: plan,
      });

      expect(newJob.creativePlan).toEqual(plan);
      const fetched = podDb.jobs.getById('job-v4');
      expect(fetched?.creativePlan).toEqual(plan);

      // Verify listRecentCreativePlans returns the plan
      const recent = podDb.jobs.listRecentCreativePlans('tshirt-concepts', 10);
      expect(recent).toEqual([plan]);

      podDb.close();
    });

    it('works with :memory:', () => {
      const db = openDatabase(':memory:');
      expect(db.products.list()).toEqual([]);
      db.close();
    });
  });

  describe('ProductRepository', () => {
    let db: PodDatabase;

    beforeEach(() => {
      db = openDatabase(':memory:');
    });

    afterEach(() => {
      db.close();
    });

    it('upsertBySku creates product and updates on duplicate SKU', () => {
      const p1 = db.products.upsertBySku({
        sku: 'TSHIRT-001',
        category: 't-shirt',
        productName: 'Cool T-Shirt',
      });

      expect(p1.id).toBeDefined();
      expect(p1.sku).toBe('TSHIRT-001');
      expect(p1.category).toBe('t-shirt');
      expect(p1.productName).toBe('Cool T-Shirt');

      // Retrieve
      const fetched = db.products.getBySku('TSHIRT-001');
      expect(fetched).toEqual(p1);

      const fetchedById = db.products.getById(p1.id);
      expect(fetchedById).toEqual(p1);

      // Upsert update
      const p2 = db.products.upsertBySku({
        sku: 'TSHIRT-001',
        category: 't-shirt',
        productName: 'Cooler T-Shirt',
      });

      expect(p2.id).toBe(p1.id);
      expect(p2.productName).toBe('Cooler T-Shirt');

      const all = db.products.list();
      expect(all).toHaveLength(1);
      expect(all[0]?.productName).toBe('Cooler T-Shirt');
    });
  });

  describe('JobRepository', () => {
    let db: PodDatabase;
    let productId: string;
    let sourceAssetId: string;

    beforeEach(() => {
      db = openDatabase(':memory:');
      const prod = db.products.upsertBySku({
        sku: 'MUG-001',
        category: 'mug',
        productName: 'Coffee Mug',
      });
      productId = prod.id;

      const asset = db.assets.insert({
        productId,
        jobId: null,
        role: 'source_image',
        path: 'MUG-001/source/MUG-001-original.png',
        mime: 'image/png',
        bytes: 1024,
        width: 100,
        height: 100,
        durationMs: null,
        sha256: 'abc123hash',
      });
      sourceAssetId = asset.id;
    });

    afterEach(() => {
      db.close();
    });

    function makeJobInput(overrides?: Partial<NewJob>): NewJob {
      const base: NewJob = {
        id: newId(),
        productId,
        skuSnapshot: 'MUG-001',
        employeeId: 'emp-42',
        provider: 'muse',
        sourceAssetId,
        promptTemplateId: 'product-review-v1',
        promptTemplateVersion: '1.0',
        promptSha256: 'prompt-digest',
        promptOverridden: false,
        durationSeconds: 5,
        aspectRatio: '9:16',
        idempotencyKey: newId(),
        regeneratedFromJobId: null,
      };
      return {
        ...base,
        ...overrides,
        provider: 'muse',
      };
    }

    it('nextSku skips the suffixes already used by jobs of the same day', () => {
      const now = new Date();
      const ymd = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
      db.jobs.insert(makeJobInput({ skuSnapshot: `${ymd}-001` }));
      db.jobs.insert(makeJobInput({ skuSnapshot: `${ymd}-004` }));
      db.jobs.insert(makeJobInput({ skuSnapshot: `${ymd}-002` }));
      expect(nextDatedSku(ymd, db.jobs.listSkusForDatePrefix(ymd))).toBe(`${ymd}-005`);
    });

    it('nextSku starts at 001 on a day with no jobs', () => {
      const now = new Date();
      const ymd = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
      db.jobs.insert(makeJobInput({ skuSnapshot: '20990101-999' }));
      expect(nextDatedSku(ymd, db.jobs.listSkusForDatePrefix(ymd))).toBe(`${ymd}-001`);
    });

    it('inserts a new job and enforces unique idempotency key with PodError(INVALID_STATE)', () => {
      const key = newId();
      const input1 = makeJobInput({ idempotencyKey: key });
      const job1 = db.jobs.insert(input1);

      expect(job1.id).toBe(input1.id);
      expect(job1.state).toBe('QUEUED');
      expect(job1.attempt).toBe(0);
      expect(job1.reviewStatus).toBe('pending');
      expect(job1.idempotencyKey).toBe(key);

      const input2 = makeJobInput({ id: newId(), idempotencyKey: key });
      expect(() => db.jobs.insert(input2)).toThrow(PodError);
      try {
        db.jobs.insert(input2);
      } catch (err: unknown) {
        expect((err as PodError).code).toBe('INVALID_STATE');
      }
    });

    it('supports allowed transitions and rejects forbidden transitions', () => {
      const job = db.jobs.insert(makeJobInput());
      expect(job.state).toBe('QUEUED');

      // Valid: QUEUED -> SUBMITTING
      const s1 = db.jobs.transition(job.id, 'SUBMITTING', { submitIntentAt: new Date().toISOString() });
      expect(s1.state).toBe('SUBMITTING');
      expect(s1.submitIntentAt).toBeDefined();

      // Valid: SUBMITTING -> RUNNING
      const s2 = db.jobs.transition(job.id, 'RUNNING', {
        providerJobId: 'prov-123',
        acceptedAt: new Date().toISOString(),
      });
      expect(s2.state).toBe('RUNNING');
      expect(s2.providerJobId).toBe('prov-123');

      // Invalid: RUNNING -> QUEUED
      expect(() => db.jobs.transition(job.id, 'QUEUED')).toThrow(PodError);
      try {
        db.jobs.transition(job.id, 'QUEUED');
      } catch (err: unknown) {
        expect((err as PodError).code).toBe('INVALID_STATE');
      }
    });

    it('detects concurrent state changes between read and transition', () => {
      const job = db.jobs.insert(makeJobInput());

      // Simulate a concurrent update directly in SQLite
      const rawDb = (db as unknown as { jobs: { db: DatabaseSync } }).jobs.db;
      rawDb.prepare("UPDATE jobs SET state = 'SUBMITTING' WHERE id = ?").run(job.id);

      // Now attempt transition from QUEUED -> CANCELLED
      // But job is actually SUBMITTING now!
      expect(() => db.jobs.transition(job.id, 'CANCELLED')).toThrow(PodError);
      try {
        db.jobs.transition(job.id, 'CANCELLED');
      } catch (err: unknown) {
        expect((err as PodError).code).toBe('INVALID_STATE');
      }
    });

    it('supports list filters and sorting newest first with default limit 200', () => {
      const prod2 = db.products.upsertBySku({ sku: 'HOODIE-002', category: 'hoodie', productName: 'Hoodie' });

      const j1 = db.jobs.insert(makeJobInput({ skuSnapshot: 'MUG-001', employeeId: 'alice' }));
      const j2 = db.jobs.insert(
        makeJobInput({
          productId: prod2.id,
          skuSnapshot: 'HOODIE-002',
          employeeId: 'bob',
          state: 'RUNNING',
        }),
      );

      // Filter by SKU
      const bySku = db.jobs.list({ sku: 'MUG-001' });
      expect(bySku.map((j) => j.id)).toContain(j1.id);
      expect(bySku.map((j) => j.id)).not.toContain(j2.id);

      // Filter by category
      const byCat = db.jobs.list({ category: 'hoodie' });
      expect(byCat.map((j) => j.id)).toContain(j2.id);
      expect(byCat.map((j) => j.id)).not.toContain(j1.id);

      // Filter by employee
      const byEmp = db.jobs.list({ employeeId: 'alice' });
      expect(byEmp.map((j) => j.id)).toEqual([j1.id]);

      // Filter by state
      const byState = db.jobs.list({ states: ['RUNNING'] });
      expect(byState.map((j) => j.id)).toEqual([j2.id]);

      // Active jobs (oldest first)
      const active = db.jobs.listActive();
      expect(active).toHaveLength(2);
      expect(active[0]?.id).toBe(j1.id);
      expect(active[1]?.id).toBe(j2.id);
    });

    it('updates non-state fields using update()', () => {
      const job = db.jobs.insert(makeJobInput());
      const updated = db.jobs.update(job.id, {
        providerReferenceId: 'ref-999',
        attempt: 1,
        reviewStatus: 'approved',
      });

      expect(updated.providerReferenceId).toBe('ref-999');
      expect(updated.attempt).toBe(1);
      expect(updated.reviewStatus).toBe('approved');
      expect(updated.state).toBe(job.state);
    });

    it('new jobs start at segment 0; segment fields round-trip via update() and transition()', () => {
      const job = db.jobs.insert(makeJobInput());
      expect(job.segment).toBe(0);
      expect(job.segmentAPath).toBeNull();
      const u = db.jobs.update(job.id, { segment: 1, segmentAPath: 'SKU/segments/x-a.mp4' });
      expect(u.segment).toBe(1);
      expect(u.segmentAPath).toBe('SKU/segments/x-a.mp4');
      const t = db.jobs.transition(job.id, 'SUBMITTING', { segmentAPath: null });
      expect(t.segment).toBe(1);
      expect(t.segmentAPath).toBeNull();
    });

    it('migration v5 adds segment_clips_json; segmentClips round-trips through transition and survives reopening the database', () => {
      const dbPath = path.join(tmpDir, 'segment-clips.db');
      let fileDb = openDatabase(dbPath);
      const schemaDb = new DatabaseSync(dbPath);
      const columns = schemaDb.prepare('PRAGMA table_info(jobs)').all() as Array<{ name: string }>;
      schemaDb.close();
      expect(columns.map((column) => column.name)).toContain('segment_clips_json');
      const product = fileDb.products.upsertBySku({ sku: 'SKU', category: 't-shirt', productName: 'Tee' });
      const source = fileDb.assets.insert({ productId: product.id, jobId: null, role: 'source_image', path: 'SKU/source.png', mime: 'image/png', bytes: 1, width: 1, height: 1, durationMs: null, sha256: 's' });
      const job = fileDb.jobs.insert({ ...makeJobInput(), productId: product.id, sourceAssetId: source.id, skuSnapshot: 'SKU' });
      const segmentClips = [
        { path: 'SKU/segments/j-1.mp4', providerJobId: 'p1', providerAssetId: 'a1', sha256: 'x'.repeat(64) },
        { path: 'SKU/segments/j-2.mp4', providerJobId: null, providerAssetId: null, sha256: 'y'.repeat(64) },
      ];
      fileDb.jobs.transition(job.id, 'SUBMITTING', { segmentClips, submitIntentAt: new Date().toISOString() });
      fileDb.close();
      fileDb = openDatabase(dbPath);
      expect(fileDb.jobs.getById(job.id)?.segmentClips).toEqual(segmentClips);
      fileDb.jobs.update(job.id, { segmentClips: [] });
      const raw = new DatabaseSync(dbPath);
      expect((raw.prepare('SELECT segment_clips_json FROM jobs WHERE id = ?').get(job.id) as { segment_clips_json: string | null }).segment_clips_json).toBeNull();
      raw.close();
      expect(fileDb.jobs.getById(job.id)?.segmentClips).toEqual([]);
      fileDb.close();
    });

    it('stores and retrieves creativePlan, and listRecentCreativePlans filters by template and orders newest first', () => {
      const plan1 = {
        libraryId: 'tshirt-concepts',
        libraryVersion: '1.0.0',
        seed: 101,
        modeId: 'flat-lay',
        scriptId: 'smooth-and-point',
        sceneId: 'studio-table',
        castId: null,
        lightingId: 'natural-soft',
        moodId: 'clean-bright',
        shotStructure: 'single' as const,
        forcedMode: false,
      };

      const plan2 = {
        libraryId: 'tshirt-concepts',
        libraryVersion: '1.0.0',
        seed: 102,
        modeId: 'held-review',
        scriptId: 'classic-held',
        sceneId: 'bedroom',
        castId: 'female-young',
        lightingId: 'studio-clean',
        moodId: 'cheerful',
        shotStructure: 'single' as const,
        forcedMode: true,
      };

      // Job 1 with plan1 (template tshirt-concepts)
      const j1 = db.jobs.insert({
        ...makeJobInput(),
        idempotencyKey: 'plan-key-1',
        promptTemplateId: 'tshirt-concepts',
        creativePlan: plan1,
      });
      expect(j1.creativePlan).toEqual(plan1);

      // Job 2 without plan
      db.jobs.insert({
        ...makeJobInput(),
        idempotencyKey: 'plan-key-no-plan',
        promptTemplateId: 'tshirt-concepts',
        creativePlan: null,
      });

      // Job 3 with plan but different template
      db.jobs.insert({
        ...makeJobInput(),
        idempotencyKey: 'plan-key-other-template',
        promptTemplateId: 'other-template',
        creativePlan: plan1,
      });

      // Job 4 with plan2 (newer)
      const j4 = db.jobs.insert({
        ...makeJobInput(),
        idempotencyKey: 'plan-key-2',
        promptTemplateId: 'tshirt-concepts',
        creativePlan: plan2,
      });
      expect(j4.creativePlan).toEqual(plan2);

      // Query listRecentCreativePlans
      const list = db.jobs.listRecentCreativePlans('tshirt-concepts', 10);
      expect(list).toHaveLength(2);
      expect(list[0]).toEqual(plan2); // newest first
      expect(list[1]).toEqual(plan1);

      // Limit works
      const limited = db.jobs.listRecentCreativePlans('tshirt-concepts', 1);
      expect(limited).toHaveLength(1);
      expect(limited[0]).toEqual(plan2);

      // Corrupt row in DB is skipped safely and mapRow does not throw
      const rawDb = (db.jobs as unknown as { db: DatabaseSync }).db;
      rawDb.prepare(`
        UPDATE jobs SET creative_plan_json = 'INVALID_JSON{' WHERE id = ?
      `).run(j1.id);

      const fetchedCorrupt = db.jobs.getById(j1.id);
      expect(fetchedCorrupt?.creativePlan).toBeNull();

      const listAfterCorrupt = db.jobs.listRecentCreativePlans('tshirt-concepts', 10);
      expect(listAfterCorrupt).toHaveLength(1);
      expect(listAfterCorrupt[0]).toEqual(plan2);
    });

    it('reserves queued and generated plans across SKUs, skips failures and bad JSON before limiting, and survives reopening', () => {
      const dbPath = path.join(tmpDir, 'creative-history.db');
      const historyDb = openDatabase(dbPath);
      try {
        const included = ['QUEUED', 'SUBMITTING', 'RUNNING', 'DOWNLOADING', 'AMBIGUOUS', 'SUCCEEDED', 'DOWNLOAD_FAILED'] as const;
        const excluded = ['CANCELLED', 'FAILED_RETRYABLE', 'FAILED_REFUSED', 'FAILED_QUOTA', 'FAILED_PROVIDER'] as const;
        let seed = 0;
        for (const state of [...included, ...excluded]) {
          seed++;
          const sku = `HISTORY-${seed}`;
          const product = historyDb.products.upsertBySku({ sku, category: 't-shirt', productName: null });
          historyDb.jobs.insert(makeJobInput({
            productId: product.id, skuSnapshot: sku, state, promptTemplateId: 'tshirt-concepts',
            creativePlan: { libraryId: 'tshirt-concepts', libraryVersion: 'old-library', seed,
              modeId: 'held-review', scriptId: 'classic', sceneId: 'bedroom', castId: 'woman',
              lightingId: null, moodId: null, shotStructure: 'single', forcedMode: false },
          }));
        }
        const first = historyDb.jobs.list({})[0]!;
        const broken = historyDb.jobs.insert(makeJobInput({
          productId: first.productId, promptTemplateId: 'tshirt-concepts', creativePlan: first.creativePlan,
        }));
        const invalidShape = historyDb.jobs.insert(makeJobInput({
          productId: first.productId, promptTemplateId: 'tshirt-concepts', creativePlan: first.creativePlan,
        }));
        const raw = new DatabaseSync(dbPath);
        try {
          // Equal timestamps also verify stable newest-first ordering by rowid.
          raw.prepare('UPDATE jobs SET created_at = ?').run('2026-12-02T00:00:00.000Z');
          raw.prepare('UPDATE jobs SET creative_plan_json = ? WHERE id = ?').run('INVALID_JSON{', broken.id);
          raw.prepare('UPDATE jobs SET creative_plan_json = ? WHERE id = ?').run('{}', invalidShape.id);
        } finally {
          raw.close();
        }
        expect(historyDb.jobs.listRecentCreativePlans('tshirt-concepts', 6).map((plan) => plan.seed)).toEqual([7, 6, 5, 4, 3, 2]);
        expect(historyDb.jobs.listRecentCreativePlans('tshirt-concepts', 20).map((plan) => plan.seed)).toEqual([7, 6, 5, 4, 3, 2, 1]);
        expect(historyDb.jobs.listRecentCreativePlans('tshirt-concepts', 0)).toEqual([]);
        // The iterator must be released after reaching the limit so subsequent operations work.
        historyDb.jobs.update(broken.id, { reviewStatus: 'rejected' });
      } finally {
        historyDb.close();
      }
      const reopened = openDatabase(dbPath);
      try {
        expect(reopened.jobs.listRecentCreativePlans('tshirt-concepts', 6).map((plan) => plan.seed)).toEqual([7, 6, 5, 4, 3, 2]);
      } finally {
        reopened.close();
      }
    });
  });

  describe('AssetRepository', () => {
    let db: PodDatabase;
    let productId: string;

    beforeEach(() => {
      db = openDatabase(':memory:');
      const prod = db.products.upsertBySku({ sku: 'POSTER-01', category: 'poster', productName: null });
      productId = prod.id;
    });

    afterEach(() => {
      db.close();
    });

    it('inserts asset with relative path and rejects absolute paths', () => {
      const asset = db.assets.insert({
        productId,
        jobId: null,
        role: 'source_image',
        path: 'POSTER-01/source/POSTER-01-original.png',
        mime: 'image/png',
        bytes: 500,
        width: 100,
        height: 200,
        durationMs: null,
        sha256: 'hash1',
      });

      expect(asset.id).toBeDefined();
      expect(asset.path).toBe('POSTER-01/source/POSTER-01-original.png');

      // Absolute path must be rejected
      expect(() =>
        db.assets.insert({
          productId,
          jobId: null,
          role: 'source_image',
          path: 'C:\\escaped\\file.png',
          mime: 'image/png',
          bytes: 500,
          width: 100,
          height: 200,
          durationMs: null,
          sha256: 'hash2',
        }),
      ).toThrow(PodError);

      expect(() =>
        db.assets.insert({
          productId,
          jobId: null,
          role: 'source_image',
          path: '/escaped/file.png',
          mime: 'image/png',
          bytes: 500,
          width: 100,
          height: 200,
          durationMs: null,
          sha256: 'hash3',
        }),
      ).toThrow(PodError);
    });

    it('lists and deletes assets', () => {
      const a = db.assets.insert({
        productId,
        jobId: null,
        role: 'source_image',
        path: 'POSTER-01/source/orig.png',
        mime: 'image/png',
        bytes: 100,
        width: null,
        height: null,
        durationMs: null,
        sha256: 'h1',
      });

      expect(db.assets.listByProduct(productId)).toHaveLength(1);
      db.assets.delete(a.id);
      expect(db.assets.listByProduct(productId)).toHaveLength(0);
      expect(db.assets.getById(a.id)).toBeNull();
    });
  });

  describe('SettingsRepository', () => {
    let db: PodDatabase;

    beforeEach(() => {
      db = openDatabase(':memory:');
    });

    afterEach(() => {
      db.close();
    });

    it('round trips setting values including complex objects', () => {
      expect(db.settings.get('foo')).toBeUndefined();

      const val = { enabled: true, retries: 3, tags: ['a', 'b'] };
      db.settings.set('my_setting', val);
      expect(db.settings.get('my_setting')).toEqual(val);

      // Overwrite
      db.settings.set('my_setting', { enabled: false });
      expect(db.settings.get('my_setting')).toEqual({ enabled: false });

      // Delete
      db.settings.delete('my_setting');
      expect(db.settings.get('my_setting')).toBeUndefined();
    });
  });

  describe('Transactions and Backup/Restore', () => {
    it('commits transaction on success and rolls back on exception', () => {
      const db = openDatabase(':memory:');

      db.transaction(() => {
        db.products.upsertBySku({ sku: 'SKU-TX-1', category: 't-shirt', productName: 'P1' });
      });
      expect(db.products.getBySku('SKU-TX-1')).not.toBeNull();

      expect(() => {
        db.transaction(() => {
          db.products.upsertBySku({ sku: 'SKU-TX-2', category: 't-shirt', productName: 'P2' });
          throw new Error('boom');
        });
      }).toThrow('boom');

      expect(db.products.getBySku('SKU-TX-2')).toBeNull();
      db.close();
    });

    it('(a) failing transaction followed by a normal insert -> close + reopen file db -> the insert is persisted', () => {
      const dbPath = path.join(tmpDir, 'test_tx_rollback.db');
      let db = openDatabase(dbPath);

      // Failing transaction
      expect(() => {
        db.transaction(() => {
          db.products.upsertBySku({ sku: 'FAIL-1', category: 't-shirt', productName: 'Failed' });
          throw new Error('tx failed');
        });
      }).toThrow('tx failed');

      // Normal insert outside transaction
      db.products.upsertBySku({ sku: 'PERSIST-1', category: 't-shirt', productName: 'Persisted' });

      // Close and reopen
      db.close();
      db = openDatabase(dbPath);

      expect(db.products.getBySku('FAIL-1')).toBeNull();
      const persisted = db.products.getBySku('PERSIST-1');
      expect(persisted).not.toBeNull();
      expect(persisted?.productName).toBe('Persisted');
      db.close();
    });

    it('(b) nested transaction where inner throws and outer catches -> outer writes persist', () => {
      const dbPath = path.join(tmpDir, 'test_tx_nested.db');
      let db = openDatabase(dbPath);

      db.transaction(() => {
        db.products.upsertBySku({ sku: 'OUTER-1', category: 't-shirt', productName: 'Outer 1' });

        try {
          db.transaction(() => {
            db.products.upsertBySku({ sku: 'INNER-FAIL', category: 't-shirt', productName: 'Inner' });
            throw new Error('inner failure');
          });
        } catch {
          // outer catches inner failure
        }

        db.products.upsertBySku({ sku: 'OUTER-2', category: 't-shirt', productName: 'Outer 2' });
      });

      db.close();
      db = openDatabase(dbPath);

      expect(db.products.getBySku('INNER-FAIL')).toBeNull();
      expect(db.products.getBySku('OUTER-1')?.productName).toBe('Outer 1');
      expect(db.products.getBySku('OUTER-2')?.productName).toBe('Outer 2');
      db.close();
    });

    it('backup and restore round trip preserves rows', async () => {
      const livePath = path.join(tmpDir, 'live.db');
      const backupPath = path.join(tmpDir, 'backup.db');
      const restoredPath = path.join(tmpDir, 'restored.db');

      const db = openDatabase(livePath);
      db.products.upsertBySku({ sku: 'SKU-BACKUP-1', category: 'mug', productName: 'Backup Mug' });
      db.settings.set('key1', { saved: true });

      await db.backup(backupPath);
      db.close();

      expect(fs.existsSync(backupPath)).toBe(true);

      // Restore to restoredPath
      restoreFrom(backupPath, restoredPath);

      const restoredDb = openDatabase(restoredPath);
      const prod = restoredDb.products.getBySku('SKU-BACKUP-1');
      expect(prod).not.toBeNull();
      expect(prod?.productName).toBe('Backup Mug');
      expect(restoredDb.settings.get('key1')).toEqual({ saved: true });
      restoredDb.close();
    });
  });
});
