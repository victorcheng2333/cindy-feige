import { useMemo, useState, type ComponentProps } from 'react';
import { useTranslation } from 'react-i18next';
import { Tip } from '@/components/ui/tooltip';
import { useAntigravityAutoCompactPct } from '@/hooks/useAntigravityAutoCompactPct';
import { useCodexContextWindow } from '@/hooks/useCodexContextWindow';
import { getModelsForVendor } from '@/lib/modelDefinitions';
import { antigravityAutoCompactTokens, resolveDisplayContextWindow } from '@/lib/contextWindow';
import { CODEX_MAX_COMPACTION_PCT, codexAutoCompactCeiling } from '../../../shared/modelContextLimit';
import { isProviderShareAgentDeviceId } from '../../../shared/providerShare';
import { resolveRouteContextWindowBounds } from '../../../shared/sessionContextWindow';
import { ContextWindowBudgetChip } from './ContextWindowBudgetChip';
import type { SessionCacheStats } from './sessionCacheMetrics';
import { ContextBreakdownSection } from './ContextBreakdownSection';
import appI18n, { type TFunction } from 'i18next';

function formatCachePercent(rate: number): string {
  const pct = Math.min(100, Math.max(0, rate * 100));
  return Math.abs(pct - Math.round(pct)) < 0.05 ? `${Math.round(pct)}%` : `${pct.toFixed(1).replace(/\.0$/, '')}%`;
}

export function formatTokenCount(n: number): string {
  if (n >= 1_000_000) {
    const m = n / 1_000_000;
    return `${Number.isInteger(m) ? m : m.toFixed(1)}M`;
  }
  if (n >= 1_000) {
    const k = n / 1_000;
    return `${Number.isInteger(k) ? k : k.toFixed(1)}K`;
  }
  return n.toString();
}

export function getModelContextWindow(
  model: string,
  vendorKey: 'cc' | 'codex' | 'pi' | 'antigravity',
  deviceId?: string,
): number | undefined {
  const found = getModelsForVendor(vendorKey, deviceId).find((m) => m.id === model);
  return found?.contextWindow;
}

interface ContextCapacityRingProps {
  isRunning?: boolean;
  visible?: boolean;
  sessionId?: string;
  useSavedTaskRoute?: boolean;
  providerId?: string | null;
  contextTokens: number;
  model: string;
  vendorKey: 'cc' | 'codex' | 'pi' | 'antigravity';
  sdkContextWindow: number;
  reportedOnly?: boolean;
  verifiedContextWindow?: number | null;
  deviceId?: string;
  hideLocalPricing?: boolean;
  agentDeviceId?: string;
  remoteHostId?: string | null;
  onCompact?: () => void;
  providers?: ComponentProps<typeof ContextWindowBudgetChip>['providers'];
  disabled?: boolean;
  cacheStats?: SessionCacheStats | null;
}

