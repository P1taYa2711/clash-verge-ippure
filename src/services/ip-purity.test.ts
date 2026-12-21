import { describe, expect, it } from 'vitest'

import { classifyFraudScore, parseIpPureResponse } from './ip-purity'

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
    expect(classifyFraudScore(16)).toEqual({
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
  })

  it('keeps missing purity booleans and score as null instead of fabricating values', () => {
    const parsed = parseIpPureResponse({
      ip: '1.1.1.1',
      country: 'Australia',
      countryCode: 'AU',
    })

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
