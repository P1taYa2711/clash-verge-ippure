import type { UnlockItem } from '@/services/cmds'
import { normalizeCustomTargetUrl } from '@/utils/custom-url'

export interface CustomUnlockTarget {
  name: string
  url: string
}

type LegacyUnlockItem = Pick<
  UnlockItem,
  'name' | 'status' | 'region' | 'check_time'
>

export type UnlockDisplayItem = LegacyUnlockItem & {
  url?: string
  isCustom?: boolean
}

const normalizeUnlockName = (name: string) => name.trim().toLowerCase()

export const formatDisplayHost = (rawUrl?: string): string => {
  if (!rawUrl) return ''
  try {
    const parsed = new URL(rawUrl)
    const path = parsed.pathname === '/' ? '' : parsed.pathname
    return `${parsed.host}${path}`
  } catch {
    return ''
  }
}

const getStatusPriority = (status: string) => (status === 'Pending' ? 0 : 1)

const mergeOptionalFields = (
  preferred: LegacyUnlockItem,
  fallback: LegacyUnlockItem,
) => ({
  ...preferred,
  region: preferred.region ?? fallback.region,
  check_time: preferred.check_time ?? fallback.check_time,
})

const dedupeUnlockItems = (items: LegacyUnlockItem[]): LegacyUnlockItem[] => {
  const map = new Map<string, LegacyUnlockItem>()

  items.forEach((item) => {
    const key = normalizeUnlockName(item.name)
    const existing = map.get(key)

    if (!existing) {
      map.set(key, item)
      return
    }

    const existingPriority = getStatusPriority(existing.status)
    const itemPriority = getStatusPriority(item.status)

    if (itemPriority > existingPriority) {
      map.set(key, mergeOptionalFields(item, existing))
      return
    }

    if (itemPriority < existingPriority) {
      map.set(key, mergeOptionalFields(existing, item))
      return
    }

    map.set(key, mergeOptionalFields(item, existing))
  })

  return Array.from(map.values())
}

export const parseStoredCustomTargets = (
  raw: string | null,
): CustomUnlockTarget[] => {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []

    const seen = new Set<string>()
    const result: CustomUnlockTarget[] = []
    for (const entry of parsed) {
      if (!entry || typeof entry !== 'object') continue
      const record = entry as Record<string, unknown>
      const name = typeof record.name === 'string' ? record.name.trim() : ''
      const url =
        typeof record.url === 'string'
          ? normalizeCustomTargetUrl(record.url)
          : null
      if (!name || !url) continue
      const key = normalizeUnlockName(name)
      if (seen.has(key)) continue
      seen.add(key)
      result.push({ name, url })
    }
    return result
  } catch {
    return []
  }
}

export const mergeUnlockItems = (
  builtinItems: LegacyUnlockItem[],
  customTargets: CustomUnlockTarget[],
  storedResults: LegacyUnlockItem[],
): UnlockDisplayItem[] => {
  const existingMap = new Map(
    dedupeUnlockItems(storedResults).map((item) => [
      normalizeUnlockName(item.name),
      item,
    ]),
  )

  const builtinNames = new Set(
    builtinItems.map((item) => normalizeUnlockName(item.name)),
  )

  const mergedBuiltins: UnlockDisplayItem[] = builtinItems.map((item) => {
    const matched = existingMap.get(normalizeUnlockName(item.name))
    return matched ? { ...matched, name: item.name } : item
  })

  const mergedCustoms: UnlockDisplayItem[] = customTargets
    .filter((target) => !builtinNames.has(normalizeUnlockName(target.name)))
    .map((target) => {
      const matched = existingMap.get(normalizeUnlockName(target.name))
      return {
        name: target.name,
        status: matched?.status ?? 'Pending',
        region: matched?.region ?? null,
        check_time: matched?.check_time ?? null,
        url: target.url,
        isCustom: true,
      }
    })

  return [...mergedBuiltins, ...mergedCustoms]
}
