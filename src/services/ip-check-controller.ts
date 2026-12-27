import type { Rule } from 'tauri-plugin-mihomo-api'

import {
  findCurrentGroupMember,
  type ProxyGroupView,
  type ProxyViewV1,
} from '@/types/proxy-view'
import {
  sanitizeErrorMessage,
  sanitizeSensitiveText,
} from '@/utils/sanitize-sensitive'

import {
  getIpInfo,
  type GetIpInfoOptions,
  type IpCheckContextSummary,
  IpCheckError,
  type IpCheckErrorCode,
  type IpCheckResult,
} from './api'
import type { AttributionReason, ExitAttribution } from './diagnostic-types'
import { resolveProbeRoute } from './ip-route'
import { buildNodeIdentityMap } from './node-identity'

export const IP_CHECK_DEBOUNCE_MS = 1500
export const IP_CHECK_REFRESH_INTERVAL_MS = 300_000

type IpCheckProxyMode = 'rule' | 'global' | 'direct' | 'unknown'

export interface IpCheckContext extends IpCheckContextSummary {
  profileRevision: string
  mode: IpCheckProxyMode
  hasProxyPort: boolean
  proxyPort: number | null
  runningMode: string | null
  coreEpoch: number
  attribution: ExitAttribution
  traceView?: ProxyViewV1
}

interface DeriveIpCheckContextInput {
  profileUid?: string | null
  profileName?: string | null
  profileUpdated?: number | null
  profileUpdateRevision?: number
  mode?: string | null
  proxyView?: ProxyViewV1 | null
  rules?: readonly Pick<Rule, 'type' | 'proxy'>[]
  runningMode?: string | null
  coreEpoch?: number
  mixedPort?: number | null
  port?: number | null
}

type IpCheckStatus = 'idle' | 'loading' | 'success' | 'error' | 'stale'

interface IpCheckState {
  context: IpCheckContext | null
  activeSeq: number
  status: IpCheckStatus
  data: IpCheckResult | null
  dataIdentityKey: string | null
  error: Error | null
  errorCode: IpCheckErrorCode | null
  isLoading: boolean
  isStale: boolean
  isDebouncing: boolean
  nextRefreshAt: number | null
}

interface IpCheckControllerDeps {
  fetchIpInfo?: (options?: GetIpInfoOptions) => Promise<IpCheckResult>
  debounceMs?: number
  refreshIntervalMs?: number
  now?: () => number
  isOnline?: () => boolean
}

interface IpCheckController {
  subscribe: (listener: () => void) => () => void
  getSnapshot: () => IpCheckState
  setContext: (
    nextContext: IpCheckContext,
    options?: { ready?: boolean },
  ) => void
  setVisible: (visible: boolean) => void
  setActive: (active: boolean) => void
  setAutoRefresh: (enabled: boolean) => void
  refresh: () => Promise<IpCheckResult | null>
  dispose: () => void
}

const DETERMINISTIC_GROUP_TYPES = new Set([
  'Selector',
  'URLTest',
  'Fallback',
  'Relay',
])

const BUILTIN_EXITS = new Set(['DIRECT', 'REJECT', 'REJECT-DROP', 'PASS'])

const normalizeMode = (rawMode?: string | null): IpCheckProxyMode => {
  const normalized = rawMode?.trim().toLowerCase()
  if (
    normalized === 'rule' ||
    normalized === 'global' ||
    normalized === 'direct'
  ) {
    return normalized
  }
  return 'unknown'
}

const AUTO_GROUP_TYPES = new Set(['URLTest', 'Fallback', 'LoadBalance'])

