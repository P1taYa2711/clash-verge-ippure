export type IpPurityLevel = 'pure' | 'low' | 'medium' | 'high' | 'unknown'
type IpAddressFamily = 'ipv4' | 'ipv6'
export type IpFieldBasis = 'provider' | 'local_inferred' | 'unknown'
export type IpNetworkTypeValue =
  | 'residential'
  | 'datacenter'
  | 'non_datacenter'
  | 'unknown'
export type IpRegistrationStatus =
  | 'native'
  | 'broadcast'
  | 'country_mismatch'
  | 'unknown'

type IpMismatchReason =
  | 'ip_mismatch'
  | 'missing_target_ip'
  | 'invalid_target_ip'
  | 'rir_range_mismatch'
  | 'rir_missing_target'

export interface IpPurityMismatch {
  provider: string
  reason: IpMismatchReason
  expectedIp: string
  receivedTarget: string | null
}

interface IpRiskScoreObservation {
  riskScore: number | null
  convertedPurityScore: number | null
  purityConverted: boolean
  riskLevel: IpPurityLevel
  provider: string | null
  basis: IpFieldBasis
  rawValue: number | string | null
  scale: string | null
}

interface IpNetworkTypeObservation {
  value: IpNetworkTypeValue
  provider: string | null
  basis: IpFieldBasis
  rawValue: string | null
}

interface IpRegistrationObservation {
  status: IpRegistrationStatus
  provider: string | null
  basis: IpFieldBasis
  rawValue: string | null
  rirCountryCode: string | null
  geoCountryCode: string | null
}

interface IpPurityInfo {
  score: IpRiskScoreObservation
  networkType: IpNetworkTypeObservation
  registration: IpRegistrationObservation
  /** Display-only summary of contributing providers for this observation. */
  providerSummary: string
  fraudScore: number | null
  purityScore: number | null
  riskLevel: IpPurityLevel
  /** True only for confirmed residential, false for confirmed datacenter, null otherwise. */
  isResidential: boolean | null
  /** True only for provider-reported broadcast, false for native, null for country_mismatch/unknown. */
  isBroadcast: boolean | null
  /** Display-only provider summary alias. */
  provider: string
}

export interface IpInfo {
  ip: string
  normalizedIp: string
  family: IpAddressFamily
  observedAt: number
  checkId: string
  baseProvider: string
  country_code: string
  country: string
  region: string
  city: string
  organization: string
  asn: number | null
  asn_organization: string
  longitude: number | null
  latitude: number | null
  timezone: string
  purity: IpPurityInfo
  mismatches: IpPurityMismatch[]
}

export interface ParsedIpAddress {
  raw: string
  normalized: string
  family: IpAddressFamily
  value: bigint
}

export interface ObservationMeta {
  observedAt?: number
  checkId?: string
}

export interface RirVerificationResult {
  countryCode: string | null
  mismatch: IpPurityMismatch | null
}

export const IPPURE_API_URL = 'https://my.ippure.com/v1/info'
export const IPQUERY_API_BASE = 'https://api.ipquery.io'
export const IP_API_BASE = 'http://ip-api.com/json'
export const IP_API_FIELDS =
  'status,country,countryCode,regionName,city,lat,lon,timezone,isp,org,as,mobile,proxy,hosting,query'
export const RIPESTAT_RIR_API_BASE = 'https://stat.ripe.net/data/rir/data.json'
export const RDAP_IP_API_BASE = 'https://rdap.org/ip'

const NON_COUNTRY_RIR_CODES = new Set(['EU', 'ZZ', 'AP', 'XX'])
const IPV4_OCTET_PATTERN = /^(?:0|[1-9]\d{0,2})$/
const IPV6_HEXTET_PATTERN = /^[0-9a-fA-F]{1,4}$/

const parseIpv4 = (raw: string): ParsedIpAddress | null => {
  const parts = raw.split('.')
  if (parts.length !== 4) return null

  const octets: number[] = []
  for (const part of parts) {
    if (!IPV4_OCTET_PATTERN.test(part)) return null
    const value = Number.parseInt(part, 10)
    if (value < 0 || value > 255) return null
    octets.push(value)
  }

  const numericValue =
    (BigInt(octets[0]) << 24n) |
    (BigInt(octets[1]) << 16n) |
    (BigInt(octets[2]) << 8n) |
    BigInt(octets[3])

  return {
    raw,
    normalized: octets.join('.'),
    family: 'ipv4',
    value: numericValue,
  }
}

