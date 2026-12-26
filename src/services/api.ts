import { fetch } from '@tauri-apps/plugin-http'
import i18n from 'i18next'
import { getBaseConfig } from 'tauri-plugin-mihomo-api'

import { debugLog } from '@/utils/debug'
import { sanitizeErrorMessage } from '@/utils/sanitize-sensitive'

import { getRuntimeConfig } from './cmds'
import {
  classifyRegistrationFromRir,
  createBasicGeoObservation,
  hasCompletePurity,
  type IpInfo,
  type IpPurityMismatch,
  IPPURE_API_URL,
  IPQUERY_API_BASE,
  mergePurityInfo,
  mergeSameIpObservation,
  type ObservationMeta,
  parseIpPureResponse,
  parseIpQueryResponse,
  RDAP_IP_API_BASE,
  RIPESTAT_RIR_API_BASE,
  verifyRirCountryFromRdap,
  verifyRirCountryFromRipeStat,
  verifySupplementTargetIp,
} from './ip-purity'
import { watchProbe, type ProbeRoute } from './ip-route'

export type {
  IpFieldBasis,
  IpInfo,
  IpNetworkTypeValue,
  IpPurityLevel,
  IpPurityMismatch,
  IpRegistrationStatus,
} from './ip-purity'

export const IP_CHECK_TOTAL_TIMEOUT_MS = 15_000
export const IP_CHECK_MAX_REQUESTS = 6

export type IpCheckErrorCode =
  | 'PROXY_PORT_UNAVAILABLE'
  | 'ABORTED'
  | 'TIMEOUT'
  | 'ALL_SERVICES_FAILED'

export class IpCheckError extends Error {
  readonly code: IpCheckErrorCode

  constructor(code: IpCheckErrorCode, message: string) {
    super(message)
    this.name = 'IpCheckError'
    this.code = code
  }
}

export interface IpCheckContextSummary {
  identityKey: string
  profileUid: string | null
  profileName: string | null
  mode: string
  isRuleMode: boolean
  chain: readonly string[]
  chainUncertain: boolean
  exitLabel: string | null
}

interface IpCheckDiagnostics {
  requestCount: number
  durationMs: number
  budgetExhausted: boolean
  timedOut: boolean
}

export interface IpCheckResult extends IpInfo {
  probeRoutes?: readonly (ProbeRoute | null)[]
  lastFetchTs: number
  /** Independent alternate address-family observation (e.g. IPv4 alongside IPv6). */
  alternateObservation: IpInfo | null
  /** Independent observations collected in this check round without cross-family merging. */
  observations: readonly IpInfo[]
  context: IpCheckContextSummary | null
  diagnostics: IpCheckDiagnostics
}

export interface GetIpInfoOptions {
  signal?: AbortSignal
  context?: IpCheckContextSummary | null
  traceRoute?: boolean
  maxRequests?: number
  timeoutMs?: number
}

// Use a standard browser User-Agent so Cloudflare WAF in front of IPPure and
// other GeoIP APIs does not challenge requests on shared/datacenter proxy IPs.
const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36'

const JSON_REQUEST_HEADERS: Record<string, string> = {
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'en-US,en;q=0.9',
  'User-Agent': BROWSER_USER_AGENT,
}

const MIN_REMAINING_MS_FOR_RETRY = 250

const extractErrorMessage = (error: unknown): string | null => {
  const sanitized = sanitizeErrorMessage(error)
  return sanitized || null
}

const formatEndpointForError = (url: string): string => {
  try {
    return new URL(url).hostname
  } catch {
    return 'IP service'
  }
}

const isRetryableHttpStatus = (status: number): boolean =>
  status === 408 || status === 425 || status === 429 || status >= 500

const isAbortLikeError = (error: unknown): boolean =>
  (error instanceof IpCheckError && error.code === 'ABORTED') ||
  (error instanceof Error && error.name === 'AbortError')

const parseRetryAfterMs = (
  headerValue: string | null | undefined,
  nowMs: number,
): number | null => {
  if (!headerValue) return null
  const trimmed = headerValue.trim()
  if (!trimmed) return null

  if (/^\d+$/.test(trimmed)) {
    return Number.parseInt(trimmed, 10) * 1000
  }

  const targetDateMs = Date.parse(trimmed)
  if (Number.isFinite(targetDateMs)) {
    return Math.max(0, targetDateMs - nowMs)
  }

  return null
}

