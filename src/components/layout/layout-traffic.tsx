import {
  ArrowDownwardRounded,
  ArrowUpwardRounded,
  ErrorOutlineRounded,
} from '@mui/icons-material'
import { Box, Typography } from '@mui/material'
import { useEffect, useRef } from 'react'
import { ErrorBoundary } from 'react-error-boundary'
import { useTranslation } from 'react-i18next'

import { useMemoryData } from '@/hooks/use-memory-data'
import { useTrafficData } from '@/hooks/use-traffic-data'
import { useVerge } from '@/hooks/use-verge'
import { useVisibility } from '@/hooks/use-visibility'
import parseTraffic from '@/utils/parse-traffic'

import { TrafficGraph, type TrafficRef } from './traffic-graph'

const TrafficUnavailableFallback = () => {
  const { t } = useTranslation()

  return (
    <Box
      sx={{
        p: 1,
        minHeight: 48,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        bgcolor: 'var(--cv-inset-bg)',
        borderRadius: '10px',
        color: 'text.secondary',
      }}
    >
      <ErrorOutlineRounded sx={{ mr: 0.75, fontSize: 16 }} />
      <Typography variant="caption">
        {t('shared.feedback.errors.trafficUnavailable')}
      </Typography>
    </Box>
  )
}

export const LayoutTraffic = () => {
  const { t } = useTranslation()
  const { verge } = useVerge()

  const trafficGraph = verge?.traffic_graph ?? false
  const displayMemory = verge?.enable_memory_usage ?? true

  const trafficRef = useRef<TrafficRef>(null)
  const pageVisible = useVisibility()

  const {
    response: { data: traffic },
  } = useTrafficData({ enabled: pageVisible })
  const {
    response: { data: memory },
  } = useMemoryData({ enabled: displayMemory && pageVisible })

  useEffect(() => {
    if (trafficRef.current) {
      trafficRef.current.appendData({
        up: traffic?.up || 0,
        down: traffic?.down || 0,
        upTotal: traffic?.upTotal || 0,
        downTotal: traffic?.downTotal || 0,
      })
    }
  }, [traffic])

  const [up, upUnit] = parseTraffic(traffic?.up || 0)
  const [down, downUnit] = parseTraffic(traffic?.down || 0)
  const [inuse, inuseUnit] = parseTraffic(memory?.inuse || 0)

  return (
    <ErrorBoundary
      FallbackComponent={TrafficUnavailableFallback}
      onError={(error, errorInfo) =>
        console.error('[LayoutTraffic]', error, errorInfo)
      }
    >
      <Box
        sx={{
          borderRadius: '12px',
          bgcolor: 'var(--cv-card-bg)',
          border: '1px solid var(--cv-border-color)',
          px: 1.25,
          py: 1,
        }}
      >
        {trafficGraph && pageVisible && (
          <div
            style={{ width: '100%', height: 42, marginBottom: 6 }}
            onClick={trafficRef.current?.toggleStyle}
          >
            <TrafficGraph ref={trafficRef} />
          </div>
        )}

        <Box
          sx={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 0.75,
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          <Box
            title={t('home.components.traffic.metrics.downloadSpeed')}
            sx={{ display: 'flex', alignItems: 'center', gap: 0.35, minWidth: 0 }}
          >
            <ArrowDownwardRounded
              sx={{
                fontSize: 13,
                color: (traffic?.down || 0) > 0 ? 'primary.main' : 'text.disabled',
              }}
            />
            <Typography
              component="span"
              sx={{
                fontSize: '11.5px',
                fontWeight: 600,
                color: 'text.primary',
                whiteSpace: 'nowrap',
              }}
            >
              {down} {downUnit}/s
            </Typography>
          </Box>

          <Box
            title={t('home.components.traffic.metrics.uploadSpeed')}
            sx={{ display: 'flex', alignItems: 'center', gap: 0.35, minWidth: 0 }}
          >
            <ArrowUpwardRounded
              sx={{
                fontSize: 13,
                color: (traffic?.up || 0) > 0 ? 'success.main' : 'text.disabled',
              }}
            />
            <Typography
              component="span"
              sx={{
                fontSize: '11.5px',
                fontWeight: 600,
                color: 'text.primary',
                whiteSpace: 'nowrap',
              }}
            >
              {up} {upUnit}/s
            </Typography>
          </Box>
        </Box>

        {displayMemory && (
          <Box
            title={t('home.components.traffic.metrics.memoryUsage')}
            sx={{
              mt: 0.6,
              pt: 0.6,
              borderTop: '1px solid var(--divider-color)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            <Typography
              component="span"
              sx={{
                fontSize: '11px',
                color: 'text.secondary',
                fontWeight: 500,
              }}
            >
              {t('home.components.traffic.metrics.memoryUsage')}: {inuse} {inuseUnit}
            </Typography>
          </Box>
        )}
      </Box>
    </ErrorBoundary>
  )
}
