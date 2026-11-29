import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CONCEPT_TEMPLATE_ID } from '@shared/concepts';
import type { AppConfig } from '@shared/config';
import type { Job } from '@shared/domain';
import { PodError } from '@shared/errors';
import type { JobState } from '@shared/job-state';
import { PROMPT_TEXT_MAX_CHARS, splitMontagePrompt } from '@shared/prompt';
import type { Logger, MediaLibrary, PodDatabase, PromptService } from '@shared/services';
import { JobOrchestrator, providerRequestId } from '../../src/main/app/job-orchestrator';
import { ImageStagingService } from '../../src/main/app/image-staging';
import { newId } from '../../src/main/domain/ids';
import { openDatabase } from '../../src/main/infra/db';
import { createMediaLibrary } from '../../src/main/infra/media';
import type { VideoStitcher } from '../../src/main/infra/media/stitch';
import { createPromptService } from '../../src/main/prompts';
import { createMinimalValidMp4 } from '../../src/main/providers/muse/mp4';
import { RestBridgeMuseProvider } from '../../src/main/providers/muse/rest-bridge';
import { MockBridgeServer } from '../mock-bridge/server';
import { makeMontageFixtureLibrary } from '../helpers/montage-fixture';

async function waitForJobState(db: PodDatabase, id: string, state: JobState | JobState[], timeout = 10000): Promise<Job> {
  const states = Array.isArray(state) ? state : [state]; const start = Date.now();
  while (Date.now() - start < timeout) { const j = db.jobs.getById(id); if (j && states.includes(j.state)) return j; await new Promise(r => setTimeout(r, 30)); }
  throw new Error(`Timed out waiting for ${id}: ${db.jobs.getById(id)?.state}`);
}

function png(): Buffer { const b = Buffer.alloc(33); b.set([137,80,78,71,13,10,26,10]); b.writeUInt32BE(13, 8); b.write('IHDR', 12); b.writeUInt32BE(120, 16); b.writeUInt32BE(120, 20); b[24] = 8; b[25] = 2; return b; }

