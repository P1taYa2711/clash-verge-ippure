import { Box, Typography } from '@mui/material'
import { forwardRef, ReactNode } from 'react'

interface EnhancedCardProps {
  title: ReactNode
  icon: ReactNode
  action?: ReactNode
  children: ReactNode
  iconColor?: 'primary' | 'secondary' | 'error' | 'warning' | 'info' | 'success'
  minHeight?: number | string
  noContentPadding?: boolean
}

export const EnhancedCard = forwardRef<HTMLElement, EnhancedCardProps>(
  (
    {
      title,
      icon,
      iconColor = 'primary',
      action,
      children,
      minHeight,
      noContentPadding = false,
    },
    ref,
  ) => {
    const titleTruncateStyle = {
      minWidth: 0,
      maxWidth: '100%',
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap',
      display: 'block',
    }

    return (
      <Box
        className="cv-surface cv-glint"
        sx={{
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          borderRadius: '14px',
          backgroundColor: 'var(--cv-card-bg)',
          border: '1px solid var(--cv-border-color)',
          overflow: 'hidden',
        }}
        ref={ref}
      >
        <Box
          sx={{
            px: 2.25,
            pt: 1.75,
            pb: 1.25,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <Box
            sx={{
              display: 'flex',
              alignItems: 'center',
              gap: 1,
              minWidth: 0,
              flex: 1,
              overflow: 'hidden',
            }}
          >
            <Box
              sx={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: (theme) =>
                  theme.palette[iconColor][
                    theme.palette.mode === 'dark' ? 'light' : 'main'
                  ],
                background: 'color-mix(in srgb, currentColor 10%, transparent)',
                borderRadius: '9px',
                width: 30,
                height: 30,
                flexShrink: 0,
                '& svg': {
                  fontSize: 19,
                },
              }}
            >
              {icon}
            </Box>
            <Box sx={{ minWidth: 0, flex: 1 }}>
              {typeof title === 'string' ? (
                <Typography
                  variant="h6"
                  sx={{
                    ...titleTruncateStyle,
                    fontWeight: 600,
                    fontSize: '15px',
                    letterSpacing: '-0.01em',
                    color: 'text.primary',
                  }}
                  title={title}
                >
                  {title}
                </Typography>
              ) : (
                <Box sx={titleTruncateStyle}>{title}</Box>
              )}
            </Box>
          </Box>
          {action && <Box sx={{ ml: 1.5, flexShrink: 0 }}>{action}</Box>}
        </Box>
        <Box
          sx={{
            flex: 1,
            display: 'flex',
            flexDirection: 'column',
            px: noContentPadding ? 0 : 2.25,
            pb: noContentPadding ? 0 : 2,
            pt: noContentPadding ? 0 : 0.25,
            ...(minHeight && { minHeight }),
          }}
        >
          {children}
        </Box>
      </Box>
    )
  },
)
