// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { CreateVideo } from './CreateVideo';
import { setApiOverride } from '../api';
import type { PodApi, ProviderStatus, JobView, CreateJobInput } from '@shared/ipc';
import { JOB_STATE_LABELS } from '@shared/job-state';

describe('CreateVideo Screen', () => {
  it('montage concept card shows 3 clips, each clip mode in order and per-clip character counts', async () => {
    mockPromptPreview.mockImplementation(async (input) => ({
      ok: true,
      data: {
        text: 'Rendered montage', chars: 666, maxChars: 32000, templateId: input.templateId,
        templateVersion: 'v1', isPlaceholder: false,
        concept: {
          summary: 'Montage concept',
          labels: {
            mode: 'Mode one', script: 'Script', scene: 'Scene', cast: 'Cast', lighting: 'Lighting', mood: 'Mood', shots: '3 clips',
            clips: [
              { mode: 'Mode one', script: 'Script', scene: 'A', cast: 'Cast' },
              { mode: 'Mode two', script: 'Script', scene: 'B', cast: 'Cast' },
              { mode: 'Mode three', script: 'Script', scene: 'C', cast: 'Cast' },
            ],
          },
          plan: { libraryId: 'tshirt-concepts', libraryVersion: 'v1', seed: 1, modeId: 'flat-lay', scriptId: 'multi', sceneId: 'bedroom', castId: 'hands-only', lightingId: 'soft-daylight', moodId: 'moody', shotStructure: 'three-shot', forcedMode: false, montage: { recipeId: 'three-clip', clips: [{ modeId: 'flat-lay', scriptId: 'multi', sceneId: null, castId: null, lightingId: null, moodId: null, window: { from: 0, to: 3 } }, { modeId: 'top-down', scriptId: 'multi', sceneId: null, castId: null, lightingId: null, moodId: null, window: { from: 0, to: 3 } }, { modeId: 'close-up', scriptId: 'multi', sceneId: null, castId: null, lightingId: null, moodId: null, window: { from: 0, to: 3 } }] } },
          checks: { passed: true, checks: [] }, clipChars: [111, 222, 333],
        },
        quality: { passed: true, checks: [] }, errors: [],
      },
    }));
    mockApi.prompts.listTemplates = vi.fn().mockResolvedValue({ ok: true, data: [{ id: 'tshirt-concepts', version: 'v1', title: 'Concepts', isPlaceholder: false, source: 'company', isDefault: true, createdAt: null, note: null, conceptModes: [] }] });
    render(<CreateVideo providerStatus={mockProviderStatus} onJobCreated={vi.fn()} />);
    await waitFor(() => expect(screen.getByLabelText(/Upload mockup image dropzone/i)).toBeDefined());
    fireEvent.click(screen.getByLabelText(/Upload mockup image dropzone/i));
    fireEvent.change(screen.getByLabelText(/SKU/i), { target: { value: 'TS-MONTAGE' } });
    fireEvent.change(screen.getByLabelText(/Prompt Template/i), { target: { value: 'tshirt-concepts@@v1' } });
    await waitFor(() => expect(screen.getByText('3 clips')).toBeDefined());
    const modes = ['Mode one', 'Mode two', 'Mode three'].map((mode) => screen.getAllByText(new RegExp(mode))[0]!);
    expect(modes[0]!.compareDocumentPosition(modes[1]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(modes[1]!.compareDocumentPosition(modes[2]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const counter = screen.getByText(/111/);
    expect(counter.textContent).toContain('222');
    expect(counter.textContent).toContain('333');
  });
  let mockApi: PodApi;
  const mockJobCreate = vi.fn<PodApi['jobs']['create']>();
  const mockPromptPreview = vi.fn<PodApi['prompts']['preview']>();
  let mockProviderStatus: ProviderStatus;

  beforeEach(() => {
    mockJobCreate.mockReset();
    mockJobCreate.mockImplementation(async (input: CreateJobInput) => {
      const jobView: JobView = {
        job: {
          id: 'test-job-uuid',
          productId: 'p1',
          skuSnapshot: input.sku,
          employeeId: 'emp1',
          provider: 'muse',
          providerJobId: null,
          providerReferenceId: null,
          providerAssetId: null,
          sourceAssetId: 's1',
          promptTemplateId: input.templateId,
          promptTemplateVersion: input.templateVersion,
          promptSha256: 'sha',
          promptOverridden: false,
          durationSeconds: input.durationSeconds ?? null,
          aspectRatio: input.aspectRatio ?? null,
          state: 'QUEUED',
          idempotencyKey: input.clientRequestId,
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
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
        stateLabel: JOB_STATE_LABELS.QUEUED,
        category: 'T-shirt',
        productName: null,
        sourceUrl: 'pod-media://staged/token',
        videoUrl: null,
        videoAssetId: null,
        elapsedMs: 0,
        progress: null,
        nextActions: ['cancel'],
      };
      return { ok: true, data: jobView };
    });

    mockPromptPreview.mockReset();
    mockPromptPreview.mockImplementation(async (input) => ({
      ok: true,
      data: {
        text: `Preview prompt for ${input.sku} with template ${input.templateId} (${input.templateVersion ?? 'v1'})`,
        chars: 40,
        maxChars: 4000,
        templateId: input.templateId,
        templateVersion: input.templateVersion ?? 'v1',
        isPlaceholder: false,
        quality: {
          passed: true,
          checks: [
            { rule: 'preserve_artwork', label: 'Preserves original artwork and text', passed: true },
            { rule: 'no_design_changes', label: 'No redesign, recolor, or repositioning', passed: true },
          ],
        },
        errors: [],
      },
    }));

    mockApi = {
      app: {
        getInfo: vi.fn().mockResolvedValue({
          ok: true,
          data: { version: '0.1.0', employeeId: 'emp1', isAdmin: true, providerMode: 'mock', isDev: true },
        }),
      },
      provider: {
        getStatus: vi.fn(),
        testConnection: vi.fn(),
        setupAction: vi.fn(),
      },
      images: {
        pick: vi.fn().mockResolvedValue({
          ok: true,
          data: {
            token: 'staged_mock_token',
            fileName: 'mock.png',
            info: { mime: 'image/png', width: 1000, height: 1000, bytes: 50000 },
            previewUrl: 'data:image/png;base64,sample',
          },
        }),
        stageFile: vi.fn().mockResolvedValue({
          ok: true,
          data: {
            token: 'staged_mock_token',
            fileName: 'dropped.png',
            info: { mime: 'image/png', width: 1000, height: 1000, bytes: 50000 },
            previewUrl: 'data:image/png;base64,sample',
          },
        }),
      },
      catalog: {
        listCategories: vi.fn().mockResolvedValue({
          ok: true,
          data: [
            { id: 't-shirt', label: 'T-shirt', promptGroup: 'apparel' },
            { id: 'desk-calendar', label: 'Desk Calendar', promptGroup: 'calendar' },
          ],
        }),
      },
      prompts: {
        listTemplates: vi.fn().mockResolvedValue({
          ok: true,
          data: [
            {
              id: 'product-review',
              version: 'v1',
              title: 'Product Review',
              isPlaceholder: false,
              source: 'builtin',
              isDefault: false,
              createdAt: '2026-11-10',
              note: null,
            },
            {
              id: 'product-review',
              version: 'v2',
              title: 'Product Review',
              isPlaceholder: false,
              source: 'builtin',
              isDefault: true,
              createdAt: '2026-11-20',
              note: null,
            },
            {
              id: 'calendar-review',
              version: 'v1',
              title: 'Desk Calendar Review',
              isPlaceholder: false,
              source: 'builtin',
              isDefault: true,
              createdAt: '2026-11-25',
              note: null,
            },
          ],
        }),
        getTemplate: vi.fn(),
        preview: mockPromptPreview,
        validate: vi.fn().mockResolvedValue({
          ok: true,
          data: {
            text: 'Valid prompt override text',
            chars: 25,
            maxChars: 4000,
            templateId: 'custom',
            templateVersion: 'custom',
            isPlaceholder: false,
            quality: { passed: true, checks: [] },
            errors: [],
          },
        }),
        saveVersion: vi.fn(),
        setDefault: vi.fn(),
      },
      jobs: {
        create: mockJobCreate,
        list: vi.fn(),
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

    mockProviderStatus = {
      mode: 'mock',
      state: 'ready',
      capabilities: {
        canCancel: true,
        reportsProgress: true,
        supportedDurations: [5, 10],
        supportedAspectRatios: ['9:16', '16:9', '1:1'],
        maxPromptChars: 4000,
        maxUploadBytes: 50 * 1024 * 1024,
      },
      platformOrigin: 'https://muse.ai',
      bridgeBaseUrl: 'http://127.0.0.1:47821',
      compatibility: 'compatible',
      hasApiKey: true,
      secretStoreAvailable: true,
      checkedAt: new Date().toISOString(),
    };
  });

  it('SKU field shows error for ../x and normalizes ts-001 → TS-001', async () => {
    render(<CreateVideo providerStatus={mockProviderStatus} onJobCreated={vi.fn()} />);

    const skuInput = screen.getByLabelText(/SKU/i);

    // Type invalid SKU with path traversal
    fireEvent.change(skuInput, { target: { value: '../x' } });
    expect(screen.getByText(/SKU may only contain A-Z, 0-9, hyphen and underscore/i)).toBeDefined();

    // Type lowercase valid SKU
    fireEvent.change(skuInput, { target: { value: 'ts-001' } });
    expect(screen.queryByText(/SKU may only contain A-Z, 0-9, hyphen and underscore/i)).toBeNull();
    expect(screen.getByText(/Normalized SKU: TS-001/i)).toBeDefined();
  });

  it('Duration/aspect controls hidden when capabilities are empty, shown when provided', async () => {
    // 1. Render with empty capabilities
    const emptyCapsStatus: ProviderStatus = {
      ...mockProviderStatus,
      capabilities: {
        ...mockProviderStatus.capabilities!,
        supportedDurations: [],
        supportedAspectRatios: [],
      },
    };

    const { unmount } = render(
      <CreateVideo providerStatus={emptyCapsStatus} onJobCreated={vi.fn()} />,
    );

    expect(screen.queryByLabelText(/Duration/i)).toBeNull();
    expect(screen.queryByLabelText(/Aspect Ratio/i)).toBeNull();
    unmount();

    // 2. Render with provided capabilities
    render(<CreateVideo providerStatus={mockProviderStatus} onJobCreated={vi.fn()} />);

    expect(screen.getByLabelText(/Duration/i)).toBeDefined();
    expect(screen.getByLabelText(/Aspect Ratio/i)).toBeDefined();
  });

  it('Template default: a company default is preselected over the built-in placeholder default', async () => {
    mockApi.prompts.listTemplates = vi.fn().mockResolvedValue({
      ok: true,
      data: [
        {
          id: 'product-review',
          version: 'v2',
          title: 'Product review (PLACEHOLDER)',
          isPlaceholder: true,
          source: 'builtin',
          isDefault: true,
          createdAt: null,
          note: null,
        },
        {
          id: 'tshirt-review',
          version: 'v2',
          title: 'Authentic UGC T-shirt review',
          isPlaceholder: false,
          source: 'company',
          isDefault: true,
          createdAt: null,
          note: null,
        },
      ],
    });
    render(<CreateVideo providerStatus={mockProviderStatus} onJobCreated={vi.fn()} />);
    await waitFor(() => {
      const select = screen.getByLabelText(/Prompt Template/i) as HTMLSelectElement;
      expect(select.value).toBe('tshirt-review@@v2');
    });
  });

  it('Template selection: fake list [v1, v2(isDefault)] -> preview and jobs.create receive templateVersion "v2"', async () => {
    render(<CreateVideo providerStatus={mockProviderStatus} onJobCreated={vi.fn()} />);

    // Stage image via browse
    fireEvent.click(screen.getByRole('button', { name: /Browse…/i }));
    await waitFor(() => {
      expect(screen.getByText(/mock\.png/i)).toBeDefined();
    });

    // Enter valid SKU
    fireEvent.change(screen.getByLabelText(/SKU/i), { target: { value: 'TS-001' } });

    // Verify template select defaults to v2 (isDefault) and options show title — version
    await waitFor(() => {
      const select = screen.getByLabelText(/Prompt Template/i) as HTMLSelectElement;
      expect(select.value).toBe('product-review@@v2');
      expect(screen.getByText(/Product Review — v2/i)).toBeDefined();
    });

    // Wait for debounced preview call
    await waitFor(() => {
      expect(mockPromptPreview).toHaveBeenCalledWith(
        expect.objectContaining({
          templateId: 'product-review',
          templateVersion: 'v2',
        }),
      );
    });

    // Click Generate video
    const generateBtn = screen.getByRole('button', { name: /Generate video/i });
    await waitFor(() => {
      expect(generateBtn.hasAttribute('disabled')).toBe(false);
    });
    fireEvent.click(generateBtn);

    await waitFor(() => {
      expect(mockJobCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          templateId: 'product-review',
          templateVersion: 'v2',
        }),
      );
    });
  });

  it('Generate button requires renderedPrompt.quality.passed === true and displays failed checks', async () => {
    // Mock prompt preview returning quality.passed === false
    mockPromptPreview.mockImplementation(async (input) => ({
      ok: true,
      data: {
        text: `Prompt with bad quality for ${input.sku}`,
        chars: 23,
        maxChars: 4000,
        templateId: input.templateId,
        templateVersion: input.templateVersion ?? 'v2',
        isPlaceholder: false,
        quality: {
          passed: false,
          checks: [
            { rule: 'preserve_artwork', label: 'Preserves original artwork and text', passed: false },
            { rule: 'no_design_changes', label: 'No redesign, recolor, or repositioning', passed: true },
          ],
        },
        errors: [],
      },
    }));

    render(<CreateVideo providerStatus={mockProviderStatus} onJobCreated={vi.fn()} />);

    // Stage image & SKU
    fireEvent.click(screen.getByRole('button', { name: /Browse…/i }));
    await waitFor(() => {
      expect(screen.getByText(/mock\.png/i)).toBeDefined();
    });
    fireEvent.change(screen.getByLabelText(/SKU/i), { target: { value: 'TS-001' } });

    const generateBtn = screen.getByRole('button', { name: /Generate video/i });

    // Wait for prompt preview to load with failed quality
    await waitFor(() => {
      expect(screen.getByText(/Generation blocked — quality checks failed:/i)).toBeDefined();
      expect(screen.getAllByText(/Preserves original artwork and text/i).length).toBeGreaterThanOrEqual(2);
    });

    // Generate button MUST be disabled when quality check fails!
    expect(generateBtn.hasAttribute('disabled')).toBe(true);
  });

  it('Dropzone keyboard handler: Enter and Space trigger Browse', async () => {
    const { unmount } = render(<CreateVideo providerStatus={mockProviderStatus} onJobCreated={vi.fn()} />);

    let dropzone = screen.getByLabelText(/Upload mockup image dropzone/i);

    // Press Enter
    fireEvent.keyDown(dropzone, { key: 'Enter' });
    await waitFor(() => {
      expect(mockApi.images.pick).toHaveBeenCalledTimes(1);
    });
    unmount();

    // Re-render and test Space
    render(<CreateVideo providerStatus={mockProviderStatus} onJobCreated={vi.fn()} />);
    dropzone = screen.getByLabelText(/Upload mockup image dropzone/i);
    fireEvent.keyDown(dropzone, { key: ' ' });
    await waitFor(() => {
      expect(mockApi.images.pick).toHaveBeenCalledTimes(2);
    });
  });

  it('clientRequestIdRef: preserved after failed create, reset to new UUID after successful create', async () => {
    let shouldFail = true;
    mockJobCreate.mockImplementation(async (_input: CreateJobInput) => {
      if (shouldFail) {
        return {
          ok: false,
          error: { code: 'PROVIDER_ERROR', message: 'Temporary submission error' },
        };
      }
      return {
        ok: true,
        data: {
          job: {
            id: 'job-success',
            skuSnapshot: 'TS-001',
            idempotencyKey: _input.clientRequestId,
          } as unknown as JobView['job'],
          stateLabel: 'Queued',
          category: 'T-shirt',
          productName: null,
          sourceUrl: null,
          videoUrl: null,
          videoAssetId: null,
          elapsedMs: 0,
          progress: null,
          nextActions: [],
        },
      };
    });

    render(<CreateVideo providerStatus={mockProviderStatus} onJobCreated={vi.fn()} />);

    // Stage image and SKU
    fireEvent.click(screen.getByRole('button', { name: /Browse…/i }));
    await waitFor(() => expect(screen.getByText(/mock\.png/i)).toBeDefined());
    fireEvent.change(screen.getByLabelText(/SKU/i), { target: { value: 'TS-001' } });

    const generateBtn = screen.getByRole('button', { name: /Generate video/i });
    await waitFor(() => expect(generateBtn.hasAttribute('disabled')).toBe(false));

    // First attempt -> Fails
    fireEvent.click(generateBtn);
    await waitFor(() => {
      expect(mockJobCreate).toHaveBeenCalledTimes(1);
      expect(screen.getByText(/Temporary submission error/i)).toBeDefined();
    });

    const firstRequestId = mockJobCreate.mock.calls[0]?.[0]?.clientRequestId;
    expect(firstRequestId).toBeDefined();

    // Second attempt -> Fails again, verifies clientRequestId is KEPT IDENTICAL for safe retry
    fireEvent.click(generateBtn);
    await waitFor(() => {
      expect(mockJobCreate).toHaveBeenCalledTimes(2);
    });
    const secondRequestId = mockJobCreate.mock.calls[1]?.[0]?.clientRequestId;
    expect(secondRequestId).toBe(firstRequestId);

    // Third attempt -> Succeeds
    shouldFail = false;
    fireEvent.click(generateBtn);
    await waitFor(() => {
      expect(mockJobCreate).toHaveBeenCalledTimes(3);
    });

    // Next time Generate is invoked, clientRequestIdRef has been reset to a fresh UUID
    shouldFail = true;
    fireEvent.click(generateBtn);
    await waitFor(() => {
      expect(mockJobCreate).toHaveBeenCalledTimes(4);
    });
    const fourthRequestId = mockJobCreate.mock.calls[3]?.[0]?.clientRequestId;
    expect(fourthRequestId).not.toBe(firstRequestId);
  });

  it('Warns when prompt override was edited and template/category/SKU is changed', async () => {
    render(<CreateVideo providerStatus={mockProviderStatus} onJobCreated={vi.fn()} />);

    // Stage image and SKU
    fireEvent.click(screen.getByRole('button', { name: /Browse…/i }));
    await waitFor(() => expect(screen.getByText(/mock\.png/i)).toBeDefined());
    fireEvent.change(screen.getByLabelText(/SKU/i), { target: { value: 'TS-001' } });

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Edit prompt/i })).toBeDefined();
    });

    // Click "Edit prompt"
    fireEvent.click(screen.getByRole('button', { name: /Edit prompt/i }));
    expect(screen.getByLabelText(/Editable prompt text/i)).toBeDefined();

    // Stale warning should not be present initially
    expect(
      screen.queryByText(/The prompt override was edited for a different SKU, category, or template/i),
    ).toBeNull();

    // Now change the SKU to a different product
    fireEvent.change(screen.getByLabelText(/SKU/i), { target: { value: 'TS-999' } });

    // Warning should now be shown asking to reset
    await waitFor(() => {
      expect(
        screen.getByText(/The prompt override was edited for a different SKU, category, or template/i),
      ).toBeDefined();
    });

    // Click "Reset to template"
    const resetBtns = screen.getAllByRole('button', { name: /Reset to template/i });
    fireEvent.click(resetBtns[0]!);

    // Warning is dismissed and editor returned to preview mode
    await waitFor(() => {
      expect(
        screen.queryByText(/The prompt override was edited for a different SKU, category, or template/i),
      ).toBeNull();
    });
  });

  it('Apparel: one dropzone, Generate possible with one image, payload has no interiorArtworkToken', async () => {
    render(<CreateVideo providerStatus={mockProviderStatus} onJobCreated={vi.fn()} />);

    // Exactly one single dropzone
    expect(screen.getByLabelText(/Upload mockup image dropzone/i)).toBeDefined();
    expect(screen.queryByLabelText(/Upload front cover image dropzone/i)).toBeNull();
    expect(screen.queryByLabelText(/Upload interior artwork image dropzone/i)).toBeNull();

    // Stage image & enter SKU
    fireEvent.click(screen.getByRole('button', { name: /Browse…/i }));
    await waitFor(() => expect(screen.getByText(/mock\.png/i)).toBeDefined());
    fireEvent.change(screen.getByLabelText(/SKU/i), { target: { value: 'TS-001' } });

    const generateBtn = screen.getByRole('button', { name: /Generate video/i });
    await waitFor(() => expect(generateBtn.hasAttribute('disabled')).toBe(false));

    fireEvent.click(generateBtn);
    await waitFor(() => {
      expect(mockJobCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          sku: 'TS-001',
          sourceToken: 'staged_mock_token',
        }),
      );
    });

    const callPayload = mockJobCreate.mock.calls[0]?.[0];
    expect(callPayload?.interiorArtworkToken).toBeUndefined();
  });

  it('Calendar: two dropzones; Generate disabled until both staged; payload has both tokens', async () => {
    let pickCallCount = 0;
    mockApi.images.pick = vi.fn().mockImplementation(async () => {
      pickCallCount += 1;
      if (pickCallCount === 1) {
        return {
          ok: true,
          data: {
            token: 'token_front_cover_abc',
            fileName: 'front-cover.png',
            info: { mime: 'image/png', width: 1000, height: 1000, bytes: 50000 },
            previewUrl: 'data:image/png;base64,cover',
          },
        };
      }
      return {
        ok: true,
        data: {
          token: 'token_interior_art_xyz',
          fileName: 'interior-page.png',
          info: { mime: 'image/png', width: 1000, height: 1000, bytes: 60000 },
          previewUrl: 'data:image/png;base64,artwork',
        },
      };
    });

    render(<CreateVideo providerStatus={mockProviderStatus} onJobCreated={vi.fn()} />);

    // Switch category to Desk Calendar
    await waitFor(() => {
      expect(screen.getByLabelText(/Product Category/i)).toBeDefined();
    });
    fireEvent.change(screen.getByLabelText(/Product Category/i), { target: { value: 'desk-calendar' } });

    // Verify two labelled dropzones are displayed
    await waitFor(() => {
      expect(screen.getByLabelText(/Upload front cover image dropzone/i)).toBeDefined();
      expect(screen.getByLabelText(/Upload interior artwork image dropzone/i)).toBeDefined();
    });

    // Enter SKU
    fireEvent.change(screen.getByLabelText(/SKU/i), { target: { value: 'CAL-001' } });

    // Stage Front Cover only
    const frontDropzone = screen.getByLabelText(/Upload front cover image dropzone/i);
    fireEvent.click(frontDropzone);
    await waitFor(() => expect(screen.getByText(/front-cover\.png/i)).toBeDefined());

    // Generate must still be DISABLED because interior artwork is not staged!
    const generateBtn = screen.getByRole('button', { name: /Generate video/i });
    expect(generateBtn.hasAttribute('disabled')).toBe(true);

    // Stage Interior Artwork
    const artworkDropzone = screen.getByLabelText(/Upload interior artwork image dropzone/i);
    fireEvent.click(artworkDropzone);
    await waitFor(() => expect(screen.getByText(/interior-page\.png/i)).toBeDefined());

    // Now Generate should be enabled
    await waitFor(() => expect(generateBtn.hasAttribute('disabled')).toBe(false));

    fireEvent.click(generateBtn);
    await waitFor(() => {
      expect(mockJobCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          sku: 'CAL-001',
          sourceToken: 'token_front_cover_abc',
          interiorArtworkToken: 'token_interior_art_xyz',
          templateId: 'calendar-review',
        }),
      );
    });
  });

  it('Switching calendar → T-shirt with artwork staged: payload omits interiorArtworkToken', async () => {
    let pickCount = 0;
    mockApi.images.pick = vi.fn().mockImplementation(async () => {
      pickCount += 1;
      return {
        ok: true,
        data: {
          token: `token_${pickCount}`,
          fileName: `file_${pickCount}.png`,
          info: { mime: 'image/png', width: 1000, height: 1000, bytes: 50000 },
          previewUrl: `data:image/png;base64,${pickCount}`,
        },
      };
    });

    render(<CreateVideo providerStatus={mockProviderStatus} onJobCreated={vi.fn()} />);

    // Wait for categories to load
    await waitFor(() => {
      expect(screen.getByRole('option', { name: /Desk Calendar \(calendar\)/i })).toBeDefined();
    });

    // Switch to Calendar
    fireEvent.change(screen.getByLabelText(/Product Category/i), { target: { value: 'desk-calendar' } });
    await waitFor(() => {
      expect(screen.getByLabelText(/Upload front cover image dropzone/i)).toBeDefined();
    });

    fireEvent.change(screen.getByLabelText(/SKU/i), { target: { value: 'SW-001' } });

    // Stage both images
    fireEvent.click(screen.getByLabelText(/Upload front cover image dropzone/i));
    await waitFor(() => expect(screen.getByText(/file_1\.png/i)).toBeDefined());

    fireEvent.click(screen.getByLabelText(/Upload interior artwork image dropzone/i));
    await waitFor(() => expect(screen.getByText(/file_2\.png/i)).toBeDefined());

    // Now switch back to T-shirt (apparel)
    fireEvent.change(screen.getByLabelText(/Product Category/i), { target: { value: 't-shirt' } });

    // Single dropzone should be back: "Product Mockup" title exists, and Interior Artwork dropzone is gone
    await waitFor(() => {
      expect(screen.getByText('Product Mockup')).toBeDefined();
      expect(screen.queryByText('Interior Artwork')).toBeNull();
    });

    const generateBtn = screen.getByRole('button', { name: /Generate video/i });
    await waitFor(() => expect(generateBtn.hasAttribute('disabled')).toBe(false));

    fireEvent.click(generateBtn);
    await waitFor(() => {
      expect(mockJobCreate).toHaveBeenCalledTimes(1);
    });

    const payload = mockJobCreate.mock.calls[0]?.[0];
    expect(payload?.interiorArtworkToken).toBeUndefined();
  });

  it('Selecting calendar picks calendar-review; selecting T-shirt keeps/restores product-review; manual choice not overridden without category change', async () => {
    render(<CreateVideo providerStatus={mockProviderStatus} onJobCreated={vi.fn()} />);

    // 1. Initial selection is product-review@@v2 (default non-calendar)
    await waitFor(() => {
      const templateSelect = screen.getByLabelText(/Prompt Template/i) as HTMLSelectElement;
      expect(templateSelect.value).toBe('product-review@@v2');
    });

    // 2. Manual template choice without changing category
    fireEvent.change(screen.getByLabelText(/Prompt Template/i), {
      target: { value: 'product-review@@v1' },
    });
    const templateSelect = screen.getByLabelText(/Prompt Template/i) as HTMLSelectElement;
    expect(templateSelect.value).toBe('product-review@@v1');

    // Change SKU - manual template choice is NOT overridden
    fireEvent.change(screen.getByLabelText(/SKU/i), { target: { value: 'TS-888' } });
    expect(templateSelect.value).toBe('product-review@@v1');

    // 3. Select Calendar -> automatically selects calendar-review@@v1
    fireEvent.change(screen.getByLabelText(/Product Category/i), { target: { value: 'desk-calendar' } });
    await waitFor(() => {
      expect(templateSelect.value).toBe('calendar-review@@v1');
    });

    // 4. Select T-shirt -> restores previous non-calendar default (product-review@@v2)
    fireEvent.change(screen.getByLabelText(/Product Category/i), { target: { value: 't-shirt' } });
    await waitFor(() => {
      expect(templateSelect.value).toBe('product-review@@v2');
    });
  });

  it('Aspect warning shown when artwork aspect ratio differs by > 15%', async () => {
    let pickCount = 0;
    mockApi.images.pick = vi.fn().mockImplementation(async () => {
      pickCount += 1;
      if (pickCount === 1) {
        // Front cover: 1000x1000 (AR = 1.0)
        return {
          ok: true,
          data: {
            token: 'cover_square',
            fileName: 'cover-sq.png',
            info: { mime: 'image/png', width: 1000, height: 1000, bytes: 50000 },
            previewUrl: 'data:image/png;base64,sq',
          },
        };
      }
      // Artwork: 1000x750 (AR = 1.333, diff = 33.3% > 15%)
      return {
        ok: true,
        data: {
          token: 'art_diff',
          fileName: 'art-wide.png',
          info: { mime: 'image/png', width: 1000, height: 750, bytes: 50000 },
          previewUrl: 'data:image/png;base64,wide',
        },
      };
    });

    render(<CreateVideo providerStatus={mockProviderStatus} onJobCreated={vi.fn()} />);

    // Wait for categories to load
    await waitFor(() => {
      expect(screen.getByRole('option', { name: /Desk Calendar \(calendar\)/i })).toBeDefined();
    });

    // Switch to Calendar
    fireEvent.change(screen.getByLabelText(/Product Category/i), { target: { value: 'desk-calendar' } });
    await waitFor(() => {
      expect(screen.getByLabelText(/Upload front cover image dropzone/i)).toBeDefined();
    });

    // Stage cover and artwork
    fireEvent.click(screen.getByLabelText(/Upload front cover image dropzone/i));
    await waitFor(() => expect(screen.getByText(/cover-sq\.png/i)).toBeDefined());

    fireEvent.click(screen.getByLabelText(/Upload interior artwork image dropzone/i));
    await waitFor(() => expect(screen.getByText(/art-wide\.png/i)).toBeDefined());

    // Verify warning is displayed
    await waitFor(() => {
      expect(
        screen.getByText(/Artwork aspect ratio differs from front cover aspect ratio by more than 15%/i),
      ).toBeDefined();
    });

    // Verify warning is soft / non-blocking: Generate button can still become enabled
    fireEvent.change(screen.getByLabelText(/SKU/i), { target: { value: 'CAL-002' } });
    const generateBtn = screen.getByRole('button', { name: /Generate video/i });
    await waitFor(() => expect(generateBtn.hasAttribute('disabled')).toBe(false));
  });

  it('When calendar template is missing, displays clear error message and Generate stays disabled', async () => {
    // Template list with NO calendar-review template
    mockApi.prompts.listTemplates = vi.fn().mockResolvedValue({
      ok: true,
      data: [
        {
          id: 'product-review',
          version: 'v2',
          title: 'Product Review',
          isPlaceholder: false,
          source: 'builtin',
          isDefault: true,
          createdAt: '2026-11-20',
          note: null,
        },
      ],
    });

    render(<CreateVideo providerStatus={mockProviderStatus} onJobCreated={vi.fn()} />);

    // Wait for categories to load
    await waitFor(() => {
      expect(screen.getByRole('option', { name: /Desk Calendar \(calendar\)/i })).toBeDefined();
    });

    // Switch to Calendar
    fireEvent.change(screen.getByLabelText(/Product Category/i), { target: { value: 'desk-calendar' } });

    await waitFor(() => {
      expect(
        screen.getByText(/Calendar template \(calendar-review\) was not found/i),
      ).toBeDefined();
    });

    // Generate button must remain disabled
    const generateBtn = screen.getByRole('button', { name: /Generate video/i });
    expect(generateBtn.hasAttribute('disabled')).toBe(true);
  });

  describe('Concept Template Integration', () => {
    const conceptTemplateSummary = {
      id: 'tshirt-concepts',
      version: 'v1',
      title: 'T-Shirt Concepts',
      isPlaceholder: false,
      source: 'company' as const,
      isDefault: true,
      createdAt: '2026-11-20',
      note: null,
      conceptModes: [
        { id: 'flat-lay', label: 'Flat Lay', risk: 'low' as const, defaultWeight: 100, weight: 100, available: true },
        { id: 'ghost-mannequin', label: 'Ghost Mannequin', risk: 'low' as const, defaultWeight: 150, weight: 150, available: true },
      ],
    };

    const makeMockConcept = (seed: number, modeId = 'flat-lay') => {
      const plan = {
        libraryId: 'tshirt-concepts',
        libraryVersion: '1.0.0',
        seed,
        modeId,
        scriptId: 'standard',
        sceneId: 'bed-surface',
        castId: 'hands-only',
        lightingId: 'soft-daylight',
        moodId: 'moody',
        shotStructure: 'single' as const,
        forcedMode: modeId !== 'flat-lay',
      };
      return {
        summary: `Concept Summary for seed ${seed} (${modeId})`,
        labels: {
          mode: modeId === 'flat-lay' ? 'Flat Lay' : 'Ghost Mannequin',
          script: 'Standard Script',
          scene: 'Bed surface',
          cast: 'Hands only',
          lighting: 'Soft daylight',
          mood: 'Moody',
        },
        plan,
        checks: {
          passed: true,
          checks: [
            { id: 'library_matches' as const, label: 'Library matches', passed: true },
            { id: 'mode_available' as const, label: 'Mode available', passed: true },
          ],
        },
      };
    };

    beforeEach(() => {
      mockApi.prompts.listTemplates = vi.fn().mockResolvedValue({
        ok: true,
        data: [
          conceptTemplateSummary,
          {
            id: 'product-review',
            version: 'v2',
            title: 'Product Review',
            isPlaceholder: false,
            source: 'builtin',
            isDefault: false,
            createdAt: '2026-11-20',
            note: null,
          },
        ],
      });

      mockPromptPreview.mockImplementation(async (input) => {
        const seed = input.conceptSeed ?? 99999;
        const mode = input.conceptModeId ?? 'flat-lay';
        const concept = input.templateId === 'tshirt-concepts' ? makeMockConcept(seed, mode) : undefined;
        return {
          ok: true,
          data: {
            text: `Rendered prompt for ${input.sku} with template ${input.templateId}`,
            chars: 40,
            maxChars: 4000,
            templateId: input.templateId,
            templateVersion: input.templateVersion ?? 'v1',
            isPlaceholder: false,
            concept,
            quality: {
              passed: true,
              checks: [
                { rule: 'preserve_artwork', label: 'Preserves original artwork and text', passed: true },
              ],
            },
            errors: [],
          },
        };
      });
    });

    it('concept card shows summary and labels from mocked preview', async () => {
      render(<CreateVideo providerStatus={mockProviderStatus} onJobCreated={vi.fn()} />);

      // Stage mockup image
      await waitFor(() => expect(screen.getByLabelText(/Upload mockup image dropzone/i)).toBeDefined());
      fireEvent.click(screen.getByLabelText(/Upload mockup image dropzone/i));
      await waitFor(() => expect(screen.getByText(/mock\.png/i)).toBeDefined());

      // Set valid SKU
      fireEvent.change(screen.getByLabelText(/SKU/i), { target: { value: 'TS-001' } });

      // Verify concept card is rendered
      await waitFor(() => {
        expect(screen.getByText('Concept')).toBeDefined();
        expect(screen.getByText(/Concept Summary for seed/i)).toBeDefined();
      });

      // Verify labels
      expect(screen.getByText('Bed surface')).toBeDefined();
      expect(screen.getByText('Hands only')).toBeDefined();
      expect(screen.getByText('Soft daylight')).toBeDefined();
      expect(screen.getByText('Moody')).toBeDefined();
    });

    it('shows the shots label and A -> B scenes on the concept card', async () => {
      mockPromptPreview.mockImplementation(async (input) => ({ ok: true, data: { text: 'Rendered', chars: 8, maxChars: 4000, templateId: input.templateId, templateVersion: 'v1', isPlaceholder: false, concept: { summary: 'Multi concept', labels: { mode: 'Flat Lay', script: 'Multi', scene: 'Bedroom', extraScenes: ['Patio'], shots: '3 shots', cast: 'Hands only', lighting: 'Soft daylight', mood: 'Moody' }, plan: { libraryId: 'tshirt-concepts', libraryVersion: 'v1', seed: 1, modeId: 'flat-lay', scriptId: 'multi', sceneId: 'bedroom', castId: 'hands-only', lightingId: 'soft-daylight', moodId: 'moody', shotStructure: 'three-shot', forcedMode: false }, checks: { passed: true, checks: [] } }, quality: { passed: true, checks: [] }, errors: [] } }));
      render(<CreateVideo providerStatus={mockProviderStatus} onJobCreated={vi.fn()} />);
      await waitFor(() => expect(screen.getByLabelText(/Upload mockup image dropzone/i)).toBeDefined());
      fireEvent.click(screen.getByLabelText(/Upload mockup image dropzone/i));
      fireEvent.change(screen.getByLabelText(/SKU/i), { target: { value: 'TS-003' } });
      await waitFor(() => expect(screen.getByText('3 shots')).toBeDefined());
      expect(screen.getByText('Bedroom → Patio')).toBeDefined();
    });

    it('New concept calls preview again with a different conceptSeed; typing SKU keeps same seed', async () => {
      render(<CreateVideo providerStatus={mockProviderStatus} onJobCreated={vi.fn()} />);

      await waitFor(() => expect(screen.getByLabelText(/Upload mockup image dropzone/i)).toBeDefined());
      fireEvent.click(screen.getByLabelText(/Upload mockup image dropzone/i));
      await waitFor(() => expect(screen.getByText(/mock\.png/i)).toBeDefined());

      fireEvent.change(screen.getByLabelText(/SKU/i), { target: { value: 'TS-001' } });

      await waitFor(() => {
        expect(mockPromptPreview).toHaveBeenCalled();
      });

      const initialCalls = mockPromptPreview.mock.calls.filter(
        (c) => c[0].templateId === 'tshirt-concepts',
      );
      const firstSeed = initialCalls[initialCalls.length - 1]![0].conceptSeed;
      expect(firstSeed).toBeDefined();

      // Typing in SKU should preserve the seed
      fireEvent.change(screen.getByLabelText(/SKU/i), { target: { value: 'TS-002' } });

      await waitFor(() => {
        const skuCalls = mockPromptPreview.mock.calls.filter(
          (c) => c[0].templateId === 'tshirt-concepts' && c[0].sku === 'TS-002',
        );
        expect(skuCalls.length).toBeGreaterThan(0);
        expect(skuCalls[skuCalls.length - 1]![0].conceptSeed).toBe(firstSeed);
      });

      // Clicking "New concept" should generate a new seed
      const newConceptBtn = screen.getByRole('button', { name: /New concept/i });
      fireEvent.click(newConceptBtn);

      await waitFor(() => {
        const afterNewCalls = mockPromptPreview.mock.calls.filter(
          (c) => c[0].templateId === 'tshirt-concepts',
        );
        const latestSeed = afterNewCalls[afterNewCalls.length - 1]![0].conceptSeed;
        expect(latestSeed).toBeDefined();
        expect(latestSeed).not.toBe(firstSeed);
      });
    });

    it('create payload carries conceptPlan equal to preview plan, also after editing prompt', async () => {
      render(<CreateVideo providerStatus={mockProviderStatus} onJobCreated={vi.fn()} />);

      await waitFor(() => expect(screen.getByLabelText(/Upload mockup image dropzone/i)).toBeDefined());
      fireEvent.click(screen.getByLabelText(/Upload mockup image dropzone/i));
      await waitFor(() => expect(screen.getByText(/mock\.png/i)).toBeDefined());

      fireEvent.change(screen.getByLabelText(/SKU/i), { target: { value: 'TS-001' } });

      await waitFor(() => {
        expect(screen.getByText(/Concept Summary for seed/i)).toBeDefined();
      });

      // Edit prompt text
      fireEvent.click(screen.getByRole('button', { name: /Edit prompt/i }));
      const promptTextarea = screen.getByDisplayValue(/Rendered prompt for TS-001/i);
      fireEvent.change(promptTextarea, { target: { value: 'Custom employee edited concept prompt' } });

      // Notice should appear indicating concept is kept for tracking
      expect(screen.getByText(/Edited text — the concept is kept for tracking/i)).toBeDefined();

      // Click Generate
      const generateBtn = screen.getByRole('button', { name: /Generate video/i });
      fireEvent.click(generateBtn);

      await waitFor(() => {
        expect(mockJobCreate).toHaveBeenCalled();
      });

      const payload = mockJobCreate.mock.calls[0]![0];
      expect(payload.templateId).toBe('tshirt-concepts');
      expect(payload.promptOverride).toBe('Custom employee edited concept prompt');
      expect(payload.conceptSeed).toBeDefined();
      expect(payload.conceptPlan).toBeDefined();
      expect(payload.conceptPlan?.libraryId).toBe('tshirt-concepts');
      expect(payload.conceptPlan?.modeId).toBe('flat-lay');
    });

    it('a failed create keeps the seed; a successful one changes it', async () => {
      render(<CreateVideo providerStatus={mockProviderStatus} onJobCreated={vi.fn()} />);

      await waitFor(() => expect(screen.getByLabelText(/Upload mockup image dropzone/i)).toBeDefined());
      fireEvent.click(screen.getByLabelText(/Upload mockup image dropzone/i));
      await waitFor(() => expect(screen.getByText(/mock\.png/i)).toBeDefined());

      fireEvent.change(screen.getByLabelText(/SKU/i), { target: { value: 'TS-001' } });

      await waitFor(() => {
        expect(screen.getByText(/Concept Summary for seed/i)).toBeDefined();
      });

      // First create: FAIL
      mockJobCreate.mockResolvedValueOnce({
        ok: false,
        error: { code: 'INTERNAL', message: 'Failed to create job' },
      });

      const generateBtn = screen.getByRole('button', { name: /Generate video/i });
      fireEvent.click(generateBtn);

      await waitFor(() => {
        expect(mockJobCreate).toHaveBeenCalledTimes(1);
      });
      const firstFailedSeed = mockJobCreate.mock.calls[0]![0].conceptSeed;

      // Second create: SUCCEED
      fireEvent.click(generateBtn);

      await waitFor(() => {
        expect(mockJobCreate).toHaveBeenCalledTimes(2);
      });
      const secondCallSeed = mockJobCreate.mock.calls[1]![0].conceptSeed;
      // Failed create kept the same seed
      expect(secondCallSeed).toBe(firstFailedSeed);

      // After success, a subsequent create (or preview) draws a new seed
      await waitFor(() => {
        const calls = mockPromptPreview.mock.calls.filter((c) => c[0].templateId === 'tshirt-concepts');
        const latestSeed = calls[calls.length - 1]![0].conceptSeed;
        expect(latestSeed).not.toBe(firstFailedSeed);
      });
    });

    it('Mode select appears only for admins, and its value is sent as conceptModeId', async () => {
      // 1. Non-admin render
      const { unmount } = render(
        <CreateVideo isAdmin={false} providerStatus={mockProviderStatus} onJobCreated={vi.fn()} />,
      );

      await waitFor(() => expect(screen.getByLabelText(/Upload mockup image dropzone/i)).toBeDefined());
      fireEvent.click(screen.getByLabelText(/Upload mockup image dropzone/i));
      await waitFor(() => expect(screen.getByText(/mock\.png/i)).toBeDefined());
      fireEvent.change(screen.getByLabelText(/SKU/i), { target: { value: 'TS-001' } });

      await waitFor(() => {
        expect(screen.getByText('Concept')).toBeDefined();
      });

      // Mode select should NOT be present for non-admins
      expect(screen.queryByLabelText(/^Mode$/i)).toBeNull();

      unmount();

      // 2. Admin render
      render(<CreateVideo isAdmin={true} providerStatus={mockProviderStatus} onJobCreated={vi.fn()} />);

      await waitFor(() => expect(screen.getByLabelText(/Upload mockup image dropzone/i)).toBeDefined());
      fireEvent.click(screen.getByLabelText(/Upload mockup image dropzone/i));
      await waitFor(() => expect(screen.getByText(/mock\.png/i)).toBeDefined());
      fireEvent.change(screen.getByLabelText(/SKU/i), { target: { value: 'TS-001' } });

      await waitFor(() => {
        expect(screen.getByText('Concept')).toBeDefined();
      });

      // Mode select IS present for admins
      const modeSelect = screen.getByLabelText(/^Mode$/i);
      expect(modeSelect).toBeDefined();

      // Change Mode select to "ghost-mannequin"
      fireEvent.change(modeSelect, { target: { value: 'ghost-mannequin' } });

      await waitFor(() => {
        const calls = mockPromptPreview.mock.calls.filter(
          (c) => c[0].templateId === 'tshirt-concepts' && c[0].conceptModeId === 'ghost-mannequin',
        );
        expect(calls.length).toBeGreaterThan(0);
      });
    });

    it('Non-concept templates send no concept fields', async () => {
      render(<CreateVideo providerStatus={mockProviderStatus} onJobCreated={vi.fn()} />);

      await waitFor(() => {
        expect(screen.getByRole('option', { name: /T-shirt \(apparel\)/i })).toBeDefined();
      });

      await waitFor(() => expect(screen.getByLabelText(/Upload mockup image dropzone/i)).toBeDefined());
      fireEvent.click(screen.getByLabelText(/Upload mockup image dropzone/i));
      await waitFor(() => expect(screen.getByText(/mock\.png/i)).toBeDefined());

      // Select non-concept template (product-review)
      fireEvent.change(screen.getByLabelText(/Prompt Template/i), { target: { value: 'product-review@@v2' } });
      fireEvent.change(screen.getByLabelText(/SKU/i), { target: { value: 'TS-001' } });

      await waitFor(() => {
        expect(screen.queryByText('Concept')).toBeNull();
      });

      const generateBtn = screen.getByRole('button', { name: /Generate video/i });
      await waitFor(() => expect(generateBtn.hasAttribute('disabled')).toBe(false));
      fireEvent.click(generateBtn);

      await waitFor(() => {
        expect(mockJobCreate).toHaveBeenCalled();
      });

      const payload = mockJobCreate.mock.calls[0]![0];
      expect(payload.templateId).toBe('product-review');
      expect(payload.conceptSeed).toBeUndefined();
      expect(payload.conceptPlan).toBeUndefined();
      expect(payload.conceptModeId).toBeUndefined();
    });
  });

  it("simple mode prefills a read-only SKU and hides the category, template and prompt preview cards", async () => {
    mockApi.jobs.nextSku = vi.fn().mockResolvedValue({ ok: true, data: { sku: '20261130-007' } });
    render(<CreateVideo isAdmin={false} providerStatus={mockProviderStatus} onJobCreated={vi.fn()} />);
    const sku = await screen.findByLabelText(/SKU/i);
    expect((sku as HTMLInputElement).value).toBe('20261130-007');
    expect((sku as HTMLInputElement).readOnly).toBe(true);
    expect(screen.queryByLabelText(/Product Category/i)).toBeNull();
    expect(screen.queryByLabelText(/Prompt Template/i)).toBeNull();
    expect(screen.queryByRole('region', { name: /Prompt text preview/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Edit prompt/i })).toBeNull();
  });

  it('simple mode shows one generic blocked line and disables Generate when the preview reports a failing check, without printing any check name', async () => {
    mockApi.prompts.listTemplates = vi.fn().mockResolvedValue({ ok: true, data: [{ id: 'tshirt-concepts', version: 'v1', title: 'Concepts', isPlaceholder: false, source: 'builtin', isDefault: true, createdAt: null, note: null, conceptModes: [] }] });
    mockApi.jobs.nextSku = vi.fn().mockResolvedValue({ ok: true, data: { sku: '20261130-008' } });
    mockPromptPreview.mockResolvedValue({ ok: true, data: {
      text: '', chars: 123, maxChars: 10, templateId: 'tshirt-concepts', templateVersion: 'v1', isPlaceholder: false,
      quality: { passed: false, checks: [{ rule: 'preserve_artwork', label: 'Secret check label', passed: false }] },
      errors: ['Secret validation error'],
    }});
    render(<CreateVideo isAdmin={false} providerStatus={mockProviderStatus} onJobCreated={vi.fn()} />);
    await waitFor(() => expect(screen.getByText(/This video cannot be generated/i)).toBeDefined());
    const body = document.body.textContent ?? '';
    expect(body).toContain('This video cannot be generated');
    expect(body).not.toContain('preserve_artwork');
    expect(body).not.toContain('Secret check label');
    expect(body).not.toContain('Secret validation error');
    expect((screen.getByRole('button', { name: /Generate video/i }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('simple mode creates the job without a promptOverride and refills the SKU afterwards', async () => {
    mockApi.prompts.listTemplates = vi.fn().mockResolvedValue({ ok: true, data: [{ id: 'tshirt-concepts', version: 'v1', title: 'Concepts', isPlaceholder: false, source: 'builtin', isDefault: true, createdAt: null, note: null, conceptModes: [] }] });
    const nextSku = vi.fn()
      .mockResolvedValueOnce({ ok: true, data: { sku: '20261130-009' } })
      .mockResolvedValueOnce({ ok: true, data: { sku: '20261130-010' } });
    mockApi.jobs.nextSku = nextSku;
    render(<CreateVideo isAdmin={false} providerStatus={mockProviderStatus} onJobCreated={vi.fn()} />);
    await waitFor(() => expect(screen.getByDisplayValue('20261130-009')).toBeDefined());
    fireEvent.click(screen.getByLabelText(/Upload mockup image dropzone/i));
    await waitFor(() => expect(screen.getByText(/mock\.png/i)).toBeDefined());
    await waitFor(() => expect((screen.getByRole('button', { name: /Generate video/i }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: /Generate video/i }));
    await waitFor(() => expect(mockJobCreate).toHaveBeenCalled());
    expect(mockJobCreate.mock.calls[0]![0].promptOverride).toBeUndefined();
    await waitFor(() => expect(nextSku).toHaveBeenCalledTimes(2));
    expect((screen.getByLabelText(/SKU/i) as HTMLInputElement).value).toBe('20261130-010');
  });

  it('admin mode still shows the category select, template select, prompt textarea and Edit Prompt button', async () => {
    render(<CreateVideo isAdmin={true} providerStatus={mockProviderStatus} onJobCreated={vi.fn()} />);
    expect(await screen.findByLabelText(/Product Category/i)).toBeDefined();
    expect(screen.getByLabelText(/Prompt Template/i)).toBeDefined();
    fireEvent.click(screen.getByLabelText(/Upload mockup image dropzone/i));
    await waitFor(() => expect(screen.getByText(/mock\.png/i)).toBeDefined());
    await waitFor(() => expect(screen.getByRole('button', { name: /Edit prompt/i })).toBeDefined());
    fireEvent.click(screen.getByRole('button', { name: /Edit prompt/i }));
    expect(screen.getByLabelText(/Editable prompt text/i)).toBeDefined();
  });

  it('with a video already being made, Generate stays enabled so the next one can be queued', async () => {
    const busyStatus: ProviderStatus = {
      ...mockProviderStatus,
      mode: 'bridge',
      state: 'busy',
    };
    render(<CreateVideo providerStatus={busyStatus} onJobCreated={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: /Browse…/i }));
    await waitFor(() => expect(screen.getByText(/mock\.png/i)).toBeDefined());
    fireEvent.change(screen.getByLabelText(/SKU/i), { target: { value: 'TS-BUSY-2' } });

    const generateBtn = screen.getByRole('button', { name: /Generate video/i }) as HTMLButtonElement;
    await waitFor(() => expect(generateBtn.disabled).toBe(false));

    fireEvent.click(generateBtn);
    await waitFor(() => expect(mockJobCreate).toHaveBeenCalledTimes(1));
  });

  it('shows a queue notice rather than the not-ready warning while busy', async () => {
    const busyStatus: ProviderStatus = {
      ...mockProviderStatus,
      mode: 'bridge',
      state: 'busy',
    };
    render(<CreateVideo providerStatus={busyStatus} onJobCreated={vi.fn()} />);
    await screen.findByLabelText(/SKU/i);

    expect(screen.queryByText(/Provider is not ready/i)).toBeNull();
    const notice = screen.getByText(/A video is currently being made/i);
    expect(notice.textContent).toMatch(/Queue/i);
    expect(notice.className).toContain('info-text');
    expect(notice.closest('.card')?.getAttribute('style') ?? '').not.toContain('warning');
  });

  const configureSimpleConcepts = (includeGiftwrap = true, includeBlanket = false) => {
    mockApi.catalog.listCategories = vi.fn().mockResolvedValue({ ok: true, data: [
      { id: 't-shirt', label: 'T-shirt', promptGroup: 'apparel' },
      { id: 'wrapping-paper', label: 'Wrapping Paper', promptGroup: 'gift-wrap' },
      { id: 'blanket', label: 'Blanket (fleece)', promptGroup: 'blanket-fleece' },
      { id: 'woven-blanket', label: 'Blanket (woven)', promptGroup: 'blanket-woven' },
    ] });
    const templates = [{ id: 'tshirt-concepts', version: 'v1', title: 'T-shirt concepts', isPlaceholder: true, source: 'builtin' as const, isDefault: true, createdAt: null, note: null, conceptModes: [] as never[] }, ...(includeGiftwrap ? [{ id: 'giftwrap-concepts', version: 'v1', title: 'Wrapping paper concepts', isPlaceholder: true, source: 'builtin' as const, isDefault: true, createdAt: null, note: null, conceptModes: [] as never[] }] : []), ...(includeBlanket ? [{ id: 'blanket-concepts', version: 'v1', title: 'Blanket concepts', isPlaceholder: true, source: 'builtin' as const, isDefault: true, createdAt: null, note: null, conceptModes: [] as never[] }] : [])];
    mockApi.prompts.listTemplates = vi.fn().mockResolvedValue({ ok: true, data: templates });
    setApiOverride(mockApi);
  };

  it('simple mode defaults to T-shirt with the T-shirt concept template', async () => {
    configureSimpleConcepts();
    render(<CreateVideo isAdmin={false} providerStatus={mockProviderStatus} onJobCreated={vi.fn()} />);
    await waitFor(() => expect(mockPromptPreview).toHaveBeenCalled());
    expect(mockPromptPreview.mock.calls[0]?.[0]).toEqual(expect.objectContaining({ categoryId: 't-shirt', templateId: 'tshirt-concepts' }));
  });

  it('simple mode toggle to wrapping paper creates the job with wrapping-paper and giftwrap-concepts', async () => {
    configureSimpleConcepts();
    render(<CreateVideo isAdmin={false} providerStatus={mockProviderStatus} onJobCreated={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('simple-product-toggle')).toBeDefined());
    fireEvent.click(screen.getByRole('button', { name: 'Wrapping paper' }));
    fireEvent.click(screen.getByRole('button', { name: /Browse/i }));
    fireEvent.change(screen.getByLabelText(/SKU/i), { target: { value: 'GW-001' } });
    await waitFor(() => expect((screen.getByRole('button', { name: /Generate video/i }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: /Generate video/i }));
    await waitFor(() => expect(mockJobCreate).toHaveBeenCalled());
    expect(mockJobCreate.mock.calls.at(-1)?.[0]).toEqual(expect.objectContaining({ categoryId: 'wrapping-paper', templateId: 'giftwrap-concepts' }));
    expect(mockPromptPreview.mock.calls.at(-1)?.[0]).toEqual(expect.objectContaining({ categoryId: 'wrapping-paper', templateId: 'giftwrap-concepts' }));
  });

  it('simple mode toggle to blanket creates the job with blanket and blanket-concepts', async () => {
    configureSimpleConcepts(true, true);
    render(<CreateVideo isAdmin={false} providerStatus={mockProviderStatus} onJobCreated={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('simple-product-toggle')).toBeDefined());
    expect(within(screen.getByTestId('simple-product-toggle')).getAllByRole('button').map((b) => b.textContent)).toEqual(['T-shirt', 'Wrapping paper', 'Blanket']);
    fireEvent.click(screen.getByRole('button', { name: 'Blanket' }));
    fireEvent.click(screen.getByRole('button', { name: /Browse/i }));
    fireEvent.change(screen.getByLabelText(/SKU/i), { target: { value: 'BK-001' } });
    await waitFor(() => expect((screen.getByRole('button', { name: /Generate video/i }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: /Generate video/i }));
    await waitFor(() => expect(mockJobCreate).toHaveBeenCalled());
    expect(mockJobCreate.mock.calls.at(-1)?.[0]).toEqual(expect.objectContaining({ categoryId: 'blanket', templateId: 'blanket-concepts' }));
    expect(mockPromptPreview.mock.calls.at(-1)?.[0]).toEqual(expect.objectContaining({ categoryId: 'blanket', templateId: 'blanket-concepts' }));
  });

  it('simple mode blanket defaults to fleece', async () => {
    configureSimpleConcepts(true, true);
    render(<CreateVideo isAdmin={false} providerStatus={mockProviderStatus} onJobCreated={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('simple-product-toggle')).toBeDefined());
    expect(screen.queryByTestId('simple-variant-toggle')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Blanket' }));
    const variants = await screen.findByTestId('simple-variant-toggle');
    expect(within(variants).getAllByRole('button').map((b) => b.textContent)).toEqual(['Fleece', 'Woven']);
    expect(within(variants).getByRole('button', { name: 'Fleece' }).getAttribute('aria-pressed')).toBe('true');
    await waitFor(() => expect(mockPromptPreview.mock.calls.at(-1)?.[0]).toEqual(expect.objectContaining({ categoryId: 'blanket', templateId: 'blanket-concepts' })));
  });

  it('simple mode variant toggle to woven creates the job with woven-blanket and blanket-concepts', async () => {
    configureSimpleConcepts(true, true);
    render(<CreateVideo isAdmin={false} providerStatus={mockProviderStatus} onJobCreated={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('simple-product-toggle')).toBeDefined());
    fireEvent.click(screen.getByRole('button', { name: 'Blanket' }));
    expect(screen.getByTestId('simple-selected-product').textContent).toBe('Making a video for: Blanket · Fleece');
    fireEvent.click(await screen.findByRole('button', { name: 'Woven' }));
    expect(screen.getByTestId('simple-selected-product').textContent).toBe('Making a video for: Blanket · Woven');
    expect(screen.getByRole('group', { name: 'Blanket material' })).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: /Browse/i }));
    fireEvent.change(screen.getByLabelText(/SKU/i), { target: { value: 'BK-002' } });
    await waitFor(() => expect((screen.getByRole('button', { name: /Generate video/i }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: /Generate video/i }));
    await waitFor(() => expect(mockJobCreate).toHaveBeenCalled());
    expect(mockJobCreate.mock.calls.at(-1)?.[0]).toEqual(expect.objectContaining({ categoryId: 'woven-blanket', templateId: 'blanket-concepts' }));
    expect(mockPromptPreview.mock.calls.at(-1)?.[0]).toEqual(expect.objectContaining({ categoryId: 'woven-blanket', templateId: 'blanket-concepts' }));
    // Leaving Blanket and coming back starts again on fleece.
    fireEvent.click(screen.getByRole('button', { name: 'T-shirt' }));
    expect(screen.getByTestId('simple-selected-product').textContent).toBe('Making a video for: T-shirt');
    expect(screen.queryByTestId('simple-variant-toggle')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Blanket' }));
    expect(within(await screen.findByTestId('simple-variant-toggle')).getByRole('button', { name: 'Fleece' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('simple mode shows no Blanket choice when the blanket template is not listed', async () => {
    configureSimpleConcepts(true, false);
    render(<CreateVideo isAdmin={false} providerStatus={mockProviderStatus} onJobCreated={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('simple-product-toggle')).toBeDefined());
    expect(within(screen.getByTestId('simple-product-toggle')).queryByRole('button', { name: 'Blanket' })).toBeNull();
  });

  it('simple mode hides the product toggle when the giftwrap template is not listed', async () => {
    configureSimpleConcepts(false);
    render(<CreateVideo isAdmin={false} providerStatus={mockProviderStatus} onJobCreated={vi.fn()} />);
    await waitFor(() => expect(screen.queryByTestId('simple-product-toggle')).toBeNull());
    expect(screen.getByLabelText(/Upload mockup image dropzone/i)).toBeDefined();
  });
});
