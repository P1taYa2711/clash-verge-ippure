import {
  buildTargetSetKey,
  DIAGNOSTIC_COMPARABLE_WINDOW_MS,
  type ExitAttribution,
  type NodeDelaySample,
  type NodeQualityScore,
  type NodeScoreBaseline,
  type NodeScoreMissingReason,
  type ServiceObservation,
} from './diagnostic-types'
import { areSameIp, type IpInfo } from './ip-purity'

export const NODE_SCORE_WEIGHTS = {
  latency: 0.3,
  purity: 0.3,
  services: 0.4,
} as const

const MIN_LATENCY_SAMPLES = 3

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value))

export const computeLatencyScore = (
  samples: readonly NodeDelaySample[],
  delayTestUrl: string,
  nowMs: number,
  windowMs: number = DIAGNOSTIC_COMPARABLE_WINDOW_MS,
): {
  score: number | null
  medianDelayMs: number | null
  validSampleCount: number
} => {
  const normalizedUrl = delayTestUrl.trim()
  const recentValid = samples
    .filter(
      (sample) =>
        sample.delay > 0 &&
        Number.isFinite(sample.delay) &&
        sample.time > 0 &&
        nowMs - sample.time <= windowMs &&
        (!normalizedUrl || sample.testUrl.trim() === normalizedUrl),
    )
    .slice()
    .sort((left, right) => right.time - left.time)
    .slice(0, MIN_LATENCY_SAMPLES)

  if (recentValid.length < MIN_LATENCY_SAMPLES) {
    return {
      score: null,
      medianDelayMs: null,
      validSampleCount: recentValid.length,
    }
  }

  const sortedDelays = recentValid
    .map((sample) => sample.delay)
    .sort((left, right) => left - right)
  const medianDelayMs = sortedDelays[1]
  // Exact §5 formula without premature rounding.
  const score = clamp(((500 - medianDelayMs) / 450) * 100, 0, 100)
  return {
    score,
    medianDelayMs,
    validSampleCount: recentValid.length,
  }
}

export interface ComputeNodeQualityScoreInput {
  family: 'ipv4' | 'ipv6'
  attribution: ExitAttribution | null
  ipObservations: readonly IpInfo[]
  serviceResults: Record<string, ServiceObservation>
  selectedFunctionalTargetIds: readonly string[]
  selectedWebTargetIds?: readonly string[]
  delaySamples: readonly NodeDelaySample[]
  delayTestUrl: string
  expectedBaseline?: NodeScoreBaseline | null
  nowMs?: number
  windowMs?: number
}

