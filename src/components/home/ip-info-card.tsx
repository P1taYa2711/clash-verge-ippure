import {
  LocationOnOutlined,
  OpenInNewOutlined,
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
  Switch,
  Tooltip,
  Typography,
} from '@mui/material'
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow'
import { openUrl } from '@tauri-apps/plugin-opener'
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

import { useLocalStorage } from '@/hooks/use-local-storage'
import { getIpInfo, type IpPurityLevel } from '@/services/api'
import { IPPURE_WEB_URL } from '@/services/ip-purity'
import { useQuery } from '@/services/query-client'
import getSystem from '@/utils/get-system'

import { EnhancedCard } from './enhanced-card'

const IP_REFRESH_SECONDS = 300
const COUNTDOWN_TICK_INTERVAL = 5_000
const IP_INFO_CACHE_KEY = 'cv_ip_info_cache'

const PURITY_COLOR_MAP: Record<
  IpPurityLevel,
  'success' | 'info' | 'warning' | 'error' | 'default'
> = {
  pure: 'success',
  low: 'info',
  medium: 'warning',
  high: 'error',
  unknown: 'default',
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

const InfoItem = memo(({ label, value }: { label: string; value?: string }) => (
  <Box sx={{ mb: 0.7, display: 'flex', alignItems: 'flex-start' }}>
    <Typography
      variant="body2"
      color="text.secondary"
      sx={{ minWidth: 60, mr: 0.5, flexShrink: 0, textAlign: 'right' }}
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
      }}
    >
      {value || 'Unknown'}
    </Typography>
  </Box>
))

const getCountryFlag = (countryCode: string | undefined) => {
  if (!countryCode) return ''
  const codePoints = countryCode
    .toUpperCase()
    .split('')
    .map((char) => 127397 + char.charCodeAt(0))
  return String.fromCodePoint(...codePoints)
}

type CountDownState =
  | {
      type: 'countdown'
      remainingSeconds: number
    }
  | {
      type: 'revalidating'
    }

const IPInfoCardContainer = forwardRef<HTMLElement, React.PropsWithChildren>(
  ({ children }, ref) => {
    const { t } = useTranslation()
    const { refetch: mutate } = useIPInfo()

    return (
      <EnhancedCard
        title={t('home.components.ipInfo.title')}
        icon={<LocationOnOutlined />}
        iconColor="info"
        ref={ref}
        action={
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
            <Tooltip title={t('home.components.ipInfo.purity.openWeb')}>
              <IconButton
                size="small"
                onClick={() => {
                  void openUrl(IPPURE_WEB_URL)
                }}
              >
                <OpenInNewOutlined fontSize="small" />
              </IconButton>
            </Tooltip>
            <IconButton size="small" onClick={() => mutate()}>
              <RefreshOutlined />
            </IconButton>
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

    if (hasIntersected) {
      timer = window.setInterval(onCountdownTick, COUNTDOWN_TICK_INTERVAL)
    }

    document.addEventListener('visibilitychange', onVisibilityChange)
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
        : t('home.components.ipInfo.labels.unknown')
  const ipSourceLabel =
    purity?.isBroadcast === true
      ? t('home.components.ipInfo.purity.broadcast')
      : purity?.isBroadcast === false
        ? t('home.components.ipInfo.purity.native')
        : t('home.components.ipInfo.labels.unknown')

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
          <Button onClick={() => mutate()} sx={{ mt: 2 }}>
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
            }}
          >
            <Box sx={{ width: '40%', overflow: 'hidden' }}>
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
                    fontFamily:
                      getSystem() === 'windows'
                        ? '"twemoji mozilla", sans-serif'
                        : 'sans-serif',
                  }}
                >
                  {getCountryFlag(ipInfo?.country_code)}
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
                  {ipInfo?.country ||
                    t('home.components.ipInfo.labels.unknown')}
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
              />
            </Box>

            <Box sx={{ width: '60%', overflow: 'auto' }}>
              <InfoItem
                label={t('home.components.ipInfo.labels.isp')}
                value={ipInfo?.organization}
              />
              <InfoItem
                label={t('home.components.ipInfo.labels.org')}
                value={ipInfo?.asn_organization}
              />
              <InfoItem
                label={t('home.components.ipInfo.labels.location')}
                value={[ipInfo?.city, ipInfo?.region]
                  .filter(Boolean)
                  .join(', ')}
              />
              <InfoItem
                label={t('home.components.ipInfo.labels.timezone')}
                value={ipInfo?.timezone}
              />
            </Box>
          </Box>

          {/* IPPure 纯净度与来源属性面板 */}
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
                    <Chip
                      size="small"
                      label={riskLevelLabel}
                      color={PURITY_COLOR_MAP[riskLevel]}
                      variant="outlined"
                      sx={{ height: 20, fontSize: '0.7rem' }}
                    />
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
                      : t('home.components.ipInfo.labels.unknown')}
                  </Typography>
                </Box>

                {purity.purityScore != null && (
                  <LinearProgress
                    variant="determinate"
                    value={purity.purityScore}
                    color={PURITY_PROGRESS_COLOR_MAP[riskLevel]}
                    sx={{ height: 5, borderRadius: 999 }}
                  />
                )}

                <Box
                  sx={{
                    display: 'flex',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: 0.5,
                  }}
                >
                  <Chip
                    size="small"
                    variant="outlined"
                    color={
                      purity.isResidential === true
                        ? 'success'
                        : purity.isResidential === false
                          ? 'warning'
                          : 'default'
                    }
                    label={`${t('home.components.ipInfo.purity.ipType')}: ${ipTypeLabel}`}
                    sx={{ height: 20, fontSize: '0.68rem' }}
                  />
                  <Chip
                    size="small"
                    variant="outlined"
                    color={
                      purity.isBroadcast === false
                        ? 'success'
                        : purity.isBroadcast === true
                          ? 'warning'
                          : 'default'
                    }
                    label={`${t('home.components.ipInfo.purity.ipSource')}: ${ipSourceLabel}`}
                    sx={{ height: 20, fontSize: '0.68rem' }}
                  />
                  <Chip
                    size="small"
                    variant="outlined"
                    label={purity.provider}
                    sx={{ height: 20, fontSize: '0.68rem', ml: 'auto' }}
                  />
                </Box>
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
              {`${ipInfo?.country_code ?? 'N/A'}, ${ipInfo?.longitude?.toFixed(2) ?? 'N/A'}, ${ipInfo?.latitude?.toFixed(2) ?? 'N/A'}`}
            </Typography>
          </Box>
        </Box>
      )
  }

  return (
    <IPInfoCardContainer ref={containerRef}>{mainElement}</IPInfoCardContainer>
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
