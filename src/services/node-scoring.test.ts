import { describe, expect, it } from 'vitest'

import type { ProxyViewV1 } from '@/types/proxy-view'

import {
  SAMPLE_EXIT_UNCONFIRMED,
  SAMPLE_IPV6_ONLY_EXIT,
  SAMPLE_PARTIAL_UNCONFIRMED,
  SAMPLE_SUCCESS_84,
  SAMPLE_UNATTRIBUTED,
} from './diagnostic-samples'
import {
  buildTargetSetKey,
  DEFAULT_FUNCTIONAL_TARGET_IDS,
  DEFAULT_LATENCY_TEST_URL,
  DIAGNOSTIC_COMPARABLE_WINDOW_MS,
  type NodeScoreBaseline,
} from './diagnostic-types'
import { deriveIpCheckContext } from './ip-check-controller'
import { createEmptyPurity, parseIpPureResponse } from './ip-purity'
import { buildNodeIdentityMap, resolveNodeIdentity } from './node-identity'
import {
  compareScoredNodes,
  computeLatencyScore,
  computeNodeQualityScore,
  isScoreComparableWith,
} from './node-scoring'

const makeProxyViewForIdentity = (
  records: Record<string, Record<string, unknown>>,
  groups: Record<string, unknown>[],
  globalNow = 'Proxy',
): ProxyViewV1 =>
  ({
    version: 1,
    direct: null,
    global: {
      name: 'GLOBAL',
      type: 'Selector',
      now: globalNow,
      hidden: false,
      members: groups.map((group) => ({
        kind: 'group',
        name: String(group.name),
      })),
    },
    groups,
    records,
    standalone: Object.keys(records),
  }) as unknown as ProxyViewV1

const makeSingleNodeView = (
  nodeName: string,
  options: {
    groupType?: string
    recordId?: string
    providerName?: string
    nodeId?: string
  } = {},
): ProxyViewV1 => {
  const recordId = options.recordId ?? `rec:${nodeName}`
  const groupType = options.groupType ?? 'Selector'
  return makeProxyViewForIdentity(
    {
      [recordId]: {
        recordId,
        id: options.nodeId,
        name: nodeName,
        type: 'vmess',
        udp: true,
        xudp: false,
        tfo: false,
        mptcp: false,
        smux: false,
        history: [],
        source: options.providerName
          ? {
              kind: 'provider',
              providerName: options.providerName,
              proxyName: nodeName,
            }
          : { kind: 'core', proxyName: nodeName },
      },
    },
    [
      {
        name: 'Proxy',
        type: groupType,
        now: nodeName,
        hidden: false,
        members: [{ kind: 'node', name: nodeName, recordId }],
      },
    ],
  )
}

