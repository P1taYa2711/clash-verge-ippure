export type IpPurityLevel = 'pure' | 'low' | 'medium' | 'high' | 'unknown'

export interface IpPurityInfo {
  fraudScore: number | null
  purityScore: number | null
  riskLevel: IpPurityLevel
  isResidential: boolean | null
  isBroadcast: boolean | null
  provider: string
}

export interface IpInfo {
  ip: string
  country_code: string
  country: string
  region: string
  city: string
  organization: string
  asn: number
  asn_organization: string
  longitude: number
  latitude: number
  timezone: string
  purity?: IpPurityInfo
}

export const IPPURE_API_URL = 'https://my.ippure.com/v1/info'
export const IPQUERY_API_BASE = 'https://api.ipquery.io'
export const IP_API_BASE = 'http://ip-api.com/json'
export const IP_API_FIELDS =
  'status,country,countryCode,regionName,city,lat,lon,timezone,isp,org,as,mobile,proxy,hosting,query'
export const RIPESTAT_RIR_API_BASE = 'https://stat.ripe.net/data/rir/data.json'
export const RDAP_IP_API_BASE = 'https://rdap.org/ip'

const NON_COUNTRY_RIR_CODES = new Set(['EU', 'ZZ', 'AP', 'XX'])

export const isIpv6Address = (ip?: string | null): boolean =>
  Boolean(ip && ip.includes(':'))

export const hasCompletePurity = (purity?: IpPurityInfo): boolean =>
  purity != null &&
  purity.fraudScore != null &&
  purity.isResidential != null &&
  purity.isBroadcast != null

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

const parseNumberOrZero = (value: unknown): number => {
  const num = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(num) ? num : 0
}

const parseAsnNumber = (value: unknown): number => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.max(0, Math.trunc(value))
  }
  if (typeof value === 'string') {
    const match = /\b(?:AS)?(\d+)\b/i.exec(value.trim())
    if (match) {
      const parsed = Number.parseInt(match[1], 10)
      return Number.isFinite(parsed) ? parsed : 0
    }
  }
  return 0
}

const parseString = (value: unknown): string =>
  typeof value === 'string' ? value : ''

const normalizeIsoCountryCode = (value: unknown): string | null => {
  if (typeof value !== 'string') return null
  const normalized = value.trim().toUpperCase()
  if (!/^[A-Z]{2}$/.test(normalized)) return null
  if (NON_COUNTRY_RIR_CODES.has(normalized)) return null
  return normalized
}

export const parseIpPureResponse = (
  data: unknown,
): (IpInfo & { purity: IpPurityInfo }) | null => {
  if (!data || typeof data !== 'object') {
    return null
  }

  const record = data as Record<string, unknown>
  const ip = parseString(record.ip).trim()
  if (!ip) {
    return null
  }

  const rawScore =
    record.fraudScore ?? record.fraud_score ?? record.ippureCoefficient
  const { fraudScore, purityScore, riskLevel } = classifyFraudScore(rawScore)
  const asOrg = parseString(record.asOrganization ?? record.as_organization)

  let isResidential = parseOptionalBoolean(
    record.isResidential ?? record.is_residential,
  )
  if (isResidential === null) {
    const isDataCenter = parseOptionalBoolean(
      record.isDataCenter ?? record.isDatacenter ?? record.is_datacenter,
    )
    if (isDataCenter !== null) {
      isResidential = !isDataCenter
    }
  }

  const isBroadcast = parseOptionalBoolean(
    record.isBroadcast ?? record.is_broadcast,
  )

  return {
    ip,
    country_code: parseString(record.countryCode ?? record.country_code),
    country: parseString(record.country),
    region: parseString(record.region),
    city: parseString(record.city),
    organization: asOrg,
    asn: parseAsnNumber(record.asn),
    asn_organization: asOrg,
    longitude: parseNumberOrZero(record.longitude),
    latitude: parseNumberOrZero(record.latitude),
    timezone: parseString(record.timezone),
    purity: {
      fraudScore,
      purityScore,
      riskLevel,
      isResidential,
      isBroadcast,
      provider: 'IPPure',
    },
  }
}

export const parseIpQueryResponse = (
  data: unknown,
): (IpInfo & { purity: IpPurityInfo }) | null => {
  if (!data || typeof data !== 'object') {
    return null
  }

  const record = data as Record<string, unknown>
  const ip = parseString(record.ip).trim()
  if (!ip) {
    return null
  }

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

  const isDatacenter = parseOptionalBoolean(risk.is_datacenter)
  const isMobile = parseOptionalBoolean(risk.is_mobile)
  const isVpn = parseOptionalBoolean(risk.is_vpn)
  const isProxy = parseOptionalBoolean(risk.is_proxy)
  const isTor = parseOptionalBoolean(risk.is_tor)

  const isResidential =
    isDatacenter !== null ? !isDatacenter : isMobile === true ? true : null

  let effectiveScore = parseNumericScore(risk.risk_score)
  if (effectiveScore !== null) {
    // IPQuery documents that hosting/mobile alone add 0 points; keep its direct
    // score, while ensuring explicit Tor/proxy/VPN flags never look 0-risk.
    if (isTor === true && effectiveScore < 90) {
      effectiveScore = 95
    } else if ((isProxy === true || isVpn === true) && effectiveScore < 30) {
      effectiveScore = 45
    }
  } else if (
    isTor !== null ||
    isProxy !== null ||
    isVpn !== null ||
    isDatacenter !== null
  ) {
    if (isTor === true) {
      effectiveScore = 95
    } else if (isProxy === true && isDatacenter === true) {
      effectiveScore = 65
    } else if (isProxy === true || isVpn === true) {
      effectiveScore = 50
    } else if (isDatacenter === true) {
      effectiveScore = 30
    } else {
      effectiveScore = 5
    }
  }

  const { fraudScore, purityScore, riskLevel } =
    classifyFraudScore(effectiveScore)
  const orgName = parseString(isp.org) || parseString(isp.isp)
  const ispName = parseString(isp.isp) || orgName

  return {
    ip,
    country_code: parseString(location.country_code),
    country: parseString(location.country),
    region: parseString(location.state),
    city: parseString(location.city),
    organization: ispName,
    asn: parseAsnNumber(isp.asn),
    asn_organization: orgName,
    longitude: parseNumberOrZero(location.longitude),
    latitude: parseNumberOrZero(location.latitude),
    timezone: parseString(location.timezone),
    purity: {
      fraudScore,
      purityScore,
      riskLevel,
      isResidential,
      isBroadcast: null,
      provider: 'IPQuery',
    },
  }
}

