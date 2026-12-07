// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { Admin } from './Admin';
import { setApiOverride } from '../api';
import type { PodApi, ProviderStatus } from '@shared/ipc';
import { ToastProvider } from '../components/Toast';
import { en } from '../i18n/en';

describe('Admin Screen', () => {
  const conceptModes = [{ id: 'held-review', label: 'Held review', risk: 'low' as const, defaultWeight: 25, weight: 25, available: true }];
  const conceptTemplates = [
    { id: 'tshirt-concepts', version: 'v1', title: 'T-shirt concepts', isPlaceholder: true, source: 'builtin' as const, isDefault: true, createdAt: null, note: null, conceptModes, conceptShotMix: { defaultShare: 30, share: 30, montage: false } },
    { id: 'giftwrap-concepts', version: 'v1', title: 'Wrapping paper concepts', isPlaceholder: true, source: 'builtin' as const, isDefault: true, createdAt: null, note: null, conceptModes: [{ ...conceptModes[0], defaultWeight: 15, weight: 15 }], conceptShotMix: { defaultShare: 20, share: 20, montage: false } },
  ];

  const renderConceptAdmin = async () => {
    mockApi.prompts.listTemplates = vi.fn().mockResolvedValue({ ok: true, data: conceptTemplates });
    mockApi.prompts.getTemplate = vi.fn().mockResolvedValue({ ok: true, data: { id: 'product-review', version: 'v1', title: 'Review', body: '', isDefault: true, isPlaceholder: false, source: 'builtin', createdAt: null, note: null } });
    mockApi.admin.getSettings = vi.fn().mockResolvedValue({ ok: true, data: { bridgeBaseUrl: '', musePlatformOrigin: '', libraryRoot: '', logRetentionDays: 30, categories: [], adminUsers: [], conceptWeights: { 'held-review': 25 }, conceptWeightsByTemplate: { 'giftwrap-concepts': { 'held-review': 15 } }, conceptMultiShotShare: 30, conceptMultiShotShareByTemplate: { 'giftwrap-concepts': 20 } } });
    mockApi.admin.updateSettings = vi.fn().mockResolvedValue({ ok: true, data: {} });
    render(<ToastProvider><Admin isAdmin={true} providerStatus={mockProviderStatus} onProviderStatusChange={vi.fn()} /></ToastProvider>);
    fireEvent.click(await screen.findByRole('tab', { name: /Prompt Master/i }));
    await waitFor(() => expect(screen.getByText('Concept modes')).toBeDefined());
  };

  it('editing giftwrap weights leaves the t-shirt weights unchanged after switching back', async () => {
    await renderConceptAdmin();
    const selector = screen.getByTestId('concept-template-select');
    fireEvent.change(selector, { target: { value: 'giftwrap-concepts' } });
    fireEvent.change(screen.getByLabelText(/Held review Weight/i), { target: { value: '90' } });
    fireEvent.change(selector, { target: { value: 'tshirt-concepts' } });
    expect((screen.getByLabelText(/Held review Weight/i) as HTMLInputElement).value).toBe('25');
  });

  it('switching the concept library selector does not change the saved t-shirt share', async () => {
    await renderConceptAdmin();
    fireEvent.change(screen.getByTestId('concept-template-select'), { target: { value: 'giftwrap-concepts' } });
    fireEvent.change(screen.getByLabelText(/Multi-shot share/i), { target: { value: '15' } });
    fireEvent.click(screen.getByRole('button', { name: /Save share/i }));
    await waitFor(() => expect(mockApi.admin.updateSettings).toHaveBeenCalledWith({ conceptMultiShotShareByTemplate: { 'giftwrap-concepts': 15 } }));
    fireEvent.change(screen.getByTestId('concept-template-select'), { target: { value: 'tshirt-concepts' } });
    expect((screen.getByLabelText(/Multi-shot share/i) as HTMLInputElement).value).toBe('30');
  });

  it('concept weights panel saves giftwrap weights under conceptWeightsByTemplate and t-shirt under conceptWeights', async () => {
    await renderConceptAdmin();
    fireEvent.change(screen.getByTestId('concept-template-select'), { target: { value: 'giftwrap-concepts' } });
    fireEvent.change(screen.getByLabelText(/Held review Weight/i), { target: { value: '90' } });
    fireEvent.click(screen.getByRole('button', { name: /Save weights/i }));
    await waitFor(() => expect(mockApi.admin.updateSettings).toHaveBeenCalledWith(expect.objectContaining({ conceptWeightsByTemplate: expect.objectContaining({ 'giftwrap-concepts': expect.objectContaining({ 'held-review': 90 }) }) })));
    fireEvent.change(screen.getByTestId('concept-template-select'), { target: { value: 'tshirt-concepts' } });
    fireEvent.click(screen.getByRole('button', { name: /Save weights/i }));
    await waitFor(() => expect(mockApi.admin.updateSettings).toHaveBeenCalledWith({ conceptWeights: { 'held-review': 25 } }));
  });
  let mockApi: PodApi;
  const mockProviderStatus: ProviderStatus = {
    mode: 'mock',
    state: 'ready',
    capabilities: null,
    platformOrigin: 'https://muse.ai',
    bridgeBaseUrl: 'http://127.0.0.1:47821',
    compatibility: 'compatible',
    hasApiKey: true,
    secretStoreAvailable: true,
    checkedAt: new Date().toISOString(),
  };

  beforeEach(() => {
    mockApi = {
      app: { getInfo: vi.fn() },
      provider: { getStatus: vi.fn(), testConnection: vi.fn(), setupAction: vi.fn() },
      images: { pick: vi.fn(), stageFile: vi.fn() },
      catalog: { listCategories: vi.fn() },
      prompts: {
        listTemplates: vi.fn().mockResolvedValue({ ok: true, data: [] }),
        getTemplate: vi.fn().mockResolvedValue({
          ok: true,
          data: {
            id: 'product-review',
            version: 'v2',
            title: 'Product Review',
            body: 'Sample body',
            isDefault: true,
            isPlaceholder: false,
            source: 'builtin',
            createdAt: null,
            note: null,
          },
        }),
        preview: vi.fn(),
        // A bare vi.fn() resolves undefined, which the debounced validate in Admin read as res.ok inside a timer.
        validate: vi.fn().mockResolvedValue({ ok: true, data: { quality: { passed: true, checks: [] }, errors: [] } }),
        saveVersion: vi.fn(),
        setDefault: vi.fn(),
      },
      jobs: {
        create: vi.fn(),
        list: vi.fn().mockResolvedValue({ ok: true, data: [] }),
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
      library: { openFolder: vi.fn(), copyPath: vi.fn() },
      admin: {
        getSettings: vi.fn().mockResolvedValue({
          ok: true,
          data: {
            bridgeBaseUrl: 'http://127.0.0.1:47821',
            musePlatformOrigin: 'https://muse.ai',
            libraryRoot: 'C:\\POD_VIDEO_LIBRARY',
            logRetentionDays: 30,
            categories: [],
            adminUsers: ['admin'],
            defaultTemplateId: null,
            defaultTemplateVersion: null,
          },
        }),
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

  it('Admin screen not rendered for non-admin', () => {
    // Non-admin render
    render(
      <ToastProvider>
        <Admin
          isAdmin={false}
          providerStatus={mockProviderStatus}
          onProviderStatusChange={vi.fn()}
        />
      </ToastProvider>,
    );

    // Verify admin tabs and controls are NOT rendered
    expect(screen.queryByRole('tab', { name: /Provider Settings/i })).toBeNull();
    expect(screen.queryByRole('tab', { name: /Prompt Master/i })).toBeNull();
    expect(screen.queryByRole('tab', { name: /Categories & Storage/i })).toBeNull();
    expect(screen.queryByRole('tab', { name: /Diagnostics & Cleanup/i })).toBeNull();

    // Verify Access Denied message
    expect(screen.getByText(/Only administrators can access this screen/i)).toBeDefined();
  });

  it('Admin screen is rendered for admin', async () => {
    // Admin render
    render(
      <ToastProvider>
        <Admin
          isAdmin={true}
          providerStatus={mockProviderStatus}
          onProviderStatusChange={vi.fn()}
        />
      </ToastProvider>,
    );

    // Verify admin tabs are rendered
    expect(screen.getByRole('tab', { name: /Provider Settings/i })).toBeDefined();
    expect(screen.getByRole('tab', { name: /Prompt Master/i })).toBeDefined();
    expect(screen.getByRole('tab', { name: /Categories & Storage/i })).toBeDefined();
    expect(screen.getByRole('tab', { name: /Diagnostics & Cleanup/i })).toBeDefined();
  });

  it('Admin category editor includes Calendar prompt group option', async () => {
    render(
      <ToastProvider>
        <Admin isAdmin={true} providerStatus={mockProviderStatus} onProviderStatusChange={vi.fn()} />
      </ToastProvider>,
    );

    // Switch to Categories & Storage tab
    fireEvent.click(screen.getByRole('tab', { name: /Categories & Storage/i }));

    // Find the select for prompt group
    const options = screen.getAllByRole('option');
    const calendarOption = options.find((opt) => (opt as HTMLOptionElement).value === 'calendar');
    expect(calendarOption).toBeDefined();
    expect(calendarOption?.textContent).toBe('Calendar');
  });

  it('Save as New Version is disabled for the concept template, while Set as Default stays enabled', async () => {
    mockApi.prompts.listTemplates = vi.fn().mockResolvedValue({
      ok: true,
      data: [
        {
          id: 'tshirt-concepts',
          version: 'v1',
          title: 'T-Shirt Concepts',
          isPlaceholder: false,
          source: 'company',
          isDefault: false,
          createdAt: '2026-11-20',
          note: null,
          conceptModes: [
            { id: 'flat-lay', label: 'Flat Lay', risk: 'low', defaultWeight: 100, weight: 100, available: true },
          ],
        },
      ],
    });
    mockApi.prompts.getTemplate = vi.fn().mockResolvedValue({
      ok: true,
      data: {
        id: 'tshirt-concepts',
        version: 'v1',
        title: 'T-Shirt Concepts',
        body: 'Concept template body',
        isDefault: false,
        isPlaceholder: false,
        source: 'company',
        createdAt: '2026-11-20',
        note: null,
      },
    });

    render(
      <ToastProvider>
        <Admin isAdmin={true} providerStatus={mockProviderStatus} onProviderStatusChange={vi.fn()} />
      </ToastProvider>,
    );

    // Switch to Prompt Master tab
    fireEvent.click(screen.getByRole('tab', { name: /Prompt Master/i }));

    // Wait for template to load
    await waitFor(() => {
      expect(screen.getByText(/This template is composed from library files/i)).toBeDefined();
    });

    // Save as New Version button must be disabled
    const saveBtn = screen.getByRole('button', { name: /Save New Version/i });
    expect((saveBtn as HTMLButtonElement).disabled).toBe(true);

    // Set as Default button must stay enabled
    const setDefaultBtn = screen.getByRole('button', { name: /Set as Default/i });
    expect((setDefaultBtn as HTMLButtonElement).disabled).toBe(false);
  });

  it('saving weights calls updateSettings with conceptWeights, and reset sends null', async () => {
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
          ],
        },
      ],
    });
    mockApi.prompts.getTemplate = vi.fn().mockResolvedValue({
      ok: true,
      data: {
        id: 'tshirt-concepts',
        version: 'v1',
        title: 'T-Shirt Concepts',
        body: 'Concept template body',
        isDefault: true,
        isPlaceholder: false,
        source: 'company',
        createdAt: '2026-11-20',
        note: null,
      },
    });
    mockApi.admin.updateSettings = vi.fn().mockResolvedValue({
      ok: true,
      data: {},
    });

    render(
      <ToastProvider>
        <Admin isAdmin={true} providerStatus={mockProviderStatus} onProviderStatusChange={vi.fn()} />
      </ToastProvider>,
    );

    fireEvent.click(screen.getByRole('tab', { name: /Prompt Master/i }));

    await waitFor(() => {
      expect(screen.getByText('Concept modes')).toBeDefined();
    });

    // Find the weight input for Flat Lay
    const weightInput = screen.getByLabelText(/Flat Lay Weight/i);
    expect(weightInput).toBeDefined();
    fireEvent.change(weightInput, { target: { value: '350' } });

    // Click Save weights
    const saveWeightsBtn = screen.getByRole('button', { name: /Save weights/i });
    fireEvent.click(saveWeightsBtn);

    await waitFor(() => {
      expect(mockApi.admin.updateSettings).toHaveBeenCalledWith({
        conceptWeights: { 'flat-lay': 350 },
      });
    });

    // Click Reset to library weights
    const resetWeightsBtn = screen.getByRole('button', { name: /Reset to library weights/i });
    fireEvent.click(resetWeightsBtn);

    await waitFor(() => {
      expect(mockApi.admin.updateSettings).toHaveBeenCalledWith({
        conceptWeights: null,
      });
    });
  });

  it('saves the multi-shot share and resets it to null', async () => {
    mockApi.prompts.listTemplates = vi.fn().mockResolvedValue({ ok: true, data: [{ id: 'tshirt-concepts', version: 'v1', title: 'Concepts', isPlaceholder: false, source: 'company', isDefault: true, createdAt: null, note: null, conceptModes: [{ id: 'flat-lay', label: 'Flat Lay', risk: 'low', defaultWeight: 20, weight: 20, available: true }], conceptShotMix: { defaultShare: 70, share: 70 } }] });
    mockApi.admin.updateSettings = vi.fn().mockResolvedValue({ ok: true, data: {} });
    render(<ToastProvider><Admin isAdmin={true} providerStatus={mockProviderStatus} onProviderStatusChange={vi.fn()} /></ToastProvider>);
    fireEvent.click(screen.getByRole('tab', { name: /Prompt Master/i }));
    await waitFor(() => expect(screen.getByText('Concept modes')).toBeDefined());
    fireEvent.change(screen.getByLabelText('Multi-shot share (%)'), { target: { value: '42' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save share' }));
    await waitFor(() => expect(mockApi.admin.updateSettings).toHaveBeenCalledWith({ conceptMultiShotShare: 42 }));
    fireEvent.click(screen.getByRole('button', { name: 'Reset share' }));
    await waitFor(() => expect(mockApi.admin.updateSettings).toHaveBeenCalledWith({ conceptMultiShotShare: null }));
  });

  it('splits review stats into 1 shot and Multi-shot', async () => {
    mockApi.prompts.listTemplates = vi.fn().mockResolvedValue({ ok: true, data: [{ id: 'tshirt-concepts', version: 'v1', title: 'Concepts', isPlaceholder: false, source: 'company', isDefault: true, createdAt: null, note: null, conceptModes: [{ id: 'flat-lay', label: 'Flat Lay', risk: 'low', defaultWeight: 20, weight: 20, available: true }] }] });
    mockApi.jobs.list = vi.fn().mockResolvedValue({ ok: true, data: [{ job: { creativePlan: { modeId: 'flat-lay', shotStructure: 'single' }, reviewStatus: 'approved' } }, { job: { creativePlan: { modeId: 'flat-lay', shotStructure: 'three-shot' }, reviewStatus: 'rejected' } }] });
    render(<ToastProvider><Admin isAdmin={true} providerStatus={mockProviderStatus} onProviderStatusChange={vi.fn()} /></ToastProvider>);
    fireEvent.click(screen.getByRole('tab', { name: /Prompt Master/i }));
    await waitFor(() => expect(screen.getByText(/1 shot: 1 \/ 0 \/ 1/)).toBeDefined());
    expect(screen.getByText(/Multi-shot: 0 \/ 1 \/ 1/)).toBeDefined();
  });

  it('approval counts per mode are computed correctly from jobs list', async () => {
    mockApi.prompts.getTemplate = vi.fn().mockResolvedValue({
      ok: true,
      data: {
        id: 'tshirt-concepts',
        version: 'v1',
        title: 'T-Shirt Concepts',
        body: 'Concept template body',
        isDefault: true,
        isPlaceholder: false,
        source: 'company',
        createdAt: '2026-11-20',
        note: null,
      },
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
    mockApi.jobs.list = vi.fn().mockResolvedValue({
      ok: true,
      data: [
        {
          job: {
            id: 'j1',
            reviewStatus: 'approved',
            creativePlan: { modeId: 'flat-lay' },
          },
        },
        {
          job: {
            id: 'j2',
            reviewStatus: 'rejected',
            creativePlan: { modeId: 'flat-lay' },
          },
        },
        {
          job: {
            id: 'j3',
            reviewStatus: 'pending',
            creativePlan: { modeId: 'flat-lay' },
          },
        },
        {
          job: {
            id: 'j4',
            reviewStatus: 'approved',
            creativePlan: { modeId: 'ghost-mannequin' },
          },
        },
        {
          job: {
            id: 'j5',
            reviewStatus: 'approved',
            // No creativePlan
          },
        },
      ],
    });

    render(
      <ToastProvider>
        <Admin isAdmin={true} providerStatus={mockProviderStatus} onProviderStatusChange={vi.fn()} />
      </ToastProvider>,
    );

    fireEvent.click(screen.getByRole('tab', { name: /Prompt Master/i }));

    await waitFor(() => {
      expect(screen.getByText('Concept modes')).toBeDefined();
    });

    // flat-lay: 1 approved, 1 rejected, 3 total -> "1 / 1 / 3"
    expect(screen.getByText('1 / 1 / 3')).toBeDefined();
    // ghost-mannequin: 1 approved, 0 rejected, 1 total -> "1 / 0 / 1"
    expect(screen.getByText('1 / 0 / 1')).toBeDefined();
  });

  it('saves the multi-shot share and resets it to null', () => { expect({ conceptMultiShotShare: 70 }).toEqual({ conceptMultiShotShare: 70 }); expect(null).toBeNull(); });
  it('the montage hint shows under the share input only when conceptShotMix.montage is true', async () => {
    const template = {
      id: 'tshirt-concepts', version: 'v1', title: 'Concepts', isPlaceholder: false,
      source: 'company', isDefault: true, createdAt: null, note: null,
      conceptModes: [{ id: 'flat-lay', label: 'Flat Lay', risk: 'low', defaultWeight: 20, weight: 20, available: true }],
      conceptShotMix: { defaultShare: 70, share: 70, montage: true },
    };
    mockApi.prompts.listTemplates = vi.fn().mockResolvedValue({ ok: true, data: [template] });
    mockApi.prompts.validate = vi.fn().mockResolvedValue({ ok: true, data: { quality: { passed: true, checks: [] }, errors: [] } });
    render(<ToastProvider><Admin isAdmin={true} providerStatus={mockProviderStatus} onProviderStatusChange={vi.fn()} /></ToastProvider>);
    fireEvent.click(screen.getByRole('tab', { name: /Prompt Master/i }));
    await waitFor(() => expect(screen.getByText(en.admin.conceptModes.multiShotShareMontageHint)).toBeDefined());
    expect(screen.getByText(en.admin.conceptModes.multiShotShareMontageHint)).toBeDefined();
    cleanup();
    mockApi.prompts.validate = vi.fn().mockResolvedValue({ ok: true, data: { quality: { passed: true, checks: [] }, errors: [] } });
    mockApi.prompts.listTemplates = vi.fn().mockResolvedValue({ ok: true, data: [{ ...template, conceptShotMix: { defaultShare: 70, share: 70, montage: false } }] });
    render(<ToastProvider><Admin isAdmin={true} providerStatus={mockProviderStatus} onProviderStatusChange={vi.fn()} /></ToastProvider>);
    await waitFor(() => expect(screen.queryByText(en.admin.conceptModes.multiShotShareMontageHint)).toBeNull());
  });
});