describe('computeNodeQualityScore (D-01)', () => {
  it('computes the exact canonical SAMPLE_SUCCESS_84 score (L=90, P=90, S=75 => 84)', () => {
    const score = computeNodeQualityScore({
      family: 'ipv4',
      attribution: SAMPLE_SUCCESS_84.attribution,
      ipObservations: SAMPLE_SUCCESS_84.ipObservations,
      serviceResults: SAMPLE_SUCCESS_84.serviceResults,
      selectedFunctionalTargetIds:
        SAMPLE_SUCCESS_84.selectedFunctionalTargetIds,
      delaySamples: SAMPLE_SUCCESS_84.delaySamples,
      delayTestUrl: SAMPLE_SUCCESS_84.delayTestUrl,
      nowMs: SAMPLE_SUCCESS_84.nowMs,
    })

    expect(score.latencyScore).toBe(90)
    expect(score.medianDelayMs).toBe(95)
    expect(score.delaySampleCount).toBe(3)
    expect(score.purityScore).toBe(90)
    expect(score.serviceScore).toBe(75)
    expect(score.availableCount).toBe(3)
    expect(score.restrictedCount).toBe(1)
    expect(score.unconfirmedCount).toBe(0)
    expect(score.total).toBe(84)
    expect(score.missingReasons).toEqual([])
    expect(score.expired).toBe(false)
    expect(score.attributable).toBe(true)
  })

  it('keeps total null for SAMPLE_PARTIAL_UNCONFIRMED when any service times out', () => {
    const score = computeNodeQualityScore({
      family: 'ipv4',
      attribution: SAMPLE_PARTIAL_UNCONFIRMED.attribution,
      ipObservations: SAMPLE_PARTIAL_UNCONFIRMED.ipObservations,
      serviceResults: SAMPLE_PARTIAL_UNCONFIRMED.serviceResults,
      selectedFunctionalTargetIds:
        SAMPLE_PARTIAL_UNCONFIRMED.selectedFunctionalTargetIds,
      delaySamples: SAMPLE_PARTIAL_UNCONFIRMED.delaySamples,
      delayTestUrl: SAMPLE_PARTIAL_UNCONFIRMED.delayTestUrl,
      nowMs: SAMPLE_PARTIAL_UNCONFIRMED.nowMs,
    })

    expect(score.availableCount).toBe(3)
    expect(score.unconfirmedCount).toBe(1)
    expect(score.serviceScore).toBeNull()
    expect(score.total).toBeNull()
    expect(score.missingReasons).toContain('unconfirmed_services')
  })

  it('returns null total for empty target set and fewer than 3 latency samples', () => {
    const emptyTargetsScore = computeNodeQualityScore({
      family: 'ipv4',
      attribution: SAMPLE_SUCCESS_84.attribution,
      ipObservations: SAMPLE_SUCCESS_84.ipObservations,
      serviceResults: SAMPLE_SUCCESS_84.serviceResults,
      selectedFunctionalTargetIds: [],
      delaySamples: SAMPLE_SUCCESS_84.delaySamples,
      delayTestUrl: DEFAULT_LATENCY_TEST_URL,
      nowMs: SAMPLE_SUCCESS_84.nowMs,
    })
    expect(emptyTargetsScore.total).toBeNull()
    expect(emptyTargetsScore.missingReasons).toContain('empty_target_set')

    const fewDelaysScore = computeNodeQualityScore({
      family: 'ipv4',
      attribution: SAMPLE_SUCCESS_84.attribution,
      ipObservations: SAMPLE_SUCCESS_84.ipObservations,
      serviceResults: SAMPLE_SUCCESS_84.serviceResults,
      selectedFunctionalTargetIds: DEFAULT_FUNCTIONAL_TARGET_IDS,
      delaySamples: SAMPLE_SUCCESS_84.delaySamples.slice(0, 2),
      delayTestUrl: DEFAULT_LATENCY_TEST_URL,
      nowMs: SAMPLE_SUCCESS_84.nowMs,
    })
    expect(fewDelaysScore.total).toBeNull()
    expect(fewDelaysScore.latencyScore).toBeNull()
    expect(fewDelaysScore.missingReasons).toContain('missing_latency_samples')

    const wrongUrlLatency = computeLatencyScore(
      SAMPLE_SUCCESS_84.delaySamples.map((sample) => ({
        ...sample,
        testUrl: 'https://other.example/204',
      })),
      DEFAULT_LATENCY_TEST_URL,
      SAMPLE_SUCCESS_84.nowMs,
    )
    expect(wrongUrlLatency.score).toBeNull()
    expect(wrongUrlLatency.validSampleCount).toBe(0)
  })

  it('marks scores expired beyond the 15-minute comparability window', () => {
    const expiredNow =
      SAMPLE_SUCCESS_84.nowMs + DIAGNOSTIC_COMPARABLE_WINDOW_MS + 1
    const score = computeNodeQualityScore({
      family: 'ipv4',
      attribution: SAMPLE_SUCCESS_84.attribution,
      ipObservations: SAMPLE_SUCCESS_84.ipObservations,
      serviceResults: SAMPLE_SUCCESS_84.serviceResults,
      selectedFunctionalTargetIds: DEFAULT_FUNCTIONAL_TARGET_IDS,
      delaySamples: SAMPLE_SUCCESS_84.delaySamples,
      delayTestUrl: DEFAULT_LATENCY_TEST_URL,
      nowMs: expiredNow,
    })

    expect(score.expired).toBe(true)
    expect(score.total).toBeNull()
    expect(score.missingReasons).toContain('expired')
    expect(score.missingReasons).toContain('missing_latency_samples')
    expect(score.missingReasons).toContain('unconfirmed_services')
  })

  it('rejects missing score source and incomparable baselines (provider/scale/targetSet/delayUrl)', () => {
    const sourcelessObs = {
      ...SAMPLE_SUCCESS_84.ipObservations[0],
      purity: {
        ...createEmptyPurity(''),
        score: {
          ...createEmptyPurity('').score,
          provider: null,
          basis: 'unknown' as const,
          convertedPurityScore: 80,
          scale: null,
        },
      },
    }
    const sourcelessScore = computeNodeQualityScore({
      family: 'ipv4',
      attribution: SAMPLE_SUCCESS_84.attribution,
      ipObservations: [sourcelessObs],
      serviceResults: SAMPLE_SUCCESS_84.serviceResults,
      selectedFunctionalTargetIds: DEFAULT_FUNCTIONAL_TARGET_IDS,
      delaySamples: SAMPLE_SUCCESS_84.delaySamples,
      delayTestUrl: DEFAULT_LATENCY_TEST_URL,
      nowMs: SAMPLE_SUCCESS_84.nowMs,
    })
    expect(sourcelessScore.total).toBeNull()
    expect(sourcelessScore.missingReasons).toContain('missing_score_source')

    const otherProviderBaseline: NodeScoreBaseline = {
      family: 'ipv4',
      targetSetKey: buildTargetSetKey(DEFAULT_FUNCTIONAL_TARGET_IDS),
      selectedFunctionalTargetIds: DEFAULT_FUNCTIONAL_TARGET_IDS,
      delayTestUrl: DEFAULT_LATENCY_TEST_URL,
      scoreProvider: 'IPQuery',
      scoreScale: '0-100-risk',
    }
    const otherScaleBaseline: NodeScoreBaseline = {
      ...otherProviderBaseline,
      scoreProvider: SAMPLE_SUCCESS_84.ipObservations[0].purity.score.provider,
      scoreScale: '0-10-risk',
    }
    const mismatchedTargetBaseline: NodeScoreBaseline = {
      ...otherProviderBaseline,
      scoreProvider: SAMPLE_SUCCESS_84.ipObservations[0].purity.score.provider,
      scoreScale: SAMPLE_SUCCESS_84.ipObservations[0].purity.score.scale,
      targetSetKey: 'builtin:gemini',
    }
    const mismatchedUrlBaseline: NodeScoreBaseline = {
      ...otherProviderBaseline,
      scoreProvider: SAMPLE_SUCCESS_84.ipObservations[0].purity.score.provider,
      scoreScale: SAMPLE_SUCCESS_84.ipObservations[0].purity.score.scale,
      delayTestUrl: 'https://different.example/generate_204',
    }

    for (const baseline of [
      otherProviderBaseline,
      otherScaleBaseline,
      mismatchedTargetBaseline,
      mismatchedUrlBaseline,
    ]) {
      const score = computeNodeQualityScore({
        family: 'ipv4',
        attribution: SAMPLE_SUCCESS_84.attribution,
        ipObservations: SAMPLE_SUCCESS_84.ipObservations,
        serviceResults: SAMPLE_SUCCESS_84.serviceResults,
        selectedFunctionalTargetIds: DEFAULT_FUNCTIONAL_TARGET_IDS,
        delaySamples: SAMPLE_SUCCESS_84.delaySamples,
        delayTestUrl: DEFAULT_LATENCY_TEST_URL,
        expectedBaseline: baseline,
        nowMs: SAMPLE_SUCCESS_84.nowMs,
      })
      expect(score.total).toBeNull()
      expect(score.missingReasons).toContain('incomparable_baseline')
      expect(isScoreComparableWith(score, baseline)).toBe(false)
    }
  })

  it('keeps IPv4 and IPv6 strictly isolated so IPv6 never borrows IPv4 scores', () => {
    const ipv4Score = computeNodeQualityScore({
      family: 'ipv4',
      attribution: SAMPLE_SUCCESS_84.attribution,
      ipObservations: SAMPLE_SUCCESS_84.ipObservations,
      serviceResults: SAMPLE_SUCCESS_84.serviceResults,
      selectedFunctionalTargetIds: DEFAULT_FUNCTIONAL_TARGET_IDS,
      delaySamples: SAMPLE_SUCCESS_84.delaySamples,
      delayTestUrl: DEFAULT_LATENCY_TEST_URL,
      nowMs: SAMPLE_SUCCESS_84.nowMs,
    })
    const ipv6Score = computeNodeQualityScore({
      family: 'ipv6',
      attribution: SAMPLE_SUCCESS_84.attribution,
      ipObservations: SAMPLE_SUCCESS_84.ipObservations,
      serviceResults: SAMPLE_SUCCESS_84.serviceResults,
      selectedFunctionalTargetIds: DEFAULT_FUNCTIONAL_TARGET_IDS,
      delaySamples: SAMPLE_SUCCESS_84.delaySamples,
      delayTestUrl: DEFAULT_LATENCY_TEST_URL,
      nowMs: SAMPLE_SUCCESS_84.nowMs,
    })

    expect(ipv4Score.total).toBe(84)
    expect(ipv4Score.exitUnconfirmedCount).toBe(0)
    expect(ipv6Score.total).toBeNull()
    expect(ipv6Score.purityScore).toBeNull()
    expect(ipv6Score.missingReasons).toContain('missing_purity_score')
  })

  it('prevents IPv6-only confirmed services from scoring IPv4 and blocks unconfirmed or mismatched exits (§3.2)', () => {
    const v4OnIpv6Sample = computeNodeQualityScore({
      family: 'ipv4',
      attribution: SAMPLE_IPV6_ONLY_EXIT.attribution,
      ipObservations: SAMPLE_IPV6_ONLY_EXIT.ipObservations,
      serviceResults: SAMPLE_IPV6_ONLY_EXIT.serviceResults,
      selectedFunctionalTargetIds:
        SAMPLE_IPV6_ONLY_EXIT.selectedFunctionalTargetIds,
      delaySamples: SAMPLE_IPV6_ONLY_EXIT.delaySamples,
      delayTestUrl: SAMPLE_IPV6_ONLY_EXIT.delayTestUrl,
      nowMs: SAMPLE_IPV6_ONLY_EXIT.nowMs,
    })
    const v6OnIpv6Sample = computeNodeQualityScore({
      family: 'ipv6',
      attribution: SAMPLE_IPV6_ONLY_EXIT.attribution,
      ipObservations: SAMPLE_IPV6_ONLY_EXIT.ipObservations,
      serviceResults: SAMPLE_IPV6_ONLY_EXIT.serviceResults,
      selectedFunctionalTargetIds:
        SAMPLE_IPV6_ONLY_EXIT.selectedFunctionalTargetIds,
      delaySamples: SAMPLE_IPV6_ONLY_EXIT.delaySamples,
      delayTestUrl: SAMPLE_IPV6_ONLY_EXIT.delayTestUrl,
      nowMs: SAMPLE_IPV6_ONLY_EXIT.nowMs,
    })

    // IPv4 purity 95 must NOT gain service credit from IPv6-only proofs.
    expect(v4OnIpv6Sample.purityScore).toBe(95)
    expect(v4OnIpv6Sample.availableCount).toBe(0)
    expect(v4OnIpv6Sample.exitUnconfirmedCount).toBe(4)
    expect(v4OnIpv6Sample.serviceScore).toBeNull()
    expect(v4OnIpv6Sample.total).toBeNull()
    expect(v4OnIpv6Sample.missingReasons).toContain('service_exit_unconfirmed')

    // IPv6 purity 60 + L=90 + S=75 => round(27 + 18 + 30) = 75.
    expect(v6OnIpv6Sample.purityScore).toBe(60)
    expect(v6OnIpv6Sample.exitUnconfirmedCount).toBe(0)
    expect(v6OnIpv6Sample.total).toBe(75)

    // Unconfirmed exit (e.g., loopback proxy only) must stay null for composite score.
    const unconfirmedExitScore = computeNodeQualityScore({
      family: 'ipv4',
      attribution: SAMPLE_EXIT_UNCONFIRMED.attribution,
      ipObservations: SAMPLE_EXIT_UNCONFIRMED.ipObservations,
      serviceResults: SAMPLE_EXIT_UNCONFIRMED.serviceResults,
      selectedFunctionalTargetIds:
        SAMPLE_EXIT_UNCONFIRMED.selectedFunctionalTargetIds,
      delaySamples: SAMPLE_EXIT_UNCONFIRMED.delaySamples,
      delayTestUrl: SAMPLE_EXIT_UNCONFIRMED.delayTestUrl,
      nowMs: SAMPLE_EXIT_UNCONFIRMED.nowMs,
    })
    expect(unconfirmedExitScore.total).toBeNull()
    expect(unconfirmedExitScore.exitUnconfirmedCount).toBe(4)
    expect(unconfirmedExitScore.missingReasons).toContain(
      'service_exit_unconfirmed',
    )

    // Echoed IP mismatch against family observation must fail closed.
    const mismatchedIpServices = {
      ...SAMPLE_SUCCESS_84.serviceResults,
      'builtin:gemini': {
        ...SAMPLE_SUCCESS_84.serviceResults['builtin:gemini'],
        exitEvidence: {
          status: 'confirmed' as const,
          family: 'ipv4' as const,
          observedExitIp: '198.51.100.77',
          basis: 'target_echoed_ip' as const,
        },
      },
    }
    const mismatchedExitScore = computeNodeQualityScore({
      family: 'ipv4',
      attribution: SAMPLE_SUCCESS_84.attribution,
      ipObservations: SAMPLE_SUCCESS_84.ipObservations,
      serviceResults: mismatchedIpServices,
      selectedFunctionalTargetIds: DEFAULT_FUNCTIONAL_TARGET_IDS,
      delaySamples: SAMPLE_SUCCESS_84.delaySamples,
      delayTestUrl: DEFAULT_LATENCY_TEST_URL,
      nowMs: SAMPLE_SUCCESS_84.nowMs,
    })
    expect(mismatchedExitScore.total).toBeNull()
    expect(mismatchedExitScore.exitUnconfirmedCount).toBe(1)
    expect(mismatchedExitScore.missingReasons).toContain(
      'service_exit_unconfirmed',
    )
  })

  it('sorts valid scores descending, preserves ties, and pushes invalid/expired/untested items last', () => {
    const baseScore = computeNodeQualityScore({
      family: 'ipv4',
      attribution: SAMPLE_SUCCESS_84.attribution,
      ipObservations: SAMPLE_SUCCESS_84.ipObservations,
      serviceResults: SAMPLE_SUCCESS_84.serviceResults,
      selectedFunctionalTargetIds: DEFAULT_FUNCTIONAL_TARGET_IDS,
      delaySamples: SAMPLE_SUCCESS_84.delaySamples,
      delayTestUrl: DEFAULT_LATENCY_TEST_URL,
      nowMs: SAMPLE_SUCCESS_84.nowMs,
    })
    const highObs = parseIpPureResponse(
      { ip: '203.0.113.11', fraudScore: 0, isResidential: true },
      { observedAt: SAMPLE_SUCCESS_84.nowMs, checkId: 'high' },
    )!
    const highServices = Object.fromEntries(
      Object.entries(SAMPLE_SUCCESS_84.serviceResults).map(([id, obs]) => [
        id,
        {
          ...obs,
          exitEvidence: {
            ...obs.exitEvidence,
            observedExitIp: '203.0.113.11',
          },
        },
      ]),
    )
    const highScore = computeNodeQualityScore({
      family: 'ipv4',
      attribution: SAMPLE_SUCCESS_84.attribution,
      ipObservations: [highObs],
      serviceResults: highServices,
      selectedFunctionalTargetIds: DEFAULT_FUNCTIONAL_TARGET_IDS,
      delaySamples: SAMPLE_SUCCESS_84.delaySamples,
      delayTestUrl: DEFAULT_LATENCY_TEST_URL,
      nowMs: SAMPLE_SUCCESS_84.nowMs,
    })
    const unattributedScore = computeNodeQualityScore({
      family: 'ipv4',
      attribution: SAMPLE_UNATTRIBUTED.attribution,
      ipObservations: SAMPLE_UNATTRIBUTED.ipObservations,
      serviceResults: SAMPLE_UNATTRIBUTED.serviceResults,
      selectedFunctionalTargetIds: DEFAULT_FUNCTIONAL_TARGET_IDS,
      delaySamples: SAMPLE_UNATTRIBUTED.delaySamples,
      delayTestUrl: DEFAULT_LATENCY_TEST_URL,
      nowMs: SAMPLE_UNATTRIBUTED.nowMs,
    })
    const expiredScore = { ...baseScore, total: 99, expired: true }
    const otherBaselineScore = {
      ...baseScore,
      total: 98,
      baseline: {
        ...baseScore.baseline,
        scoreProvider: 'IPQuery',
      },
    }

    const items = [
      { id: 'tie-a', score: baseScore, originalIndex: 0 },
      { id: 'untested', score: null, originalIndex: 1 },
      { id: 'expired', score: expiredScore, originalIndex: 2 },
      { id: 'high', score: highScore, originalIndex: 3 },
      { id: 'incomparable', score: otherBaselineScore, originalIndex: 4 },
      { id: 'unattributed', score: unattributedScore, originalIndex: 5 },
      { id: 'tie-b', score: baseScore, originalIndex: 6 },
    ]

    const sorted = items
      .slice()
      .sort((a, b) => compareScoredNodes(a, b, baseScore.baseline))

    expect(sorted.map((item) => item.id)).toEqual([
      'high',
      'tie-a',
      'tie-b',
      'untested',
      'expired',
      'incomparable',
      'unattributed',
    ])
  })
})