const formatCanonicalIpv6 = (groups: readonly number[]): string => {
  // RFC 5952: compress the longest run of >= 2 zero hextets; first run wins ties.
  let bestStart = -1
  let bestLen = 0
  let currentStart = -1
  let currentLen = 0

  for (let i = 0; i < groups.length; i++) {
    if (groups[i] === 0) {
      if (currentStart === -1) currentStart = i
      currentLen += 1
      if (currentLen > bestLen) {
        bestStart = currentStart
        bestLen = currentLen
      }
    } else {
      currentStart = -1
      currentLen = 0
    }
  }

  if (bestLen < 2) {
    return groups.map((group) => group.toString(16)).join(':')
  }

  const head = groups
    .slice(0, bestStart)
    .map((group) => group.toString(16))
    .join(':')
  const tail = groups
    .slice(bestStart + bestLen)
    .map((group) => group.toString(16))
    .join(':')

  return `${head}::${tail}`
}

const parseIpv6Part = (segment: string): number[] | null => {
  if (!segment) return []
  const tokens = segment.split(':')
  const groups: number[] = []

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (!token) return null

    if (token.includes('.')) {
      // Embedded IPv4 is only legal in the final 32 bits.
      if (i !== tokens.length - 1) return null
      const embedded = parseIpv4(token)
      if (!embedded) return null
      groups.push(Number((embedded.value >> 16n) & 0xffffn))
      groups.push(Number(embedded.value & 0xffffn))
    } else {
      if (!IPV6_HEXTET_PATTERN.test(token)) return null
      groups.push(Number.parseInt(token, 16))
    }
  }

  return groups
}

const parseIpv6 = (raw: string): ParsedIpAddress | null => {
  if (!raw.includes(':') || raw.includes('%') || raw.includes('[')) {
    return null
  }

  const doubleColonParts = raw.split('::')
  if (doubleColonParts.length > 2) return null

  let groups: number[]
  if (doubleColonParts.length === 1) {
    const parsed = parseIpv6Part(raw)
    if (!parsed || parsed.length !== 8) return null
    groups = parsed
  } else {
    const [leftRaw, rightRaw] = doubleColonParts
    if (leftRaw.includes('.')) return null
    const left = parseIpv6Part(leftRaw)
    const right = parseIpv6Part(rightRaw)
    if (!left || !right) return null
    const missing = 8 - (left.length + right.length)
    if (missing < 1) return null
    groups = [...left, ...new Array<number>(missing).fill(0), ...right]
  }

  let numericValue = 0n
  for (const group of groups) {
    numericValue = (numericValue << 16n) | BigInt(group)
  }

  return {
    raw,
    normalized: formatCanonicalIpv6(groups),
    family: 'ipv6',
    value: numericValue,
  }
}

export const parseIpAddress = (raw: unknown): ParsedIpAddress | null => {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || /\s/.test(trimmed)) return null

  return trimmed.includes(':') ? parseIpv6(trimmed) : parseIpv4(trimmed)
}

export const normalizeIpAddress = (raw: unknown): string | null =>
  parseIpAddress(raw)?.normalized ?? null

export const isIpv6Address = (ip?: string | null): boolean =>
  parseIpAddress(ip)?.family === 'ipv6'

export const areSameIp = (left: unknown, right: unknown): boolean => {
  const parsedLeft = parseIpAddress(left)
  const parsedRight = parseIpAddress(right)
  if (!parsedLeft || !parsedRight) return false
  return (
    parsedLeft.family === parsedRight.family &&
    parsedLeft.value === parsedRight.value
  )
}

export const isIpCoveredByCidr = (ip: string, cidr: string): boolean => {
  const target = parseIpAddress(ip)
  if (!target) return false

  const trimmed = cidr.trim()
  const slashIndex = trimmed.indexOf('/')
  if (slashIndex === -1) {
    return areSameIp(ip, trimmed)
  }

  const networkPart = trimmed.slice(0, slashIndex)
  const prefixPart = trimmed.slice(slashIndex + 1)
  if (!/^\d+$/.test(prefixPart)) return false

  const network = parseIpAddress(networkPart)
  if (!network || network.family !== target.family) return false

  const maxBits = target.family === 'ipv4' ? 32 : 128
  const prefixLength = Number.parseInt(prefixPart, 10)
  if (prefixLength < 0 || prefixLength > maxBits) return false

  const shift = BigInt(maxBits - prefixLength)
  return target.value >> shift === network.value >> shift
}

