import {
  ContentCopyRounded,
  ExpandMoreRounded,
  DnsOutlined,
  HistoryRounded,
  OpenInNewRounded,
  PlayArrowRounded,
  RefreshOutlined,
  StopRounded,
} from '@mui/icons-material'
import {
  Alert,
  Box,
  Button,
  Chip,
  Divider,
  FormControlLabel,
  LinearProgress,
  Typography,
} from '@mui/material'
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router'

import { BaseDialog, Switch } from '@/components/base'
import type {
  IpFieldBasis,
  IpInfo,
  IpNetworkTypeValue,
  IpPurityLevel,
  IpPurityMismatch,
  IpRegistrationStatus,
} from '@/services/api'
import { diagnosticController } from '@/services/diagnostic-controller'
import {
  formatSanitizedDiagnosticReport,
  hashNodeIdentityKey,
  hasLocalTagCollision,
  maskIpAddress,
} from '@/services/diagnostic-storage'
import {
  DIAGNOSTIC_COMPARABLE_WINDOW_MS,
  type NodeDiagnosticSnapshot,
  type ServiceObservation,
  type ServiceOutcome,
  isServiceOutcomeRetryable,
} from '@/services/diagnostic-types'
import { ipCheckController } from '@/services/ip-check-controller'
import { computeNodeQualityScore } from '@/services/node-scoring'
import { showNotice } from '@/services/notice-service'

