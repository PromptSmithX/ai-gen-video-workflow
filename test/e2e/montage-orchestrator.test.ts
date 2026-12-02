import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import { CONCEPT_TEMPLATE_ID, type CreativePlan } from "@shared/concepts";
import type { AppConfig } from "@shared/config";
import type { Job } from "@shared/domain";
import { PodError } from "@shared/errors";
import type { JobView } from "@shared/ipc";
import type { JobState } from "@shared/job-state";
import { PROMPT_TEXT_MAX_CHARS, splitMontagePrompt } from "@shared/prompt";
import type {
  Logger,
  MediaLibrary,
  PodDatabase,
  PromptService,
} from "@shared/services";
import {
  JobOrchestrator,
  providerRequestId,
} from "../../src/main/app/job-orchestrator";
import { ImageStagingService } from "../../src/main/app/image-staging";
import { openDatabase } from "../../src/main/infra/db";
import { createMediaLibrary } from "../../src/main/infra/media";
import type {
  StitchClipInput,
  VideoStitcher,
} from "../../src/main/infra/media/stitch";
import { createPromptService } from "../../src/main/prompts";
import { createMinimalValidMp4 } from "../../src/main/providers/muse/mp4";
import { RestBridgeMuseProvider } from "../../src/main/providers/muse/rest-bridge";
import { MockBridgeServer, type RecordedRequest } from "../mock-bridge/server";
import { makeMontageFixtureLibrary } from "../helpers/montage-fixture";

interface StitchCall {
  inputs: StitchClipInput[];
  bytes: Buffer[];
}
interface JobSubmitBody {
  prompt: string;
  attachments: Array<Record<string, unknown>>;
}

async function waitForJobState(
  db: PodDatabase,
  id: string,
  state: JobState | JobState[],
  timeout = 10000,
): Promise<Job> {
  const states = Array.isArray(state) ? state : [state];
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const job = db.jobs.getById(id);
    if (job && states.includes(job.state)) return job;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  throw new Error(`Timed out waiting for ${id}: ${db.jobs.getById(id)?.state}`);
}

function png(): Buffer {
  const buffer = Buffer.alloc(33);
  buffer.set([137, 80, 78, 71, 13, 10, 26, 10]);
  buffer.writeUInt32BE(13, 8);
  buffer.write("IHDR", 12);
  buffer.writeUInt32BE(120, 16);
  buffer.writeUInt32BE(120, 20);
  buffer[24] = 8;
  buffer[25] = 2;
  return buffer;
}