export const isIpInRange = (
  ip: string,
  startIp: string,
  endIp: string,
): boolean => {
  const target = parseIpAddress(ip)
  const start = parseIpAddress(startIp)
  const end = parseIpAddress(endIp)
  if (!target || !start || !end) return false
  if (target.family !== start.family || target.family !== end.family) {
    return false
  }
  return start.value <= target.value && target.value <= end.value
}

const isIpCoveredByResource = (ip: string, resource: string): boolean => {
  const trimmed = resource.trim()
  if (!trimmed) return false
  if (trimmed.includes('/')) {
    return isIpCoveredByCidr(ip, trimmed)
  }
  if (trimmed.includes('-')) {
    const parts = trimmed.split('-').map((part) => part.trim())
    if (parts.length !== 2) return false
    return isIpInRange(ip, parts[0], parts[1])
  }
  return areSameIp(ip, trimmed)
}

const parseNumericScore = (rawScore: unknown): number | null => {
  if (typeof rawScore === 'number') {
    return Number.isFinite(rawScore) ? rawScore : null
  }
  if (typeof rawScore === 'string') {
    const trimmed = rawScore.trim()
    if (!trimmed) return null
    const parsed = Number(trimmed)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

export const classifyFraudScore = (
  rawScore: unknown,
): Pick<IpPurityInfo, 'fraudScore' | 'purityScore' | 'riskLevel'> => {
  const numericScore = parseNumericScore(rawScore)
  if (numericScore === null) {
    return {
      fraudScore: null,
      purityScore: null,
      riskLevel: 'unknown',
    }
  }

  const fraudScore = Math.max(0, Math.min(100, Math.round(numericScore)))
  const purityScore = 100 - fraudScore

  let riskLevel: IpPurityLevel
  if (fraudScore <= 15) {
    riskLevel = 'pure'
  } else if (fraudScore <= 40) {
    riskLevel = 'low'
  } else if (fraudScore <= 70) {
    riskLevel = 'medium'
  } else {
    riskLevel = 'high'
  }

  return {
    fraudScore,
    purityScore,
    riskLevel,
  }
}

const parseOptionalBoolean = (value: unknown): boolean | null => {
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') {
    if (value === 1) return true
    if (value === 0) return false
  }
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase()
    if (normalized === 'true' || normalized === '1') return true
    if (normalized === 'false' || normalized === '0') return false
  }
  return null
}

const parseOptionalNumber = (value: unknown): number | null => {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return null
    const parsed = Number(trimmed)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

const parseOptionalAsn = (value: unknown): number | null => {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 0 ? Math.trunc(value) : null
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return null
    const match = /\b(?:AS)?(\d+)\b/i.exec(trimmed)
    if (match) {
      const parsed = Number.parseInt(match[1], 10)
      return Number.isFinite(parsed) && parsed >= 0 ? parsed : null
    }
  }
  return null
}

const parseString = (value: unknown): string =>
  typeof value === 'string' ? value.trim() : ''

const normalizeIsoCountryCode = (value: unknown): string | null => {
  if (typeof value !== 'string') return null
  const normalized = value.trim().toUpperCase()
  if (!/^[A-Z]{2}$/.test(normalized)) return null
  if (NON_COUNTRY_RIR_CODES.has(normalized)) return null
  return normalized
}

const joinProviders = (providers: readonly (string | null | undefined)[]) => {
  const parts = providers
    .flatMap((value) => (value ? value.split('+') : []))
    .map((part) => part.trim())
    .filter(Boolean)
  return Array.from(new Set(parts)).join(' + ')
}

