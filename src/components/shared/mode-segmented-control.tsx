import { Box } from '@mui/material'
import { useTranslation } from 'react-i18next'

import { CLASH_MODES } from '@/hooks/clash-mode'
import { useClashModeController } from '@/hooks/use-clash-mode-controller'

interface ModeSegmentedControlProps {
  onBeforeChange?: () => void
}

export const ModeSegmentedControl = ({
  onBeforeChange,
}: ModeSegmentedControlProps) => {
  const { t } = useTranslation()
  const { currentMode, onChangeMode } = useClashModeController()

  if (!currentMode) return null

  return (
    <Box
      role="tablist"
      aria-label={t('home.page.cards.proxyMode')}
      sx={{
        display: 'inline-flex',
        alignItems: 'center',
        p: '3px',
        borderRadius: '999px',
        bgcolor: 'var(--cv-segment-bg)',
        border: '1px solid var(--cv-border-color)',
        backdropFilter: 'blur(12px)',
        gap: '2px',
      }}
    >
      {CLASH_MODES.map((mode) => {
        const active = mode === currentMode
        return (
          <Box
            key={mode}
            component="button"
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => {
              onBeforeChange?.()
              void onChangeMode(mode)
            }}
            sx={{
              appearance: 'none',
              border: 'none',
              cursor: 'pointer',
              px: 2.25,
              py: 0.55,
              minWidth: 64,
              borderRadius: '999px',
              fontFamily: 'inherit',
              fontSize: '13px',
              fontWeight: active ? 600 : 500,
              lineHeight: 1.3,
              color: active ? 'text.primary' : 'text.secondary',
              bgcolor: active ? 'var(--cv-segment-active-bg)' : 'transparent',
              boxShadow: active
                ? '0 1px 3px rgba(0, 0, 0, 0.14), 0 0 0 0.5px var(--cv-border-strong)'
                : 'none',
              transition: 'all 0.18s ease',
              '&:hover': {
                color: 'text.primary',
              },
            }}
          >
            {t(`proxies.page.modes.${mode}`)}
          </Box>
        )
      })}
    </Box>
  )
}
