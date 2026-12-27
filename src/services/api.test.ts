import { fetch } from '@tauri-apps/plugin-http'
import { getBaseConfig, getConnections } from 'tauri-plugin-mihomo-api'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  getIpInfo,
  IP_CHECK_MAX_REQUESTS,
  IP_CHECK_TOTAL_TIMEOUT_MS,
  IpCheckError,
} from './api'

vi.mock('@tauri-apps/plugin-http', () => ({
  fetch: vi.fn(),
}))

vi.mock('tauri-plugin-mihomo-api', () => ({
  getBaseConfig: vi.fn(),
  getConnections: vi.fn(),
}))

vi.mock('@/services/cmds', () => ({
  getRuntimeConfig: vi.fn().mockResolvedValue(null),
}))

vi.mock('@/utils/debug', () => ({
  debugLog: vi.fn(),
}))

const toUrlString = (input: Parameters<typeof fetch>[0]): string =>
  typeof input === 'string'
    ? input
    : input instanceof URL
      ? input.href
      : input.url

const formatOptMessage = (value: unknown): string =>
  typeof value === 'string' || typeof value === 'number' ? String(value) : ''

vi.mock('i18next', () => ({
  default: {
    t: (selector: unknown, options?: Record<string, unknown>) => {
      const msg = formatOptMessage(options?.message)
      if (typeof selector === 'function') {
        const proxy: any = new Proxy(
          {},
          {
            get: (_target, prop) =>
              typeof prop === 'string'
                ? new Proxy(
                    {},
                    {
                      get: (_t2, p2) =>
                        typeof p2 === 'string' ? `${prop}.${p2}` : String(p2),
                    },
                  )
                : String(prop),
          },
        )
        try {
          const result = (selector as (t: any) => string)(proxy)
          if (msg) return `${result}: ${msg}`
          return String(result)
        } catch {
          return msg || 'i18n.error'
        }
      }
      return typeof selector === 'string' ? selector : 'i18n.key'
    },
  },
}))

const mockJsonResponse = (
  body: unknown,
  init: { status?: number; headers?: Record<string, string> } = {},
) => {
  const status = init.status ?? 200
  const headersMap = new Map(
    Object.entries(init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]),
  )
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (name: string) => headersMap.get(name.toLowerCase()) ?? null,
    },
    json: vi.fn().mockResolvedValue(body),
  } as unknown as Response
}

const mockInvalidJsonResponse = (status = 200) =>
  ({
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    json: vi.fn().mockRejectedValue(new SyntaxError('Unexpected token <')),
  }) as unknown as Response

const defaultBaseConfig = {
  mixedPort: 7897,
  port: 7890,
  allowLan: false,
  bindAddress: '127.0.0.1',
  authentication: [],
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(getBaseConfig).mockResolvedValue(defaultBaseConfig as any)
})

afterEach(() => {
  vi.useRealTimers()
})

