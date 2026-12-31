import {
  buildTargetSetKey,
  DEFAULT_FUNCTIONAL_TARGET_IDS,
  DEFAULT_LATENCY_TEST_URL,
  DIAGNOSTIC_COMPARABLE_WINDOW_MS,
  type ExitAttribution,
  type NodeDelaySample,
  type ServiceObservation,
} from './diagnostic-types'
import { type IpInfo, parseIpPureResponse } from './ip-purity'

const BASE_TIME_MS = Date.UTC(2026, 11, 26, 0, 0, 0)

const makeObservation = (
  ip: string,
  fraudScore: number,
  observedAt: number,
): IpInfo => {
  const parsed = parseIpPureResponse(
    {
      ip,
      fraudScore,
      isResidential: true,
      isBroadcast: false,
      countryCode: 'US',
      country: 'United States',
      region: 'California',
      city: 'Los Angeles',
      asn: 7922,
      asOrganization: 'Example Residential ISP',
      timezone: 'America/Los_Angeles',
    },
    { observedAt, checkId: `sample-${observedAt}` },
  )
  if (!parsed) {
    throw new Error('Failed to build canonical IP sample')
  }
  return parsed
}

const makeService = (
  targetId: string,
  name: string,
  category: ServiceObservation['category'],
  outcome: ServiceObservation['outcome'],
  identityKey: string,
  attribution: ExitAttribution | null,
  checkedAtMs: number | null = BASE_TIME_MS,
): ServiceObservation => ({
  targetId,
  name,
  category,
  goal: category === 'custom' ? 'web_reachability' : 'feature_availability',
  outcome,
  status:
    outcome === 'available'
      ? 'Yes'
      : outcome === 'restricted'
        ? 'No'
        : outcome === 'web_reachable'
          ? 'Web Reachable'
          : outcome === 'error_timeout'
            ? 'Failed (Timeout)'
            : 'Pending',
  region: outcome === 'available' ? '🇺🇸US' : null,
  checkTime: checkedAtMs ? new Date(checkedAtMs).toISOString() : null,
  checkedAtMs,
  expiresAtMs: checkedAtMs
    ? checkedAtMs + DIAGNOSTIC_COMPARABLE_WINDOW_MS
    : null,
  latencyMs:
    outcome === 'available' || outcome === 'web_reachable' ? 120 : null,
  retryAfterSecs: null,
  retryAfterUntilMs: null,
  httpStatus:
    outcome === 'available' || outcome === 'web_reachable' ? 200 : null,
  identityKey,
  attribution,
})

const CONFIRMED_ATTR_A: ExitAttribution = {
  attributable: true,
  nodeKey: 'profile-1|provider:MainSub:US-A|vmess',
  recordId: 'rec-us-a',
  nodeName: 'US Residential A',
  nodeType: 'vmess',
  sourceLabel: 'provider:MainSub',
  apiName: 'US-A',
  providerName: 'MainSub',
  reason: 'confirmed',
}

const UNATTRIBUTED_RULE: ExitAttribution = {
  attributable: false,
  nodeKey: null,
  recordId: null,
  nodeName: null,
  nodeType: null,
  sourceLabel: null,
  reason: 'rule_mode',
}

export interface DiagnosticFixtureSample {
  id: string
  nowMs: number
  identityKey: string
  attribution: ExitAttribution
  ipObservations: readonly IpInfo[]
  serviceResults: Record<string, ServiceObservation>
  selectedFunctionalTargetIds: readonly string[]
  targetSetKey: string
  delayTestUrl: string
  delaySamples: readonly NodeDelaySample[]
}

const makeDelays = (values: readonly number[], nowMs: number) =>
  values.map((delay, idx) => ({
    delay,
    time: nowMs - (values.length - idx) * 1000,
    testUrl: DEFAULT_LATENCY_TEST_URL,
  }))