const buildPurityInfo = ({
  score,
  networkType,
  registration,
  fallbackProvider,
}: {
  score: IpRiskScoreObservation
  networkType: IpNetworkTypeObservation
  registration: IpRegistrationObservation
  fallbackProvider: string
}): IpPurityInfo => {
  const providerSummary =
    joinProviders([
      score.provider,
      networkType.provider,
      registration.provider,
    ]) || fallbackProvider

  const isResidential =
    networkType.value === 'residential'
      ? true
      : networkType.value === 'datacenter'
        ? false
        : null

  const isBroadcast =
    registration.status === 'broadcast'
      ? true
      : registration.status === 'native'
        ? false
        : null

  return {
    score,
    networkType,
    registration,
    providerSummary,
    fraudScore: score.riskScore,
    purityScore: score.convertedPurityScore,
    riskLevel: score.riskLevel,
    isResidential,
    isBroadcast,
    provider: providerSummary,
  }
}

export const createEmptyPurity = (fallbackProvider = ''): IpPurityInfo =>
  buildPurityInfo({
    score: {
      riskScore: null,
      convertedPurityScore: null,
      purityConverted: false,
      riskLevel: 'unknown',
      provider: null,
      basis: 'unknown',
      rawValue: null,
      scale: null,
    },
    networkType: {
      value: 'unknown',
      provider: null,
      basis: 'unknown',
      rawValue: null,
    },
    registration: {
      status: 'unknown',
      provider: null,
      basis: 'unknown',
      rawValue: null,
      rirCountryCode: null,
      geoCountryCode: null,
    },
    fallbackProvider,
  })

export const hasCompletePurity = (purity?: IpPurityInfo | null): boolean =>
  purity != null &&
  purity.score.riskScore !== null &&
  (purity.networkType.value === 'residential' ||
    purity.networkType.value === 'datacenter') &&
  purity.registration.status !== 'unknown'

const buildScoreObservation = (
  rawScore: unknown,
  provider: string,
  scale: string,
): IpRiskScoreObservation => {
  const classified = classifyFraudScore(rawScore)
  if (classified.fraudScore === null) {
    return {
      riskScore: null,
      convertedPurityScore: null,
      purityConverted: false,
      riskLevel: 'unknown',
      provider: null,
      basis: 'unknown',
      rawValue: null,
      scale: null,
    }
  }

  return {
    riskScore: classified.fraudScore,
    convertedPurityScore: classified.purityScore,
    purityConverted: true,
    riskLevel: classified.riskLevel,
    provider,
    basis: 'provider',
    rawValue:
      typeof rawScore === 'number' || typeof rawScore === 'string'
        ? rawScore
        : classified.fraudScore,
    scale,
  }
}

const createDefaultCheckId = (observedAt: number) => `ip-check-${observedAt}`

export const parseIpPureResponse = (
  data: unknown,
  meta: ObservationMeta = {},
): IpInfo | null => {
  if (!data || typeof data !== 'object') {
    return null
  }

  const record = data as Record<string, unknown>
  const parsedIp = parseIpAddress(record.ip)
  if (!parsedIp) {
    return null
  }

  const observedAt = meta.observedAt ?? Date.now()
  const checkId = meta.checkId ?? createDefaultCheckId(observedAt)
  const rawScore =
    record.fraudScore ?? record.fraud_score ?? record.ippureCoefficient
  const score = buildScoreObservation(
    rawScore,
    'IPPure',
    'IPPure fraudScore (0-100)',
  )

  const explicitResidential = parseOptionalBoolean(
    record.isResidential ?? record.is_residential,
  )
  let networkType: IpNetworkTypeObservation
  if (explicitResidential === true) {
    networkType = {
      value: 'residential',
      provider: 'IPPure',
      basis: 'provider',
      rawValue: 'isResidential=true',
    }
  } else if (explicitResidential === false) {
    networkType = {
      value: 'datacenter',
      provider: 'IPPure',
      basis: 'provider',
      rawValue: 'isResidential=false',
    }
  } else {
    const isDataCenter = parseOptionalBoolean(
      record.isDataCenter ?? record.isDatacenter ?? record.is_datacenter,
    )
    if (isDataCenter === true) {
      networkType = {
        value: 'datacenter',
        provider: 'IPPure',
        basis: 'provider',
        rawValue: 'isDataCenter=true',
      }
    } else if (isDataCenter === false) {
      // Non-datacenter alone does not prove a residential IP.
      networkType = {
        value: 'non_datacenter',
        provider: 'IPPure',
        basis: 'local_inferred',
        rawValue: 'isDataCenter=false',
      }
    } else {
      networkType = {
        value: 'unknown',
        provider: null,
        basis: 'unknown',
        rawValue: null,
      }
    }
  }

  const geoCountryCode = normalizeIsoCountryCode(
    record.countryCode ?? record.country_code,
  )
  const explicitBroadcast = parseOptionalBoolean(
    record.isBroadcast ?? record.is_broadcast,
  )
  const registration: IpRegistrationObservation =
    explicitBroadcast === true
      ? {
          status: 'broadcast',
          provider: 'IPPure',
          basis: 'provider',
          rawValue: 'isBroadcast=true',
          rirCountryCode: null,
          geoCountryCode,
        }
      : explicitBroadcast === false
        ? {
            status: 'native',
            provider: 'IPPure',
            basis: 'provider',
            rawValue: 'isBroadcast=false',
            rirCountryCode: null,
            geoCountryCode,
          }
        : {
            status: 'unknown',
            provider: null,
            basis: 'unknown',
            rawValue: null,
            rirCountryCode: null,
            geoCountryCode,
          }

  const asOrg = parseString(record.asOrganization ?? record.as_organization)

  return {
    ip: parsedIp.raw,
    normalizedIp: parsedIp.normalized,
    family: parsedIp.family,
    observedAt,
    checkId,
    baseProvider: 'IPPure',
    country_code: parseString(record.countryCode ?? record.country_code),
    country: parseString(record.country),
    region: parseString(record.region),
    city: parseString(record.city),
    organization: asOrg,
    asn: parseOptionalAsn(record.asn),
    asn_organization: asOrg,
    longitude: parseOptionalNumber(record.longitude),
    latitude: parseOptionalNumber(record.latitude),
    timezone: parseString(record.timezone),
    purity: buildPurityInfo({
      score,
      networkType,
      registration,
      fallbackProvider: 'IPPure',
    }),
    mismatches: [],
  }
}