const resolveChainFromGroup = (
  view: ProxyViewV1,
  entry: ProxyGroupView,
): {
  chain: string[]
  uncertain: boolean
  leafFingerprint: string
  usedAutoGroup: boolean
  leafRecordId: string | null
  leafNodeName: string | null
  leafNodeType: string | null
  leafApiName: string | null
  leafProviderName: string | null
} => {
  const chain: string[] = [entry.name]
  const visited = new Set<string>([entry.name])
  let group: ProxyGroupView | undefined = entry
  let usedAutoGroup = false

  while (group) {
    if (AUTO_GROUP_TYPES.has(group.type)) {
      usedAutoGroup = true
    }
    if (!DETERMINISTIC_GROUP_TYPES.has(group.type)) {
      return {
        chain,
        uncertain: true,
        leafFingerprint: `${group.name}:${group.type}`,
        usedAutoGroup,
        leafRecordId: null,
        leafNodeName: null,
        leafNodeType: null,
        leafApiName: null,
        leafProviderName: null,
      }
    }

    const nowName = group.now?.trim()
    if (!nowName) {
      return {
        chain,
        uncertain: true,
        leafFingerprint: `${group.name}:empty`,
        usedAutoGroup,
        leafRecordId: null,
        leafNodeName: null,
        leafNodeType: null,
        leafApiName: null,
        leafProviderName: null,
      }
    }

    const current = findCurrentGroupMember(view, group)
    if (!current) {
      if (BUILTIN_EXITS.has(nowName.toUpperCase())) {
        chain.push(nowName)
        return {
          chain,
          uncertain: false,
          leafFingerprint: `builtin:${nowName}`,
          usedAutoGroup,
          leafRecordId: null,
          leafNodeName: null,
          leafNodeType: null,
          leafApiName: null,
          leafProviderName: null,
        }
      }
      chain.push(nowName)
      return {
        chain,
        uncertain: true,
        leafFingerprint: `unresolved:${nowName}`,
        usedAutoGroup,
        leafRecordId: null,
        leafNodeName: null,
        leafNodeType: null,
        leafApiName: null,
        leafProviderName: null,
      }
    }

    if (current.member.kind === 'node') {
      const node = current.member.node
      chain.push(node.name)
      const dialerSuffix = node.dialerProxy ? `@${node.dialerProxy}` : ''
      return {
        chain,
        uncertain: false,
        leafFingerprint: `node:${node.recordId}${dialerSuffix}`,
        usedAutoGroup,
        leafRecordId: node.recordId,
        leafNodeName: node.name,
        leafNodeType: node.type,
        leafApiName: node.source.proxyName,
        leafProviderName:
          node.source.kind === 'provider' ? node.source.providerName : null,
      }
    }

    const nextGroup = current.member.group
    if (visited.has(nextGroup.name)) {
      return {
        chain,
        uncertain: true,
        leafFingerprint: `cycle:${nextGroup.name}`,
        usedAutoGroup,
        leafRecordId: null,
        leafNodeName: null,
        leafNodeType: null,
        leafApiName: null,
        leafProviderName: null,
      }
    }

    visited.add(nextGroup.name)
    chain.push(nextGroup.name)
    group = nextGroup
  }

  return {
    chain,
    uncertain: true,
    leafFingerprint: 'unknown',
    usedAutoGroup,
    leafRecordId: null,
    leafNodeName: null,
    leafNodeType: null,
    leafApiName: null,
    leafProviderName: null,
  }
}

const findGroupByName = (
  view: ProxyViewV1,
  name: string,
): ProxyGroupView | undefined =>
  view.global?.name === name
    ? view.global
    : view.groups.find((group) => group.name === name)

const buildRuleGroupsFingerprint = (view: ProxyViewV1): string => {
  const entries = view.groups
    .slice()
    .sort((left, right) => left.name.localeCompare(right.name))
    .map((group) => {
      const current = findCurrentGroupMember(view, group)
      const targetKey =
        current?.member.kind === 'node'
          ? `${current.member.node.recordId}${current.member.node.dialerProxy ? `@${current.member.node.dialerProxy}` : ''}`
          : (group.now ?? '')
      return `${group.name}=${group.type}:${targetKey}`
    })
  return entries.join('|')
}

