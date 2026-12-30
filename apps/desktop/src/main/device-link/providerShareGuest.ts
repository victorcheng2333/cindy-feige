import {
  parseProviderShareInvitationIntent,
  parseProviderShareLink,
  type ProviderShareAcceptResult,
  type ProviderShareInvitationIntent,
  type ProviderShareLinkPreview,
  type ProviderShareListing,
  type ProviderShareReceived,
  type ProviderShareRequestState,
} from '@cindy/device-link';

import { activeOwnerScopeKey, getDataOwnerLifetime, getActiveDataOwnerPushStamp, isAppSessionBoundaryPending } from '../appSessionState.js';
import { isBlockedPluginAntigravityShare } from '../../shared/providerShare.js';
import { getActiveAuthRealm, getAuthState } from '../authManager.js';
import { getClientEndpoint } from '../clientEndpointsService.js';
import { createLogger } from '../logger.js';
import { onProviderShareAuthorityObservation } from './providerShareListContinuity.js';
import { throwIpcError } from '../utils/ipcValidate.js';
import { fetchIdentityCard, providerShareApi, providerShareHiddenByEncryptedOnly, providerShareOwnerKey, sha256Hex, resolveAgentNetProviderShareLink } from './providerShareApi.js';
import {
  crossRegionGetRequest,
  crossRegionLeave,
  crossRegionOfIntent,
  crossRegionPreview,
  crossRegionSendRequest,
  crossRegionWithdraw,
  getCrossRegionReceived,
  isCrossRegionShareListUnavailable,
  hasUnconfirmedCrossRegionReceivedList,
  getMembershipConfirmedCrossRegionReceivedRegions,
  getUnavailableCrossRegionShareIds,
  getConfirmedCrossRegionRegionBudgets,
  getConfirmedCrossRegionReceivedRegions,
  isCrossRegionReceivedComplete,
  isCrossRegionReceivedReady,
  ensureCrossRegionReceivedForFavorites,
  refreshProviderShareCrossRegion,
  retryCrossRegionReceivedForShare,
  restoreCrossRegionReceivedForRemoteGroup,
  waitForCrossRegionReceived,
  startProviderShareCrossRegion,
  stopProviderShareCrossRegion,
} from './providerShareCrossRegion.js';
import {
  forgetProviderShareGuestPrefs,
  isProviderShareCredentialConsentSkipped,
  retryProviderShareGuestPrefsRemovals,
  withProviderShareGuestLeave,
} from './providerShareGuestPrefs.js';
import { setProviderShareCredentialConsentFromIpc } from './providerShareGuestPrefsIpc.js';
import { invalidateProviderMetadataContinuity } from './providerMetadataContinuity.js';
import { resetStandbyCatalogBackoff } from './providerShareAvailabilityBackoff.js';
import { hasAgentNetProviderGuestRoute } from './agentNetSharing.js';
import {
  createProviderShareGuestCore,
  parseProviderShareAgentDeviceId,
} from './providerShareGuestCore.js';
import { createProviderShareGuestRequests } from './providerShareGuestRequestCore.js';

export {
  PROVIDER_SHARE_UNAVAILABLE_MESSAGE,
  isProviderShareRefusal,
  parseProviderShareAgentDeviceId,
  providerShareAgentDeviceId,
  type ProviderShareGuestEvents,
  type ProviderSharePeerRestartEvent,
} from './providerShareGuestCore.js';

const log = createLogger('provider-share:guest');

type Region = 'cn' | 'global';

interface ResolvedLink {
  intent: ProviderShareInvitationIntent;
  region: Region | null;
  v2?: ReturnType<typeof resolveAgentNetProviderShareLink>;
}

let loggedBlockedShareFingerprint = '';

function isolateBlockedReceivedShares(list: ProviderShareListing<ProviderShareReceived>): void {
  const blockedIds = new Set(
    list.filter(isBlockedPluginAntigravityShare).map(share => share.shareId),
  );
  const blockedFingerprint = [...blockedIds].sort().join(',');
  if (blockedFingerprint !== loggedBlockedShareFingerprint) {
    loggedBlockedShareFingerprint = blockedFingerprint;
    if (blockedIds.size > 0) {
      log.warn('isolated blocked plugin-shared Antigravity shares from received list', {
        count: blockedIds.size,
      });
    }
  }
  if (blockedIds.size === 0) return;
  for (let index = list.length - 1; index >= 0; index -= 1) {
    if (blockedIds.has(list[index]!.shareId)) list.splice(index, 1);
  }
  const unavailable = list.unavailableShareIds as string[] | undefined;
  if (!unavailable) return;
  for (let index = unavailable.length - 1; index >= 0; index -= 1) {
    if (blockedIds.has(unavailable[index]!)) unavailable.splice(index, 1);
  }
}

