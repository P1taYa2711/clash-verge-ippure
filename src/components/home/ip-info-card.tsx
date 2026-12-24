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
  Divider,
  FormControlLabel,
  IconButton,
  LinearProgress,
  Skeleton,
  Switch,
  Tooltip,
  Typography,
} from '@mui/material'
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow'
import {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useState,
} from 'react'
import { useTranslation } from 'react-i18next'

import { BaseDialog } from '@/components/base'
import { useLocalStorage } from '@/hooks/use-local-storage'
import { getIpInfo, type IpPurityLevel } from '@/services/api'
import { useQuery } from '@/services/query-client'
import { countryCodeToFlag, FLAG_EMOJI_FONT_FAMILY } from '@/utils/country-flag'

import { EnhancedCard } from './enhanced-card'

const IP_REFRESH_SECONDS = 300
const COUNTDOWN_TICK_INTERVAL = 5_000
const IP_INFO_CACHE_KEY = 'cv_ip_info_cache'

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

type CountDownState =
  | {
      type: 'countdown'
      remainingSeconds: number
    }
  | {
      type: 'revalidating'
    }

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

export const IpInfoCard = () => {
  const { t } = useTranslation()
  const [showIp, setShowIp] = useState(false)
  const [moreInfoOpen, setMoreInfoOpen] = useState(false)
  const [autoRefresh, setAutoRefresh] = useLocalStorage(
    'ip-info-auto-refresh',
    true,
  )
  const appWindow = useMemo(() => getCurrentWebviewWindow(), [])

  const [hasIntersected, setHasIntersected] = useState(false)
  // Once intersected, the card stays eligible for refresh until unmount.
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

  const [countdown, setCountdown] = useState<CountDownState>({
    type: 'countdown',
    remainingSeconds: IP_REFRESH_SECONDS,
  })

  const { data: ipInfo, error, isLoading, refetch: mutate } = useIPInfo()

  const onCountdownTick = useEffectEvent(async () => {
    const now = Date.now()
    const ts = ipInfo?.lastFetchTs
    if (!ts) {
      return
    }

    const elapsed = Math.floor((now - ts) / 1000)
    const remaining = IP_REFRESH_SECONDS - elapsed

    if (remaining <= 0) {
      if (
        hasIntersected &&
        navigator.onLine &&
        countdown.type !== 'revalidating' &&
        (await appWindow.isVisible())
      ) {
        setCountdown({ type: 'revalidating' })
        try {
          await mutate()
        } finally {
          setCountdown({
            type: 'countdown',
            remainingSeconds: IP_REFRESH_SECONDS,
          })
        }
      }
    } else {
      setCountdown({
        type: 'countdown',
        remainingSeconds: remaining,
      })
    }
  })

  useEffect(() => {
    if (!autoRefresh) return

    let timer: number | null = null

    // Prefer DOM intersection state; Tauri visibility is unreliable on some platforms.
    if (hasIntersected) {
      timer = window.setInterval(onCountdownTick, COUNTDOWN_TICK_INTERVAL)
    }

    document.addEventListener('visibilitychange', onVisibilityChange)
    // Best-effort power saving; see https://github.com/tauri-apps/tauri/issues/10592.
    function onVisibilityChange() {
      if (document.hidden) {
        if (timer != null) {
          clearInterval(timer)
          timer = null
        }
      } else if (hasIntersected && timer == null) {
        timer = window.setInterval(onCountdownTick, COUNTDOWN_TICK_INTERVAL)
      }
    }

    return () => {
      if (timer != null) clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [autoRefresh, hasIntersected])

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
    void mutate()
  }, [mutate])

  const unknownLabel = t('home.components.ipInfo.labels.unknown')
  const purity = ipInfo?.purity
  const riskLevel: IpPurityLevel = purity?.riskLevel ?? 'unknown'
  const riskLevelLabel = t(
    `home.components.ipInfo.purity.levels.${riskLevel}` as const,
  )
  const ipTypeLabel =
    purity?.isResidential === true
      ? t('home.components.ipInfo.purity.residential')
      : purity?.isResidential === false
        ? t('home.components.ipInfo.purity.datacenter')
        : unknownLabel
  const ipSourceLabel =
    purity?.isBroadcast === true
      ? t('home.components.ipInfo.purity.broadcast')
      : purity?.isBroadcast === false
        ? t('home.components.ipInfo.purity.native')
        : unknownLabel
  const ipTypeColor =
    purity?.isResidential === true
      ? 'success.main'
      : purity?.isResidential === false
        ? 'warning.main'
        : 'text.secondary'
  const ipSourceColor =
    purity?.isBroadcast === false
      ? 'success.main'
      : purity?.isBroadcast === true
        ? 'warning.main'
        : 'text.secondary'

  const locationText = [ipInfo?.city, ipInfo?.region].filter(Boolean).join(', ')
  const coordinatesText =
    ipInfo?.longitude != null && ipInfo?.latitude != null
      ? `${ipInfo.longitude.toFixed(2)}, ${ipInfo.latitude.toFixed(2)}`
      : 'N/A'

  let mainElement: React.ReactElement

  switch (true) {
    case isLoading:
      mainElement = (
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
          <Skeleton variant="text" width="60%" height={30} />
          <Skeleton variant="text" width="80%" height={24} />
          <Skeleton variant="text" width="70%" height={24} />
          <Skeleton variant="text" width="50%" height={24} />
        </Box>
      )
      break
    case !!error:
      mainElement = (
        <Box
          sx={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            height: '100%',
            color: 'error.main',
          }}
        >
          <Typography variant="body1" color="error">
            {error instanceof Error
              ? error.message
              : t('home.components.ipInfo.errors.load')}
          </Typography>
          <Button onClick={handleRefresh} sx={{ mt: 2 }}>
            {t('shared.actions.retry')}
          </Button>
        </Box>
      )
      break
    default:
      mainElement = (
        <Box sx={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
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
                  {countryCodeToFlag(ipInfo?.country_code)}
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
                  {ipInfo?.country || unknownLabel}
                </Typography>
              </Box>

              <Box sx={{ display: 'flex', alignItems: 'center', mb: 1 }}>
                <Typography
                  variant="body2"
                  color="text.secondary"
                  sx={{ flexShrink: 0 }}
                >
                  {t('home.components.ipInfo.labels.ip')}:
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
                    {showIp ? ipInfo?.ip : '••••••••••'}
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
                value={ipInfo?.asn ? `AS${ipInfo.asn}` : 'N/A'}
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
                value={purity ? riskLevelLabel : unknownLabel}
                fallback={unknownLabel}
                valueColor={PURITY_TEXT_COLOR_MAP[riskLevel]}
                valueWeight={600}
                labelMinWidth={68}
              />
              <InfoItem
                label={t('home.components.ipInfo.purity.ipType')}
                value={ipTypeLabel}
                fallback={unknownLabel}
                valueColor={ipTypeColor}
                valueWeight={500}
                labelMinWidth={68}
              />
              <InfoItem
                label={t('home.components.ipInfo.purity.ipSource')}
                value={ipSourceLabel}
                fallback={unknownLabel}
                valueColor={ipSourceColor}
                valueWeight={500}
                labelMinWidth={68}
              />
            </Box>
          </Box>

          {/* IPPure purity progress bar (percentage and risk score above the bar) */}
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
                    </Typography>
                  </Box>
                  <Typography
                    variant="caption"
                    sx={{ fontFamily: 'monospace', fontWeight: 500 }}
                  >
                    {purity.purityScore != null && purity.fraudScore != null
                      ? t('home.components.ipInfo.purity.scoreSummary', {
                          purity: purity.purityScore,
                          risk: purity.fraudScore,
                        })
                      : unknownLabel}
                  </Typography>
                </Box>

                {purity.purityScore != null && (
                  <LinearProgress
                    variant="determinate"
                    value={purity.purityScore}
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

          <Box
            sx={{
              mt: 'auto',
              pt: 0.5,
              borderTop: 1,
              borderColor: 'divider',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              opacity: 0.7,
              fontSize: '0.7rem',
            }}
          >
            <FormControlLabel
              sx={{ m: 0 }}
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
                  {autoRefresh &&
                    (countdown.type === 'countdown'
                      ? `: ${countdown.remainingSeconds}s`
                      : '...')}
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
              {`${ipInfo?.country_code ?? 'N/A'}, ${coordinatesText}`}
            </Typography>
          </Box>
        </Box>
      )
  }

  return (
    <>
      <IPInfoCardContainer
        ref={containerRef}
        canOpenMoreInfo={!isLoading && Boolean(ipInfo)}
        onOpenMoreInfo={handleOpenMoreInfo}
        onRefresh={handleRefresh}
      >
        {mainElement}
      </IPInfoCardContainer>

      <BaseDialog
        open={moreInfoOpen}
        title={t('home.components.ipInfo.moreInfo.title')}
        contentSx={{ width: 420, maxWidth: '100%', pt: 1 }}
        disableCancel
        okBtn={t('shared.actions.close')}
        onOk={handleCloseMoreInfo}
        onClose={handleCloseMoreInfo}
      >
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.5 }}>
          <InfoItem
            label={t('home.components.ipInfo.labels.isp')}
            value={ipInfo?.organization}
            fallback={unknownLabel}
            labelMinWidth={84}
          />
          <InfoItem
            label={t('home.components.ipInfo.labels.org')}
            value={ipInfo?.asn_organization}
            fallback={unknownLabel}
            labelMinWidth={84}
          />
          <InfoItem
            label={t('home.components.ipInfo.labels.location')}
            value={locationText}
            fallback={unknownLabel}
            labelMinWidth={84}
          />
          <InfoItem
            label={t('home.components.ipInfo.labels.timezone')}
            value={ipInfo?.timezone}
            fallback={unknownLabel}
            labelMinWidth={84}
          />

          <Divider sx={{ my: 0.75 }} />

          <InfoItem
            label={t('home.components.ipInfo.moreInfo.country')}
            value={
              ipInfo?.country
                ? `${ipInfo.country}${ipInfo.country_code ? ` (${ipInfo.country_code})` : ''}`
                : undefined
            }
            fallback={unknownLabel}
            labelMinWidth={84}
          />
          <InfoItem
            label={t('home.components.ipInfo.labels.asn')}
            value={ipInfo?.asn ? `AS${ipInfo.asn}` : 'N/A'}
            fallback="N/A"
            labelMinWidth={84}
          />
          <InfoItem
            label={t('home.components.ipInfo.moreInfo.coordinates')}
            value={coordinatesText}
            fallback="N/A"
            labelMinWidth={84}
          />
          <InfoItem
            label={t('home.components.ipInfo.moreInfo.provider')}
            value={
              purity?.provider ??
              t('home.components.ipInfo.moreInfo.fallbackProvider')
            }
            fallback={unknownLabel}
            labelMinWidth={84}
          />
        </Box>
      </BaseDialog>
    </>
  )
}

function useIPInfo() {
  return useQuery({
    queryKey: [IP_INFO_CACHE_KEY],
    queryFn: getIpInfo,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: 1,
    retryDelay: 30_000,
  })
}