/** §5 exact verification sample: delay 95 ms => L=90, P=90, 3/4 services => S=75, total=84. */
export const SAMPLE_SUCCESS_84: DiagnosticFixtureSample = {
  id: 'success_84',
  nowMs: BASE_TIME_MS,
  identityKey: 'sample-a-global',
  attribution: CONFIRMED_ATTR_A,
  ipObservations: [makeObservation('203.0.113.10', 10, BASE_TIME_MS)],
  selectedFunctionalTargetIds: DEFAULT_FUNCTIONAL_TARGET_IDS,
  targetSetKey: buildTargetSetKey(DEFAULT_FUNCTIONAL_TARGET_IDS),
  delayTestUrl: DEFAULT_LATENCY_TEST_URL,
  delaySamples: makeDelays([95], BASE_TIME_MS),
  serviceResults: {
    'builtin:gemini': makeService(
      'builtin:gemini',
      'Gemini',
      'ai',
      'available',
      'sample-a-global',
      CONFIRMED_ATTR_A,
    ),
    'builtin:chatgpt': makeService(
      'builtin:chatgpt',
      'ChatGPT',
      'ai',
      'available',
      'sample-a-global',
      CONFIRMED_ATTR_A,
    ),
    'builtin:claude': makeService(
      'builtin:claude',
      'Claude',
      'ai',
      'available',
      'sample-a-global',
      CONFIRMED_ATTR_A,
    ),
    'builtin:youtube': makeService(
      'builtin:youtube',
      'YouTube',
      'media',
      'restricted',
      'sample-a-global',
      CONFIRMED_ATTR_A,
    ),
  },
}

/** §5 partial sample: 3 available + 1 timeout => total MUST be null. */
export const SAMPLE_PARTIAL_UNCONFIRMED: DiagnosticFixtureSample = {
  ...SAMPLE_SUCCESS_84,
  id: 'partial_unconfirmed',
  serviceResults: {
    ...SAMPLE_SUCCESS_84.serviceResults,
    'builtin:youtube': makeService(
      'builtin:youtube',
      'YouTube',
      'media',
      'error_timeout',
      'sample-a-global',
      CONFIRMED_ATTR_A,
    ),
  },
}

/** Switching sample: pending exit change, no active confirmed observations. */
export const SAMPLE_SWITCHING: DiagnosticFixtureSample = {
  id: 'switching',
  nowMs: BASE_TIME_MS,
  identityKey: 'sample-b-switching',
  attribution: {
    ...CONFIRMED_ATTR_A,
    nodeKey: 'profile-1|provider:MainSub:JP-B|vmess',
    recordId: 'rec-jp-b',
    nodeName: 'JP Node B',
  },
  ipObservations: [],
  selectedFunctionalTargetIds: DEFAULT_FUNCTIONAL_TARGET_IDS,
  targetSetKey: buildTargetSetKey(DEFAULT_FUNCTIONAL_TARGET_IDS),
  delayTestUrl: DEFAULT_LATENCY_TEST_URL,
  delaySamples: [],
  serviceResults: {},
}

/** Timeout sample: all selected services timed out, no IP observation. */
export const SAMPLE_TIMEOUT: DiagnosticFixtureSample = {
  id: 'timeout',
  nowMs: BASE_TIME_MS,
  identityKey: 'sample-a-timeout',
  attribution: CONFIRMED_ATTR_A,
  ipObservations: [],
  selectedFunctionalTargetIds: DEFAULT_FUNCTIONAL_TARGET_IDS,
  targetSetKey: buildTargetSetKey(DEFAULT_FUNCTIONAL_TARGET_IDS),
  delayTestUrl: DEFAULT_LATENCY_TEST_URL,
  delaySamples: [],
  serviceResults: Object.fromEntries(
    DEFAULT_FUNCTIONAL_TARGET_IDS.map((id) => [
      id,
      makeService(
        id,
        id.replace('builtin:', ''),
        'ai',
        'error_timeout',
        'sample-a-timeout',
        CONFIRMED_ATTR_A,
      ),
    ]),
  ),
}

/** Unattributed sample: Rule mode cannot prove all domains share a single node. */
export const SAMPLE_UNATTRIBUTED: DiagnosticFixtureSample = {
  ...SAMPLE_SUCCESS_84,
  id: 'unattributed',
  identityKey: 'sample-rule-mode',
  attribution: UNATTRIBUTED_RULE,
  serviceResults: Object.fromEntries(
    Object.entries(SAMPLE_SUCCESS_84.serviceResults).map(([id, obs]) => [
      id,
      {
        ...obs,
        identityKey: 'sample-rule-mode',
        attribution: UNATTRIBUTED_RULE,
      },
    ]),
  ),
}

export const SAMPLE_DUAL_STACK: DiagnosticFixtureSample = {
  ...SAMPLE_SUCCESS_84,
  id: 'dual_stack',
  ipObservations: [
    makeObservation('203.0.113.10', 5, BASE_TIME_MS),
    makeObservation('2001:db8::60', 40, BASE_TIME_MS),
  ],
  serviceResults: {
    ...SAMPLE_SUCCESS_84.serviceResults,
    'custom:site': makeService(
      'custom:site',
      'Custom Site',
      'custom',
      'web_reachable',
      'sample-a-global',
      CONFIRMED_ATTR_A,
    ),
  },
}