export function ContextCapacityRing(props: ContextCapacityRingProps) {
  const {
    isRunning, visible = true, sessionId, providerId, contextTokens, model, vendorKey, sdkContextWindow,
    reportedOnly = false, verifiedContextWindow, deviceId, agentDeviceId, onCompact, providers, disabled, hideLocalPricing, remoteHostId,
  } = props;
  const { t } = useTranslation();
  const [contextInspection, setContextInspection] = useState(0);
  const codexContext = useCodexContextWindow({
    enabled: visible && !reportedOnly && vendorKey === 'codex' && Boolean(sessionId),
    providerId,
    modelId: model,
    sessionId,
    deviceId,
    reportedWindow: sdkContextWindow,
    refreshKey: `${agentDeviceId ?? ''}:${isRunning}:${contextInspection}`,
  });
  const agyAutoCompactPct = useAntigravityAutoCompactPct(
    visible && !reportedOnly && vendorKey === 'antigravity' && !remoteHostId,
    `${isRunning}:${contextInspection}`,
    { deviceId, modelId: model },
  );
  const executionModelWindow = useMemo(() => {
    if (!agentDeviceId || !providers || reportedOnly || vendorKey === 'codex') return undefined;
    return resolveRouteContextWindowBounds(
      providers,
      vendorKey === 'cc' ? 'claude-code' : vendorKey,
      providerId,
      model,
      isProviderShareAgentDeviceId(agentDeviceId) ? 'share' : 'remote',
    )?.defaultWindow;
  }, [agentDeviceId, providers, reportedOnly, vendorKey, providerId, model]);
  const windowFor = (sharedWindow: number | null) =>
    reportedOnly ? sdkContextWindow : resolveDisplayContextWindow({
      sdkContextWindow,
      verifiedContextWindow: agentDeviceId ? undefined : verifiedContextWindow,
      allowDefaultWindow: vendorKey !== 'antigravity',
      runtimeWindowAuthoritative: vendorKey === 'codex',
      nativeContextWindow: codexContext?.contextWindow,
      nativeContextPending: codexContext?.pendingApply,
      modelContextWindow: agentDeviceId
        ? sharedWindow ?? executionModelWindow
        : getModelContextWindow(model, vendorKey, deviceId),
    });
  const renderContent = (sharedWindow: number | null) => {
    return renderCapacityContent(props, windowFor(sharedWindow), codexContext, contextInspection, t, agyAutoCompactPct);
  };

  if (sessionId && !reportedOnly) {
    return (
      <ContextWindowBudgetChip
        visible={visible}
        sessionId={sessionId}
        useSavedTaskRoute={props.useSavedTaskRoute}
        contextTokens={contextTokens}
        model={model}
        providerId={providerId}
        agentKind={vendorKey}
        providers={providers}
        deviceId={deviceId}
        agentDeviceId={agentDeviceId}
        disabled={disabled}
        displayContextWindow={vendorKey === 'antigravity' ? windowFor(null) : undefined}
        hideLocalPricing={hideLocalPricing}
        onInspect={() => setContextInspection((n) => n + 1)}
        onCompact={onCompact}
      >
        {renderContent}
      </ContextWindowBudgetChip>
    );
  }

  const { ringContent, tooltipText } = renderContent(null);
  return (
    <Tip text={tooltipText}>
      {onCompact ? (
        <button
          type="button"
          onClick={onCompact}
          aria-label={t('ccAgent.layout.contextRing.compactHint')}
          className="flex shrink-0 cursor-pointer items-center gap-1 transition-opacity hover:opacity-75 active:opacity-60"
        >
          {ringContent}
        </button>
      ) : (
        <div
          className="flex shrink-0 items-center gap-1"
          onMouseEnter={() => {
            if (!reportedOnly && vendorKey === 'codex') setContextInspection((n) => n + 1);
          }}
        >
          {ringContent}
        </div>
      )}
    </Tip>
  );
}