const abortableSleep = (ms: number, signal?: AbortSignal): Promise<void> => {
  if (signal?.aborted) {
    return Promise.reject(new IpCheckError('ABORTED', 'IP check aborted'))
  }
  if (ms <= 0) {
    return Promise.resolve()
  }

  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timerId)
      reject(new IpCheckError('ABORTED', 'IP check aborted'))
    }
    const timerId = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

class RequestBudget {
  readonly startedAt: number
  readonly deadlineAt: number
  readonly maxRequests: number
  readonly signal?: AbortSignal
  readonly probeRoutes: (ProbeRoute | null)[] = []
  usedRequests = 0
  timedOut = false

  constructor(options: {
    timeoutMs: number
    maxRequests: number
    signal?: AbortSignal
  }) {
    this.startedAt = Date.now()
    this.deadlineAt = this.startedAt + options.timeoutMs
    this.maxRequests = Math.max(1, options.maxRequests)
    this.signal = options.signal
  }

  remainingMs(): number {
    return Math.max(0, this.deadlineAt - Date.now())
  }

  get budgetExhausted(): boolean {
    return this.usedRequests >= this.maxRequests
  }

  assertNotAborted(): void {
    if (this.signal?.aborted) {
      throw new IpCheckError('ABORTED', 'IP check aborted')
    }
  }

  canMakeRequest(): boolean {
    if (this.signal?.aborted) return false
    if (this.usedRequests >= this.maxRequests) return false
    if (this.remainingMs() <= 0) {
      this.timedOut = true
      return false
    }
    return true
  }

  consumeRequest(): number {
    this.assertNotAborted()
    const remaining = this.remainingMs()
    if (remaining <= 0) {
      this.timedOut = true
      throw new IpCheckError(
        'TIMEOUT',
        i18n.t(($) => $.home.components.ipInfo.errors.timeout),
      )
    }
    if (this.usedRequests >= this.maxRequests) {
      throw new Error('Request budget exhausted')
    }
    this.usedRequests += 1
    return remaining
  }
}

interface ServiceConfig {
  name: string
  url: string
  ipv4Only?: boolean
  parse: (data: Record<string, unknown>, meta: ObservationMeta) => IpInfo | null
}

