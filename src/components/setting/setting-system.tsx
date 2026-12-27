import { Box, Button } from '@mui/material'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Switch, TooltipIcon, switchChangeValue } from '@/components/base'
import ProxyControlSwitches from '@/components/shared/proxy-control-switches'
import { useVerge } from '@/hooks/use-verge'
import {
  cleanupPortableAutoLaunch,
  getPortableAutoLaunchStatus,
} from '@/services/cmds'
import { showNotice } from '@/services/notice-service'
import { revalidateQueries, useQuery } from '@/services/query-client'

import { GuardState } from './mods/guard-state'
import { SettingList, SettingItem } from './mods/setting-comp'

interface Props {
  onError?: (err: Error) => void
}

const SettingSystem = ({ onError }: Props) => {
  const { t } = useTranslation()
  const [cleaning, setCleaning] = useState(false)

  const { verge, mutateVerge, patchVerge } = useVerge()
  const { data: portableAutoLaunch } = useQuery({
    queryKey: ['portableAutoLaunchStatus'],
    queryFn: getPortableAutoLaunchStatus,
    staleTime: 30_000,
    refetchOnWindowFocus: false,
  })

  const { enable_auto_launch, enable_silent_start } = verge ?? {}
  const isPortable = Boolean(portableAutoLaunch?.isPortable)
  const hasPortableResidue = Boolean(
    portableAutoLaunch?.hasRegistryEntry ||
      portableAutoLaunch?.hasUserTask ||
      portableAutoLaunch?.hasAdminTask,
  )

  const onChangeData = (patch: Partial<IVergeConfig>) => {
    mutateVerge((prev) => ({ ...prev, ...patch }))
  }

  const handleCleanupPortableAutoLaunch = async () => {
    setCleaning(true)
    try {
      const report = await cleanupPortableAutoLaunch()
      await revalidateQueries([
        ['portableAutoLaunchStatus'],
        ['getVergeConfig'],
      ])
      if (report.requiresAdminForElevatedTask) {
        showNotice.warning(
          'settings.sections.system.notifications.portableAutoLaunch.requiresAdmin',
          0,
        )
      } else if (
        report.removedRegistryEntries > 0 ||
        report.removedScheduledTasks > 0
      ) {
        showNotice.success(
          'settings.sections.system.notifications.portableAutoLaunch.cleaned',
          {
            registry: report.removedRegistryEntries,
            tasks: report.removedScheduledTasks,
          },
        )
      } else {
        showNotice.info(
          'settings.sections.system.notifications.portableAutoLaunch.noneFound',
        )
      }
    } catch (error) {
      showNotice.error(
        'settings.sections.system.notifications.portableAutoLaunch.failed',
        error,
      )
    } finally {
      setCleaning(false)
    }
  }

  return (
    <SettingList title={t('settings.sections.system.title')}>
      <Box data-setting-target="settings.sections.system.toggles.tunMode">
        <ProxyControlSwitches
          label={t('settings.sections.system.toggles.tunMode')}
          onError={onError}
        />
      </Box>

      <Box data-setting-target="settings.sections.system.toggles.systemProxy">
        <ProxyControlSwitches
          label={t('settings.sections.system.toggles.systemProxy')}
          onError={onError}
        />
      </Box>

      <SettingItem
        data-setting-target="settings.sections.system.fields.autoLaunch"
        label={t('settings.sections.system.fields.autoLaunch')}
        extra={
          isPortable ? (
            <TooltipIcon
              title={t('settings.sections.system.tooltips.portableAutoLaunch')}
              sx={{ opacity: '0.7' }}
            />
          ) : undefined
        }
      >
        <GuardState
          value={enable_auto_launch ?? false}
          valueProps="checked"
          onCatch={onError}
          onFormat={switchChangeValue}
          onChange={(e) => {
            onChangeData({ enable_auto_launch: e })
          }}
          onGuard={async (e) => {
            try {
              await patchVerge({ enable_auto_launch: e })
              await revalidateQueries([['portableAutoLaunchStatus']])
              return Promise.resolve()
            } catch (error) {
              // 如果出错，恢复原始状态
              onChangeData({ enable_auto_launch: !e })
              return Promise.reject(error)
            }
          }}
        >
          <Switch edge="end" />
        </GuardState>
      </SettingItem>

      {isPortable && hasPortableResidue && (
        <SettingItem
          label={t(
            'settings.sections.system.actions.cleanupPortableAutoLaunch',
          )}
        >
          <Button
            size="small"
            variant="outlined"
            color="warning"
            disabled={cleaning}
            onClick={() => void handleCleanupPortableAutoLaunch()}
          >
            {t('settings.sections.system.actions.cleanupPortableAutoLaunch')}
          </Button>
        </SettingItem>
      )}

      <SettingItem
        data-setting-target="settings.sections.system.fields.silentStart"
        label={t('settings.sections.system.fields.silentStart')}
        extra={
          <TooltipIcon
            title={t('settings.sections.system.tooltips.silentStart')}
            sx={{ opacity: '0.7' }}
          />
        }
      >
        <GuardState
          value={enable_silent_start ?? false}
          valueProps="checked"
          onCatch={onError}
          onFormat={switchChangeValue}
          onChange={(e) => onChangeData({ enable_silent_start: e })}
          onGuard={(e) => patchVerge({ enable_silent_start: e })}
        >
          <Switch edge="end" />
        </GuardState>
      </SettingItem>
    </SettingList>
  )
}

export default SettingSystem
