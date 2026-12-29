import { Channel } from '@tauri-apps/api/core'

import { validateCustomTargetUrl } from '@/utils/custom-url'
import { sanitizeErrorMessage } from '@/utils/sanitize-sensitive'

import type { IpInfo } from './api'
import {
  cancelServiceBatch as cmdCancelServiceBatch,
  checkServiceBatch as cmdCheckServiceBatch,
  getUnlockItems as cmdGetUnlockItems,
  type ServiceBatchEvent_Deserialize,
  type ServiceTargetRequest,
  type UnlockItem_Serialize,
} from './cmds'
import delayManager from './delay'
import {
  clearDiagnosticHistoryStorage,
  generateStableTargetId,
  hashNodeIdentityKey,
  loadCustomTargets,
  loadDiagnosticHistory,
  loadFavoriteNodes,
  loadHistoryEnabled,
  loadLegacyUnlockResults,
  saveCustomTargets,
  saveDiagnosticHistory,
  saveFavoriteNodes,
  saveHistoryEnabled,
  toSanitizedIpSummary,
  toSanitizedServiceSummaries,
} from './diagnostic-storage'
import {
  buildTargetSetKey,
  DEFAULT_FUNCTIONAL_TARGET_IDS,
  DEFAULT_LATENCY_TEST_URL,
  DIAGNOSTIC_COMPARABLE_WINDOW_MS,
  type DiagnosticBatchStatus,
  type DnsConsistencyState,
  type ExitAttribution,
  type FavoriteNodeRecord,
  isServiceOutcomeRetryable,
  type JointDelayState,
  type NodeDelaySample,
  type NodeDiagnosticSnapshot,
  type SanitizedDiagnosticHistoryEntry,
  type ServiceCategory,
  type ServiceExitEvidence,
  type ServiceObservation,
  type ServiceOutcome,
  type ServiceTargetDef,
} from './diagnostic-types'
import { ipCheckController, type IpCheckContext } from './ip-check-controller'

const TARGET_LATENCY_SAMPLES = 3
const MAX_LATENCY_ATTEMPTS = 3
const DELAY_PROBE_TIMEOUT_MS = 5_000

export interface DiagnosticState {
  initialized: boolean
  context: IpCheckContext | null
  ipObservedAtMs: number | null
  ipObservations: readonly IpInfo[]
  ipIsLoading: boolean
  ipIsStale: boolean
  ipIsDebouncing: boolean
  ipError: string | null
  ipErrorCode: string | null
  targets: readonly ServiceTargetDef[]
  selectedTargetIds: readonly string[]
  targetSetKey: string
  targetSetVersion: number
  serviceResults: Record<string, ServiceObservation>
  loadingTargetIds: readonly string[]
  batchStatus: DiagnosticBatchStatus
  activeBatchId: string | null
  batchError: string | null
  jointDelay: JointDelayState
  nodeSnapshots: Record<string, NodeDiagnosticSnapshot>
  favorites: Record<string, FavoriteNodeRecord>
  historyEnabled: boolean
  history: readonly SanitizedDiagnosticHistoryEntry[]
  dnsState: DnsConsistencyState
  delayTestUrl: string
}

export type IpControllerLike = Pick<
  typeof ipCheckController,
  'subscribe' | 'getSnapshot' | 'refresh'
>

export interface DiagnosticControllerDeps {
  ipController?: IpControllerLike
  getUnlockItems?: () => Promise<UnlockItem_Serialize[]>
  checkServiceBatch?: (
    batchId: string,
    targets: ServiceTargetRequest[],
    onEvent: (event: ServiceBatchEvent_Deserialize) => void,
  ) => Promise<UnlockItem_Serialize[]>
  cancelServiceBatch?: (batchId: string) => Promise<boolean>
  delayProbe?: (
    apiName: string,
    url: string,
    timeoutMs: number,
    providerName?: string,
  ) => Promise<{ delay: number }>
  dnsProbe?: () => Promise<{ resolverSummary: string | null; note: string }>
  now?: () => number
  isOnline?: () => boolean
}

const mapRawCategory = (raw: string): ServiceCategory => {
  switch (raw) {
    case 'ai':
    case 'dev':
    case 'media':
    case 'social':
    case 'custom':
    case 'other':
      return raw
    default:
      return 'other'
  }
}

const mapRawOutcome = (raw: string): ServiceOutcome => {
  switch (raw) {
    case 'pending':
    case 'available':
    case 'restricted':
    case 'web_reachable':
    case 'region_only':
    case 'challenge':
    case 'login_required':
    case 'forbidden':
    case 'rate_limited':
    case 'error_tls':
    case 'error_dns':
    case 'error_timeout':
    case 'error_network':
    case 'cancelled':
      return raw
    default:
      return 'error_network'
  }
}

const IDLE_JOINT_DELAY: JointDelayState = {
  status: 'idle',
  validSamples: 0,
  targetSamples: TARGET_LATENCY_SAMPLES,
  attempts: 0,
  maxAttempts: MAX_LATENCY_ATTEMPTS,
  error: null,
}

const runtimeEpochOf = (ctx: IpCheckContext | null): string | null =>
  ctx
    ? JSON.stringify([
        ctx.profileUid ?? '',
        ctx.profileRevision,
        ctx.runningMode ?? '',
        ctx.coreEpoch,
        ctx.proxyPort ?? 0,
      ])
    : null

const getValidRecentSamples = (
  samples: readonly NodeDelaySample[],
  delayTestUrl: string,
  nowMs: number,
): NodeDelaySample[] => {
  const normalizedUrl = delayTestUrl.trim()
  return samples.filter(
    (sample) =>
      sample.delay > 0 &&
      Number.isFinite(sample.delay) &&
      sample.delay < 1e5 &&
      sample.time > 0 &&
      nowMs - sample.time <= DIAGNOSTIC_COMPARABLE_WINDOW_MS &&
      (!normalizedUrl || sample.testUrl.trim() === normalizedUrl),
  )
}