// Fallback basic IP detection services (IPv4-only endpoint first for dual-stack probing)
const IP_CHECK_SERVICES: ServiceConfig[] = [
  {
    name: 'ip.sb (IPv4)',
    url: 'https://api-ipv4.ip.sb/geoip',
    ipv4Only: true,
    parse: (data, meta) =>
      createBasicGeoObservation(
        {
          ip: data.ip,
          country_code: data.country_code,
          country: data.country,
          region: data.region,
          city: data.city,
          organization: data.organization ?? data.isp,
          asn: data.asn,
          asn_organization: data.asn_organization,
          longitude: data.longitude,
          latitude: data.latitude,
          timezone: data.timezone,
        },
        'ip.sb',
        meta,
      ),
  },
  {
    name: 'ip.sb',
    url: 'https://api.ip.sb/geoip',
    parse: (data, meta) =>
      createBasicGeoObservation(
        {
          ip: data.ip,
          country_code: data.country_code,
          country: data.country,
          region: data.region,
          city: data.city,
          organization: data.organization ?? data.isp,
          asn: data.asn,
          asn_organization: data.asn_organization,
          longitude: data.longitude,
          latitude: data.latitude,
          timezone: data.timezone,
        },
        'ip.sb',
        meta,
      ),
  },
  {
    name: 'ipapi.co',
    url: 'https://ipapi.co/json',
    parse: (data, meta) =>
      createBasicGeoObservation(
        {
          ip: data.ip,
          country_code: data.country_code,
          country: data.country_name,
          region: data.region,
          city: data.city,
          organization: data.org,
          asn: data.asn,
          asn_organization: data.org,
          longitude: data.longitude,
          latitude: data.latitude,
          timezone: data.timezone,
        },
        'ipapi.co',
        meta,
      ),
  },
  {
    name: 'ipapi.is',
    url: 'https://api.ipapi.is/',
    parse: (data, meta) => {
      const location =
        data.location && typeof data.location === 'object'
          ? (data.location as Record<string, unknown>)
          : {}
      const asn =
        data.asn && typeof data.asn === 'object'
          ? (data.asn as Record<string, unknown>)
          : {}
      const company =
        data.company && typeof data.company === 'object'
          ? (data.company as Record<string, unknown>)
          : {}
      return createBasicGeoObservation(
        {
          ip: data.ip,
          country_code: location.country_code,
          country: location.country,
          region: location.state,
          city: location.city,
          organization: asn.org ?? company.name,
          asn: asn.asn,
          asn_organization: asn.org,
          longitude: location.longitude,
          latitude: location.latitude,
          timezone: location.timezone,
        },
        'ipapi.is',
        meta,
      )
    },
  },
  {
    name: 'ipwho.is',
    url: 'https://ipwho.is/',
    parse: (data, meta) => {
      const connection =
        data.connection && typeof data.connection === 'object'
          ? (data.connection as Record<string, unknown>)
          : {}
      const timezone =
        data.timezone && typeof data.timezone === 'object'
          ? (data.timezone as Record<string, unknown>)
          : {}
      return createBasicGeoObservation(
        {
          ip: data.ip,
          country_code: data.country_code,
          country: data.country,
          region: data.region,
          city: data.city,
          organization: connection.org ?? connection.isp,
          asn: connection.asn,
          asn_organization: connection.isp,
          longitude: data.longitude,
          latitude: data.latitude,
          timezone: timezone.id,
        },
        'ipwho.is',
        meta,
      )
    },
  },
  {
    name: 'skk.moe',
    url: 'https://ip.api.skk.moe/cf-geoip',
    parse: (data, meta) =>
      createBasicGeoObservation(
        {
          ip: data.ip,
          country_code: data.country,
          country: data.country,
          region: data.region,
          city: data.city,
          organization: data.asOrg,
          asn: data.asn,
          asn_organization: data.asOrg,
          longitude: data.longitude,
          latitude: data.latitude,
          timezone: data.timezone,
        },
        'skk.moe',
        meta,
      ),
  },
  {
    name: 'geojs.io',
    url: 'https://get.geojs.io/v1/ip/geo.json',
    parse: (data, meta) =>
      createBasicGeoObservation(
        {
          ip: data.ip,
          country_code: data.country_code,
          country: data.country,
          region: data.region,
          city: data.city,
          organization: data.organization_name,
          asn: data.asn,
          asn_organization: data.organization_name,
          longitude: data.longitude,
          latitude: data.latitude,
          timezone: data.timezone,
        },
        'geojs.io',
        meta,
      ),
  },
]

const getProxyHost = (allowLan: boolean, bindAddress: string) => {
  const address = bindAddress.trim().replace(/^\[|\]$/g, '')
  const normalizedAddress = address.toLowerCase()
  const isIpv6 = normalizedAddress.includes(':')
  const isIpv6Wildcard =
    isIpv6 &&
    normalizedAddress
      .split(':')
      .every((part) => part === '' || /^0+$/.test(part))
  const isWildcard =
    normalizedAddress === '*' ||
    normalizedAddress === '0.0.0.0' ||
    isIpv6Wildcard

  if (!allowLan) return '127.0.0.1'

  if (!address || isWildcard || normalizedAddress === 'localhost') {
    return isIpv6Wildcard ? '[::1]' : '127.0.0.1'
  }

  return isIpv6 ? `[${address}]` : address
}

interface ProxyBasicAuth {
  username: string
  password: string
}

const parseProxyBasicAuth = (entry: string): ProxyBasicAuth | undefined => {
  const separator = entry.indexOf(':')
  if (separator < 0) return undefined
  return {
    username: entry.slice(0, separator),
    password: entry.slice(separator + 1),
  }
}

