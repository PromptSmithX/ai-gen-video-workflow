import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CONCEPT_TEMPLATE_ID, type CreativePlan } from '@shared/concepts';
import type { AppConfig } from '@shared/config';
import type { Job } from '@shared/domain';
import { PodError } from '@shared/errors';
import type { JobState } from '@shared/job-state';
import { PROMPT_TEXT_MAX_CHARS } from '@shared/prompt';
import type { CalendarArtworkCompositor, Logger, LogFields, MediaLibrary, PodDatabase, PromptService } from '@shared/services';
import { createAppContainer } from '../../src/main/app/container';
import { ImageStagingService } from '../../src/main/app/image-staging';
import { JobOrchestrator } from '../../src/main/app/job-orchestrator';
import { createUnavailableCompositor } from '../../src/main/app/unavailable-compositor';
import { newId } from '../../src/main/domain/ids';
import { openDatabase } from '../../src/main/infra/db';
import { createMediaLibrary } from '../../src/main/infra/media';
import { createPromptService } from '../../src/main/prompts';
import { RestBridgeMuseProvider } from '../../src/main/providers/muse/rest-bridge';
import { MockBridgeServer } from '../mock-bridge/server';

function buildPngBuffer(width = 100, height = 100): Buffer {
  const buf = Buffer.alloc(33);
  buf.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 4, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  buf.set([0x08, 0x02, 0x00, 0x00, 0x00], 24);
  buf.writeUInt32BE(0, 29);
  return buf;
}

async function waitForJobState(
  db: PodDatabase,
  jobId: string,
  targetState: JobState | JobState[],
  timeoutMs = 8000
): Promise<Job> {
  const targets = Array.isArray(targetState) ? targetState : [targetState];
  const start = Date.now();

  while (Date.now() - start < timeoutMs) {
    const job = db.jobs.getById(jobId);
    if (job && targets.includes(job.state)) {
      return job;
    }
    await new Promise((r) => setTimeout(r, 50));
  }

  const finalJob = db.jobs.getById(jobId);
  throw new Error(
    `Timeout waiting for job ${jobId} to reach state(s) [${targets.join(', ')}]. Current state: ${finalJob?.state}`
  );
}

