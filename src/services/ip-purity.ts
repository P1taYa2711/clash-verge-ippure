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
export const IPPURE_WEB_URL = 'https://ippure.com/'

export const classifyFraudScore = (
  rawScore: unknown,
): Pick<IpPurityInfo, 'fraudScore' | 'purityScore' | 'riskLevel'> => {
  if (typeof rawScore !== 'number' || !Number.isFinite(rawScore)) {
    return {
      fraudScore: null,
      purityScore: null,
      riskLevel: 'unknown',
    }
  }

  const fraudScore = Math.max(0, Math.min(100, Math.round(rawScore)))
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

const parseOptionalBoolean = (value: unknown): boolean | null =>
  typeof value === 'boolean' ? value : null

const parseNumberOrZero = (value: unknown): number => {
  const num = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(num) ? num : 0
}

const parseString = (value: unknown): string =>
  typeof value === 'string' ? value : ''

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

  const { fraudScore, purityScore, riskLevel } = classifyFraudScore(
    record.fraudScore,
  )
  const asOrg = parseString(record.asOrganization)

  return {
    ip,
    country_code: parseString(record.countryCode),
    country: parseString(record.country),
    region: parseString(record.region),
    city: parseString(record.city),
    organization: asOrg,
    asn: parseNumberOrZero(record.asn),
    asn_organization: asOrg,
    longitude: parseNumberOrZero(record.longitude),
    latitude: parseNumberOrZero(record.latitude),
    timezone: parseString(record.timezone),
    purity: {
      fraudScore,
      purityScore,
      riskLevel,
      isResidential: parseOptionalBoolean(record.isResidential),
      isBroadcast: parseOptionalBoolean(record.isBroadcast),
      provider: 'IPPure',
    },
  }
}
