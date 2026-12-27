import {
  LocationOnOutlined,
  MoreHorizOutlined,
  RefreshOutlined,
  ShieldOutlined,
  VisibilityOffOutlined,
  VisibilityOutlined,
} from '@mui/icons-material'
import {
  Box,
  Button,
  Chip,
  FormControlLabel,
  IconButton,
  LinearProgress,
  Skeleton,
  Tooltip,
  Typography,
} from '@mui/material'
import {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useState,
  useSyncExternalStore,
} from 'react'
import { useTranslation } from 'react-i18next'

import { Switch } from '@/components/base'
import { useLocalStorage } from '@/hooks/use-local-storage'
import { useVisibility } from '@/hooks/use-visibility'
import type {
  IpInfo,
  IpNetworkTypeValue,
  IpPurityLevel,
  IpRegistrationStatus,
} from '@/services/api'
import { diagnosticController } from '@/services/diagnostic-controller'
import { DIAGNOSTIC_COMPARABLE_WINDOW_MS } from '@/services/diagnostic-types'
import {
  type IpCheckContext,
  ipCheckController,
} from '@/services/ip-check-controller'
import { countryCodeToFlag, FLAG_EMOJI_FONT_FAMILY } from '@/utils/country-flag'

import { EnhancedCard } from './enhanced-card'
import { IpHealthReportDialog } from './ip-health-report-dialog'

const TICK_INTERVAL_MS = 5_000

const PURITY_TEXT_COLOR_MAP: Record<IpPurityLevel, string> = {
  pure: 'success.main',
  low: 'info.main',
  medium: 'warning.main',
  high: 'error.main',
  unknown: 'text.secondary',
}

const PURITY_PROGRESS_COLOR_MAP: Record<
  IpPurityLevel,
  'success' | 'info' | 'warning' | 'error' | 'inherit'
> = {
  pure: 'success',
  low: 'info',
  medium: 'warning',
  high: 'error',
  unknown: 'inherit',
}

const NETWORK_TYPE_COLOR_MAP: Record<IpNetworkTypeValue, string> = {
  residential: 'success.main',
  datacenter: 'warning.main',
  non_datacenter: 'text.secondary',
  unknown: 'text.secondary',
}

const REGISTRATION_COLOR_MAP: Record<IpRegistrationStatus, string> = {
  native: 'success.main',
  broadcast: 'warning.main',
  country_mismatch: 'warning.main',
  unknown: 'text.secondary',
}

const InfoItem = memo(
  ({
    label,
    value,
    fallback = 'Unknown',
    valueColor,
    valueWeight,
    labelMinWidth = 60,
  }: {
    label: string
    value?: string
    fallback?: string
    valueColor?: string
    valueWeight?: number | string
    labelMinWidth?: number
  }) => (
    <Box sx={{ mb: 0.7, display: 'flex', alignItems: 'flex-start' }}>
      <Typography
        variant="body2"
        color="text.secondary"
        sx={{
          minWidth: labelMinWidth,
          mr: 0.5,
          flexShrink: 0,
          textAlign: 'right',
        }}
      >
        {label}:
      </Typography>
      <Typography
        variant="body2"
        sx={{
          ml: 0.5,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          wordBreak: 'break-word',
          whiteSpace: 'normal',
          flexGrow: 1,
          ...(valueColor ? { color: valueColor } : {}),
          ...(valueWeight ? { fontWeight: valueWeight } : {}),
        }}
      >
        {value || fallback}
      </Typography>
    </Box>
  ),
)

interface IPInfoCardContainerProps extends React.PropsWithChildren {
  canOpenMoreInfo: boolean
  onOpenMoreInfo: () => void
  onRefresh: () => void
}