describe('node identity and exit attribution (D-02)', () => {
  it('distinguishes duplicate names across providers and fails closed on indistinguishable duplicates', () => {
    const view = makeProxyViewForIdentity(
      {
        'rec-sub-a': {
          recordId: 'rec-sub-a',
          name: 'US Node',
          type: 'vmess',
          source: {
            kind: 'provider',
            providerName: 'SubA',
            proxyName: 'US Node',
          },
        },
        'rec-sub-b': {
          recordId: 'rec-sub-b',
          name: 'US Node',
          type: 'vmess',
          source: {
            kind: 'provider',
            providerName: 'SubB',
            proxyName: 'US Node',
          },
        },
        'rec-dup-1': {
          recordId: 'rec-dup-1',
          name: 'Dup Node',
          type: 'vmess',
          source: {
            kind: 'provider',
            providerName: 'SubC',
            proxyName: 'Dup Node',
          },
        },
        'rec-dup-2': {
          recordId: 'rec-dup-2',
          name: 'Dup Node',
          type: 'vmess',
          source: {
            kind: 'provider',
            providerName: 'SubC',
            proxyName: 'Dup Node',
          },
        },
      },
      [
        {
          name: 'Proxy',
          type: 'Selector',
          now: 'Dup Node',
          hidden: false,
          members: [
            { kind: 'node', name: 'US Node', recordId: 'rec-sub-a' },
            { kind: 'node', name: 'US Node', recordId: 'rec-sub-b' },
            { kind: 'node', name: 'Dup Node', recordId: 'rec-dup-1' },
            { kind: 'node', name: 'Dup Node', recordId: 'rec-dup-2' },
          ],
        },
      ],
    )

    const map = buildNodeIdentityMap('profile-1', view)
    const subA = map.get('rec-sub-a')!
    const subB = map.get('rec-sub-b')!
    const dup1 = map.get('rec-dup-1')!
    const dup2 = map.get('rec-dup-2')!

    expect(subA.ambiguous).toBe(false)
    expect(subB.ambiguous).toBe(false)
    expect(subA.nodeKey).not.toBe(subB.nodeKey)

    expect(dup1.ambiguous).toBe(true)
    expect(dup2.ambiguous).toBe(true)
    expect(dup1.nodeKey).not.toBe(dup2.nodeKey)
    expect(dup1.nodeKey).toContain('#ambig:rec-dup-1')

    const ctx = deriveIpCheckContext({
      profileUid: 'profile-1',
      mode: 'global',
      proxyView: view,
      mixedPort: 7897,
      runningMode: 'Sidecar',
    })
    expect(ctx.attribution.attributable).toBe(false)
    expect(ctx.attribution.reason).toBe('ambiguous_node_identity')
  })

  it('keeps favorite nodeKey stable across restarts, ports, coreEpoch, and profileRevision', () => {
    const view1 = makeSingleNodeView('🇺🇸 US 1', {
      providerName: 'MainSub',
      recordId: 'r1',
      nodeId: 'stable-id-1',
    })
    const view2 = makeSingleNodeView('🇺🇸 US 1', {
      providerName: 'MainSub',
      recordId: 'r99',
      nodeId: 'stable-id-1',
    })

    const key1 = resolveNodeIdentity('profile-x', view1, view1.records.r1)
    const key2 = resolveNodeIdentity('profile-x', view2, view2.records.r99)
    expect(key1.nodeKey).toBe(key2.nodeKey)

    const ctx1 = deriveIpCheckContext({
      profileUid: 'profile-x',
      profileUpdated: 100,
      profileUpdateRevision: 1,
      mode: 'global',
      proxyView: view1,
      mixedPort: 7897,
      coreEpoch: 0,
      runningMode: 'Sidecar',
    })
    const ctx2 = deriveIpCheckContext({
      profileUid: 'profile-x',
      profileUpdated: 999,
      profileUpdateRevision: 8,
      mode: 'global',
      proxyView: view2,
      mixedPort: 7899,
      coreEpoch: 4,
      runningMode: 'Service',
    })

    expect(ctx1.attribution.attributable).toBe(true)
    expect(ctx2.attribution.attributable).toBe(true)
    expect(ctx1.attribution.nodeKey).toBe(ctx2.attribution.nodeKey)
    expect(ctx1.identityKey).not.toBe(ctx2.identityKey)
  })

  it('marks Selector and Relay as confirmed, while auto groups, rule, direct, and no-port are unattributed', () => {
    for (const groupType of ['Selector', 'Relay']) {
      const ctx = deriveIpCheckContext({
        profileUid: 'profile-1',
        mode: 'global',
        proxyView: makeSingleNodeView('US-A', { groupType }),
        mixedPort: 7897,
        runningMode: 'Sidecar',
      })
      expect(ctx.attribution.attributable).toBe(true)
      expect(ctx.attribution.reason).toBe('confirmed')
    }

    for (const groupType of ['URLTest', 'Fallback', 'LoadBalance']) {
      const ctx = deriveIpCheckContext({
        profileUid: 'profile-1',
        mode: 'global',
        proxyView: makeSingleNodeView('US-A', { groupType }),
        mixedPort: 7897,
        runningMode: 'Sidecar',
      })
      expect(ctx.attribution.attributable).toBe(false)
      expect(ctx.attribution.reason).toBe('auto_group')
    }

    const ruleCtx = deriveIpCheckContext({
      profileUid: 'profile-1',
      mode: 'rule',
      proxyView: makeSingleNodeView('US-A'),
      mixedPort: 7897,
      runningMode: 'Sidecar',
    })
    expect(ruleCtx.attribution.attributable).toBe(false)
    expect(ruleCtx.attribution.reason).toBe('rule_mode')

    const directCtx = deriveIpCheckContext({
      profileUid: 'profile-1',
      mode: 'direct',
      proxyView: makeSingleNodeView('US-A'),
      mixedPort: 7897,
      runningMode: 'Sidecar',
    })
    expect(directCtx.attribution.attributable).toBe(false)
    expect(directCtx.attribution.reason).toBe('direct_mode')

    const noPortCtx = deriveIpCheckContext({
      profileUid: 'profile-1',
      mode: 'global',
      proxyView: makeSingleNodeView('US-A'),
      mixedPort: 0,
      runningMode: 'NotRunning',
    })
    expect(noPortCtx.attribution.attributable).toBe(false)
    expect(noPortCtx.attribution.reason).toBe('no_proxy_port')
  })
})