export const deriveIpCheckContext = (
  input: DeriveIpCheckContextInput,
): IpCheckContext => {
  const mode = normalizeMode(input.mode)
  const isRuleMode = mode === 'rule'
  const profileUid = input.profileUid ?? null
  const profileName = input.profileName ?? null
  const profileRevision = `${input.profileUpdated ?? 0}:${input.profileUpdateRevision ?? 0}`
  const runningMode = input.runningMode ?? null
  const coreEpoch = input.coreEpoch ?? 0

  const mixedPort =
    typeof input.mixedPort === 'number' && input.mixedPort > 0
      ? input.mixedPort
      : null
  const port =
    typeof input.port === 'number' && input.port > 0 ? input.port : null
  const proxyPort = mixedPort ?? port
  const hasProxyPort = proxyPort !== null && runningMode !== 'NotRunning'

  let chain: string[] = []
  let chainUncertain = true
  let exitLabel: string | null = null
  let routeFingerprint = 'unknown'

  let attribution: ExitAttribution = {
    attributable: false,
    nodeKey: null,
    recordId: null,
    nodeName: null,
    nodeType: null,
    sourceLabel: null,
    reason: 'non_node_exit',
  }

  if (mode === 'direct') {
    chain = ['DIRECT']
    chainUncertain = false
    exitLabel = 'DIRECT'
    routeFingerprint = 'DIRECT'
    attribution = { ...attribution, reason: 'direct_mode' }
  } else if (mode === 'global') {
    if (input.proxyView?.global) {
      const resolved = resolveChainFromGroup(
        input.proxyView,
        input.proxyView.global,
      )
      chain = resolved.chain
      chainUncertain = resolved.uncertain
      exitLabel = resolved.uncertain
        ? null
        : (resolved.chain[resolved.chain.length - 1] ?? null)
      routeFingerprint = `GLOBAL:${resolved.chain.join('>')}#${resolved.leafFingerprint}`

      let reason: AttributionReason = 'non_node_exit'
      if (!hasProxyPort) {
        reason = 'no_proxy_port'
      } else if (resolved.usedAutoGroup) {
        reason = 'auto_group'
      } else if (resolved.uncertain) {
        reason = 'uncertain_chain'
      } else if (resolved.leafRecordId) {
        const identities = buildNodeIdentityMap(profileUid, input.proxyView)
        const entry = identities.get(resolved.leafRecordId)
        if (!entry || entry.ambiguous || !entry.nodeKey) {
          reason = 'ambiguous_node_identity'
        } else {
          attribution = {
            attributable: true,
            nodeKey: entry.nodeKey,
            recordId: resolved.leafRecordId,
            nodeName: resolved.leafNodeName,
            nodeType: resolved.leafNodeType,
            sourceLabel: entry.sourceLabel,
            apiName: resolved.leafApiName,
            providerName: resolved.leafProviderName,
            reason: 'confirmed',
          }
          reason = 'confirmed'
        }
      }
      if (!attribution.attributable) {
        attribution = { ...attribution, reason }
      }
    } else {
      chain = []
      chainUncertain = true
      exitLabel = null
      routeFingerprint = 'GLOBAL:unavailable'
      attribution = {
        ...attribution,
        reason: hasProxyPort ? 'uncertain_chain' : 'no_proxy_port',
      }
    }
  } else if (mode === 'rule') {
    // Rule mode routes per domain/IP, so a single probe represents the exit for
    // this request rather than all apps; track all group selections in identityKey.
    chainUncertain = true
    exitLabel = null
    attribution = {
      ...attribution,
      reason: hasProxyPort ? 'rule_mode' : 'no_proxy_port',
    }
    if (input.proxyView) {
      const matchTarget = input.rules?.find(
        (rule) =>
          typeof rule.type === 'string' && rule.type.toUpperCase() === 'MATCH',
      )?.proxy
      const defaultGroup = matchTarget
        ? findGroupByName(input.proxyView, matchTarget)
        : undefined
      if (defaultGroup) {
        chain = resolveChainFromGroup(input.proxyView, defaultGroup).chain
      } else if (matchTarget && BUILTIN_EXITS.has(matchTarget.toUpperCase())) {
        chain = [matchTarget]
      }
      routeFingerprint = `RULE:${matchTarget ?? ''}:${buildRuleGroupsFingerprint(input.proxyView)}`
    } else {
      routeFingerprint = 'RULE:unavailable'
    }
  } else if (!hasProxyPort) {
    attribution = { ...attribution, reason: 'no_proxy_port' }
  }

  const identityKey = JSON.stringify([
    profileUid ?? '',
    profileRevision,
    mode,
    runningMode ?? '',
    coreEpoch,
    proxyPort ?? 0,
    routeFingerprint,
  ])

  return {
    identityKey,
    profileUid,
    profileName,
    profileRevision,
    mode,
    isRuleMode,
    chain,
    chainUncertain,
    exitLabel,
    hasProxyPort,
    proxyPort,
    runningMode,
    coreEpoch,
    traceView:
      hasProxyPort &&
      (isRuleMode || attribution.reason === 'auto_group') &&
      !input.rules?.some((rule) => rule.type === 'InUser')
        ? (input.proxyView ?? undefined)
        : undefined,
    attribution,
  }
}

