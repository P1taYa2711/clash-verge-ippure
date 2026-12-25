import { Alert, Stack, Typography } from '@mui/material'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { BaseDialog } from '@/components/base'
import {
  dismissLegacyMigration,
  getLegacyMigrationStatus,
  migrateLegacyConfig,
} from '@/services/cmds'
import { mutate } from '@/services/mutate'
import { showNotice } from '@/services/notice-service'
import { profilesQueryKey } from '@/services/profiles'
import { revalidateQueries, useQuery } from '@/services/query-client'

export const ConfigMigrationDialog = () => {
  const { t } = useTranslation()
  const [loading, setLoading] = useState(false)

  const { data: status } = useQuery({
    queryKey: ['legacyMigrationStatus'],
    queryFn: getLegacyMigrationStatus,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })

  const open = Boolean(status?.shouldPrompt)

  const handleMigrate = async () => {
    setLoading(true)
    try {
      const result = await mutate(() => migrateLegacyConfig(), {
        id: 'migrate-legacy-config',
        errorNotice: false,
      })
      await revalidateQueries([
        ['legacyMigrationStatus'],
        ['getVergeConfig'],
        profilesQueryKey,
      ])
      if (result.ok) {
        showNotice.success('layout.components.configMigration.success', {
          count: result.value.migratedFilesCount,
        })
      }
    } catch (error) {
      showNotice.error('layout.components.configMigration.failed', error)
    } finally {
      setLoading(false)
    }
  }

  const handleSkip = async () => {
    setLoading(true)
    try {
      await mutate(() => dismissLegacyMigration(), {
        id: 'dismiss-legacy-migration',
        errorNotice: false,
      })
      await revalidateQueries([['legacyMigrationStatus']])
    } catch (error) {
      showNotice.error('layout.components.configMigration.failed', error)
    } finally {
      setLoading(false)
    }
  }

  return (
    <BaseDialog
      open={open}
      title={t('layout.components.configMigration.title')}
      okBtn={t('layout.components.configMigration.migrate')}
      cancelBtn={t('layout.components.configMigration.skip')}
      loading={loading}
      disableOk={loading}
      disableCancel={loading}
      onOk={() => void handleMigrate()}
      onCancel={() => void handleSkip()}
    >
      <Stack spacing={1.5}>
        <Alert severity="info">
          {t('layout.components.configMigration.message', {
            count: status?.legacyProfileCount ?? 0,
          })}
        </Alert>
        {status?.legacyDir && (
          <Typography
            variant="caption"
            color="text.secondary"
            sx={{ wordBreak: 'break-all' }}
          >
            {status.legacyDir}
          </Typography>
        )}
      </Stack>
    </BaseDialog>
  )
}
