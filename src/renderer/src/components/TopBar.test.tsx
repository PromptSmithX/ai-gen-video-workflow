// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { AppInfo, PodApi, ProviderStatus, SetupStatus } from '@shared/ipc';
import { setApiOverride } from '../api';
import { ToastProvider } from './Toast';
import { TopBar } from './TopBar';

function makeStatus(setup: SetupStatus | undefined, extra: Partial<ProviderStatus> = {}): ProviderStatus {
  return {
    mode: 'bridge',
    state: 'ready',
    capabilities: null,
    platformOrigin: 'https://muse.ai',
    bridgeBaseUrl: 'http://127.0.0.1:47821',
    compatibility: 'compatible',
    hasApiKey: true,
    secretStoreAvailable: true,
    checkedAt: new Date().toISOString(),
    ...(setup ? { setup } : {}),
    ...extra,
  };
}

const appInfo: AppInfo = {
  version: '0.2.3',
  employeeId: 'emp_1',
  isAdmin: false,
  providerMode: 'bridge',
  isDev: false,
};

describe('TopBar Muse account switch', () => {
  let setupAction: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    setupAction = vi.fn().mockResolvedValue({
      ok: true,
      data: makeStatus({ managed: true, muse4ai: 'running', message: null }, { state: 'needs_login' }),
    });
    setApiOverride({
      provider: {
        getStatus: vi.fn().mockResolvedValue({ ok: true, data: makeStatus(undefined) }),
        testConnection: vi.fn(),
        setupAction,
      },
    } as unknown as PodApi);
  });

  afterEach(() => {
    cleanup();
  });

  it('the switch-account button is disabled while the bundled Muse4AI is not running', () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <ToastProvider>
        <TopBar title="Create video" appInfo={appInfo} providerStatus={makeStatus(undefined)} onProviderStatusChange={onChange} />
      </ToastProvider>
    );
    expect((screen.getByRole('button', { name: 'Switch Muse account' }) as HTMLButtonElement).disabled).toBe(true);

    rerender(
      <ToastProvider>
        <TopBar
          title="Create video"
          appInfo={appInfo}
          providerStatus={makeStatus({ managed: true, muse4ai: 'starting', message: null })}
          onProviderStatusChange={onChange}
        />
      </ToastProvider>
    );
    expect((screen.getByRole('button', { name: 'Switch Muse account' }) as HTMLButtonElement).disabled).toBe(true);

    rerender(
      <ToastProvider>
        <TopBar
          title="Create video"
          appInfo={appInfo}
          providerStatus={makeStatus({ managed: true, muse4ai: 'running', message: null })}
          onProviderStatusChange={onChange}
        />
      </ToastProvider>
    );
    expect((screen.getByRole('button', { name: 'Switch Muse account' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('clicking the button opens a confirmation that warns running videos are stopped', () => {
    render(
      <ToastProvider>
        <TopBar
          title="Create video"
          appInfo={appInfo}
          providerStatus={makeStatus({ managed: true, muse4ai: 'running', message: null })}
          onProviderStatusChange={vi.fn()}
        />
      </ToastProvider>
    );

    fireEvent.click(screen.getByRole('button', { name: 'Switch Muse account' }));

    const dialog = screen.getByRole('dialog');
    expect(dialog).toBeTruthy();
    expect(screen.getByText(/video still being made will be stopped/i)).toBeTruthy();
    expect(screen.getByText(/sign in again before you can make another video/i)).toBeTruthy();
  });

  it('confirming calls setupAction with signOut and pushes the new status up', async () => {
    const nextStatus = makeStatus({ managed: true, muse4ai: 'running', message: null }, { state: 'needs_login' });
    let resolveSignOut!: (value: { ok: true; data: ProviderStatus }) => void;
    setupAction.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveSignOut = resolve;
        })
    );
    const onChange = vi.fn();

    render(
      <ToastProvider>
        <TopBar
          title="Create video"
          appInfo={appInfo}
          providerStatus={makeStatus({ managed: true, muse4ai: 'running', message: null })}
          onProviderStatusChange={onChange}
        />
      </ToastProvider>
    );

    const switchBtn = screen.getByRole('button', { name: 'Switch Muse account' }) as HTMLButtonElement;
    fireEvent.click(switchBtn);
    const confirmBtn = screen.getByRole('button', { name: 'Switch account' }) as HTMLButtonElement;
    fireEvent.click(confirmBtn);

    await waitFor(() => expect(setupAction).toHaveBeenCalledWith({ action: 'signOut' }));
    // Both the top-bar button and modal confirm button stay disabled for the whole round trip.
    expect(switchBtn.disabled).toBe(true);
    expect(confirmBtn.disabled).toBe(true);

    resolveSignOut({ ok: true, data: nextStatus });

    await waitFor(() => expect(onChange).toHaveBeenCalledWith(nextStatus));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('cancelling closes the dialog and calls no IPC', () => {
    const onChange = vi.fn();
    render(
      <ToastProvider>
        <TopBar
          title="Create video"
          appInfo={appInfo}
          providerStatus={makeStatus({ managed: true, muse4ai: 'running', message: null })}
          onProviderStatusChange={onChange}
        />
      </ToastProvider>
    );

    fireEvent.click(screen.getByRole('button', { name: 'Switch Muse account' }));
    expect(screen.getByRole('dialog')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(setupAction).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('a failed signOut surfaces an error and leaves the status unchanged', async () => {
    setupAction.mockResolvedValue({ ok: false, error: { code: 'INVALID_STATE', message: 'Muse4AI sign-out failed' } });
    const onChange = vi.fn();

    render(
      <ToastProvider>
        <TopBar
          title="Create video"
          appInfo={appInfo}
          providerStatus={makeStatus({ managed: true, muse4ai: 'running', message: null })}
          onProviderStatusChange={onChange}
        />
      </ToastProvider>
    );

    fireEvent.click(screen.getByRole('button', { name: 'Switch Muse account' }));
    fireEvent.click(screen.getByRole('button', { name: 'Switch account' }));

    expect(await screen.findByText('Muse4AI sign-out failed')).toBeTruthy();
    expect(onChange).not.toHaveBeenCalled();
  });
});
