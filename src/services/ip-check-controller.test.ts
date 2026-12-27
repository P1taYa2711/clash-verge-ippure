import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ProxyViewV1 } from '@/types/proxy-view'

import { IpCheckError, type IpCheckResult } from './api'
import {
  createIpCheckController,
  deriveIpCheckContext,
  IP_CHECK_DEBOUNCE_MS,
  IP_CHECK_REFRESH_INTERVAL_MS,
} from './ip-check-controller'
import { createEmptyPurity } from './ip-purity'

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

const makeObservation = (
  ip: string,
  observedAt = Date.now(),
): IpCheckResult => {
  const purity = createEmptyPurity('IPPure')
  const base = {
    ip,
    normalizedIp: ip,
    family: 'ipv4' as const,
    observedAt,
    checkId: `check-${ip}-${observedAt}`,
    baseProvider: 'IPPure',
    country_code: 'JP',
    country: 'Japan',
    region: 'Tokyo',
    city: 'Tokyo',
    organization: 'Test ISP',
    asn: 64512,
    asn_organization: 'Test ISP',
    longitude: 139.69,
    latitude: 35.68,
    timezone: 'Asia/Tokyo',
    purity,
    mismatches: [],
  }
  return {
    ...base,
    lastFetchTs: observedAt,
    alternateObservation: null,
    observations: [base],
    context: null,
    diagnostics: {
      requestCount: 1,
      durationMs: 120,
      budgetExhausted: false,
      timedOut: false,
    },
  }
}

const makeProxyView = (
  nowNode: string,
  options: {
    groupType?: string
    recordId?: string
    globalNow?: string
  } = {},
): ProxyViewV1 => {
  const recordId = options.recordId ?? `core:${nowNode}`
  const groupType = options.groupType ?? 'Selector'
  return {
    version: 1,
    direct: null,
    global: {
      name: 'GLOBAL',
      type: 'Selector',
      now: options.globalNow ?? 'Proxy',
      hidden: false,
      members: [{ kind: 'group', name: 'Proxy' }],
    },
    groups: [
      {
        name: 'Proxy',
        type: groupType,
        now: nowNode,
        hidden: false,
        members: [{ kind: 'node', name: nowNode, recordId }],
      },
    ],
    records: {
      [recordId]: {
        recordId,
        name: nowNode,
        type: 'Shadowsocks',
        udp: true,
        xudp: false,
        tfo: false,
        mptcp: false,
        smux: false,
        history: [],
        source: { kind: 'core', proxyName: nowNode },
      },
    },
    standalone: [recordId],
  } as unknown as ProxyViewV1
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-25T12:00:00Z'))
})

afterEach(() => {
  vi.useRealTimers()
})

describe('deriveIpCheckContext', () => {
  it('distinguishes same-named nodes across different subscriptions/profiles', () => {
    const view = makeProxyView('HK-01')
    const subA = deriveIpCheckContext({
      profileUid: 'sub-a',
      profileName: 'Provider A',
      profileUpdated: 1000,
      mode: 'global',
      proxyView: view,
      runningMode: 'Service',
      mixedPort: 7897,
    })
    const subB = deriveIpCheckContext({
      profileUid: 'sub-b',
      profileName: 'Provider B',
      profileUpdated: 1000,
      mode: 'global',
      proxyView: view,
      runningMode: 'Service',
      mixedPort: 7897,
    })

    expect(subA.exitLabel).toBe('HK-01')
    expect(subB.exitLabel).toBe('HK-01')
    expect(subA.identityKey).not.toBe(subB.identityKey)
  })

  it('marks rule mode as uncertain per-request exit and changes identity when any group switches', () => {
    const first = deriveIpCheckContext({
      profileUid: 'sub-a',
      mode: 'rule',
      proxyView: makeProxyView('Node-A'),
      rules: [{ type: 'Match', proxy: 'Proxy' }],
      runningMode: 'Service',
      mixedPort: 7897,
    })
    const second = deriveIpCheckContext({
      profileUid: 'sub-a',
      mode: 'rule',
      proxyView: makeProxyView('Node-B'),
      rules: [{ type: 'Match', proxy: 'Proxy' }],
      runningMode: 'Service',
      mixedPort: 7897,
    })

    expect(first.isRuleMode).toBe(true)
    expect(first.chainUncertain).toBe(true)
    expect(first.identityKey).not.toBe(second.identityKey)
  })

  it('marks LoadBalance chain as uncertain and reflects core reconnect epoch', () => {
    const lb = deriveIpCheckContext({
      profileUid: 'sub-a',
      mode: 'global',
      proxyView: makeProxyView('Node-A', { groupType: 'LoadBalance' }),
      runningMode: 'Service',
      coreEpoch: 1,
      mixedPort: 7897,
    })
    const reconnected = deriveIpCheckContext({
      profileUid: 'sub-a',
      mode: 'global',
      proxyView: makeProxyView('Node-A', { groupType: 'LoadBalance' }),
      runningMode: 'Service',
      coreEpoch: 2,
      mixedPort: 7897,
    })

    expect(lb.chainUncertain).toBe(true)
    expect(lb.exitLabel).toBeNull()
    expect(lb.identityKey).not.toBe(reconnected.identityKey)
  })
})