export const parseIpQueryResponse = (
  data: unknown,
  meta: ObservationMeta = {},
): IpInfo | null => {
  if (!data || typeof data !== 'object') {
    return null
  }

  const record = data as Record<string, unknown>
  const parsedIp = parseIpAddress(record.ip)
  if (!parsedIp) {
    return null
  }

  const observedAt = meta.observedAt ?? Date.now()
  const checkId = meta.checkId ?? createDefaultCheckId(observedAt)
  const isp =
    record.isp && typeof record.isp === 'object'
      ? (record.isp as Record<string, unknown>)
      : {}
  const location =
    record.location && typeof record.location === 'object'
      ? (record.location as Record<string, unknown>)
      : {}
  const risk =
    record.risk && typeof record.risk === 'object'
      ? (record.risk as Record<string, unknown>)
      : {}

  // Only accept an explicit numeric risk_score from IPQuery; never fabricate a score from booleans.
  const score = buildScoreObservation(
    risk.risk_score,
    'IPQuery',
    'IPQuery risk_score (0-100)',
  )

  const isDatacenter = parseOptionalBoolean(risk.is_datacenter)
  const networkType: IpNetworkTypeObservation =
    isDatacenter === true
      ? {
          value: 'datacenter',
          provider: 'IPQuery',
          basis: 'provider',
          rawValue: 'is_datacenter=true',
        }
      : isDatacenter === false
        ? {
            value: 'non_datacenter',
            provider: 'IPQuery',
            basis: 'local_inferred',
            rawValue: 'is_datacenter=false',
          }
        : {
            value: 'unknown',
            provider: null,
            basis: 'unknown',
            rawValue: null,
          }

  const geoCountryCode = normalizeIsoCountryCode(location.country_code)
  const registration: IpRegistrationObservation = {
    status: 'unknown',
    provider: null,
    basis: 'unknown',
    rawValue: null,
    rirCountryCode: null,
    geoCountryCode,
  }

  const orgName = parseString(isp.org) || parseString(isp.isp)
  const ispName = parseString(isp.isp) || orgName

  return {
    ip: parsedIp.raw,
    normalizedIp: parsedIp.normalized,
    family: parsedIp.family,
    observedAt,
    checkId,
    baseProvider: 'IPQuery',
    country_code: parseString(location.country_code),
    country: parseString(location.country),
    region: parseString(location.state),
    city: parseString(location.city),
    organization: ispName,
    asn: parseOptionalAsn(isp.asn),
    asn_organization: orgName,
    longitude: parseOptionalNumber(location.longitude),
    latitude: parseOptionalNumber(location.latitude),
    timezone: parseString(location.timezone),
    purity: buildPurityInfo({
      score,
      networkType,
      registration,
      fallbackProvider: 'IPQuery',
    }),
    mismatches: [],
  }
}

