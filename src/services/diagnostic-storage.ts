import { validateCustomTargetUrl } from '@/utils/custom-url'
import { sanitizeSensitiveText } from '@/utils/sanitize-sensitive'

import {
  DIAGNOSTIC_HISTORY_MAX_ENTRIES,
  DIAGNOSTIC_HISTORY_TTL_MS,
  type FavoriteNodeRecord,
  type NodeQualityScore,
  type SanitizedDiagnosticHistoryEntry,
  type SanitizedIpSummary,
  type SanitizedServiceSummary,
  type ServiceCategory,
  type ServiceObservation,
  type ServiceTargetDef,
} from './diagnostic-types'
import type { IpInfo } from './ip-purity'

export const FAVORITE_NODES_STORAGE_KEY = 'clash_3d_favorite_nodes'
export const CUSTOM_UNLOCK_TARGETS_STORAGE_KEY =
  'clash_verge_custom_unlock_targets'
export const LEGACY_UNLOCK_RESULTS_STORAGE_KEY = 'clash_verge_unlock_results'
export const DIAGNOSTIC_HISTORY_ENABLED_KEY =
  'clash_3d_diagnostic_history_enabled'
export const DIAGNOSTIC_HISTORY_STORAGE_KEY = 'clash_3d_diagnostic_history'

const safeGetItem = (key: string): string | null => {
  try {
    return typeof localStorage === 'undefined'
      ? null
      : localStorage.getItem(key)
  } catch {
    return null
  }
}

const safeSetItem = (key: string, value: string): void => {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(key, value)
    }
  } catch {
    // Ignore storage quota/privacy mode failures.
  }
}

const safeRemoveItem = (key: string): void => {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(key)
    }
  } catch {
    // Ignore storage failures.
  }
}

export const maskIpAddress = (ip: string, family: 'ipv4' | 'ipv6'): string => {
  const trimmed = ip.trim()
  if (!trimmed) return 'unknown'
  if (family === 'ipv4') {
    const octets = trimmed.split('.')
    if (octets.length === 4) {
      return `${octets[0]}.${octets[1]}.*.*`
    }
    return '[redacted-ip]'
  }
  const groups = trimmed.split(':')
  const head = groups.slice(0, 2).filter(Boolean).join(':')
  return head ? `${head}:*` : '[redacted-ip]'
}

const FNV64_PRIME = 0x100000001b3n
const FNV64_MASK = 0xffffffffffffffffn
const FNV64_SEED_A = 0xcbf29ce484222325n
const FNV64_SEED_B = 0xaf63dc4c8601ec8cn

const fnv1a64 = (input: string, seed: bigint): string => {
  let hash = seed
  for (let i = 0; i < input.length; i++) {
    hash ^= BigInt(input.charCodeAt(i))
    hash = (hash * FNV64_PRIME) & FNV64_MASK
  }
  return hash.toString(16).padStart(16, '0')
}

/**
 * Deterministic correlatable local node tag (128-bit dual-lane FNV-1a-64).
 * This is NOT cryptographic anonymization: identical node keys always map to
 * the same local tag so history diffs stay scoped without storing raw node or chain names.
 */
export const hashNodeIdentityKey = (nodeKey: string): string =>
  `id_${fnv1a64(nodeKey, FNV64_SEED_A)}${fnv1a64(`b:${nodeKey}`, FNV64_SEED_B)}`

export const hasLocalTagCollision = (
  nodeKey: string,
  allNodeKeys: Iterable<string>,
): boolean => {
  const targetTag = hashNodeIdentityKey(nodeKey)
  for (const other of allNodeKeys) {
    if (other !== nodeKey && hashNodeIdentityKey(other) === targetTag) {
      return true
    }
  }
  return false
}

const VALID_CATEGORIES = new Set<ServiceCategory>([
  'ai',
  'dev',
  'media',
  'social',
  'custom',
  'other',
])

const normalizeCategory = (raw: unknown): ServiceCategory =>
  typeof raw === 'string' && VALID_CATEGORIES.has(raw as ServiceCategory)
    ? (raw as ServiceCategory)
    : 'custom'

export const generateStableTargetId = (name: string): string => {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
  const suffix = Math.random().toString(36).slice(2, 8)
  return `custom:${slug || 'target'}-${Date.now().toString(36)}-${suffix}`
}