export const computeNodeQualityScore = (
  input: ComputeNodeQualityScoreInput,
): NodeQualityScore => {
  const nowMs = input.nowMs ?? Date.now()
  const windowMs = input.windowMs ?? DIAGNOSTIC_COMPARABLE_WINDOW_MS
  const functionalIds = [...new Set(input.selectedFunctionalTargetIds)]
  const webIds = [...new Set(input.selectedWebTargetIds ?? [])]
  const targetSetKey = buildTargetSetKey(functionalIds)
  const attribution = input.attribution

  // Strict per-family observation lookup: NEVER cross-fill IPv4 score into IPv6 or vice versa.
  const familyObservation =
    input.ipObservations.find((obs) => obs.family === input.family) ?? null
  const scoreProvider = familyObservation?.purity.score.provider ?? null
  const scoreScale = familyObservation?.purity.score.scale ?? null
  const purityObservedAtMs = familyObservation?.observedAt ?? null
  const purityValid =
    familyObservation !== null &&
    familyObservation.purity.score.basis === 'provider' &&
    familyObservation.purity.score.convertedPurityScore !== null &&
    scoreProvider !== null &&
    scoreScale !== null

  const baseline: NodeScoreBaseline = {
    family: input.family,
    targetSetKey,
    selectedFunctionalTargetIds: functionalIds,
    delayTestUrl: input.delayTestUrl.trim(),
    scoreProvider,
    scoreScale,
  }

  const missingReasons: NodeScoreMissingReason[] = []
  const attributable = Boolean(attribution?.attributable)
  if (!attributable) {
    missingReasons.push('unattributed')
  }

  if (
    input.expectedBaseline &&
    (input.expectedBaseline.family !== baseline.family ||
      input.expectedBaseline.targetSetKey !== baseline.targetSetKey ||
      input.expectedBaseline.delayTestUrl !== baseline.delayTestUrl ||
      (input.expectedBaseline.scoreProvider !== null &&
        input.expectedBaseline.scoreProvider !== baseline.scoreProvider) ||
      (input.expectedBaseline.scoreScale !== null &&
        input.expectedBaseline.scoreScale !== baseline.scoreScale))
  ) {
    missingReasons.push('incomparable_baseline')
  }

  const latency = computeLatencyScore(
    input.delaySamples,
    input.delayTestUrl,
    nowMs,
    windowMs,
  )
  if (latency.score === null) {
    missingReasons.push('missing_latency_samples')
  }

  const purityScore = purityValid
    ? clamp(familyObservation.purity.score.convertedPurityScore!, 0, 100)
    : null
  if (purityScore === null) {
    missingReasons.push(
      familyObservation !== null &&
        scoreProvider === null &&
        familyObservation.purity.score.convertedPurityScore !== null
        ? 'missing_score_source'
        : 'missing_purity_score',
    )
  }

  let availableCount = 0
  let restrictedCount = 0
  let unconfirmedCount = 0
  let exitUnconfirmedCount = 0
  let oldestServiceTime: number | null = null
  let latestServiceTime: number | null = null
  let anyServiceExpired = false

  for (const targetId of functionalIds) {
    const obs = input.serviceResults[targetId]
    if (!obs || obs.legacyPendingRetest) {
      unconfirmedCount += 1
      continue
    }
    const checkedAt = obs.checkedAtMs ?? null
    if (checkedAt !== null) {
      oldestServiceTime =
        oldestServiceTime === null
          ? checkedAt
          : Math.min(oldestServiceTime, checkedAt)
      latestServiceTime =
        latestServiceTime === null
          ? checkedAt
          : Math.max(latestServiceTime, checkedAt)
      if (nowMs - checkedAt > windowMs) {
        anyServiceExpired = true
        unconfirmedCount += 1
        continue
      }
    }
    if (obs.outcome === 'available' || obs.outcome === 'restricted') {
      const exitMatchesFamily =
        obs.exitEvidence.status === 'confirmed' &&
        obs.exitEvidence.family === input.family &&
        (obs.exitEvidence.observedExitIp === null ||
          familyObservation === null ||
          areSameIp(
            obs.exitEvidence.observedExitIp,
            familyObservation.normalizedIp,
          ))
      if (!exitMatchesFamily) {
        exitUnconfirmedCount += 1
        continue
      }
      if (obs.outcome === 'available') {
        availableCount += 1
      } else {
        restrictedCount += 1
      }
    } else {
      unconfirmedCount += 1
    }
  }

  let webReachableCount = 0
  for (const targetId of webIds) {
    const obs = input.serviceResults[targetId]
    if (obs && !obs.legacyPendingRetest && obs.outcome === 'web_reachable') {
      webReachableCount += 1
    }
  }

  let serviceScore: number | null = null
  if (functionalIds.length === 0) {
    missingReasons.push('empty_target_set')
  } else {
    if (unconfirmedCount > 0) {
      missingReasons.push('unconfirmed_services')
    }
    if (exitUnconfirmedCount > 0) {
      missingReasons.push('service_exit_unconfirmed')
    }
    if (unconfirmedCount === 0 && exitUnconfirmedCount === 0) {
      serviceScore = clamp(
        (100 * availableCount) / functionalIds.length,
        0,
        100,
      )
    }
  }

  const purityExpired =
    purityObservedAtMs !== null && nowMs - purityObservedAtMs > windowMs
  const expired = purityExpired || anyServiceExpired
  if (expired) {
    missingReasons.push('expired')
  }

  const observedAtMs =
    purityObservedAtMs !== null && latestServiceTime !== null
      ? Math.max(purityObservedAtMs, latestServiceTime)
      : (purityObservedAtMs ?? latestServiceTime)

  const latencyScore = latency.score
  const total =
    missingReasons.length === 0 &&
    latencyScore !== null &&
    purityScore !== null &&
    serviceScore !== null
      ? Math.round(
          clamp(
            NODE_SCORE_WEIGHTS.latency * latencyScore +
              NODE_SCORE_WEIGHTS.purity * purityScore +
              NODE_SCORE_WEIGHTS.services * serviceScore,
            0,
            100,
          ),
        )
      : null

  return {
    family: input.family,
    total,
    latencyScore: latency.score,
    purityScore,
    serviceScore,
    medianDelayMs: latency.medianDelayMs,
    delaySampleCount: latency.validSampleCount,
    delayTestUrl: input.delayTestUrl.trim() || null,
    scoreProvider,
    scoreScale,
    availableCount,
    restrictedCount,
    unconfirmedCount,
    exitUnconfirmedCount,
    functionalTotal: functionalIds.length,
    webReachableCount,
    webTotal: webIds.length,
    observedAtMs,
    expired,
    attributable,
    attributionReason: attribution?.reason ?? 'non_node_exit',
    missingReasons,
    baseline,
  }
}

export const isScoreComparableWith = (
  score: NodeQualityScore,
  baseline: NodeScoreBaseline | null | undefined,
): boolean => {
  if (!baseline) return true
  if (score.total === null || score.expired || !score.attributable) return false
  if (score.missingReasons.length > 0) return false
  return (
    score.baseline.family === baseline.family &&
    score.baseline.targetSetKey === baseline.targetSetKey &&
    score.baseline.delayTestUrl === baseline.delayTestUrl &&
    (baseline.scoreProvider === null ||
      score.baseline.scoreProvider === baseline.scoreProvider) &&
    (baseline.scoreScale === null ||
      score.baseline.scoreScale === baseline.scoreScale)
  )
}

/**
 * Stable comparator: comparable valid scores descending; ties preserve original order;
 * expired, incomplete, unattributed, incomparable, and untested items always sort last.
 */
export const compareScoredNodes = (
  left: { score: NodeQualityScore | null; originalIndex: number },
  right: { score: NodeQualityScore | null; originalIndex: number },
  baseline?: NodeScoreBaseline | null,
): number => {
  const leftValid =
    left.score !== null &&
    left.score.total !== null &&
    isScoreComparableWith(left.score, baseline)
  const rightValid =
    right.score !== null &&
    right.score.total !== null &&
    isScoreComparableWith(right.score, baseline)

  if (leftValid && !rightValid) return -1
  if (!leftValid && rightValid) return 1
  if (!leftValid && !rightValid) {
    return left.originalIndex - right.originalIndex
  }
  const diff = (right.score!.total ?? 0) - (left.score!.total ?? 0)
  return diff !== 0 ? diff : left.originalIndex - right.originalIndex
}