const IPInfoCardContainer = forwardRef<HTMLElement, IPInfoCardContainerProps>(
  ({ children, canOpenMoreInfo, onOpenMoreInfo, onRefresh }, ref) => {
    const { t } = useTranslation()

    return (
      <EnhancedCard
        title={t('home.components.ipInfo.title')}
        icon={<LocationOnOutlined />}
        iconColor="info"
        ref={ref}
        action={
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
            <Tooltip title={t('home.components.ipInfo.actions.moreInfo')} arrow>
              <span>
                <IconButton
                  size="small"
                  aria-label={t('home.components.ipInfo.actions.moreInfo')}
                  disabled={!canOpenMoreInfo}
                  onClick={onOpenMoreInfo}
                >
                  <MoreHorizOutlined fontSize="small" />
                </IconButton>
              </span>
            </Tooltip>
            <Tooltip title={t('shared.actions.refresh')} arrow>
              <IconButton
                size="small"
                aria-label={t('shared.actions.refresh')}
                onClick={onRefresh}
              >
                <RefreshOutlined />
              </IconButton>
            </Tooltip>
          </Box>
        }
      >
        {children}
      </EnhancedCard>
    )
  },
)

const formatAsn = (asn: number | null | undefined): string =>
  asn !== null && asn !== undefined ? `AS${asn}` : 'N/A'

const formatFamilyLabel = (family: IpInfo['family']): string =>
  family === 'ipv6' ? 'IPv6' : 'IPv4'

const formatCoordinates = (observation: IpInfo | null | undefined): string => {
  if (
    observation &&
    observation.longitude !== null &&
    observation.latitude !== null
  ) {
    return `${observation.longitude.toFixed(2)}, ${observation.latitude.toFixed(2)}`
  }
  return 'N/A'
}

