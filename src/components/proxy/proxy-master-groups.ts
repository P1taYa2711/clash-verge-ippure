import {
  findCurrentGroupMember,
  type ProxyGroupView,
  type ProxyViewV1,
} from '@/types/proxy-view'

export const selectMasterGroups = (
  view: ProxyViewV1,
  mode: string,
): ProxyGroupView[] => {
  const { global, groups } = view
  if (mode === 'global' || mode === 'rule') {
    // GLOBAL determines routing, not which profile groups are available to edit.
    const visible = groups.filter((group) => !group.hidden)
    if (mode === 'global' && global) return [global, ...visible]
    if (!groups.length && global && !global.hidden) return [global]
    return visible
  }

  // Preserve the existing direct-mode view.
  if (!global) return []
  const current = findCurrentGroupMember(view, global)?.member
  return current?.kind === 'group' ? [global, current.group] : [global]
}
