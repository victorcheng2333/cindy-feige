import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { SettingsRow } from '@/components/ui/settings-rows';
import { Switch } from '@/components/ui/switch';
import { toast } from '@/lib/toast';

import { imBotSettings } from './ImBotSection.settings-search';

export function FeishuIdleNewTaskRow() {
  const { t } = useTranslation();
  const api = window.electronAPI.hookControl;
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void api.getFeishuIdleNewTask?.()
      .then((state) => { if (!cancelled) setEnabled(state.enabled); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [api]);

  if (enabled === null) return null;

  const change = async (next: boolean) => {
    setPending(true);
    try {
      setEnabled((await api.setFeishuIdleNewTask!(next)).enabled);
    } catch {
      toast.error(t('settings.remoteControl.hook.feishu.idleNewTask.updateFailed'));
    } finally {
      setPending(false);
    }
  };

  const title = t('settings.remoteControl.hook.feishu.idleNewTask.title');
  return (
    <SettingsRow
      id={imBotSettings.cindyFeishuIdleNewTask.targetId}
      title={title}
      hint={t('settings.remoteControl.hook.feishu.idleNewTask.hint')}
      trailing={
        <Switch
          data-setting-id={imBotSettings.cindyFeishuIdleNewTask.id}
          checked={enabled}
          disabled={pending}
          onCheckedChange={(next) => void change(next)}
          aria-label={title}
        />
      }
    />
  );
}
