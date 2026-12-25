import { describe, expect, it } from 'vitest'

import {
  areSameIp,
  classifyFraudScore,
  classifyRegistrationFromRir,
  hasCompletePurity,
  isIpCoveredByCidr,
  isIpInRange,
  isIpv6Address,
  mergePurityInfo,
  mergeSameIpObservation,
  normalizeIpAddress,
  parseIpAddress,
  parseIpApiResponse,
  parseIpPureResponse,
  parseIpQueryResponse,
  verifyRirCountryFromRdap,
  verifyRirCountryFromRipeStat,
} from './ip-purity'

describe('IP validation, normalization, and range matching', () => {
  it('validates and normalizes IPv4 and IPv6 addresses per address family', () => {
    expect(parseIpAddress('192.0.2.1')).toMatchObject({
      family: 'ipv4',
      normalized: '192.0.2.1',
    })
    expect(normalizeIpAddress('2001:0db8:0000:0000:0000:0000:0000:0001')).toBe(
      '2001:db8::1',
    )
    expect(normalizeIpAddress('2001:DB8::1')).toBe('2001:db8::1')
    expect(normalizeIpAddress('0:0:0:0:0:0:0:1')).toBe('::1')
    expect(normalizeIpAddress('2001:db8:0:1:1:1:1:1')).toBe(
      '2001:db8:0:1:1:1:1:1',
    )

    expect(
      areSameIp('2001:db8::1', '2001:0db8:0000:0000:0000:0000:0000:0001'),
    ).toBe(true)
    expect(areSameIp('192.0.2.1', '192.0.2.2')).toBe(false)
    expect(parseIpAddress('192.0.2.999')).toBeNull()
    expect(parseIpAddress('01.2.3.4')).toBeNull()
    expect(parseIpAddress('2001:db8:::1')).toBeNull()
    expect(parseIpAddress('not-an-ip')).toBeNull()
  })

  it('checks IPv4 and IPv6 CIDR and range containment accurately', () => {
    expect(isIpCoveredByCidr('192.0.2.42', '192.0.2.0/24')).toBe(true)
    expect(isIpCoveredByCidr('192.0.3.1', '192.0.2.0/24')).toBe(false)
    expect(isIpCoveredByCidr('2001:db8::1', '2001:db8::/32')).toBe(true)
    expect(isIpCoveredByCidr('2001:db9::1', '2001:db8::/32')).toBe(false)
    expect(isIpCoveredByCidr('192.0.2.1', '2001:db8::/32')).toBe(false)

    expect(isIpInRange('192.0.2.50', '192.0.2.0', '192.0.2.255')).toBe(true)
    expect(isIpInRange('192.0.3.0', '192.0.2.0', '192.0.2.255')).toBe(false)
    expect(
      isIpInRange('2001:db8::10', '2001:db8::', '2001:db8:ffff::ffff'),
    ).toBe(true)
  })
})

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
  it('parses a complete IPPure payload with provenance and app-converted purity metadata', () => {
    const parsed = parseIpPureResponse(
      {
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
      },
      { observedAt: 1700000000000, checkId: 'check-1' },
    )

    expect(parsed).toMatchObject({
      ip: '136.121.31.66',
      normalizedIp: '136.121.31.66',
      family: 'ipv4',
      observedAt: 1700000000000,
      checkId: 'check-1',
      baseProvider: 'IPPure',
      country_code: 'NL',
      country: 'Netherlands',
      asn: 396178,
      longitude: 6.82639,
      latitude: 53.43,
      purity: {
        score: {
          riskScore: 35,
          convertedPurityScore: 65,
          purityConverted: true,
          riskLevel: 'low',
          provider: 'IPPure',
          basis: 'provider',
          rawValue: 35,
        },
        networkType: {
          value: 'datacenter',
          provider: 'IPPure',
          basis: 'provider',
        },
        registration: {
          status: 'native',
          provider: 'IPPure',
          basis: 'provider',
        },
        providerSummary: 'IPPure',
        fraudScore: 35,
        purityScore: 65,
        isResidential: false,
        isBroadcast: false,
      },
    })
    expect(hasCompletePurity(parsed?.purity)).toBe(true)
  })

  it('preserves valid 0 coordinates, 0 ASN, 0 risk score, and null for missing fields', () => {
    const parsed = parseIpPureResponse({
      ip: '203.0.113.10',
      asn: 0,
      latitude: 0,
      longitude: 0,
      fraudScore: 0,
      isResidential: false,
      isBroadcast: false,
    })

    expect(parsed?.asn).toBe(0)
    expect(parsed?.latitude).toBe(0)
    expect(parsed?.longitude).toBe(0)
    expect(parsed?.purity.score.riskScore).toBe(0)
    expect(parsed?.purity.score.convertedPurityScore).toBe(100)

    const missing = parseIpPureResponse({ ip: '203.0.113.11' })
    expect(missing?.asn).toBeNull()
    expect(missing?.latitude).toBeNull()
    expect(missing?.longitude).toBeNull()
    expect(missing?.purity.score.riskScore).toBeNull()
  })

  it('treats isDataCenter=false as non_datacenter rather than confirmed residential', () => {
    const parsed = parseIpPureResponse({
      ip: '203.0.113.12',
      isDataCenter: false,
    })

    expect(parsed?.purity.networkType).toMatchObject({
      value: 'non_datacenter',
      basis: 'local_inferred',
      provider: 'IPPure',
    })
    expect(parsed?.purity.isResidential).toBeNull()
    expect(hasCompletePurity(parsed?.purity)).toBe(false)
  })

  it('flags IPv6 payloads with missing purity fields as incomplete and rejects invalid IPs', () => {
    const parsed = parseIpPureResponse({
      ip: '2600:1900:4000::1',
      country: 'United States',
      countryCode: 'US',
    })

    expect(isIpv6Address(parsed?.ip)).toBe(true)
    expect(parsed?.family).toBe('ipv6')
    expect(hasCompletePurity(parsed?.purity)).toBe(false)
    expect(parseIpPureResponse(null)).toBeNull()
    expect(parseIpPureResponse({})).toBeNull()
    expect(parseIpPureResponse({ ip: 'not-an-ip' })).toBeNull()
  })
})

