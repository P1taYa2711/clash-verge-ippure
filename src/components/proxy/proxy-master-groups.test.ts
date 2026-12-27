import { expect, test } from 'vitest'

import type { ProxyGroupView, ProxyViewV1 } from '@/types/proxy-view'

import { selectMasterGroups } from './proxy-master-groups'

const group = (name: string): ProxyGroupView => ({
  name,
  type: 'Selector',
  history: [],
  members: [],
  udp: false,
  xudp: false,
  tfo: false,
  mptcp: false,
  smux: false,
})

const selection = group('Location')
const ai = group('AI services')
const hidden = { ...group('Internal'), hidden: true }
const global: ProxyGroupView = {
  ...group('GLOBAL'),
  now: selection.name,
  members: [{ kind: 'group', name: selection.name }],
}
const view: ProxyViewV1 = {
  schemaVersion: 1,
  orderSource: 'runtime',
  providerState: 'ready',
  direct: null,
  global,
  groups: [selection, hidden, ai],
  records: {},
  standalone: [],
  providers: [],
}

test('global mode lists all visible profile groups regardless of the selected route', () => {
  expect(selectMasterGroups(view, 'global')).toEqual([global, selection, ai])
  const direct = { ...global, now: 'DIRECT', members: [] }
  expect(selectMasterGroups({ ...view, global: direct }, 'global')).toEqual([
    direct,
    selection,
    ai,
  ])
  expect(selectMasterGroups({ ...view, global: null }, 'global')).toEqual([
    selection,
    ai,
  ])
})

test('rule and direct modes keep their existing groups and GLOBAL fallback', () => {
  expect(selectMasterGroups(view, 'rule')).toEqual([selection, ai])
  expect(selectMasterGroups({ ...view, groups: [] }, 'rule')).toEqual([global])
  expect(selectMasterGroups(view, 'direct')).toEqual([global, selection])
})
