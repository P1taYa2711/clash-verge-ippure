import { Box } from '@mui/material'
import React, { ReactNode } from 'react'

import { BaseErrorBoundary } from './base-error-boundary'

interface Props {
  title?: React.ReactNode
  center?: React.ReactNode // optional centered toolbar control (e.g. segmented mode bar)
  header?: React.ReactNode // trailing actions on the right
  contentStyle?: React.CSSProperties
  children?: ReactNode
  full?: boolean
}

export const BasePage: React.FC<Props> = (props) => {
  const { title, center, header, contentStyle, full, children } = props

  return (
    <BaseErrorBoundary>
      <div className="base-page">
        <header data-tauri-drag-region="true" style={{ userSelect: 'none' }}>
          <Box
            sx={{
              display: 'flex',
              alignItems: 'center',
              minWidth: 0,
              flex: center ? '1 1 0' : '1 1 auto',
            }}
            data-tauri-drag-region="true"
          >
            <h1 className="cv-heading" data-tauri-drag-region="true">
              {title}
            </h1>
          </Box>

          {center && (
            <Box
              sx={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
                px: 1.5,
              }}
            >
              {center}
            </Box>
          )}

          <Box
            sx={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'flex-end',
              flex: center ? '1 1 0' : '0 1 auto',
              gap: 0.5,
            }}
          >
            {header}
          </Box>
        </header>

        <div
          className={full ? 'base-container no-padding' : 'base-container'}
          style={{ backgroundColor: 'var(--cv-canvas-bg)' }}
        >
          <section
            style={{
              backgroundColor: 'var(--cv-canvas-bg)',
            }}
          >
            <div className="base-content" style={contentStyle}>
              {children}
            </div>
          </section>
        </div>
      </div>
    </BaseErrorBoundary>
  )
}