const mergeNodeSamples = (
  samples: readonly NodeDelaySample[],
  recordId: string | null,
  url: string,
) => {
  const merged = [
    ...samples,
    ...delayManager.nodeSamples(recordId, url),
  ].filter((s) => s.testUrl === url)
  return [...new Set(merged)].sort((a, b) => a.time - b.time).slice(-10)
}

const unconfirmedExitEvidence = (): ServiceExitEvidence => ({
  status: 'unconfirmed',
  family: 'unknown',
  observedExitIp: null,
  basis: 'proxy_loopback_only',
})

const toServiceObservation = (
  item: UnlockItem_Serialize,
  identityKey: string | null,
  attribution: ExitAttribution | null,
  nowMs: number,
  meta: { urlVersion?: number; batchId?: string; runSeq?: number } = {},
): ServiceObservation => {
  const outcome = mapRawOutcome(item.outcome)
  const checkedAtMs = item.checked_at_ms ?? nowMs
  const retryAfterSecs = item.retry_after_secs ?? null
  const confirmedEcho =
    item.exit_proof === 'target_echoed_ip' &&
    (item.exit_family === 'ipv4' || item.exit_family === 'ipv6') &&
    typeof item.observed_exit_ip === 'string' &&
    item.observed_exit_ip.trim().length > 0
  const exitEvidence: ServiceExitEvidence = confirmedEcho
    ? {
        status: 'confirmed',
        family: item.exit_family as 'ipv4' | 'ipv6',
        observedExitIp: item.observed_exit_ip,
        basis: 'target_echoed_ip',
      }
    : unconfirmedExitEvidence()

  return {
    targetId: item.id,
    name: item.name,
    category: mapRawCategory(item.category),
    goal:
      item.goal === 'web_reachability'
        ? 'web_reachability'
        : 'feature_availability',
    outcome,
    status: item.status,
    region: item.region ?? null,
    checkTime: item.check_time ?? null,
    checkedAtMs,
    expiresAtMs: checkedAtMs + DIAGNOSTIC_COMPARABLE_WINDOW_MS,
    latencyMs: item.latency_ms ?? null,
    verificationScope: item.verification_scope ?? null,
    evidenceDetail: item.evidence_detail ?? null,
    retryAfterSecs,
    retryAfterUntilMs:
      outcome === 'rate_limited' &&
      retryAfterSecs !== null &&
      retryAfterSecs > 0
        ? nowMs + retryAfterSecs * 1000
        : null,
    httpStatus: item.http_status ?? null,
    identityKey,
    attribution,
    batchId: meta.batchId ?? null,
    runSeq: meta.runSeq ?? null,
    exitEvidence,
    urlVersion: meta.urlVersion,
    legacyPendingRetest: false,
  }
}

const computeBatchStatus = (
  results: readonly ServiceObservation[],
): DiagnosticBatchStatus => {
  if (results.length === 0) return 'untested'
  if (results.every((r) => r.outcome === 'cancelled')) return 'cancelled'
  const confirmed = results.filter(
    (r) =>
      r.outcome === 'available' ||
      r.outcome === 'restricted' ||
      r.outcome === 'web_reachable',
  ).length
  if (confirmed === results.length) return 'success'
  if (confirmed > 0) return 'partial'
  if (results.some((r) => r.outcome === 'cancelled')) return 'cancelled'
  return 'failed'
}

