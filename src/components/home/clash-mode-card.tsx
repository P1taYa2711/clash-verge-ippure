import {
  DirectionsRounded,
  LanguageRounded,
  MultipleStopRounded,
} from '@mui/icons-material'
import { Button, Stack, Typography } from '@mui/material'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { CLASH_MODES, type ClashMode } from '@/hooks/clash-mode'
import { useClashModeController } from '@/hooks/use-clash-mode-controller'

const MODE_ICONS: Record<ClashMode, ReactNode> = {
  rule: <MultipleStopRounded fontSize="small" />,
  global: <LanguageRounded fontSize="small" />,
  direct: <DirectionsRounded fontSize="small" />,
}

export const ClashModeCard = () => {
  const { t } = useTranslation()
  const { currentMode, isPending, onChangeMode } = useClashModeController()

  return (
    <Stack spacing={1}>
      <Stack
        direction="row"
        spacing={0.5}
        sx={{ p: 0.5, bgcolor: 'action.hover', borderRadius: 2 }}
      >
        {CLASH_MODES.map((mode) => (
          <Button
            key={mode}
            fullWidth
            disableElevation
            aria-pressed={currentMode === mode}
            startIcon={MODE_ICONS[mode]}
            color={currentMode === mode ? 'primary' : 'inherit'}
            variant={currentMode === mode ? 'contained' : 'text'}
            onClick={() => {
              if (currentMode !== mode) void onChangeMode(mode)
            }}
            sx={{
              minWidth: 0,
              px: 0.5,
              py: 1,
              borderRadius: 1.5,
              textTransform: 'none',
            }}
          >
            {t(`home.components.clashMode.labels.${mode}`)}
          </Button>
        ))}
      </Stack>
      {!currentMode && !isPending && (
        <Typography variant="caption" color="error" role="status">
          {t('home.components.clashMode.errors.communication')}
        </Typography>
      )}
    </Stack>
  )
}