const parseStoredCustomServiceTargets = (
  raw: string | null,
): ServiceTargetDef[] => {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []

    const seenIds = new Set<string>()
    const seenNames = new Set<string>()
    const result: ServiceTargetDef[] = []

    for (const entry of parsed) {
      if (!entry || typeof entry !== 'object') continue
      const record = entry as Record<string, unknown>
      const name = typeof record.name === 'string' ? record.name.trim() : ''
      const rawUrl = typeof record.url === 'string' ? record.url : ''
      const validation = validateCustomTargetUrl(rawUrl)
      if (!name || !validation.ok) continue

      const normalizedName = name.toLowerCase()
      if (seenNames.has(normalizedName)) continue

      const rawId = typeof record.id === 'string' ? record.id.trim() : ''
      const id =
        rawId && !seenIds.has(rawId)
          ? rawId
          : `custom:legacy-${encodeURIComponent(normalizedName)}`
      if (seenIds.has(id)) continue

      const urlVersion =
        typeof record.urlVersion === 'number' &&
        Number.isFinite(record.urlVersion) &&
        record.urlVersion >= 1
          ? Math.trunc(record.urlVersion)
          : 1

      seenIds.add(id)
      seenNames.add(normalizedName)
      result.push({
        id,
        name,
        category: normalizeCategory(record.category),
        // Custom URL probes default to web reachability and never join functional scoring.
        goal: 'web_reachability',
        isCustom: true,
        url: validation.url,
        urlVersion,
      })
    }

    return result
  } catch {
    return []
  }
}

export const loadCustomTargets = (): ServiceTargetDef[] =>
  parseStoredCustomServiceTargets(
    safeGetItem(CUSTOM_UNLOCK_TARGETS_STORAGE_KEY),
  )

export const saveCustomTargets = (
  targets: readonly ServiceTargetDef[],
): void => {
  const payload = targets
    .filter((target) => target.isCustom && Boolean(target.url))
    .map((target) => ({
      id: target.id,
      name: target.name,
      url: target.url,
      category: target.category,
      goal: 'web_reachability' as const,
      urlVersion: target.urlVersion ?? 1,
    }))
  safeSetItem(CUSTOM_UNLOCK_TARGETS_STORAGE_KEY, JSON.stringify(payload))
}

const parseLegacyUnlockResults = (
  raw: string | null,
  targetsByName: ReadonlyMap<string, ServiceTargetDef>,
): Record<string, ServiceObservation> => {
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return {}
    const results: Record<string, ServiceObservation> = {}

    for (const entry of parsed) {
      if (!entry || typeof entry !== 'object') continue
      const record = entry as Record<string, unknown>
      const name = typeof record.name === 'string' ? record.name.trim() : ''
      if (!name) continue
      const matched = targetsByName.get(name.toLowerCase())
      if (!matched) continue

      const legacyStatus =
        typeof record.status === 'string' ? record.status : 'Pending'
      // Legacy stored results lack identity and evidence metadata; mark pending retest
      // and NEVER feed legacy "Yes" into node quality scoring (§4 / §2).
      results[matched.id] = {
        targetId: matched.id,
        name: matched.name,
        category: matched.category,
        goal: matched.goal,
        outcome: 'pending',
        status: legacyStatus,
        region: typeof record.region === 'string' ? record.region : null,
        checkTime:
          typeof record.check_time === 'string' ? record.check_time : null,
        checkedAtMs: null,
        expiresAtMs: null,
        latencyMs: null,
        verificationScope: null,
        evidenceDetail: null,
        retryAfterSecs: null,
        retryAfterUntilMs: null,
        httpStatus: null,
        identityKey: null,
        attribution: null,
        exitEvidence: {
          status: 'unconfirmed',
          family: 'unknown',
          observedExitIp: null,
          basis: 'proxy_loopback_only',
        },
        urlVersion: matched.urlVersion,
        legacyPendingRetest: legacyStatus !== 'Pending',
      }
    }
    return results
  } catch {
    return {}
  }
}

export const loadLegacyUnlockResults = (
  targets: readonly ServiceTargetDef[],
): Record<string, ServiceObservation> => {
  const byName = new Map(targets.map((t) => [t.name.trim().toLowerCase(), t]))
  return parseLegacyUnlockResults(
    safeGetItem(LEGACY_UNLOCK_RESULTS_STORAGE_KEY),
    byName,
  )
}