export const IpInfoCard = () => {
  const { t } = useTranslation()
  const [showIp, setShowIp] = useState(false)
  const [moreInfoOpen, setMoreInfoOpen] = useState(false)
  const [autoRefresh, setAutoRefresh] = useLocalStorage(
    'ip-info-auto-refresh',
    true,
  )
  const [nowTs, setNowTs] = useState(() => Date.now())
  const isWindowVisible = useVisibility()

  const [hasIntersected, setHasIntersected] = useState(false)
  const containerRef = useCallback((element: HTMLElement | null) => {
    if (!element) return
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting || e.intersectionRatio > 0)) {
        setHasIntersected(true)
        observer.disconnect()
      }
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const checkState = useSyncExternalStore(
    ipCheckController.subscribe,
    ipCheckController.getSnapshot,
  )

  useEffect(() => {
    ipCheckController.setActive(true)
    diagnosticController.init().catch(() => {})
    return () => {
      ipCheckController.setActive(false)
    }
  }, [])

  useEffect(() => {
    ipCheckController.setVisible(isWindowVisible && hasIntersected)
  }, [isWindowVisible, hasIntersected])

  useEffect(() => {
    ipCheckController.setAutoRefresh(autoRefresh)
  }, [autoRefresh])

  // Update countdown and relative "checked ago" labels only while visible.
  useEffect(() => {
    if (!isWindowVisible || !hasIntersected) return
    const timer = window.setInterval(() => {
      setNowTs(Date.now())
    }, TICK_INTERVAL_MS)
    return () => {
      window.clearInterval(timer)
    }
  }, [isWindowVisible, hasIntersected])

  const toggleShowIp = useCallback(() => {
    setShowIp((prev) => !prev)
  }, [])

  const handleOpenMoreInfo = useCallback(() => {
    setMoreInfoOpen(true)
  }, [])

  const handleCloseMoreInfo = useCallback(() => {
    setMoreInfoOpen(false)
  }, [])

  const handleRefresh = useCallback(() => {
    void ipCheckController.refresh()
  }, [])

  const unknownLabel = t('home.components.ipInfo.labels.unknown')

  const getRiskLevelLabel = (level: IpPurityLevel): string => {
    switch (level) {
      case 'pure':
        return t('home.components.ipInfo.purity.levels.pure')
      case 'low':
        return t('home.components.ipInfo.purity.levels.low')
      case 'medium':
        return t('home.components.ipInfo.purity.levels.medium')
      case 'high':
        return t('home.components.ipInfo.purity.levels.high')
      case 'unknown':
        return t('home.components.ipInfo.purity.levels.unknown')
    }
  }

  const getNetworkTypeLabel = (value: IpNetworkTypeValue): string => {
    switch (value) {
      case 'residential':
        return t('home.components.ipInfo.purity.residential')
      case 'datacenter':
        return t('home.components.ipInfo.purity.datacenter')
      case 'non_datacenter':
        return t('home.components.ipInfo.purity.nonDatacenter')
      case 'unknown':
        return unknownLabel
    }
  }

  const getRegistrationLabel = (status: IpRegistrationStatus): string => {
    switch (status) {
      case 'native':
        return t('home.components.ipInfo.purity.native')
      case 'broadcast':
        return t('home.components.ipInfo.purity.broadcast')
      case 'country_mismatch':
        return t('home.components.ipInfo.purity.countryMismatch')
      case 'unknown':
        return unknownLabel
    }
  }

  const getExitScopeInfo = (
    context: IpCheckContext | null,
  ): { label: string; note: string | null } => {
    if (!context) {
      return {
        label: t('home.components.ipInfo.context.requestExit'),
        note: null,
      }
    }
    if (context.isRuleMode) {
      return {
        label: [
          t('home.components.ipInfo.context.requestExit'),
          context.attribution.nodeName,
        ]
          .filter(Boolean)
          .join(' · '),
        note: t('home.components.ipInfo.context.ruleModeNote'),
      }
    }
    if (context.mode === 'direct') {
      return {
        label: t('home.components.ipInfo.context.directExit'),
        note: null,
      }
    }
    if (
      context.mode === 'global' &&
      !context.chainUncertain &&
      context.exitLabel
    ) {
      return {
        label: t('home.components.ipInfo.context.globalExit', {
          node: context.exitLabel,
        }),
        note: null,
      }
    }
    return {
      label: t('home.components.ipInfo.context.requestExit'),
      note: t('home.components.ipInfo.context.uncertainChainNote'),
    }
  }

  const formatRelativeObserved = (observedAt: number): string => {
    const elapsedSeconds = Math.max(0, Math.floor((nowTs - observedAt) / 1000))
    if (elapsedSeconds < 10) {
      return t('home.components.ipInfo.labels.justNow')
    }
    if (elapsedSeconds < 60) {
      return t('home.components.ipInfo.labels.secondsAgo', {
        count: elapsedSeconds,
      })
    }
    return t('home.components.ipInfo.labels.minutesAgo', {
      count: Math.floor(elapsedSeconds / 60),
    })
  }

  const ipInfo =
    checkState.data &&
    checkState.context &&
    checkState.dataIdentityKey === checkState.context.identityKey
      ? checkState.data
      : null

  const isExpired =
    ipInfo !== null &&
    nowTs - ipInfo.observedAt > DIAGNOSTIC_COMPARABLE_WINDOW_MS

  const exitScope = getExitScopeInfo(checkState.context)
  const remainingSeconds =
    checkState.nextRefreshAt !== null
      ? Math.max(0, Math.ceil((checkState.nextRefreshAt - nowTs) / 1000))
      : null

  const errorMessage =
    checkState.errorCode === 'PROXY_PORT_UNAVAILABLE'
      ? t('home.components.ipInfo.errors.proxyExitUnavailable')
      : checkState.errorCode === 'TIMEOUT'
        ? t('home.components.ipInfo.errors.timeout')
        : checkState.error?.message || t('home.components.ipInfo.errors.load')

  const isDualStack = Boolean(ipInfo?.alternateObservation)
  const purity = ipInfo?.purity
  const riskLevel: IpPurityLevel = purity?.score.riskLevel ?? 'unknown'
  const riskLevelLabel = getRiskLevelLabel(riskLevel)
  const ipTypeValue: IpNetworkTypeValue = purity?.networkType.value ?? 'unknown'
  const ipSourceValue: IpRegistrationStatus =
    purity?.registration.status ?? 'unknown'
  const ipTypeLabel = getNetworkTypeLabel(ipTypeValue)
  const ipSourceLabel = getRegistrationLabel(ipSourceValue)
  const coordinatesText = formatCoordinates(ipInfo)

  let mainElement: React.ReactElement

  if (checkState.context === null || checkState.isLoading) {
    mainElement = (
      <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
        <Skeleton variant="text" width="60%" height={30} />
        <Skeleton variant="text" width="80%" height={24} />
        <Skeleton variant="text" width="70%" height={24} />
        <Skeleton variant="text" width="50%" height={24} />
      </Box>
    )
  } else if (checkState.isDebouncing) {
    mainElement = (
      <Box
        sx={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          height: '100%',
          gap: 1.5,
          textAlign: 'center',
          px: 1,
        }}
      >
        <Chip size="small" variant="outlined" label={exitScope.label} />
        <Typography variant="body2" color="text.secondary">
          {t('home.components.ipInfo.status.exitChangedDebouncing')}
        </Typography>
        <Button size="small" variant="outlined" onClick={handleRefresh}>
          {t('home.components.ipInfo.actions.checkNow')}
        </Button>
      </Box>
    )
  } else if (checkState.isStale && !ipInfo) {
    mainElement = (
      <Box
        sx={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          height: '100%',
          gap: 1.25,
          textAlign: 'center',
          px: 1,
        }}
      >
        <Chip size="small" variant="outlined" label={exitScope.label} />
        <Typography variant="body2" color="text.secondary">
          {t('home.components.ipInfo.status.exitChangedPending')}
        </Typography>
        <Button size="small" variant="contained" onClick={handleRefresh}>
          {t('home.components.ipInfo.actions.checkNow')}
        </Button>
      </Box>
    )
  } else if (checkState.error) {
    mainElement = (
      <Box
        sx={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          height: '100%',
          color: 'error.main',
          textAlign: 'center',
          px: 1,
        }}
      >
        <Typography variant="body1" color="error">
          {errorMessage}
        </Typography>
        <Button onClick={handleRefresh} sx={{ mt: 2 }}>
          {t('shared.actions.retry')}
        </Button>
      </Box>
    )
  } else if (!ipInfo) {
    mainElement = (
      <Box
        sx={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          height: '100%',
          gap: 1,
        }}
      >
        <Typography variant="body2" color="text.secondary">
          {t('home.components.ipInfo.status.exitChangedPending')}
        </Typography>
        <Button size="small" onClick={handleRefresh}>
          {t('home.components.ipInfo.actions.checkNow')}
        </Button>
      </Box>
    )
  } else {
    const alternate = ipInfo.alternateObservation
    const hasScore =
      purity != null &&
      purity.score.convertedPurityScore !== null &&
      purity.score.riskScore !== null

    mainElement = (
      <Box sx={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
        <Box
          sx={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 0.75,
            mb: 0.75,
            minWidth: 0,
          }}
        >
          <Tooltip
            title={exitScope.note ?? ''}
            arrow
            disableHoverListener={!exitScope.note}
          >
            <Chip
              size="small"
              variant="outlined"
              label={exitScope.label}
              sx={{
                height: 20,
                fontSize: '0.7rem',
                maxWidth: '68%',
                '& .MuiChip-label': {
                  px: 0.75,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                },
              }}
            />
          </Tooltip>
          <Box
            sx={{
              display: 'flex',
              alignItems: 'center',
              gap: 0.5,
              flexShrink: 0,
            }}
          >
            {isExpired && (
              <Chip
                size="small"
                color="warning"
                label={t('home.components.ipInfo.report.expiredBadge')}
                sx={{ height: 18, fontSize: '0.65rem' }}
              />
            )}
            <Typography
              variant="caption"
              color={isExpired ? 'warning.main' : 'text.secondary'}
              sx={{ flexShrink: 0, fontSize: '0.7rem' }}
            >
              {formatRelativeObserved(ipInfo.observedAt)}
            </Typography>
          </Box>
        </Box>

        <Box
          sx={{
            display: 'flex',
            flexDirection: 'row',
            flex: 1,
            overflow: 'hidden',
            gap: 1,
          }}
        >
          <Box sx={{ width: '44%', overflow: 'hidden' }}>
            <Box
              sx={{
                display: 'flex',
                alignItems: 'center',
                mb: 1,
                overflow: 'hidden',
              }}
            >
              <Box
                component="span"
                sx={{
                  fontSize: '1.5rem',
                  mr: 1,
                  display: 'inline-block',
                  width: 28,
                  textAlign: 'center',
                  flexShrink: 0,
                  fontFamily: FLAG_EMOJI_FONT_FAMILY,
                }}
              >
                {countryCodeToFlag(ipInfo.country_code)}
              </Box>
              <Typography
                variant="subtitle1"
                sx={{
                  fontWeight: 'medium',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                  maxWidth: '100%',
                }}
              >
                {ipInfo.country || unknownLabel}
              </Typography>
            </Box>

            <Box sx={{ display: 'flex', alignItems: 'center', mb: 1 }}>
              <Typography
                variant="body2"
                color="text.secondary"
                sx={{ flexShrink: 0 }}
              >
                {isDualStack
                  ? formatFamilyLabel(ipInfo.family)
                  : t('home.components.ipInfo.labels.ip')}
                :
              </Typography>
              <Box
                sx={{
                  display: 'flex',
                  alignItems: 'center',
                  ml: 1,
                  overflow: 'hidden',
                  maxWidth: 'calc(100% - 30px)',
                }}
              >
                <Typography
                  variant="body2"
                  sx={{
                    fontFamily: 'monospace',
                    fontSize: '0.75rem',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    wordBreak: 'break-all',
                  }}
                >
                  {showIp ? ipInfo.normalizedIp : '••••••••••'}
                </Typography>
                <IconButton size="small" onClick={toggleShowIp}>
                  {showIp ? (
                    <VisibilityOffOutlined fontSize="small" />
                  ) : (
                    <VisibilityOutlined fontSize="small" />
                  )}
                </IconButton>
              </Box>
            </Box>

            <InfoItem
              label={t('home.components.ipInfo.labels.asn')}
              value={formatAsn(ipInfo.asn)}
              fallback="N/A"
            />
          </Box>

          <Box
            sx={{
              width: '56%',
              overflow: 'auto',
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'center',
            }}
          >
            <InfoItem
              label={t('home.components.ipInfo.purity.level')}
              value={riskLevelLabel}
              fallback={unknownLabel}
              valueColor={PURITY_TEXT_COLOR_MAP[riskLevel]}
              valueWeight={600}
              labelMinWidth={68}
            />
            <InfoItem
              label={t('home.components.ipInfo.purity.ipType')}
              value={ipTypeLabel}
              fallback={unknownLabel}
              valueColor={NETWORK_TYPE_COLOR_MAP[ipTypeValue]}
              valueWeight={500}
              labelMinWidth={68}
            />
            <InfoItem
              label={t('home.components.ipInfo.purity.ipSource')}
              value={ipSourceLabel}
              fallback={unknownLabel}
              valueColor={REGISTRATION_COLOR_MAP[ipSourceValue]}
              valueWeight={500}
              labelMinWidth={68}
            />
          </Box>
        </Box>

        {/* Purity progress bar (app-converted 100 - riskScore and raw risk score above the bar) */}
        <Box
          sx={{
            mt: 1,
            pt: 0.75,
            borderTop: 1,
            borderColor: 'divider',
          }}
        >
          {purity ? (
            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.75 }}>
              <Box
                sx={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: 0.5,
                }}
              >
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                  <ShieldOutlined
                    sx={{ fontSize: '0.95rem', color: 'text.secondary' }}
                  />
                  <Typography variant="caption" color="text.secondary">
                    {t('home.components.ipInfo.purity.title')}
                    {purity.score.provider ? ` · ${purity.score.provider}` : ''}
                  </Typography>
                </Box>
                <Tooltip
                  title={
                    hasScore
                      ? t('home.components.ipInfo.purity.convertedHint')
                      : ''
                  }
                  arrow
                  disableHoverListener={!hasScore}
                >
                  <Typography
                    variant="caption"
                    sx={{ fontFamily: 'monospace', fontWeight: 500 }}
                  >
                    {hasScore
                      ? t('home.components.ipInfo.purity.scoreSummary', {
                          purity: purity.score.convertedPurityScore,
                          risk: purity.score.riskScore,
                        })
                      : unknownLabel}
                  </Typography>
                </Tooltip>
              </Box>

              {hasScore && purity.score.convertedPurityScore !== null && (
                <LinearProgress
                  variant="determinate"
                  value={purity.score.convertedPurityScore}
                  color={PURITY_PROGRESS_COLOR_MAP[riskLevel]}
                  sx={{ height: 6, borderRadius: 999 }}
                />
              )}
            </Box>
          ) : (
            <Typography variant="caption" color="text.secondary">
              {t('home.components.ipInfo.purity.unavailable')}
            </Typography>
          )}
        </Box>

        {/* Independent dual-stack observation row (never mixes fields with primary family) */}
        {alternate && (
          <Box
            sx={{
              mt: 0.75,
              pt: 0.6,
              borderTop: 1,
              borderColor: 'divider',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 0.75,
              minWidth: 0,
            }}
          >
            <Box
              sx={{
                display: 'flex',
                alignItems: 'center',
                gap: 0.5,
                minWidth: 0,
                overflow: 'hidden',
              }}
            >
              <Chip
                size="small"
                label={formatFamilyLabel(alternate.family)}
                sx={{ height: 18, fontSize: '0.65rem' }}
              />
              <Typography
                variant="caption"
                sx={{
                  fontFamily: 'monospace',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {showIp ? alternate.normalizedIp : '••••••••••'}
              </Typography>
            </Box>
            <Typography
              variant="caption"
              color={PURITY_TEXT_COLOR_MAP[alternate.purity.score.riskLevel]}
              sx={{
                fontFamily: 'monospace',
                fontWeight: 500,
                flexShrink: 0,
              }}
            >
              {alternate.purity.score.convertedPurityScore !== null &&
              alternate.purity.score.riskScore !== null
                ? t('home.components.ipInfo.purity.scoreSummary', {
                    purity: alternate.purity.score.convertedPurityScore,
                    risk: alternate.purity.score.riskScore,
                  })
                : unknownLabel}
            </Typography>
          </Box>
        )}

        <Box
          sx={{
            mt: 'auto',
            pt: 0.5,
            borderTop: 1,
            borderColor: 'divider',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 1,
            opacity: 0.7,
            fontSize: '0.7rem',
          }}
        >
          <FormControlLabel
            sx={{ m: 0, gap: 1, flexShrink: 0 }}
            control={
              <Switch
                size="small"
                checked={autoRefresh}
                onChange={(_, checked) => setAutoRefresh(checked)}
              />
            }
            label={
              <Typography variant="caption">
                {t('home.components.ipInfo.labels.autoRefresh')}
                {autoRefresh && remainingSeconds !== null
                  ? `: ${remainingSeconds}s`
                  : ''}
              </Typography>
            }
          />
          <Typography
            variant="caption"
            sx={{
              textOverflow: 'ellipsis',
              overflow: 'hidden',
              whiteSpace: 'nowrap',
            }}
          >
            {`${ipInfo.country_code || 'N/A'}, ${coordinatesText}`}
          </Typography>
        </Box>
      </Box>
    )
  }

  return (
    <>
      <IPInfoCardContainer
        ref={containerRef}
        canOpenMoreInfo={checkState.context !== null}
        onOpenMoreInfo={handleOpenMoreInfo}
        onRefresh={handleRefresh}
      >
        {mainElement}
      </IPInfoCardContainer>

      <IpHealthReportDialog
        open={moreInfoOpen}
        onClose={handleCloseMoreInfo}
        showIpOnScreen={showIp}
        nowTs={nowTs}
      />
    </>
  )
}
