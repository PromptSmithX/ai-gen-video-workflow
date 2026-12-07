// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { Queue } from './Queue';
import { setApiOverride } from '../api';
import type { PodApi, JobView } from '@shared/ipc';
import { JOB_STATE_LABELS } from '@shared/job-state';
import { OUTPUT_MISSING_MAX_RETRIES } from '@shared/output-missing-recovery';

describe('Queue Screen', () => {
  let mockApi: PodApi;
  const mockRetry = vi.fn<PodApi['jobs']['retry']>();
  const mockResolveAmbiguous = vi.fn<PodApi['jobs']['resolveAmbiguous']>();
  const mockList = vi.fn<PodApi['jobs']['list']>();

  const activeJobNoProgress: JobView = {
    job: {
      id: 'job-active-null-prog',
      productId: 'p1',
      skuSnapshot: 'TS-001',
      employeeId: 'emp_demo',
      provider: 'muse',
      providerJobId: 'muse_1',
      providerReferenceId: null,
      providerAssetId: null,
      sourceAssetId: 's1',
      promptTemplateId: 'product-review',
      promptTemplateVersion: 'v2',
      promptSha256: 'sha',
      promptOverridden: false,
      durationSeconds: 5,
      aspectRatio: '9:16',
      state: 'RUNNING',
      idempotencyKey: 'idemp-1',
      attempt: 1,
      outputMissingRecovery: false,
      retryNotBefore: null,
      regeneratedFromJobId: null,
      reviewStatus: 'pending',
      segment: 0,
      segmentAPath: null,
      segmentClips: [],
      submitIntentAt: '2026-11-20T10:00:00.000Z',
      acceptedAt: '2026-11-20T10:00:05.000Z',
      completedAt: null,
      errorCode: null,
      safeErrorMessage: null,
      createdAt: '2026-11-20T10:00:00.000Z',
      updatedAt: '2026-11-20T10:00:05.000Z',
    },
    stateLabel: JOB_STATE_LABELS.RUNNING,
    category: 'T-shirt',
    productName: 'T-shirt Mock',
    sourceUrl: 'data:image/svg+xml;utf8,<svg></svg>',
    videoUrl: null,
    videoAssetId: null,
    elapsedMs: 5000,
    progress: null, // genuine null progress from provider
    nextActions: ['cancel'],
  };

  const ambiguousJob: JobView = {
    job: {
      id: 'job-ambiguous',
      productId: 'p2',
      skuSnapshot: 'HD-002',
      employeeId: 'emp_demo',
      provider: 'muse',
      providerJobId: 'muse_2',
      providerReferenceId: null,
      providerAssetId: null,
      sourceAssetId: 's2',
      promptTemplateId: 'product-review',
      promptTemplateVersion: 'v2',
      promptSha256: 'sha2',
      promptOverridden: false,
      durationSeconds: 5,
      aspectRatio: '9:16',
      state: 'AMBIGUOUS',
      idempotencyKey: 'idemp-2',
      attempt: 1,
      outputMissingRecovery: false,
      retryNotBefore: null,
      regeneratedFromJobId: null,
      reviewStatus: 'pending',
      segment: 0,
      segmentAPath: null,
      segmentClips: [],
      submitIntentAt: '2026-11-20T10:00:00.000Z',
      acceptedAt: null,
      completedAt: null,
      errorCode: 'SUBMIT_AMBIGUOUS',
      safeErrorMessage: 'May already have been submitted to Muse.',
      createdAt: '2026-11-20T10:00:00.000Z',
      updatedAt: '2026-11-20T10:00:05.000Z',
    },
    stateLabel: JOB_STATE_LABELS.AMBIGUOUS,
    category: 'Hoodie',
    productName: 'Hoodie Mock',
    sourceUrl: 'data:image/svg+xml;utf8,<svg></svg>',
    videoUrl: null,
    videoAssetId: null,
    elapsedMs: 8000,
    progress: null,
    nextActions: ['check_ambiguous'],
  };

  beforeEach(() => {
    mockRetry.mockReset();
    mockRetry.mockResolvedValue({ ok: true, data: activeJobNoProgress });

    mockResolveAmbiguous.mockReset();
    mockResolveAmbiguous.mockResolvedValue({ ok: true, data: activeJobNoProgress });

    mockList.mockReset();
    mockList.mockResolvedValue({
      ok: true,
      data: [activeJobNoProgress, ambiguousJob],
    });

    mockApi = {
      app: {
        getInfo: vi.fn(),
      },
      provider: {
        getStatus: vi.fn(),
        testConnection: vi.fn(),
        setupAction: vi.fn(),
      },
      images: {
        pick: vi.fn(),
        stageFile: vi.fn(),
      },
      catalog: {
        listCategories: vi.fn(),
      },
      prompts: {
        listTemplates: vi.fn(),
        getTemplate: vi.fn(),
        preview: vi.fn(),
        validate: vi.fn(),
        saveVersion: vi.fn(),
        setDefault: vi.fn(),
      },
      jobs: {
        create: vi.fn(),
        list: mockList,
        get: vi.fn(),
        retry: mockRetry,
        regenerate: vi.fn(),
        resolveAmbiguous: mockResolveAmbiguous,
        retryDownload: vi.fn(),
        useSavedClips: vi.fn(),
        cancel: vi.fn(),
        setReview: vi.fn(),
        onUpdated: vi.fn().mockReturnValue(() => {}),
      },
      library: {
        openFolder: vi.fn(),
        copyPath: vi.fn(),
      },
      admin: {
        getSettings: vi.fn(),
        updateSettings: vi.fn(),
        setBridgeApiKey: vi.fn(),
        clearBridgeApiKey: vi.fn(),
        diagnosticsPreview: vi.fn(),
        diagnosticsExport: vi.fn(),
        runCleanup: vi.fn(),
      },
    };

    setApiOverride(mockApi);
  });

  it('offers local saved-shot export without opening a generation confirmation', async () => {
    const failed: JobView = { ...activeJobNoProgress, job: { ...activeJobNoProgress.job, state: 'FAILED_PROVIDER', errorCode: 'OUTPUT_MISSING', attempt: 4 }, stateLabel: 'Failed', nextActions: ['use_saved_clips', 'regenerate'] };
    mockList.mockResolvedValue({ ok: true, data: [failed] });
    mockApi.jobs.useSavedClips = vi.fn().mockResolvedValue({ ok: true, data: failed });
    render(<Queue />);
    fireEvent.click(await screen.findByRole('button', { name: 'Use saved shots' }));
    await waitFor(() => expect(mockApi.jobs.useSavedClips).toHaveBeenCalledWith({ jobId: failed.job.id }));
    expect(mockApi.jobs.create).not.toHaveBeenCalled();
    expect(mockApi.jobs.retry).not.toHaveBeenCalled();
    expect(screen.queryByText('Confirm Retry')).toBeNull();
  });

  it('shows a partial completion as completed with a saved-shot explanation', async () => {
    const partial: JobView = {
      ...activeJobNoProgress,
      job: { ...activeJobNoProgress.job, state: 'SUCCEEDED', errorCode: null, attempt: 4, partialMontageResult: { includedClipIndices: [0, 1], failedClipIndex: 2, reason: 'OUTPUT_MISSING', targetDurationSeconds: 10 } },
      stateLabel: 'Completed · 2/3 shots',
      nextActions: ['regenerate'],
    };
    mockList.mockResolvedValue({ ok: true, data: [partial] });
    render(<Queue />);
    expect(await screen.findByText('Completed · 2/3 shots')).toBeDefined();
    expect(screen.getByText(/Shots 3 could not be generated after their retries/)).toBeDefined();
    expect(screen.queryByText('Failed')).toBeNull();
  });

  it('Queue renders indeterminate state (no % text) when progress is null; renders only actions from nextActions', async () => {
    render(<Queue />);

    await waitFor(() => {
      expect(screen.getByText('TS-001')).toBeDefined();
    });

    // 1. Verify indeterminate progress bar exists
    const progressbar = screen.getByRole('progressbar', { name: /Generating…/i });
    expect(progressbar).toBeDefined();

    // 2. Verify NO '%' text appears in the entire row or document for activeJobNoProgress
    const rows = screen.getAllByRole('row');
    const tsRow = rows.find((r) => r.textContent?.includes('TS-001'));
    expect(tsRow).toBeDefined();
    expect(tsRow?.textContent).not.toContain('%');

    // 3. Verify exactly the actions in nextActions are rendered:
    // activeJobNoProgress has nextActions: ['cancel']
    const cancelBtn = withinRow(tsRow!, 'Cancel');
    expect(cancelBtn).toBeDefined();
    expect(withinRow(tsRow!, 'Retry')).toBeNull();
    expect(withinRow(tsRow!, 'Check Status')).toBeNull();

    // ambiguousJob has nextActions: ['check_ambiguous']
    const hdRow = rows.find((r) => r.textContent?.includes('HD-002'));
    expect(hdRow).toBeDefined();
    const checkBtn = withinRow(hdRow!, 'Check Status');
    expect(checkBtn).toBeDefined();
    expect(withinRow(hdRow!, 'Retry')).toBeNull();
    expect(withinRow(hdRow!, 'Cancel')).toBeNull();
  });

  it('Ambiguous dialog never calls jobs.retry', async () => {
    render(<Queue />);

    await waitFor(() => {
      expect(screen.getByText('HD-002')).toBeDefined();
    });

    // Click "Check Status" on ambiguous job row
    const checkStatusBtn = screen.getByRole('button', { name: /Check Status/i });
    fireEvent.click(checkStatusBtn);

    // Verify dialog opens
    expect(screen.getByText(/Check Ambiguous Generation/i)).toBeDefined();

    // Click "Check again" in dialog
    const checkAgainBtn = screen.getByRole('button', { name: /Check again/i });
    fireEvent.click(checkAgainBtn);

    await waitFor(() => {
      expect(mockResolveAmbiguous).toHaveBeenCalledWith({
        jobId: 'job-ambiguous',
        resolution: 'check_again',
      });
    });

    // CRITICAL: jobs.retry must NEVER be called
    expect(mockRetry).not.toHaveBeenCalled();
  });

  it('renders small "Calendar" badge when job has interiorArtworkUrl or category is calendar', async () => {
    const calendarJob: JobView = {
      ...activeJobNoProgress,
      job: {
        ...activeJobNoProgress.job,
        id: 'job-cal-1',
        skuSnapshot: 'CAL-001',
      },
      category: 'Desk Calendar',
      interiorArtworkUrl: 'pod-media://asset/art-1',
    };

    mockList.mockResolvedValueOnce({
      ok: true,
      data: [calendarJob],
    });

    render(<Queue />);

    await waitFor(() => {
      expect(screen.getByText('CAL-001')).toBeDefined();
    });

    // Calendar badge is rendered
    expect(screen.getByText('Calendar')).toBeDefined();
  });

  it('shows the concept summary line for a concept job and nothing for other jobs', async () => {
    const conceptJob: JobView = {
      ...activeJobNoProgress,
      job: {
        ...activeJobNoProgress.job,
        id: 'job-concept-1',
        skuSnapshot: 'TS-CONCEPT',
      },
      category: 'T-shirt',
      concept: {
        summary: 'Flat Lay Product Review · Bed surface · Hands only · Soft window daylight',
        labels: {
          mode: 'Flat Lay',
          script: 'Standard',
          scene: 'Bed surface',
          cast: 'Hands only',
          lighting: 'Soft window daylight',
          mood: null,
        },
      },
    };

    const regularJob: JobView = {
      ...activeJobNoProgress,
      job: {
        ...activeJobNoProgress.job,
        id: 'job-regular-1',
        skuSnapshot: 'TS-REGULAR',
      },
      category: 'T-shirt',
      concept: undefined,
    };

    mockList.mockResolvedValueOnce({
      ok: true,
      data: [conceptJob, regularJob],
    });

    render(<Queue />);

    await waitFor(() => {
      expect(screen.getByText('TS-CONCEPT')).toBeDefined();
      expect(screen.getByText('TS-REGULAR')).toBeDefined();
    });

    // Summary line is shown for the concept job
    expect(
      screen.getByText('Flat Lay Product Review · Bed surface · Hands only · Soft window daylight'),
    ).toBeDefined();

    // Verify row for regular job does not have any concept summary
    const regularRow = screen.getByText('TS-REGULAR').closest('tr');
    expect(regularRow?.textContent).not.toContain('Flat Lay Product Review');
  });
  it('shows the persisted retry counter, waiting state and local Cancel after remount', async () => {
    const recovery: JobView = {
      ...activeJobNoProgress,
      job: { ...activeJobNoProgress.job, state: 'QUEUED', outputMissingRecovery: true, attempt: 2, retryNotBefore: new Date(Date.now() + 5000).toISOString() },
      nextActions: ['cancel'],
    };
    mockList.mockResolvedValue({ ok: true, data: [recovery] });
    vi.mocked(mockApi.jobs.cancel).mockResolvedValue({ ok: true, data: recovery });
    const view = render(<Queue />);
    await waitFor(() => expect(screen.getByText(`Retrying clip 1/1 · retry 1/${OUTPUT_MISSING_MAX_RETRIES}`)).toBeDefined());
    expect(screen.getByText('Muse replied without a video. Completed clips are saved.')).toBeDefined();
    expect(screen.getByText(/Trying again in \ds\./)).toBeDefined();
    expect(screen.queryByText(/copyright/i)).toBeNull();
    expect(screen.getAllByRole('progressbar')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(mockApi.jobs.cancel).toHaveBeenCalledWith({ jobId: recovery.job.id }));
    view.unmount();
    mockList.mockResolvedValue({ ok: true, data: [{ ...recovery, job: { ...recovery.job, state: 'RUNNING', attempt: 3, retryNotBefore: null } }] });
    const running = render(<Queue />);
    await waitFor(() => expect(screen.getByText(`Retrying clip 1/1 · retry 2/${OUTPUT_MISSING_MAX_RETRIES}`)).toBeDefined());
    expect(screen.getByText('Generating in a new Muse chat.')).toBeDefined();
    running.unmount();
  });

  it('shows exhaustion without offering another Retry', async () => {
    mockList.mockResolvedValue({ ok: true, data: [{
      ...activeJobNoProgress,
      job: { ...activeJobNoProgress.job, state: 'FAILED_PROVIDER', attempt: 4, outputMissingRecovery: true, errorCode: 'OUTPUT_MISSING', safeErrorMessage: 'Muse did not create a video after 4 attempts. Completed clips were kept.' },
      nextActions: ['regenerate'],
    }] });
    const view = render(<Queue />);
    await waitFor(() => expect(screen.getByText('Muse did not create a video after 4 attempts. Completed clips were kept.')).toBeDefined());
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Regenerate' })).toBeDefined();
    expect(screen.queryByRole('progressbar')).toBeNull();
    view.unmount();
  });

  it('an active montage job shows Clip 2/3', async () => {
    const montageJob = {
      ...activeJobNoProgress,
      job: {
        ...activeJobNoProgress.job,
        state: 'RUNNING' as const,
        segment: 1,
        creativePlan: {
          libraryId: 'tshirt-concepts', libraryVersion: 'v1', seed: 1,
          modeId: 'flat-lay', scriptId: 'product-review', sceneId: null, castId: null,
          lightingId: null, moodId: null, shotStructure: 'three-shot' as const, forcedMode: false,
          montage: { recipeId: 'three-clip', clips: [
            { modeId: 'flat-lay', scriptId: 'product-review', sceneId: null, castId: null, lightingId: null, moodId: null, window: { from: 0, to: 3 } },
            { modeId: 'top-down', scriptId: 'product-review', sceneId: null, castId: null, lightingId: null, moodId: null, window: { from: 0, to: 3 } },
            { modeId: 'close-up', scriptId: 'product-review', sceneId: null, castId: null, lightingId: null, moodId: null, window: { from: 0, to: 3 } },
          ] },
        },
      },
    };
    mockList.mockResolvedValue({ ok: true, data: [montageJob] });
    const view = render(<Queue />);
    await waitFor(() => expect(screen.getByText('Clip 2/3')).toBeDefined());
    mockList.mockResolvedValue({ ok: true, data: [{ ...montageJob, job: { ...montageJob.job, state: 'SUCCEEDED' as const } }] });
    view.unmount();
    render(<Queue />);
    await waitFor(() => expect(screen.queryByText('Clip 2/3')).toBeNull());
    mockList.mockResolvedValue({ ok: true, data: [{ ...montageJob, job: { ...montageJob.job, promptTemplateId: 'calendar-review-2clip', creativePlan: null } }] });
    cleanup();
    render(<Queue />);
    await waitFor(() => expect(screen.getByText('Clip 2/2 — inside page')).toBeDefined());
  });
});

function withinRow(row: HTMLElement, buttonText: string): HTMLElement | null {
  const buttons = row.querySelectorAll('button');
  for (const btn of buttons) {
    if (btn.textContent?.trim() === buttonText) {
      return btn;
    }
  }
  return null;
}