const toContextSummary = (context: IpCheckContext): IpCheckContextSummary => ({
  identityKey: context.identityKey,
  profileUid: context.profileUid,
  profileName: context.profileName,
  mode: context.mode,
  isRuleMode: context.isRuleMode,
  chain: context.chain,
  chainUncertain: context.chainUncertain,
  exitLabel: context.exitLabel,
})

const INITIAL_STATE: IpCheckState = {
  context: null,
  activeSeq: 0,
  status: 'idle',
  data: null,
  dataIdentityKey: null,
  error: null,
  errorCode: null,
  isLoading: false,
  isStale: false,
  isDebouncing: false,
  nextRefreshAt: null,
}

export const createIpCheckController = (
  deps: IpCheckControllerDeps = {},
): IpCheckController => {
  const fetchIpInfo = deps.fetchIpInfo ?? getIpInfo
  const debounceMs = deps.debounceMs ?? IP_CHECK_DEBOUNCE_MS
  const refreshIntervalMs =
    deps.refreshIntervalMs ?? IP_CHECK_REFRESH_INTERVAL_MS
  const now = deps.now ?? Date.now
  const isOnline =
    deps.isOnline ??
    (() =>
      typeof navigator === 'undefined' || typeof navigator.onLine !== 'boolean'
        ? true
        : navigator.onLine)

  let state: IpCheckState = INITIAL_STATE
  let activeSeq = 0
  let isVisible = true
  let isActive = false
  let autoRefresh = true
  let disposed = false

  let activeAbortController: AbortController | null = null
  let activePromise: Promise<IpCheckResult | null> | null = null
  let activeRequestIdentityKey: string | null = null
  let debounceTimer: ReturnType<typeof setTimeout> | null = null
  let periodicTimer: ReturnType<typeof setTimeout> | null = null

  const listeners = new Set<() => void>()

  const emit = () => {
    listeners.forEach((listener) => listener())
  }

  const updateState = (patch: Partial<IpCheckState>) => {
    state = { ...state, ...patch }
    emit()
  }

  const clearDebounceTimer = () => {
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer)
      debounceTimer = null
    }
  }

  const clearPeriodicTimer = () => {
    if (periodicTimer !== null) {
      clearTimeout(periodicTimer)
      periodicTimer = null
    }
  }

  const abortActiveRequest = () => {
    if (activeAbortController) {
      activeAbortController.abort()
      activeAbortController = null
    }
    activePromise = null
    activeRequestIdentityKey = null
  }

  const schedulePeriodicRefresh = (delayMs: number) => {
    clearPeriodicTimer()
    if (disposed || !isActive || !isVisible || !autoRefresh || !state.context) {
      return null
    }
    const clampedDelay = Math.max(0, delayMs)
    const scheduledAt = now() + clampedDelay
    periodicTimer = setTimeout(() => {
      periodicTimer = null
      if (
        disposed ||
        !isActive ||
        !isVisible ||
        !autoRefresh ||
        !state.context
      ) {
        return
      }
      if (!isOnline()) {
        const nextAt = schedulePeriodicRefresh(refreshIntervalMs)
        updateState({ nextRefreshAt: nextAt })
        return
      }
      if (
        activePromise &&
        activeRequestIdentityKey === state.context.identityKey
      ) {
        return
      }
      void runCheck()
    }, clampedDelay)
    return scheduledAt
  }

  const runCheck = (): Promise<IpCheckResult | null> => {
    if (disposed || !state.context) {
      return Promise.resolve(null)
    }

    const requestContext = state.context
    clearDebounceTimer()
    clearPeriodicTimer()
    abortActiveRequest()

    activeSeq += 1
    const seq = activeSeq
    const abortController = new AbortController()
    activeAbortController = abortController
    activeRequestIdentityKey = requestContext.identityKey

    updateState({
      activeSeq: seq,
      status: 'loading',
      error: null,
      errorCode: null,
      isLoading: true,
      isDebouncing: false,
      nextRefreshAt: null,
    })

    const isStillCurrent = () =>
      !disposed &&
      seq === activeSeq &&
      state.context?.identityKey === requestContext.identityKey

    const task = fetchIpInfo({
      signal: abortController.signal,
      context: toContextSummary(requestContext),
      traceRoute: Boolean(baseline?.traceView),
    }).then(
      (result) => {
        // Strict identity + monotonic sequence guard: stale responses never write.
        if (!isStillCurrent()) {
          return null
        }

        if (activeAbortController === abortController) {
          activeAbortController = null
          activePromise = null
          activeRequestIdentityKey = null
        }

        const nextRefreshAt = schedulePeriodicRefresh(refreshIntervalMs)
        const base = baseline ?? requestContext
        const view = base.traceView
        const routes = result.probeRoutes ?? []
        const resolved = routes.map((route) =>
          route && view
            ? resolveProbeRoute(base.profileUid, view, route)
            : null,
        )
        const attribution = resolved[0]
        const confirmed =
          attribution &&
          routes.length === result.observations.length &&
          resolved.every((item) => item?.nodeKey === attribution.nodeKey)
        const context = confirmed
          ? {
              ...base,
              attribution,
              chain: [...(routes[0]?.chains ?? [])].reverse(),
              chainUncertain: false,
              exitLabel: attribution.nodeName,
            }
          : base
        updateState({
          context,
          status: 'success',
          data: result,
          dataIdentityKey: requestContext.identityKey,
          error: null,
          errorCode: null,
          isLoading: false,
          isStale: false,
          isDebouncing: false,
          nextRefreshAt,
        })
        return result
      },
      (err: unknown) => {
        // Stale errors must never overwrite newer state or clear newer loading state.
        if (!isStillCurrent()) {
          return null
        }

        if (activeAbortController === abortController) {
          activeAbortController = null
          activePromise = null
          activeRequestIdentityKey = null
        }

        const isAborted =
          (err instanceof IpCheckError && err.code === 'ABORTED') ||
          (err instanceof Error && err.name === 'AbortError')
        if (isAborted) {
          updateState({
            isLoading: false,
            status: state.isStale ? 'stale' : state.data ? 'success' : 'idle',
          })
          return null
        }

        const errorCode: IpCheckErrorCode =
          err instanceof IpCheckError ? err.code : 'ALL_SERVICES_FAILED'
        const sanitizedMessage =
          err instanceof Error
            ? sanitizeErrorMessage(err) || err.name
            : sanitizeSensitiveText(String(err))
        const error =
          err instanceof IpCheckError
            ? new IpCheckError(err.code, sanitizeSensitiveText(err.message))
            : new Error(sanitizedMessage)

        updateState({
          status: 'error',
          data: null,
          dataIdentityKey: null,
          error,
          errorCode,
          isLoading: false,
          isStale: false,
          isDebouncing: false,
          nextRefreshAt: null,
        })
        return null
      },
    )

    activePromise = task
    return task
  }

  const syncAutomationWhenVisible = () => {
    if (disposed || !isActive || !isVisible || !autoRefresh || !state.context) {
      return
    }
    if (
      activePromise &&
      activeRequestIdentityKey === state.context.identityKey
    ) {
      return
    }

    if (state.isStale || state.status === 'idle') {
      if (debounceTimer === null) {
        void runCheck()
      }
      return
    }

    if (state.data !== null) {
      const elapsed = now() - state.data.observedAt
      if (elapsed >= refreshIntervalMs) {
        if (isOnline()) {
          void runCheck()
        } else {
          const nextAt = schedulePeriodicRefresh(refreshIntervalMs)
          updateState({ nextRefreshAt: nextAt })
        }
      } else {
        const nextAt = schedulePeriodicRefresh(refreshIntervalMs - elapsed)
        updateState({ nextRefreshAt: nextAt })
      }
    }
  }

  let baseline: IpCheckContext | null = null
  const setContext = (
    nextContext: IpCheckContext,
    options: { ready?: boolean } = {},
  ) => {
    if (disposed || options.ready === false) {
      return
    }

    baseline = nextContext
    if (state.context === null) {
      updateState({
        context: nextContext,
        status: 'stale',
        isStale: true,
      })
      if (isActive && isVisible && autoRefresh) {
        void runCheck()
      }
      return
    }

    if (state.context.identityKey === nextContext.identityKey) {
      if (
        state.context.profileName !== nextContext.profileName ||
        (!nextContext.traceView &&
          state.context.exitLabel !== nextContext.exitLabel) ||
        state.context.hasProxyPort !== nextContext.hasProxyPort
      ) {
        updateState({
          context: nextContext.traceView
            ? { ...state.context, profileName: nextContext.profileName }
            : nextContext,
        })
      }
      return
    }

    // Exit identity changed: immediately invalidate previous result, abort old request,
    // and debounce automatic refresh if active, visible, and auto-refresh is enabled.
    activeSeq += 1
    abortActiveRequest()
    clearDebounceTimer()
    clearPeriodicTimer()

    const shouldDebounce = isActive && isVisible && autoRefresh
    updateState({
      context: nextContext,
      activeSeq,
      status: 'stale',
      data: null,
      dataIdentityKey: null,
      error: null,
      errorCode: null,
      isLoading: false,
      isStale: true,
      isDebouncing: shouldDebounce,
      nextRefreshAt: null,
    })

    if (shouldDebounce) {
      const expectedIdentity = nextContext.identityKey
      debounceTimer = setTimeout(() => {
        debounceTimer = null
        if (
          disposed ||
          !isActive ||
          !isVisible ||
          !autoRefresh ||
          state.context?.identityKey !== expectedIdentity
        ) {
          return
        }
        void runCheck()
      }, debounceMs)
    }
  }

  const setVisible = (visible: boolean) => {
    if (disposed || isVisible === visible) return
    isVisible = visible
    if (!visible) {
      clearDebounceTimer()
      clearPeriodicTimer()
      if (state.isDebouncing || state.nextRefreshAt !== null) {
        updateState({ isDebouncing: false, nextRefreshAt: null })
      }
      return
    }
    syncAutomationWhenVisible()
  }

  const setActive = (active: boolean) => {
    if (disposed || isActive === active) return
    isActive = active
    if (!active) {
      clearDebounceTimer()
      clearPeriodicTimer()
      if (state.isDebouncing || state.nextRefreshAt !== null) {
        updateState({ isDebouncing: false, nextRefreshAt: null })
      }
      return
    }
    syncAutomationWhenVisible()
  }

  const setAutoRefresh = (enabled: boolean) => {
    if (disposed || autoRefresh === enabled) return
    autoRefresh = enabled
    if (!enabled) {
      clearDebounceTimer()
      clearPeriodicTimer()
      if (state.isDebouncing || state.nextRefreshAt !== null) {
        updateState({ isDebouncing: false, nextRefreshAt: null })
      }
      return
    }
    syncAutomationWhenVisible()
  }

  const refresh = (): Promise<IpCheckResult | null> => {
    if (disposed || !state.context) {
      return Promise.resolve(null)
    }
    clearDebounceTimer()
    clearPeriodicTimer()

    // Single task per exit: coalesce overlapping refreshes for the same exit identity.
    if (
      activePromise &&
      activeRequestIdentityKey === state.context.identityKey
    ) {
      return activePromise
    }

    return runCheck()
  }

  const dispose = () => {
    disposed = true
    clearDebounceTimer()
    clearPeriodicTimer()
    abortActiveRequest()
    listeners.clear()
  }

  return {
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    getSnapshot: () => state,
    setContext,
    setVisible,
    setActive,
    setAutoRefresh,
    refresh,
    dispose,
  }
}

export const ipCheckController = createIpCheckController()
