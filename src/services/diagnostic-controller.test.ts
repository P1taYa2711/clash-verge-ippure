import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ProxyViewV1 } from '@/types/proxy-view'
import { debugLog } from '@/utils/debug'
import { sanitizeErrorMessage } from '@/utils/sanitize-sensitive'

import type { IpCheckResult } from './api'
import type {
  ServiceBatchEvent_Deserialize,
  ServiceTargetRequest,
  UnlockItem_Serialize,
} from './cmds'
import delayManager from './delay'
import {
  createDiagnosticController,
  type IpControllerLike,
} from './diagnostic-controller'
import {
  SAMPLE_SUCCESS_84,
  SAMPLE_SWITCHING,
  SAMPLE_TIMEOUT,
  SAMPLE_UNATTRIBUTED,
} from './diagnostic-samples'
import {
  CUSTOM_UNLOCK_TARGETS_STORAGE_KEY,
  DIAGNOSTIC_HISTORY_ENABLED_KEY,
  DIAGNOSTIC_HISTORY_STORAGE_KEY,
  FAVORITE_NODES_STORAGE_KEY,
  formatSanitizedDiagnosticReport,
  hashNodeIdentityKey,
  hasLocalTagCollision,
  LEGACY_UNLOCK_RESULTS_STORAGE_KEY,
  loadCustomTargets,
  loadFavoriteNodes,
  pruneDiagnosticHistory,
  toSanitizedIpSummary,
} from './diagnostic-storage'
import {
  DEFAULT_FUNCTIONAL_TARGET_IDS,
  DEFAULT_LATENCY_TEST_URL,
  DIAGNOSTIC_HISTORY_MAX_ENTRIES,
  DIAGNOSTIC_HISTORY_TTL_MS,
  type SanitizedDiagnosticHistoryEntry,
  type ServiceOutcome,
} from './diagnostic-types'
import {
  createIpCheckController,
  deriveIpCheckContext,
  type IpCheckContext,
} from './ip-check-controller'
import {
  type IpInfo,
  parseIpPureResponse,
  verifySupplementTargetIp,
} from './ip-purity'
import { computeNodeQualityScore } from './node-scoring'

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: unknown) => void
}