export const createDiagnosticController = (
  deps: DiagnosticControllerDeps = {},
) => {
  const ipController = deps.ipController ?? ipCheckController
  const fetchBuiltinItems = deps.getUnlockItems ?? cmdGetUnlockItems
  const invokeBatch =
    deps.checkServiceBatch ??
    (async (batchId, targets, onEvent) => {
      const channel = new Channel<ServiceBatchEvent_Deserialize>((event) => {
        onEvent(event)
      })
      return cmdCheckServiceBatch(batchId, targets, channel)
    })
  const invokeCancel = deps.cancelServiceBatch ?? cmdCancelServiceBatch
  const invokeDelayProbe =
    deps.delayProbe ??
    ((apiName, url, timeoutMs, providerName) =>
      delayManager.unifiedDelayCheck(apiName, url, timeoutMs, providerName))
  const now = deps.now ?? Date.now
  const isOnline =
    deps.isOnline ??
    (() =>
      typeof navigator === 'undefined' || typeof navigator.onLine !== 'boolean'
        ? true
        : navigator.onLine)

  let jointSeq = 0
  let unsubSamples: (() => void) | null = null
  let activeSeq = 0
  let delaySeq = 0
  let delayAbortController: AbortController | null = null
  let initPromise: Promise<void> | null = null
  let unsubIp: (() => void) | null = null
  let disposed = false

  const initialIpSnap = ipController.getSnapshot()
  const initialCustomTargets = loadCustomTargets()
  const initialHistoryEnabled = loadHistoryEnabled()

  let state: DiagnosticState = {
    initialized: false,
    context: initialIpSnap.context,
    ipObservedAtMs: initialIpSnap.data?.observedAt ?? null,
    ipObservations: initialIpSnap.data?.observations ?? [],
    ipIsLoading: initialIpSnap.isLoading,
    ipIsStale: initialIpSnap.isStale,
    ipIsDebouncing: initialIpSnap.isDebouncing,
    ipError: initialIpSnap.error
      ? sanitizeErrorMessage(initialIpSnap.error)
      : null,
    ipErrorCode: initialIpSnap.errorCode,
    targets: initialCustomTargets,
    selectedTargetIds: DEFAULT_FUNCTIONAL_TARGET_IDS,
    targetSetKey: buildTargetSetKey(DEFAULT_FUNCTIONAL_TARGET_IDS),
    targetSetVersion: 1,
    serviceResults: {},
    loadingTargetIds: [],
    batchStatus: 'untested',
    activeBatchId: null,
    batchError: null,
    jointDelay: IDLE_JOINT_DELAY,
    nodeSnapshots: {},
    favorites: loadFavoriteNodes(),
    historyEnabled: initialHistoryEnabled,
    history: initialHistoryEnabled ? loadDiagnosticHistory(now()) : [],
    dnsState: {
      status: 'untested',
      consented: false,
      checkedAtMs: null,
      exitCountryCode: null,
      resolverSummary: null,
      note: null,
    },
    delayTestUrl: DEFAULT_LATENCY_TEST_URL,
  }

  const listeners = new Set<() => void>()
  const emit = () => {
    listeners.forEach((listener) => listener())
  }

  const updateState = (patch: Partial<DiagnosticState>) => {
    state = { ...state, ...patch }
    emit()
  }

  const cancelInFlightSilently = (batchId: string | null) => {
    if (!batchId) return
    void invokeCancel(batchId).catch(() => {
      // Best-effort backend cancellation; local sequence guard drops late events.
    })
  }

  const abortActiveDelay = () => {
    delaySeq += 1
    if (delayAbortController) {
      delayAbortController.abort()
      delayAbortController = null
    }
  }

  const recordHistoryIfEnabled = (
    context: IpCheckContext | null,
    ipObservations: readonly IpInfo[],
    services: Record<string, ServiceObservation>,
    targetSetKey: string,
  ) => {
    if (!state.historyEnabled) return
    const ts = now()
    const entry: SanitizedDiagnosticHistoryEntry = {
      id: `diag-${ts}-${Math.random().toString(36).slice(2, 7)}`,
      recordedAtMs: ts,
      nodeFingerprint:
        context?.attribution.attributable && context.attribution.nodeKey
          ? hashNodeIdentityKey(context.attribution.nodeKey)
          : null,
      mode: context?.mode ?? 'unknown',
      attributable: Boolean(context?.attribution.attributable),
      targetSetKey,
      ipSummaries: ipObservations.map(toSanitizedIpSummary),
      services: toSanitizedServiceSummaries(Object.values(services)),
    }
    const nextHistory = saveDiagnosticHistory([entry, ...state.history], ts)
    updateState({ history: nextHistory })
  }

  const upsertNodeSnapshot = (
    context: IpCheckContext | null,
    ipObservations: readonly IpInfo[],
    serviceResults: Record<string, ServiceObservation>,
    overrideDelaySamples?: readonly NodeDelaySample[],
  ) => {
    if (!context?.attribution.attributable || !context.attribution.nodeKey) {
      return state.nodeSnapshots
    }
    const nodeKey = context.attribution.nodeKey
    const existing = state.nodeSnapshots[nodeKey]
    const ts = now()
    const matchingServices: Record<string, ServiceObservation> = {}
    for (const [id, obs] of Object.entries(serviceResults)) {
      if (obs.identityKey === context.identityKey && !obs.legacyPendingRetest) {
        matchingServices[id] = obs
      }
    }
    const samples =
      overrideDelaySamples ??
      (existing?.identityKey === context.identityKey
        ? existing.delaySamples
        : [])
    const combined = mergeNodeSamples(
      samples,
      context.attribution.recordId,
      state.delayTestUrl,
    )
    const nextSnapshot: NodeDiagnosticSnapshot = {
      nodeKey,
      nodeName: context.attribution.nodeName ?? nodeKey,
      profileUid: context.profileUid,
      identityKey: context.identityKey,
      attribution: context.attribution,
      observedAtMs: ts,
      expiresAtMs: ts + DIAGNOSTIC_COMPARABLE_WINDOW_MS,
      ipObservations,
      serviceResults: matchingServices,
      targetSetKey: state.targetSetKey,
      selectedTargetIds: state.selectedTargetIds,
      delayTestUrl: state.delayTestUrl,
      delaySamples: combined,
    }
    return { ...state.nodeSnapshots, [nodeKey]: nextSnapshot }
  }

  const syncFromIpController = () => {
    if (disposed) return
    const ipSnap = ipController.getSnapshot()
    const prevEpoch = runtimeEpochOf(state.context)
    const nextEpoch = runtimeEpochOf(ipSnap.context)
    const epochChanged =
      prevEpoch !== null && nextEpoch !== null && prevEpoch !== nextEpoch

    const prevIdentity = state.context?.identityKey ?? null
    const nextIdentity = ipSnap.context?.identityKey ?? null
    const identityChanged =
      prevIdentity !== null &&
      nextIdentity !== null &&
      prevIdentity !== nextIdentity

    const routeChanged =
      state.context?.attribution.nodeKey !== ipSnap.context?.attribution.nodeKey
    if (identityChanged || epochChanged) jointSeq++
    if (epochChanged) {
      // Profile, port, runningMode, or coreEpoch changed: invalidate all snapshots and
      // delay sample history while preserving user favorites and custom target definitions.
      const prevBatchId = state.activeBatchId
      activeSeq += 1
      cancelInFlightSilently(prevBatchId)
      abortActiveDelay()
      delayManager.clearSampleHistory()

      const nextIpObservations =
        ipSnap.data &&
        ipSnap.context &&
        ipSnap.dataIdentityKey === ipSnap.context.identityKey
          ? ipSnap.data.observations
          : []

      updateState({
        context: ipSnap.context,
        ipObservedAtMs:
          nextIpObservations.length > 0
            ? (ipSnap.data?.observedAt ?? null)
            : null,
        ipObservations: nextIpObservations,
        ipIsLoading: ipSnap.isLoading,
        ipIsStale: ipSnap.isStale,
        ipIsDebouncing: ipSnap.isDebouncing,
        ipError: ipSnap.error ? sanitizeErrorMessage(ipSnap.error) : null,
        ipErrorCode: ipSnap.errorCode,
        nodeSnapshots: {},
        serviceResults: {},
        loadingTargetIds: [],
        activeBatchId: null,
        batchStatus: prevBatchId ? 'cancelled' : 'untested',
        batchError: null,
        jointDelay: IDLE_JOINT_DELAY,
      })
      return
    }

    if (identityChanged || routeChanged) {
      // Same-epoch A -> B switch: invalidate in-flight batch and delay probes, drop late
      // callbacks, and only restore a cached snapshot whose identityKey matches exactly.
      const prevBatchId = state.activeBatchId
      activeSeq += 1
      cancelInFlightSilently(prevBatchId)
      abortActiveDelay()

      const nextNodeKey = ipSnap.context?.attribution.attributable
        ? ipSnap.context.attribution.nodeKey
        : null
      const candidateSnapshot =
        nextNodeKey && state.nodeSnapshots[nextNodeKey]
          ? state.nodeSnapshots[nextNodeKey]
          : null
      const restoredSnapshot =
        candidateSnapshot && candidateSnapshot.identityKey === nextIdentity
          ? candidateSnapshot
          : null

      const nextIpObservations =
        ipSnap.data &&
        ipSnap.context &&
        ipSnap.dataIdentityKey === ipSnap.context.identityKey
          ? ipSnap.data.observations
          : []

      updateState({
        context: ipSnap.context,
        ipObservedAtMs:
          nextIpObservations.length > 0
            ? (ipSnap.data?.observedAt ?? null)
            : null,
        ipObservations: nextIpObservations,
        ipIsLoading: ipSnap.isLoading,
        ipIsStale: ipSnap.isStale,
        ipIsDebouncing: ipSnap.isDebouncing,
        ipError: ipSnap.error ? sanitizeErrorMessage(ipSnap.error) : null,
        ipErrorCode: ipSnap.errorCode,
        nodeSnapshots:
          nextIpObservations.length && ipSnap.context
            ? upsertNodeSnapshot(
                ipSnap.context,
                nextIpObservations,
                restoredSnapshot?.serviceResults ?? {},
              )
            : state.nodeSnapshots,
        serviceResults: restoredSnapshot
          ? { ...restoredSnapshot.serviceResults }
          : {},
        loadingTargetIds: [],
        activeBatchId: null,
        batchStatus: prevBatchId
          ? 'cancelled'
          : restoredSnapshot
            ? computeBatchStatus(Object.values(restoredSnapshot.serviceResults))
            : 'untested',
        batchError: null,
        jointDelay: IDLE_JOINT_DELAY,
      })
      return
    }

    const matchingIpData =
      ipSnap.data &&
      ipSnap.context &&
      ipSnap.dataIdentityKey === ipSnap.context.identityKey
        ? ipSnap.data
        : null
    const ipObservations = matchingIpData ? matchingIpData.observations : []
    const nextSnapshots =
      matchingIpData && ipSnap.context?.attribution.attributable
        ? upsertNodeSnapshot(
            ipSnap.context,
            ipObservations,
            state.serviceResults,
          )
        : state.nodeSnapshots

    updateState({
      context: ipSnap.context,
      ipObservedAtMs: matchingIpData?.observedAt ?? null,
      ipObservations,
      ipIsLoading: ipSnap.isLoading,
      ipIsStale: ipSnap.isStale,
      ipIsDebouncing: ipSnap.isDebouncing,
      ipError: ipSnap.error ? sanitizeErrorMessage(ipSnap.error) : null,
      ipErrorCode: ipSnap.errorCode,
      nodeSnapshots: nextSnapshots,
    })
  }

  const ensureIpSubscribed = () => {
    if (!unsubIp && !disposed) {
      unsubIp = ipController.subscribe(syncFromIpController)
      unsubSamples = delayManager.subscribeSamples((recordId) => {
        if (
          !state.context?.attribution.attributable ||
          state.context.attribution.recordId !== recordId
        )
          return
        updateState({
          nodeSnapshots: upsertNodeSnapshot(
            state.context,
            state.ipObservations,
            state.serviceResults,
          ),
        })
      })
      syncFromIpController()
    }
  }

  const init = async (): Promise<void> => {
    ensureIpSubscribed()
    if (state.initialized) return
    if (initPromise) return initPromise

    initPromise = (async () => {
      try {
        const builtins = await fetchBuiltinItems()
        const builtinTargets: ServiceTargetDef[] = builtins.map((item) => ({
          id: item.id,
          name: item.name,
          category: mapRawCategory(item.category),
          goal:
            item.goal === 'web_reachability'
              ? 'web_reachability'
              : 'feature_availability',
          isCustom: false,
        }))
        const customTargets = loadCustomTargets()
        const allTargets = [...builtinTargets, ...customTargets]
        const legacyResults = loadLegacyUnlockResults(allTargets)

        const mergedSelected = state.selectedTargetIds.filter((id) =>
          allTargets.some(
            (target) =>
              target.id === id && target.goal === 'feature_availability',
          ),
        )
        const selectedTargetIds =
          mergedSelected.length > 0
            ? mergedSelected
            : allTargets
                .filter((t) => DEFAULT_FUNCTIONAL_TARGET_IDS.includes(t.id))
                .map((t) => t.id)

        updateState({
          initialized: true,
          targets: allTargets,
          selectedTargetIds,
          targetSetKey: buildTargetSetKey(selectedTargetIds),
          serviceResults:
            Object.keys(state.serviceResults).length > 0
              ? state.serviceResults
              : legacyResults,
        })
      } catch (err) {
        updateState({
          initialized: true,
          batchError: sanitizeErrorMessage(err) || 'Failed to load targets',
        })
      } finally {
        initPromise = null
      }
    })()

    return initPromise
  }

  const runServiceCheck = async (
    targetIds?: readonly string[],
  ): Promise<ServiceObservation[]> => {
    ensureIpSubscribed()
    if (disposed) return []

    const requestedIds = targetIds
      ? [...new Set(targetIds)]
      : state.targets.map((target) => target.id)
    const targetMap = new Map(state.targets.map((t) => [t.id, t]))
    const validTargets = requestedIds
      .map((id) => targetMap.get(id))
      .filter((t): t is ServiceTargetDef => Boolean(t))

    if (validTargets.length === 0) return []
    if (!isOnline()) {
      updateState({
        batchStatus: 'failed',
        batchError: 'Network is offline',
      })
      return []
    }
    if (!state.context?.hasProxyPort) {
      updateState({
        batchStatus: 'failed',
        batchError: 'Local proxy port is unavailable',
      })
      return []
    }

    const ts = now()
    // Respect per-target 429 Retry-After cooldown windows.
    const runnableTargets = validTargets.filter((target) => {
      const existing = state.serviceResults[target.id]
      if (
        existing?.outcome === 'rate_limited' &&
        existing.retryAfterUntilMs !== null &&
        existing.retryAfterUntilMs > ts
      ) {
        return false
      }
      return true
    })

    if (runnableTargets.length === 0) {
      updateState({
        batchError:
          'Selected targets are cooling down due to rate limiting (429)',
      })
      return []
    }

    const prevBatchId = state.activeBatchId
    cancelInFlightSilently(prevBatchId)

    activeSeq += 1
    const seq = activeSeq
    const requestIdentityKey = state.context.identityKey
    const requestContext = state.context
    const requestAttribution = state.context.traceView
      ? null
      : state.context.attribution
    const batchId = `batch-${seq}-${ts}`

    const requests: ServiceTargetRequest[] = runnableTargets.map((target) =>
      target.isCustom && target.url
        ? {
            kind: 'custom',
            id: target.id,
            name: target.name,
            url: target.url,
          }
        : { kind: 'builtin', id: target.id },
    )
    const urlVersions = new Map(
      runnableTargets.map((t) => [t.id, t.urlVersion]),
    )

    const isStillCurrent = () =>
      !disposed &&
      seq === activeSeq &&
      state.activeBatchId === batchId &&
      state.context?.identityKey === requestIdentityKey

    const nextResults = { ...state.serviceResults }
    for (const target of runnableTargets) {
      nextResults[target.id] = {
        targetId: target.id,
        name: target.name,
        category: target.category,
        goal: target.goal,
        outcome: 'pending',
        status: 'Pending',
        region: null,
        checkTime: null,
        checkedAtMs: null,
        expiresAtMs: null,
        latencyMs: null,
        verificationScope: null,
        evidenceDetail: null,
        retryAfterSecs: null,
        retryAfterUntilMs: null,
        httpStatus: null,
        identityKey: requestIdentityKey,
        attribution: requestAttribution,
        batchId,
        runSeq: seq,
        exitEvidence: unconfirmedExitEvidence(),
        urlVersion: target.urlVersion,
        legacyPendingRetest: false,
      }
    }

    updateState({
      serviceResults: nextResults,
      loadingTargetIds: runnableTargets.map((t) => t.id),
      batchStatus: 'running',
      activeBatchId: batchId,
      batchError: null,
    })

    const collected: ServiceObservation[] = []

    const applyItem = (rawItem: UnlockItem_Serialize) => {
      if (!isStillCurrent()) return
      const currentTarget = state.targets.find((t) => t.id === rawItem.id)
      const expectedVersion = urlVersions.get(rawItem.id)
      if (
        currentTarget?.isCustom &&
        expectedVersion !== undefined &&
        currentTarget.urlVersion !== expectedVersion
      ) {
        return
      }
      const obs = toServiceObservation(
        rawItem,
        requestIdentityKey,
        requestAttribution,
        now(),
        { urlVersion: expectedVersion, batchId, runSeq: seq },
      )
      collected.push(obs)
      const updatedResults = {
        ...state.serviceResults,
        [obs.targetId]: obs,
      }
      const updatedLoading = state.loadingTargetIds.filter(
        (id) => id !== obs.targetId,
      )
      const updatedSnapshots = upsertNodeSnapshot(
        requestContext,
        state.ipObservations,
        updatedResults,
      )
      updateState({
        serviceResults: updatedResults,
        loadingTargetIds: updatedLoading,
        nodeSnapshots: updatedSnapshots,
      })
    }

    try {
      const finalItems = await invokeBatch(batchId, requests, (event) => {
        if (event.batch_id !== batchId || !isStillCurrent()) return
        applyItem(event.item as UnlockItem_Serialize)
      })
      if (!isStillCurrent()) return []

      for (const item of finalItems) {
        if (!collected.some((entry) => entry.targetId === item.id)) {
          applyItem(item)
        }
      }

      const finalStatus = computeBatchStatus(
        runnableTargets
          .map((t) => state.serviceResults[t.id])
          .filter((o): o is ServiceObservation => Boolean(o)),
      )
      updateState({
        loadingTargetIds: [],
        activeBatchId: null,
        batchStatus: finalStatus,
      })
      recordHistoryIfEnabled(
        requestContext,
        state.ipObservations,
        state.serviceResults,
        state.targetSetKey,
      )
      return collected
    } catch (err) {
      if (!isStillCurrent()) return []
      updateState({
        loadingTargetIds: [],
        activeBatchId: null,
        batchStatus: 'failed',
        batchError: sanitizeErrorMessage(err) || 'Service batch check failed',
      })
      return collected
    }
  }

  const cancelServiceCheck = () => {
    const batchId = state.activeBatchId
    if (!batchId) return
    activeSeq += 1
    cancelInFlightSilently(batchId)
    const updatedResults = { ...state.serviceResults }
    for (const id of state.loadingTargetIds) {
      const prev = updatedResults[id]
      if (prev && prev.outcome === 'pending') {
        updatedResults[id] = {
          ...prev,
          outcome: 'cancelled',
          status: 'Cancelled',
          evidenceDetail: 'Cancelled by user',
        }
      }
    }
    updateState({
      serviceResults: updatedResults,
      loadingTargetIds: [],
      activeBatchId: null,
      batchStatus: 'cancelled',
    })
  }

  const retryFailedServices = async (): Promise<ServiceObservation[]> => {
    const failedIds = state.targets
      .filter((target) => {
        const obs = state.serviceResults[target.id]
        if (!obs) return false
        return isServiceOutcomeRetryable(obs.outcome)
      })
      .map((target) => target.id)
    if (failedIds.length === 0) return []
    return runServiceCheck(failedIds)
  }

  const runLatencyTopUp = async (): Promise<void> => {
    ensureIpSubscribed()
    if (disposed || !state.context) return

    const requestContext = state.context
    const requestIdentityKey = requestContext.identityKey
    const nodeKey = requestContext.attribution.attributable
      ? requestContext.attribution.nodeKey
      : null

    if (!requestContext.hasProxyPort) {
      updateState({
        jointDelay: {
          status: 'failed',
          validSamples: 0,
          targetSamples: TARGET_LATENCY_SAMPLES,
          attempts: 0,
          maxAttempts: MAX_LATENCY_ATTEMPTS,
          error: 'Local proxy port is unavailable',
        },
      })
      return
    }
    if (!isOnline()) {
      updateState({
        jointDelay: {
          status: 'failed',
          validSamples: 0,
          targetSamples: TARGET_LATENCY_SAMPLES,
          attempts: 0,
          maxAttempts: MAX_LATENCY_ATTEMPTS,
          error: 'Network is offline',
        },
      })
      return
    }
    if (!nodeKey) {
      updateState({
        jointDelay: {
          status: 'skipped',
          validSamples: 0,
          targetSamples: TARGET_LATENCY_SAMPLES,
          attempts: 0,
          maxAttempts: MAX_LATENCY_ATTEMPTS,
          error: null,
        },
      })
      return
    }

    abortActiveDelay()
    const seq = delaySeq
    const abortController = new AbortController()
    delayAbortController = abortController
    const testUrl = state.delayTestUrl.trim() || DEFAULT_LATENCY_TEST_URL

    const existingSnap = state.nodeSnapshots[nodeKey]
    const baseSamples = getValidRecentSamples(
      mergeNodeSamples(
        existingSnap?.identityKey === requestIdentityKey
          ? existingSnap.delaySamples
          : [],
        requestContext.attribution.recordId,
        testUrl,
      ),
      testUrl,
      now(),
    ).slice(-TARGET_LATENCY_SAMPLES)
    if (baseSamples.length >= TARGET_LATENCY_SAMPLES) {
      updateState({
        jointDelay: {
          status: 'done',
          validSamples: baseSamples.length,
          targetSamples: TARGET_LATENCY_SAMPLES,
          attempts: 0,
          maxAttempts: MAX_LATENCY_ATTEMPTS,
          error: null,
        },
      })
      return
    }

    const isStillCurrentDelay = () =>
      !disposed &&
      seq === delaySeq &&
      !abortController.signal.aborted &&
      state.context?.identityKey === requestIdentityKey

    const apiName =
      requestContext.attribution.apiName ??
      requestContext.attribution.nodeName ??
      nodeKey
    const providerName = requestContext.attribution.providerName ?? undefined
    const collectedSamples = [...baseSamples]
    let attempts = 0
    let lastError: string | null = null

    while (
      collectedSamples.length < TARGET_LATENCY_SAMPLES &&
      attempts < MAX_LATENCY_ATTEMPTS
    ) {
      if (!isStillCurrentDelay()) return
      attempts += 1
      updateState({
        jointDelay: {
          status: 'running',
          validSamples: collectedSamples.length,
          targetSamples: TARGET_LATENCY_SAMPLES,
          attempts,
          maxAttempts: MAX_LATENCY_ATTEMPTS,
          error: null,
        },
      })

      try {
        const res = await new Promise<{ delay: number }>((resolve, reject) => {
          const onAbort = () => {
            clearTimeout(timerId)
            reject(new Error('Cancelled'))
          }
          const timerId = setTimeout(() => {
            abortController.signal.removeEventListener('abort', onAbort)
            resolve({ delay: 0 })
          }, DELAY_PROBE_TIMEOUT_MS)
          abortController.signal.addEventListener('abort', onAbort, {
            once: true,
          })
          invokeDelayProbe(
            apiName,
            testUrl,
            DELAY_PROBE_TIMEOUT_MS,
            providerName,
          ).then(
            (value) => {
              clearTimeout(timerId)
              abortController.signal.removeEventListener('abort', onAbort)
              resolve(value)
            },
            (err) => {
              clearTimeout(timerId)
              abortController.signal.removeEventListener('abort', onAbort)
              reject(err)
            },
          )
        })
        if (!isStillCurrentDelay()) return

        if (
          typeof res.delay === 'number' &&
          Number.isFinite(res.delay) &&
          res.delay > 0 &&
          res.delay < 1e5
        ) {
          const sample: NodeDelaySample = {
            delay: res.delay,
            time: now(),
            testUrl,
          }
          collectedSamples.push(sample)
          const bounded = collectedSamples.slice(-10)
          const nextSnapshots = upsertNodeSnapshot(
            requestContext,
            state.ipObservations,
            state.serviceResults,
            bounded,
          )
          updateState({
            nodeSnapshots: nextSnapshots,
            jointDelay: {
              status:
                collectedSamples.length >= TARGET_LATENCY_SAMPLES
                  ? 'done'
                  : 'running',
              validSamples: collectedSamples.length,
              targetSamples: TARGET_LATENCY_SAMPLES,
              attempts,
              maxAttempts: MAX_LATENCY_ATTEMPTS,
              error: null,
            },
          })
        } else {
          lastError = 'Latency probe timed out or returned no valid sample'
        }
      } catch (err) {
        if (!isStillCurrentDelay()) return
        lastError =
          sanitizeErrorMessage(err) || 'Latency probe failed unexpectedly'
      }
    }

    if (!isStillCurrentDelay()) return
    if (delayAbortController === abortController) {
      delayAbortController = null
    }
    updateState({
      jointDelay: {
        status:
          collectedSamples.length >= TARGET_LATENCY_SAMPLES ? 'done' : 'failed',
        validSamples: collectedSamples.length,
        targetSamples: TARGET_LATENCY_SAMPLES,
        attempts,
        maxAttempts: MAX_LATENCY_ATTEMPTS,
        error:
          collectedSamples.length >= TARGET_LATENCY_SAMPLES
            ? null
            : (lastError ?? 'Insufficient latency samples'),
      },
    })
  }

  const cancelJointCheck = () => {
    jointSeq++
    const wasDelayRunning = state.jointDelay.status === 'running'
    abortActiveDelay()
    if (wasDelayRunning) {
      updateState({
        jointDelay: {
          ...state.jointDelay,
          status: 'cancelled',
          error: 'Cancelled by user',
        },
      })
    }
    cancelServiceCheck()
  }

  const runJointCheck = async (): Promise<void> => {
    ensureIpSubscribed()
    if (disposed || !state.context) return

    const ts = now()
    const round = ++jointSeq
    const identity = state.context.identityKey
    const ipFresh =
      state.ipObservations.length > 0 &&
      state.ipObservedAtMs !== null &&
      ts - state.ipObservedAtMs <= DIAGNOSTIC_COMPARABLE_WINDOW_MS &&
      !state.ipIsStale

    // Rule and auto routes are only known after the IP request completes.
    const waitForRoute = !ipFresh && Boolean(state.context.traceView)
    if (waitForRoute) {
      const result = await ipController.refresh()
      if (
        !result ||
        disposed ||
        round !== jointSeq ||
        state.context?.identityKey !== identity
      )
        return
    }
    const requestContext = state.context
    const missingOrStaleServiceIds = state.selectedTargetIds.filter((id) => {
      const obs = state.serviceResults[id]
      if (!obs || obs.legacyPendingRetest) return true
      if (obs.identityKey !== state.context?.identityKey) return true
      if (
        obs.checkedAtMs === null ||
        ts - obs.checkedAtMs > DIAGNOSTIC_COMPARABLE_WINDOW_MS
      ) {
        return true
      }
      return isServiceOutcomeRetryable(obs.outcome)
    })

    const tasks: Promise<unknown>[] = []
    if (!ipFresh && !waitForRoute) {
      tasks.push(ipController.refresh())
    }
    tasks.push(runLatencyTopUp())
    if (missingOrStaleServiceIds.length > 0) {
      tasks.push(runServiceCheck(missingOrStaleServiceIds))
    }
    await Promise.all(tasks)
    if (
      !disposed &&
      round === jointSeq &&
      state.context?.identityKey === requestContext.identityKey &&
      state.ipObservations.length > 0 &&
      missingOrStaleServiceIds.length === 0 &&
      !ipFresh &&
      state.historyEnabled
    ) {
      recordHistoryIfEnabled(
        requestContext,
        state.ipObservations,
        state.serviceResults,
        state.targetSetKey,
      )
    }
  }

  const toggleTargetSelection = (targetId: string) => {
    const target = state.targets.find((t) => t.id === targetId)
    if (!target || target.goal !== 'feature_availability') return
    const exists = state.selectedTargetIds.includes(targetId)
    const nextSelected = exists
      ? state.selectedTargetIds.filter((id) => id !== targetId)
      : [...state.selectedTargetIds, targetId]
    updateState({
      selectedTargetIds: nextSelected,
      targetSetKey: buildTargetSetKey(nextSelected),
      targetSetVersion: state.targetSetVersion + 1,
    })
  }

  const addCustomTarget = (input: {
    name: string
    url: string
    category?: ServiceCategory
  }):
    | { ok: true; target: ServiceTargetDef }
    | {
        ok: false
        reason:
          | 'empty'
          | 'credentials'
          | 'invalid'
          | 'duplicate'
          | 'name_required'
      } => {
    const trimmedName = input.name.trim()
    if (!trimmedName) return { ok: false, reason: 'name_required' }
    if (
      state.targets.some(
        (t) => t.name.trim().toLowerCase() === trimmedName.toLowerCase(),
      )
    ) {
      return { ok: false, reason: 'duplicate' }
    }
    const validation = validateCustomTargetUrl(input.url)
    if (!validation.ok) return validation

    const nextTarget: ServiceTargetDef = {
      id: generateStableTargetId(trimmedName),
      name: trimmedName,
      category: input.category ?? 'custom',
      goal: 'web_reachability',
      isCustom: true,
      url: validation.url,
      urlVersion: 1,
    }
    const nextTargets = [...state.targets, nextTarget]
    saveCustomTargets(nextTargets)
    updateState({ targets: nextTargets })
    return { ok: true, target: nextTarget }
  }

  const updateCustomTarget = (
    id: string,
    input: { name: string; url: string; category?: ServiceCategory },
  ):
    | { ok: true; target: ServiceTargetDef }
    | {
        ok: false
        reason:
          | 'empty'
          | 'credentials'
          | 'invalid'
          | 'duplicate'
          | 'name_required'
          | 'not_found'
      } => {
    const existing = state.targets.find((t) => t.id === id && t.isCustom)
    if (!existing) return { ok: false, reason: 'not_found' }

    const trimmedName = input.name.trim()
    if (!trimmedName) return { ok: false, reason: 'name_required' }
    if (
      state.targets.some(
        (t) =>
          t.id !== id &&
          t.name.trim().toLowerCase() === trimmedName.toLowerCase(),
      )
    ) {
      return { ok: false, reason: 'duplicate' }
    }
    const validation = validateCustomTargetUrl(input.url)
    if (!validation.ok) return validation

    const urlChanged = existing.url !== validation.url
    const updated: ServiceTargetDef = {
      ...existing,
      name: trimmedName,
      url: validation.url,
      category: input.category ?? existing.category,
      urlVersion: urlChanged
        ? (existing.urlVersion ?? 1) + 1
        : (existing.urlVersion ?? 1),
    }

    const nextTargets = state.targets.map((t) => (t.id === id ? updated : t))
    saveCustomTargets(nextTargets)

    // Editing a custom target's URL invalidates its previous result immediately (§4).
    let nextResults = state.serviceResults
    let nextSnapshots = state.nodeSnapshots
    if (urlChanged) {
      nextResults = { ...state.serviceResults }
      delete nextResults[id]
      nextSnapshots = Object.fromEntries(
        Object.entries(state.nodeSnapshots).map(([key, snap]) => {
          if (!(id in snap.serviceResults)) return [key, snap]
          const cleaned = { ...snap.serviceResults }
          delete cleaned[id]
          return [key, { ...snap, serviceResults: cleaned }]
        }),
      )
    }

    updateState({
      targets: nextTargets,
      serviceResults: nextResults,
      nodeSnapshots: nextSnapshots,
    })
    return { ok: true, target: updated }
  }

  const removeCustomTarget = (id: string) => {
    const nextTargets = state.targets.filter(
      (t) => !(t.isCustom && t.id === id),
    )
    saveCustomTargets(nextTargets)
    const nextResults = { ...state.serviceResults }
    delete nextResults[id]
    updateState({
      targets: nextTargets,
      serviceResults: nextResults,
    })
  }

  const toggleFavorite = (entry: {
    nodeKey: string
    profileUid: string
    name: string
  }) => {
    if (!entry.nodeKey || !entry.profileUid) return
    const next = { ...state.favorites }
    if (entry.nodeKey in next) {
      delete next[entry.nodeKey]
    } else {
      next[entry.nodeKey] = {
        nodeKey: entry.nodeKey,
        profileUid: entry.profileUid,
        name: entry.name,
        addedAt: now(),
      }
    }
    saveFavoriteNodes(next)
    updateState({ favorites: next })
  }

  const setHistoryEnabled = (enabled: boolean) => {
    saveHistoryEnabled(enabled)
    if (!enabled) {
      clearDiagnosticHistoryStorage()
      updateState({ historyEnabled: false, history: [] })
      return
    }
    updateState({
      historyEnabled: true,
      history: loadDiagnosticHistory(now()),
    })
  }

  const clearHistory = () => {
    clearDiagnosticHistoryStorage()
    updateState({ history: [] })
  }

  const setDelayTestUrl = (url: string) => {
    const normalized = url.trim() || DEFAULT_LATENCY_TEST_URL
    delayManager.setDefaultUrl(normalized)
    if (normalized === state.delayTestUrl) return
    abortActiveDelay()
    updateState({ delayTestUrl: normalized, jointDelay: IDLE_JOINT_DELAY })
  }

  const checkDnsConsistencyWithConsent = async (consented: boolean) => {
    if (!consented) return
    updateState({
      dnsState: {
        ...state.dnsState,
        consented: true,
        status: 'checking',
        note: null,
      },
    })
    try {
      const exitCountry = state.ipObservations[0]?.country_code || null
      if (deps.dnsProbe) {
        const res = await deps.dnsProbe()
        updateState({
          dnsState: {
            status: res.resolverSummary?.trim() ? 'observed' : 'unavailable',
            consented: true,
            checkedAtMs: now(),
            exitCountryCode: exitCountry,
            resolverSummary: res.resolverSummary,
            note: res.note,
          },
        })
        return
      }
      // Without an authoritative local resolver leak endpoint, record honestly without claiming leak/no-leak.
      updateState({
        dnsState: {
          status: 'unavailable',
          consented: true,
          checkedAtMs: now(),
          exitCountryCode: exitCountry,
          resolverSummary: null,
          note: 'No trusted resolver leak probe available; country mismatch alone does not prove a DNS leak.',
        },
      })
    } catch (err) {
      updateState({
        dnsState: {
          ...state.dnsState,
          consented: true,
          status: 'error',
          checkedAtMs: now(),
          note: sanitizeErrorMessage(err) || 'DNS consistency check failed',
        },
      })
    }
  }

  const dispose = () => {
    disposed = true
    activeSeq += 1
    abortActiveDelay()
    cancelInFlightSilently(state.activeBatchId)
    if (unsubIp) {
      unsubIp()
      unsubIp = null
    }
    unsubSamples?.()
    listeners.clear()
  }

  return {
    subscribe: (listener: () => void) => {
      ensureIpSubscribed()
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    getSnapshot: () => state,
    init,
    runServiceCheck,
    retryFailedServices,
    cancelServiceCheck,
    retryLatencyTopUp: runLatencyTopUp,
    cancelJointCheck,
    runJointCheck,
    toggleTargetSelection,
    addCustomTarget,
    updateCustomTarget,
    removeCustomTarget,
    toggleFavorite,
    setHistoryEnabled,
    clearHistory,
    setDelayTestUrl,
    checkDnsConsistencyWithConsent,
    dispose,
  }
}

export const diagnosticController = createDiagnosticController()
