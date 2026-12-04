// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { Library } from './Library';
import { setApiOverride } from '../api';
import type { PodApi, JobView } from '@shared/ipc';
import { ToastProvider } from '../components/Toast';

describe('Library Screen', () => {
  let mockApi: PodApi;
  const mockListJobs = vi.fn<PodApi['jobs']['list']>();
  const mockListCategories = vi.fn<PodApi['catalog']['listCategories']>();

  const standardJob: JobView = {
    job: {
      id: 'job-1',
      productId: 'p1',
      skuSnapshot: 'TS-001',
      employeeId: 'emp_1',
      provider: 'muse',
      providerJobId: null,
      providerReferenceId: null,
      providerAssetId: null,
      sourceAssetId: 's1',
      promptTemplateId: 'product-review',
      promptTemplateVersion: 'v2',
      promptSha256: 'sha',
      promptOverridden: false,
      durationSeconds: 5,
      aspectRatio: '9:16',
      state: 'SUCCEEDED',
      idempotencyKey: 'idemp-1',
      attempt: 1,
      outputMissingRecovery: false,
      retryNotBefore: null,
      regeneratedFromJobId: null,
      reviewStatus: 'approved',
      segment: 0,
      segmentAPath: null,
      segmentClips: [],
      submitIntentAt: null,
      acceptedAt: null,
      completedAt: null,
      errorCode: null,
      safeErrorMessage: null,
      createdAt: '2026-11-20T10:00:00.000Z',
      updatedAt: '2026-11-20T10:01:00.000Z',
    },
    stateLabel: 'Succeeded',
    category: 'T-shirt',
    productName: 'Cool Tee',
    sourceUrl: 'pod-media://asset/source-1',
    videoUrl: 'pod-media://asset/video-1',
    videoAssetId: 'v1',
    elapsedMs: 60000,
    progress: 1.0,
    nextActions: ['regenerate'],
  };

  const calendarJobWithArtwork: JobView = {
    job: {
      id: 'job-cal-1',
      productId: 'p2',
      skuSnapshot: 'CAL-001',
      employeeId: 'emp_1',
      provider: 'muse',
      providerJobId: null,
      providerReferenceId: null,
      providerAssetId: null,
      sourceAssetId: 's2',
      promptTemplateId: 'calendar-review',
      promptTemplateVersion: 'v1',
      promptSha256: 'sha-cal',
      promptOverridden: false,
      durationSeconds: 5,
      aspectRatio: '9:16',
      state: 'SUCCEEDED',
      idempotencyKey: 'idemp-cal-1',
      attempt: 1,
      outputMissingRecovery: false,
      retryNotBefore: null,
      regeneratedFromJobId: null,
      reviewStatus: 'pending',
      segment: 0,
      segmentAPath: null,
      segmentClips: [],
      submitIntentAt: null,
      acceptedAt: null,
      completedAt: null,
      errorCode: null,
      safeErrorMessage: null,
      createdAt: '2026-11-25T10:00:00.000Z',
      updatedAt: '2026-11-25T10:01:00.000Z',
    },
    stateLabel: 'Succeeded',
    category: 'Desk Calendar',
    productName: 'Spiral Desk Calendar',
    sourceUrl: 'pod-media://asset/cover-1',
    interiorArtworkUrl: 'pod-media://asset/artwork-1',
    videoUrl: 'pod-media://asset/video-cal-1',
    videoAssetId: 'v2',
    elapsedMs: 60000,
    progress: 1.0,
    nextActions: ['regenerate'],
  };

  it('exports a legacy job locally and displays its partial-completion label', async () => {
    const failed: JobView = { ...standardJob, job: { ...standardJob.job, state: 'FAILED_PROVIDER', errorCode: 'OUTPUT_MISSING', attempt: 4 }, videoUrl: null, videoAssetId: null, nextActions: ['use_saved_clips', 'regenerate'] };
    const completed: JobView = { ...standardJob, job: { ...standardJob.job, attempt: 4, partialMontageResult: { includedClipIndices: [0], failedClipIndex: 1, reason: 'OUTPUT_MISSING', targetDurationSeconds: 8 } }, stateLabel: 'Completed · 1/3 shots' };
    mockListJobs.mockResolvedValue({ ok: true, data: [failed] });
    mockApi.jobs.useSavedClips = vi.fn().mockResolvedValue({ ok: true, data: completed });
    render(<ToastProvider><Library /></ToastProvider>);
    fireEvent.click(await screen.findByRole('button', { name: 'Use saved shots' }));
    await waitFor(() => expect(mockApi.jobs.useSavedClips).toHaveBeenCalledWith({ jobId: failed.job.id }));
    expect(await screen.findByText('Completed · 1/3 shots')).toBeDefined();
    expect(screen.getByText(/Shots 2 could not be generated after their retries/)).toBeDefined();
    expect(mockApi.jobs.create).not.toHaveBeenCalled();
    expect(mockApi.jobs.regenerate).not.toHaveBeenCalled();
  });

  beforeEach(() => {
    mockListJobs.mockReset();
    mockListJobs.mockResolvedValue({
      ok: true,
      data: [standardJob, calendarJobWithArtwork],
    });

    mockListCategories.mockReset();
    mockListCategories.mockResolvedValue({
      ok: true,
      data: [
        { id: 't-shirt', label: 'T-shirt', promptGroup: 'apparel' },
        { id: 'desk-calendar', label: 'Desk Calendar', promptGroup: 'calendar' },
      ],
    });

    mockApi = {
      app: { getInfo: vi.fn() },
      provider: { getStatus: vi.fn(), testConnection: vi.fn(), setupAction: vi.fn() },
      images: { pick: vi.fn(), stageFile: vi.fn() },
      catalog: { listCategories: mockListCategories },
      prompts: {
        listTemplates: vi.fn().mockResolvedValue({ ok: true, data: [] }),
        getTemplate: vi.fn(),
        preview: vi.fn(),
        validate: vi.fn(),
        saveVersion: vi.fn(),
        setDefault: vi.fn(),
      },
      jobs: {
        create: vi.fn(),
        list: mockListJobs,
        get: vi.fn(),
        retry: vi.fn(),
        regenerate: vi.fn(),
        resolveAmbiguous: vi.fn(),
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

  it('renders Front Cover and Interior Artwork thumbnails next to video when interiorArtworkUrl is non-empty', async () => {
    render(
      <ToastProvider>
        <Library />
      </ToastProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('CAL-001')).toBeDefined();
      expect(screen.getByText('TS-001')).toBeDefined();
    });

    // Calendar job has Front Cover and Interior Artwork images
    const frontCoverImg = screen.getByAltText(/Front Cover for CAL-001/i);
    const interiorArtworkImg = screen.getByAltText(/Interior Artwork for CAL-001/i);
    expect(frontCoverImg).toBeDefined();
    expect(interiorArtworkImg).toBeDefined();
    expect(frontCoverImg.getAttribute('src')).toBe('pod-media://asset/cover-1');
    expect(interiorArtworkImg.getAttribute('src')).toBe('pod-media://asset/artwork-1');

    // Standard apparel job has only single source image
    const standardSourceImg = screen.getByAltText(/Source for TS-001/i);
    expect(standardSourceImg).toBeDefined();
    expect(screen.queryByAltText(/Interior Artwork for TS-001/i)).toBeNull();
  });

  it('handles absent / undefined interiorArtworkUrl safely without error', async () => {
    const jobWithUndefinedArtwork: JobView = {
      ...calendarJobWithArtwork,
      interiorArtworkUrl: undefined,
    };

    mockListJobs.mockResolvedValueOnce({
      ok: true,
      data: [jobWithUndefinedArtwork],
    });

    render(
      <ToastProvider>
        <Library />
      </ToastProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('CAL-001')).toBeDefined();
    });

    // Renders safely as single source mockup
    expect(screen.getByAltText(/Source for CAL-001/i)).toBeDefined();
    expect(screen.queryByAltText(/Interior Artwork for CAL-001/i)).toBeNull();
  });

  it('shows concept summary on card, lists labels in preview modal, and Mode filter hides other modes', async () => {
    const conceptJobFlatLay: JobView = {
      ...standardJob,
      job: {
        ...standardJob.job,
        id: 'job-flat-lay',
        skuSnapshot: 'TS-FLATLAY',
        creativePlan: {
          libraryId: 'tshirt-concepts',
          libraryVersion: '1.0.0',
          seed: 42,
          modeId: 'flat-lay',
          scriptId: 'standard',
          sceneId: 'bed-surface',
          castId: 'hands-only',
          lightingId: 'soft-daylight',
          moodId: 'moody',
          shotStructure: 'single',
          forcedMode: false,
        },
      },
      concept: {
        summary: 'Flat Lay · Bed surface · Hands only',
        labels: {
          mode: 'Flat Lay',
          script: 'Standard',
          scene: 'Bed surface',
          cast: 'Hands only',
          lighting: 'Soft daylight',
          mood: 'Moody',
        },
      },
    };

    const conceptJobGhost: JobView = {
      ...standardJob,
      job: {
        ...standardJob.job,
        id: 'job-ghost',
        skuSnapshot: 'TS-GHOST',
        creativePlan: {
          libraryId: 'tshirt-concepts',
          libraryVersion: '1.0.0',
          seed: 99,
          modeId: 'ghost-mannequin',
          scriptId: 'standard',
          sceneId: 'studio-white',
          castId: null,
          lightingId: 'studio-high-key',
          moodId: null,
          shotStructure: 'single',
          forcedMode: false,
        },
      },
      concept: {
        summary: 'Ghost Mannequin · Studio white',
        labels: {
          mode: 'Ghost Mannequin',
          script: 'Standard',
          scene: 'Studio white',
          cast: null,
          lighting: 'Studio high key',
          mood: null,
        },
      },
    };

    mockListJobs.mockResolvedValue({
      ok: true,
      data: [conceptJobFlatLay, conceptJobGhost],
    });

    mockApi.prompts.listTemplates = vi.fn().mockResolvedValue({
      ok: true,
      data: [
        {
          id: 'tshirt-concepts',
          version: 'v1',
          title: 'T-Shirt Concepts',
          isPlaceholder: false,
          source: 'company',
          isDefault: true,
          createdAt: '2026-11-20',
          note: null,
          conceptModes: [
            { id: 'flat-lay', label: 'Flat Lay', risk: 'low', defaultWeight: 100, weight: 100, available: true },
            { id: 'ghost-mannequin', label: 'Ghost Mannequin', risk: 'low', defaultWeight: 150, weight: 150, available: true },
          ],
        },
      ],
    });

    render(
      <ToastProvider>
        <Library />
      </ToastProvider>,
    );

    // 1. Card shows concept summary
    await waitFor(() => {
      expect(screen.getByText('TS-FLATLAY')).toBeDefined();
      expect(screen.getByText('TS-GHOST')).toBeDefined();
    });

    expect(screen.getByText(/• Concept: Flat Lay · Bed surface · Hands only/i)).toBeDefined();
    expect(screen.getByText(/• Concept: Ghost Mannequin · Studio white/i)).toBeDefined();

    // 2. Preview modal lists the labels
    const previewButtons = screen.getAllByRole('button', { name: /Preview/i });
    fireEvent.click(previewButtons[0]!);

    await waitFor(() => {
      expect(screen.getByText('Concept Choices')).toBeDefined();
      expect(screen.getByText('Bed surface')).toBeDefined();
    });
    expect(screen.getByText('Hands only')).toBeDefined();
    expect(screen.getByText('Soft daylight')).toBeDefined();
    expect(screen.getByText('Moody')).toBeDefined();

    // Close preview modal
    fireEvent.click(screen.getByRole('button', { name: /Close Preview/i }));

    // 3. Mode filter hides other modes
    const modeSelect = screen.getByLabelText(/Mode/i);
    expect(modeSelect).toBeDefined();

    // Select "Flat Lay"
    fireEvent.change(modeSelect, { target: { value: 'flat-lay' } });

    await waitFor(() => {
      expect(screen.getByText('TS-FLATLAY')).toBeDefined();
      expect(screen.queryByText('TS-GHOST')).toBeNull();
    });
  });
});