function renderCapacityContent(
  { contextTokens, reportedOnly, vendorKey, sessionId, deviceId, remoteHostId, cacheStats }: ContextCapacityRingProps,
  contextWindow: number,
  codexContext: ReturnType<typeof useCodexContextWindow>,
  contextInspection: number,
  t: TFunction,
  agyAutoCompactPct: number | null,
) {
  const hasUsage = contextWindow > 0 && Number.isFinite(contextTokens)
    && (contextTokens > 0 || (reportedOnly && contextTokens === 0));
  const pct =
    hasUsage
      ? Math.min(Math.max(Math.round((contextTokens / contextWindow) * 100), 0), 100)
      : 0;

  const size = 20;
  const strokeWidth = 2.5;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference - (circumference * pct) / 100;

  const agyCompactAt = vendorKey === 'antigravity'
    ? antigravityAutoCompactTokens(contextWindow, agyAutoCompactPct)
    : 0;
  const nearAgyCompaction = agyCompactAt > 0 && contextTokens >= agyCompactAt * 0.8;

  const fillColor =
    pct > 90
      ? 'var(--error-flat)'
      : pct > 70 || nearAgyCompaction
        ? 'var(--warning-fg)'
        : 'var(--msg-tool-card-chevron)';

  const usedTokens = Math.max(0, contextTokens);
  const tooltipText =
    hasUsage
      ? `Context — ${formatTokenCount(usedTokens)} / ${formatTokenCount(contextWindow)} (${pct}%)`
      : 'No context data yet';

  const ringContent = (
    <>
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        className="shrink-0"
        aria-hidden="true"
        focusable="false"
      >
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="var(--msg-tool-card-border)"
          strokeWidth={strokeWidth}
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke={fillColor}
          strokeWidth={strokeWidth}
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
          strokeLinecap="round"
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
      </svg>
      <span className="text-12 font-medium leading-none" style={{ color: fillColor }}>
        {hasUsage ? `${pct}%` : '—'}
      </span>
    </>
  );

  const statusKey =
    !hasUsage
      ? 'unknown'
      : pct > 90
        ? 'nearLimit'
        : nearAgyCompaction
          ? 'nearAutoCompact'
          : pct > 70 ? 'elevated' : 'available';
  const details = (
    <div className="space-y-4">
      <div>
        <p className="text-11 font-medium tracking-widest text-[var(--text-tertiary)]">CONTEXT</p>
        <h3 className="mt-1 text-16 font-medium text-[var(--text-primary)]">
          {t('ccAgent.contextRingPanel.title')}
        </h3>
        <p className="mt-1.5 text-12 leading-relaxed text-[var(--text-secondary)]">
          {t('ccAgent.contextRingPanel.meaning')}
        </p>
      </div>
      <div>
        <div className="flex items-end justify-between gap-3">
          <div className="flex items-baseline gap-1 tabular-nums text-[var(--text-primary)]">
            <span className="text-28 font-medium leading-none tracking-tight">
              {hasUsage ? pct : '—'}
            </span>
            {hasUsage && <span className="text-16">%</span>}
            <span className="ml-1 text-12 text-[var(--text-secondary)]">
              {t('ccAgent.contextRingPanel.used')}
            </span>
          </div>
          <span className="text-12 font-medium" style={{ color: fillColor }}>
            {t(`ccAgent.contextRingPanel.${statusKey}`)}
          </span>
        </div>
        {hasUsage && (
          <>
            <div
              role="progressbar"
              aria-label={t('ccAgent.contextRingPanel.used')}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={pct}
              className="mt-3 h-1.5 overflow-hidden rounded-full bg-[var(--msg-tool-card-border)]"
            >
              <div
                className="h-full rounded-full"
                style={{ width: `${pct}%`, backgroundColor: fillColor }}
              />
            </div>
            <p className="mt-2 text-11 tabular-nums text-[var(--text-secondary)]">
              {t('ccAgent.contextRingPanel.tokens', {
                used: usedTokens.toLocaleString(appI18n.language),
                total: contextWindow.toLocaleString(appI18n.language),
                remaining: Math.max(0, contextWindow - usedTokens).toLocaleString(appI18n.language),
              })}
            </p>
          </>
        )}
        {(!hasUsage || (pct <= 70 && !nearAgyCompaction)) && (
          <p className="mt-2 text-12 leading-relaxed text-[var(--text-secondary)]">
            {t(`ccAgent.contextRingPanel.${!hasUsage ? 'unknownHint' : 'continueHint'}`)}
          </p>
        )}
      </div>
      {vendorKey === 'antigravity' && (
        <div className="border-t border-[var(--border-default)] pt-3">
          <p className="text-12 font-medium text-[var(--text-primary)]">
            {t('ccAgent.contextRingPanel.auto')}
          </p>
          <p className="mt-1 text-12 leading-relaxed text-[var(--text-secondary)]">
            {agyAutoCompactPct !== null
              ? t('ccAgent.contextRingPanel.agyAutoHelpCustomized', { pct: agyAutoCompactPct })
              : t('ccAgent.contextRingPanel.agyAutoHelp')}
          </p>
          {agyCompactAt > 0 && (
            <details className="mt-2 text-11 text-[var(--text-secondary)]">
              <summary className="cursor-pointer">{t('ccAgent.contextRingPanel.technical')}</summary>
              <p className="mt-1 leading-relaxed">
                {agyAutoCompactPct !== null
                  ? t('ccAgent.contextRingPanel.agyAutoDetailCustomized', {
                      tokens: formatTokenCount(agyCompactAt),
                      pct: agyAutoCompactPct,
                    })
                  : t('ccAgent.contextRingPanel.agyAutoDetail', {
                      tokens: formatTokenCount(agyCompactAt),
                    })}
              </p>
            </details>
          )}
        </div>
      )}
      {cacheStats && (cacheStats.lastTurnHitRate !== null || cacheStats.sessionHitRate !== null) && (
        <div
          data-testid="context-ring-cache-hit"
          className="border-t border-[var(--border-default)] pt-3 text-12"
        >
          <div className="flex items-center justify-between gap-3">
            <span className="font-medium text-[var(--text-primary)]">
              {t('ccAgent.contextRingPanel.cacheHitTitle')}
            </span>
            <span className="tabular-nums font-medium text-[var(--text-primary)]">
              {cacheStats.lastTurnHitRate !== null ? formatCachePercent(cacheStats.lastTurnHitRate) : '—'}
              {cacheStats.sessionHitRate !== null &&
                (cacheStats.lastTurnHitRate === null ||
                  formatCachePercent(cacheStats.sessionHitRate) !== formatCachePercent(cacheStats.lastTurnHitRate)) && (
                  <span className="ml-1.5 font-normal text-[var(--text-secondary)]">
                    {t('ccAgent.contextRingPanel.cacheHitAvg', {
                      rate: formatCachePercent(cacheStats.sessionHitRate),
                    })}
                  </span>
                )}
            </span>
          </div>
          {(cacheStats.lastTurnCacheRead > 0 || cacheStats.lastTurnCacheCreate > 0) && (
            <p className="mt-1 text-11 tabular-nums text-[var(--text-secondary)]">
              {t('ccAgent.contextRingPanel.cacheTokens', {
                read: formatTokenCount(cacheStats.lastTurnCacheRead),
                write: formatTokenCount(cacheStats.lastTurnCacheCreate),
              })}
            </p>
          )}
        </div>
      )}
      {vendorKey === 'codex' && (
        <div className="border-t border-[var(--border-default)] pt-3">
          <p className="text-12 font-medium text-[var(--text-primary)]">
            {t('ccAgent.contextRingPanel.auto')}
          </p>
          <p className="mt-1 text-12 leading-relaxed text-[var(--text-secondary)]">
            {t('ccAgent.contextRingPanel.autoHelp')}
          </p>
          {codexContext?.pendingApply && (
            <p className="mt-1 text-12 text-[var(--warning-fg)]">
              {t('ccAgent.layout.contextRing.codexPendingHint')}
            </p>
          )}
          <details className="mt-2 text-11 text-[var(--text-secondary)]">
            <summary className="cursor-pointer">{t('ccAgent.contextRingPanel.technical')}</summary>
            <p className="mt-1 leading-relaxed">
              {codexContext
                ? t('settings.providers.models.advanced.codexContextValues', {
                    total: codexContext.contextWindow.toLocaleString(appI18n.language),
                    usable: codexContext.usableContextWindow.toLocaleString(appI18n.language),
                    compact: codexContext.autoCompactTokenLimit.toLocaleString(appI18n.language),
                  })
                : t('settings.providers.models.advanced.codexContextUnknown')}
            </p>
            {codexContext && codexContext.autoCompactTokenLimit === codexAutoCompactCeiling(codexContext.contextWindow) && (
              <p className="mt-1 leading-relaxed">
                {t('settings.providers.models.advanced.compaction.codexCeiling', { max: CODEX_MAX_COMPACTION_PCT })}
              </p>
            )}
          </details>
        </div>
      )}
      {sessionId && !reportedOnly && !deviceId && !remoteHostId && (
        <ContextBreakdownSection
          sessionId={sessionId}
          deviceId={deviceId}
          remoteHostId={remoteHostId}
          contextTokens={usedTokens}
          contextWindow={contextWindow}
          inspectTrigger={contextInspection}
        />
      )}
    </div>
  );
  return { ringContent, details, tooltipText };
}
