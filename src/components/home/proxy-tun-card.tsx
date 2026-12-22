import { Box, Button, Divider, Typography } from '@mui/material'
import { FC, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router'

import ProxyControlSwitches from '@/components/shared/proxy-control-switches'
import { useProxiesData } from '@/providers/app-data-context'
import delayManager from '@/services/delay'
import { showNotice } from '@/services/notice-service'
import { findCurrentGroupMember } from '@/types/proxy-view'

export const ProxyTunCard: FC = () => {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { proxyView } = useProxiesData()

  const activeNodeInfo = useMemo(() => {
    if (!proxyView) return null
    const primaryGroup =
      proxyView.groups.find((g) => g.type === 'Selector' && g.now) ??
      proxyView.groups.find((g) => g.now) ??
      proxyView.global
    if (!primaryGroup?.now) return null
    const currentMember = findCurrentGroupMember(proxyView, primaryGroup)?.member
    const delay = currentMember
      ? delayManager.getDelayFix(currentMember, primaryGroup.name)
      : -1
    return {
      groupName: primaryGroup.name,
      nodeName: primaryGroup.now,
      delay: delay > 0 ? delay : undefined,
    }
  }, [proxyView])

  const handleError = (err: unknown) => {
    showNotice.error(err)
  }

  return (
    <Box
      sx={{
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        height: '100%',
        gap: 1,
      }}
    >
      <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.75 }}>
        <ProxyControlSwitches
          label={t('settings.sections.system.toggles.systemProxy')}
          onError={handleError}
          noRightPadding
        />
        <Divider />
        <ProxyControlSwitches
          label={t('settings.sections.system.toggles.tunMode')}
          onError={handleError}
          noRightPadding
        />
      </Box>

      {activeNodeInfo && (
        <>
          <Divider />
          <Box
            sx={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 1,
              pt: 0.5,
            }}
          >
            <Typography
              variant="body2"
              sx={{ color: 'text.secondary', fontSize: '13px', flexShrink: 0 }}
            >
              {t('home.components.currentProxy.title')}
            </Typography>
            <Box
              sx={{
                display: 'flex',
                alignItems: 'center',
                gap: 1,
                minWidth: 0,
              }}
            >
              <Box
                sx={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 0.75,
                  px: 1.25,
                  py: 0.45,
                  borderRadius: '8px',
                  bgcolor: 'var(--cv-inset-bg)',
                  border: '1px solid var(--cv-border-color)',
                  minWidth: 0,
                }}
              >
                <Box
                  sx={{
                    width: 6,
                    height: 6,
                    borderRadius: '50%',
                    bgcolor: (theme) => (theme.palette.mode === 'dark' ? '#3B82F6' : '#34C759'),
                    flexShrink: 0,
                  }}
                />
                <Typography
                  variant="body2"
                  noWrap
                  sx={{
                    fontSize: '12.5px',
                    fontWeight: 500,
                    color: 'text.primary',
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  {activeNodeInfo.nodeName}
                  {activeNodeInfo.delay ? ` · ${activeNodeInfo.delay} ms` : ''}
                </Typography>
              </Box>
              <Button
                size="small"
                variant="outlined"
                onClick={() => navigate('/proxies')}
                sx={{
                  minWidth: 'auto',
                  px: 1.25,
                  py: 0.35,
                  fontSize: '12px',
                  color: 'text.primary',
                  borderColor: 'var(--cv-border-strong)',
                  bgcolor: 'var(--cv-inset-bg)',
                  '&:hover': {
                    borderColor: 'primary.main',
                    bgcolor: 'var(--cv-hover-bg)',
                  },
                }}
              >
                {t('proxies.page.title.default')}
              </Button>
            </Box>
          </Box>
        </>
      )}
    </Box>
  )
}