const PURITY_TEXT_COLOR_MAP: Record<IpPurityLevel, string> = {
  pure: 'success.main',
  low: 'info.main',
  medium: 'warning.main',
  high: 'error.main',
  unknown: 'text.secondary',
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

const formatCoordinates = (observation: IpInfo): string =>
  observation.longitude !== null && observation.latitude !== null
    ? `${observation.longitude.toFixed(2)}, ${observation.latitude.toFixed(2)}`
    : 'N/A'

const formatAsn = (asn: number | null): string =>
  asn !== null ? `AS${asn}` : 'N/A'

const formatTime = (ms: number | null): string => {
  if (!ms) return '--'
  try {
    return new Date(ms).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
  } catch {
    return '--'
  }
}

const ReportRow = memo(
  ({
    label,
    value,
    valueColor,
  }: {
    label: string
    value: string
    valueColor?: string
  }) => (
    <Box
      sx={{
        display: 'flex',
        alignItems: 'flex-start',
        gap: 1,
        minWidth: 0,
      }}
    >
      <Typography
        variant="caption"
        color="text.secondary"
        sx={{ width: 86, maxWidth: '40%', flexShrink: 0, pt: 0.1 }}
      >
        {label}
      </Typography>
      <Typography
        variant="caption"
        sx={{
          flex: 1,
          minWidth: 0,
          wordBreak: 'break-word',
          color: valueColor ?? 'text.primary',
          fontWeight: valueColor ? 500 : 400,
        }}
      >
        {value}
      </Typography>
    </Box>
  ),
)

const getOutcomeChipColor = (
  outcome: ServiceOutcome,
): 'success' | 'error' | 'warning' | 'info' | 'default' => {
  switch (outcome) {
    case 'available':
      return 'success'
    case 'restricted':
      return 'error'
    case 'web_reachable':
      return 'info'
    case 'challenge':
    case 'rate_limited':
    case 'region_only':
    case 'login_required':
    case 'forbidden':
      return 'warning'
    case 'error_tls':
    case 'error_dns':
    case 'error_timeout':
    case 'error_network':
      return 'error'
    case 'pending':
    case 'cancelled':
      return 'default'
  }
}

export interface IpHealthReportDialogProps {
  open: boolean
  onClose: () => void
  /** Optional read-only node snapshot passed from Proxies page (D) without triggering checks. */
  snapshot?: NodeDiagnosticSnapshot | null
  showIpOnScreen?: boolean
  nowTs?: number
}

export const IpHealthReportDialog = ({
  open,
  onClose,
  snapshot = null,
  showIpOnScreen = false,
  nowTs,
}: IpHealthReportDialogProps) => {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const [expandedFor, setExpandedFor] = useState<string | null>(null)
  const [dnsConsent, setDnsConsent] = useState(false)
  const [copied, setCopied] = useState(false)

  const diag = useSyncExternalStore(
    diagnosticController.subscribe,
    diagnosticController.getSnapshot,
  )

  const [tickNow, setTickNow] = useState(() => Date.now())

  useEffect(() => {
    if (!open || nowTs !== undefined) return
    const kickoff = window.setTimeout(() => setTickNow(Date.now()), 0)
    const interval = window.setInterval(() => setTickNow(Date.now()), 15_000)
    return () => {
      window.clearTimeout(kickoff)
      window.clearInterval(interval)
    }
  }, [open, nowTs])

  const currentNow = nowTs ?? tickNow
  const isReadOnlySnapshot = snapshot !== null
  const activeContext = diag.context
  const observations = snapshot ? snapshot.ipObservations : diag.ipObservations
  const observedAtMs = snapshot ? snapshot.observedAtMs : diag.ipObservedAtMs
  const ipv6Missing = !observations.some((obs) => obs.family === 'ipv6')
  const reportKey =
    String(observedAtMs) +
    '-' +
    (snapshot?.nodeKey ?? activeContext?.identityKey ?? '')
  const showV6 = !ipv6Missing || expandedFor === reportKey
  const serviceResults = snapshot
    ? snapshot.serviceResults
    : diag.serviceResults
  const selectedIds = snapshot
    ? snapshot.selectedTargetIds
    : diag.selectedTargetIds
  const attribution = snapshot
    ? snapshot.attribution
    : (activeContext?.attribution ?? null)
  const mode = snapshot ? 'global' : (activeContext?.mode ?? 'unknown')
  const isExpired =
    observedAtMs !== null &&
    currentNow - observedAtMs > DIAGNOSTIC_COMPARABLE_WINDOW_MS
  const isRunning =
    !isReadOnlySnapshot &&
    (diag.ipIsLoading ||
      diag.loadingTargetIds.length > 0 ||
      diag.jointDelay.status === 'running')

  const unknownLabel = t('home.components.ipInfo.labels.unknown')

  const getRiskLabel = (level: IpPurityLevel): string =>
    t(`home.components.ipInfo.purity.levels.${level}`)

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

  const getBasisLabel = (basis: IpFieldBasis): string =>
    t(`home.components.ipInfo.purity.basis.${basis}`)

  const getMismatchLabel = (reason: IpPurityMismatch['reason']): string =>
    t(`home.components.ipInfo.purity.mismatchReasons.${reason}`)

  const getOutcomeLabel = (outcome: ServiceOutcome): string =>
    t(`tests.outcomes.${outcome}`)

  const formatRelative = (ms: number | null): string => {
    if (!ms) return unknownLabel
    const sec = Math.max(0, Math.floor((currentNow - ms) / 1000))
    if (sec < 10) return t('home.components.ipInfo.labels.justNow')
    if (sec < 60) {
      return t('home.components.ipInfo.labels.secondsAgo', { count: sec })
    }
    return t('home.components.ipInfo.labels.minutesAgo', {
      count: Math.floor(sec / 60),
    })
  }

  const familyScores = useMemo(() => {
    const activeNodeKey = snapshot
      ? snapshot.nodeKey
      : attribution?.attributable
        ? attribution.nodeKey
        : null
    const snap =
      snapshot ?? (activeNodeKey ? diag.nodeSnapshots[activeNodeKey] : null)
    const delayTestUrl = snapshot?.delayTestUrl ?? diag.delayTestUrl
    const samples =
      snapshot || snap?.identityKey === diag.context?.identityKey
        ? (snap?.delaySamples ?? [])
        : []

    return {
      ipv4: computeNodeQualityScore({
        family: 'ipv4',
        attribution,
        ipObservations: observations,
        serviceResults,
        selectedFunctionalTargetIds: selectedIds,
        delaySamples: samples,
        delayTestUrl,
        nowMs: currentNow,
      }),
      ipv6: computeNodeQualityScore({
        family: 'ipv6',
        attribution,
        ipObservations: observations,
        serviceResults,
        selectedFunctionalTargetIds: selectedIds,
        delaySamples: samples,
        delayTestUrl,
        nowMs: currentNow,
      }),
    }
  }, [
    attribution,
    currentNow,
    diag.context?.identityKey,
    diag.delayTestUrl,
    diag.nodeSnapshots,
    observations,
    selectedIds,
    serviceResults,
    snapshot,
  ])

  const sampleCount = familyScores.ipv4.delaySampleCount
  const delayStatus =
    sampleCount >= 3
      ? 'done'
      : diag.jointDelay.status === 'done'
        ? 'idle'
        : diag.jointDelay.status
  const handleCopySanitized = useCallback(async () => {
    const nodeTag =
      attribution?.attributable && attribution.nodeKey
        ? hashNodeIdentityKey(attribution.nodeKey)
        : null
    const text = formatSanitizedDiagnosticReport({
      mode,
      attributable: Boolean(attribution?.attributable),
      nodeTag,
      attributionReason: attribution?.reason ?? 'non_node_exit',
      observedAtMs,
      ipObservations: observations,
      services: Object.values(serviceResults),
      scores: [familyScores.ipv4, familyScores.ipv6],
      dnsStatus: diag.dnsState.status,
    })
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      showNotice.success('home.components.ipInfo.report.copied')
      window.setTimeout(() => setCopied(false), 1800)
    } catch (err) {
      showNotice.error('home.components.ipInfo.report.copyFailed', err)
    }
  }, [
    attribution,
    diag.dnsState.status,
    familyScores,
    mode,
    observations,
    observedAtMs,
    serviceResults,
  ])

  const handleJumpToUnlock = useCallback(
    (state?: {
      focusTargetId?: string
      filterCategory?: string
      filterStatus?: string
    }) => {
      onClose()
      void navigate('/unlock', { state })
    },
    [navigate, onClose],
  )

  const functionalObservations = useMemo(
    () =>
      selectedIds
        .map((id) => serviceResults[id])
        .filter((o): o is ServiceObservation => Boolean(o)),
    [selectedIds, serviceResults],
  )

  const retryableCount = useMemo(
    () =>
      Object.values(serviceResults).filter((obs) =>
        isServiceOutcomeRetryable(obs.outcome),
      ).length,
    [serviceResults],
  )

  const serviceSummary = useMemo(() => {
    const functional = functionalObservations
    const webOnly = Object.values(serviceResults).filter(
      (obs) => obs.goal === 'web_reachability',
    )
    return {
      available: functional.filter((o) => o.outcome === 'available').length,
      restricted: functional.filter((o) => o.outcome === 'restricted').length,
      unconfirmed:
        selectedIds.length -
        functional.filter(
          (o) => o.outcome === 'available' || o.outcome === 'restricted',
        ).length,
      webReachable: webOnly.filter((o) => o.outcome === 'web_reachable').length,
      webTotal: webOnly.length,
    }
  }, [functionalObservations, selectedIds.length, serviceResults])

  const mapOutcomeToFilterStatus = (
    outcome: ServiceOutcome,
  ): 'available' | 'restricted' | 'unconfirmed' | 'failed' | undefined => {
    if (outcome === 'available' || outcome === 'web_reachable') {
      return 'available'
    }
    if (outcome === 'restricted') return 'restricted'
    if (
      outcome === 'error_tls' ||
      outcome === 'error_dns' ||
      outcome === 'error_timeout' ||
      outcome === 'error_network' ||
      outcome === 'cancelled'
    ) {
      return 'failed'
    }
    if (outcome === 'pending') return undefined
    return 'unconfirmed'
  }

  const functionalTargets = useMemo(
    () =>
      diag.targets.filter((target) => target.goal === 'feature_availability'),
    [diag.targets],
  )

  // Compare recent changes strictly for same attributable node (via correlatable local tag),
  // failing closed on tag collisions, and matching family + score provider/scale.
  const comparableChanges = useMemo(() => {
    if (
      !attribution?.attributable ||
      !attribution.nodeKey ||
      hasLocalTagCollision(attribution.nodeKey, Object.keys(diag.nodeSnapshots))
    ) {
      return { reason: 'unattributed' as const, items: [] }
    }
    const fingerprint = hashNodeIdentityKey(attribution.nodeKey)
    const matching = diag.history.filter(
      (entry) => entry.attributable && entry.nodeFingerprint === fingerprint,
    )
    if (matching.length < 2) {
      return { reason: 'insufficient' as const, items: [] }
    }
    const latest = matching[0]
    const previous = matching[1]
    const items: string[] = []
    for (const family of ['ipv4', 'ipv6'] as const) {
      const a = latest.ipSummaries.find((s) => s.family === family)
      const b = previous.ipSummaries.find((s) => s.family === family)
      if (
        a &&
        b &&
        a.scoreProvider !== null &&
        a.scoreProvider === b.scoreProvider &&
        a.scoreScale === b.scoreScale &&
        a.convertedPurityScore !== null &&
        b.convertedPurityScore !== null &&
        a.convertedPurityScore !== b.convertedPurityScore
      ) {
        items.push(
          `${family.toUpperCase()} ${a.scoreProvider}: ${b.convertedPurityScore} → ${a.convertedPurityScore}`,
        )
      }
    }
    const prevSvcMap = new Map(previous.services.map((s) => [s.targetId, s]))
    for (const svc of latest.services) {
      const old = prevSvcMap.get(svc.targetId)
      if (old && old.outcome !== svc.outcome) {
        items.push(
          `${svc.name}: ${t(`tests.outcomes.${old.outcome}`)} → ${t(`tests.outcomes.${svc.outcome}`)}`,
        )
      }
    }
    return {
      reason: items.length > 0 ? ('ok' as const) : ('no_diff' as const),
      latestAt: latest.recordedAtMs,
      previousAt: previous.recordedAtMs,
      items,
    }
  }, [attribution, diag.history, diag.nodeSnapshots, t])

  const delayHost = useMemo(() => {
    try {
      return new URL(diag.delayTestUrl).hostname || unknownLabel
    } catch {
      return unknownLabel
    }
  }, [diag.delayTestUrl, unknownLabel])

  const renderFamilyPanel = (family: 'ipv4' | 'ipv6') => {
    const obs = observations.find((entry) => entry.family === family)
    const label = family === 'ipv6' ? 'IPv6' : 'IPv4'
    if (!obs) {
      return (
        <Box
          key={family}
          sx={{
            p: 1.5,
            borderRadius: '12px',
            border: '1px solid var(--cv-border-color)',
            bgcolor: 'var(--cv-inset-bg)',
          }}
        >
          <Typography variant="subtitle2" sx={{ fontWeight: 600, mb: 0.5 }}>
            {label}
          </Typography>
          <Typography variant="caption" color="text.secondary">
            {t('home.components.ipInfo.report.familyNotDetected')}
          </Typography>
        </Box>
      )
    }

    const obsPurity = obs.purity
    const score = familyScores[family]
    const { networkType, registration } = obsPurity
    const inferred = (basis: IpFieldBasis) =>
      basis === 'local_inferred' ? ` · ${getBasisLabel(basis)}` : ''
    const hasScore =
      obsPurity.score.riskScore !== null &&
      obsPurity.score.convertedPurityScore !== null

    return (
      <Box
        key={family}
        className="cv-family cv-tabular"
        sx={{
          p: 2,
          borderRadius: '12px',
          border: '1px solid var(--cv-border-color)',
          bgcolor: 'var(--cv-inset-bg)',
          display: 'flex',
          flexDirection: 'column',
          gap: 0.5,
          minWidth: 0,
        }}
      >
        <Box
          sx={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 0.75,
            mb: 0.5,
            pb: 1,
            borderBottom: '1px solid var(--divider-color)',
          }}
        >
          <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>
            {label}
          </Typography>
          <Typography variant="caption" color="text.secondary">
            {score.total !== null
              ? `${t('home.components.ipInfo.report.qualityScoreLabel')} · ${score.total}/100`
              : t('proxies.quality.status.noScore')}
          </Typography>
        </Box>
        <Box
          sx={{
            display: 'grid',
            gridTemplateColumns:
              'repeat(auto-fit, minmax(min(100%, 230px), 1fr))',
            gap: 0.75,
          }}
        >
          <ReportRow
            label={t('home.components.ipInfo.labels.ip')}
            value={
              showIpOnScreen
                ? obs.normalizedIp
                : maskIpAddress(obs.normalizedIp, family)
            }
          />
          <ReportRow
            label={t('home.components.ipInfo.moreInfo.country')}
            value={
              obs.country
                ? `${obs.country}${obs.country_code ? ` (${obs.country_code})` : ''}`
                : unknownLabel
            }
          />
          <ReportRow
            label={t('home.components.ipInfo.labels.asn')}
            value={formatAsn(obs.asn)}
          />
          <ReportRow
            label={t('home.components.ipInfo.labels.isp')}
            value={obs.organization || unknownLabel}
          />
          <ReportRow
            label={t('home.components.ipInfo.moreInfo.typeSection')}
            value={
              getNetworkTypeLabel(networkType.value) +
              inferred(networkType.basis)
            }
            valueColor={NETWORK_TYPE_COLOR_MAP[networkType.value]}
          />
          <ReportRow
            label={t('home.components.ipInfo.moreInfo.registrationSection')}
            value={
              getRegistrationLabel(registration.status) +
              inferred(registration.basis)
            }
            valueColor={REGISTRATION_COLOR_MAP[registration.status]}
          />
        </Box>
        <ReportRow
          label={t('home.components.ipInfo.purity.title')}
          value={
            hasScore
              ? `${obsPurity.score.convertedPurityScore}% · ${getRiskLabel(obsPurity.score.riskLevel)}`
              : unknownLabel
          }
          valueColor={PURITY_TEXT_COLOR_MAP[obsPurity.score.riskLevel]}
        />
        <Box
          component="details"
          key={reportKey}
          sx={{ borderTop: 1, borderColor: 'divider', mt: 0.75, pt: 1 }}
        >
          <Box
            component="summary"
            sx={{
              cursor: 'pointer',
              color: 'primary.main',
              typography: 'caption',
              '&:hover': { textDecoration: 'underline' },
            }}
          >
            {t('home.components.ipInfo.purity.basisLabel')}
          </Box>
          <Box
            sx={{ display: 'grid', gap: 0.75, mt: 1, overflowWrap: 'anywhere' }}
          >
            <ReportRow
              label={t('home.components.ipInfo.labels.timezone')}
              value={obs.timezone || unknownLabel}
            />
            <ReportRow
              label={t('home.components.ipInfo.moreInfo.coordinates')}
              value={formatCoordinates(obs)}
            />
            <ReportRow
              label={t('home.components.ipInfo.moreInfo.scoreSection')}
              value={
                hasScore
                  ? [
                      obsPurity.score.riskScore,
                      obsPurity.score.provider,
                      obsPurity.score.scale,
                      getBasisLabel(obsPurity.score.basis),
                    ]
                      .filter((value) => value != null && value !== '')
                      .join(' · ')
                  : unknownLabel
              }
            />
            {hasScore && (
              <ReportRow
                label={t('home.components.ipInfo.purity.title')}
                value={t('home.components.ipInfo.purity.convertedHint')}
              />
            )}
            <ReportRow
              label={t('home.components.ipInfo.moreInfo.typeSection')}
              value={[getBasisLabel(networkType.basis), networkType.provider]
                .filter(Boolean)
                .join(' · ')}
            />
            <ReportRow
              label={t('home.components.ipInfo.moreInfo.registrationSection')}
              value={[
                getBasisLabel(registration.basis),
                registration.rirCountryCode &&
                  `RIR ${registration.rirCountryCode}`,
                registration.geoCountryCode &&
                  `Geo ${registration.geoCountryCode}`,
              ]
                .filter(Boolean)
                .join(' · ')}
            />
            {obs.mismatches.length > 0 && (
              <Box sx={{ mt: 0.5 }}>
                <Typography
                  variant="caption"
                  color="warning.main"
                  sx={{ fontWeight: 600, display: 'block' }}
                >
                  {t('home.components.ipInfo.purity.mismatchTitle')}
                </Typography>
                {obs.mismatches.map((mismatch) => (
                  <Typography
                    key={`${mismatch.provider}:${mismatch.reason}:${mismatch.receivedTarget ?? 'none'}`}
                    variant="caption"
                    color="text.secondary"
                    sx={{ display: 'block' }}
                  >
                    • {mismatch.provider}: {getMismatchLabel(mismatch.reason)}
                  </Typography>
                ))}
              </Box>
            )}
            <Divider sx={{ my: 0.5 }} />
            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.3 }}>
              <ReportRow
                label={t('home.components.ipInfo.report.qualityScoreLabel')}
                value={t('home.components.ipInfo.report.scoreBreakdown', {
                  l: score.latencyScore?.toFixed(0) ?? '—',
                  p: score.purityScore?.toFixed(0) ?? '—',
                  s: score.serviceScore?.toFixed(0) ?? '—',
                })}
              />
              {score.total === null && score.missingReasons.length > 0 && (
                <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.4 }}>
                  {score.missingReasons.map((reason) => (
                    <Chip
                      key={`${family}-${reason}`}
                      size="small"
                      variant="outlined"
                      color="warning"
                      label={
                        reason === 'missing_latency_samples'
                          ? t(
                              'home.components.ipInfo.report.scoreMissingLatency',
                              { count: score.delaySampleCount },
                            )
                          : reason === 'service_exit_unconfirmed'
                            ? t(
                                'home.components.ipInfo.report.scoreMissingExit',
                              )
                            : t(`proxies.quality.missingReasons.${reason}`)
                      }
                      sx={{ height: 18, fontSize: '0.62rem' }}
                    />
                  ))}
                </Box>
              )}
            </Box>
          </Box>
        </Box>
      </Box>
    )
  }

  return (
    <BaseDialog
      open={open}
      title={t('home.components.ipInfo.report.title')}
      contentSx={{
        width: 640,
        maxWidth: '100%',
        boxSizing: 'border-box',
        pt: 1,
      }}
      disableCancel
      okBtn={t('shared.actions.close')}
      onOk={onClose}
      onClose={onClose}
    >
      <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
        {/* Header badges + action bar */}
        <Box
          sx={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 1,
          }}
        >
          <Box
            sx={{
              display: 'flex',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 0.75,
              minWidth: 0,
            }}
          >
            <Chip
              size="small"
              color={attribution?.attributable ? 'success' : 'default'}
              variant="outlined"
              label={
                attribution?.attributable && attribution.nodeName
                  ? t('home.components.ipInfo.context.requestExit') +
                    ' · ' +
                    attribution.nodeName
                  : t('home.components.ipInfo.context.requestExit')
              }
            />
            {isExpired && (
              <Chip
                size="small"
                color="warning"
                label={t('home.components.ipInfo.report.expiredBadge')}
              />
            )}
            <Typography variant="caption" color="text.secondary">
              {t('home.components.ipInfo.labels.observedAt')}:{' '}
              {formatTime(observedAtMs)} ({formatRelative(observedAtMs)})
            </Typography>
          </Box>

          <Box
            sx={{
              display: 'flex',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 0.75,
            }}
          >
            {!isReadOnlySnapshot && (
              <>
                <Button
                  size="small"
                  variant="outlined"
                  startIcon={<RefreshOutlined fontSize="small" />}
                  disabled={diag.ipIsLoading}
                  onClick={() => void ipCheckController.refresh()}
                >
                  {t('home.components.ipInfo.report.refreshIp')}
                </Button>
                {isRunning ? (
                  <Button
                    size="small"
                    variant="outlined"
                    color="warning"
                    startIcon={<StopRounded fontSize="small" />}
                    onClick={() => diagnosticController.cancelJointCheck()}
                  >
                    {t('home.components.ipInfo.report.cancelCheck')}
                  </Button>
                ) : (
                  <Button
                    size="small"
                    variant="contained"
                    startIcon={<PlayArrowRounded fontSize="small" />}
                    onClick={() => void diagnosticController.runJointCheck()}
                  >
                    {t('home.components.ipInfo.report.jointCheck')}
                  </Button>
                )}
              </>
            )}
            <Button
              size="small"
              variant="outlined"
              startIcon={<ContentCopyRounded fontSize="small" />}
              onClick={() => void handleCopySanitized()}
            >
              {copied
                ? t('home.components.ipInfo.report.copiedShort')
                : t('home.components.ipInfo.report.copySanitized')}
            </Button>
          </Box>
        </Box>

        {(diag.ipIsLoading || isRunning) && !isReadOnlySnapshot && (
          <LinearProgress sx={{ borderRadius: 999 }} />
        )}

        {!isReadOnlySnapshot && (
          <Box
            sx={{
              display: 'flex',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 0.75,
            }}
          >
            <Chip
              size="small"
              variant="outlined"
              color={
                diag.ipIsLoading
                  ? 'info'
                  : diag.ipError
                    ? 'error'
                    : observations.length > 0
                      ? 'success'
                      : 'default'
              }
              label={t('home.components.ipInfo.report.progressIp', {
                status: diag.ipIsLoading
                  ? t('home.components.ipInfo.report.dnsStatus.checking')
                  : diag.ipError
                    ? t('home.components.ipInfo.report.delayStatus.failed')
                    : observations.length > 0
                      ? t('home.components.ipInfo.report.delayStatus.done')
                      : t('home.components.ipInfo.report.delayStatus.idle'),
              })}
              sx={{ height: 22, fontSize: '0.68rem' }}
            />
            <Chip
              size="small"
              variant="outlined"
              color={
                delayStatus === 'done'
                  ? 'success'
                  : diag.jointDelay.status === 'failed'
                    ? 'warning'
                    : diag.jointDelay.status === 'running'
                      ? 'info'
                      : 'default'
              }
              label={t('home.components.ipInfo.report.progressDelay', {
                count: sampleCount,
                target: diag.jointDelay.targetSamples,
                status: t(
                  `home.components.ipInfo.report.delayStatus.${delayStatus}`,
                ),
              })}
              sx={{ height: 22, fontSize: '0.68rem' }}
            />
            {selectedIds.length > 0 && (
              <Chip
                size="small"
                variant="outlined"
                color={diag.loadingTargetIds.length > 0 ? 'info' : 'default'}
                label={t('home.components.ipInfo.report.progressServices', {
                  done: selectedIds.filter((id) => {
                    const obs = serviceResults[id]
                    return Boolean(
                      obs &&
                        !obs.legacyPendingRetest &&
                        obs.outcome !== 'pending',
                    )
                  }).length,
                  total: selectedIds.length,
                })}
                sx={{ height: 22, fontSize: '0.68rem' }}
              />
            )}
            {diag.jointDelay.status === 'failed' && !isRunning && (
              <Button
                size="small"
                variant="text"
                onClick={() => void diagnosticController.retryLatencyTopUp()}
              >
                {t('home.components.ipInfo.report.retryLatency')}
              </Button>
            )}
          </Box>
        )}

        {diag.jointDelay.status === 'failed' &&
          diag.jointDelay.error &&
          !isReadOnlySnapshot && (
            <Alert severity="warning" sx={{ py: 0.25 }}>
              {diag.jointDelay.error}
            </Alert>
          )}

        {diag.ipError && !isReadOnlySnapshot && (
          <Alert severity="error" sx={{ py: 0.5 }}>
            {diag.ipError}
          </Alert>
        )}

        {/* Dual-stack independent IP observations */}
        <Box
          sx={{
            display: 'grid',
            gridTemplateColumns: {
              xs: '1fr',
              sm: showV6 ? 'minmax(0,1fr) minmax(0,1fr)' : 'minmax(0,1fr)',
            },
            gap: 1.25,
          }}
        >
          {renderFamilyPanel('ipv4')}
          {showV6 && renderFamilyPanel('ipv6')}
        </Box>

        <Divider />

        {ipv6Missing && (
          <Button
            size="small"
            aria-expanded={showV6}
            onClick={() => setExpandedFor(showV6 ? null : reportKey)}
            sx={{ alignSelf: 'flex-start', textTransform: 'none' }}
            startIcon={
              <ExpandMoreRounded
                className="cv-chevron"
                sx={{ transform: showV6 ? 'rotate(180deg)' : 'none' }}
              />
            }
          >
            IPv6 · {t('home.components.ipInfo.report.familyNotDetected')}
          </Button>
        )}

        {/* Service summary section */}
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
          <Box
            sx={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 0.75,
            }}
          >
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
              <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>
                {t('home.components.ipInfo.report.servicesTitle')}
              </Typography>
              {(selectedIds.length > 0 || serviceSummary.webTotal > 0) && (
                <Typography variant="caption" color="text.secondary">
                  {selectedIds.length > 0 &&
                    t('home.components.ipInfo.report.servicesCounts', {
                      available: serviceSummary.available,
                      restricted: serviceSummary.restricted,
                      unconfirmed: serviceSummary.unconfirmed,
                    })}
                  {serviceSummary.webTotal > 0
                    ? `${selectedIds.length > 0 ? ' · ' : ''}${t(
                        'home.components.ipInfo.report.webCounts',
                        {
                          reachable: serviceSummary.webReachable,
                          total: serviceSummary.webTotal,
                        },
                      )}`
                    : ''}
                </Typography>
              )}
            </Box>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
              {!isReadOnlySnapshot && retryableCount > 0 && !isRunning && (
                <Button
                  size="small"
                  variant="text"
                  onClick={() =>
                    void diagnosticController.retryFailedServices()
                  }
                >
                  {t('home.components.ipInfo.report.retryFailed', {
                    count: retryableCount,
                  })}
                </Button>
              )}
              <Button
                size="small"
                variant="text"
                endIcon={<OpenInNewRounded fontSize="inherit" />}
                onClick={() => handleJumpToUnlock()}
              >
                {t('home.components.ipInfo.report.viewAllServices')}
              </Button>
            </Box>
          </Box>

          {!isReadOnlySnapshot && functionalTargets.length > 0 && (
            <>
              <Box
                sx={{
                  display: 'flex',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: 0.6,
                }}
              >
                <Typography variant="caption" color="text.secondary">
                  {t('home.components.ipInfo.report.selectTargetsLabel')}:
                </Typography>
                {functionalTargets.map((target) => {
                  const selected = selectedIds.includes(target.id)
                  return (
                    <Chip
                      key={`sel-${target.id}`}
                      size="small"
                      color={selected ? 'primary' : 'default'}
                      variant={selected ? 'filled' : 'outlined'}
                      label={target.name}
                      onClick={() =>
                        diagnosticController.toggleTargetSelection(target.id)
                      }
                      sx={{ height: 22, fontSize: '0.68rem' }}
                    />
                  )
                })}
              </Box>
              <Typography variant="caption" color="text.secondary">
                {t('home.components.ipInfo.report.targetsDisclosure', {
                  url: delayHost,
                })}
              </Typography>
            </>
          )}

          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75 }}>
            {selectedIds.map((targetId) => {
              const obs = serviceResults[targetId]
              const target = diag.targets.find((item) => item.id === targetId)
              const name = obs?.name ?? target?.name ?? targetId
              const outcome: ServiceOutcome = obs?.outcome ?? 'pending'
              const exitUnconfirmed =
                obs &&
                (outcome === 'available' || outcome === 'restricted') &&
                obs.exitEvidence.status !== 'confirmed'
              return (
                <Chip
                  key={targetId}
                  size="small"
                  color={getOutcomeChipColor(outcome)}
                  variant="outlined"
                  label={`${name} · ${getOutcomeLabel(outcome)}${
                    exitUnconfirmed
                      ? ` · ${t('home.components.ipInfo.report.exitUnconfirmedTag')}`
                      : ''
                  }`}
                  onClick={() =>
                    handleJumpToUnlock({
                      focusTargetId: targetId,
                      filterStatus: mapOutcomeToFilterStatus(outcome),
                    })
                  }
                />
              )
            })}
          </Box>
        </Box>

        <Divider />

        {/* Recent changes + opt-in history controls */}
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.75 }}>
          <Box
            sx={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 0.75,
            }}
          >
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
              <HistoryRounded fontSize="small" color="action" />
              <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>
                {t('home.components.ipInfo.report.changesTitle')}
              </Typography>
            </Box>
            <Box
              sx={{
                display: 'flex',
                alignItems: 'center',
                gap: 1,
                flexWrap: 'wrap',
              }}
            >
              <FormControlLabel
                sx={{ m: 0, gap: 1 }}
                control={
                  <Switch
                    size="small"
                    checked={diag.historyEnabled}
                    onChange={(_, checked) =>
                      diagnosticController.setHistoryEnabled(checked)
                    }
                  />
                }
                label={
                  <Typography variant="caption">
                    {t('home.components.ipInfo.report.saveHistoryOptIn')}
                  </Typography>
                }
              />
              <Button
                size="small"
                color="inherit"
                disabled={diag.history.length === 0}
                onClick={() => diagnosticController.clearHistory()}
              >
                {t('home.components.ipInfo.report.clearHistory')}
              </Button>
            </Box>
          </Box>

          {comparableChanges.reason === 'ok' ? (
            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.25 }}>
              <Typography variant="caption" color="text.secondary">
                {`${formatTime(comparableChanges.previousAt ?? null)} → ${formatTime(comparableChanges.latestAt ?? null)}`}
              </Typography>
              {comparableChanges.items.map((line) => (
                <Typography key={line} variant="caption">
                  • {line}
                </Typography>
              ))}
            </Box>
          ) : (
            diag.historyEnabled && (
              <Typography variant="caption" color="text.secondary">
                {comparableChanges.reason === 'unattributed'
                  ? t('home.components.ipInfo.report.noHistoryUnattributed')
                  : comparableChanges.reason === 'insufficient'
                    ? t('home.components.ipInfo.report.noHistoryInsufficient')
                    : t('home.components.ipInfo.report.noHistoryDiff')}
              </Typography>
            )
          )}
        </Box>

        <Divider />

        {/* Opt-in DNS consistency check */}
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.75 }}>
          <Box
            sx={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 0.75,
            }}
          >
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
              <DnsOutlined fontSize="small" color="action" />
              <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>
                {t('home.components.ipInfo.report.dnsTitle')}
              </Typography>
              <Chip
                size="small"
                variant="outlined"
                label={t(
                  `home.components.ipInfo.report.dnsStatus.${diag.dnsState.status}`,
                )}
                sx={{ height: 20, fontSize: '0.68rem' }}
              />
            </Box>
            {!isReadOnlySnapshot && (
              <Box
                sx={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 1,
                  flexWrap: 'wrap',
                }}
              >
                <FormControlLabel
                  sx={{ m: 0, gap: 1 }}
                  control={
                    <Switch
                      size="small"
                      checked={dnsConsent}
                      onChange={(_, checked) => setDnsConsent(checked)}
                    />
                  }
                  label={
                    <Typography variant="caption">
                      {t('home.components.ipInfo.report.dnsConsent')}
                    </Typography>
                  }
                />
                <Button
                  size="small"
                  variant="outlined"
                  disabled={!dnsConsent || diag.dnsState.status === 'checking'}
                  onClick={() =>
                    void diagnosticController.checkDnsConsistencyWithConsent(
                      dnsConsent,
                    )
                  }
                >
                  {t('home.components.ipInfo.report.dnsRun')}
                </Button>
              </Box>
            )}
          </Box>
        </Box>
      </Box>
    </BaseDialog>
  )
}