export const parseIpApiResponse = (
  data: unknown,
  meta: ObservationMeta = {},
): IpInfo | null => {
  if (!data || typeof data !== 'object') {
    return null
  }

  const record = data as Record<string, unknown>
  if (record.status !== 'success') {
    return null
  }

  const parsedIp = parseIpAddress(record.query)
  if (!parsedIp) {
    return null
  }

  const observedAt = meta.observedAt ?? Date.now()
  const checkId = meta.checkId ?? createDefaultCheckId(observedAt)
  const hosting = parseOptionalBoolean(record.hosting)

  // IP-API does not expose a numeric risk score; keep score unknown instead of fabricating one.
  const score: IpRiskScoreObservation = {
    riskScore: null,
    convertedPurityScore: null,
    purityConverted: false,
    riskLevel: 'unknown',
    provider: null,
    basis: 'unknown',
    rawValue: null,
    scale: null,
  }

  const networkType: IpNetworkTypeObservation =
    hosting === true
      ? {
          value: 'datacenter',
          provider: 'IP-API',
          basis: 'provider',
          rawValue: 'hosting=true',
        }
      : hosting === false
        ? {
            value: 'non_datacenter',
            provider: 'IP-API',
            basis: 'local_inferred',
            rawValue: 'hosting=false',
          }
        : {
            value: 'unknown',
            provider: null,
            basis: 'unknown',
            rawValue: null,
          }

  const geoCountryCode = normalizeIsoCountryCode(record.countryCode)
  const registration: IpRegistrationObservation = {
    status: 'unknown',
    provider: null,
    basis: 'unknown',
    rawValue: null,
    rirCountryCode: null,
    geoCountryCode,
  }

  const ispName = parseString(record.isp) || parseString(record.org)
  const orgName = parseString(record.org) || ispName

  return {
    ip: parsedIp.raw,
    normalizedIp: parsedIp.normalized,
    family: parsedIp.family,
    observedAt,
    checkId,
    baseProvider: 'IP-API',
    country_code: parseString(record.countryCode),
    country: parseString(record.country),
    region: parseString(record.regionName),
    city: parseString(record.city),
    organization: ispName,
    asn: parseOptionalAsn(record.as),
    asn_organization: orgName,
    longitude: parseOptionalNumber(record.lon),
    latitude: parseOptionalNumber(record.lat),
    timezone: parseString(record.timezone),
    purity: buildPurityInfo({
      score,
      networkType,
      registration,
      fallbackProvider: 'IP-API',
    }),
    mismatches: [],
  }
}

export const createBasicGeoObservation = (
  input: {
    ip: unknown
    country_code?: unknown
    country?: unknown
    region?: unknown
    city?: unknown
    organization?: unknown
    asn?: unknown
    asn_organization?: unknown
    longitude?: unknown
    latitude?: unknown
    timezone?: unknown
  },
  provider: string,
  meta: ObservationMeta = {},
): IpInfo | null => {
  const parsedIp = parseIpAddress(input.ip)
  if (!parsedIp) return null

  const observedAt = meta.observedAt ?? Date.now()
  const checkId = meta.checkId ?? createDefaultCheckId(observedAt)

  return {
    ip: parsedIp.raw,
    normalizedIp: parsedIp.normalized,
    family: parsedIp.family,
    observedAt,
    checkId,
    baseProvider: provider,
    country_code: parseString(input.country_code),
    country: parseString(input.country),
    region: parseString(input.region),
    city: parseString(input.city),
    organization: parseString(input.organization),
    asn: parseOptionalAsn(input.asn),
    asn_organization: parseString(input.asn_organization),
    longitude: parseOptionalNumber(input.longitude),
    latitude: parseOptionalNumber(input.latitude),
    timezone: parseString(input.timezone),
    purity: createEmptyPurity(provider),
    mismatches: [],
  }
}

