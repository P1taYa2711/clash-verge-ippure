import { getConnections } from 'tauri-plugin-mihomo-api'

import type { ProxyViewV1 } from '@/types/proxy-view'

import type { ExitAttribution } from './diagnostic-types'
import { buildNodeIdentityMap } from './node-identity'

export interface ProbeRoute {
  chains: string[]
  provider: string
}

type Connection = NonNullable<
  Awaited<ReturnType<typeof getConnections>>['connections']
>[number]

// A one-use proxy username only travels over the local CONNECT hop. Never
// substitute it for real credentials or identify a request by hostname alone.
const matchProbe = (
  connections: readonly Connection[],
  tag: string,
  host: string,
  port: string,
): ProbeRoute | null => {
  const matches = connections.filter(
    ({ metadata: m }) =>
      m.inboundUser === tag &&
      m.host.toLowerCase() === host &&
      m.inboundPort === port &&
      m.destinationPort === '443' &&
      typeof m.network === 'string' &&
      m.network.toLowerCase() === 'tcp' &&
      (m.sourceIP === '127.0.0.1' || m.sourceIP === '::1'),
  )
  const hit = matches[0]
  if (matches.length !== 1 || !hit.chains.length) return null
  return { chains: hit.chains, provider: hit.providerChains?.[0] ?? '' }
}

export const watchProbe = (
  tag: string,
  url: string,
  port: string,
  signal: AbortSignal,
) => {
  const host = new URL(url).hostname
  let timer: ReturnType<typeof setTimeout> | undefined
  let stopped = false
  let route: ProbeRoute | null = null
  let attempts = 0
  const poll = async () => {
    if (stopped || signal.aborted) return
    try {
      const { connections } = await getConnections()
      if (stopped || signal.aborted) return
      route = matchProbe(connections ?? [], tag, host, port)
      attempts += 1
      if (!route && attempts < 16)
        timer = setTimeout(() => void poll(), Math.min(200, attempts * 25))
    } catch {
      // Failure to read the connection table must not fail the IP check.
    }
  }
  timer = setTimeout(() => void poll(), 15)
  return function finishTrace() {
    stopped = true
    clearTimeout(timer)
    return route
  }
}

export const resolveProbeRoute = (
  profile: string | null,
  view: ProxyViewV1,
  route: ProbeRoute,
): ExitAttribution | null => {
  // Mihomo returns the outbound first, followed by its selector groups.
  const [leaf, ...groups] = route.chains
  if (
    !leaf ||
    ['DIRECT', 'REJECT', 'REJECT-DROP', 'PASS', 'COMPATIBLE'].includes(
      leaf.toUpperCase(),
    )
  )
    return null
  const selectors = [view.global, ...view.groups]
  if (groups.some((name) => !selectors.some((group) => group?.name === name)))
    return null
  const group = selectors.find((g) => g?.name === groups[0])
  const matches = Object.values(view.records).filter((node) => {
    if (node.source.proxyName !== leaf && node.name !== leaf) return false
    if (route.provider)
      return (
        node.source.kind === 'provider' &&
        node.source.providerName === route.provider
      )
    // Compatible providers mirror core entries. Use the very same record as the selector UI.
    return group
      ? group.members.some(
          (m) => m.kind === 'node' && m.recordId === node.recordId,
        )
      : node.source.kind === 'core'
  })
  if (matches.length !== 1) return null
  const node = matches[0]
  if (node.dialerProxy) return null
  const entry = buildNodeIdentityMap(profile, view).get(node.recordId)
  if (!entry || entry.ambiguous) return null
  return {
    attributable: true,
    reason: 'confirmed',
    nodeKey: entry.nodeKey,
    recordId: node.recordId,
    nodeName: node.name,
    nodeType: node.type,
    sourceLabel: entry.sourceLabel,
    apiName: node.source.proxyName,
    providerName:
      node.source.kind === 'provider' ? node.source.providerName : null,
  }
}