// `/configs` only exposes usernames, so the password has to come from the
// generated runtime config.
const resolveProxyBasicAuth = async (
  enabledAuthentication: string[],
): Promise<ProxyBasicAuth | undefined> => {
  const inline = enabledAuthentication
    .map(parseProxyBasicAuth)
    .find((auth) => auth !== undefined)
  if (inline) return inline

  try {
    const runtimeConfig = (await getRuntimeConfig()) as
      | (IConfigData & { authentication?: unknown })
      | null
    const runtimeAuthentication = Array.isArray(runtimeConfig?.authentication)
      ? runtimeConfig.authentication
      : []
    const storedAuthentication = runtimeAuthentication
      .filter((entry): entry is string => typeof entry === 'string')
      .map(parseProxyBasicAuth)
      .filter((auth): auth is ProxyBasicAuth => auth !== undefined)

    return (
      storedAuthentication.find((auth) =>
        enabledAuthentication.includes(auth.username),
      ) ?? storedAuthentication[0]
    )
  } catch (error) {
    debugLog(
      'Failed to read the runtime config for local proxy authentication',
      error,
    )
    return undefined
  }
}

type ProxyOption = {
  all: string | { url: string; basicAuth?: ProxyBasicAuth }
}

const resolveIpProxy = async (signal?: AbortSignal): Promise<ProxyOption> => {
  if (signal?.aborted) {
    throw new IpCheckError('ABORTED', 'IP check aborted')
  }

  let baseConfig: Awaited<ReturnType<typeof getBaseConfig>>
  try {
    baseConfig = await getBaseConfig()
  } catch (error) {
    if (signal?.aborted || isAbortLikeError(error)) {
      throw new IpCheckError('ABORTED', 'IP check aborted')
    }
    throw new IpCheckError(
      'PROXY_PORT_UNAVAILABLE',
      i18n.t(($) => $.home.components.ipInfo.errors.proxyExitUnavailable),
    )
  }

  if (signal?.aborted) {
    throw new IpCheckError('ABORTED', 'IP check aborted')
  }

  const { mixedPort, port, allowLan, bindAddress, authentication } = baseConfig
  const activePort = mixedPort || port
  if (!activePort) {
    throw new IpCheckError(
      'PROXY_PORT_UNAVAILABLE',
      i18n.t(($) => $.home.components.ipInfo.errors.proxyExitUnavailable),
    )
  }

  const proxyUrl = `http://${getProxyHost(allowLan, bindAddress || '')}:${activePort}`
  const enabledAuthentication = authentication ?? []

  if (enabledAuthentication.length === 0) {
    return { all: proxyUrl }
  }

  const basicAuth = await resolveProxyBasicAuth(enabledAuthentication)
  return {
    all: basicAuth ? { url: proxyUrl, basicAuth } : { url: proxyUrl },
  }
}

