import { useCallback, useMemo, useSyncExternalStore } from 'react'

import { useProfiles } from '@/hooks/use-profiles'
import { useProxiesData } from '@/providers/app-data-context'
import delayManager from '@/services/delay'
import { diagnosticController } from '@/services/diagnostic-controller'
import type {
  NodeDiagnosticSnapshot,
  NodeQualityScore,
  NodeScoreBaseline,
} from '@/services/diagnostic-types'
import { buildNodeIdentityMap } from '@/services/node-identity'
import { computeNodeQualityScore } from '@/services/node-scoring'
import type { ResolvedProxyMember } from '@/types/proxy-view'

export interface NodeQualityLookup {
  nodeKey: string | null
  ambiguous: boolean
  isFavorite: boolean
  snapshot: NodeDiagnosticSnapshot | null
  score: NodeQualityScore | null
}

export const useNodeQuality = (family: 'ipv4' | 'ipv6' = 'ipv4') => {
  const { current } = useProfiles()
  const { proxyView } = useProxiesData()
  const diag = useSyncExternalStore(
    diagnosticController.subscribe,
    diagnosticController.getSnapshot,
  )

  const profileUid = current?.uid ?? null
  const identityMap = useMemo(
    () => buildNodeIdentityMap(profileUid, proxyView),
    [profileUid, proxyView],
  )

  const targetNameMap = useMemo(
    () => new Map(diag.targets.map((target) => [target.id, target.name])),
    [diag.targets],
  )

  const webTargetIds = useMemo(
    () =>
      diag.targets
        .filter((target) => target.goal === 'web_reachability')
        .map((target) => target.id),
    [diag.targets],
  )

  const activeBaseline: NodeScoreBaseline = useMemo(() => {
    const activeFamilyObs = diag.ipObservations.find(
      (obs) => obs.family === family,
    )
    return {
      family,
      targetSetKey: diag.targetSetKey,
      selectedFunctionalTargetIds: diag.selectedTargetIds,
      delayTestUrl: diag.delayTestUrl,
      scoreProvider: activeFamilyObs?.purity.score.provider ?? null,
      scoreScale: activeFamilyObs?.purity.score.scale ?? null,
    }
  }, [
    diag.delayTestUrl,
    diag.ipObservations,
    diag.selectedTargetIds,
    diag.targetSetKey,
    family,
  ])

  const lookupMember = useCallback(
    (member: ResolvedProxyMember, groupName: string): NodeQualityLookup => {
      if (member.kind !== 'node') {
        return {
          nodeKey: null,
          ambiguous: false,
          isFavorite: false,
          snapshot: null,
          score: null,
        }
      }
      const entry = identityMap.get(member.node.recordId)
      const nodeKey = entry?.nodeKey ?? null
      const ambiguous = Boolean(entry?.ambiguous)
      const isFavorite =
        !ambiguous && nodeKey !== null && nodeKey in diag.favorites
      const snapshot =
        !ambiguous && nodeKey ? (diag.nodeSnapshots[nodeKey] ?? null) : null
      if (!snapshot) {
        return { nodeKey, ambiguous, isFavorite, snapshot: null, score: null }
      }
      const effectiveUrl = delayManager.getUrl(groupName) || diag.delayTestUrl
      const isCurrentContext =
        snapshot.identityKey === diag.context?.identityKey
      const delaySamples = isCurrentContext
        ? delayManager.getRecentSamples(member, groupName, effectiveUrl)
        : []
      const mergedSamples = [
        ...new Set([...snapshot.delaySamples, ...delaySamples]),
      ]
      const score = computeNodeQualityScore({
        family,
        attribution: snapshot.attribution,
        ipObservations: snapshot.ipObservations,
        serviceResults: snapshot.serviceResults,
        selectedFunctionalTargetIds: diag.selectedTargetIds,
        selectedWebTargetIds: webTargetIds,
        delaySamples: mergedSamples,
        delayTestUrl: effectiveUrl,
        expectedBaseline: activeBaseline,
      })
      return { nodeKey, ambiguous, isFavorite, snapshot, score }
    },
    [
      activeBaseline,
      diag.context?.identityKey,
      diag.delayTestUrl,
      diag.favorites,
      diag.nodeSnapshots,
      diag.selectedTargetIds,
      family,
      identityMap,
      webTargetIds,
    ],
  )

  const toggleMemberFavorite = useCallback(
    (member: ResolvedProxyMember) => {
      if (member.kind !== 'node' || !profileUid) return
      const entry = identityMap.get(member.node.recordId)
      if (!entry || entry.ambiguous || !entry.nodeKey) return
      diagnosticController.toggleFavorite({
        nodeKey: entry.nodeKey,
        profileUid,
        name: member.node.name,
      })
    },
    [identityMap, profileUid],
  )

  return {
    diag,
    profileUid,
    targetNameMap,
    activeBaseline,
    lookupMember,
    toggleMemberFavorite,
  }
}