describe("Montage Job Orchestrator E2E", () => {
  let server: MockBridgeServer;
  let base: string;
  let root: string;
  const apiKey = "test-token-montage-e2e";
  const logger: Logger = {
    debug() {},
    info() {},
    warn() {},
    error() {},
    child() {
      return this;
    },
  };
  let fixture: ReturnType<typeof makeMontageFixtureLibrary>;
  const active: Stack[] = [];

  beforeAll(async () => {
    server = new MockBridgeServer({ expectedToken: apiKey });
    base = await server.start();
  });
  afterAll(async () => {
    await server.stop();
  });
  beforeEach(() => {
    server.reset();
    server.setExpectedToken(apiKey);
    root = fs.mkdtempSync(path.join(os.tmpdir(), "pod-montage-e2e-"));
    fixture = makeMontageFixtureLibrary();
  });
  afterEach(() => {
    for (const stack of active.splice(0)) {
      stack.orchestrator.stop();
      try {
        stack.db.close();
      } catch {
        /* Ignore cleanup errors after stopping. */
      }
    }
    try {
      fixture.cleanup();
    } catch {
      /* Ignore fixture cleanup errors. */
    }
    try {
      fs.rmSync(root, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 50,
      });
    } catch {
      /* Ignore temp cleanup errors. */
    }
  });

  interface Stack {
    db: PodDatabase;
    media: MediaLibrary;
    prompts: PromptService;
    orchestrator: JobOrchestrator;
    provider: RestBridgeMuseProvider;
    stage: () => Promise<string>;
  }

  function stack(
    opts: {
      db?: PodDatabase;
      media?: MediaLibrary;
      prompts?: PromptService;
      stitcher?: VideoStitcher;
      outputMissingRetryDelayMs?: number;
    } = {},
  ): Stack {
    const db = opts.db ?? openDatabase(path.join(root, "test.db"));
    const media =
      opts.media ??
      createMediaLibrary({
        root: path.join(root, "library"),
        tempDir: path.join(root, "library", ".tmp"),
        maxSourceBytes: 15 * 1024 * 1024,
        maxSourcePixels: 4096 * 4096,
        maxVideoBytes: 50 * 1024 * 1024,
      });
    const prompts =
      opts.prompts ??
      createPromptService({
        builtinDir: path.resolve("prompts"),
        adminDir: path.join(root, "admin"),
        companyMasterPath: null,
        conceptLibraryDir: fixture.dir,
      });
    const config: AppConfig = {
      providerMode: "bridge",
      musePlatformOrigin: "https://muse.ai",
      bridgeBaseUrl: base,
      promptMasterPath: null,
      libraryRoot: path.join(root, "library"),
      dataDir: root,
      promptMaxChars: PROMPT_TEXT_MAX_CHARS,
      pollIntervalMs: 40,
      pollMaxIntervalMs: 150,
      maxSourceBytes: 15 * 1024 * 1024,
      maxSourcePixels: 4096 * 4096,
      maxVideoBytes: 50 * 1024 * 1024,
      logRetentionDays: 30,
      adminUsers: ["admin"],
      categories: [{ id: "t-shirt", label: "T-shirt", promptGroup: "apparel" }],
      isDev: true,
    };
    const provider = new RestBridgeMuseProvider({
      config,
      getApiKey: () => apiKey,
      logger,
    });
    const staging = new ImageStagingService();
    const orchestrator = new JobOrchestrator({
      db,
      media,
      prompts,
      provider,
      config,
      logger,
      imageStaging: staging,
      compositor: {
        process: async () => {
          throw new Error("unused");
        },
      },
      stitcher: opts.stitcher,
      outputMissingRetryDelayMs: opts.outputMissingRetryDelayMs ?? 0,
    });
    const result: Stack = {
      db,
      media,
      prompts,
      orchestrator,
      provider,
      stage: async () => {
        const imagePath = path.join(root, "tee.png");
        fs.writeFileSync(imagePath, png());
        const imageInfo = await media.validateImage(imagePath);
        return staging.stage(imagePath, imageInfo).token;
      },
    };
    active.push(result);
    return result;
  }

  function stitcher(record: StitchCall[], failTimes = 0): VideoStitcher {
    return {
      async stitch() {
        throw new Error("T-shirt must use stitchClips");
      },
      async stitchClips({ inputs, outputPath }) {
        record.push({
          inputs,
          bytes: inputs.map((input) => fs.readFileSync(input.path)),
        });
        if (failTimes-- > 0) throw new PodError("VIDEO_STITCH_FAILED");
        fs.writeFileSync(outputPath, createMinimalValidMp4());
      },
    };
  }

  function render(s: Stack, sku: string, seed = 4242) {
    s.prompts.setConceptMultiShotShare(100);
    return s.prompts.render({
      templateId: CONCEPT_TEMPLATE_ID,
      templateVersion: "placeholder-v2-montage",
      variables: {
        sku,
        product_category: "T-shirt",
        source_image_filename: "tee.png",
      },
      categoryGroup: "apparel",
      maxChars: PROMPT_TEXT_MAX_CHARS,
      supportsDuration: true,
      supportsAspectRatio: true,
      concept: { seed },
    });
  }

  async function create(
    s: Stack,
    sku: string,
    key: string,
    plan: CreativePlan,
    override?: string,
  ) {
    return s.orchestrator.createJob(
      {
        clientRequestId: key,
        sourceToken: await s.stage(),
        templateId: CONCEPT_TEMPLATE_ID,
        templateVersion: plan.libraryVersion,
        sku,
        categoryId: "t-shirt",
        conceptPlan: plan,
        promptOverride: override,
      },
      "employee",
    );
  }

  function posts(): RecordedRequest[] {
    return server
      .getRequests()
      .filter(
        (request) => request.method === "POST" && request.url === "/v1/jobs",
      );
  }
  function jobBody(request: RecordedRequest): JobSubmitBody {
    return request.jsonBody as JobSubmitBody;
  }

  it('retries only the missing clip, resets the budget for the next clip, and stitches the preserved files', async () => {
    const calls: StitchCall[] = [];
    const s = stack({ stitcher: stitcher(calls) });
    const r = render(s, 'M-RECOVERY');
    let firstClipBytes: Buffer | undefined;
    let firstClipHash: string | undefined;
    s.orchestrator.on('job:updated', (view: JobView) => {
      const job = view.job;
      if (job.state !== 'QUEUED') return;
      if (job.segment === 1 && job.attempt === 0) {
        firstClipBytes = fs.readFileSync(s.media.resolve(job.segmentClips[0]!.path));
        firstClipHash = job.segmentClips[0]!.sha256;
        expect(job.outputMissingRecovery).toBe(false);
        server.setBehavior('chat_no_video');
      } else if (job.segment === 1 && job.attempt === 2) {
        expect(job.segmentClips[0]!.sha256).toBe(firstClipHash);
        server.setBehavior('healthy');
      } else if (job.segment === 2 && job.attempt === 0) {
        expect(job.outputMissingRecovery).toBe(false);
        expect(job.retryNotBefore).toBeNull();
        server.setBehavior('chat_no_video');
      } else if (job.segment === 2 && job.attempt === 4) server.setBehavior('healthy');
    });
    const v = await create(s, 'M-RECOVERY', 'k', r.concept!.plan);
    const done = await waitForJobState(s.db, v.job.id, 'SUCCEEDED');
    expect(posts().map((request) => request.headers['idempotency-key'])).toEqual(['k','k.b','k.b.a2','k.c','k.c.a2','k.c.a3','k.c.a4']);
    const parts = splitMontagePrompt(r.text, 3)!;
    expect(posts().map((request) => jobBody(request).prompt)).toEqual([parts[0],parts[1],parts[1],parts[2],parts[2],parts[2],parts[2]]);
    expect(posts().every((request) => !('conversation_id' in (request.jsonBody as object)))).toBe(true);
    expect(done.creativePlan).toEqual(r.concept!.plan);
    expect(done.segmentClips[0]!.sha256).toBe(firstClipHash);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.bytes[0]).toEqual(firstClipBytes);
    expect(calls[0]!.inputs).toHaveLength(3);
  });

  it('a restart while retrying clip 2 keeps clip 1 and its reserved attempt', async () => {
    const calls: StitchCall[] = [];
    const first = stack({ stitcher: stitcher(calls), outputMissingRetryDelayMs: 5000 });
    first.orchestrator.on('job:updated', (view: JobView) => {
      if (view.job.state === 'QUEUED' && view.job.segment === 1) {
        if (view.job.outputMissingRecovery) first.orchestrator.stop();
        else server.setBehavior('chat_no_video');
      }
    });
    const v = await create(first, 'M-RECOVER-RESTART', 'k', render(first, 'M-RECOVER-RESTART').concept!.plan);
    const started = Date.now();
    while (!first.db.jobs.getById(v.job.id)?.outputMissingRecovery && Date.now() - started < 5000) await new Promise((resolve) => setTimeout(resolve, 25));
    const waiting = first.db.jobs.getById(v.job.id)!;
    expect(waiting).toMatchObject({ state: 'QUEUED', segment: 1, attempt: 2, outputMissingRecovery: true });
    const saved = waiting.segmentClips[0]!;
    first.db.jobs.update(v.job.id, { retryNotBefore: new Date().toISOString() });
    server.setBehavior('healthy');
    const second = stack({ db: first.db, media: first.media, prompts: first.prompts, stitcher: stitcher(calls) });
    await second.orchestrator.recover();
    const done = await waitForJobState(second.db, v.job.id, 'SUCCEEDED');
    expect(done.segmentClips[0]).toEqual(saved);
    expect(posts().map((request) => request.headers['idempotency-key'])).toEqual(['k','k.b','k.b.a2','k.c']);
    expect(calls).toHaveLength(1);
  });

  it("montage job: three submits with keys k, k.b, k.c, the same mockup each time and its own clip prompt; one stitch with the plan windows", async () => {
    const s = stack();
    const r = render(s, "M-1");
    const plan = r.concept!.plan;
    expect(plan.montage!.clips).toHaveLength(3);
    const calls: StitchCall[] = [];
    const ss = stack({
      db: s.db,
      media: s.media,
      prompts: s.prompts,
      stitcher: stitcher(calls),
    });
    const v = await create(ss, "M-1", "k", plan);
    await waitForJobState(s.db, v.job.id, "SUCCEEDED");
    expect(
      posts().map((request) => request.headers["idempotency-key"]),
    ).toEqual(["k", "k.b", "k.c"]);
    const parts = splitMontagePrompt(r.text, 3)!;
    expect(posts().map((request) => jobBody(request).prompt)).toEqual(parts);
    expect(posts().map((request) => jobBody(request).attachments)).toHaveLength(
      3,
    );
    const attachments = posts().map(
      (request) => jobBody(request).attachments[0]!,
    );
    expect(
      attachments.map(
        (attachment) =>
          attachment.path ??
          attachment.url ??
          attachment.data ??
          attachment.content,
      ),
    ).toEqual([
      attachments[0]!.path ??
        attachments[0]!.url ??
        attachments[0]!.data ??
        attachments[0]!.content,
      attachments[0]!.path ??
        attachments[0]!.url ??
        attachments[0]!.data ??
        attachments[0]!.content,
      attachments[0]!.path ??
        attachments[0]!.url ??
        attachments[0]!.data ??
        attachments[0]!.content,
    ]);
    expect(calls).toHaveLength(1);
    expect(
      calls[0]!.inputs.map((input) => [input.fromSec, input.toSec]),
    ).toEqual(
      plan.montage!.clips.map((clip) => [clip.window.from, clip.window.to]),
    );
    ss.orchestrator.stop();
  });

  it("montage job: clips are saved as <sku>/segments/<jobId>-1..3.mp4 and the metadata lists every clip without prompt text", async () => {
    const calls: StitchCall[] = [];
    const s = stack({ stitcher: stitcher(calls) });
    const r = render(s, "M-2");
    const plan = r.concept!.plan;
    const v = await create(s, "M-2", "k", plan);
    const done = await waitForJobState(s.db, v.job.id, "SUCCEEDED");
    for (let i = 1; i <= 3; i++)
      expect(
        fs.existsSync(s.media.resolve(`M-2/segments/${v.job.id}-${i}.mp4`)),
      ).toBe(true);
    expect(done.segmentClips).toHaveLength(3);
    done.segmentClips.forEach((clip) => {
      expect(clip.sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(clip.providerJobId).not.toBeNull();
    });
    const meta = JSON.parse(
      fs.readFileSync(
        s.media.resolve("M-2/metadata/M-2-video-001.json"),
        "utf8",
      ),
    );
    expect(meta.montage.recipeId).toBe(plan.montage!.recipeId);
    expect(meta.montage.clips).toHaveLength(3);
    expect(meta.montage.clips[2]).toMatchObject({
      sha256: expect.any(String),
      providerJobId: expect.any(String),
      providerAssetId: expect.any(String),
    });
    expect(JSON.stringify(meta)).not.toContain(r.text);
  });

  it("montage job: a failure on clip 2 retries only clip 2; clip 1 is never sent again", async () => {
    const s = stack({ stitcher: stitcher([]) });
    const r = render(s, "M-3");
    let switched = false;
    s.orchestrator.on("job:updated", (view: JobView) => {
      if (
        !switched &&
        view.job.skuSnapshot === "M-3" &&
        view.job.state === "QUEUED" &&
        view.job.segment === 1
      ) {
        switched = true;
        server.setBehavior("auth_error");
      }
    });
    const v = await create(s, "M-3", "k", r.concept!.plan);
    await waitForJobState(s.db, v.job.id, [
      "FAILED_RETRYABLE",
      "FAILED_PROVIDER",
    ]);
    server.setBehavior("healthy");
    await s.orchestrator.retry(v.job.id, true);
    await waitForJobState(s.db, v.job.id, "SUCCEEDED");
    // auth_error rejects the bridge's capability check (/v1/status, 401) before any POST /v1/jobs, so the failed
    // first attempt of clip 2 never creates a job (no 'k.b'); the user retry sends clip 2 with its own key 'k.b.a2'.
    // Clip 1 ('k') is sent exactly once.
    expect(
      posts().map((request) => request.headers["idempotency-key"]),
    ).toEqual(["k", "k.b.a2", "k.c"]);
  });

  it("montage job: stitch failure ends DOWNLOAD_FAILED VIDEO_STITCH_FAILED; Retry Download stitches again without a new submit", async () => {
    const calls: StitchCall[] = [];
    const s = stack({ stitcher: stitcher(calls, 1) });
    const r = render(s, "M-4");
    const v = await create(s, "M-4", "k", r.concept!.plan);
    const failed = await waitForJobState(s.db, v.job.id, "DOWNLOAD_FAILED");
    expect(failed.errorCode).toBe("VIDEO_STITCH_FAILED");
    await s.orchestrator.retryDownload(v.job.id);
    await waitForJobState(s.db, v.job.id, "SUCCEEDED");
    expect(calls).toHaveLength(2);
    expect(posts()).toHaveLength(3);
  });

  it("montage job: a restart after clip 1 resumes at clip 2 without sending clip 1 again", async () => {
    const calls: StitchCall[] = [];
    const s = stack({ stitcher: stitcher(calls) });
    const r = render(s, "M-5");
    const plan = r.concept!.plan;
    s.orchestrator.on("job:updated", (view: JobView) => {
      if (
        view.job.skuSnapshot === "M-5" &&
        view.job.state === "QUEUED" &&
        view.job.segment === 1
      )
        s.orchestrator.stop();
    });
    const v = await create(s, "M-5", "k", plan);
    await waitForJobState(s.db, v.job.id, "QUEUED");
    const b = stack({
      db: s.db,
      media: s.media,
      prompts: s.prompts,
      stitcher: stitcher(calls),
    });
    await b.orchestrator.recover();
    await waitForJobState(s.db, v.job.id, "SUCCEEDED");
    expect(
      posts().map((request) => request.headers["idempotency-key"]),
    ).toEqual(["k", "k.b", "k.c"]);
    expect(calls[0]!.bytes[0]).toEqual(
      fs.readFileSync(s.media.resolve(`M-5/segments/${v.job.id}-1.mp4`)),
    );
    b.orchestrator.stop();
  });

  it("montage job: a missing earlier clip file ends DOWNLOAD_FAILED NOT_FOUND", async () => {
    const s = stack({ stitcher: stitcher([]) });
    const r = render(s, "M-6");
    s.orchestrator.on("job:updated", (view: JobView) => {
      if (
        view.job.skuSnapshot === "M-6" &&
        view.job.state === "QUEUED" &&
        view.job.segment === 1
      )
        fs.rmSync(s.media.resolve(`M-6/segments/${view.job.id}-1.mp4`), {
          force: true,
        });
    });
    const v = await create(s, "M-6", "k", r.concept!.plan);
    const job = await waitForJobState(s.db, v.job.id, "DOWNLOAD_FAILED");
    expect(job.errorCode).toBe("NOT_FOUND");
    expect(job.safeErrorMessage).toContain("Clip 1 of this video is missing");
    expect(
      s.db.assets
        .listByJob(v.job.id)
        .some((asset) => asset.role === "generated_video"),
    ).toBe(false);
  });

  it("montage createJob rejects an override with a missing clip marker or a clip over 32,000 chars before writing files", async () => {
    const s = stack();
    const r = render(s, "M-7");
    const plan = r.concept!.plan;
    const missing = r.text.replace(/===== CLIP 3\/3 =====[\s\S]*$/, "");
    const huge = r.text.replace(
      /(===== CLIP 2\/3 =====[\s\S]*)/,
      (_, clip: string) => clip + "x".repeat(32001),
    );
    await expect(create(s, "M-7", "a", plan, missing)).rejects.toMatchObject({
      code: "INVALID_PROMPT",
    });
    await expect(create(s, "M-7", "b", plan, huge)).rejects.toMatchObject({
      code: expect.stringMatching(/INVALID_PROMPT|PROMPT_TOO_LONG/),
    });
    expect(s.db.jobs.list({ sku: "M-7" })).toHaveLength(0);
    expect(
      !fs.existsSync(path.join(root, "library", "M-7", "prompts")) ||
        fs.readdirSync(path.join(root, "library", "M-7", "prompts")).length ===
          0,
    ).toBe(true);
  });

  it("montage job: regenerate sends all three clips again with the same plan", async () => {
    const s = stack({ stitcher: stitcher([]) });
    const r = render(s, "M-8");
    const v = await create(s, "M-8", "k", r.concept!.plan);
    const done = await waitForJobState(s.db, v.job.id, "SUCCEEDED");
    server.clearRequests();
    const regen = await s.orchestrator.regenerate(done.id, true, "k2");
    await waitForJobState(s.db, regen.job.id, "SUCCEEDED");
    expect(
      posts().map((request) => request.headers["idempotency-key"]),
    ).toEqual(["k2", "k2.b", "k2.c"]);
    expect(s.db.jobs.getById(regen.job.id)!.creativePlan).toEqual(
      r.concept!.plan,
    );
  });

  it("providerRequestId: segments 0..3 give k, k.b, k.c, k.d; attempt 2 adds .a2", () => {
    expect(
      [0, 1, 2, 3].map((segment) =>
        providerRequestId({ idempotencyKey: "k", attempt: 0, segment }),
      ),
    ).toEqual(["k", "k.b", "k.c", "k.d"]);
    expect(
      providerRequestId({ idempotencyKey: "k", attempt: 2, segment: 1 }),
    ).toBe("k.b.a2");
  });
});
