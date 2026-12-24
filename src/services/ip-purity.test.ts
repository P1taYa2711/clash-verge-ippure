import { describe, expect, it } from 'vitest'

import {
  classifyFraudScore,
  detectIsBroadcast,
  extractRirCountryFromRdap,
  extractRirCountryFromRipeStat,
  hasCompletePurity,
  isIpv6Address,
  mergePurityInfo,
  parseIpApiResponse,
  parseIpPureResponse,
  parseIpQueryResponse,
} from './ip-purity'

describe('classifyFraudScore', () => {
  it('classifies pure, low, medium, and high risk ranges accurately', () => {
    expect(classifyFraudScore(0)).toEqual({
      fraudScore: 0,
      purityScore: 100,
      riskLevel: 'pure',
    })
    expect(classifyFraudScore(15)).toEqual({
      fraudScore: 15,
      purityScore: 85,
      riskLevel: 'pure',
    })
    expect(classifyFraudScore('16')).toEqual({
      fraudScore: 16,
      purityScore: 84,
      riskLevel: 'low',
    })
    expect(classifyFraudScore(40)).toEqual({
      fraudScore: 40,
      purityScore: 60,
      riskLevel: 'low',
    })
    expect(classifyFraudScore(41)).toEqual({
      fraudScore: 41,
      purityScore: 59,
      riskLevel: 'medium',
    })
    expect(classifyFraudScore(70)).toEqual({
      fraudScore: 70,
      purityScore: 30,
      riskLevel: 'medium',
    })
    expect(classifyFraudScore(71)).toEqual({
      fraudScore: 71,
      purityScore: 29,
      riskLevel: 'high',
    })
    expect(classifyFraudScore(100)).toEqual({
      fraudScore: 100,
      purityScore: 0,
      riskLevel: 'high',
    })
  })

  it('clamps out-of-range numeric scores and preserves missing scores as unknown', () => {
    expect(classifyFraudScore(-10)).toEqual({
      fraudScore: 0,
      purityScore: 100,
      riskLevel: 'pure',
    })
    expect(classifyFraudScore(140)).toEqual({
      fraudScore: 100,
      purityScore: 0,
      riskLevel: 'high',
    })
    expect(classifyFraudScore(null)).toEqual({
      fraudScore: null,
      purityScore: null,
      riskLevel: 'unknown',
    })
    expect(classifyFraudScore(undefined)).toEqual({
      fraudScore: null,
      purityScore: null,
      riskLevel: 'unknown',
    })
    expect(classifyFraudScore('')).toEqual({
      fraudScore: null,
      purityScore: null,
      riskLevel: 'unknown',
    })
    expect(classifyFraudScore(Number.NaN)).toEqual({
      fraudScore: null,
      purityScore: null,
      riskLevel: 'unknown',
    })
  })
})

describe('parseIpPureResponse', () => {
  it('parses a complete IPPure API payload', () => {
    const parsed = parseIpPureResponse({
      ip: '136.121.31.66',
      asn: 396178,
      asOrganization: 'Google LLC',
      country: 'Netherlands',
      countryCode: 'NL',
      region: 'Groningen',
      city: 'Oudeschip',
      timezone: 'Europe/Amsterdam',
      longitude: '6.82639',
      latitude: '53.43',
      fraudScore: 35,
      isResidential: false,
      isBroadcast: false,
    })

    expect(parsed).toEqual({
      ip: '136.121.31.66',
      country_code: 'NL',
      country: 'Netherlands',
      region: 'Groningen',
      city: 'Oudeschip',
      organization: 'Google LLC',
      asn: 396178,
      asn_organization: 'Google LLC',
      longitude: 6.82639,
      latitude: 53.43,
      timezone: 'Europe/Amsterdam',
      purity: {
        fraudScore: 35,
        purityScore: 65,
        riskLevel: 'low',
        isResidential: false,
        isBroadcast: false,
        provider: 'IPPure',
      },
    })
    expect(hasCompletePurity(parsed?.purity)).toBe(true)
  })

  it('supports alternate field names and string-encoded booleans/scores', () => {
    const parsed = parseIpPureResponse({
      ip: '203.0.113.10',
      asn: 'AS15169',
      as_organization: 'Google LLC',
      country: 'United States',
      country_code: 'US',
      ippureCoefficient: '12',
      isDataCenter: true,
      is_broadcast: 'false',
    })

    expect(parsed?.asn).toBe(15169)
    expect(parsed?.purity).toEqual({
      fraudScore: 12,
      purityScore: 88,
      riskLevel: 'pure',
      isResidential: false,
      isBroadcast: false,
      provider: 'IPPure',
    })
  })

  it('flags IPv6 payloads with missing purity fields as incomplete', () => {
    const parsed = parseIpPureResponse({
      ip: '2600:1900:4000::1',
      country: 'United States',
      countryCode: 'US',
    })

    expect(isIpv6Address(parsed?.ip)).toBe(true)
    expect(hasCompletePurity(parsed?.purity)).toBe(false)
    expect(parsed?.purity).toEqual({
      fraudScore: null,
      purityScore: null,
      riskLevel: 'unknown',
      isResidential: null,
      isBroadcast: null,
      provider: 'IPPure',
    })
  })

  it('returns null on invalid or ip-less payloads', () => {
    expect(parseIpPureResponse(null)).toBeNull()
    expect(parseIpPureResponse({})).toBeNull()
    expect(parseIpPureResponse({ ip: '   ' })).toBeNull()
  })
})