const createDeferred = <T>(): Deferred<T> => {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const createMemoryStorage = (): Storage => {
  const store = new Map<string, string>()
  return {
    get length() {
      return store.size
    },
    clear() {
      store.clear()
    },
    getItem(key: string) {
      return store.get(key) ?? null
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null
    },
    removeItem(key: string) {
      store.delete(key)
    },
    setItem(key: string, value: string) {
      store.set(key, value)
    },
  }
}

const makeProxyView = (nodeName: string, recordId: string): ProxyViewV1 =>
  ({
    version: 1,
    direct: null,
    global: {
      name: 'GLOBAL',
      type: 'Selector',
      now: 'Proxy',
      hidden: false,
      members: [{ kind: 'group', name: 'Proxy' }],
    },
    groups: [
      {
        name: 'Proxy',
        type: 'Selector',
        now: nodeName,
        hidden: false,
        members: [{ kind: 'node', name: nodeName, recordId }],
      },
    ],
    records: {
      [recordId]: {
        recordId,
        id: recordId,
        name: nodeName,
        type: 'vmess',
        udp: true,
        xudp: false,
        tfo: false,
        mptcp: false,
        smux: false,
        history: [],
        source: {
          kind: 'provider',
          providerName: 'MainSub',
          proxyName: nodeName,
        },
      },
    },
    standalone: [recordId],
  }) as unknown as ProxyViewV1

const makeGlobalContext = (
  nodeName: string,
  recordId: string,
  options: { mixedPort?: number; coreEpoch?: number; mode?: string } = {},
): IpCheckContext =>
  deriveIpCheckContext({
    profileUid: 'profile-1',
    profileName: 'Main Profile',
    mode: options.mode ?? 'global',
    proxyView: makeProxyView(nodeName, recordId),
    mixedPort: options.mixedPort ?? 7897,
    coreEpoch: options.coreEpoch ?? 0,
    runningMode: 'Sidecar',
  })

const makeIpCheckResult = (
  observations: readonly IpInfo[],
  observedAt: number,
): IpCheckResult => ({
  ...observations[0],
  lastFetchTs: observedAt,
  alternateObservation: observations[1] ?? null,
  observations: [...observations],
  context: null,
  diagnostics: {
    requestCount: 1,
    durationMs: 120,
    budgetExhausted: false,
    timedOut: false,
  },
})

const BUILTIN_ITEMS: UnlockItem_Serialize[] = [
  {
    id: 'builtin:gemini',
    name: 'Gemini',
    category: 'ai',
    goal: 'feature_availability',
    outcome: 'pending',
    status: 'Pending',
    region: null,
    check_time: null,
    checked_at_ms: null,
    latency_ms: null,
    verification_scope: null,
    evidence_detail: null,
    retry_after_secs: null,
    http_status: null,
    exit_proof: 'unconfirmed',
    exit_family: 'unknown',
    observed_exit_ip: null,
  },
  {
    id: 'builtin:chatgpt',
    name: 'ChatGPT',
    category: 'ai',
    goal: 'feature_availability',
    outcome: 'pending',
    status: 'Pending',
    region: null,
    check_time: null,
    checked_at_ms: null,
    latency_ms: null,
    verification_scope: null,
    evidence_detail: null,
    retry_after_secs: null,
    http_status: null,
    exit_proof: 'unconfirmed',
    exit_family: 'unknown',
    observed_exit_ip: null,
  },
  {
    id: 'builtin:claude',
    name: 'Claude',
    category: 'ai',
    goal: 'feature_availability',
    outcome: 'pending',
    status: 'Pending',
    region: null,
    check_time: null,
    checked_at_ms: null,
    latency_ms: null,
    verification_scope: null,
    evidence_detail: null,
    retry_after_secs: null,
    http_status: null,
    exit_proof: 'unconfirmed',
    exit_family: 'unknown',
    observed_exit_ip: null,
  },
  {
    id: 'builtin:youtube',
    name: 'YouTube',
    category: 'media',
    goal: 'feature_availability',
    outcome: 'pending',
    status: 'Pending',
    region: null,
    check_time: null,
    checked_at_ms: null,
    latency_ms: null,
    verification_scope: null,
    evidence_detail: null,
    retry_after_secs: null,
    http_status: null,
    exit_proof: 'unconfirmed',
    exit_family: 'unknown',
    observed_exit_ip: null,
  },
]

const makeUnlockItem = (
  id: string,
  outcome: ServiceOutcome,
  overrides: Partial<UnlockItem_Serialize> = {},
): UnlockItem_Serialize => {
  const base = BUILTIN_ITEMS.find((item) => item.id === id) ?? {
    id,
    name: id,
    category: 'custom',
    goal: 'web_reachability',
    outcome: 'pending',
    status: 'Pending',
    region: null,
    check_time: null,
    checked_at_ms: null,
    latency_ms: null,
    verification_scope: null,
    evidence_detail: null,
    retry_after_secs: null,
    http_status: null,
    exit_proof: 'unconfirmed',
    exit_family: 'unknown',
    observed_exit_ip: null,
  }
  return {
    ...base,
    outcome,
    status:
      outcome === 'available'
        ? 'Yes'
        : outcome === 'restricted'
          ? 'No'
          : outcome === 'web_reachable'
            ? 'Reachable'
            : outcome,
    checked_at_ms: Date.now(),
    latency_ms: 110,
    ...overrides,
  }
}

const createFakeIpController = (
  initialContext: IpCheckContext,
  initialResult: IpCheckResult | null = null,
) => {
  const listeners = new Set<() => void>()
  let snapshot = {
    context: initialContext as IpCheckContext | null,
    activeSeq: 1,
    status: (initialResult ? 'success' : 'idle') as
      | 'idle'
      | 'loading'
      | 'success'
      | 'error'
      | 'stale',
    data: initialResult,
    dataIdentityKey: initialResult ? initialContext.identityKey : null,
    error: null as Error | null,
    errorCode: null,
    isLoading: false,
    isStale: false,
    isDebouncing: false,
    nextRefreshAt: null as number | null,
  }

  const refresh = vi.fn(async () => initialResult)
  const controller: IpControllerLike = {
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    getSnapshot: () => snapshot,
    refresh,
  }

  const emitPatch = (patch: Partial<typeof snapshot>) => {
    snapshot = { ...snapshot, ...patch }
    listeners.forEach((listener) => listener())
  }

  return { controller, emitPatch, refresh }
}

let memoryStorage: Storage

beforeEach(() => {
  memoryStorage = createMemoryStorage()
  vi.stubGlobal('localStorage', memoryStorage)
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-26T00:00:00Z'))
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('IP observation fidelity and mismatch rejection (B-01)', () => {
  it('preserves valid zero fraudScore and false residential/broadcast flags independently per family', async () => {
    const nowMs = Date.now()
    const ipv4 = parseIpPureResponse(
      {
        ip: '203.0.113.20',
        fraudScore: 0,
        isResidential: false,
        isBroadcast: false,
        countryCode: 'US',
      },
      { observedAt: nowMs, checkId: 'v4' },
    )!
    const ipv6 = parseIpPureResponse(
      {
        ip: '2001:db8:85a3::8a2e:370:7334',
        countryCode: 'US',
      },
      { observedAt: nowMs, checkId: 'v6' },
    )!

    expect(ipv4.purity.score.riskScore).toBe(0)
    expect(ipv4.purity.score.convertedPurityScore).toBe(100)
    expect(ipv4.purity.isResidential).toBe(false)
    expect(ipv4.purity.isBroadcast).toBe(false)
    expect(ipv6.purity.score.riskScore).toBeNull()
    expect(ipv6.purity.score.convertedPurityScore).toBeNull()

    expect(toSanitizedIpSummary(ipv4).riskScore).toBe(0)
    expect(toSanitizedIpSummary(ipv6).riskScore).toBeNull()

    const mismatch = verifySupplementTargetIp(
      '198.51.100.99',
      '203.0.113.20',
      'IPQuery',
    )
    expect(mismatch).not.toBeNull()
    expect(mismatch?.reason).toBe('ip_mismatch')

    const ctx = makeGlobalContext('US-A', 'rec-a')
    const fakeIp = createFakeIpController(
      ctx,
      makeIpCheckResult([ipv4, ipv6], nowMs),
    )
    const diag = createDiagnosticController({
      ipController: fakeIp.controller,
      getUnlockItems: async () => BUILTIN_ITEMS,
    })
    await diag.init()

    const snap = diag.getSnapshot()
    expect(snap.ipObservations).toHaveLength(2)
    expect(snap.ipObservations[0].purity.score.riskScore).toBe(0)
    expect(snap.ipObservations[1].purity.score.riskScore).toBeNull()
  })
})

describe('privacy redaction, opt-in history, and legacy results (B-02)', () => {
  it('always redacts full IPv4/IPv6, raw node names, echoed exit IPs, credentials, and tokens without double-redaction artifacts', () => {
    const nowMs = Date.now()
    const ipv4 = parseIpPureResponse(
      { ip: '203.0.113.10', fraudScore: 10, countryCode: 'US' },
      { observedAt: nowMs, checkId: 'v4' },
    )!
    const ipv6 = parseIpPureResponse(
      { ip: '2001:db8:85a3::8a2e:370:7334', countryCode: 'US' },
      { observedAt: nowMs, checkId: 'v6' },
    )!
    const nodeTag = hashNodeIdentityKey(
      'profile-1|provider:PrivateSub:My Secret Node|vmess',
    )
    expect(nodeTag).toMatch(/^id_[0-9a-f]{32}$/)
    expect(hasLocalTagCollision('node-a', ['node-a', 'node-b'])).toBe(false)

    const report = formatSanitizedDiagnosticReport({
      mode: 'global',
      attributable: true,
      nodeTag,
      attributionReason: 'confirmed',
      observedAtMs: nowMs,
      ipObservations: [ipv4, ipv6],
      services: [
        {
          ...SAMPLE_SUCCESS_84.serviceResults['builtin:gemini'],
          name: 'Gemini https://alice:supersecret@example.com?token=tok_live_123456 Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.secret',
          exitEvidence: {
            status: 'confirmed',
            family: 'ipv4',
            observedExitIp: '203.0.113.10',
            basis: 'target_echoed_ip',
          },
        },
      ],
    })

    expect(report).not.toContain('203.0.113.10')
    expect(report).not.toContain('2001:db8:85a3::8a2e:370:7334')
    expect(report).not.toContain('PrivateSub')
    expect(report).not.toContain('My Secret Node')
    expect(report).not.toContain('alice:supersecret')
    expect(report).not.toContain('tok_live_123456')
    expect(report).not.toContain('eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9')
    expect(report).not.toContain('[redacted-url]]@')
    expect(report).toContain(nodeTag)
    expect(report).toContain('203.0.*.*')
    expect(report).toContain('2001:db8:*')
    expect(report).toContain('exit=confirmed:ipv4')

    const errText = sanitizeErrorMessage(
      new Error(
        'Proxy failed for https://bob:pw999@sub.example.invalid/feed?token=secret_q via 198.51.100.88',
      ),
    )
    expect(errText).not.toContain('bob:pw999')
    expect(errText).not.toContain('secret_q')
    expect(errText).not.toContain('198.51.100.88')

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    debugLog(
      'Diagnostic probe https://carol:pass123@api.example.invalid?key=abc_xyz exit 203.0.113.99',
    )
    const logged = logSpy.mock.calls.flat().join(' ')
    expect(logged).not.toContain('carol:pass123')
    expect(logged).not.toContain('abc_xyz')
    expect(logged).not.toContain('203.0.113.99')
    logSpy.mockRestore()
  })

  it('keeps history disabled by default, evicts the 31st entry & >7d items without raw node names/IPs, and preserves favorites/custom targets on clear', async () => {
    const nowMs = Date.now()
    const ctx = makeGlobalContext('My Secret Node 123', 'rec-secret')
    const ipv4 = parseIpPureResponse(
      { ip: '203.0.113.42', fraudScore: 15, countryCode: 'JP' },
      { observedAt: nowMs, checkId: 'v4' },
    )!
    const fakeIp = createFakeIpController(ctx, makeIpCheckResult([ipv4], nowMs))
    const diag = createDiagnosticController({
      ipController: fakeIp.controller,
      getUnlockItems: async () => BUILTIN_ITEMS,
      checkServiceBatch: async (_batchId, targets) =>
        targets.map((target) =>
          makeUnlockItem(target.id, 'available', {
            exit_proof: 'target_echoed_ip',
            exit_family: 'ipv4',
            observed_exit_ip: '203.0.113.42',
          }),
        ),
    })

    await diag.init()
    expect(diag.getSnapshot().historyEnabled).toBe(false)
    expect(diag.getSnapshot().history).toEqual([])
    expect(memoryStorage.getItem(DIAGNOSTIC_HISTORY_STORAGE_KEY)).toBeNull()

    diag.toggleFavorite({
      nodeKey: ctx.attribution.nodeKey!,
      profileUid: 'profile-1',
      name: 'My Secret Node 123',
    })
    const added = diag.addCustomTarget({
      name: 'My Site',
      url: 'https://example.org',
      category: 'custom',
    })
    expect(added.ok).toBe(true)

    await diag.runServiceCheck(['builtin:gemini'])
    expect(memoryStorage.getItem(DIAGNOSTIC_HISTORY_STORAGE_KEY)).toBeNull()

    diag.setHistoryEnabled(true)
    expect(memoryStorage.getItem(DIAGNOSTIC_HISTORY_ENABLED_KEY)).toBe('true')
    await diag.runServiceCheck(['builtin:gemini'])

    const rawStored =
      memoryStorage.getItem(DIAGNOSTIC_HISTORY_STORAGE_KEY) ?? ''
    expect(rawStored).not.toBe('')
    expect(rawStored).not.toContain('203.0.113.42')
    expect(rawStored).not.toContain('My Secret Node 123')
    expect(rawStored).not.toContain('provider:MainSub')
    expect(rawStored).toContain('203.0.*.*')
    const parsedHistory = JSON.parse(
      rawStored,
    ) as SanitizedDiagnosticHistoryEntry[]
    expect(parsedHistory[0].nodeFingerprint).toMatch(/^id_[0-9a-f]{32}$/)
    expect(parsedHistory[0].services[0].exitProofStatus).toBe('confirmed')
    expect(parsedHistory[0].services[0].exitFamily).toBe('ipv4')

    // Write 30 more rounds (total 31 entries) and verify eviction to max 30.
    for (let i = 0; i < 30; i++) {
      vi.advanceTimersByTime(1000)
      await diag.runServiceCheck(['builtin:gemini'])
    }
    expect(diag.getSnapshot().history).toHaveLength(
      DIAGNOSTIC_HISTORY_MAX_ENTRIES,
    )

    const manyEntries: SanitizedDiagnosticHistoryEntry[] = Array.from(
      { length: 40 },
      (_, idx) => ({
        id: `h-${idx}`,
        recordedAtMs:
          idx === 39
            ? Date.now() - DIAGNOSTIC_HISTORY_TTL_MS - 1000
            : Date.now() - idx * 1000,
        nodeFingerprint: hashNodeIdentityKey('node-x'),
        mode: 'global',
        attributable: true,
        targetSetKey: 'builtin:gemini',
        ipSummaries: [],
        services: [],
      }),
    )
    const pruned = pruneDiagnosticHistory(manyEntries, Date.now())
    expect(pruned).toHaveLength(DIAGNOSTIC_HISTORY_MAX_ENTRIES)
    expect(pruned.some((entry) => entry.id === 'h-39')).toBe(false)

    diag.clearHistory()
    expect(memoryStorage.getItem(DIAGNOSTIC_HISTORY_STORAGE_KEY)).toBeNull()
    expect(Object.keys(loadFavoriteNodes())).toHaveLength(1)
    expect(loadCustomTargets()).toHaveLength(1)

    diag.setHistoryEnabled(false)
    expect(memoryStorage.getItem(DIAGNOSTIC_HISTORY_ENABLED_KEY)).toBe('false')
    expect(memoryStorage.getItem(FAVORITE_NODES_STORAGE_KEY)).not.toBeNull()
    expect(
      memoryStorage.getItem(CUSTOM_UNLOCK_TARGETS_STORAGE_KEY),
    ).not.toBeNull()
  })

  it('marks legacy stored unlock results as pending retest and excludes them from D quality scores', async () => {
    memoryStorage.setItem(
      LEGACY_UNLOCK_RESULTS_STORAGE_KEY,
      JSON.stringify([
        {
          name: 'Gemini',
          status: 'Yes',
          region: '🇺🇸US',
          check_time: '2026-12-20 12:00:00',
        },
      ]),
    )
    const ctx = makeGlobalContext('US-A', 'rec-a')
    const fakeIp = createFakeIpController(ctx)
    const diag = createDiagnosticController({
      ipController: fakeIp.controller,
      getUnlockItems: async () => BUILTIN_ITEMS,
    })

    await diag.init()
    const gemini = diag.getSnapshot().serviceResults['builtin:gemini']
    expect(gemini.outcome).toBe('pending')
    expect(gemini.legacyPendingRetest).toBe(true)

    const score = computeNodeQualityScore({
      family: 'ipv4',
      attribution: SAMPLE_SUCCESS_84.attribution,
      ipObservations: SAMPLE_SUCCESS_84.ipObservations,
      serviceResults: {
        ...SAMPLE_SUCCESS_84.serviceResults,
        'builtin:gemini': gemini,
      },
      selectedFunctionalTargetIds: DEFAULT_FUNCTIONAL_TARGET_IDS,
      delaySamples: SAMPLE_SUCCESS_84.delaySamples,
      delayTestUrl: DEFAULT_LATENCY_TEST_URL,
      nowMs: SAMPLE_SUCCESS_84.nowMs,
    })
    expect(score.unconfirmedCount).toBe(1)
    expect(score.total).toBeNull()
    expect(score.missingReasons).toContain('unconfirmed_services')
  })
})

describe('batch execution, retry, cooldown, cancel, and custom URL invalidation (C-02)', () => {
  it('supports mixed built-in + custom batch, single test, retry-failed only, and 429 cooldown', async () => {
    const ctx = makeGlobalContext('US-A', 'rec-a')
    const fakeIp = createFakeIpController(ctx)
    const batchCalls: ServiceTargetRequest[][] = []

    const diag = createDiagnosticController({
      ipController: fakeIp.controller,
      getUnlockItems: async () => BUILTIN_ITEMS,
      checkServiceBatch: async (batchId, targets, onEvent) => {
        batchCalls.push(targets)
        const items = targets.map((target) => {
          if (target.kind === 'custom') {
            return makeUnlockItem(target.id, 'web_reachable', {
              name: target.name,
              goal: 'web_reachability',
              category: 'custom',
            })
          }
          if (batchCalls.length === 1 && target.id === 'builtin:chatgpt') {
            return makeUnlockItem(target.id, 'rate_limited', {
              retry_after_secs: 60,
              http_status: 429,
            })
          }
          if (batchCalls.length === 1 && target.id === 'builtin:youtube') {
            return makeUnlockItem(target.id, 'error_timeout')
          }
          return makeUnlockItem(target.id, 'available')
        })
        for (const item of items) {
          onEvent({ batch_id: batchId, item } as ServiceBatchEvent_Deserialize)
        }
        return items
      },
    })

    await diag.init()
    const custom = diag.addCustomTarget({
      name: 'Docs',
      url: 'https://docs.example.com',
    })
    expect(custom.ok).toBe(true)
    if (!custom.ok) return

    await diag.runServiceCheck([
      'builtin:gemini',
      'builtin:chatgpt',
      'builtin:youtube',
      custom.target.id,
    ])
    expect(batchCalls[0]).toHaveLength(4)
    expect(diag.getSnapshot().serviceResults[custom.target.id].outcome).toBe(
      'web_reachable',
    )
    expect(diag.getSnapshot().serviceResults['builtin:chatgpt'].outcome).toBe(
      'rate_limited',
    )

    // Retry while ChatGPT is inside its 60s 429 cooldown: skips ChatGPT and completed items.
    await diag.retryFailedServices()
    expect(batchCalls[1].map((t) => t.id)).toEqual(['builtin:youtube'])

    // Once cooldown expires, retrying only ChatGPT succeeds.
    vi.advanceTimersByTime(61_000)
    await diag.runServiceCheck(['builtin:chatgpt'])
    expect(batchCalls[2].map((t) => t.id)).toEqual(['builtin:chatgpt'])
    expect(diag.getSnapshot().serviceResults['builtin:chatgpt'].outcome).toBe(
      'available',
    )
  })

  it('cancels in-flight batch, calls cancelServiceBatch, and drops late events/results', async () => {
    const ctx = makeGlobalContext('US-A', 'rec-a')
    const fakeIp = createFakeIpController(ctx)
    const deferred = createDeferred<UnlockItem_Serialize[]>()
    const lateHandler: {
      fn: ((event: ServiceBatchEvent_Deserialize) => void) | null
    } = { fn: null }
    let activeId = ''
    const cancelSpy = vi.fn(async () => true)

    const diag = createDiagnosticController({
      ipController: fakeIp.controller,
      getUnlockItems: async () => BUILTIN_ITEMS,
      checkServiceBatch: async (batchId, _targets, onEvent) => {
        activeId = batchId
        lateHandler.fn = onEvent
        return deferred.promise
      },
      cancelServiceBatch: cancelSpy,
    })

    await diag.init()
    const runPromise = diag.runServiceCheck([
      'builtin:gemini',
      'builtin:chatgpt',
    ])
    expect(diag.getSnapshot().batchStatus).toBe('running')

    diag.cancelServiceCheck()
    expect(cancelSpy).toHaveBeenCalledWith(activeId)
    expect(diag.getSnapshot().batchStatus).toBe('cancelled')
    expect(diag.getSnapshot().serviceResults['builtin:gemini'].outcome).toBe(
      'cancelled',
    )

    lateHandler.fn?.({
      batch_id: activeId,
      item: makeUnlockItem('builtin:gemini', 'available'),
    } as ServiceBatchEvent_Deserialize)
    deferred.resolve([makeUnlockItem('builtin:gemini', 'available')])
    await runPromise

    expect(diag.getSnapshot().serviceResults['builtin:gemini'].outcome).toBe(
      'cancelled',
    )
  })

  it('bumps urlVersion and invalidates prior result when editing a custom target URL', async () => {
    const ctx = makeGlobalContext('US-A', 'rec-a')
    const fakeIp = createFakeIpController(ctx)
    const deferred = createDeferred<UnlockItem_Serialize[]>()
    const staleHandler: {
      fn: ((event: ServiceBatchEvent_Deserialize) => void) | null
    } = { fn: null }
    let callIdx = 0
    let inFlightBatchId = ''

    const diag = createDiagnosticController({
      ipController: fakeIp.controller,
      getUnlockItems: async () => BUILTIN_ITEMS,
      checkServiceBatch: async (batchId, targets, onEvent) => {
        callIdx += 1
        if (callIdx === 1) {
          return targets.map((t) =>
            makeUnlockItem(t.id, 'web_reachable', {
              name: t.kind === 'custom' ? t.name : t.id,
            }),
          )
        }
        inFlightBatchId = batchId
        staleHandler.fn = onEvent
        return deferred.promise
      },
    })

    await diag.init()
    const added = diag.addCustomTarget({
      name: 'Portal',
      url: 'https://v1.example.com',
    })
    expect(added.ok).toBe(true)
    if (!added.ok) return

    await diag.runServiceCheck([added.target.id])
    expect(diag.getSnapshot().serviceResults[added.target.id].outcome).toBe(
      'web_reachable',
    )

    const updated = diag.updateCustomTarget(added.target.id, {
      name: 'Portal',
      url: 'https://v2.example.com',
    })
    expect(updated.ok).toBe(true)
    if (!updated.ok) return
    expect(updated.target.urlVersion).toBe(2)
    expect(diag.getSnapshot().serviceResults[added.target.id]).toBeUndefined()

    const inFlight = diag.runServiceCheck([added.target.id])
    diag.updateCustomTarget(added.target.id, {
      name: 'Portal',
      url: 'https://v3.example.com',
    })
    staleHandler.fn?.({
      batch_id: inFlightBatchId,
      item: makeUnlockItem(added.target.id, 'web_reachable'),
    } as ServiceBatchEvent_Deserialize)
    deferred.resolve([makeUnlockItem(added.target.id, 'web_reachable')])
    await inFlight

    expect(diag.getSnapshot().serviceResults[added.target.id]).toBeUndefined()
  })
})

describe('cross-page coordination, switch guards, and recovery (联调-01/02/03)', () => {
  it('handles rapid A -> B -> A switches without leaking late A1 data, and invalidates on port/coreEpoch change', async () => {
    const ctxA = makeGlobalContext('US-A', 'rec-a', {
      mixedPort: 7897,
      coreEpoch: 0,
    })
    const ctxB = makeGlobalContext('JP-B', 'rec-b', {
      mixedPort: 7897,
      coreEpoch: 0,
    })
    const fakeIp = createFakeIpController(ctxA)
    const cancelSpy = vi.fn(async () => true)
    const deferredA1 = createDeferred<UnlockItem_Serialize[]>()
    let callCount = 0

    const diag = createDiagnosticController({
      ipController: fakeIp.controller,
      getUnlockItems: async () => BUILTIN_ITEMS,
      cancelServiceBatch: cancelSpy,
      checkServiceBatch: async (_batchId, targets) => {
        callCount += 1
        if (callCount === 1) return deferredA1.promise
        return targets.map((t) => makeUnlockItem(t.id, 'restricted'))
      },
    })

    await diag.init()
    const a1Promise = diag.runServiceCheck(['builtin:gemini'])
    const a1BatchId = diag.getSnapshot().activeBatchId

    // Switch A -> B: A1 cancelled, B starts clean.
    fakeIp.emitPatch({ context: ctxB, data: null, dataIdentityKey: null })
    expect(cancelSpy).toHaveBeenCalledWith(a1BatchId)
    expect(diag.getSnapshot().serviceResults).toEqual({})

    // Switch B -> A and run fresh A2.
    fakeIp.emitPatch({ context: ctxA, data: null, dataIdentityKey: null })
    await diag.runServiceCheck(['builtin:gemini'])
    expect(diag.getSnapshot().serviceResults['builtin:gemini'].outcome).toBe(
      'restricted',
    )

    // Late A1 finishes as available; must NOT overwrite A2's restricted result.
    deferredA1.resolve([makeUnlockItem('builtin:gemini', 'available')])
    await a1Promise
    expect(diag.getSnapshot().serviceResults['builtin:gemini'].outcome).toBe(
      'restricted',
    )

    // Port change invalidates context identityKey and cancels active batch.
    const ctxPortChanged = makeGlobalContext('US-A', 'rec-a', {
      mixedPort: 7899,
      coreEpoch: 0,
    })
    fakeIp.emitPatch({
      context: ctxPortChanged,
      data: null,
      dataIdentityKey: null,
    })
    expect(diag.getSnapshot().context?.identityKey).not.toBe(ctxA.identityKey)

    // coreEpoch restart invalidates context identityKey.
    const ctxRestarted = makeGlobalContext('US-A', 'rec-a', {
      mixedPort: 7899,
      coreEpoch: 1,
    })
    fakeIp.emitPatch({
      context: ctxRestarted,
      data: null,
      dataIdentityKey: null,
    })
    expect(diag.getSnapshot().context?.coreEpoch).toBe(1)
  })

  it('keeps rule-mode results unattributed in D while sharing a single snapshot with zero duplicate requests', async () => {
    const ruleCtx = makeGlobalContext('US-A', 'rec-a', { mode: 'rule' })
    const nowMs = Date.now()
    const ipv4 = parseIpPureResponse(
      { ip: '203.0.113.5', fraudScore: 5, countryCode: 'US' },
      { observedAt: nowMs, checkId: 'r1' },
    )!
    const fetchIpInfo = vi.fn(async () => makeIpCheckResult([ipv4], nowMs))
    const realIpController = createIpCheckController({ fetchIpInfo })
    realIpController.setContext(ruleCtx)

    const getUnlockItems = vi.fn(async () => BUILTIN_ITEMS)
    const checkServiceBatch = vi.fn(
      async (_batchId, targets: ServiceTargetRequest[]) =>
        targets.map((t) => makeUnlockItem(t.id, 'available')),
    )

    const diag = createDiagnosticController({
      ipController: realIpController,
      getUnlockItems,
      checkServiceBatch,
    })

    const subB = vi.fn()
    const subC = vi.fn()
    const subD = vi.fn()
    const unsubB = diag.subscribe(subB)
    const unsubC = diag.subscribe(subC)
    const unsubD = diag.subscribe(subD)

    await Promise.all([diag.init(), diag.init()])
    expect(getUnlockItems).toHaveBeenCalledTimes(1)

    await diag.runJointCheck()
    expect(fetchIpInfo).toHaveBeenCalledTimes(1)
    expect(checkServiceBatch).toHaveBeenCalledTimes(1)

    const snap = diag.getSnapshot()
    expect(snap.context?.attribution.attributable).toBe(false)
    expect(snap.context?.attribution.reason).toBe('rule_mode')
    expect(snap.serviceResults['builtin:gemini'].outcome).toBe('available')

    // Simulated 5-minute periodic IP refresh must NOT trigger C batch checks.
    vi.advanceTimersByTime(300_000)
    await realIpController.refresh()
    expect(checkServiceBatch).toHaveBeenCalledTimes(1)
    expect(subB).toHaveBeenCalled()
    expect(subC).toHaveBeenCalled()
    expect(subD).toHaveBeenCalled()

    unsubB()
    unsubC()
    unsubD()
    diag.dispose()
    realIpController.dispose()
  })

  it('recovers cleanly from offline error and cancellation, and matches canonical edge fixtures', async () => {
    let online = false
    const ctx = makeGlobalContext('US-A', 'rec-a')
    const fakeIp = createFakeIpController(ctx)
    const diag = createDiagnosticController({
      ipController: fakeIp.controller,
      getUnlockItems: async () => BUILTIN_ITEMS,
      isOnline: () => online,
      checkServiceBatch: async (_batchId, targets) =>
        targets.map((t) => makeUnlockItem(t.id, 'available')),
    })

    await diag.init()
    const offlineResults = await diag.runServiceCheck(['builtin:gemini'])
    expect(offlineResults).toEqual([])
    expect(diag.getSnapshot().batchStatus).toBe('failed')
    expect(diag.getSnapshot().batchError).toMatch(/offline/i)

    online = true
    const recovered = await diag.runServiceCheck(['builtin:gemini'])
    expect(recovered).toHaveLength(1)
    expect(diag.getSnapshot().batchStatus).toBe('success')

    expect(SAMPLE_SWITCHING.ipObservations).toEqual([])
    expect(SAMPLE_SWITCHING.serviceResults).toEqual({})

    const timeoutScore = computeNodeQualityScore({
      family: 'ipv4',
      attribution: SAMPLE_TIMEOUT.attribution,
      ipObservations: SAMPLE_TIMEOUT.ipObservations,
      serviceResults: SAMPLE_TIMEOUT.serviceResults,
      selectedFunctionalTargetIds: SAMPLE_TIMEOUT.selectedFunctionalTargetIds,
      delaySamples: SAMPLE_TIMEOUT.delaySamples,
      delayTestUrl: SAMPLE_TIMEOUT.delayTestUrl,
      nowMs: SAMPLE_TIMEOUT.nowMs,
    })
    expect(timeoutScore.total).toBeNull()
    expect(timeoutScore.unconfirmedCount).toBe(4)

    const unattrScore = computeNodeQualityScore({
      family: 'ipv4',
      attribution: SAMPLE_UNATTRIBUTED.attribution,
      ipObservations: SAMPLE_UNATTRIBUTED.ipObservations,
      serviceResults: SAMPLE_UNATTRIBUTED.serviceResults,
      selectedFunctionalTargetIds:
        SAMPLE_UNATTRIBUTED.selectedFunctionalTargetIds,
      delaySamples: SAMPLE_UNATTRIBUTED.delaySamples,
      delayTestUrl: SAMPLE_UNATTRIBUTED.delayTestUrl,
      nowMs: SAMPLE_UNATTRIBUTED.nowMs,
    })
    expect(unattrScore.attributable).toBe(false)
    expect(unattrScore.total).toBeNull()
    expect(unattrScore.missingReasons).toContain('unattributed')
  })
})

describe('BCD-01 latency top-up, joint cancel, epoch invalidation, exit proof mapping, and DNS honesty', () => {
  it('tops up latency samples from 2->3 in 1 probe, skips when already 3, caps failures at 3, and supports manual retry', async () => {
    const ctx = makeGlobalContext('US-A', 'rec-a')
    const nowMs = Date.now()
    const ipv4 = parseIpPureResponse(
      { ip: '203.0.113.10', fraudScore: 10, countryCode: 'US' },
      { observedAt: nowMs, checkId: 'v4' },
    )!
    const fakeIp = createFakeIpController(ctx, makeIpCheckResult([ipv4], nowMs))
    let probeCalls = 0
    let failMode = true

    const diag = createDiagnosticController({
      ipController: fakeIp.controller,
      getUnlockItems: async () => BUILTIN_ITEMS,
      checkServiceBatch: async (_batchId, targets) =>
        targets.map((t) =>
          makeUnlockItem(t.id, 'available', {
            exit_proof: 'target_echoed_ip',
            exit_family: 'ipv4',
            observed_exit_ip: '203.0.113.10',
          }),
        ),
      delayProbe: async () => {
        probeCalls += 1
        if (failMode) {
          return { delay: 0 }
        }
        return { delay: 95 }
      },
    })

    await diag.init()

    // All 3 attempts fail -> capped at 3, status failed, no infinite loop.
    await diag.runJointCheck()
    expect(probeCalls).toBe(3)
    expect(diag.getSnapshot().jointDelay.status).toBe('failed')
    expect(diag.getSnapshot().jointDelay.attempts).toBe(3)
    expect(diag.getSnapshot().jointDelay.error).toBeTruthy()

    // Manual retry succeeds with 3 valid samples.
    failMode = false
    probeCalls = 0
    await diag.retryLatencyTopUp()
    expect(probeCalls).toBe(3)
    expect(diag.getSnapshot().jointDelay.status).toBe('done')
    expect(diag.getSnapshot().jointDelay.validSamples).toBe(3)

    // Re-running when 3 fresh samples exist performs 0 extra probes.
    probeCalls = 0
    await diag.retryLatencyTopUp()
    expect(probeCalls).toBe(0)
    expect(diag.getSnapshot().jointDelay.attempts).toBe(0)
    expect(diag.getSnapshot().jointDelay.status).toBe('done')

    // With 2 valid samples remaining, tops up with exactly 1 probe.
    const nodeKey = ctx.attribution.nodeKey!
    diag.getSnapshot().nodeSnapshots[nodeKey].delaySamples = [
      { delay: 80, time: Date.now() - 2000, testUrl: DEFAULT_LATENCY_TEST_URL },
      { delay: 90, time: Date.now() - 1000, testUrl: DEFAULT_LATENCY_TEST_URL },
    ]
    probeCalls = 0
    await diag.retryLatencyTopUp()
    expect(probeCalls).toBe(1)
    expect(diag.getSnapshot().jointDelay.validSamples).toBe(3)
    expect(diag.getSnapshot().jointDelay.status).toBe('done')
  })

  it('skips latency top-up in rule mode, fails safely without proxy port, and cancels both tasks in cancelJointCheck', async () => {
    const ruleCtx = makeGlobalContext('US-A', 'rec-a', { mode: 'rule' })
    const fakeRuleIp = createFakeIpController(ruleCtx)
    const ruleProbe = vi.fn(async () => ({ delay: 80 }))
    const ruleDiag = createDiagnosticController({
      ipController: fakeRuleIp.controller,
      getUnlockItems: async () => BUILTIN_ITEMS,
      delayProbe: ruleProbe,
    })
    await ruleDiag.init()
    await ruleDiag.retryLatencyTopUp()
    expect(ruleDiag.getSnapshot().jointDelay.status).toBe('skipped')
    expect(ruleProbe).not.toHaveBeenCalled()

    const noPortCtx = deriveIpCheckContext({
      profileUid: 'profile-1',
      mode: 'global',
      proxyView: makeProxyView('US-A', 'rec-a'),
      mixedPort: 0,
      runningMode: 'NotRunning',
    })
    const fakeNoPortIp = createFakeIpController(noPortCtx)
    const noPortProbe = vi.fn(async () => ({ delay: 80 }))
    const noPortDiag = createDiagnosticController({
      ipController: fakeNoPortIp.controller,
      getUnlockItems: async () => BUILTIN_ITEMS,
      delayProbe: noPortProbe,
    })
    await noPortDiag.init()
    await noPortDiag.retryLatencyTopUp()
    expect(noPortDiag.getSnapshot().jointDelay.status).toBe('failed')
    expect(noPortProbe).not.toHaveBeenCalled()

    const globalCtx = makeGlobalContext('US-A', 'rec-a')
    const fakeIp = createFakeIpController(globalCtx)
    const batchDeferred = createDeferred<UnlockItem_Serialize[]>()
    const delayDeferred = createDeferred<{ delay: number }>()
    const cancelSpy = vi.fn(async () => true)
    const diag = createDiagnosticController({
      ipController: fakeIp.controller,
      getUnlockItems: async () => BUILTIN_ITEMS,
      cancelServiceBatch: cancelSpy,
      checkServiceBatch: async () => batchDeferred.promise,
      delayProbe: async () => delayDeferred.promise,
    })
    await diag.init()
    const jointPromise = diag.runJointCheck()
    expect(diag.getSnapshot().batchStatus).toBe('running')
    expect(diag.getSnapshot().jointDelay.status).toBe('running')

    diag.cancelJointCheck()
    expect(cancelSpy).toHaveBeenCalledTimes(1)
    expect(diag.getSnapshot().batchStatus).toBe('cancelled')
    expect(diag.getSnapshot().jointDelay.status).toBe('cancelled')

    batchDeferred.resolve([makeUnlockItem('builtin:gemini', 'available')])
    delayDeferred.resolve({ delay: 60 })
    await jointPromise
    expect(diag.getSnapshot().batchStatus).toBe('cancelled')
    expect(diag.getSnapshot().jointDelay.status).toBe('cancelled')
  })

  it('clears nodeSnapshots and delay sample history on runtime epoch change while preserving favorites', async () => {
    const clearSpy = vi.spyOn(delayManager, 'clearSampleHistory')
    const ctxEpoch0 = makeGlobalContext('US-A', 'rec-a', {
      mixedPort: 7897,
      coreEpoch: 0,
    })
    const fakeIp = createFakeIpController(ctxEpoch0)
    const diag = createDiagnosticController({
      ipController: fakeIp.controller,
      getUnlockItems: async () => BUILTIN_ITEMS,
      checkServiceBatch: async (_batchId, targets) =>
        targets.map((t) =>
          makeUnlockItem(t.id, 'available', {
            exit_proof: 'target_echoed_ip',
            exit_family: 'ipv4',
            observed_exit_ip: '203.0.113.10',
          }),
        ),
    })

    await diag.init()
    diag.toggleFavorite({
      nodeKey: ctxEpoch0.attribution.nodeKey!,
      profileUid: 'profile-1',
      name: 'US-A',
    })
    await diag.runServiceCheck(['builtin:gemini'])
    expect(Object.keys(diag.getSnapshot().nodeSnapshots)).toHaveLength(1)

    // Port change triggers runtime epoch reset.
    const ctxPort7899 = makeGlobalContext('US-A', 'rec-a', {
      mixedPort: 7899,
      coreEpoch: 0,
    })
    fakeIp.emitPatch({
      context: ctxPort7899,
      data: null,
      dataIdentityKey: null,
    })
    expect(diag.getSnapshot().nodeSnapshots).toEqual({})
    expect(diag.getSnapshot().serviceResults).toEqual({})
    expect(clearSpy).toHaveBeenCalledTimes(1)
    expect(Object.keys(diag.getSnapshot().favorites)).toHaveLength(1)

    // coreEpoch restart also triggers runtime epoch reset.
    await diag.runServiceCheck(['builtin:gemini'])
    expect(Object.keys(diag.getSnapshot().nodeSnapshots)).toHaveLength(1)
    const ctxCore1 = makeGlobalContext('US-A', 'rec-a', {
      mixedPort: 7899,
      coreEpoch: 1,
    })
    fakeIp.emitPatch({ context: ctxCore1, data: null, dataIdentityKey: null })
    expect(diag.getSnapshot().nodeSnapshots).toEqual({})
    expect(clearSpy).toHaveBeenCalledTimes(2)
    expect(Object.keys(diag.getSnapshot().favorites)).toHaveLength(1)
    clearSpy.mockRestore()
  })

  it('maps Rust exit_proof strictly and keeps DNS consistency opt-in without hidden probes', async () => {
    const ctx = makeGlobalContext('US-A', 'rec-a')
    const fakeIp = createFakeIpController(ctx)
    const diag = createDiagnosticController({
      ipController: fakeIp.controller,
      getUnlockItems: async () => BUILTIN_ITEMS,
      checkServiceBatch: async (_batchId, targets) =>
        targets.map((t) =>
          t.id === 'builtin:chatgpt'
            ? makeUnlockItem(t.id, 'region_only', {
                exit_proof: 'target_echoed_ip',
                exit_family: 'ipv6',
                observed_exit_ip: '2001:db8::60',
              })
            : makeUnlockItem(t.id, 'available', {
                exit_proof: 'unconfirmed',
                exit_family: 'unknown',
                observed_exit_ip: null,
              }),
        ),
    })

    await diag.init()
    await diag.runServiceCheck(['builtin:gemini', 'builtin:chatgpt'])
    expect(
      diag.getSnapshot().serviceResults['builtin:chatgpt'].exitEvidence,
    ).toEqual({
      status: 'confirmed',
      family: 'ipv6',
      observedExitIp: '2001:db8::60',
      basis: 'target_echoed_ip',
    })
    expect(
      diag.getSnapshot().serviceResults['builtin:gemini'].exitEvidence,
    ).toEqual({
      status: 'unconfirmed',
      family: 'unknown',
      observedExitIp: null,
      basis: 'proxy_loopback_only',
    })

    expect(diag.getSnapshot().dnsState.status).toBe('untested')
    await diag.checkDnsConsistencyWithConsent(false)
    expect(diag.getSnapshot().dnsState.status).toBe('untested')
    await diag.checkDnsConsistencyWithConsent(true)
    expect(diag.getSnapshot().dnsState.status).toBe('unavailable')
    expect(diag.getSnapshot().dnsState.resolverSummary).toBeNull()
    expect(diag.getSnapshot().dnsState.note).toMatch(
      /does not prove a DNS leak/i,
    )
  })
})

it('shares list delay samples across groups by record and URL without counting other nodes', async () => {
  const ctx = makeGlobalContext('US-A', 'rec-a')
  const fakeIp = createFakeIpController(ctx)
  const probe = vi.fn(async () => ({ delay: 55 }))
  const diag = createDiagnosticController({
    ipController: fakeIp.controller,
    getUnlockItems: async () => BUILTIN_ITEMS,
    delayProbe: probe,
  })
  await diag.init()
  const member = makeProxyView('US-A', 'rec-a').records['rec-a']
  const mock = vi
    .spyOn(delayManager, 'unifiedDelayCheck')
    .mockResolvedValue({ delay: 84 })
  const check = async (group: string, node = member) => {
    const task = delayManager.checkDelay(
      {
        kind: 'node',
        node,
        ref: { kind: 'node', name: node.name, recordId: node.recordId },
      },
      group,
      3000,
    )
    await vi.advanceTimersByTimeAsync(501)
    await task
  }
  try {
    await check('first')
    await check('second')
    await check('first', { ...member, recordId: 'rec-b' })
    delayManager.setUrl('different', 'https://example.org/test')
    await check('different')
    const snap = diag.getSnapshot().nodeSnapshots[ctx.attribution.nodeKey!]
    expect(snap.delaySamples).toHaveLength(2)
    await diag.retryLatencyTopUp()
    expect(probe).toHaveBeenCalledTimes(1)
    expect(
      diag.getSnapshot().nodeSnapshots[ctx.attribution.nodeKey!].delaySamples,
    ).toHaveLength(3)
  } finally {
    diag.dispose()
    mock.mockRestore()
    delayManager.clearSampleHistory()
  }
})