function listReceivedWithoutBlockedShares(): Promise<ProviderShareListing<ProviderShareReceived>> {
  const pending = providerShareApi.listReceived();
  void pending.then(isolateBlockedReceivedShares, () => undefined);
  return pending;
}

function crossRegionReceivedWithoutBlockedShares(): ProviderShareReceived[] {
  return getCrossRegionReceived().filter((share) => !isBlockedPluginAntigravityShare(share));
}

function crossRegionUnavailableWithoutBlockedShares(): string[] {
  const blockedIds = new Set(
    getCrossRegionReceived().filter(isBlockedPluginAntigravityShare).map((share) => share.shareId),
  );
  return getUnavailableCrossRegionShareIds().filter(id => !blockedIds.has(id));
}

const guest = createProviderShareGuestCore({
  isAuthenticated: () => getAuthState().isAuthenticated,
  authRealm: () => getActiveAuthRealm(),
  isBoundaryPending: () => isAppSessionBoundaryPending(),
  ownerScopeKey: () => activeOwnerScopeKey(),
  ownerLifetime: () => getDataOwnerLifetime(),
  ownerPushStamp: () => getActiveDataOwnerPushStamp(),
  shareOwnerKey: () => providerShareOwnerKey(),
  hiddenByEncryptedOnly: shareId => providerShareHiddenByEncryptedOnly(shareId),
  listReceived: () => listReceivedWithoutBlockedShares(),
  onAuthorityObservation: listener => onProviderShareAuthorityObservation(listener),
  crossRegion: {
    received: () => crossRegionReceivedWithoutBlockedShares(),
    isShareListUnavailable: shareId => isCrossRegionShareListUnavailable(shareId),
    hasUnconfirmedReceivedList: () => hasUnconfirmedCrossRegionReceivedList(),
    membershipConfirmedRegions: () => getMembershipConfirmedCrossRegionReceivedRegions(),
    unavailableShareIds: () => crossRegionUnavailableWithoutBlockedShares(),
    confirmedRegionBudgets: () => getConfirmedCrossRegionRegionBudgets(),
    confirmedRegions: () => getConfirmedCrossRegionReceivedRegions(),
    isReceivedComplete: () => isCrossRegionReceivedComplete(),
    isReceivedReady: () => isCrossRegionReceivedReady(),
    ensureReceivedForFavorites: regions => ensureCrossRegionReceivedForFavorites(regions),
    retryReceivedForShare: shareId => retryCrossRegionReceivedForShare(shareId),
    restoreReceivedForRemoteGroup: shareIds => restoreCrossRegionReceivedForRemoteGroup(shareIds),
    waitForReceived: () => waitForCrossRegionReceived(),
    start: (events, options) => startProviderShareCrossRegion(events, options),
    stop: () => stopProviderShareCrossRegion(),
  },
  prefs: {
    isCredentialConsentSkipped: (shareId, mode) => isProviderShareCredentialConsentSkipped(shareId, mode ?? 'quiet'),
    retryRemovals: retryProviderShareGuestPrefsRemovals,
  },
  invalidateMetadata: (...args) => invalidateProviderMetadataContinuity(...args),
  resetStandbyBackoff: options => resetStandbyCatalogBackoff(options),
  hasGuestRoute: (shareId, memberId, hostDeviceId) => hasAgentNetProviderGuestRoute(shareId, memberId, hostDeviceId),
});

export const {
  providerShareReceivedChangeSequence,
  providerShareReceivedRevision,
  providerShareAccessEpoch,
  onProviderShareReceivedChanged,
  notifyReceivedShareCatalogChanged,
  onReceivedShareCatalogChanged,
  onProviderSharePeerRestart,
  getConfirmedReceivedShareIds,
  assertReceivedShareNotRemoved,
  isReceivedShareExplicitlyLeft,
  receivedShareRemoved,
  findReceivedShare,
  receivedShareCredentialTrustInfo,
  skipsReceivedShareCredentialConsent,
  findReceivedShareForExecution,
  resolveRemoteAgentTarget,
  resolveRemoteAgentTargetWhenReady,
  captureProviderShareGroupRecovery,
  startProviderShareGuest,
  refreshReceivedShares,
  refreshReceivedSharesAfterCurrent,
  wakeReceivedShareRefresh,
  noteProviderShareAccessFailure,
  getReceivedShares,
  isReceivedSharesReady,
  providerShareDirectoryRegion,
  getReceivedSharesSnapshot,
} = guest;

export function stopProviderShareGuest(): void {
  loggedBlockedShareFingerprint = '';
  guest.stopProviderShareGuest();
}