describe('getIpInfo A1 verification and budget guarantees', () => {
  it('rejects cross-IP fallback responses and records a source mismatch', async () => {
    vi.mocked(fetch).mockImplementation(async (input) => {
      const url = toUrlString(input)
      if (url.includes('my.ippure.com')) {
        return mockJsonResponse({
          ip: '192.0.2.1',
          country: 'Japan',
          countryCode: 'JP',
          region: 'Tokyo',
          city: 'Tokyo',
          asn: 15169,
          asOrganization: 'Primary Org',
        })
      }
      if (url.includes('api.ipquery.io')) {
        return mockJsonResponse({
          ip: '192.0.2.2',
          isp: { asn: 'AS99999', org: 'Wrong Org', isp: 'Wrong ISP' },
          location: {
            country: 'United States',
            country_code: 'US',
            latitude: 37.77,
            longitude: -122.42,
          },
          risk: {
            is_datacenter: false,
            risk_score: 0,
          },
        })
      }
      if (url.includes('stat.ripe.net')) {
        return mockJsonResponse({
          data: {
            resource: '198.51.100.0/24',
            rirs: [{ rir: 'ARIN', resource: '198.51.100.0/24', country: 'US' }],
          },
        })
      }
      if (url.includes('rdap.org')) {
        return mockJsonResponse({
          startAddress: '198.51.100.0',
          endAddress: '198.51.100.255',
          country: 'US',
        })
      }
      throw new Error(`Unexpected URL: ${url}`)
    })

    const result = await getIpInfo()

    expect(result.ip).toBe('192.0.2.1')
    expect(result.normalizedIp).toBe('192.0.2.1')
    expect(result.asn).toBe(15169)
    expect(result.latitude).toBeNull()
    expect(result.longitude).toBeNull()
    expect(result.purity.score.riskScore).toBeNull()
    expect(result.purity.score.convertedPurityScore).toBeNull()
    expect(result.purity.score.riskLevel).toBe('unknown')
    expect(result.purity.networkType.value).toBe('unknown')
    expect(result.purity.registration.status).toBe('unknown')
    expect(result.mismatches).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          provider: 'IPQuery',
          reason: 'ip_mismatch',
          expectedIp: '192.0.2.1',
          receivedTarget: '192.0.2.2',
        }),
        expect.objectContaining({
          provider: 'RIPEstat',
          reason: 'rir_range_mismatch',
          expectedIp: '192.0.2.1',
        }),
      ]),
    )
  })

  it('does not fabricate a 95% purity score or confirmed residential label from is_datacenter=false alone', async () => {
    vi.mocked(fetch).mockImplementation(async (input) => {
      const url = toUrlString(input)
      if (url.includes('my.ippure.com')) {
        return mockJsonResponse({
          ip: '198.51.100.42',
          country: 'Japan',
          countryCode: 'JP',
        })
      }
      if (url.includes('api.ipquery.io')) {
        return mockJsonResponse({
          ip: '198.51.100.42',
          isp: { asn: 'AS2516', org: 'KDDI', isp: 'KDDI' },
          location: { country: 'Japan', country_code: 'JP' },
          risk: {
            is_datacenter: false,
            is_proxy: false,
            is_vpn: false,
            is_tor: false,
          },
        })
      }
      if (url.includes('stat.ripe.net')) {
        return mockJsonResponse({
          data: {
            resource: '198.51.100.42',
            rirs: [
              { rir: 'APNIC', resource: '198.51.100.0/24', country: 'US' },
            ],
          },
        })
      }
      return mockJsonResponse({}, { status: 404 })
    })

    const result = await getIpInfo()

    expect(result.purity.score.riskScore).toBeNull()
    expect(result.purity.score.convertedPurityScore).toBeNull()
    expect(result.purity.score.basis).toBe('unknown')
    expect(result.purity.networkType.value).toBe('non_datacenter')
    expect(result.purity.isResidential).toBeNull()
    expect(result.purity.registration.status).toBe('country_mismatch')
    expect(result.purity.registration.basis).toBe('local_inferred')
    expect(result.purity.isBroadcast).toBeNull()
  })

  it('preserves valid zero score, zero coordinates, zero ASN, and false booleans', async () => {
    vi.mocked(fetch).mockImplementation(async (input) => {
      const url = toUrlString(input)
      if (url.includes('my.ippure.com')) {
        return mockJsonResponse({
          ip: '203.0.113.5',
          country: 'Null Island',
          countryCode: 'GH',
          asn: 0,
          asOrganization: 'Zero AS',
          latitude: 0,
          longitude: 0,
          fraudScore: 0,
          isResidential: false,
          isBroadcast: false,
        })
      }
      throw new Error(`Unexpected extra request: ${url}`)
    })

    const result = await getIpInfo()

    expect(result.asn).toBe(0)
    expect(result.latitude).toBe(0)
    expect(result.longitude).toBe(0)
    expect(result.purity.score.riskScore).toBe(0)
    expect(result.purity.score.convertedPurityScore).toBe(100)
    expect(result.purity.score.purityConverted).toBe(true)
    expect(result.purity.score.riskLevel).toBe('pure')
    expect(result.purity.score.basis).toBe('provider')
    expect(result.purity.networkType.value).toBe('datacenter')
    expect(result.purity.isResidential).toBe(false)
    expect(result.purity.registration.status).toBe('native')
    expect(result.purity.isBroadcast).toBe(false)
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('stores IPv6 and IPv4 observations independently without borrowing scores across address families', async () => {
    vi.mocked(fetch).mockImplementation(async (input) => {
      const url = toUrlString(input)
      if (url.includes('my.ippure.com')) {
        return mockJsonResponse({
          ip: '2001:db8::1',
          country: 'United States',
          countryCode: 'US',
          asOrganization: 'IPv6 Carrier',
        })
      }
      if (url.includes('api-ipv4.ip.sb')) {
        return mockJsonResponse({
          ip: '198.51.100.10',
          country: 'United States',
          country_code: 'US',
          organization: 'IPv4 Carrier',
          asn: 64512,
        })
      }
      if (url.includes('api.ipquery.io/2001')) {
        return mockJsonResponse({
          ip: '2001:db8::1',
          location: { country: 'United States', country_code: 'US' },
          risk: {},
        })
      }
      if (url.includes('api.ipquery.io/198.51.100.10')) {
        return mockJsonResponse({
          ip: '198.51.100.10',
          location: { country: 'United States', country_code: 'US' },
          risk: {
            risk_score: 12,
            is_datacenter: true,
          },
        })
      }
      if (url.includes('stat.ripe.net')) {
        if (url.includes('2001')) {
          return mockJsonResponse({
            data: {
              resource: '2001:db8::/32',
              rirs: [{ rir: 'ARIN', resource: '2001:db8::/32', country: 'US' }],
            },
          })
        }
        return mockJsonResponse({
          data: {
            resource: '198.51.100.0/24',
            rirs: [{ rir: 'ARIN', resource: '198.51.100.0/24', country: 'US' }],
          },
        })
      }
      throw new Error(`Unexpected URL: ${url}`)
    })

    const result = await getIpInfo()

    expect(result.family).toBe('ipv6')
    expect(result.normalizedIp).toBe('2001:db8::1')
    expect(result.purity.score.riskScore).toBeNull()
    expect(result.purity.score.convertedPurityScore).toBeNull()
    expect(result.asn).toBeNull()

    expect(result.alternateObservation).not.toBeNull()
    expect(result.alternateObservation?.family).toBe('ipv4')
    expect(result.alternateObservation?.normalizedIp).toBe('198.51.100.10')
    expect(result.alternateObservation?.asn).toBe(64512)
    expect(result.alternateObservation?.purity.score.riskScore).toBe(12)
    expect(result.alternateObservation?.purity.score.convertedPurityScore).toBe(
      88,
    )
    expect(result.alternateObservation?.purity.networkType.value).toBe(
      'datacenter',
    )
    expect(result.observations).toHaveLength(2)
    expect(vi.mocked(fetch).mock.calls.length).toBeLessThanOrEqual(
      IP_CHECK_MAX_REQUESTS,
    )
  })

  it('recognizes compressed and expanded IPv6 representations as the same IP', async () => {
    vi.mocked(fetch).mockImplementation(async (input) => {
      const url = toUrlString(input)
      if (url.includes('my.ippure.com')) {
        return mockJsonResponse({
          ip: '2001:db8::1',
          country: 'Germany',
          countryCode: 'DE',
        })
      }
      if (url.includes('api-ipv4.ip.sb')) {
        return mockJsonResponse({}, { status: 503 })
      }
      if (url.includes('api.ipquery.io')) {
        return mockJsonResponse({
          ip: '2001:0db8:0000:0000:0000:0000:0000:0001',
          location: {
            country: 'Germany',
            country_code: 'DE',
            latitude: 52.52,
            longitude: 13.4,
          },
          risk: {
            risk_score: 15,
            is_datacenter: true,
          },
        })
      }
      if (url.includes('stat.ripe.net')) {
        return mockJsonResponse({
          data: {
            resource: '2001:db8::/32',
            rirs: [{ rir: 'RIPE', resource: '2001:db8::/32', country: 'DE' }],
          },
        })
      }
      throw new Error(`Unexpected URL: ${url}`)
    })

    const result = await getIpInfo()

    expect(result.normalizedIp).toBe('2001:db8::1')
    expect(result.purity.score.riskScore).toBe(15)
    expect(result.purity.score.convertedPurityScore).toBe(85)
    expect(result.purity.score.provider).toBe('IPQuery')
    expect(result.purity.networkType.value).toBe('datacenter')
    expect(result.purity.registration.status).toBe('native')
    expect(result.mismatches).toHaveLength(0)
  })

  it('falls back cleanly when primary returns 403 or invalid JSON without exceeding request budget', async () => {
    vi.mocked(fetch).mockImplementation(async (input) => {
      const url = toUrlString(input)
      if (url.includes('my.ippure.com')) {
        return mockJsonResponse({ error: 'forbidden' }, { status: 403 })
      }
      if (url.includes('api.ipquery.io')) {
        return mockInvalidJsonResponse(200)
      }
      if (url.includes('api-ipv4.ip.sb')) {
        return mockJsonResponse({
          ip: '198.51.100.77',
          country: 'Singapore',
          country_code: 'SG',
          organization: 'SG ISP',
          asn: 13335,
        })
      }
      if (url.includes('stat.ripe.net')) {
        return mockJsonResponse({
          data: {
            resource: '198.51.100.0/24',
            rirs: [
              { rir: 'APNIC', resource: '198.51.100.0/24', country: 'SG' },
            ],
          },
        })
      }
      return mockJsonResponse({}, { status: 404 })
    })

    const result = await getIpInfo()

    expect(result.ip).toBe('198.51.100.77')
    expect(result.purity.score.riskScore).toBeNull()
    expect(result.purity.registration.status).toBe('native')
    expect(vi.mocked(fetch).mock.calls.length).toBeLessThanOrEqual(
      IP_CHECK_MAX_REQUESTS,
    )
  })

  it('respects 429 Retry-After and stops retrying when delay exceeds remaining round budget', async () => {
    vi.useFakeTimers()
    let ippureCalls = 0
    vi.mocked(fetch).mockImplementation(async (input) => {
      const url = toUrlString(input)
      if (url.includes('my.ippure.com')) {
        ippureCalls += 1
        return mockJsonResponse(
          { error: 'rate limited' },
          { status: 429, headers: { 'Retry-After': '60' } },
        )
      }
      if (url.includes('api.ipquery.io')) {
        return mockJsonResponse({
          ip: '203.0.113.88',
          location: { country: 'Japan', country_code: 'JP' },
          risk: { risk_score: 25, is_datacenter: true },
        })
      }
      if (url.includes('stat.ripe.net')) {
        return mockJsonResponse({
          data: {
            resource: '203.0.113.0/24',
            rirs: [{ rir: 'APNIC', resource: '203.0.113.0/24', country: 'JP' }],
          },
        })
      }
      return mockJsonResponse({}, { status: 503 })
    })

    const result = await getIpInfo()

    // Retry-After 60s exceeds 15s round deadline, so IPPure must NOT retry.
    expect(ippureCalls).toBe(1)
    expect(result.ip).toBe('203.0.113.88')
    expect(result.purity.score.riskScore).toBe(25)
    expect(vi.mocked(fetch).mock.calls.length).toBeLessThanOrEqual(
      IP_CHECK_MAX_REQUESTS,
    )
  })

  it('caps total HTTP requests to at most 6 on total network outage', async () => {
    vi.useFakeTimers()
    vi.mocked(fetch).mockRejectedValue(new Error('Network unreachable'))

    const pending = getIpInfo().catch((error) => error)
    await vi.advanceTimersByTimeAsync(IP_CHECK_TOTAL_TIMEOUT_MS)
    const error = await pending

    expect(error).toBeInstanceOf(Error)
    expect(vi.mocked(fetch).mock.calls.length).toBeLessThanOrEqual(
      IP_CHECK_MAX_REQUESTS,
    )
    expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThan(0)
  })

  it('fails with PROXY_PORT_UNAVAILABLE and never issues direct-network requests when proxy port is unavailable', async () => {
    vi.mocked(getBaseConfig).mockResolvedValue({
      mixedPort: 0,
      port: 0,
      allowLan: false,
      bindAddress: '127.0.0.1',
      authentication: [],
    } as any)

    await expect(getIpInfo()).rejects.toMatchObject({
      name: 'IpCheckError',
      code: 'PROXY_PORT_UNAVAILABLE',
    })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('aborts in-flight requests and backoff sleeps cleanly when caller signal aborts', async () => {
    vi.useFakeTimers()
    const controller = new AbortController()
    let receivedSignal: AbortSignal | undefined

    vi.mocked(fetch).mockImplementation((_input, init) => {
      receivedSignal = init?.signal as AbortSignal | undefined
      return new Promise((_resolve, reject) => {
        receivedSignal?.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'))
        })
      })
    })

    const pending = getIpInfo({ signal: controller.signal }).catch(
      (error) => error,
    )
    await vi.advanceTimersByTimeAsync(10)
    controller.abort()
    const error = await pending

    expect(receivedSignal?.aborted).toBe(true)
    expect(error).toBeInstanceOf(IpCheckError)
    expect((error as IpCheckError).code).toBe('ABORTED')
  })

  it('waits for short 429 Retry-After within round budget and succeeds on retry', async () => {
    vi.useFakeTimers()
    let ippureAttempts = 0

    vi.mocked(fetch).mockImplementation(async (input) => {
      const url = toUrlString(input)
      if (url.includes('my.ippure.com')) {
        ippureAttempts += 1
        if (ippureAttempts === 1) {
          return mockJsonResponse(
            { error: 'slow down' },
            { status: 429, headers: { 'Retry-After': '1' } },
          )
        }
        return mockJsonResponse({
          ip: '198.51.100.50',
          country: 'Japan',
          countryCode: 'JP',
          fraudScore: 10,
          isResidential: true,
          isBroadcast: false,
        })
      }
      throw new Error(`Unexpected URL: ${url}`)
    })

    const promise = getIpInfo()
    await vi.advanceTimersByTimeAsync(1100)
    const result = await promise

    expect(ippureAttempts).toBe(2)
    expect(result.ip).toBe('198.51.100.50')
    expect(result.purity.score.riskScore).toBe(10)
    expect(result.purity.networkType.value).toBe('residential')
  })

  it('returns available base observation if enrichment stalls past the 15s round deadline', async () => {
    vi.useFakeTimers()

    vi.mocked(fetch).mockImplementation((input, init) => {
      const url = toUrlString(input)
      if (url.includes('my.ippure.com')) {
        return Promise.resolve(
          mockJsonResponse({
            ip: '203.0.113.99',
            country: 'Singapore',
            countryCode: 'SG',
          }),
        )
      }
      // Enrichment hangs until per-attempt / round timeout aborts it.
      const signal = init?.signal as AbortSignal | undefined
      return new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'))
        })
      })
    })

    const promise = getIpInfo()
    await vi.advanceTimersByTimeAsync(IP_CHECK_TOTAL_TIMEOUT_MS + 1000)
    const result = await promise

    expect(result.ip).toBe('203.0.113.99')
    expect(result.country_code).toBe('SG')
    expect(result.purity.score.riskScore).toBeNull()
    expect(result.diagnostics.requestCount).toBeLessThanOrEqual(
      IP_CHECK_MAX_REQUESTS,
    )
  })

  it('uses HTTPS-only endpoints, never queries plaintext http://ip-api.com, and keeps unknown values when HTTPS enrichment fails', async () => {
    const requestedUrls: string[] = []
    vi.mocked(fetch).mockImplementation(async (input) => {
      const url = toUrlString(input)
      requestedUrls.push(url)
      if (url.includes('my.ippure.com')) {
        return mockJsonResponse({
          ip: '198.51.100.123',
          country: 'Japan',
          countryCode: 'JP',
        })
      }
      return mockJsonResponse({}, { status: 503 })
    })

    const result = await getIpInfo()

    expect(requestedUrls.length).toBeGreaterThan(0)
    expect(requestedUrls.every((url) => url.startsWith('https://'))).toBe(true)
    expect(requestedUrls.some((url) => url.includes('ip-api.com'))).toBe(false)
    expect(result.purity.score.riskScore).toBeNull()
    expect(result.purity.networkType.value).toBe('unknown')
    expect(result.purity.registration.status).toBe('unknown')
  })

  it('sanitizes credentials, tokens, and full public IPs from thrown failure details', async () => {
    vi.useFakeTimers()
    vi.mocked(fetch).mockRejectedValue(
      new Error(
        'Proxy tunnel error for https://user:topsecret@sub.example.com/feed?token=live-token-99 via 203.0.113.55',
      ),
    )

    const pending = getIpInfo().catch((error) => error)
    await vi.advanceTimersByTimeAsync(IP_CHECK_TOTAL_TIMEOUT_MS)
    const error = (await pending) as Error

    expect(error).toBeInstanceOf(IpCheckError)
    expect(error.message).not.toContain('topsecret')
    expect(error.message).not.toContain('live-token-99')
    expect(error.message).not.toContain('203.0.113.55')
    expect(error.message).toContain('[redacted]')
  })
})

