import type { IpInfo } from './ip-purity'

export type ServiceCategory =
  | 'ai'
  | 'dev'
  | 'media'
  | 'social'
  | 'custom'
  | 'other'

type ServiceCheckGoal = 'feature_availability' | 'web_reachability'

export type ServiceOutcome =
  | 'pending'
  | 'available'
  | 'restricted'
  | 'web_reachable'
  | 'region_only'
  | 'challenge'
  | 'login_required'
  | 'forbidden'
  | 'rate_limited'
  | 'error_tls'
  | 'error_dns'
  | 'error_timeout'
  | 'error_network'
  | 'cancelled'

export type AttributionReason =
  | 'confirmed'
  | 'rule_mode'
  | 'auto_group'
  | 'uncertain_chain'
  | 'direct_mode'
  | 'no_proxy_port'
  | 'non_node_exit'
  | 'ambiguous_node_identity'

type ServiceExitFamily = 'ipv4' | 'ipv6' | 'unknown'

type ServiceExitProofStatus = 'confirmed' | 'unconfirmed'

export interface ServiceExitEvidence {
  status: ServiceExitProofStatus
  family: ServiceExitFamily
  observedExitIp: string | null
  basis: 'target_echoed_ip' | 'proxy_loopback_only'
}

export interface ExitAttribution {
  attributable: boolean
  nodeKey: string | null
  recordId: string | null
  nodeName: string | null
  nodeType: string | null
  sourceLabel: string | null
  apiName?: string | null
  providerName?: string | null
  reason: AttributionReason
}

export interface JointDelayState {
  status: 'idle' | 'running' | 'done' | 'failed' | 'skipped' | 'cancelled'
  validSamples: number
  targetSamples: number
  attempts: number
  maxAttempts: number
  error: string | null
}

export type DiagnosticBatchStatus =
  | 'untested'
  | 'running'
  | 'success'
  | 'partial'
  | 'expired'
  | 'failed'
  | 'cancelled'

export interface ServiceTargetDef {
  id: string
  name: string
  category: ServiceCategory
  goal: ServiceCheckGoal
  isCustom: boolean
  url?: string
  urlVersion?: number
}

export interface ServiceObservation {
  targetId: string
  name: string
  category: ServiceCategory
  goal: ServiceCheckGoal
  outcome: ServiceOutcome
  status: string
  region: string | null
  checkTime: string | null
  checkedAtMs: number | null
  expiresAtMs: number | null
  latencyMs: number | null
  verificationScope: string | null
  evidenceDetail: string | null
  retryAfterSecs: number | null
  retryAfterUntilMs: number | null
  httpStatus: number | null
  identityKey: string | null
  attribution: ExitAttribution | null
  batchId?: string | null
  runSeq?: number | null
  exitEvidence: ServiceExitEvidence
  urlVersion?: number
  legacyPendingRetest?: boolean
}

export interface DnsConsistencyState {
  status: 'untested' | 'checking' | 'observed' | 'unavailable' | 'error'
  consented: boolean
  checkedAtMs: number | null
  exitCountryCode: string | null
  resolverSummary: string | null
  note: string | null
}

export interface NodeDelaySample {
  delay: number
  time: number
  testUrl: string
}

export interface NodeScoreBaseline {
  family: 'ipv4' | 'ipv6'
  targetSetKey: string
  selectedFunctionalTargetIds: readonly string[]
  delayTestUrl: string
  scoreProvider: string | null
  scoreScale: string | null
}

export type NodeScoreMissingReason =
  | 'unattributed'
  | 'expired'
  | 'empty_target_set'
  | 'missing_latency_samples'
  | 'missing_purity_score'
  | 'missing_score_source'
  | 'unconfirmed_services'
  | 'service_exit_unconfirmed'
  | 'incomparable_baseline'

export interface NodeQualityScore {
  family: 'ipv4' | 'ipv6'
  total: number | null
  latencyScore: number | null
  purityScore: number | null
  serviceScore: number | null
  medianDelayMs: number | null
  delaySampleCount: number
  delayTestUrl: string | null
  scoreProvider: string | null
  scoreScale: string | null
  availableCount: number
  restrictedCount: number
  unconfirmedCount: number
  exitUnconfirmedCount: number
  functionalTotal: number
  webReachableCount: number
  webTotal: number
  observedAtMs: number | null
  expired: boolean
  attributable: boolean
  attributionReason: AttributionReason
  missingReasons: readonly NodeScoreMissingReason[]
  baseline: NodeScoreBaseline
}

export interface NodeDiagnosticSnapshot {
  nodeKey: string
  nodeName: string
  profileUid: string | null
  identityKey: string
  attribution: ExitAttribution
  observedAtMs: number
  expiresAtMs: number
  ipObservations: readonly IpInfo[]
  serviceResults: Record<string, ServiceObservation>
  targetSetKey: string
  selectedTargetIds: readonly string[]
  delayTestUrl: string
  delaySamples: readonly NodeDelaySample[]
}

export interface FavoriteNodeRecord {
  nodeKey: string
  profileUid: string
  name: string
  addedAt: number
}

export interface SanitizedIpSummary {
  family: 'ipv4' | 'ipv6'
  maskedIp: string
  countryCode: string
  asn: number | null
  networkType: string
  registrationStatus: string
  riskScore: number | null
  convertedPurityScore: number | null
  scoreProvider: string | null
  scoreScale: string | null
  basis: string
}

export interface SanitizedServiceSummary {
  targetId: string
  name: string
  category: ServiceCategory
  goal: ServiceCheckGoal
  outcome: ServiceOutcome
  region: string | null
  checkedAtMs: number | null
  exitProofStatus: ServiceExitProofStatus
  exitFamily: ServiceExitFamily
}

export interface SanitizedDiagnosticHistoryEntry {
  id: string
  recordedAtMs: number
  /** Deterministic correlatable local node tag (not cryptographic anonymization); avoids storing raw node/chain names. */
  nodeFingerprint: string | null
  mode: string
  attributable: boolean
  targetSetKey: string
  ipSummaries: readonly SanitizedIpSummary[]
  services: readonly SanitizedServiceSummary[]
}

export const DIAGNOSTIC_COMPARABLE_WINDOW_MS = 15 * 60 * 1000
export const DIAGNOSTIC_HISTORY_MAX_ENTRIES = 30
export const DIAGNOSTIC_HISTORY_TTL_MS = 7 * 24 * 60 * 60 * 1000
export const DEFAULT_LATENCY_TEST_URL = 'https://www.gstatic.com/generate_204'

export const DEFAULT_FUNCTIONAL_TARGET_IDS: readonly string[] = [
  'builtin:gemini',
  'builtin:chatgpt',
  'builtin:claude',
  'builtin:youtube',
]

export const isServiceOutcomeRetryable = (outcome: ServiceOutcome): boolean =>
  outcome === 'error_tls' ||
  outcome === 'error_dns' ||
  outcome === 'error_timeout' ||
  outcome === 'error_network' ||
  outcome === 'cancelled' ||
  outcome === 'rate_limited' ||
  outcome === 'challenge' ||
  outcome === 'forbidden' ||
  outcome === 'login_required' ||
  outcome === 'region_only'

export const buildTargetSetKey = (targetIds: readonly string[]): string =>
  [...new Set(targetIds)].sort((a, b) => a.localeCompare(b)).join('|')