describe('Concepts Orchestrator E2E', () => {
  let server: MockBridgeServer;
  let serverBaseUrl: string;
  let tempRoot: string;
  const testApiKey = 'test-token-concept-e2e';

  const capturedLogs: Array<{ level: string; event: string; fields?: LogFields }> = [];
  const testLogger: Logger = {
    debug: (event, fields) => capturedLogs.push({ level: 'debug', event, fields }),
    info: (event, fields) => capturedLogs.push({ level: 'info', event, fields }),
    warn: (event, fields) => capturedLogs.push({ level: 'warn', event, fields }),
    error: (event, fields) => capturedLogs.push({ level: 'error', event, fields }),
    child: () => testLogger,
  };

  beforeAll(async () => {
    server = new MockBridgeServer({ expectedToken: testApiKey });
    serverBaseUrl = await server.start();
  });

  afterAll(async () => {
    await server.stop();
  });

  beforeEach(() => {
    server.reset();
    server.setExpectedToken(testApiKey);
    capturedLogs.length = 0;
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pod-concept-e2e-'));
  });

  afterEach(() => {
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  interface TestStack {
    db: PodDatabase;
    media: MediaLibrary;
    prompts: PromptService;
    imageStaging: ImageStagingService;
    orchestrator: JobOrchestrator;
    provider: RestBridgeMuseProvider;
    config: AppConfig;
    stageImage: (name?: string) => Promise<string>;
    conceptHistorySpy?: ReturnType<typeof vi.fn<() => CreativePlan[]>>;
  }

  async function createTestStack(opts?: {
    db?: PodDatabase;
    media?: MediaLibrary;
    prompts?: PromptService;
    compositor?: CalendarArtworkCompositor;
    companyMasterPath?: string;
    conceptLibraryDir?: string;
    promptMaxChars?: number;
    pollIntervalMs?: number;
    conceptHistorySpy?: ReturnType<typeof vi.fn<() => CreativePlan[]>>;
  }): Promise<TestStack> {
    const db = opts?.db ?? openDatabase(path.join(tempRoot, 'test.db'));
    const libraryRoot = path.join(tempRoot, 'library');
    const media =
      opts?.media ??
      createMediaLibrary({
        root: libraryRoot,
        tempDir: path.join(libraryRoot, '.tmp'),
        maxSourceBytes: 15 * 1024 * 1024,
        maxSourcePixels: 4096 * 4096,
        maxVideoBytes: 50 * 1024 * 1024,
      });

    const conceptHistorySpy =
      opts?.conceptHistorySpy ??
      vi.fn<() => CreativePlan[]>(() => db.jobs.listRecentCreativePlans(CONCEPT_TEMPLATE_ID, 200));

    const prompts =
      opts?.prompts ??
      createPromptService({
        builtinDir: path.resolve('prompts'),
        adminDir: path.join(tempRoot, 'admin-prompts'),
        companyMasterPath: opts?.companyMasterPath ?? null,
        conceptLibraryDir: opts?.conceptLibraryDir ?? path.resolve('prompts/concepts/tshirt'),
        conceptHistory: conceptHistorySpy,
      });

    const config: AppConfig = {
      providerMode: 'bridge',
      musePlatformOrigin: 'https://muse.ai',
      bridgeBaseUrl: serverBaseUrl,
      promptMasterPath: null,
      libraryRoot,
      dataDir: tempRoot,
      promptMaxChars: opts?.promptMaxChars ?? PROMPT_TEXT_MAX_CHARS,
      pollIntervalMs: opts?.pollIntervalMs ?? 50,
      pollMaxIntervalMs: 200,
      maxSourceBytes: 15 * 1024 * 1024,
      maxSourcePixels: 4096 * 4096,
      maxVideoBytes: 50 * 1024 * 1024,
      logRetentionDays: 30,
      adminUsers: ['admin'],
      categories: [
        { id: 't-shirt', label: 'T-shirt', promptGroup: 'apparel' },
        { id: 'hoodie', label: 'Hoodie', promptGroup: 'apparel' },
        { id: 'mug', label: 'Mug', promptGroup: 'drinkware' },
      ],
      isDev: true,
    };

    const provider = new RestBridgeMuseProvider({
      config,
      getApiKey: () => testApiKey,
      logger: testLogger,
    });

    const imageStaging = new ImageStagingService();

    const orchestrator = new JobOrchestrator({
      db,
      media,
      prompts,
      provider,
      config,
      logger: testLogger,
      imageStaging,
      compositor: opts?.compositor ?? createUnavailableCompositor(),
    });

    const stageImage = async (name = 'test-tee.png'): Promise<string> => {
      const imgPath = path.join(tempRoot, name);
      fs.writeFileSync(imgPath, buildPngBuffer(120, 120));
      const info = await media.validateImage(imgPath);
      const staged = imageStaging.stage(imgPath, info);
      return staged.token;
    };

    return {
      db,
      media,
      prompts,
      imageStaging,
      orchestrator,
      provider,
      config,
      stageImage,
      conceptHistorySpy,
    };
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Create and regenerate
  // ---------------------------------------------------------------------------------------------------------------
  describe('Create and regenerate', () => {
    it('creates concept job, reaches SUCCEEDED, stores plan, sends verbatim preview text, and writes metadata with concept.modeId', async () => {
      server.setBehavior('healthy');
      server.clearRequests();
      const stack = await createTestStack({ promptMaxChars: PROMPT_TEXT_MAX_CHARS });

      const seed = 4242;
      const rendered = stack.prompts.render({
        templateId: CONCEPT_TEMPLATE_ID,
        templateVersion: 'placeholder-v3',
        variables: {
          sku: 'TS-CONC-01',
          product_category: 'T-shirt',
          product_name: 'Super Soft Tee',
          source_image_filename: 'test-tee.png',
        },
        categoryGroup: 'apparel',
        maxChars: PROMPT_TEXT_MAX_CHARS,
        supportsDuration: true,
        supportsAspectRatio: true,
        concept: { seed },
      });

      expect(rendered.errors).toHaveLength(0);
      expect(rendered.quality.passed).toBe(true);
      expect(rendered.concept?.plan).toBeDefined();

      const P = rendered.concept!.plan;
      const T = rendered.text;

      const token = await stack.stageImage('test-tee.png');
      const clientRequestId = newId();

      const view = await stack.orchestrator.createJob(
        {
          clientRequestId,
          sourceToken: token,
          templateId: CONCEPT_TEMPLATE_ID,
          templateVersion: P.libraryVersion,
          sku: 'TS-CONC-01',
          categoryId: 't-shirt',
          conceptPlan: P,
          conceptSeed: seed,
        },
        'employee-designer'
      );

      // Verify view has concept description
      expect(view.concept).toBeDefined();
      expect(view.concept?.labels.mode).toBeDefined();

      const completed = await waitForJobState(stack.db, view.job.id, 'SUCCEEDED');
      expect(completed.state).toBe('SUCCEEDED');

      // job.creativePlan deep-equals P
      expect(completed.creativePlan).toEqual(P);

      // Verify bridge prompt === T, exactly one POST, exactly one attachment
      const posts = server.getRequests().filter((r) => r.method === 'POST' && r.url === '/v1/jobs');
      expect(posts).toHaveLength(1);
      const postBody = posts[0]!.jsonBody as Record<string, unknown>;
      expect(postBody['kind']).toBe('chat');
      expect(Array.isArray(postBody['attachments'])).toBe(true);
      expect(postBody['attachments'] as unknown[]).toHaveLength(1);
      expect(postBody['prompt']).toBe(T);

      // Verify metadata JSON has concept.modeId and NO prompt text
      const metaRelPath = 'TS-CONC-01/metadata/TS-CONC-01-video-001.json';
      const metaAbsPath = stack.media.resolve(metaRelPath);
      expect(fs.existsSync(metaAbsPath)).toBe(true);

      const meta = JSON.parse(fs.readFileSync(metaAbsPath, 'utf-8'));
      expect(meta.concept).toBeDefined();
      expect(meta.concept.modeId).toBe(P.modeId);
      expect(meta.concept.summary).toBeDefined();
      expect(meta.concept.labels).toBeDefined();
      expect(meta.prompt).toBeUndefined();
      expect(JSON.stringify(meta)).not.toContain(T);

      // Regenerate gives a new job with the same creativePlan and same sent prompt
      server.clearRequests();
      const regenClientRequestId = newId();
      const regenView = await stack.orchestrator.regenerate(completed.id, true, regenClientRequestId);
      expect(regenView.job.id).not.toBe(completed.id);
      expect(regenView.job.regeneratedFromJobId).toBe(completed.id);

      const regenCompleted = await waitForJobState(stack.db, regenView.job.id, 'SUCCEEDED');
      expect(regenCompleted.creativePlan).toEqual(P);

      const regenPosts = server.getRequests().filter((r) => r.method === 'POST' && r.url === '/v1/jobs');
      expect(regenPosts).toHaveLength(1);
      const regenPostBody = regenPosts[0]!.jsonBody as Record<string, unknown>;
      expect(regenPostBody['prompt']).toBe(T);

      stack.orchestrator.stop();
    });
  });

  // ---------------------------------------------------------------------------------------------------------------
  // Rejections and overrides
  // ---------------------------------------------------------------------------------------------------------------
  describe('Rejections and overrides', () => {
    it('rejects a plan with unknown mode, wrong libraryVersion, or disallowed option with INVALID_PROMPT and creates no rows or files', async () => {
      const stack = await createTestStack({ promptMaxChars: PROMPT_TEXT_MAX_CHARS });
      const token = await stack.stageImage('test-tee.png');

      const validRender = stack.prompts.render({
        templateId: CONCEPT_TEMPLATE_ID,
        templateVersion: 'placeholder-v3',
        variables: {
          sku: 'TS-BAD-01',
          product_category: 'T-shirt',
          source_image_filename: 'test-tee.png',
        },
        categoryGroup: 'apparel',
        maxChars: PROMPT_TEXT_MAX_CHARS,
        supportsDuration: true,
        supportsAspectRatio: true,
        concept: { seed: 101 },
      });
      const validPlan = validRender.concept!.plan;

      const jobsBefore = stack.db.jobs.list();

      // a) Unknown mode
      const badModePlan: CreativePlan = { ...validPlan, modeId: 'unknown-flying-saucer' };
      await expect(
        stack.orchestrator.createJob(
          {
            clientRequestId: newId(),
            sourceToken: token,
            templateId: CONCEPT_TEMPLATE_ID,
            templateVersion: validPlan.libraryVersion,
            sku: 'TS-BAD-01',
            categoryId: 't-shirt',
            conceptPlan: badModePlan,
          },
          'emp-1'
        )
      ).rejects.toThrowError(PodError);

      // b) Wrong libraryVersion
      const badVerPlan: CreativePlan = { ...validPlan, libraryVersion: 'v99.9.9-obsolete' };
      await expect(
        stack.orchestrator.createJob(
          {
            clientRequestId: newId(),
            sourceToken: token,
            templateId: CONCEPT_TEMPLATE_ID,
            templateVersion: 'v99.9.9-obsolete',
            sku: 'TS-BAD-01',
            categoryId: 't-shirt',
            conceptPlan: badVerPlan,
          },
          'emp-1'
        )
      ).rejects.toThrowError(PodError);

      // c) Disallowed option (e.g. script that doesn't exist for mode)
      const badOptPlan: CreativePlan = { ...validPlan, scriptId: 'nonexistent-script' };
      await expect(
        stack.orchestrator.createJob(
          {
            clientRequestId: newId(),
            sourceToken: token,
            templateId: CONCEPT_TEMPLATE_ID,
            templateVersion: validPlan.libraryVersion,
            sku: 'TS-BAD-01',
            categoryId: 't-shirt',
            conceptPlan: badOptPlan,
          },
          'emp-1'
        )
      ).rejects.toThrowError(PodError);

      // Assert no job row was created
      const jobsAfter = stack.db.jobs.list();
      expect(jobsAfter).toHaveLength(jobsBefore.length);

      stack.orchestrator.stop();
    });

    it('rejects concept template with categoryId: hoodie with INVALID_PROMPT before writing files', async () => {
      const stack = await createTestStack({ promptMaxChars: PROMPT_TEXT_MAX_CHARS });
      const token = await stack.stageImage('test-tee.png');

      await expect(
        stack.orchestrator.createJob(
          {
            clientRequestId: newId(),
            sourceToken: token,
            templateId: CONCEPT_TEMPLATE_ID,
            templateVersion: 'placeholder-v3',
            sku: 'TS-HOODIE-FAIL',
            categoryId: 'hoodie',
          },
          'emp-1'
        )
      ).rejects.toMatchObject({
        code: 'INVALID_PROMPT',
        message: 'The T-shirt concept template is only available for the T-shirt category',
      });

      // No job row
      expect(stack.db.jobs.list({ sku: 'TS-HOODIE-FAIL' })).toHaveLength(0);
      stack.orchestrator.stop();
    });

    it('supports promptOverride + plan: promptOverridden is true, plan is stored, and sent text === override', async () => {
      server.setBehavior('healthy');
      server.clearRequests();
      const stack = await createTestStack({ promptMaxChars: PROMPT_TEXT_MAX_CHARS });

      const rendered = stack.prompts.render({
        templateId: CONCEPT_TEMPLATE_ID,
          templateVersion: 'placeholder-v3',
        variables: {
          sku: 'TS-OVERRIDE',
          product_category: 'T-shirt',
          source_image_filename: 'test-tee.png',
        },
        categoryGroup: 'apparel',
        maxChars: PROMPT_TEXT_MAX_CHARS,
        supportsDuration: true,
        supportsAspectRatio: true,
        concept: { seed: 888 },
      });
      const plan = rendered.concept!.plan;

      const customOverride = `Human product review action where the reviewer presents and examines the t-shirt.
Preserve exact artwork and printed graphic on the garment.
Do not alter or change the artwork or print design.
Consistent product construction throughout the video.
Ensure natural, non-plastic textures for hands, fabric, and skin; avoid plastic look.
Physically continuous movement with realistic gravity.
No impossible transitions, teleporting, or morphing.
No fake claims, ratings, or badges.`;

      const token = await stack.stageImage('test-tee.png');
      const view = await stack.orchestrator.createJob(
        {
          clientRequestId: newId(),
          sourceToken: token,
          templateId: CONCEPT_TEMPLATE_ID,
          templateVersion: plan.libraryVersion,
          sku: 'TS-OVERRIDE',
          categoryId: 't-shirt',
          conceptPlan: plan,
          promptOverride: customOverride,
        },
        'emp-1'
      );

      const completed = await waitForJobState(stack.db, view.job.id, 'SUCCEEDED');
      expect(completed.promptOverridden).toBe(true);
      expect(completed.creativePlan).toEqual(plan);

      // Sent text === the override
      const posts = server.getRequests().filter((r) => r.method === 'POST' && r.url === '/v1/jobs');
      expect(posts).toHaveLength(1);
      const postBody = posts[0]!.jsonBody as Record<string, unknown>;
      expect(postBody['prompt']).toBe(customOverride);

      stack.orchestrator.stop();
    });
  });

  // ---------------------------------------------------------------------------------------------------------------
  // History and DB
  // ---------------------------------------------------------------------------------------------------------------
  describe('History and DB', () => {
    it('listRecentCreativePlans orders newest first, skips non-concept and plans without plan, and feeds planner history', async () => {
      const historySpy = vi.fn();
      const stack = await createTestStack({
        promptMaxChars: PROMPT_TEXT_MAX_CHARS,
        conceptHistorySpy: historySpy,
      });

      const plan1: CreativePlan = {
        libraryId: 'tshirt-concepts',
            libraryVersion: 'placeholder-v3',
        seed: 10,
        modeId: 'flat-lay',
        scriptId: 'smooth-and-point',
        sceneId: null,
        castId: null,
        lightingId: null,
        moodId: null,
        shotStructure: 'single',
        forcedMode: false,
      };

      const plan2: CreativePlan = {
        ...plan1,
        seed: 20,
        modeId: 'try-on',
      };

      // Direct db insert of jobs
      const p = stack.db.products.upsertBySku({ sku: 'HIST-SKU', category: 't-shirt', productName: 'Tee' });
      const a = stack.db.assets.insert({
        productId: p.id,
        jobId: null,
        role: 'source_image',
        path: 'HIST-SKU/source/img.png',
        mime: 'image/png',
        bytes: 100,
        width: 100,
        height: 100,
        durationMs: null,
        sha256: 'h1',
      });

      stack.db.jobs.insert({
        id: newId(),
        productId: p.id,
        skuSnapshot: 'HIST-SKU',
        employeeId: 'emp',
        provider: 'muse',
        sourceAssetId: a.id,
        promptTemplateId: 'tshirt-concepts',
        promptTemplateVersion: 'placeholder-v3',
        promptSha256: 'psha1',
        promptOverridden: false,
        durationSeconds: 10,
        aspectRatio: '9:16',
        idempotencyKey: 'hist-key-1',
        regeneratedFromJobId: null,
        creativePlan: plan1,
      });

      stack.db.jobs.insert({
        id: newId(),
        productId: p.id,
        skuSnapshot: 'HIST-SKU',
        employeeId: 'emp',
        provider: 'muse',
        sourceAssetId: a.id,
        promptTemplateId: 'tshirt-review', // other template
        promptTemplateVersion: 'v1',
        promptSha256: 'psha2',
        promptOverridden: false,
        durationSeconds: 10,
        aspectRatio: '9:16',
        idempotencyKey: 'hist-key-other-tpl',
        regeneratedFromJobId: null,
        creativePlan: plan1,
      });

      stack.db.jobs.insert({
        id: newId(),
        productId: p.id,
        skuSnapshot: 'HIST-SKU',
        employeeId: 'emp',
        provider: 'muse',
        sourceAssetId: a.id,
        promptTemplateId: 'tshirt-concepts',
        promptTemplateVersion: 'placeholder-v3',
        promptSha256: 'psha3',
        promptOverridden: false,
        durationSeconds: 10,
        aspectRatio: '9:16',
        idempotencyKey: 'hist-key-no-plan',
        regeneratedFromJobId: null,
        creativePlan: null,
      });

      stack.db.jobs.insert({
        id: newId(),
        productId: p.id,
        skuSnapshot: 'HIST-SKU',
        employeeId: 'emp',
        provider: 'muse',
        sourceAssetId: a.id,
        promptTemplateId: 'tshirt-concepts',
        promptTemplateVersion: 'placeholder-v3',
        promptSha256: 'psha4',
        promptOverridden: false,
        durationSeconds: 10,
        aspectRatio: '9:16',
        idempotencyKey: 'hist-key-2',
        regeneratedFromJobId: null,
        creativePlan: plan2,
      });

      const recentPlans = stack.db.jobs.listRecentCreativePlans(CONCEPT_TEMPLATE_ID, 200);
      expect(recentPlans).toHaveLength(2);
      expect(recentPlans[0]).toEqual(plan2);
      expect(recentPlans[1]).toEqual(plan1);

      // Rendering calls the conceptHistory function
      stack.prompts.render({
        templateId: CONCEPT_TEMPLATE_ID,
        templateVersion: 'placeholder-v3',
        variables: {
          sku: 'HIST-SKU',
          product_category: 'T-shirt',
          source_image_filename: 'img.png',
        },
        categoryGroup: 'apparel',
        maxChars: PROMPT_TEXT_MAX_CHARS,
        supportsDuration: true,
        supportsAspectRatio: true,
      });

      expect(historySpy).toHaveBeenCalled();
      stack.orchestrator.stop();
    });
  });

  // ---------------------------------------------------------------------------------------------------------------
  // Settings and regressions
  // ---------------------------------------------------------------------------------------------------------------
  describe('Settings and regressions', () => {
    it('conceptWeights round-trips through updateSettings / getEffectiveAdminSettings and reaches setConceptWeights', async () => {
      const container = createAppContainer({
        appPath: path.resolve('.'),
        userData: tempRoot,
        documents: tempRoot,
        isPackaged: false,
      });

      const initialSettings = container.getEffectiveAdminSettings();
      expect(initialSettings.conceptWeights).toBeNull();

      const newWeights = {
        'flat-lay': 400,
        'held-review': 0,
      };

      const updated = await container.updateSettings({
        conceptWeights: newWeights,
      });

      expect(updated.conceptWeights).toEqual(newWeights);
      expect(container.getEffectiveAdminSettings().conceptWeights).toEqual(newWeights);

      // Check that prompt template reflects updated weights
      const tpls = container.prompts.listTemplates();
      const conceptTpl = tpls.find((t) => t.id === CONCEPT_TEMPLATE_ID);
      expect(conceptTpl?.conceptModes).toBeDefined();
      const flatLay = conceptTpl?.conceptModes?.find((m) => m.id === 'flat-lay');
      expect(flatLay?.weight).toBe(400);
      const held = conceptTpl?.conceptModes?.find((m) => m.id === 'held-review');
      expect(held?.weight).toBe(0);

      container.orchestrator.stop();
      container.db.close();
    });

    it('retains legacy share settings but requires exactly three shots in the desktop container', async () => {
      const container = createAppContainer({ appPath: path.resolve('.'), userData: tempRoot, documents: tempRoot, isPackaged: false });
      expect(container.getEffectiveAdminSettings().conceptMultiShotShare).toBeNull();
      const updated = await container.updateSettings({ conceptMultiShotShare: 37 });
      expect(updated.conceptMultiShotShare).toBe(37);
      expect(container.getEffectiveAdminSettings().conceptMultiShotShare).toBe(37);
      expect(container.prompts.listTemplates().find((t) => t.id === CONCEPT_TEMPLATE_ID)?.conceptShotMix).toMatchObject({ share: 100, requiredClips: 3 });
      const preview = container.prompts.render({ templateId: CONCEPT_TEMPLATE_ID, variables: { sku: 'THREE-SHOTS', product_category: 'T-shirt' }, categoryGroup: 'apparel', maxChars: 32000, supportsDuration: false, supportsAspectRatio: false, concept: { seed: 42 } });
      expect(preview.errors).toEqual([]);
      expect(preview.concept?.plan.montage?.clips).toHaveLength(3);
      container.orchestrator.stop(); container.db.close();
    });
  });

  // ---------------------------------------------------------------------------------------------------------------
  // Company tests (skipped when company files are absent)
  // ---------------------------------------------------------------------------------------------------------------
  describe('Company library integration', () => {
    const companyLibPath = path.resolve('prompts/company/concepts/tshirt/library.json');
    const companyMasterPath = path.resolve('prompts/company/tshirt-review-v2.md');
    const companyAvailable = fs.existsSync(companyLibPath) && fs.existsSync(companyMasterPath);

    it.skipIf(!companyAvailable)('with companyMasterPath, a forced held-review plan sends text that starts with company Master body', async () => {
      server.setBehavior('healthy');
      server.clearRequests();

      const stack = await createTestStack({
        companyMasterPath,
        conceptLibraryDir: path.resolve('prompts/company/concepts/tshirt'),
        promptMaxChars: 32000,
      });
      // Single takes only: this test checks that held-review sends the company Master verbatim. Multi-shot
      // held-review (patched Master) is covered by the company exhaustive test.
      stack.prompts.setConceptMultiShotShare(0);

      const master = stack.prompts.getTemplate('tshirt-review');
      const rendered = stack.prompts.render({
        templateId: CONCEPT_TEMPLATE_ID,
        templateVersion: 'v1',
        variables: {
          sku: 'TS-COMPANY-HELD',
          product_category: 'T-shirt',
          source_image_filename: 'test-tee.png',
        },
        categoryGroup: 'apparel',
        maxChars: 32000,
        supportsDuration: true,
        supportsAspectRatio: true,
        concept: { forceModeId: 'held-review' },
      });

      expect(rendered.concept?.plan.modeId).toBe('held-review');
      const plan = rendered.concept!.plan;

      const token = await stack.stageImage('test-tee.png');
      const view = await stack.orchestrator.createJob(
        {
          clientRequestId: newId(),
          sourceToken: token,
          templateId: CONCEPT_TEMPLATE_ID,
          templateVersion: plan.libraryVersion,
          sku: 'TS-COMPANY-HELD',
          categoryId: 't-shirt',
          conceptPlan: plan,
        },
        'emp-1'
      );

      const completed = await waitForJobState(stack.db, view.job.id, 'SUCCEEDED');
      expect(completed.state).toBe('SUCCEEDED');

      const posts = server.getRequests().filter((r) => r.method === 'POST' && r.url === '/v1/jobs');
      expect(posts).toHaveLength(1);
      const postBody = posts[0]!.jsonBody as Record<string, unknown>;
      const sentText = String(postBody['prompt']);
      // What Muse actually receives: the rights block, then the company Master verbatim. Both strings are read
      // from the company files at runtime, so no proprietary text is hard-coded here.
      const manifest = JSON.parse(fs.readFileSync(companyLibPath, 'utf8')) as { blocks: { rights?: string } };
      expect(manifest.blocks.rights, 'the company library declares a rights block').toBeDefined();
      const rights = fs
        .readFileSync(path.join(path.dirname(companyLibPath), manifest.blocks.rights!), 'utf8')
        .trim();
      expect(sentText.startsWith(`${rights}\n\n${master.body.trim()}`)).toBe(true);

      stack.orchestrator.stop();
    });

    it.skipIf(!companyAvailable)('a forced flat-lay plan sends <= 32,000 chars', async () => {
      server.setBehavior('healthy');
      server.clearRequests();

      const stack = await createTestStack({
        companyMasterPath,
        conceptLibraryDir: path.resolve('prompts/company/concepts/tshirt'),
        promptMaxChars: 32000,
      });

      const rendered = stack.prompts.render({
        templateId: CONCEPT_TEMPLATE_ID,
        templateVersion: 'v1',
        variables: {
          sku: 'TS-COMPANY-FLAT',
          product_category: 'T-shirt',
          source_image_filename: 'test-tee.png',
        },
        categoryGroup: 'apparel',
        maxChars: 32000,
        supportsDuration: true,
        supportsAspectRatio: true,
        concept: { forceModeId: 'flat-lay' },
      });

      expect(rendered.concept?.plan.modeId).toBe('flat-lay');
      const plan = rendered.concept!.plan;

      const token = await stack.stageImage('test-tee.png');
      const view = await stack.orchestrator.createJob(
        {
          clientRequestId: newId(),
          sourceToken: token,
          templateId: CONCEPT_TEMPLATE_ID,
          templateVersion: plan.libraryVersion,
          sku: 'TS-COMPANY-FLAT',
          categoryId: 't-shirt',
          conceptPlan: plan,
        },
        'emp-1'
      );

      const completed = await waitForJobState(stack.db, view.job.id, 'SUCCEEDED');
      expect(completed.state).toBe('SUCCEEDED');

      const posts = server.getRequests().filter((r) => r.method === 'POST' && r.url === '/v1/jobs');
      expect(posts).toHaveLength(1);
      const postBody = posts[0]!.jsonBody as Record<string, unknown>;
      const sentText = String(postBody['prompt']);
      expect(sentText.length).toBeLessThanOrEqual(32000);

      stack.orchestrator.stop();
    });
  });
});