it('matches a tagged local CONNECT, not other traffic to the same host', async () => {
  vi.useFakeTimers()
  vi.mocked(fetch).mockImplementation(async (_input, init) => {
    const proxy = init?.proxy?.all
    const username =
      typeof proxy === 'object' ? proxy.basicAuth?.username : undefined
    expect(username).toMatch(/^c3d-/)
    const conn = (user: string | undefined) => ({
      metadata: {
        network: 'tcp',
        sourceIP: '127.0.0.1',
        inboundPort: '7897',
        destinationPort: '443',
        host: 'my.ippure.com',
        inboundUser: user,
      },
      chains: [user === username ? 'node' : 'unrelated', 'Proxy'],
      providerChains: ['', ''],
    })
    vi.mocked(getConnections).mockResolvedValue({
      connections: [conn('other'), conn(username)],
    } as unknown as Awaited<ReturnType<typeof getConnections>>)
    await vi.advanceTimersByTimeAsync(60)
    return mockJsonResponse({
      ip: '192.0.2.8',
      countryCode: 'US',
      fraudScore: 20,
      isResidential: false,
    })
  })
  const result = await getIpInfo({ traceRoute: true, maxRequests: 1 })
  expect(result.probeRoutes).toEqual([
    { chains: ['node', 'Proxy'], provider: '' },
  ])
  expect(vi.getTimerCount()).toBe(0)
})

it('leaves configured proxy credentials intact, with no invented attribution', async () => {
  vi.mocked(getBaseConfig).mockResolvedValue({
    ...defaultBaseConfig,
    authentication: ['local:fixture'],
  } as Awaited<ReturnType<typeof getBaseConfig>>)
  vi.mocked(fetch).mockResolvedValue(
    mockJsonResponse({ ip: '192.0.2.8', countryCode: 'US', fraudScore: 20 }),
  )
  const result = await getIpInfo({ traceRoute: true, maxRequests: 1 })
  expect(result.probeRoutes).toEqual([null])
  expect(getConnections).not.toHaveBeenCalled()
  expect(vi.mocked(fetch).mock.calls[0][1]?.proxy?.all).toMatchObject({
    basicAuth: { username: 'local', password: 'fixture' },
  })
})