export async function trustReceivedShareCredentialConsent(agentDeviceId: string): Promise<void> {
  const rt = guest.requireSession();
  const shareId = parseProviderShareAgentDeviceId(agentDeviceId);
  if (shareId === null) throwIpcError('NOT_FOUND', 'This shared provider is no longer available');
  const share = receivedShareCredentialTrustInfo(agentDeviceId) ? findReceivedShare(shareId) : null;
  if (!share || !rt.current()) throwIpcError('NOT_FOUND', 'This shared provider is no longer available');
  await setProviderShareCredentialConsentFromIpc(shareId, providerShareDirectoryRegion(share), true);
  if (!rt.current() || !skipsReceivedShareCredentialConsent(agentDeviceId)) {
    throwIpcError('INTERNAL', 'Failed to save provider share credential consent');
  }
}

export async function resolveProviderShareLink(input: string | ProviderShareInvitationIntent): Promise<ResolvedLink> {
  const v2 = typeof input === 'string' ? resolveAgentNetProviderShareLink(input) : null;
  if (v2) return { intent: { invitation: v2.invitation, server: '' }, region: null, v2 };
  const intent = typeof input === 'string'
    ? parseProviderShareInvitationIntent(input) ?? parseProviderShareLink(input)
    : input;
  if (!intent) throwIpcError('INVALID_PARAMS', 'Invalid provider share link');
  const region = await crossRegionOfIntent(intent, getClientEndpoint('deviceLinkApiBaseUrl'));
  return { intent, region };
}

const requests = createProviderShareGuestRequests({
  session: () => guest.requireSession(),
  resolveLink: async (link) => {
    const { intent, region, v2 } = await resolveProviderShareLink(link);
    return { invitation: intent.invitation, region, ...(v2 ? { api: v2.api, ...(v2.identityCard ? { identityCard: v2.identityCard } : {}) } : {}) };
  },
  api: {
    preview: invitation => providerShareApi.preview(invitation),
    sendRequest: (invitation, card) => providerShareApi.sendRequest(invitation, card),
    getRequest: requestId => providerShareApi.getRequest(requestId),
    withdraw: requestId => providerShareApi.withdraw(requestId),
    acceptInvitation: memberId => providerShareApi.acceptInvitation(memberId),
    leave: memberId => providerShareApi.leave(memberId),
  },
  identityCard: invitation => fetchIdentityCard('share-request', sha256Hex(invitation)),
  crossRegion: {
    preview: (region, invitation) => crossRegionPreview(region, invitation),
    sendRequest: (region, invitation) => crossRegionSendRequest(region, invitation),
    getRequest: (region, requestId, token) => crossRegionGetRequest(region, requestId, token),
    withdraw: (region, requestId, token) => crossRegionWithdraw(region, requestId, token),
    leave: (memberId, onLeft) => crossRegionLeave(memberId, onLeft),
    refresh: region => refreshProviderShareCrossRegion(region),
    waitForReceived: () => waitForCrossRegionReceived(),
  },
  refreshReceived: reason => refreshReceivedShares(reason),
  refreshReceivedAfterCurrent: reason => refreshReceivedSharesAfterCurrent(reason),
  prefs: {
    withLeave: (shareId, leave) => withProviderShareGuestLeave(shareId, leave),
    forget: shareId => forgetProviderShareGuestPrefs(shareId),
    setCredentialConsent: (shareId, region, skip) => setProviderShareCredentialConsentFromIpc(shareId, region, skip),
    credentialConsentSkipped: shareId => isProviderShareCredentialConsentSkipped(shareId),
  },
  findReceivedShare: shareId => findReceivedShare(shareId),
  directoryRegion: share => providerShareDirectoryRegion(share),
  warn: (message, meta) => log.warn(message, meta),
});

export function previewProviderShare(link: string | ProviderShareInvitationIntent): Promise<ProviderShareLinkPreview> {
  return requests.preview(link);
}

export const receiveRemoteProviderShare = requests.receiveRemote;

export function sendProviderShareRequest(link: string | ProviderShareInvitationIntent): Promise<ProviderShareRequestState> {
  return requests.send(link);
}

export function getProviderShareRequest(requestId: string): Promise<ProviderShareRequestState> {
  return requests.get(requestId);
}

export function withdrawProviderShareRequest(requestId: string): Promise<void> {
  return requests.withdraw(requestId);
}

export function acceptProviderShareInvitation(memberId: string): Promise<ProviderShareAcceptResult> {
  return requests.acceptInvitation(memberId);
}

export function leaveProviderShare(memberId: string): Promise<void> {
  return requests.leave(memberId);
}

export function setReceivedShareCredentialConsent(shareId: string, skip: boolean): Promise<{ skip: boolean }> {
  return requests.setCredentialConsent(shareId, skip);
}