describe('parseIpQueryResponse and parseIpApiResponse', () => {
  it('parses IPQuery response with risk score and datacenter classification', () => {
    const parsed = parseIpQueryResponse({
      ip: '34.88.10.20',
      isp: {
        asn: 'AS396982',
        org: 'Google Cloud',
        isp: 'Google Cloud',
      },
      location: {
        country: 'Finland',
        country_code: 'FI',
        state: 'South Karelia',
        city: 'Hamina',
        latitude: 60.5693,
        longitude: 27.1878,
        timezone: 'Europe/Helsinki',
      },
      risk: {
        is_mobile: false,
        is_vpn: false,
        is_tor: false,
        is_proxy: false,
        is_datacenter: true,
        risk_score: 20,
      },
    })

    expect(parsed).toEqual({
      ip: '34.88.10.20',
      country_code: 'FI',
      country: 'Finland',
      region: 'South Karelia',
      city: 'Hamina',
      organization: 'Google Cloud',
      asn: 396982,
      asn_organization: 'Google Cloud',
      longitude: 27.1878,
      latitude: 60.5693,
      timezone: 'Europe/Helsinki',
      purity: {
        fraudScore: 20,
        purityScore: 80,
        riskLevel: 'low',
        isResidential: false,
        isBroadcast: null,
        provider: 'IPQuery',
      },
    })
  })

  it('parses IP-API response with hosting/proxy flags', () => {
    const parsed = parseIpApiResponse({
      status: 'success',
      query: '70.50.10.1',
      country: 'Canada',
      countryCode: 'CA',
      regionName: 'Ontario',
      city: 'Toronto',
      lat: 43.65,
      lon: -79.38,
      timezone: 'America/Toronto',
      isp: 'Bell Canada',
      org: 'Bell Canada',
      as: 'AS577 Bell Canada',
      mobile: false,
      proxy: false,
      hosting: false,
    })

    expect(parsed?.asn).toBe(577)
    expect(parsed?.purity).toEqual({
      fraudScore: 10,
      purityScore: 90,
      riskLevel: 'pure',
      isResidential: true,
      isBroadcast: null,
      provider: 'IP-API',
    })
  })
})

describe('RIR native vs broadcast detection and purity merging', () => {
  it('extracts RIR registration country from RIPEstat and RDAP payloads', () => {
    expect(
      extractRirCountryFromRipeStat({
        data: { rirs: [{ rir: 'ARIN', country: 'US' }] },
      }),
    ).toBe('US')
    expect(
      extractRirCountryFromRipeStat({
        data: { rirs: [{ rir: 'RIPE', country: 'EU' }] },
      }),
    ).toBeNull()
    expect(extractRirCountryFromRdap({ country: 'jp' })).toBe('JP')
    expect(extractRirCountryFromRdap({ country: 'ZZ' })).toBeNull()
  })

  it('distinguishes native IP vs broadcast IP from geo and RIR countries', () => {
    expect(detectIsBroadcast('JP', 'JP')).toBe(false)
    expect(detectIsBroadcast('JP', 'US')).toBe(true)
    expect(detectIsBroadcast('JP', null)).toBeNull()
    expect(detectIsBroadcast('EU', 'DE')).toBeNull()
  })

  it('fills only missing purity fields without overwriting primary IPPure data', () => {
    const partialIpPure = {
      fraudScore: null,
      purityScore: null,
      riskLevel: 'unknown' as const,
      isResidential: true,
      isBroadcast: null,
      provider: 'IPPure',
    }

    const withQuery = mergePurityInfo(partialIpPure, {
      fraudScore: 18,
      isResidential: false,
      provider: 'IPQuery',
    })
    expect(withQuery).toEqual({
      fraudScore: 18,
      purityScore: 82,
      riskLevel: 'low',
      isResidential: true,
      isBroadcast: null,
      provider: 'IPPure + IPQuery',
    })

    const complete = mergePurityInfo(withQuery, {
      isBroadcast: false,
      provider: 'RIR',
    })
    expect(complete).toEqual({
      fraudScore: 18,
      purityScore: 82,
      riskLevel: 'low',
      isResidential: true,
      isBroadcast: false,
      provider: 'IPPure + IPQuery + RIR',
    })
    expect(hasCompletePurity(complete)).toBe(true)
  })
})