describe('parseIpQueryResponse and parseIpApiResponse', () => {
  it('uses explicit IPQuery risk_score and never fabricates score or residential status from is_datacenter=false', () => {
    const withScore = parseIpQueryResponse({
      ip: '34.88.10.20',
      isp: { asn: 'AS396982', org: 'Google Cloud', isp: 'Google Cloud' },
      location: {
        country: 'Finland',
        country_code: 'FI',
        latitude: 60.5693,
        longitude: 27.1878,
      },
      risk: {
        is_datacenter: true,
        risk_score: 20,
      },
    })

    expect(withScore?.purity.score).toMatchObject({
      riskScore: 20,
      convertedPurityScore: 80,
      purityConverted: true,
      riskLevel: 'low',
      provider: 'IPQuery',
      basis: 'provider',
    })
    expect(withScore?.purity.networkType.value).toBe('datacenter')

    const withoutScore = parseIpQueryResponse({
      ip: '34.88.10.21',
      risk: {
        is_datacenter: false,
        is_proxy: false,
        is_vpn: false,
        is_tor: false,
      },
    })

    expect(withoutScore?.purity.score.riskScore).toBeNull()
    expect(withoutScore?.purity.score.convertedPurityScore).toBeNull()
    expect(withoutScore?.purity.score.basis).toBe('unknown')
    expect(withoutScore?.purity.networkType.value).toBe('non_datacenter')
    expect(withoutScore?.purity.isResidential).toBeNull()
  })

  it('never fabricates a risk score or residential label from IP-API hosting=false', () => {
    const parsed = parseIpApiResponse({
      status: 'success',
      query: '70.50.10.1',
      country: 'Canada',
      countryCode: 'CA',
      lat: 43.65,
      lon: -79.38,
      as: 'AS577 Bell Canada',
      mobile: false,
      proxy: false,
      hosting: false,
    })

    expect(parsed?.asn).toBe(577)
    expect(parsed?.purity.score.riskScore).toBeNull()
    expect(parsed?.purity.score.convertedPurityScore).toBeNull()
    expect(parsed?.purity.score.basis).toBe('unknown')
    expect(parsed?.purity.networkType.value).toBe('non_datacenter')
    expect(parsed?.purity.isResidential).toBeNull()
  })
})

