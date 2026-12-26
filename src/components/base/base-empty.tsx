import { InboxRounded } from '@mui/icons-material'
import { Box, Typography } from '@mui/material'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import type { TranslationKey } from '@/types/generated/i18n-keys'

interface Props {
  text?: ReactNode
  textKey?: TranslationKey
  extra?: ReactNode
}

export const BaseEmpty = ({
  text,
  textKey = 'shared.statuses.empty',
  extra,
}: Props) => {
  const { t } = useTranslation()

  const resolvedText: ReactNode = text !== undefined ? text : t(textKey)

  return (
    <Box
      sx={{
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        color: 'text.secondary',
        gap: 1.5,
      }}
    >
      <InboxRounded
        sx={{
          fontSize: 32,
          padding: '12px',
          borderRadius: '18px',
          color: 'var(--cv-accent)',
          backgroundColor: 'var(--cv-pill-active-bg)',
        }}
      />
      <Typography sx={{ fontSize: 14 }}>{resolvedText}</Typography>
      {extra}
    </Box>
  )
}
