import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { IPC } from '@shared/ipc-channels';
import { CONCEPT_TEMPLATE_ID } from '@shared/concepts';
import type { AppContainer } from '../../src/main/app/container';
import { registerAllIpcHandlers } from '../../src/main/ipc/register';
import { createPromptService } from '../../src/main/prompts';
import { PROMPT_TEXT_MAX_CHARS } from '@shared/prompt';
import { JobOrchestrator } from '../../src/main/app/job-orchestrator';
import { ImageStagingService } from '../../src/main/app/image-staging';
import { createUnavailableCompositor } from '../../src/main/app/unavailable-compositor';
import { openDatabase } from '../../src/main/infra/db';
import { createMediaLibrary } from '../../src/main/infra/media';
import { RestBridgeMuseProvider } from '../../src/main/providers/muse/rest-bridge';
import { newId } from '../../src/main/domain/ids';
import { MockBridgeServer } from '../mock-bridge/server';
import type { AppConfig } from '@shared/config';

const handlers = vi.hoisted(() => new Map<string, (event: unknown, raw: unknown) => Promise<unknown>>());
vi.mock('electron', () => ({ ipcMain: { handle: (channel: string, fn: (event: unknown, raw: unknown) => Promise<unknown>) => handlers.set(channel, fn) }, clipboard: {}, dialog: {}, shell: {}, safeStorage: { isEncryptionAvailable: () => false } }));
const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), child: () => logger };
const input = { templateId: 'product-review', templateVersion: 'v2', sku: '20261130-001', categoryId: 't-shirt', productName: 'Test product', fileName: 'test.png' };

function makeFakeContainer(admin: () => boolean, promptMaxChars = PROMPT_TEXT_MAX_CHARS) {
  const adminDir = fs.mkdtempSync(path.join(os.tmpdir(), 'simple-ipc-admin-'));
  if (promptMaxChars === 1) {
    fs.mkdirSync(path.join(adminDir, 'product-review'), { recursive: true });
    fs.writeFileSync(path.join(adminDir, 'product-review', 'failing.md'), '---\nid: product-review\nversion: failing\ntitle: Failing test prompt\n---\nA prompt.\n');
  }
  const prompts = createPromptService({ builtinDir: path.resolve('prompts'), adminDir, companyMasterPath: null, conceptLibraryDir: path.resolve('prompts/concepts/tshirt'), conceptHistory: () => [] });
  const orchestrator = { getCapabilities: async () => ({ supportedDurations: [], supportedAspectRatios: [] }), createJob: vi.fn() };
  const container = { logger, isPackaged: false, isAdmin: admin, employeeId: 'employee', appVersion: 'test', userData: adminDir,
    config: { providerMode: 'mock', musePlatformOrigin: 'https://muse.ai', bridgeBaseUrl: null, promptMasterPath: null, libraryRoot: adminDir, dataDir: adminDir, promptMaxChars, pollIntervalMs: 10, pollMaxIntervalMs: 50, maxSourceBytes: 1000, maxSourcePixels: 1000000, maxVideoBytes: 1000, logRetentionDays: 30, adminUsers: [], categories: [{ id: 't-shirt', label: 'T-shirt', promptGroup: 'apparel' }], isDev: false }, prompts, orchestrator };
  return { container: container as unknown as AppContainer, orchestrator, cleanup: () => fs.rmSync(adminDir, { recursive: true, force: true }) };
}
function handler(channel: string) { const fn = handlers.get(channel); if (!fn) throw new Error(`handler not registered: ${channel}`); return fn; }
type IpcResult = { ok: boolean; data?: { text: string; chars: number; quality: { passed: boolean }; errors: string[]; body: string }; error?: { code: string } };

