import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Stack, useIsFocused, useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import { AppState, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { ChevronDown } from 'lucide-react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { useAuth } from '@/auth/AuthContext';
import { RecapTicket } from '@/recap/RecapTicket';
import { useDeviceLink } from '@/device-link/DeviceLinkContext';
import {
  AllComputersUsageDashboard,
  UsageDashboard,
  useUsageWidgetStore,
} from '@/widgets/UsageDashboard';
import { buildAllComputersUsageView } from '@/widgets/allComputersUsage';
import {
  type UsageComputerScope,
  type UsageWidgetStore,
  refreshUsageWidgets,
  usageStateForDevice,
  usageWidgetsSupported,
} from '@/widgets/usageWidgetSync';
import { LOCAL_PREFERENCE_QUOTA_ACCOUNT_TABS } from '@/widgets/quotaAccounts/preference';
import { QuotaAccountsPanel } from '@/widgets/quotaAccounts/QuotaAccountsPanel';
import { useQuotaAccounts } from '@/widgets/quotaAccounts/useQuotaAccounts';
import { FileBrowserSegmentedControl } from '@/session/FileBrowserSegmentedControl';
import { automaticUsageComputers } from '@/widgets/usageWidgetAutomatic';
import { UsageWidgetGuide } from '@/widgets/UsageWidgetGuide';
import { Text } from '@/components/AppText';
import { ErrorNotice } from '@/components/ErrorNotice';
import { MainWindowActionButton, MainWindowEmptyState } from '@/components/MobilePrimitives';
import { AnchoredPullDownMenu } from '@/platform/chrome/AnchoredPullDownMenu';
import { NativePullDownMenu, usesNativePullDownMenu, type NativePullDownAction } from '@/platform/chrome/NativePullDownMenu';
import { SimpleStackHeader, simpleScrollInsetProps, simpleScrollScreenSafeAreaEdges } from '@/platform/chrome';
import { useTheme } from '@/theme';
import { fontWeight, iconSize, spacing, textStyles } from '@/theme/tokens';
import { coldStartWithHomeUnderneath, goBackGuarded } from '@/utils/backGuard';

function UsageComputerMenu({ computers, scope, autoName, onSelect }: {
  computers: UsageWidgetStore['computers'];
  scope: UsageComputerScope;
  autoName?: string;
  onSelect(scope: UsageComputerScope): void;
}) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const Menu = usesNativePullDownMenu() ? NativePullDownMenu : AnchoredPullDownMenu;
  const selected = typeof scope === 'string' ? scope : `device:${scope.deviceId}`;
  const actions: NativePullDownAction[] = [
    { id: 'auto', title: t('devices.usageAutomatic'), subtitle: autoName },
    ...computers.map(computer => ({ id: `device:${computer.id}`, title: computer.name })),
    { id: 'all', title: t('devices.usageAllComputers') },
  ];
  const current = actions.find(action => action.id === selected)!;
  const label = current.subtitle ?? current.title;
  return (
    <Menu testID="usage.scopeSwitcher" style={styles.menu}
      actions={actions.map(action => ({ ...action, state: action.id === selected ? 'on' : 'off' }))}
      onAction={id => {
        if (id === selected) return;
        if (id === 'auto' || id === 'all') onSelect(id);
        else {
          const computer = computers.find(item => `device:${item.id}` === id);
          if (computer) onSelect({ deviceId: computer.id });
        }
      }}>
      <Pressable accessibilityRole="button" accessibilityLabel={[current.title, current.subtitle].filter(Boolean).join(', ')}
        style={styles.trigger}>
        <Text style={[styles.computerName, { color: colors.textPrimary }]} numberOfLines={1}>{label}</Text>
        <ChevronDown size={iconSize.sm} color={colors.textSecondary} accessible={false} />
      </Pressable>
    </Menu>
  );
}