export const parseIpApiResponse = (
  data: unknown,
): (IpInfo & { purity: IpPurityInfo }) | null => {
  if (!data || typeof data !== 'object') {
    return null
  }

  const record = data as Record<string, unknown>
  if (record.status !== 'success') {
    return null
  }

  const ip = parseString(record.query).trim()
  if (!ip) {
    return null
  }

  const hosting = parseOptionalBoolean(record.hosting)
  const proxy = parseOptionalBoolean(record.proxy)
  const mobile = parseOptionalBoolean(record.mobile)

  const isResidential =
    hosting !== null ? !hosting : mobile === true ? true : null

  let derivedScore: number | null = null
  if (hosting !== null || proxy !== null) {
    if (proxy === true && hosting === true) {
      derivedScore = 65
    } else if (proxy === true) {
      derivedScore = 55
    } else if (hosting === true) {
      derivedScore = 35
    } else {
      derivedScore = 10
    }
  }

  const { fraudScore, purityScore, riskLevel } =
    classifyFraudScore(derivedScore)
  const ispName = parseString(record.isp) || parseString(record.org)
  const orgName = parseString(record.org) || ispName

  return {
    ip,
    country_code: parseString(record.countryCode),
    country: parseString(record.country),
    region: parseString(record.regionName),
    city: parseString(record.city),
    organization: ispName,
    asn: parseAsnNumber(record.as),
    asn_organization: orgName,
    longitude: parseNumberOrZero(record.lon),
    latitude: parseNumberOrZero(record.lat),
    timezone: parseString(record.timezone),
    purity: {
      fraudScore,
      purityScore,
      riskLevel,
      isResidential,
      isBroadcast: null,
      provider: 'IP-API',
    },
  }
}

export const extractRirCountryFromRipeStat = (data: unknown): string | null => {
  if (!data || typeof data !== 'object') return null
  const outer = (data as Record<string, unknown>).data
  if (!outer || typeof outer !== 'object') return null
  const rirs = (outer as Record<string, unknown>).rirs
  if (!Array.isArray(rirs)) return null

  for (const entry of rirs) {
    if (!entry || typeof entry !== 'object') continue
    const code = normalizeIsoCountryCode(
      (entry as Record<string, unknown>).country,
    )
    if (code) return code
  }
  return null
}

export const extractRirCountryFromRdap = (data: unknown): string | null => {
  if (!data || typeof data !== 'object') return null
  return normalizeIsoCountryCode((data as Record<string, unknown>).country)
}

export const detectIsBroadcast = (
  geoCountryCode?: string | null,
  rirCountryCode?: string | null,
): boolean | null => {
  const geo = normalizeIsoCountryCode(geoCountryCode)
  const rir = normalizeIsoCountryCode(rirCountryCode)
  if (!geo || !rir) return null
  return geo !== rir
}

const joinProviders = (first: string, second?: string): string => {
  const parts = [first, second]
    .flatMap((value) => (value ? value.split('+') : []))
    .map((part) => part.trim())
    .filter(Boolean)
  return Array.from(new Set(parts)).join(' + ')
}

export const mergePurityInfo = (
  base: IpPurityInfo | undefined,
  supplement: Partial<IpPurityInfo> | undefined,
): IpPurityInfo | undefined => {
  if (!base && !supplement) return undefined

  const rawScore = base?.fraudScore ?? supplement?.fraudScore ?? null
  const scoreInfo = classifyFraudScore(rawScore)
  const isResidential = base?.isResidential ?? supplement?.isResidential ?? null
  const isBroadcast = base?.isBroadcast ?? supplement?.isBroadcast ?? null

  const hasAnySignal =
    scoreInfo.fraudScore !== null ||
    isResidential !== null ||
    isBroadcast !== null

  if (!hasAnySignal) {
    return base
  }

  const addedFromSupplement =
    (base?.fraudScore == null && supplement?.fraudScore != null) ||
    (base?.isResidential == null && supplement?.isResidential != null) ||
    (base?.isBroadcast == null && supplement?.isBroadcast != null)

  const baseHasSignal =
    base != null &&
    (base.fraudScore !== null ||
      base.isResidential !== null ||
      base.isBroadcast !== null)

  const provider = baseHasSignal
    ? addedFromSupplement
      ? joinProviders(base.provider, supplement?.provider)
      : base.provider
    : supplement?.provider || base?.provider || 'IPPure'

  return {
    ...scoreInfo,
    isResidential,
    isBroadcast,
    provider,
  }
}
