import { afterEach, expect, it } from 'vitest'

import {
  clearServiceRequest,
  getServiceRequest,
  requestTunAccess,
} from './service-request'

afterEach(clearServiceRequest)

it('requests confirmation for portable Windows TUN without installing a service', () => {
  expect(requestTunAccess('portable', true)).toBe('confirm-restart')
  expect(getServiceRequest()).toBeNull()
})

it('never assumes an installed copy when distribution or elevation is unavailable', () => {
  expect(requestTunAccess(undefined, true)).toBe('unknown')
  expect(requestTunAccess('portable', false)).toBe('manual')
  expect(getServiceRequest()).toBeNull()
})

it('keeps the installed edition service flow and its TUN restore intent', () => {
  expect(requestTunAccess('installed', true)).toBe('service')
  expect(getServiceRequest()).toEqual({
    reason: 'tunNeedsService',
    restore: { enable_tun_mode: true },
  })
})