export const loadFavoriteNodes = (): Record<string, FavoriteNodeRecord> => {
  const raw = safeGetItem(FAVORITE_NODES_STORAGE_KEY)
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {}
    }
    const result: Record<string, FavoriteNodeRecord> = {}
    for (const [key, value] of Object.entries(parsed)) {
      if (!value || typeof value !== 'object') continue
      const record = value as Record<string, unknown>
      const nodeKey =
        typeof record.nodeKey === 'string' ? record.nodeKey.trim() : ''
      const profileUid =
        typeof record.profileUid === 'string' ? record.profileUid.trim() : ''
      const name = typeof record.name === 'string' ? record.name.trim() : ''
      const addedAt =
        typeof record.addedAt === 'number' && Number.isFinite(record.addedAt)
          ? record.addedAt
          : 0
      if (!nodeKey || !profileUid || !name || key !== nodeKey) continue
      result[nodeKey] = { nodeKey, profileUid, name, addedAt }
    }
    return result
  } catch {
    return {}
  }
}

export const saveFavoriteNodes = (
  favorites: Record<string, FavoriteNodeRecord>,
): void => {
  safeSetItem(FAVORITE_NODES_STORAGE_KEY, JSON.stringify(favorites))
}

export const loadHistoryEnabled = (): boolean =>
  safeGetItem(DIAGNOSTIC_HISTORY_ENABLED_KEY) === 'true'

export const saveHistoryEnabled = (enabled: boolean): void => {
  safeSetItem(DIAGNOSTIC_HISTORY_ENABLED_KEY, enabled ? 'true' : 'false')
}

export const pruneDiagnosticHistory = (
  entries: readonly SanitizedDiagnosticHistoryEntry[],
  nowMs: number = Date.now(),
): SanitizedDiagnosticHistoryEntry[] =>
  entries
    .filter((entry) => nowMs - entry.recordedAtMs <= DIAGNOSTIC_HISTORY_TTL_MS)
    .slice()
    .sort((left, right) => right.recordedAtMs - left.recordedAtMs)
    .slice(0, DIAGNOSTIC_HISTORY_MAX_ENTRIES)

export const loadDiagnosticHistory = (
  nowMs: number = Date.now(),
): SanitizedDiagnosticHistoryEntry[] => {
  if (!loadHistoryEnabled()) return []
  const raw = safeGetItem(DIAGNOSTIC_HISTORY_STORAGE_KEY)
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    const valid = parsed.filter(
      (entry): entry is SanitizedDiagnosticHistoryEntry =>
        Boolean(
          entry &&
            typeof entry === 'object' &&
            typeof (entry as SanitizedDiagnosticHistoryEntry).id === 'string' &&
            typeof (entry as SanitizedDiagnosticHistoryEntry).recordedAtMs ===
              'number' &&
            Array.isArray(
              (entry as SanitizedDiagnosticHistoryEntry).ipSummaries,
            ) &&
            Array.isArray((entry as SanitizedDiagnosticHistoryEntry).services),
        ),
    )
    return pruneDiagnosticHistory(valid, nowMs)
  } catch {
    return []
  }
}

export const saveDiagnosticHistory = (
  entries: readonly SanitizedDiagnosticHistoryEntry[],
  nowMs: number = Date.now(),
): SanitizedDiagnosticHistoryEntry[] => {
  const pruned = pruneDiagnosticHistory(entries, nowMs)
  safeSetItem(DIAGNOSTIC_HISTORY_STORAGE_KEY, JSON.stringify(pruned))
  return pruned
}

/**
 * Deletes diagnostic history and legacy unlock result cache ONLY.
 * Never deletes user favorites or saved custom unlock targets (§2).
 */
export const clearDiagnosticHistoryStorage = (): void => {
  safeRemoveItem(DIAGNOSTIC_HISTORY_STORAGE_KEY)
  safeRemoveItem(LEGACY_UNLOCK_RESULTS_STORAGE_KEY)
}

export const toSanitizedIpSummary = (obs: IpInfo): SanitizedIpSummary => ({
  family: obs.family,
  maskedIp: maskIpAddress(obs.normalizedIp, obs.family),
  countryCode: obs.country_code,
  asn: obs.asn,
  networkType: obs.purity.networkType.value,
  registrationStatus: obs.purity.registration.status,
  riskScore: obs.purity.score.riskScore,
  convertedPurityScore: obs.purity.score.convertedPurityScore,
  scoreProvider: obs.purity.score.provider,
  scoreScale: obs.purity.score.scale,
  basis: obs.purity.score.basis,
})