describe('RIR verification and same-IP guarded merging', () => {
  it('verifies RIPEstat and RDAP coverage against the queried IP', () => {
    expect(
      verifyRirCountryFromRipeStat(
        {
          data: {
            resource: '192.0.2.1',
            rirs: [{ rir: 'ARIN', resource: '192.0.2.0/24', country: 'US' }],
          },
        },
        '192.0.2.1',
      ),
    ).toEqual({ countryCode: 'US', mismatch: null })

    expect(
      verifyRirCountryFromRipeStat(
        {
          data: {
            resource: '198.51.100.0/24',
            rirs: [{ rir: 'ARIN', resource: '198.51.100.0/24', country: 'US' }],
          },
        },
        '192.0.2.1',
      ).mismatch,
    ).toMatchObject({
      provider: 'RIPEstat',
      reason: 'rir_range_mismatch',
    })

    expect(
      verifyRirCountryFromRipeStat(
        { data: { rirs: [{ rir: 'ARIN', country: 'US' }] } },
        '192.0.2.1',
      ).mismatch,
    ).toMatchObject({
      provider: 'RIPEstat',
      reason: 'rir_missing_target',
    })

    expect(
      verifyRirCountryFromRdap(
        {
          startAddress: '192.0.2.0',
          endAddress: '192.0.2.255',
          country: 'jp',
        },
        '192.0.2.55',
      ),
    ).toEqual({ countryCode: 'JP', mismatch: null })

    expect(
      verifyRirCountryFromRdap(
        {
          startAddress: '198.51.100.0',
          endAddress: '198.51.100.255',
          country: 'US',
        },
        '192.0.2.55',
      ).mismatch,
    ).toMatchObject({
      provider: 'RDAP',
      reason: 'rir_range_mismatch',
    })
  })

  it('labels RIR vs geo country difference as country_mismatch instead of broadcast', () => {
    const mismatch = classifyRegistrationFromRir('JP', 'US', 'RIPEstat')
    expect(mismatch).toEqual({
      status: 'country_mismatch',
      provider: 'RIPEstat',
      basis: 'local_inferred',
      rawValue: 'geo=JP, rir=US',
      rirCountryCode: 'US',
      geoCountryCode: 'JP',
    })

    const native = classifyRegistrationFromRir('JP', 'JP', 'RDAP')
    expect(native.status).toBe('native')
    expect(native.basis).toBe('local_inferred')
  })

  it('refuses to merge observations with different IPs and preserves zero values when same IP matches', () => {
    const primary = parseIpPureResponse({
      ip: '192.0.2.1',
      countryCode: 'JP',
      latitude: 0,
      longitude: 0,
      asn: 0,
    })!
    const differentIp = parseIpQueryResponse({
      ip: '192.0.2.2',
      isp: { asn: 'AS999' },
      location: { latitude: 35, longitude: 139 },
      risk: { risk_score: 0, is_datacenter: true },
    })!

    const rejected = mergeSameIpObservation(primary, differentIp)
    expect(rejected.mismatch).toMatchObject({
      provider: 'IPQuery',
      reason: 'ip_mismatch',
      expectedIp: '192.0.2.1',
      receivedTarget: '192.0.2.2',
    })
    expect(rejected.merged.purity.score.riskScore).toBeNull()
    expect(rejected.merged.asn).toBe(0)

    const sameIp = parseIpQueryResponse({
      ip: '192.0.2.1',
      isp: { asn: 'AS999' },
      location: { latitude: 35, longitude: 139 },
      risk: { risk_score: 18, is_datacenter: true },
    })!
    const accepted = mergeSameIpObservation(primary, sameIp)
    expect(accepted.mismatch).toBeNull()
    expect(accepted.merged.purity.score.riskScore).toBe(18)
    expect(accepted.merged.purity.providerSummary).toBe('IPQuery')
    // Valid 0 values on primary must not be clobbered by fallback values.
    expect(accepted.merged.asn).toBe(0)
    expect(accepted.merged.latitude).toBe(0)
    expect(accepted.merged.longitude).toBe(0)

    const withRir = mergePurityInfo(accepted.merged.purity, {
      registration: classifyRegistrationFromRir('JP', 'US', 'RIPEstat'),
    })
    expect(withRir.providerSummary).toBe('IPQuery + RIPEstat')
    expect(withRir.registration.status).toBe('country_mismatch')
    expect(withRir.isBroadcast).toBeNull()
  })
})