describe('createIpCheckController A2 switch, stale-write, visibility, and timeout controls', () => {
  it('handles rapid A -> B -> A switching with cancellation, 1.5s debounce, and sequence guarding', async () => {
    const requests: Array<{
      signal: AbortSignal
      deferred: Deferred<IpCheckResult>
    }> = []
    const fetchIpInfo = vi.fn((options?: { signal?: AbortSignal }) => {
      const deferred = createDeferred<IpCheckResult>()
      requests.push({ signal: options!.signal!, deferred })
      return deferred.promise
    })

    const controller = createIpCheckController({ fetchIpInfo })
    controller.setActive(true)
    controller.setVisible(true)
    controller.setAutoRefresh(true)

    const ctxA = deriveIpCheckContext({
      profileUid: 'sub-1',
      mode: 'global',
      proxyView: makeProxyView('Node-A'),
      runningMode: 'Service',
      mixedPort: 7897,
    })
    const ctxB = deriveIpCheckContext({
      profileUid: 'sub-1',
      mode: 'global',
      proxyView: makeProxyView('Node-B'),
      runningMode: 'Service',
      mixedPort: 7897,
    })

    // Initial ready context A starts request #1 immediately.
    controller.setContext(ctxA, { ready: true })
    expect(fetchIpInfo).toHaveBeenCalledTimes(1)
    expect(controller.getSnapshot().isLoading).toBe(true)

    // Switch A -> B: cancels request #1 immediately and starts debounce.
    controller.setContext(ctxB, { ready: true })
    expect(requests[0].signal.aborted).toBe(true)
    expect(controller.getSnapshot().isStale).toBe(true)
    expect(controller.getSnapshot().isDebouncing).toBe(true)
    expect(controller.getSnapshot().data).toBeNull()

    // 500ms later, switch B -> A before debounce fires.
    await vi.advanceTimersByTimeAsync(500)
    controller.setContext(ctxA, { ready: true })
    expect(fetchIpInfo).toHaveBeenCalledTimes(1)

    // 1000ms later (1500ms since B, only 1000ms since returning to A) -> still debouncing.
    await vi.advanceTimersByTimeAsync(1000)
    expect(fetchIpInfo).toHaveBeenCalledTimes(1)

    // Remaining 500ms -> fires request #2 for final A.
    await vi.advanceTimersByTimeAsync(IP_CHECK_DEBOUNCE_MS - 1000)
    expect(fetchIpInfo).toHaveBeenCalledTimes(2)
    expect(controller.getSnapshot().isLoading).toBe(true)

    // Resolve request #2 (valid final A), then resolve stale request #1 (same identityKey A!) LAST.
    requests[1].deferred.resolve(makeObservation('198.51.100.2'))
    await Promise.resolve()
    expect(controller.getSnapshot().data?.ip).toBe('198.51.100.2')

    requests[0].deferred.resolve(makeObservation('192.0.2.1'))
    await Promise.resolve()

    // Stale response #1 MUST NOT overwrite #2 even though both have identityKey A!
    expect(controller.getSnapshot().data?.ip).toBe('198.51.100.2')
    expect(controller.getSnapshot().status).toBe('success')

    controller.dispose()
  })

  it('invalidates previous observation when switching to a same-named node in a different subscription', async () => {
    const fetchIpInfo = vi
      .fn()
      .mockResolvedValueOnce(makeObservation('192.0.2.10'))
      .mockResolvedValueOnce(makeObservation('203.0.113.20'))

    const controller = createIpCheckController({ fetchIpInfo })
    controller.setActive(true)
    controller.setVisible(true)
    controller.setAutoRefresh(true)

    controller.setContext(
      deriveIpCheckContext({
        profileUid: 'sub-alpha',
        mode: 'global',
        proxyView: makeProxyView('HK-01'),
        runningMode: 'Service',
        mixedPort: 7897,
      }),
      { ready: true },
    )
    await Promise.resolve()
    expect(controller.getSnapshot().data?.ip).toBe('192.0.2.10')

    controller.setContext(
      deriveIpCheckContext({
        profileUid: 'sub-beta',
        mode: 'global',
        proxyView: makeProxyView('HK-01'),
        runningMode: 'Service',
        mixedPort: 7897,
      }),
      { ready: true },
    )
    expect(controller.getSnapshot().isStale).toBe(true)
    expect(controller.getSnapshot().data).toBeNull()

    await vi.advanceTimersByTimeAsync(IP_CHECK_DEBOUNCE_MS)
    expect(controller.getSnapshot().data?.ip).toBe('203.0.113.20')
    expect(fetchIpInfo).toHaveBeenCalledTimes(2)

    controller.dispose()
  })

  it('ignores stale errors returning after a newer request starts without clearing loading state', async () => {
    const first = createDeferred<IpCheckResult>()
    const second = createDeferred<IpCheckResult>()
    const fetchIpInfo = vi
      .fn()
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise)

    const controller = createIpCheckController({ fetchIpInfo })
    controller.setActive(true)
    controller.setVisible(true)
    controller.setAutoRefresh(true)

    controller.setContext(
      deriveIpCheckContext({
        profileUid: 'sub-1',
        mode: 'global',
        proxyView: makeProxyView('Node-1'),
        runningMode: 'Service',
        mixedPort: 7897,
      }),
      { ready: true },
    )
    controller.setContext(
      deriveIpCheckContext({
        profileUid: 'sub-1',
        mode: 'global',
        proxyView: makeProxyView('Node-2'),
        runningMode: 'Service',
        mixedPort: 7897,
      }),
      { ready: true },
    )
    await vi.advanceTimersByTimeAsync(IP_CHECK_DEBOUNCE_MS)
    expect(controller.getSnapshot().isLoading).toBe(true)

    // Stale first request rejects late with a network error.
    first.reject(new Error('Old exit failed'))
    await Promise.resolve()

    // Newer request must still be loading with no error!
    expect(controller.getSnapshot().isLoading).toBe(true)
    expect(controller.getSnapshot().error).toBeNull()

    second.resolve(makeObservation('198.51.100.99'))
    await Promise.resolve()
    expect(controller.getSnapshot().data?.ip).toBe('198.51.100.99')
    expect(controller.getSnapshot().error).toBeNull()

    controller.dispose()
  })

  it('deduplicates overlapping manual refresh, debounce timer, and periodic refresh timer', async () => {
    const inFlight = createDeferred<IpCheckResult>()
    const fetchIpInfo = vi
      .fn()
      .mockResolvedValueOnce(makeObservation('192.0.2.1'))
      .mockImplementationOnce(() => inFlight.promise)

    const controller = createIpCheckController({ fetchIpInfo })
    controller.setActive(true)
    controller.setVisible(true)
    controller.setAutoRefresh(true)

    controller.setContext(
      deriveIpCheckContext({
        profileUid: 'sub-1',
        mode: 'global',
        proxyView: makeProxyView('Node-1'),
        runningMode: 'Service',
        mixedPort: 7897,
      }),
      { ready: true },
    )
    await Promise.resolve()
    expect(fetchIpInfo).toHaveBeenCalledTimes(1)

    // Switch node -> starts 1.5s debounce. Manual refresh immediately cancels debounce.
    controller.setContext(
      deriveIpCheckContext({
        profileUid: 'sub-1',
        mode: 'global',
        proxyView: makeProxyView('Node-2'),
        runningMode: 'Service',
        mixedPort: 7897,
      }),
      { ready: true },
    )
    void controller.refresh()
    expect(fetchIpInfo).toHaveBeenCalledTimes(2)

    // Overlapping second manual refresh while #2 is in-flight for the same exit does NOT fire #3.
    void controller.refresh()
    expect(fetchIpInfo).toHaveBeenCalledTimes(2)

    // Advancing past debounce and periodic intervals while #2 is still in-flight fires zero extra calls.
    await vi.advanceTimersByTimeAsync(IP_CHECK_REFRESH_INTERVAL_MS + 5000)
    expect(fetchIpInfo).toHaveBeenCalledTimes(2)

    inFlight.resolve(makeObservation('198.51.100.2'))
    await Promise.resolve()
    expect(controller.getSnapshot().data?.ip).toBe('198.51.100.2')

    controller.dispose()
  })

  it('pauses polling while window is hidden and refreshes stale exit when restored', async () => {
    const fetchIpInfo = vi
      .fn()
      .mockResolvedValueOnce(makeObservation('192.0.2.1'))
      .mockResolvedValueOnce(makeObservation('198.51.100.2'))

    const controller = createIpCheckController({ fetchIpInfo })
    controller.setActive(true)
    controller.setVisible(true)
    controller.setAutoRefresh(true)

    controller.setContext(
      deriveIpCheckContext({
        profileUid: 'sub-1',
        mode: 'global',
        proxyView: makeProxyView('Node-1'),
        runningMode: 'Service',
        mixedPort: 7897,
      }),
      { ready: true },
    )
    await Promise.resolve()
    expect(fetchIpInfo).toHaveBeenCalledTimes(1)

    // Hide window: advance multiple polling intervals -> ZERO requests while hidden!
    controller.setVisible(false)
    await vi.advanceTimersByTimeAsync(IP_CHECK_REFRESH_INTERVAL_MS * 3)
    expect(fetchIpInfo).toHaveBeenCalledTimes(1)

    // Switch node while hidden -> marked stale, zero auto-fetch while hidden!
    controller.setContext(
      deriveIpCheckContext({
        profileUid: 'sub-1',
        mode: 'global',
        proxyView: makeProxyView('Node-2'),
        runningMode: 'Service',
        mixedPort: 7897,
      }),
      { ready: true },
    )
    await vi.advanceTimersByTimeAsync(IP_CHECK_DEBOUNCE_MS * 2)
    expect(controller.getSnapshot().isStale).toBe(true)
    expect(fetchIpInfo).toHaveBeenCalledTimes(1)

    // Restore window -> triggers check for the stale exit!
    controller.setVisible(true)
    await Promise.resolve()
    expect(fetchIpInfo).toHaveBeenCalledTimes(2)
    expect(controller.getSnapshot().data?.ip).toBe('198.51.100.2')
    expect(controller.getSnapshot().isStale).toBe(false)

    controller.dispose()
  })

  it('keeps exit marked stale without auto-fetching when autoRefresh is off, while manual refresh works', async () => {
    const fetchIpInfo = vi
      .fn()
      .mockResolvedValueOnce(makeObservation('192.0.2.1'))
      .mockResolvedValueOnce(makeObservation('198.51.100.2'))

    const controller = createIpCheckController({ fetchIpInfo })
    controller.setActive(true)
    controller.setVisible(true)
    controller.setAutoRefresh(false)

    controller.setContext(
      deriveIpCheckContext({
        profileUid: 'sub-1',
        mode: 'global',
        proxyView: makeProxyView('Node-1'),
        runningMode: 'Service',
        mixedPort: 7897,
      }),
      { ready: true },
    )
    await vi.advanceTimersByTimeAsync(IP_CHECK_DEBOUNCE_MS * 2)
    expect(fetchIpInfo).toHaveBeenCalledTimes(0)
    expect(controller.getSnapshot().isStale).toBe(true)

    await controller.refresh()
    expect(fetchIpInfo).toHaveBeenCalledTimes(1)
    expect(controller.getSnapshot().data?.ip).toBe('192.0.2.1')

    // Switch node with autoRefresh OFF -> stale, no auto-fetch.
    controller.setContext(
      deriveIpCheckContext({
        profileUid: 'sub-1',
        mode: 'global',
        proxyView: makeProxyView('Node-2'),
        runningMode: 'Service',
        mixedPort: 7897,
      }),
      { ready: true },
    )
    await vi.advanceTimersByTimeAsync(IP_CHECK_REFRESH_INTERVAL_MS)
    expect(fetchIpInfo).toHaveBeenCalledTimes(1)
    expect(controller.getSnapshot().isStale).toBe(true)
    expect(controller.getSnapshot().status).toBe('stale')

    await controller.refresh()
    expect(fetchIpInfo).toHaveBeenCalledTimes(2)
    expect(controller.getSnapshot().data?.ip).toBe('198.51.100.2')

    controller.dispose()
  })

  it('recovers cleanly on manual re-check after a timeout failure', async () => {
    const fetchIpInfo = vi
      .fn()
      .mockRejectedValueOnce(new IpCheckError('TIMEOUT', 'Timed out'))
      .mockResolvedValueOnce(makeObservation('203.0.113.55'))

    const controller = createIpCheckController({ fetchIpInfo })
    controller.setActive(true)
    controller.setVisible(true)
    controller.setAutoRefresh(true)

    controller.setContext(
      deriveIpCheckContext({
        profileUid: 'sub-1',
        mode: 'global',
        proxyView: makeProxyView('Node-1'),
        runningMode: 'Service',
        mixedPort: 7897,
      }),
      { ready: true },
    )
    await Promise.resolve()

    expect(controller.getSnapshot().status).toBe('error')
    expect(controller.getSnapshot().errorCode).toBe('TIMEOUT')
    expect(controller.getSnapshot().isLoading).toBe(false)

    await controller.refresh()
    expect(controller.getSnapshot().status).toBe('success')
    expect(controller.getSnapshot().error).toBeNull()
    expect(controller.getSnapshot().data?.ip).toBe('203.0.113.55')

    controller.dispose()
  })

  it('refreshes upon window restore if the periodic refresh interval elapsed while hidden', async () => {
    const fetchIpInfo = vi
      .fn()
      .mockResolvedValueOnce(makeObservation('192.0.2.1', Date.now()))
      .mockImplementationOnce(async () =>
        makeObservation('198.51.100.88', Date.now()),
      )

    const controller = createIpCheckController({ fetchIpInfo })
    controller.setActive(true)
    controller.setVisible(true)
    controller.setAutoRefresh(true)

    controller.setContext(
      deriveIpCheckContext({
        profileUid: 'sub-1',
        mode: 'global',
        proxyView: makeProxyView('Node-1'),
        runningMode: 'Service',
        mixedPort: 7897,
      }),
      { ready: true },
    )
    await Promise.resolve()
    expect(fetchIpInfo).toHaveBeenCalledTimes(1)

    // Hide before the 300s interval elapses -> zero polls while hidden.
    controller.setVisible(false)
    await vi.advanceTimersByTimeAsync(IP_CHECK_REFRESH_INTERVAL_MS + 10_000)
    expect(fetchIpInfo).toHaveBeenCalledTimes(1)

    // Restoring window triggers a single refresh since interval elapsed while hidden.
    controller.setVisible(true)
    await Promise.resolve()
    expect(fetchIpInfo).toHaveBeenCalledTimes(2)
    expect(controller.getSnapshot().data?.ip).toBe('198.51.100.88')

    controller.dispose()
  })
})

it('attributes only the measured rule-mode chain and discards it after a missed trace', async () => {
  const view = makeProxyView('selected')
  const other = makeProxyView('actual')
  Object.assign(view.records, other.records)
  view.groups[0].members.push(...other.groups[0].members)
  const ctx = deriveIpCheckContext({
    profileUid: 'p',
    mode: 'rule',
    mixedPort: 7897,
    proxyView: view,
  })
  let chains = ['actual', 'Proxy']
  const controller = createIpCheckController({
    fetchIpInfo: async () => ({
      ...makeObservation('192.0.2.1'),
      probeRoutes: [{ chains, provider: '' }],
    }),
  })
  controller.setContext(ctx)
  await controller.refresh()
  expect(controller.getSnapshot().context?.attribution.nodeName).toBe('actual')
  controller.setContext({ ...ctx })
  expect(controller.getSnapshot().context?.attribution.nodeName).toBe('actual')
  chains = ['DIRECT', 'Proxy']
  await controller.refresh()
  expect(controller.getSnapshot().context?.attribution.attributable).toBe(false)
  controller.dispose()
})
