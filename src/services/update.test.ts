import { beforeEach, describe, expect, it, vi } from 'vitest'

const checkMock = vi.fn()
const getAppUpdatePolicyMock = vi.fn()

vi.mock('@tauri-apps/plugin-updater', () => ({
  check: (...args: unknown[]) => checkMock(...args),
}))

vi.mock('@/services/cmds', () => ({
  getAppUpdatePolicy: (...args: unknown[]) => getAppUpdatePolicyMock(...args),
}))

import {
  checkForUpdate,
  checkForUpdateWithPolicy,
  getUpdateDisabledNoticeKey,
} from './update'

const RELEASES_URL = 'https://github.com/P1taYa2711/clash-verge-ippure/releases'

describe('checkForUpdateWithPolicy', () => {
  beforeEach(() => {
    checkMock.mockReset()
    getAppUpdatePolicyMock.mockReset()
  })

  it('never calls updater check in portable mode', async () => {
    getAppUpdatePolicyMock.mockResolvedValue({
      distribution: 'portable',
      appUpdateEnabled: false,
      autoCheckAllowed: false,
      disabledReason: 'portable_manual_only',
      releasesUrl: RELEASES_URL,
    })

    const outcome = await checkForUpdateWithPolicy()
    expect(outcome.status).toBe('disabled')
    expect(outcome.update).toBeNull()
    expect(checkMock).not.toHaveBeenCalled()
    expect(getUpdateDisabledNoticeKey(outcome.policy.disabledReason)).toBe(
      'settings.components.verge.advanced.notifications.updatePortableManualOnly',
    )
  })

  it('never calls updater check when channel is unconfigured', async () => {
    getAppUpdatePolicyMock.mockResolvedValue({
      distribution: 'installed',
      appUpdateEnabled: false,
      autoCheckAllowed: false,
      disabledReason: 'channel_not_configured',
      releasesUrl: RELEASES_URL,
    })

    const update = await checkForUpdate()
    expect(update).toBeNull()
    expect(checkMock).not.toHaveBeenCalled()
    expect(getUpdateDisabledNoticeKey('channel_not_configured')).toBe(
      'settings.components.verge.advanced.notifications.updateChannelNotConfigured',
    )
  })

  it('never calls updater check when upstream channel is blocked', async () => {
    getAppUpdatePolicyMock.mockResolvedValue({
      distribution: 'installed',
      appUpdateEnabled: false,
      autoCheckAllowed: false,
      disabledReason: 'upstream_channel_blocked',
      releasesUrl: RELEASES_URL,
    })

    const outcome = await checkForUpdateWithPolicy()
    expect(outcome.status).toBe('disabled')
    expect(checkMock).not.toHaveBeenCalled()
    expect(getUpdateDisabledNoticeKey(outcome.policy.disabledReason)).toBe(
      'settings.components.verge.advanced.notifications.updateUpstreamBlocked',
    )
  })

  it('calls updater check once when an independent installed channel is enabled', async () => {
    const fakeUpdate = { available: true, version: '2.6.2' }
    getAppUpdatePolicyMock.mockResolvedValue({
      distribution: 'installed',
      appUpdateEnabled: true,
      autoCheckAllowed: true,
      disabledReason: null,
      releasesUrl: RELEASES_URL,
    })
    checkMock.mockResolvedValue(fakeUpdate)

    const outcome = await checkForUpdateWithPolicy({ timeout: 5000 })
    expect(outcome.status).toBe('checked')
    expect(outcome.update).toBe(fakeUpdate)
    expect(checkMock).toHaveBeenCalledTimes(1)
    expect(checkMock).toHaveBeenCalledWith({ timeout: 5000 })
  })
})
