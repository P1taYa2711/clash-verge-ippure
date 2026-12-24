import { fetch } from '@tauri-apps/plugin-http'
import i18n from 'i18next'
import { getBaseConfig } from 'tauri-plugin-mihomo-api'

import { debugLog } from '@/utils/debug'

import { getRuntimeConfig } from './cmds'
import {
  detectIsBroadcast,
  extractRirCountryFromRdap,
  extractRirCountryFromRipeStat,
  hasCompletePurity,
  type IpInfo,
  IP_API_BASE,
  IP_API_FIELDS,
  IPPURE_API_URL,
  IPQUERY_API_BASE,
  isIpv6Address,
  mergePurityInfo,
  parseIpApiResponse,
  parseIpPureResponse,
  parseIpQueryResponse,
  RDAP_IP_API_BASE,
  RIPESTAT_RIR_API_BASE,
} from './ip-purity'

export type { IpInfo, IpPurityLevel } from './ip-purity'

// Use a standard browser User-Agent so Cloudflare WAF in front of IPPure and
// other GeoIP APIs does not challenge requests on shared/datacenter proxy IPs.
const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36'

const JSON_REQUEST_HEADERS: Record<string, string> = {
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'en-US,en;q=0.9',
  'User-Agent': BROWSER_USER_AGENT,
}

const extractErrorMessage = (error: unknown): string | null =>
  error instanceof Error ? `${error.name}: ${error.message}`.trim() : null

const isRetryableHttpStatus = (status: number): boolean =>
  status === 408 || status === 425 || status === 429 || status >= 500

const retryWithBackoff = async <T>(
  fn: (bail: (error: unknown) => never) => Promise<T>,
  retries: number,
): Promise<T> => {
  let bailed = false
  const bail = (error: unknown): never => {
    bailed = true
    throw error
  }

  for (let attempt = 0; ; attempt++) {
    try {
      return await fn(bail)
    } catch (error) {
      if (bailed || attempt >= retries) throw error

      const delay = Math.min(
        Math.round((Math.random() + 1) * 700 * 2 ** attempt),
        3000,
      )
      await new Promise((resolve) => setTimeout(resolve, delay))
    }
  }
}

interface ServiceConfig {
  url: string
  mapping: (data: any) => IpInfo
}