const fetchJsonWithBudget = async (
  url: string,
  proxy: ProxyOption,
  budget: RequestBudget,
  preferredTimeoutMs: number,
  maxRetries = 0,
  trace = false,
): Promise<unknown> => {
  for (let attempt = 0; ; attempt++) {
    const remainingBeforeRequest = budget.consumeRequest()
    const effectiveTimeout = Math.min(
      preferredTimeoutMs,
      remainingBeforeRequest,
    )

    const attemptController = new AbortController()
    let timedOutThisAttempt = false

    const onCallerAbort = () => {
      attemptController.abort()
    }
    budget.signal?.addEventListener('abort', onCallerAbort, { once: true })

    const timeoutId = setTimeout(() => {
      timedOutThisAttempt = true
      attemptController.abort()
    }, effectiveTimeout)

    const localProxy =
      trace && typeof proxy.all === 'string' ? new URL(proxy.all) : null
    const tag =
      localProxy && ['127.0.0.1', '[::1]'].includes(localProxy.hostname)
        ? 'c3d-' + crypto.randomUUID()
        : null
    const stopWatching =
      tag && localProxy
        ? watchProbe(tag, url, localProxy.port, attemptController.signal)
        : null
    try {
      const response = await fetch(url, {
        method: 'GET',
        proxy:
          tag && localProxy
            ? {
                all: {
                  url: localProxy.href,
                  basicAuth: { username: tag, password: 'probe' },
                },
              }
            : proxy,
        signal: attemptController.signal,
        connectTimeout: effectiveTimeout,
        headers: JSON_REQUEST_HEADERS,
      })

      const endpointLabel = formatEndpointForError(url)

      if (!response.ok) {
        const httpError = new Error(
          `HTTP ${response.status} from ${endpointLabel}`,
        )
        const canRetry =
          attempt < maxRetries &&
          isRetryableHttpStatus(response.status) &&
          budget.canMakeRequest()

        if (!canRetry) {
          throw httpError
        }

        const retryAfterMs =
          response.status === 429
            ? parseRetryAfterMs(
                response.headers?.get?.('retry-after'),
                Date.now(),
              )
            : null
        const backoffMs = retryAfterMs ?? Math.min(700 * 2 ** attempt, 2000)

        if (backoffMs + MIN_REMAINING_MS_FOR_RETRY >= budget.remainingMs()) {
          throw httpError
        }

        await abortableSleep(backoffMs, budget.signal)
        continue
      }

      try {
        const json: unknown = await response.json()
        if (trace)
          budget.probeRoutes.push(
            response.url && new URL(response.url).host !== new URL(url).host
              ? null
              : (stopWatching?.() ?? null),
          )
        return json
      } catch {
        throw new Error(`Invalid JSON response from ${endpointLabel}`)
      }
    } catch (error) {
      if (budget.signal?.aborted || isAbortLikeError(error)) {
        if (timedOutThisAttempt && !budget.signal?.aborted) {
          if (budget.remainingMs() <= 0) {
            budget.timedOut = true
            throw new IpCheckError(
              'TIMEOUT',
              i18n.t(($) => $.home.components.ipInfo.errors.timeout),
            )
          }
          const timeoutError = new Error(
            `Request timed out for ${formatEndpointForError(url)}`,
          )
          if (attempt < maxRetries && budget.canMakeRequest()) {
            const backoffMs = Math.min(700 * 2 ** attempt, 2000)
            if (backoffMs + MIN_REMAINING_MS_FOR_RETRY < budget.remainingMs()) {
              await abortableSleep(backoffMs, budget.signal)
              continue
            }
          }
          throw timeoutError
        }
        throw new IpCheckError('ABORTED', 'IP check aborted')
      }

      const isHttpOrParseError =
        error instanceof Error &&
        (error.message.startsWith('HTTP ') ||
          error.message.startsWith('Invalid JSON response'))
      if (
        isHttpOrParseError ||
        attempt >= maxRetries ||
        !budget.canMakeRequest()
      ) {
        throw error
      }

      const backoffMs = Math.min(700 * 2 ** attempt, 2000)
      if (backoffMs + MIN_REMAINING_MS_FOR_RETRY >= budget.remainingMs()) {
        throw error
      }

      await abortableSleep(backoffMs, budget.signal)
    } finally {
      stopWatching?.()
      clearTimeout(timeoutId)
      budget.signal?.removeEventListener('abort', onCallerAbort)
    }
  }
}

const appendMismatch = (
  observation: IpInfo,
  mismatch: IpPurityMismatch,
): IpInfo => ({
  ...observation,
  mismatches: [...observation.mismatches, mismatch],
})

const enrichObservationScoreAndType = async (
  observation: IpInfo,
  proxy: ProxyOption,
  budget: RequestBudget,
  meta: ObservationMeta,
  ipQueryAlreadyTried: boolean,
): Promise<IpInfo> => {
  let current = observation

  const needsIpQuery =
    !ipQueryAlreadyTried &&
    (current.purity.score.riskScore === null ||
      current.purity.networkType.value === 'unknown')

  if (needsIpQuery && budget.canMakeRequest()) {
    try {
      const url = `${IPQUERY_API_BASE}/${encodeURIComponent(current.normalizedIp)}?format=json`
      const rawData = await fetchJsonWithBudget(url, proxy, budget, 5000, 0)
      const rawIp =
        rawData && typeof rawData === 'object'
          ? (rawData as Record<string, unknown>).ip
          : undefined
      const targetMismatch = verifySupplementTargetIp(
        rawIp,
        current.normalizedIp,
        'IPQuery',
      )
      if (targetMismatch) {
        current = appendMismatch(current, targetMismatch)
      } else {
        const parsed = parseIpQueryResponse(rawData, meta)
        if (parsed) {
          current = mergeSameIpObservation(current, parsed).merged
        }
      }
    } catch (error) {
      if (isAbortLikeError(error)) throw error
      debugLog('IPQuery purity enrichment failed', error)
    }
  }

  return current
}