export default function UsageScreen() {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const { initialized, isAuthenticated, accountGeneration, user } = useAuth();
  const router = useRouter();
  const navigation = useNavigation();
  const params = useLocalSearchParams<{ deviceId?: string | string[]; view?: string | string[]; viewRequestKey?: string }>();
  const requestedDeviceId = Array.isArray(params.deviceId) ? params.deviceId[0] : params.deviceId;
  const requestedView = (Array.isArray(params.view) ? params.view[0] : params.view) === 'usage' ? 'usage' : 'quota';
  const screenFocused = useIsFocused();
  const { invoke, readDeviceList, status } = useDeviceLink();
  const userId = user?.id ?? null;
  const store = useUsageWidgetStore();
  const [selectedScope, setSelectedScope] = useState<UsageComputerScope>(() => (
    requestedDeviceId ? { deviceId: requestedDeviceId } : 'auto'
  ));
  const computers = store?.computers ?? [];
  const showScopeSwitcher = computers.length >= 2;
  const scope = showScopeSwitcher && (typeof selectedScope === 'string'
    || computers.some(computer => computer.id === selectedScope.deviceId)) ? selectedScope : 'auto';
  const [refreshing, setRefreshing] = useState(false);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [appActive, setAppActive] = useState(() => AppState.currentState === 'active');

  useEffect(() => {
    if (!initialized || !isAuthenticated) return;
    const putHomeUnderneath = () => {
      const nextState = coldStartWithHomeUnderneath(navigation.getState?.(), 'usage');
      if (nextState) navigation.reset?.(nextState as never);
    };
    putHomeUnderneath();
    const stopFocus = navigation.addListener?.('focus', putHomeUnderneath);
    const stopState = (navigation.addListener as ((event: 'state', listener: () => void) => () => void) | undefined)?.('state', putHomeUnderneath);
    return () => {
      stopFocus?.();
      stopState?.();
    };
  }, [initialized, isAuthenticated, navigation]);

  useEffect(() => {
    if (requestedDeviceId) setSelectedScope({ deviceId: requestedDeviceId });
  }, [requestedDeviceId]);

  const mountedRef = useRef(true);
  const refreshSeqRef = useRef(0);
  const latestRef = useRef({
    invoke,
    readDeviceList,
    accountGeneration,
    userId,
    isAuthenticated,
    status,
    screenFocused,
    appActive,
  });
  latestRef.current = {
    invoke,
    readDeviceList,
    accountGeneration,
    userId,
    isAuthenticated,
    status,
    screenFocused,
    appActive,
  };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      refreshSeqRef.current += 1;
    };
  }, []);

  useEffect(() => {
    setAppActive(AppState.currentState === 'active');
    const subscription = AppState.addEventListener('change', (nextState) => {
      setAppActive(nextState === 'active');
    });
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    setSelectedScope(requestedDeviceId ? { deviceId: requestedDeviceId } : 'auto');
  }, [accountGeneration, userId, requestedDeviceId]);

  useEffect(() => {
    if (computers.length > 0 && scope !== selectedScope) setSelectedScope('auto');
  }, [computers.length, scope, selectedScope]);

  const runRefresh = useCallback(async (showSpinner: boolean) => {
    const current = latestRef.current;
    if (
      Platform.OS === 'web'
      || !current.isAuthenticated
      || !current.userId
      || current.status !== 'online'
      || !current.screenFocused
      || !current.appActive
    ) {
      return;
    }
    const generation = current.accountGeneration;
    const seq = ++refreshSeqRef.current;
    if (showSpinner) setRefreshing(true);
    const failed = new Set<string>();
    try {
      await refreshUsageWidgets(
        latestRef,
        generation,
        () => mountedRef.current && seq === refreshSeqRef.current,
        { scope },
        failed,
      );
      if (mountedRef.current && seq === refreshSeqRef.current) setRefreshFailed(failed.size > 0);
    } catch {
      if (mountedRef.current && seq === refreshSeqRef.current) setRefreshFailed(true);
    } finally {
      if (showSpinner && mountedRef.current && seq === refreshSeqRef.current) {
        setRefreshing(false);
      }
    }
  }, [scope]);

  useEffect(() => {
    if (
      Platform.OS === 'web'
      || !isAuthenticated
      || !userId
      || status !== 'online'
      || !screenFocused
      || !appActive
    ) {
      return;
    }
    void runRefresh(false);
    return () => {
      refreshSeqRef.current += 1;
      setRefreshing(false);
      setRefreshFailed(false);
    };
  }, [isAuthenticated, accountGeneration, userId, status, screenFocused, appActive, runRefresh]);

  const [tab, setTab] = useState<'quota' | 'usage'>(requestedView);
  useEffect(() => {
    setTab(requestedView);
  }, [requestedView, params.viewRequestKey]);
  const showQuotaAccounts = LOCAL_PREFERENCE_QUOTA_ACCOUNT_TABS && tab === 'quota';
  const quotaAccounts = useQuotaAccounts(showQuotaAccounts && screenFocused && appActive);
  const [pullingQuota, setPullingQuota] = useState(false);
  const [draggingAccount, setDraggingAccount] = useState(false);
  const refreshAllQuota = quotaAccounts.refreshAll;
  const [recapRefresh, setRecapRefresh] = useState(0);
  const handlePullRefresh = useCallback(() => {
    setRecapRefresh(n => n + 1);
    if (showQuotaAccounts) {
      setPullingQuota(true);
      void refreshAllQuota().finally(() => {
        if (mountedRef.current) setPullingQuota(false);
      });
    }
    void runRefresh(!showQuotaAccounts);
  }, [refreshAllQuota, runRefresh, showQuotaAccounts]);

  const allView = useMemo(() => scope === 'all' ? buildAllComputersUsageView(store) : null, [store, scope]);
  const rawStates = store?.rawStates ?? store?.states;
  const autoId = store?.autoDeviceId ?? (computers.length === 1 ? computers[0]?.id : undefined);
  const autoState = autoId ? rawStates?.[autoId] : undefined;
  const autoName = computers.find(computer => computer.id === autoId)?.name
    ?? (autoState?.kind === 'snapshot' ? autoState.deviceName : undefined);
  const standsInFor = scope === 'auto' ? automaticUsageComputers(store).standsInFor : undefined;
  const requestedRawState = !showScopeSwitcher && requestedDeviceId
    ? (rawStates?.[requestedDeviceId]
      ?? usageStateForDevice(store, isAuthenticated ? userId ?? undefined : undefined, requestedDeviceId)
      ?? undefined)
    : undefined;
  const singleId = typeof scope === 'object'
    ? scope.deviceId
    : requestedRawState && requestedDeviceId
      ? requestedDeviceId
      : autoId;
  const singleState = typeof scope === 'object'
    ? rawStates?.[scope.deviceId]
    : requestedRawState ?? autoState;
  const singleName = typeof scope === 'object'
    ? computers.find(computer => computer.id === scope.deviceId)?.name
      ?? (singleState?.kind === 'snapshot' ? singleState.deviceName : undefined)
    : requestedRawState && requestedDeviceId
      ? computers.find(computer => computer.id === requestedDeviceId)?.name
        ?? (requestedRawState.kind === 'snapshot' ? requestedRawState.deviceName : undefined)
      : autoName;
  const title = t('devices.usageTitle');
  const iosVersion = Platform.OS === 'ios' ? Number.parseInt(String(Platform.Version), 10) : 0;
  const canShowWidgetGuide = usageWidgetsSupported && (iosVersion >= 17 || Platform.OS === 'android');
  const [guideVisible, setGuideVisible] = useState(false);
  const instructions = Platform.OS === 'ios'
    ? t('devices.widgetGuideIOS', { picker: iosVersion >= 18 ? t('devices.widgetGuidePicker') : '+' })
    : t('devices.widgetGuideAndroid');
  const widgetGuideLabel = t('devices.widgetGuideAction');
  const widgetAction = useMemo(() => canShowWidgetGuide ? {
    label: widgetGuideLabel, onPress: () => setGuideVisible(true), testID: 'usage.widgetGuide',
  } : undefined, [canShowWidgetGuide, widgetGuideLabel]);
  const widgetToolbar = useMemo(() => Platform.OS === 'ios' && widgetAction ? (
    <Stack.Toolbar placement="right">
      <Stack.Toolbar.Button onPress={widgetAction.onPress} accessibilityLabel={widgetAction.label}>
        {widgetAction.label}
      </Stack.Toolbar.Button>
    </Stack.Toolbar>
  ) : undefined, [widgetAction]);

  const section = !LOCAL_PREFERENCE_QUOTA_ACCOUNT_TABS ? 'all' : showQuotaAccounts ? 'quota' : 'usage';
  const renderBody = () => {
    if (allView) {
      if (allView.snapshotCount > 0) {
        return <AllComputersUsageDashboard view={allView} section={section} />;
      }
      if (allView.outdatedDevices.length > 0 && allView.waitingDevices.length === 0) {
        return (
          <MainWindowEmptyState
            testID="usage.updateDesktop"
            title={t('devices.usageUpdateDesktopTitle')}
            copy={t('devices.usageUpdateDesktopCopy')}
          />
        );
      }
      if (refreshFailed) return refreshFailureNotice();
      return (
        <MainWindowEmptyState
          testID="usage.waiting"
          title={t('devices.usageWaitingTitle')}
          copy={t('devices.usageWaitingCopy')}
        />
      );
    }
    if (singleState?.kind === 'snapshot') {
      return <UsageDashboard key={singleId} snapshot={singleState.snapshot} name={singleName} section={section} />;
    }
    if (singleState?.kind === 'update-desktop') {
      return (
        <MainWindowEmptyState
          testID="usage.updateDesktop"
          title={t('devices.usageUpdateDesktopTitle')}
          copy={t('devices.usageUpdateDesktopCopy')}
        />
      );
    }
    if (refreshFailed) return refreshFailureNotice();
    return (
      <MainWindowEmptyState
        testID="usage.waiting"
        title={t('devices.usageWaitingTitle')}
        copy={t('devices.usageWaitingCopy')}
      />
    );
  };

  const refreshFailureNotice = () => (
    <ErrorNotice
      accessibilityRole="alert"
      testID="usage.refreshError"
      message={t('devices.list.syncFailed')}
      actions={(
        <MainWindowActionButton
          action={{
            busy: refreshing,
            label: t('devices.resources.retry'),
            onPress: () => { void runRefresh(true); },
            testID: 'usage.retry',
          }}
        />
      )}
    />
  );

  const computerView = <>
    {showScopeSwitcher
      ? <UsageComputerMenu computers={computers} scope={scope} autoName={autoName} onSelect={setSelectedScope} />
      : singleName && singleState?.kind === 'snapshot'
        ? <Text style={[styles.computerName, { color: colors.textPrimary }]} numberOfLines={1}>{singleName}</Text>
        : null}
    {standsInFor ? (
      <Text testID="usage.standsInFor" style={[styles.standsInFor, { color: colors.textSecondary }]}>
        {t('devices.usageAutomaticAway', { name: standsInFor })}
      </Text>
    ) : null}
    {!showQuotaAccounts && <RecapTicket device={typeof scope === 'object' ? scope.deviceId : undefined} refresh={recapRefresh} />}
    {renderBody()}
  </>;

  return (
    <SafeAreaView edges={simpleScrollScreenSafeAreaEdges()} style={{ flex: 1, backgroundColor: colors.surface }}>
      <SimpleStackHeader scrollEdge title={title} onBack={() => goBackGuarded(router)}
        action={Platform.OS === 'android' ? widgetAction : undefined}
        rightToolbar={widgetToolbar} />
      <ScrollView
        {...simpleScrollInsetProps}
        scrollEnabled={!draggingAccount}
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl
            refreshing={refreshing || pullingQuota}
            onRefresh={handlePullRefresh}
            tintColor={colors.textSecondary}
          />
        }
      >
        {LOCAL_PREFERENCE_QUOTA_ACCOUNT_TABS && (
          <FileBrowserSegmentedControl<'quota' | 'usage'>
            accessibilityLabel={title}
            onChange={setTab}
            options={[
              { value: 'quota', label: t('devices.quotaTab'), testID: 'usage.tab.quota' },
              { value: 'usage', label: t('devices.usageTab'), testID: 'usage.tab.usage' },
            ]}
            testID="usage.tabs"
            value={tab}
          />
        )}
        {showQuotaAccounts ? (
          <QuotaAccountsPanel state={quotaAccounts.state} onRefreshAccount={(id) => void quotaAccounts.refreshOne(id)}
            onReorder={quotaAccounts.reorder} onDragging={setDraggingAccount}>
            <View style={styles.others}>{computerView}</View>
          </QuotaAccountsPanel>
        ) : computerView}
      </ScrollView>
      {canShowWidgetGuide && <UsageWidgetGuide visible={guideVisible} instructions={instructions}
        lockScreenHint={Platform.OS === 'ios' ? t('devices.widgetGuideLockIOS') : undefined} onClose={() => setGuideVisible(false)} />}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  content: {
    padding: spacing.lg,
    gap: spacing.lg,
  },
  others: { gap: spacing.lg },
  menu: { alignSelf: 'flex-start', maxWidth: '100%', marginVertical: -spacing.sm },
  trigger: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  standsInFor: { ...textStyles.caption, marginTop: -spacing.md },
  computerName: { ...textStyles.body, fontWeight: fontWeight.semibold, flexShrink: 1 },
});
