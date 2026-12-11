import { Button } from '@/components/ui/button';

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';
import { Eye, MonitorOff } from 'lucide-react';

import { showMemberConfirmation } from '@/hooks/memberConfirmationToast';
import { getDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import { toast } from '@/lib/toast';
import { createLogger } from '@/lib/logger';
import { useConfirmDialog } from '@/components/ui/confirm-dialog-provider';
import { Tip } from '@/components/ui/tooltip';

const log = createLogger('ControlledBanner');

interface Controller {
  deviceId: string;
  name: string;
  activity?: 'viewing' | 'executing';
}

let cachedControllers: Controller[] = [];
let pushSubscribed = false;
let controllerRevision = 0;
const controllerListeners = new Set<(c: Controller[]) => void>();

export function __resetControlledBannerForTests(): void {
  cachedControllers = [];
  pushSubscribed = false;
  controllerRevision++;
  controllerListeners.clear();
}

function emitControllers(next: Controller[]) {
  controllerRevision++;
  cachedControllers = next;
  for (const listener of controllerListeners) listener(next);
}

function ensureControllerSubscription() {
  if (pushSubscribed) return;
  if (typeof window === 'undefined' || !window.electronAPI?.deviceLink) return;
  pushSubscribed = true;
  window.electronAPI.deviceLink.onControlledState((p) => emitControllers(p.controllers ?? []));
  const revision = controllerRevision;
  void window.electronAPI.deviceLink
    .getState()
    .then((s) => {
      if (revision === controllerRevision) emitControllers(s.controlledBy ?? []);
    })
    .catch(() => {});
}

export function useControlledBy(): Controller[] {
  const [controllers, setControllers] = useState<Controller[]>(cachedControllers);
  useEffect(() => {
    ensureControllerSubscription();
    setControllers(cachedControllers);
    controllerListeners.add(setControllers);
    return () => {
      controllerListeners.delete(setControllers);
    };
  }, []);
  return controllers;
}

export function ControlledBanner() {
  const { t } = useTranslation();
  const { confirm } = useConfirmDialog();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const controllers = useControlledBy();

  if (pathname !== '/cc-agent/new' || controllers.length === 0) return null;

  const label =
    controllers.length === 1
      ? t('remoteDevice.controlledBy', { name: controllers[0].name })
      : t('remoteDevice.controlledByMultiple', { count: controllers.length });
  const hasMultipleControllers = controllers.length > 1;

  const onRevoke = async () => {
    const target = controllers[0];
    if (!target) return;
    const owner = getDataOwnerGeneration();
    const ok = await confirm({
      title: t('settings.remoteControl.revokeConfirm.title'),
      description: t('settings.remoteControl.revokeConfirm.description'),
      confirmText: t('settings.remoteControl.revokeConfirm.confirm'),
    });
    if (!ok) return;
    const pending = toast.loading(t('localAgent.revoking'));
    try {
      const state = await window.electronAPI.deviceLink.revoke(target.deviceId);
      showMemberConfirmation(state, t, t('settings.remoteControl.toast.revoked'), owner);
    } catch (err) {
      log.warn('revoke failed', err);
      toast.error(t('settings.remoteControl.toast.revokeFailed'));
    } finally { toast.dismiss(pending); }
  };
  const onViewControllers = () => {
    navigate('/settings?tab=remote-control');
  };

  const tooltipContent = (
    <div className="space-y-1">
      <div className="font-medium">{label}</div>
      {hasMultipleControllers && (
        <div>{controllers.map((controller) => controller.name).join(' · ')}</div>
      )}
      <div className="opacity-80">{t('remoteDevice.controlledTooltip')}</div>
    </div>
  );

  const chip = (
    <Tip text={tooltipContent}>
      <div
        data-controlled-banner-chip="true"
        className="pointer-events-auto flex h-7 min-w-0 max-w-full select-none items-center gap-2 overflow-hidden rounded-full border border-[var(--border-default)] bg-[var(--surface-elevated)] px-3 py-0 shadow-[shadow:var(--shadow-menu)]"
      >
        <span
          className="session-status-breathing h-1.5 w-1.5 rounded-full"
          style={{ backgroundColor: 'var(--status-bar-accent)' }}
          aria-hidden
        />
        <span className="min-w-0 truncate text-12 text-[var(--text-primary)]">{label}</span>
        <Button
          variant="secondary"
          size="sm"
          tone="quiet"
          compact
          type="button"
          onClick={hasMultipleControllers ? onViewControllers : () => void onRevoke()}
          className="min-w-0 max-w-[45%] shrink"
        >
          {hasMultipleControllers ? (
            <Eye size={13} className="shrink-0" />
          ) : (
            <MonitorOff size={13} className="shrink-0" />
          )}
          <span className="min-w-0 truncate">
            {hasMultipleControllers
              ? t('remoteDevice.viewControllers')
              : t('remoteDevice.revokeAccess')}
          </span>
        </Button>
      </div>
    </Tip>
  );

  return (
    <div className="pointer-events-none fixed bottom-4 right-4 z-float flex max-w-[calc(100vw-2rem)]">
      {chip}
    </div>
  );
}