const enrichObservationRegistration = async (
  observation: IpInfo,
  proxy: ProxyOption,
  budget: RequestBudget,
  allowRdapFallback: boolean,
): Promise<IpInfo> => {
  if (
    observation.purity.registration.status !== 'unknown' ||
    !observation.country_code
  ) {
    return observation
  }

  let current = observation

  if (budget.canMakeRequest()) {
    try {
      const ripeUrl = `${RIPESTAT_RIR_API_BASE}?resource=${encodeURIComponent(current.normalizedIp)}&lod=2`
      const ripeData = await fetchJsonWithBudget(
        ripeUrl,
        proxy,
        budget,
        5000,
        0,
      )
      const verified = verifyRirCountryFromRipeStat(
        ripeData,
        current.normalizedIp,
      )
      if (verified.mismatch) {
        current = appendMismatch(current, verified.mismatch)
      } else if (verified.countryCode) {
        const registration = classifyRegistrationFromRir(
          current.country_code,
          verified.countryCode,
          'RIPEstat',
        )
        if (registration.status !== 'unknown') {
          return {
            ...current,
            purity: mergePurityInfo(current.purity, {
              registration,
              fallbackProvider: current.baseProvider,
            }),
          }
        }
      }
    } catch (error) {
      if (isAbortLikeError(error)) throw error
      debugLog('RIPEstat RIR lookup failed', error)
    }
  }

  if (allowRdapFallback && budget.canMakeRequest()) {
    try {
      const rdapUrl = `${RDAP_IP_API_BASE}/${encodeURIComponent(current.normalizedIp)}`
      const rdapData = await fetchJsonWithBudget(
        rdapUrl,
        proxy,
        budget,
        5000,
        0,
      )
      const verified = verifyRirCountryFromRdap(rdapData, current.normalizedIp)
      if (verified.mismatch) {
        current = appendMismatch(current, verified.mismatch)
      } else if (verified.countryCode) {
        const registration = classifyRegistrationFromRir(
          current.country_code,
          verified.countryCode,
          'RDAP',
        )
        if (registration.status !== 'unknown') {
          return {
            ...current,
            purity: mergePurityInfo(current.purity, {
              registration,
              fallbackProvider: current.baseProvider,
            }),
          }
        }
      }
    } catch (error) {
      if (isAbortLikeError(error)) throw error
      debugLog('RDAP RIR lookup failed', error)
    }
  }

  return current
}

const enrichObservation = async (
  observation: IpInfo,
  proxy: ProxyOption,
  budget: RequestBudget,
  meta: ObservationMeta,
  ipQueryAlreadyTried: boolean,
  allowRdapFallback: boolean,
): Promise<IpInfo> => {
  if (hasCompletePurity(observation.purity) || !budget.canMakeRequest()) {
    return observation
  }

  const needsScoreOrType =
    !ipQueryAlreadyTried &&
    (observation.purity.score.riskScore === null ||
      observation.purity.networkType.value === 'unknown')
  const needsRegistration =
    observation.purity.registration.status === 'unknown' &&
    Boolean(observation.country_code)

  const [scoreTypeSettled, rirSettled] = await Promise.allSettled([
    needsScoreOrType
      ? enrichObservationScoreAndType(
          observation,
          proxy,
          budget,
          meta,
          ipQueryAlreadyTried,
        )
      : Promise.resolve(observation),
    needsRegistration
      ? enrichObservationRegistration(
          observation,
          proxy,
          budget,
          allowRdapFallback,
        )
      : Promise.resolve(observation),
  ])

  budget.assertNotAborted()

  let combined =
    scoreTypeSettled.status === 'fulfilled'
      ? scoreTypeSettled.value
      : observation

  if (rirSettled.status === 'fulfilled') {
    const rirObs = rirSettled.value
    const rirMismatches = rirObs.mismatches.slice(observation.mismatches.length)
    combined = {
      ...combined,
      purity: mergePurityInfo(combined.purity, {
        registration: rirObs.purity.registration,
        fallbackProvider: combined.baseProvider,
      }),
      mismatches: [...combined.mismatches, ...rirMismatches],
    }
  }

  return combined
}

