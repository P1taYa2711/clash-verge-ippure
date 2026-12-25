import {
  check,
  type CheckOptions,
  type Update,
} from '@tauri-apps/plugin-updater'

import { type AppUpdatePolicy, getAppUpdatePolicy } from '@/services/cmds'

export type UpdateCheckOutcome =
  | { status: 'checked'; update: Update | null; policy: AppUpdatePolicy }
  | { status: 'disabled'; update: null; policy: AppUpdatePolicy }

export const getUpdateDisabledNoticeKey = (
  reason: AppUpdatePolicy['disabledReason'],
) => {
  if (reason === 'portable_manual_only') {
    return 'settings.components.verge.advanced.notifications.updatePortableManualOnly'
  }
  if (reason === 'upstream_channel_blocked') {
    return 'settings.components.verge.advanced.notifications.updateUpstreamBlocked'
  }
  return 'settings.components.verge.advanced.notifications.updateChannelNotConfigured'
}

// The plugin's version comparator is overridden in src-tauri/src/lib.rs, so an update
// returned by `check` is already installable and needs no extra filtering here.
export const checkForUpdateWithPolicy = async (
  options?: CheckOptions,
): Promise<UpdateCheckOutcome> => {
  const policy = await getAppUpdatePolicy()
  if (!policy.appUpdateEnabled) {
    return { status: 'disabled', update: null, policy }
  }
  const update = await check(options ?? {})
  return { status: 'checked', update, policy }
}

export const checkForUpdate = async (
  options?: CheckOptions,
): Promise<Update | null> => {
  const outcome = await checkForUpdateWithPolicy(options)
  return outcome.status === 'checked' ? outcome.update : null
}
