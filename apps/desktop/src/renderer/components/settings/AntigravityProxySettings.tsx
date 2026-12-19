import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import {
  AGY_AUTO_COMPACT_PRESETS,
  notifyAntigravityAutoCompactPctChanged,
} from '@/hooks/useAntigravityAutoCompactPct';
import { toast } from '@/lib/toast';
import { extractIpcError } from '@/utils/ipcError';
import { providersSettings } from './ProvidersSection.settings-search';
import { SettingsTextInput } from './SettingsTextInput';

type ExecutorState = {
  override: string;
  nativeValue: string | number | null;
  options: Array<{ id: string; label: string }>;
};

export function AntigravityProxySettings({ onChanged, ownerId, generation }: { onChanged: () => void; ownerId: string | null; generation: number | null }) {
  const { t } = useTranslation();
  const inputId = useId();
  const executorId = useId();
  const autoCompactId = useId();
  const [saved, setSaved] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<'readFailed' | 'invalid' | 'saveFailed' | 'saved' | null>(null);
  const [useG1Credits, setUseG1Credits] = useState<boolean | null>(null);
  const [creditsBusy, setCreditsBusy] = useState(false);
  const [executorState, setExecutorState] = useState<ExecutorState | null>(null);
  const [executorBusy, setExecutorBusy] = useState(false);
  const [autoCompactPct, setAutoCompactPct] = useState<number | null | undefined>(undefined);
  const [autoCompactBusy, setAutoCompactBusy] = useState(false);

  useEffect(() => {
    let current = true;
    void window.electronAPI.maker.auth.getAgyProxy().then(address => {
      if (!current) return;
      setSaved(address);
      setDraft(address);
    }).catch(() => { if (current) setMessage('readFailed'); });
    void window.electronAPI.maker.auth.getAgyUseG1Credits?.().then(enabled => {
      if (current) setUseG1Credits(enabled === true);
    }).catch(() => {});
    void window.electronAPI.maker.auth.getAgyOrchestratorExecutor?.().then(state => {
      if (current) setExecutorState(state);
    }).catch(() => {});
    void window.electronAPI.maker.auth.getAgyAutoCompactPct?.().then(pct => {
      if (!current) return;
      const normalized = typeof pct === 'number' && Number.isInteger(pct) ? pct : null;
      setAutoCompactPct(normalized);
      notifyAntigravityAutoCompactPctChanged(normalized);
    }).catch(() => { if (current) setAutoCompactPct(null); });
    return () => { current = false; };
  }, []);

  async function save() {
    if (saved === null || busy || draft.trim() === saved) return;
    setBusy(true);
    setMessage(null);
    try {
      const address = await window.electronAPI.maker.auth.setAgyProxy(draft, ownerId, generation);
      setSaved(address);
      setDraft(address);
      setMessage('saved');
      onChanged();
    } catch (error) {
      setMessage(extractIpcError(error)?.code === 'INVALID_PARAMS' ? 'invalid' : 'saveFailed');
    } finally {
      setBusy(false);
    }
  }

  async function toggleUseG1Credits(next: boolean) {
    if (useG1Credits === null || creditsBusy || generation === null) return;
    const previous = useG1Credits;
    setUseG1Credits(next);
    setCreditsBusy(true);
    try {
      const persisted = await window.electronAPI.maker.auth.setAgyUseG1Credits(next, ownerId, generation);
      setUseG1Credits(persisted);
      onChanged();
    } catch {
      setUseG1Credits(previous);
      toast.error(t('settings.providers.agyProxy.aiCreditsSaveFailed'));
    } finally {
      setCreditsBusy(false);
    }
  }

  async function selectOrchestratorExecutor(next: string) {
    if (!executorState || executorBusy || generation === null) return;
    const targetValue = next === '__follow__' ? '' : next;
    if (targetValue === executorState.override) return;
    const previous = executorState;
    setExecutorState({ ...executorState, override: targetValue });
    setExecutorBusy(true);
    try {
      const persisted = await window.electronAPI.maker.auth.setAgyOrchestratorExecutor(
        targetValue,
        ownerId,
        generation,
      );
      setExecutorState(persisted);
      onChanged();
    } catch {
      setExecutorState(previous);
      toast.error(t('settings.providers.agyProxy.executorSaveFailed'));
    } finally {
      setExecutorBusy(false);
    }
  }

  async function selectAutoCompactPct(next: string) {
    if (autoCompactPct === undefined || autoCompactBusy || generation === null) return;
    const targetPct = next === '__default__' ? null : Number(next);
    if (targetPct !== null && !Number.isInteger(targetPct)) return;
    if (targetPct === autoCompactPct) return;
    const previous = autoCompactPct;
    setAutoCompactPct(targetPct);
    setAutoCompactBusy(true);
    try {
      const persisted = await window.electronAPI.maker.auth.setAgyAutoCompactPct(
        targetPct,
        ownerId,
        generation,
      );
      const normalized = typeof persisted === 'number' && Number.isInteger(persisted) ? persisted : null;
      setAutoCompactPct(normalized);
      notifyAntigravityAutoCompactPctChanged(normalized);
      onChanged();
    } catch {
      setAutoCompactPct(previous);
      toast.error(t('settings.providers.agyProxy.autoCompactSaveFailed'));
    } finally {
      setAutoCompactBusy(false);
    }
  }

  const autoCompactValues = new Set<number>(AGY_AUTO_COMPACT_PRESETS);
  if (typeof autoCompactPct === 'number') autoCompactValues.add(autoCompactPct);
  const autoCompactOptions = [
    {
      value: '__default__',
      label: t('settings.providers.agyProxy.autoCompactFollowDefault'),
    },
    ...[...autoCompactValues]
      .sort((a, b) => a - b)
      .map(pct => ({
        value: String(pct),
        label: `${pct}%`,
      })),
  ];

  const executorOptions = [
    {
      value: '__follow__',
      label: t('settings.providers.agyProxy.executorFollowAntigravity'),
    },
    ...(executorState?.options ?? []).map(option => ({
      value: option.id,
      label: option.label,
    })),
  ];

  return (
    <div className="flex flex-col gap-3">
      <form className="flex flex-col gap-2" onSubmit={event => { event.preventDefault(); void save(); }}>
        <label htmlFor={inputId} className="text-14 font-medium text-[var(--text-primary)]">
          {t('settings.providers.agyProxy.label')}
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <SettingsTextInput
            data-settings-search-action="Enter the Agy network proxy address in the provider settings"
            id={inputId}
            value={draft}
            onChange={value => { setDraft(value); setMessage(null); }}
            placeholder="http://127.0.0.1:7890"
            size="sm"
            mono
            autoComplete="off"
            disabled={saved === null || busy}
            className="min-w-0 flex-1"
          />
          <Button
            data-settings-search-action="Save the Agy network proxy address in the provider settings"
            type="submit"
            variant="secondary"
            size="sm"
            disabled={saved === null || busy || draft.trim() === saved}
          >
            {t('settings.providers.agyProxy.save')}
          </Button>
        </div>
        <p className="text-12 text-[var(--text-secondary)]">{t('settings.providers.agyProxy.hint')}</p>
        {message && <p role={message === 'saved' ? 'status' : 'alert'} className="text-12 text-[var(--text-primary)]">
          {t(`settings.providers.agyProxy.${message}`)}
        </p>}
      </form>
      <div
        id={providersSettings.agyAiCredits.targetId}
        className="flex items-start justify-between gap-3 border-t border-[var(--border-default)] pt-3"
      >
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="text-14 font-medium text-[var(--text-primary)]">
            {t(providersSettings.agyAiCredits.titleKey)}
          </span>
          <span className="text-12 text-[var(--text-secondary)]">
            {t(providersSettings.agyAiCredits.descriptionKey)}
          </span>
        </div>
        <Switch
          data-setting-id={providersSettings.agyAiCredits.id}
          checked={useG1Credits === true}
          disabled={useG1Credits === null || creditsBusy || generation === null}
          aria-label={t(providersSettings.agyAiCredits.titleKey)}
          onCheckedChange={next => { void toggleUseG1Credits(next); }}
        />
      </div>
      <div
        id={providersSettings.agyOrchestratorExecutor.targetId}
        className="flex items-start justify-between gap-3 border-t border-[var(--border-default)] pt-3"
      >
        <div className="flex min-w-0 flex-col gap-0.5">
          <label htmlFor={executorId} className="text-14 font-medium text-[var(--text-primary)]">
            {t(providersSettings.agyOrchestratorExecutor.titleKey)}
          </label>
          <span className="text-12 text-[var(--text-secondary)]">
            {executorState && !executorState.override && executorState.nativeValue !== null
              ? t('settings.providers.agyProxy.executorHintWithNative', {
                  nativeValue: String(executorState.nativeValue),
                })
              : t(providersSettings.agyOrchestratorExecutor.descriptionKey)}
          </span>
        </div>
        <Select
          id={executorId}
          data-setting-id={providersSettings.agyOrchestratorExecutor.id}
          label={t(providersSettings.agyOrchestratorExecutor.titleKey)}
          value={executorState?.override ? executorState.override : '__follow__'}
          options={executorOptions}
          size="compact"
          width="sm"
          truncateOptions
          disabled={!executorState || executorBusy || generation === null}
          onValueChange={next => { void selectOrchestratorExecutor(next); }}
        />
      </div>
      <div
        id={providersSettings.agyAutoCompact.targetId}
        className="flex items-start justify-between gap-3 border-t border-[var(--border-default)] pt-3"
      >
        <div className="flex min-w-0 flex-col gap-0.5">
          <label htmlFor={autoCompactId} className="text-14 font-medium text-[var(--text-primary)]">
            {t(providersSettings.agyAutoCompact.titleKey)}
          </label>
          <span className="text-12 text-[var(--text-secondary)]">
            {t(providersSettings.agyAutoCompact.descriptionKey)}
          </span>
        </div>
        <Select
          id={autoCompactId}
          data-setting-id={providersSettings.agyAutoCompact.id}
          label={t(providersSettings.agyAutoCompact.titleKey)}
          value={typeof autoCompactPct === 'number' ? String(autoCompactPct) : '__default__'}
          options={autoCompactOptions}
          size="compact"
          width="sm"
          truncateOptions
          disabled={autoCompactPct === undefined || autoCompactBusy || generation === null}
          onValueChange={next => { void selectAutoCompactPct(next); }}
        />
      </div>
    </div>
  );
}