let checkCounter = 0

const buildCheckResult = (
  primary: IpInfo,
  alternate: IpInfo | null,
  budget: RequestBudget,
  context: IpCheckContextSummary | null,
): IpCheckResult => ({
  ...primary,
  probeRoutes: budget.probeRoutes.slice(0, alternate ? 2 : 1),
  lastFetchTs: primary.observedAt,
  alternateObservation: alternate,
  observations: alternate ? [primary, alternate] : [primary],
  context,
  diagnostics: {
    requestCount: budget.usedRequests,
    durationMs: Math.max(0, Date.now() - budget.startedAt),
    budgetExhausted: budget.budgetExhausted,
    timedOut: budget.timedOut,
  },
})

// Fetch current exit IP, geolocation, and provenance-tracked purity attributes
// using HTTPS-only endpoints. Enforces proxy-only routing, same-IP merging,
// independent IPv6/IPv4 storage, a 15s deadline, and <= 6 total HTTP requests.
export const getIpInfo = async (
  options: GetIpInfoOptions = {},
): Promise<IpCheckResult> => {
  const timeoutMs = options.timeoutMs ?? IP_CHECK_TOTAL_TIMEOUT_MS
  const maxRequests = options.maxRequests ?? IP_CHECK_MAX_REQUESTS
  const context = options.context ?? null

  const proxy = await resolveIpProxy(options.signal)
  const budget = new RequestBudget({
    timeoutMs,
    maxRequests,
    signal: options.signal,
  })

  const observedAt = Date.now()
  checkCounter += 1
  const meta: ObservationMeta = {
    observedAt,
    checkId: `ip-check-${observedAt}-${checkCounter}`,
  }

  let lastError: unknown = null
  let ipQueryAlreadyTried = false
  let primaryObservation: IpInfo | null = null
  let alternateObservation: IpInfo | null = null

  // 1. Primary: IPPure returns IP geolocation + fraudScore + residential/broadcast in one call.
  if (budget.canMakeRequest()) {
    try {
      debugLog('Trying IPPure purity API')
      const data = await fetchJsonWithBudget(
        IPPURE_API_URL,
        proxy,
        budget,
        8000,
        1,
        options.traceRoute,
      )
      const parsed = parseIpPureResponse(data, meta)
      if (parsed) {
        primaryObservation = parsed
        if (hasCompletePurity(parsed.purity)) {
          debugLog(`IPPure purity check succeeded (${parsed.family})`)
          return buildCheckResult(parsed, null, budget, context)
        }

        // When IPPure returns an incomplete IPv6 observation, keep IPv6 intact
        // and independently probe IPv4 so both families are saved separately.
        if (parsed.family === 'ipv6' && budget.canMakeRequest()) {
          debugLog(
            'IPPure returned incomplete IPv6 observation; probing IPv4 independently',
          )
          const ipv4Service = IP_CHECK_SERVICES[0]
          try {
            const ipv4Raw = (await fetchJsonWithBudget(
              ipv4Service.url,
              proxy,
              budget,
              5000,
              0,
              options.traceRoute,
            )) as Record<string, unknown>
            if (ipv4Raw && typeof ipv4Raw === 'object') {
              const ipv4Parsed = ipv4Service.parse(ipv4Raw, meta)
              if (ipv4Parsed && ipv4Parsed.family === 'ipv4') {
                alternateObservation = ipv4Parsed
              }
            }
          } catch (ipv4Error) {
            if (isAbortLikeError(ipv4Error)) throw ipv4Error
            debugLog(
              'Independent IPv4 probe via api-ipv4.ip.sb failed',
              ipv4Error,
            )
          }
        }
      } else {
        lastError = new Error(
          `Invalid IPPure payload from ${formatEndpointForError(IPPURE_API_URL)}`,
        )
      }
    } catch (error) {
      if (isAbortLikeError(error)) throw error
      debugLog('IPPure check failed, falling back within request budget', error)
      lastError = error
    }
  }

  // 2. Secondary purity-capable HTTPS provider when IPPure failed outright.
  if (!primaryObservation && budget.canMakeRequest()) {
    try {
      budget.probeRoutes.length = 0
      ipQueryAlreadyTried = true
      const raw = await fetchJsonWithBudget(
        `${IPQUERY_API_BASE}/?format=json`,
        proxy,
        budget,
        5000,
        0,
        options.traceRoute,
      )
      const parsed = parseIpQueryResponse(raw, meta)
      if (parsed) {
        primaryObservation = parsed
      } else {
        lastError = new Error(
          `Invalid IPQuery response from ${formatEndpointForError(IPQUERY_API_BASE)}`,
        )
      }
    } catch (error) {
      if (isAbortLikeError(error)) throw error
      debugLog('IPQuery primary fallback failed', error)
      lastError = error
    }
  }

  // 3. Prioritized HTTPS basic GeoIP fallback services (single attempt each, strictly within budget).
  if (!primaryObservation) {
    for (const service of IP_CHECK_SERVICES) {
      if (!budget.canMakeRequest()) break
      const host = formatEndpointForError(service.url)
      debugLog(`Trying fallback GeoIP service: ${host}`)
      try {
        budget.probeRoutes.length = 0
        const data = (await fetchJsonWithBudget(
          service.url,
          proxy,
          budget,
          5000,
          0,
          options.traceRoute,
        )) as Record<string, unknown>
        const parsed =
          data && typeof data === 'object' ? service.parse(data, meta) : null
        if (parsed) {
          debugLog(`Fallback GeoIP succeeded: ${host}`)
          primaryObservation = parsed
          break
        }
        lastError = new Error(`Invalid response format from ${host}`)
      } catch (error) {
        if (isAbortLikeError(error)) throw error
        debugLog(`Fallback GeoIP failed: ${host}`, error)
        lastError = error
      }
    }
  }

  budget.assertNotAborted()

  if (!primaryObservation) {
    if (budget.timedOut) {
      throw new IpCheckError(
        'TIMEOUT',
        i18n.t(($) => $.home.components.ipInfo.errors.timeout),
      )
    }
    if (lastError) {
      const sanitizedDetail =
        extractErrorMessage(lastError) ||
        i18n.t(($) => $.shared.feedback.errors.unknown)
      console.error('[IP Info] All detection services failed:', sanitizedDetail)
      throw new IpCheckError(
        'ALL_SERVICES_FAILED',
        i18n.t(($) => $.home.components.ipInfo.errors.loadWithDetails, {
          message: sanitizedDetail,
        }),
      )
    }
    throw new IpCheckError(
      'ALL_SERVICES_FAILED',
      i18n.t(($) => $.home.components.ipInfo.errors.noServices),
    )
  }

  // 4. Enrich missing purity fields independently per observation via HTTPS-only providers.
  if (alternateObservation) {
    // Dual-stack: enrich IPv6 primary and IPv4 alternate independently without cross-borrowing.
    const [enrichedPrimary, enrichedAlternate] = await Promise.allSettled([
      enrichObservation(
        primaryObservation,
        proxy,
        budget,
        meta,
        ipQueryAlreadyTried,
        false,
      ),
      enrichObservation(
        alternateObservation,
        proxy,
        budget,
        meta,
        false,
        false,
      ),
    ])

    budget.assertNotAborted()

    primaryObservation =
      enrichedPrimary.status === 'fulfilled'
        ? enrichedPrimary.value
        : primaryObservation
    alternateObservation =
      enrichedAlternate.status === 'fulfilled'
        ? enrichedAlternate.value
        : alternateObservation
  } else {
    primaryObservation = await enrichObservation(
      primaryObservation,
      proxy,
      budget,
      meta,
      ipQueryAlreadyTried,
      true,
    )
  }

  return buildCheckResult(
    primaryObservation,
    alternateObservation,
    budget,
    context,
  )
}