export const toSanitizedServiceSummaries = (
  observations: readonly ServiceObservation[],
): SanitizedServiceSummary[] =>
  observations.map((obs) => ({
    targetId: obs.targetId,
    name: sanitizeSensitiveText(obs.name),
    category: obs.category,
    goal: obs.goal,
    outcome: obs.outcome,
    region: obs.region,
    checkedAtMs: obs.checkedAtMs,
    exitProofStatus: obs.exitEvidence.status,
    exitFamily: obs.exitEvidence.family,
  }))

export interface FormatSanitizedReportInput {
  mode: string
  attributable: boolean
  nodeTag: string | null
  attributionReason: string
  observedAtMs: number | null
  ipObservations: readonly IpInfo[]
  services: readonly ServiceObservation[]
  scores?: readonly NodeQualityScore[]
  dnsStatus?: string
}

/**
 * Always produces a redacted diagnostic summary regardless of whether the IP
 * visibility eye toggle is currently revealed in the UI (§3.5 / BCD-01 §5).
 */
export const formatSanitizedDiagnosticReport = (
  input: FormatSanitizedReportInput,
): string => {
  const lines: string[] = [
    'Clash 3D Diagnostic Report (Sanitized)',
    `Timestamp: ${input.observedAtMs ? new Date(input.observedAtMs).toISOString() : 'N/A'}`,
    `Mode: ${input.mode}`,
    `Attribution: ${
      input.attributable && input.nodeTag
        ? `Confirmed node (${input.nodeTag})`
        : `Unattributed (${input.attributionReason})`
    }`,
    '',
    '[IP Observations]',
  ]

  for (const family of ['ipv4', 'ipv6'] as const) {
    const obs = input.ipObservations.find((entry) => entry.family === family)
    if (!obs) {
      lines.push(`- ${family.toUpperCase()}: Not detected`)
      continue
    }
    const riskText =
      obs.purity.score.riskScore !== null
        ? `risk=${obs.purity.score.riskScore}, purity=${obs.purity.score.convertedPurityScore ?? 'unknown'}`
        : 'risk=unknown'
    lines.push(
      `- ${family.toUpperCase()}: ${maskIpAddress(obs.normalizedIp, family)} | ${obs.country_code || 'N/A'} | ${obs.asn !== null ? `AS${obs.asn}` : 'AS N/A'} | type=${obs.purity.networkType.value} | reg=${obs.purity.registration.status} | ${riskText} | source=${obs.purity.score.provider ?? 'unknown'} (${obs.purity.score.basis}${obs.purity.score.scale ? `, ${obs.purity.score.scale}` : ''})`,
    )
  }

  lines.push('', '[Services]')
  if (input.services.length === 0) {
    lines.push('- None checked')
  } else {
    for (const svc of input.services) {
      const scopeTag =
        svc.goal === 'web_reachability' ? 'web_reachability' : 'feature'
      lines.push(
        `- ${svc.name} [${scopeTag}]: ${svc.outcome} | exit=${svc.exitEvidence.status}:${svc.exitEvidence.family}${svc.region ? ` (${svc.region})` : ''}${svc.latencyMs !== null ? ` ${svc.latencyMs}ms` : ''}`,
      )
    }
  }

  if (input.scores && input.scores.length > 0) {
    lines.push('', '[Quality Scores]')
    for (const score of input.scores) {
      const total = score.total !== null ? `${score.total}/100` : 'N/A'
      lines.push(
        `- ${score.family.toUpperCase()}: ${total} (L=${score.latencyScore !== null ? score.latencyScore.toFixed(1) : 'N/A'}, P=${score.purityScore !== null ? score.purityScore.toFixed(1) : 'N/A'}, S=${score.serviceScore !== null ? score.serviceScore.toFixed(1) : 'N/A'}, ${score.availableCount}/${score.functionalTotal} available${score.missingReasons.length ? `, missing=${score.missingReasons.join(',')}` : ''})`,
      )
    }
  }

  if (input.dnsStatus) {
    lines.push('', `[DNS Consistency] ${input.dnsStatus}`)
  }

  // Run sanitization exactly once over the assembled text to prevent double-redaction artifacts.
  return sanitizeSensitiveText(lines.join('\n'))
}