export const verifySupplementTargetIp = (
  rawIp: unknown,
  expectedIp: string,
  provider: string,
): IpPurityMismatch | null => {
  const expectedNormalized = normalizeIpAddress(expectedIp) ?? expectedIp
  if (typeof rawIp !== 'string' || !rawIp.trim()) {
    return {
      provider,
      reason: 'missing_target_ip',
      expectedIp: expectedNormalized,
      receivedTarget: null,
    }
  }

  const parsedTarget = parseIpAddress(rawIp)
  if (!parsedTarget) {
    return {
      provider,
      reason: 'invalid_target_ip',
      expectedIp: expectedNormalized,
      receivedTarget: rawIp.trim(),
    }
  }

  if (!areSameIp(expectedNormalized, parsedTarget.normalized)) {
    return {
      provider,
      reason: 'ip_mismatch',
      expectedIp: expectedNormalized,
      receivedTarget: parsedTarget.normalized,
    }
  }

  return null
}

export const verifyRirCountryFromRipeStat = (
  data: unknown,
  targetIp: string,
): RirVerificationResult => {
  const expectedIp = normalizeIpAddress(targetIp) ?? targetIp
  if (!data || typeof data !== 'object') {
    return { countryCode: null, mismatch: null }
  }

  const outer = (data as Record<string, unknown>).data
  if (!outer || typeof outer !== 'object') {
    return { countryCode: null, mismatch: null }
  }

  const outerRecord = outer as Record<string, unknown>
  const outerResource = parseString(outerRecord.resource)
  const rirs = outerRecord.rirs
  if (!Array.isArray(rirs) || rirs.length === 0) {
    return { countryCode: null, mismatch: null }
  }

  let sawTargetResource = false
  let sawMatchingTarget = false
  let lastMismatchedResource: string | null = null

  for (const entry of rirs) {
    if (!entry || typeof entry !== 'object') continue
    const entryRecord = entry as Record<string, unknown>
    const resource = parseString(entryRecord.resource) || outerResource
    if (!resource) continue

    sawTargetResource = true
    if (!isIpCoveredByResource(expectedIp, resource)) {
      lastMismatchedResource = resource
      continue
    }

    sawMatchingTarget = true
    const code = normalizeIsoCountryCode(entryRecord.country)
    if (code) {
      return { countryCode: code, mismatch: null }
    }
  }

  if (!sawTargetResource) {
    return {
      countryCode: null,
      mismatch: {
        provider: 'RIPEstat',
        reason: 'rir_missing_target',
        expectedIp,
        receivedTarget: null,
      },
    }
  }

  if (!sawMatchingTarget) {
    return {
      countryCode: null,
      mismatch: {
        provider: 'RIPEstat',
        reason: 'rir_range_mismatch',
        expectedIp,
        receivedTarget: lastMismatchedResource,
      },
    }
  }

  return { countryCode: null, mismatch: null }
}

export const verifyRirCountryFromRdap = (
  data: unknown,
  targetIp: string,
): RirVerificationResult => {
  const expectedIp = normalizeIpAddress(targetIp) ?? targetIp
  if (!data || typeof data !== 'object') {
    return { countryCode: null, mismatch: null }
  }

  const record = data as Record<string, unknown>
  const startAddress = parseString(record.startAddress)
  const endAddress = parseString(record.endAddress)
  const cidrs = Array.isArray(record.cidr0_cidrs) ? record.cidr0_cidrs : []

  let hasVerifiableTarget = false
  let targetMatches = false
  let receivedTarget: string | null = null

  if (startAddress && endAddress) {
    hasVerifiableTarget = true
    receivedTarget = `${startAddress}-${endAddress}`
    if (isIpInRange(expectedIp, startAddress, endAddress)) {
      targetMatches = true
    }
  }

  if (!targetMatches && cidrs.length > 0) {
    for (const entry of cidrs) {
      if (!entry || typeof entry !== 'object') continue
      const cidrObj = entry as Record<string, unknown>
      const prefix = parseString(cidrObj.v4prefix ?? cidrObj.v6prefix)
      const length = parseOptionalNumber(cidrObj.length)
      if (!prefix || length === null) continue

      hasVerifiableTarget = true
      const cidrString = `${prefix}/${Math.trunc(length)}`
      receivedTarget ??= cidrString
      if (isIpCoveredByCidr(expectedIp, cidrString)) {
        targetMatches = true
        break
      }
    }
  }

  if (!hasVerifiableTarget) {
    return {
      countryCode: null,
      mismatch: {
        provider: 'RDAP',
        reason: 'rir_missing_target',
        expectedIp,
        receivedTarget: null,
      },
    }
  }

  if (!targetMatches) {
    return {
      countryCode: null,
      mismatch: {
        provider: 'RDAP',
        reason: 'rir_range_mismatch',
        expectedIp,
        receivedTarget,
      },
    }
  }

  return {
    countryCode: normalizeIsoCountryCode(record.country),
    mismatch: null,
  }
}