describe('Montage Job Orchestrator E2E', () => {
  let server: MockBridgeServer; let base: string; let root: string; const apiKey = 'test-token-montage-e2e';
  const logger: Logger = { debug() {}, info() {}, warn() {}, error() {}, child() { return this; } };
  let fixture: ReturnType<typeof makeMontageFixtureLibrary>; const active: Stack[] = [];
  beforeAll(async () => { server = new MockBridgeServer({ expectedToken: apiKey }); base = await server.start(); });
  afterAll(async () => { await server.stop(); });
  beforeEach(() => { server.reset(); server.setExpectedToken(apiKey); root = fs.mkdtempSync(path.join(os.tmpdir(), 'pod-montage-e2e-')); fixture = makeMontageFixtureLibrary(); });
  afterEach(() => { for (const s of active.splice(0)) { s.orchestrator.stop(); try { s.db.close(); } catch {} } try { fixture.cleanup(); } catch {} try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch {} });

  interface Stack { db: PodDatabase; media: MediaLibrary; prompts: PromptService; orchestrator: JobOrchestrator; provider: RestBridgeMuseProvider; stage: () => Promise<string>; }
  function stack(opts: { db?: PodDatabase; media?: MediaLibrary; prompts?: PromptService; stitcher?: VideoStitcher } = {}): Stack {
    const db = opts.db ?? openDatabase(path.join(root, 'test.db')); const media = opts.media ?? createMediaLibrary({ root: path.join(root, 'library'), tempDir: path.join(root, 'library', '.tmp'), maxSourceBytes: 15 * 1024 * 1024, maxSourcePixels: 4096 * 4096, maxVideoBytes: 50 * 1024 * 1024 });
    const prompts = opts.prompts ?? createPromptService({ builtinDir: path.resolve('prompts'), adminDir: path.join(root, 'admin'), companyMasterPath: null, conceptLibraryDir: fixture.dir });
    const config: AppConfig = { providerMode: 'bridge', musePlatformOrigin: 'https://muse.ai', bridgeBaseUrl: base, promptMasterPath: null, libraryRoot: path.join(root, 'library'), dataDir: root, promptMaxChars: PROMPT_TEXT_MAX_CHARS, pollIntervalMs: 40, pollMaxIntervalMs: 150, maxSourceBytes: 15 * 1024 * 1024, maxSourcePixels: 4096 * 4096, maxVideoBytes: 50 * 1024 * 1024, logRetentionDays: 30, adminUsers: ['admin'], categories: [{ id: 't-shirt', label: 'T-shirt', promptGroup: 'apparel' }], isDev: true };
    const provider = new RestBridgeMuseProvider({ config, getApiKey: () => apiKey, logger }); const staging = new ImageStagingService();
    const orchestrator = new JobOrchestrator({ db, media, prompts, provider, config, logger, imageStaging: staging, compositor: { process: async () => { throw new Error('unused'); } }, stitcher: opts.stitcher });
    const result = { db, media, prompts, orchestrator, provider, stage: async () => { const p = path.join(root, 'tee.png'); fs.writeFileSync(p, png()); const i = await media.validateImage(p); return staging.stage(p, i).token; } }; active.push(result); return result;
  }
  function stitcher(record: Array<{ inputs: Array<{ path: string; fromSec: number; toSec: number }>; bytes: Buffer[] }>, failTimes = 0): VideoStitcher { return { async stitch() { throw new Error('T-shirt must use stitchClips'); }, async stitchClips({ inputs, outputPath }) { record.push({ inputs, bytes: inputs.map(x => fs.readFileSync(x.path)) }); if (failTimes-- > 0) throw new PodError('VIDEO_STITCH_FAILED'); fs.writeFileSync(outputPath, createMinimalValidMp4()); } }; }
  function render(s: Stack, sku: string, seed = 4242) { s.prompts.setConceptMultiShotShare(100); return s.prompts.render({ templateId: CONCEPT_TEMPLATE_ID, templateVersion: 'placeholder-v2-montage', variables: { sku, product_category: 'T-shirt', source_image_filename: 'tee.png' }, categoryGroup: 'apparel', maxChars: PROMPT_TEXT_MAX_CHARS, supportsDuration: true, supportsAspectRatio: true, concept: { seed } }); }
  async function create(s: Stack, sku: string, key: string, plan: any, override?: string) { return s.orchestrator.createJob({ clientRequestId: key, sourceToken: await s.stage(), templateId: CONCEPT_TEMPLATE_ID, templateVersion: plan.libraryVersion, sku, categoryId: 't-shirt', conceptPlan: plan, promptOverride: override }, 'employee'); }
  function posts() { return server.getRequests().filter(r => r.method === 'POST' && r.url === '/v1/jobs'); }

  it('montage job: three submits with keys k, k.b, k.c, the same mockup each time and its own clip prompt; one stitch with the plan windows', async () => { const s = stack(); const r = render(s, 'M-1'); const plan = r.concept!.plan; expect(plan.montage!.clips).toHaveLength(3); const calls: any[] = []; const ss = stack({ db: s.db, media: s.media, prompts: s.prompts, stitcher: stitcher(calls) }); const v = await create(ss, 'M-1', 'k', plan); await waitForJobState(s.db, v.job.id, 'SUCCEEDED'); expect(posts().map(x => x.headers['idempotency-key'])).toEqual(['k','k.b','k.c']); const parts = splitMontagePrompt(r.text, 3)!; expect(posts().map(x => (x.jsonBody as any).prompt)).toEqual(parts); expect(posts().map(x => (x.jsonBody as any).attachments)).toHaveLength(3); const attachments = posts().map(x => (x.jsonBody as any).attachments[0]); expect(attachments.map((a: any) => a.path ?? a.url ?? a.data ?? a.content)).toEqual([attachments[0].path ?? attachments[0].url ?? attachments[0].data ?? attachments[0].content, attachments[0].path ?? attachments[0].url ?? attachments[0].data ?? attachments[0].content, attachments[0].path ?? attachments[0].url ?? attachments[0].data ?? attachments[0].content]); expect(calls).toHaveLength(1); expect(calls[0].inputs.map((x: any) => [x.fromSec,x.toSec])).toEqual(plan.montage!.clips.map((x: any) => [x.window.from,x.window.to])); ss.orchestrator.stop(); });

  it('montage job: clips are saved as <sku>/segments/<jobId>-1..3.mp4 and the metadata lists every clip without prompt text', async () => { const calls: any[] = []; const s = stack({ stitcher: stitcher(calls) }); const r = render(s, 'M-2'); const plan = r.concept!.plan; const v = await create(s, 'M-2', 'k', plan); const done = await waitForJobState(s.db, v.job.id, 'SUCCEEDED'); for (let i=1;i<=3;i++) expect(fs.existsSync(s.media.resolve(`M-2/segments/${v.job.id}-${i}.mp4`))).toBe(true); expect(done.segmentClips).toHaveLength(3); done.segmentClips.forEach(c => { expect(c.sha256).toMatch(/^[a-f0-9]{64}$/); expect(c.providerJobId).not.toBeNull(); }); const meta = JSON.parse(fs.readFileSync(s.media.resolve('M-2/metadata/M-2-video-001.json'),'utf8')); expect(meta.montage.recipeId).toBe(plan.montage!.recipeId); expect(meta.montage.clips).toHaveLength(3); expect(meta.montage.clips[2]).toMatchObject({ sha256: expect.any(String), providerJobId: expect.any(String), providerAssetId: expect.any(String) }); expect(JSON.stringify(meta)).not.toContain(r.text); });

  it('montage job: a failure on clip 2 retries only clip 2; clip 1 is never sent again', async () => { const s = stack({ stitcher: stitcher([]) }); const r = render(s, 'M-3'); const plan = r.concept!.plan; let switched = false; s.orchestrator.on('job:updated', (view: any) => { if (!switched && view.job.skuSnapshot === 'M-3' && view.job.state === 'QUEUED' && view.job.segment === 1) { switched = true; server.setBehavior('auth_error'); } }); const v = await create(s, 'M-3', 'k', plan); await waitForJobState(s.db, v.job.id, ['FAILED_RETRYABLE','FAILED_PROVIDER']); server.setBehavior('healthy'); await s.orchestrator.retry(v.job.id, true); await waitForJobState(s.db, v.job.id, 'SUCCEEDED'); // auth_error rejects the bridge's capability check (/v1/status, 401) before any POST /v1/jobs, so the failed
    // first attempt of clip 2 never creates a job (no 'k.b'); the user retry sends clip 2 with its own key 'k.b.a2'.
    // Clip 1 ('k') is sent exactly once.
    expect(posts().map(x => x.headers['idempotency-key'])).toEqual(['k','k.b.a2','k.c']); });

  it('montage job: stitch failure ends DOWNLOAD_FAILED VIDEO_STITCH_FAILED; Retry Download stitches again without a new submit', async () => { const calls: any[] = []; const s = stack({ stitcher: stitcher(calls, 1) }); const r = render(s, 'M-4'); const v = await create(s, 'M-4', 'k', r.concept!.plan); const failed = await waitForJobState(s.db, v.job.id, 'DOWNLOAD_FAILED'); expect(failed.errorCode).toBe('VIDEO_STITCH_FAILED'); await s.orchestrator.retryDownload(v.job.id); await waitForJobState(s.db, v.job.id, 'SUCCEEDED'); expect(calls).toHaveLength(2); expect(posts()).toHaveLength(3); });

  it('montage job: a restart after clip 1 resumes at clip 2 without sending clip 1 again', async () => { const calls: any[] = []; const s = stack({ stitcher: stitcher(calls) }); const r = render(s, 'M-5'); const plan = r.concept!.plan; s.orchestrator.on('job:updated', (x: any) => { if (x.job.skuSnapshot === 'M-5' && x.job.state === 'QUEUED' && x.job.segment === 1) s.orchestrator.stop(); }); const v = await create(s, 'M-5', 'k', plan); await waitForJobState(s.db, v.job.id, 'QUEUED'); const b = stack({ db: s.db, media: s.media, prompts: s.prompts, stitcher: stitcher(calls) }); await b.orchestrator.recover(); await waitForJobState(s.db, v.job.id, 'SUCCEEDED'); expect(posts().map(x => x.headers['idempotency-key'])).toEqual(['k','k.b','k.c']); expect(calls[0].bytes[0]).toEqual(fs.readFileSync(s.media.resolve(`M-5/segments/${v.job.id}-1.mp4`))); b.orchestrator.stop(); });

  it('montage job: a missing earlier clip file ends DOWNLOAD_FAILED NOT_FOUND', async () => { const s = stack({ stitcher: stitcher([]) }); const r = render(s, 'M-6'); s.orchestrator.on('job:updated', (x: any) => { if (x.job.skuSnapshot === 'M-6' && x.job.state === 'QUEUED' && x.job.segment === 1) fs.rmSync(s.media.resolve(`M-6/segments/${x.job.id}-1.mp4`), { force: true }); }); const v = await create(s, 'M-6', 'k', r.concept!.plan); const j = await waitForJobState(s.db, v.job.id, 'DOWNLOAD_FAILED'); expect(j.errorCode).toBe('NOT_FOUND'); expect(j.safeErrorMessage).toContain('Clip 1 of this video is missing'); expect(s.db.assets.listByJob(v.job.id).some(a => a.role === 'generated_video')).toBe(false); });

  it('montage createJob rejects an override with a missing clip marker or a clip over 32,000 chars before writing files', async () => { const s = stack(); const r = render(s, 'M-7'); const plan = r.concept!.plan; const missing = r.text.replace(/===== CLIP 3\/3 =====[\s\S]*$/, ''); const huge = r.text.replace(/(===== CLIP 2\/3 =====[\s\S]*)/, (_, x) => x + 'x'.repeat(32001)); await expect(create(s, 'M-7', 'a', plan, missing)).rejects.toMatchObject({ code: 'INVALID_PROMPT' }); await expect(create(s, 'M-7', 'b', plan, huge)).rejects.toMatchObject({ code: expect.stringMatching(/INVALID_PROMPT|PROMPT_TOO_LONG/) }); expect(s.db.jobs.list({ sku: 'M-7' })).toHaveLength(0); expect(!fs.existsSync(path.join(root, 'library', 'M-7', 'prompts')) || fs.readdirSync(path.join(root, 'library', 'M-7', 'prompts')).length === 0).toBe(true); });

  it('montage job: regenerate sends all three clips again with the same plan', async () => { const s = stack({ stitcher: stitcher([]) }); const r = render(s, 'M-8'); const v = await create(s, 'M-8', 'k', r.concept!.plan); const done = await waitForJobState(s.db, v.job.id, 'SUCCEEDED'); server.clearRequests(); const regen = await s.orchestrator.regenerate(done.id, true, 'k2'); await waitForJobState(s.db, regen.job.id, 'SUCCEEDED'); expect(posts().map(x => x.headers['idempotency-key'])).toEqual(['k2','k2.b','k2.c']); expect(s.db.jobs.getById(regen.job.id)!.creativePlan).toEqual(r.concept!.plan); });

  it('providerRequestId: segments 0..3 give k, k.b, k.c, k.d; attempt 2 adds .a2', () => { expect([0,1,2,3].map(segment => providerRequestId({ idempotencyKey: 'k', attempt: 0, segment }))).toEqual(['k','k.b','k.c','k.d']); expect(providerRequestId({ idempotencyKey: 'k', attempt: 2, segment: 1 })).toBe('k.b.a2'); });
});