// Fallback basic IP detection services (IPv4-only endpoint included for dual-stack resolution)
const IP_CHECK_SERVICES: ServiceConfig[] = [
  {
    url: 'https://api-ipv4.ip.sb/geoip',
    mapping: (data) => ({
      ip: data.ip || '',
      country_code: data.country_code || '',
      country: data.country || '',
      region: data.region || '',
      city: data.city || '',
      organization: data.organization || data.isp || '',
      asn: data.asn || 0,
      asn_organization: data.asn_organization || '',
      longitude: data.longitude || 0,
      latitude: data.latitude || 0,
      timezone: data.timezone || '',
    }),
  },
  {
    url: 'https://api.ip.sb/geoip',
    mapping: (data) => ({
      ip: data.ip || '',
      country_code: data.country_code || '',
      country: data.country || '',
      region: data.region || '',
      city: data.city || '',
      organization: data.organization || data.isp || '',
      asn: data.asn || 0,
      asn_organization: data.asn_organization || '',
      longitude: data.longitude || 0,
      latitude: data.latitude || 0,
      timezone: data.timezone || '',
    }),
  },
  {
    url: 'https://ipapi.co/json',
    mapping: (data) => ({
      ip: data.ip || '',
      country_code: data.country_code || '',
      country: data.country_name || '',
      region: data.region || '',
      city: data.city || '',
      organization: data.org || '',
      asn: data.asn
        ? Number.parseInt(String(data.asn).replace('AS', ''), 10) || 0
        : 0,
      asn_organization: data.org || '',
      longitude: data.longitude || 0,
      latitude: data.latitude || 0,
      timezone: data.timezone || '',
    }),
  },
  {
    url: 'https://api.ipapi.is/',
    mapping: (data) => ({
      ip: data.ip || '',
      country_code: data.location?.country_code || '',
      country: data.location?.country || '',
      region: data.location?.state || '',
      city: data.location?.city || '',
      organization: data.asn?.org || data.company?.name || '',
      asn: data.asn?.asn || 0,
      asn_organization: data.asn?.org || '',
      longitude: data.location?.longitude || 0,
      latitude: data.location?.latitude || 0,
      timezone: data.location?.timezone || '',
    }),
  },
  {
    url: 'https://ipwho.is/',
    mapping: (data) => ({
      ip: data.ip || '',
      country_code: data.country_code || '',
      country: data.country || '',
      region: data.region || '',
      city: data.city || '',
      organization: data.connection?.org || data.connection?.isp || '',
      asn: data.connection?.asn || 0,
      asn_organization: data.connection?.isp || '',
      longitude: data.longitude || 0,
      latitude: data.latitude || 0,
      timezone: data.timezone?.id || '',
    }),
  },
  {
    url: 'https://ip.api.skk.moe/cf-geoip',
    mapping: (data) => ({
      ip: data.ip || '',
      country_code: data.country || '',
      country: data.country || '',
      region: data.region || '',
      city: data.city || '',
      organization: data.asOrg || '',
      asn: data.asn || 0,
      asn_organization: data.asOrg || '',
      longitude: data.longitude || 0,
      latitude: data.latitude || 0,
      timezone: data.timezone || '',
    }),
  },
  {
    url: 'https://get.geojs.io/v1/ip/geo.json',
    mapping: (data) => ({
      ip: data.ip || '',
      country_code: data.country_code || '',
      country: data.country || '',
      region: data.region || '',
      city: data.city || '',
      organization: data.organization_name || '',
      asn: data.asn || 0,
      asn_organization: data.organization_name || '',
      longitude: Number(data.longitude) || 0,
      latitude: Number(data.latitude) || 0,
      timezone: data.timezone || '',
    }),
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

type ProxyOption = Awaited<ReturnType<typeof resolveIpProxy>>

const resolveIpProxy = async () => {
  const { mixedPort, port, allowLan, bindAddress, authentication } =
    await getBaseConfig()
  const activePort = mixedPort || port
  if (!activePort) {
    return undefined
  }

  const proxyUrl = `http://${getProxyHost(allowLan, bindAddress)}:${activePort}`
  const enabledAuthentication = authentication ?? []

  if (enabledAuthentication.length === 0) {
    return { all: proxyUrl }
  }

  const basicAuth = await resolveProxyBasicAuth(enabledAuthentication)
  return {
    all: basicAuth ? { url: proxyUrl, basicAuth } : proxyUrl,
  }
}

const fetchJson = async (
  url: string,
  proxy: ProxyOption,
  timeoutMs: number,
  retries = 0,
): Promise<unknown> =>
  retryWithBackoff(async (bail) => {
    const timeoutController = new AbortController()
    const timeoutId = setTimeout(() => {
      timeoutController.abort()
    }, timeoutMs)

    try {
      const response = await fetch(url, {
        method: 'GET',
        ...(proxy ? { proxy } : {}),
        signal: timeoutController.signal,
        connectTimeout: timeoutMs,
        headers: JSON_REQUEST_HEADERS,
      })

      if (!response.ok) {
        const error = new Error(`HTTP ${response.status} from ${url}`)
        if (isRetryableHttpStatus(response.status)) {
          throw error
        }
        return bail(error)
      }

      try {
        return await response.json()
      } catch {
        return bail(new Error(`Invalid JSON response from ${url}`))
      }
    } finally {
      clearTimeout(timeoutId)
    }
  }, retries)

const mergeBaseGeoFields = (primary: IpInfo, fallback: IpInfo): IpInfo => ({
  ...primary,
  country_code: primary.country_code || fallback.country_code,
  country: primary.country || fallback.country,
  region: primary.region || fallback.region,
  city: primary.city || fallback.city,
  organization: primary.organization || fallback.organization,
  asn: primary.asn || fallback.asn,
  asn_organization: primary.asn_organization || fallback.asn_organization,
  longitude: primary.longitude || fallback.longitude,
  latitude: primary.latitude || fallback.latitude,
  timezone: primary.timezone || fallback.timezone,
})

const fetchIpQueryByIp = async (
  ip: string | null,
  proxy: ProxyOption,
  timeoutMs: number,
) => {
  const url = ip
    ? `${IPQUERY_API_BASE}/${encodeURIComponent(ip)}?format=json`
    : `${IPQUERY_API_BASE}/?format=json`
  const data = await fetchJson(url, proxy, timeoutMs, 1)
  return parseIpQueryResponse(data)
}

const fetchIpApiByIp = async (
  ip: string | null,
  proxy: ProxyOption,
  timeoutMs: number,
) => {
  const path = ip ? `/${encodeURIComponent(ip)}` : '/'
  const url = `${IP_API_BASE}${path}?fields=${IP_API_FIELDS}`
  const data = await fetchJson(url, proxy, timeoutMs, 1)
  return parseIpApiResponse(data)
}

const fetchRirCountryCode = async (
  ip: string,
  proxy: ProxyOption,
  timeoutMs: number,
): Promise<string | null> => {
  try {
    const ripeUrl = `${RIPESTAT_RIR_API_BASE}?resource=${encodeURIComponent(ip)}&lod=2`
    const ripeData = await fetchJson(ripeUrl, proxy, timeoutMs, 0)
    const ripeCountry = extractRirCountryFromRipeStat(ripeData)
    if (ripeCountry) return ripeCountry
  } catch (error) {
    debugLog('RIPEstat RIR lookup failed, trying RDAP fallback', error)
  }

  try {
    const rdapUrl = `${RDAP_IP_API_BASE}/${encodeURIComponent(ip)}`
    const rdapData = await fetchJson(rdapUrl, proxy, timeoutMs, 0)
    return extractRirCountryFromRdap(rdapData)
  } catch (error) {
    debugLog('RDAP RIR lookup failed', error)
    return null
  }
}

const enrichMissingPurity = async (
  baseInfo: IpInfo,
  proxy: ProxyOption,
  alreadyQueried: { ipQuery: boolean; ipApi: boolean },
): Promise<IpInfo> => {
  if (hasCompletePurity(baseInfo.purity)) {
    return baseInfo
  }

  const enrichTimeout = 6000
  const needsScoreOrType =
    baseInfo.purity?.fraudScore == null ||
    baseInfo.purity?.isResidential == null
  const needsBroadcast =
    baseInfo.purity?.isBroadcast == null && Boolean(baseInfo.country_code)

  let enrichedInfo = baseInfo

  const [scoreTypeResult, rirCountryResult] = await Promise.allSettled([
    needsScoreOrType
      ? (async () => {
          let merged = enrichedInfo
          if (!alreadyQueried.ipQuery) {
            try {
              const ipQuery = await fetchIpQueryByIp(
                baseInfo.ip,
                proxy,
                enrichTimeout,
              )
              if (ipQuery) {
                merged = {
                  ...mergeBaseGeoFields(merged, ipQuery),
                  purity: mergePurityInfo(merged.purity, ipQuery.purity),
                }
              }
            } catch (error) {
              debugLog('IPQuery purity enrichment failed', error)
            }
          }

          const stillNeedsScoreOrType =
            merged.purity?.fraudScore == null ||
            merged.purity?.isResidential == null
          if (stillNeedsScoreOrType && !alreadyQueried.ipApi) {
            try {
              const ipApi = await fetchIpApiByIp(
                baseInfo.ip,
                proxy,
                enrichTimeout,
              )
              if (ipApi) {
                merged = {
                  ...mergeBaseGeoFields(merged, ipApi),
                  purity: mergePurityInfo(merged.purity, ipApi.purity),
                }
              }
            } catch (error) {
              debugLog('IP-API purity enrichment failed', error)
            }
          }

          return merged
        })()
      : Promise.resolve(enrichedInfo),
    needsBroadcast
      ? fetchRirCountryCode(baseInfo.ip, proxy, enrichTimeout)
      : Promise.resolve<string | null>(null),
  ])

  if (scoreTypeResult.status === 'fulfilled') {
    enrichedInfo = scoreTypeResult.value
  }

  if (rirCountryResult.status === 'fulfilled' && rirCountryResult.value) {
    const isBroadcast = detectIsBroadcast(
      enrichedInfo.country_code,
      rirCountryResult.value,
    )
    if (isBroadcast !== null) {
      enrichedInfo = {
        ...enrichedInfo,
        purity: mergePurityInfo(enrichedInfo.purity, {
          isBroadcast,
          provider: 'RIR',
        }),
      }
    }
  }

  return enrichedInfo
}

// Fetch current exit IP, geolocation, and purity attributes (IPPure first, with
// IPv4 exit resolution and multi-source IPQuery / IP-API / RIR fallback enrichment).
export const getIpInfo = async (): Promise<
  IpInfo & { lastFetchTs: number }
> => {
  const ippureTimeout = 10_000
  const serviceTimeout = 6000

  let lastError: unknown = null
  const proxy = await resolveIpProxy()
  const queried = { ipQuery: false, ipApi: false }
  let baseInfo: IpInfo | null = null

  // 1. Primary: IPPure returns IP geolocation + fraudScore + residential/broadcast in one call.
  try {
    debugLog(`Trying IPPure purity API: ${IPPURE_API_URL}`)
    const data = await fetchJson(IPPURE_API_URL, proxy, ippureTimeout, 1)
    const parsed = parseIpPureResponse(data)
    if (parsed) {
      if (hasCompletePurity(parsed.purity)) {
        debugLog(`IPPure purity check succeeded: ${parsed.ip}`)
        return Object.assign(parsed, { lastFetchTs: Date.now() })
      }

      // IPPure frequently omits fraudScore/isResidential/isBroadcast on IPv6 exits.
      // Probe an IPv4-only GeoIP endpoint first so IPQuery + RIR can score the IPv4 exit.
      if (isIpv6Address(parsed.ip)) {
        debugLog(
          `IPPure returned IPv6 (${parsed.ip}) without complete purity data; probing IPv4 exit`,
        )
        const ipv4Service = IP_CHECK_SERVICES[0]
        try {
          const ipv4Raw = (await fetchJson(
            ipv4Service.url,
            proxy,
            serviceTimeout,
            0,
          )) as Record<string, unknown>
          if (
            ipv4Raw &&
            typeof ipv4Raw.ip === 'string' &&
            ipv4Raw.ip.trim() &&
            !isIpv6Address(ipv4Raw.ip)
          ) {
            baseInfo = ipv4Service.mapping(ipv4Raw)
          }
        } catch (ipv4Error) {
          debugLog('IPv4 probe via api-ipv4.ip.sb failed', ipv4Error)
        }

        if (!baseInfo) {
          try {
            queried.ipApi = true
            const ipv4FromIpApi = await fetchIpApiByIp(
              null,
              proxy,
              serviceTimeout,
            )
            if (ipv4FromIpApi && !isIpv6Address(ipv4FromIpApi.ip)) {
              baseInfo = ipv4FromIpApi
            }
          } catch (ipv4Error) {
            debugLog('IPv4 probe via IP-API failed', ipv4Error)
          }
        }
      }

      baseInfo ??= parsed
    }
  } catch (error) {
    debugLog(
      'IPPure check failed, falling back to secondary purity APIs',
      error,
    )
    lastError = error
  }

  // 2. Secondary purity-capable providers when IPPure failed outright.
  if (!baseInfo) {
    try {
      queried.ipQuery = true
      const ipQuery = await fetchIpQueryByIp(null, proxy, serviceTimeout)
      if (ipQuery) {
        baseInfo = ipQuery
      }
    } catch (error) {
      debugLog('IPQuery primary fallback failed', error)
      lastError = error
    }
  }

  if (!baseInfo) {
    try {
      queried.ipApi = true
      const ipApi = await fetchIpApiByIp(null, proxy, serviceTimeout)
      if (ipApi) {
        baseInfo = ipApi
      }
    } catch (error) {
      debugLog('IP-API primary fallback failed', error)
      lastError = error
    }
  }

  // 3. Last-resort basic GeoIP endpoints (still enriched with purity in Step 4).
  if (!baseInfo) {
    const shuffledServices = IP_CHECK_SERVICES.slice().sort(
      () => Math.random() - 0.5,
    )

    for (const service of shuffledServices) {
      debugLog(`Trying fallback GeoIP service: ${service.url}`)
      try {
        const data = (await fetchJson(
          service.url,
          proxy,
          serviceTimeout,
          1,
        )) as Record<string, unknown>
        if (data && typeof data.ip === 'string' && data.ip.trim()) {
          debugLog(`Fallback GeoIP succeeded: ${service.url}`)
          baseInfo = service.mapping(data)
          break
        }
        lastError = new Error(`Invalid response format from ${service.url}`)
      } catch (error) {
        debugLog(`Fallback GeoIP failed: ${service.url}`, error)
        lastError = error
      }
    }
  }

  if (!baseInfo) {
    if (lastError) {
      console.error('[IP Info] All detection services failed:', lastError)
      throw new Error(
        i18n.t(($) => $.home.components.ipInfo.errors.loadWithDetails, {
          message:
            extractErrorMessage(lastError) ||
            i18n.t(($) => $.shared.feedback.errors.unknown),
        }),
      )
    }
    throw new Error(i18n.t(($) => $.home.components.ipInfo.errors.noServices))
  }

  // 4. Fill any remaining missing purity attributes (score, type, native/broadcast) in parallel.
  const enriched = await enrichMissingPurity(baseInfo, proxy, queried)
  return Object.assign(enriched, {
    lastFetchTs: Date.now(),
  })
}