export const classifyRegistrationFromRir = (
  geoCountryCode: string | null | undefined,
  rirCountryCode: string | null | undefined,
  provider: 'RIPEstat' | 'RDAP',
): IpRegistrationObservation => {
  const geo = normalizeIsoCountryCode(geoCountryCode)
  const rir = normalizeIsoCountryCode(rirCountryCode)
  if (!geo || !rir) {
    return {
      status: 'unknown',
      provider: null,
      basis: 'unknown',
      rawValue: null,
      rirCountryCode: rir,
      geoCountryCode: geo,
    }
  }

  return {
    status: geo === rir ? 'native' : 'country_mismatch',
    provider,
    basis: 'local_inferred',
    rawValue: `geo=${geo}, rir=${rir}`,
    rirCountryCode: rir,
    geoCountryCode: geo,
  }
}

export const mergePurityInfo = (
  base: IpPurityInfo | undefined,
  supplement: Partial<
    Pick<IpPurityInfo, 'score' | 'networkType' | 'registration'>
  > & { fallbackProvider?: string },
): IpPurityInfo => {
  const current = base ?? createEmptyPurity(supplement.fallbackProvider ?? '')

  const score =
    current.score.riskScore !== null
      ? current.score
      : supplement.score && supplement.score.riskScore !== null
        ? supplement.score
        : current.score

  let networkType = current.networkType
  if (supplement.networkType && supplement.networkType.value !== 'unknown') {
    const currentConfirmed =
      current.networkType.value === 'residential' ||
      current.networkType.value === 'datacenter'
    const supplementConfirmed =
      supplement.networkType.value === 'residential' ||
      supplement.networkType.value === 'datacenter'
    if (
      current.networkType.value === 'unknown' ||
      (!currentConfirmed && supplementConfirmed)
    ) {
      networkType = supplement.networkType
    }
  }

  const registration =
    current.registration.status !== 'unknown'
      ? current.registration
      : supplement.registration && supplement.registration.status !== 'unknown'
        ? supplement.registration
        : current.registration

  return buildPurityInfo({
    score,
    networkType,
    registration,
    fallbackProvider:
      current.providerSummary || supplement.fallbackProvider || 'IPPure',
  })
}

export const mergeSameIpObservation = (
  primary: IpInfo,
  supplement: IpInfo,
): { merged: IpInfo; mismatch: IpPurityMismatch | null } => {
  const mismatch = verifySupplementTargetIp(
    supplement.ip,
    primary.normalizedIp,
    supplement.baseProvider,
  )
  if (mismatch) {
    return {
      merged: {
        ...primary,
        mismatches: [...primary.mismatches, mismatch],
      },
      mismatch,
    }
  }

  const mergedPurity = mergePurityInfo(primary.purity, {
    score: supplement.purity.score,
    networkType: supplement.purity.networkType,
    registration: supplement.purity.registration,
    fallbackProvider: primary.baseProvider,
  })

  return {
    merged: {
      ...primary,
      country_code: primary.country_code || supplement.country_code,
      country: primary.country || supplement.country,
      region: primary.region || supplement.region,
      city: primary.city || supplement.city,
      organization: primary.organization || supplement.organization,
      // Preserve valid 0 ASN and 0.00 coordinates via nullish coalescing.
      asn: primary.asn ?? supplement.asn,
      asn_organization: primary.asn_organization || supplement.asn_organization,
      longitude: primary.longitude ?? supplement.longitude,
      latitude: primary.latitude ?? supplement.latitude,
      timezone: primary.timezone || supplement.timezone,
      purity: mergedPurity,
      mismatches: [...primary.mismatches, ...supplement.mismatches],
    },
    mismatch: null,
  }
}
