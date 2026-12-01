import { useState, useEffect, useCallback } from 'react';
import type { AppInfo, ProviderStatus } from '@shared/ipc';
import { getApi, isFakeApi } from '../api';
import { en } from '../i18n/en';
import { Modal } from './Modal';
import { ProviderStatusModal } from './ProviderStatusModal';
import { useToast } from './Toast';

interface TopBarProps {
  title: string;
  appInfo: AppInfo | null;
  providerStatus: ProviderStatus | null;
  onProviderStatusChange: (status: ProviderStatus) => void;
}

export function TopBar({
  title,
  appInfo,
  providerStatus,
  onProviderStatusChange,
}: TopBarProps): React.JSX.Element {
  const [modalOpen, setModalOpen] = useState(false);
  const [switchOpen, setSwitchOpen] = useState(false);
  const [switching, setSwitching] = useState(false);
  const { showToast } = useToast();
  const showDemoBadge = isFakeApi();

  const fetchStatus = useCallback(async () => {
    try {
      const api = getApi();
      const res = await api.provider.getStatus();
      if (res.ok) {
        onProviderStatusChange(res.data);
      }
    } catch {
      // ignore periodic polling failure
    }
  }, [onProviderStatusChange]);

  useEffect(() => {
    // Poll every 15s
    const interval = setInterval(fetchStatus, 15000);
    return () => clearInterval(interval);
  }, [fetchStatus]);

  const handleSwitchAccount = async () => {
    setSwitching(true);
    try {
      const res = await getApi().provider.setupAction({ action: 'signOut' });
      if (res.ok) {
        onProviderStatusChange(res.data);
        setSwitchOpen(false);
      } else {
        showToast(res.error?.message || en.museAccount.signOutFailed, 'error');
      }
    } catch (err) {
      showToast(err instanceof Error && err.message ? err.message : en.museAccount.signOutFailed, 'error');
    } finally {
      setSwitching(false);
    }
  };

  const canSwitchAccount = providerStatus?.setup?.muse4ai === 'running';
  const stateClass = providerStatus ? `status-${providerStatus.state}` : 'status-needs_login';
  const stateLabel = providerStatus ? en.provider.state[providerStatus.state] ?? providerStatus.state : en.app.loading;

  return (
    <header className="topbar">
      <div className="topbar-left">
        <h1 className="topbar-title">{title}</h1>
      </div>
      <div className="topbar-right">
        {showDemoBadge && <span className="badge-demo">{en.app.demoData}</span>}

        <button
          type="button"
          className="provider-pill"
          onClick={() => setModalOpen(true)}
          title="Click to view provider connection details"
          aria-label="Provider Status"
        >
          <span className={`status-dot ${stateClass}`} />
          <span>
            {en.provider.statusLabel}: {stateLabel}
          </span>
        </button>

        <button
          type="button"
          className="provider-pill"
          disabled={!canSwitchAccount || switching}
          onClick={() => setSwitchOpen(true)}
          title={en.museAccount.switchTitle}
          aria-label={en.museAccount.switchButton}
        >
          {en.museAccount.switchButton}
        </button>

        <span className="employee-badge">
          {en.app.employee}: {appInfo?.employeeId ?? '—'}
        </span>
      </div>

      <ProviderStatusModal
        isOpen={modalOpen}
        onClose={() => setModalOpen(false)}
        status={providerStatus}
        onStatusUpdated={(updated) => onProviderStatusChange(updated)}
      />

      <Modal
        isOpen={switchOpen}
        onClose={() => {
          if (!switching) setSwitchOpen(false);
        }}
        title={en.museAccount.confirmTitle}
        footer={
          <>
            <button
              type="button"
              className="btn-secondary"
              disabled={switching}
              onClick={() => setSwitchOpen(false)}
            >
              {en.museAccount.cancelAction}
            </button>
            <button
              type="button"
              className="btn-primary"
              disabled={switching}
              onClick={() => void handleSwitchAccount()}
            >
              {switching ? en.app.loading : en.museAccount.confirmAction}
            </button>
          </>
        }
      >
        <p>{en.museAccount.confirmBody}</p>
      </Modal>
    </header>
  );
}
