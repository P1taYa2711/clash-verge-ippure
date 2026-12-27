import type { ProxyNodeView, ProxyViewV1 } from '@/types/proxy-view'

export interface NodeIdentityEntry {
  recordId: string
  nodeKey: string
  sourceLabel: string
  ambiguous: boolean
}

const buildRawNodeFingerprint = (
  profileUid: string,
  node: ProxyNodeView,
): string => {
  const sourcePart =
    node.source.kind === 'provider'
      ? `provider:${node.source.providerName}:${node.source.proxyName}`
      : `core:${node.source.proxyName}`
  const dialerPart = node.dialerProxy ? `@${node.dialerProxy}` : ''
  const idPart = node.id ? `#${node.id}` : ''
  return `${profileUid}|${sourcePart}|${node.type}${dialerPart}${idPart}`
}

const formatSourceLabel = (node: ProxyNodeView): string =>
  node.source.kind === 'provider'
    ? `provider:${node.source.providerName}`
    : 'profile'

/**
 * Computes stable, restart-independent node keys scoped to a profile UID.
 * Display names, flags, ports, and core epochs are excluded from identity.
 * When two distinct records in the same view collapse to an identical fingerprint,
 * both are flagged `ambiguous: true` so scores/history are never cross-inherited.
 */
export const buildNodeIdentityMap = (
  profileUid: string | null | undefined,
  proxyView: ProxyViewV1 | null | undefined,
): Map<string, NodeIdentityEntry> => {
  const result = new Map<string, NodeIdentityEntry>()
  const uid = profileUid?.trim() || ''
  if (!uid || !proxyView) {
    return result
  }

  const fingerprintCounts = new Map<string, number>()
  const records = Object.values(proxyView.records)
  for (const node of records) {
    const fingerprint = buildRawNodeFingerprint(uid, node)
    fingerprintCounts.set(
      fingerprint,
      (fingerprintCounts.get(fingerprint) ?? 0) + 1,
    )
  }

  // Also detect duplicate display names within the same provider/profile source when
  // backend IDs are missing so indistinguishable nodes fail closed.
  const sourceNameCounts = new Map<string, number>()
  for (const node of records) {
    const key = `${uid}|${formatSourceLabel(node)}|${node.name}|${node.type}|${node.dialerProxy ?? ''}`
    sourceNameCounts.set(key, (sourceNameCounts.get(key) ?? 0) + 1)
  }

  for (const node of records) {
    const fingerprint = buildRawNodeFingerprint(uid, node)
    const sourceNameKey = `${uid}|${formatSourceLabel(node)}|${node.name}|${node.type}|${node.dialerProxy ?? ''}`
    const ambiguous =
      (fingerprintCounts.get(fingerprint) ?? 0) > 1 ||
      (!node.id && (sourceNameCounts.get(sourceNameKey) ?? 0) > 1)
    result.set(node.recordId, {
      recordId: node.recordId,
      nodeKey: ambiguous
        ? `${fingerprint}#ambig:${node.recordId}`
        : fingerprint,
      sourceLabel: formatSourceLabel(node),
      ambiguous,
    })
  }

  return result
}

export const resolveNodeIdentity = (
  profileUid: string | null | undefined,
  proxyView: ProxyViewV1 | null | undefined,
  node: ProxyNodeView,
): NodeIdentityEntry => {
  const map = buildNodeIdentityMap(profileUid, proxyView)
  const existing = map.get(node.recordId)
  if (existing) return existing

  const uid = profileUid?.trim() || ''
  if (!uid) {
    return {
      recordId: node.recordId,
      nodeKey: '',
      sourceLabel: formatSourceLabel(node),
      ambiguous: true,
    }
  }

  return {
    recordId: node.recordId,
    nodeKey: buildRawNodeFingerprint(uid, node),
    sourceLabel: formatSourceLabel(node),
    ambiguous: false,
  }
}
