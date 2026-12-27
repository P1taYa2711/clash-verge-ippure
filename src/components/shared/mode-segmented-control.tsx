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
      className="cv-segments"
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
              position: 'relative',
              padding: '6px 12px',
              minWidth: 64,
              borderRadius: '999px',
              fontFamily: 'inherit',
              fontSize: '13px',
              fontWeight: active ? 600 : 500,
              lineHeight: 1.3,
              color: active ? 'text.primary' : 'text.secondary',
              bgcolor: 'transparent',
              whiteSpace: 'nowrap',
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