describe('Simple mode IPC prompt boundaries', () => {
  it('promptsPreview returns the full text for an admin and an empty text for a non-admin, with the same chars, quality and errors', async () => {
    let admin = true; const fake = makeFakeContainer(() => admin);
    try { handlers.clear(); registerAllIpcHandlers(fake.container);
      const a = await handler(IPC.promptsPreview)(undefined, input) as unknown as IpcResult; admin = false;
      const n = await handler(IPC.promptsPreview)(undefined, input) as unknown as IpcResult;
      expect(a.data!.text.length).toBeGreaterThan(0); expect(n.data!.text).toBe(''); expect(n.data!.chars).toBeGreaterThan(0);
      expect(n.data!.chars).toBe(a.data!.chars); expect(n.data!.quality).toEqual(a.data!.quality); expect(n.data!.errors).toEqual(a.data!.errors);
    } finally { fake.cleanup(); }
  });
  it('promptsGetTemplate and promptsValidate are refused for a non-admin', async () => {
    let admin = false; const fake = makeFakeContainer(() => admin);
    try { handlers.clear(); registerAllIpcHandlers(fake.container);
      const g = await handler(IPC.promptsGetTemplate)(undefined, { id: 'product-review', version: 'v2' }) as unknown as IpcResult;
      const v = await handler(IPC.promptsValidate)(undefined, { text: 'test' }) as unknown as IpcResult;
      expect(g.ok).toBe(false); expect(g.error!.code).toBe('FORBIDDEN'); expect(v.ok).toBe(false); expect(v.error!.code).toBe('FORBIDDEN');
      admin = true; const allowed = await handler(IPC.promptsGetTemplate)(undefined, { id: 'product-review', version: 'v2' }) as unknown as IpcResult;
      expect(allowed.ok).toBe(true); expect(allowed.data!.body.length).toBeGreaterThan(0);
    } finally { fake.cleanup(); }
  });
  it('createJob with a promptOverride is refused for a non-admin and no job, prompt file or asset is written', async () => {
    const fake = makeFakeContainer(() => false);
    try { handlers.clear(); registerAllIpcHandlers(fake.container);
      const r = await handler(IPC.jobsCreate)(undefined, { ...input, clientRequestId: newId(), sourceToken: 'source', promptOverride: 'override' }) as unknown as IpcResult;
      expect(r.ok).toBe(false); expect(r.error!.code).toBe('FORBIDDEN'); expect(fake.orchestrator.createJob).not.toHaveBeenCalled();
    } finally { fake.cleanup(); }
  });
  it('createJob still succeeds for a non-admin without an override and the bridge receives the full rendered prompt', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'simple-concept-')); const server = new MockBridgeServer({ expectedToken: 'test-token' }); const base = await server.start();
    try {
      const config: AppConfig = { providerMode: 'bridge', musePlatformOrigin: 'https://muse.ai', bridgeBaseUrl: base, promptMasterPath: null, libraryRoot: path.join(root, 'library'), dataDir: root, promptMaxChars: PROMPT_TEXT_MAX_CHARS, pollIntervalMs: 20, pollMaxIntervalMs: 100, maxSourceBytes: 15 * 1024 * 1024, maxSourcePixels: 4096 * 4096, maxVideoBytes: 50 * 1024 * 1024, logRetentionDays: 30, adminUsers: ['admin'], categories: [{ id: 't-shirt', label: 'T-shirt', promptGroup: 'apparel' }], isDev: true };
      const db = openDatabase(path.join(root, 'test.db')); const media = createMediaLibrary({ root: config.libraryRoot, tempDir: path.join(config.libraryRoot, '.tmp'), maxSourceBytes: config.maxSourceBytes, maxSourcePixels: config.maxSourcePixels, maxVideoBytes: config.maxVideoBytes });
      const prompts = createPromptService({ builtinDir: path.resolve('prompts'), adminDir: path.join(root, 'admin'), companyMasterPath: null, conceptLibraryDir: path.resolve('prompts/concepts/tshirt'), conceptHistory: () => db.jobs.listRecentCreativePlans(CONCEPT_TEMPLATE_ID, 200) });
      const testLogger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), child: () => testLogger }; const provider = new RestBridgeMuseProvider({ config, getApiKey: () => 'test-token', logger: testLogger }); const staging = new ImageStagingService();
      const orchestrator = new JobOrchestrator({ db, media, prompts, provider, config, logger: testLogger, imageStaging: staging, compositor: createUnavailableCompositor() });
      const rendered = prompts.render({ templateId: CONCEPT_TEMPLATE_ID, templateVersion: 'placeholder-v2', variables: { sku: 'TS-SIMPLE', product_category: 'T-shirt', source_image_filename: 'test.png' }, categoryGroup: 'apparel', maxChars: PROMPT_TEXT_MAX_CHARS, supportsDuration: true, supportsAspectRatio: true, concept: { seed: 42 } }); const plan = rendered.concept!.plan;
      const image = path.join(root, 'test.png'); const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000064000000640802000000000000', 'hex'); fs.writeFileSync(image, png); const info = await media.validateImage(image); const token = staging.stage(image, info).token;
      const view = await orchestrator.createJob({ clientRequestId: newId(), sourceToken: token, templateId: CONCEPT_TEMPLATE_ID, templateVersion: plan.libraryVersion, sku: 'TS-SIMPLE', categoryId: 't-shirt', conceptPlan: plan }, 'employee');
      await new Promise<void>((resolve, reject) => { const start = Date.now(); const poll = () => { const state = db.jobs.getById(view.job.id)?.state; if (state === 'SUCCEEDED') return resolve(); if (Date.now() - start > 8000) return reject(new Error(`state ${state}`)); setTimeout(poll, 30); }; poll(); });
      const post = server.getRequests().find((r) => r.method === 'POST' && r.url === '/v1/jobs'); expect((post?.jsonBody as Record<string, unknown>)['prompt']).toBe(rendered.text); orchestrator.stop(); db.close();
    } finally { await server.stop(); fs.rmSync(root, { recursive: true, force: true }); }
  });
  it('a non-admin preview whose quality checks fail still reports quality.passed false with an empty text', async () => {
    const fake = makeFakeContainer(() => false, 1);
    try { handlers.clear(); registerAllIpcHandlers(fake.container); const r = await handler(IPC.promptsPreview)(undefined, { ...input, templateVersion: 'failing' }) as unknown as IpcResult; expect(r.ok).toBe(true); expect(r.data?.quality.passed).toBe(false); expect(r.data?.errors.length).toBeGreaterThan(0); expect(r.data?.text).toBe(''); } finally { fake.cleanup(); }
  });
});
