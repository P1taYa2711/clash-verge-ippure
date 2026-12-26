import {
  AssessmentOutlined,
  OpenInNewRounded,
  StarBorderRounded,
  StarRounded,
} from '@mui/icons-material'
import {
  Box,
  Button,
  Chip,
  Divider,
  IconButton,
  Typography,
} from '@mui/material'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router'

import { BaseDialog } from '@/components/base'
import { IpHealthReportDialog } from '@/components/home/ip-health-report-dialog'
import type {
  NodeDiagnosticSnapshot,
  NodeQualityScore,
  ServiceOutcome,
} from '@/services/diagnostic-types'
import { NODE_SCORE_WEIGHTS } from '@/services/node-scoring'

const formatSubScore = (value: number | null): string =>
  value !== null ? value.toFixed(1) : '--'

const getOutcomeChipColor = (
  outcome: ServiceOutcome,
): 'success' | 'error' | 'warning' | 'info' | 'default' => {
  switch (outcome) {
    case 'available':
      return 'success'
    case 'restricted':
    case 'error_tls':
    case 'error_dns':
    case 'error_timeout':
    case 'error_network':
      return 'error'
    case 'web_reachable':
      return 'info'
    case 'challenge':
    case 'login_required':
    case 'forbidden':
    case 'rate_limited':
    case 'region_only':
      return 'warning'
    case 'pending':
    case 'cancelled':
      return 'default'
  }
}

export interface NodeQualityDialogProps {
  open: boolean
  onClose: () => void
  nodeName: string
  score: NodeQualityScore | null
  snapshot: NodeDiagnosticSnapshot | null
  isFavorite: boolean
  onToggleFavorite?: () => void
  selectedFunctionalTargetIds: readonly string[]
  targetNameMap: ReadonlyMap<string, string>
}

export const NodeQualityDialog = ({
  open,
  onClose,
  nodeName,
  score,
  snapshot,
  isFavorite,
  onToggleFavorite,
  selectedFunctionalTargetIds,
  targetNameMap,
}: NodeQualityDialogProps) => {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const [reportOpen, setReportOpen] = useState(false)

  const handleJumpService = (targetId: string) => {
    onClose()
    void navigate('/unlock', { state: { focusTargetId: targetId } })
  }

  return (
    <>
      <BaseDialog
        open={open}
        title={t('proxies.quality.detailTitle', { name: nodeName })}
        contentSx={{ width: 480, maxWidth: '100%', pt: 1 }}
        disableCancel
        okBtn={t('shared.actions.close')}
        onOk={onClose}
        onClose={onClose}
      >
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.25 }}>
          <Box
            sx={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 1,
              flexWrap: 'wrap',
            }}
          >
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
              <Chip
                size="small"
                icon={<AssessmentOutlined fontSize="small" />}
                color={
                  score?.total !== null && score?.total !== undefined
                    ? score.total >= 80
                      ? 'success'
                      : score.total >= 60
                        ? 'info'
                        : 'warning'
                    : 'default'
                }
                label={
                  score?.total !== null && score?.total !== undefined
                    ? `${score.total} / 100 (${score.family.toUpperCase()})`
                    : t('proxies.quality.status.noScore')
                }
                sx={{ fontWeight: 600 }}
              />
              {score?.expired && (
                <Chip
                  size="small"
                  color="warning"
                  label={t('proxies.quality.status.expired')}
                />
              )}
              {score && !score.attributable && (
                <Chip
                  size="small"
                  variant="outlined"
                  label={t('proxies.quality.status.unattributed')}
                />
              )}
            </Box>

            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
              {onToggleFavorite && (
                <IconButton
                  size="small"
                  aria-label={t('proxies.quality.actions.favorite')}
                  onClick={onToggleFavorite}
                  color={isFavorite ? 'warning' : 'default'}
                >
                  {isFavorite ? (
                    <StarRounded fontSize="small" />
                  ) : (
                    <StarBorderRounded fontSize="small" />
                  )}
                </IconButton>
              )}
              <Button
                size="small"
                variant="outlined"
                startIcon={<OpenInNewRounded fontSize="small" />}
                disabled={!snapshot}
                onClick={() => setReportOpen(true)}
              >
                {t('proxies.quality.actions.viewReport')}
              </Button>
            </Box>
          </Box>

          {/* Formula & weights */}
          <Typography variant="caption" color="text.secondary">
            {t('proxies.quality.weightsHint', {
              wL: Math.round(NODE_SCORE_WEIGHTS.latency * 100),
              wP: Math.round(NODE_SCORE_WEIGHTS.purity * 100),
              wS: Math.round(NODE_SCORE_WEIGHTS.services * 100),
            })}
          </Typography>

          <Box
            sx={{
              display: 'grid',
              gridTemplateColumns: 'repeat(3, 1fr)',
              gap: 1,
            }}
          >
            <Box
              sx={{
                p: 1,
                borderRadius: '10px',
                border: '1px solid var(--cv-border-color)',
                bgcolor: 'var(--cv-inset-bg)',
              }}
            >
              <Typography variant="caption" color="text.secondary">
                {t('proxies.quality.metrics.latency')} (L)
              </Typography>
              <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>
                {formatSubScore(score?.latencyScore ?? null)}
              </Typography>
              <Typography
                variant="caption"
                color="text.secondary"
                sx={{ display: 'block', fontSize: '0.66rem' }}
              >
                {score?.medianDelayMs !== null &&
                score?.medianDelayMs !== undefined
                  ? `${Math.round(score.medianDelayMs)} ms (${score.delaySampleCount}/3)`
                  : `${score?.delaySampleCount ?? 0}/3`}
              </Typography>
            </Box>
            <Box
              sx={{
                p: 1,
                borderRadius: '10px',
                border: '1px solid var(--cv-border-color)',
                bgcolor: 'var(--cv-inset-bg)',
              }}
            >
              <Typography variant="caption" color="text.secondary">
                {t('proxies.quality.metrics.purity')} (P)
              </Typography>
              <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>
                {formatSubScore(score?.purityScore ?? null)}
              </Typography>
              <Typography
                variant="caption"
                color="text.secondary"
                sx={{ display: 'block', fontSize: '0.66rem' }}
                noWrap
              >
                {score?.scoreProvider ?? t('proxies.quality.status.noSource')}
              </Typography>
            </Box>
            <Box
              sx={{
                p: 1,
                borderRadius: '10px',
                border: '1px solid var(--cv-border-color)',
                bgcolor: 'var(--cv-inset-bg)',
              }}
            >
              <Typography variant="caption" color="text.secondary">
                {t('proxies.quality.metrics.services')} (S)
              </Typography>
              <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>
                {formatSubScore(score?.serviceScore ?? null)}
              </Typography>
              <Typography
                variant="caption"
                color="text.secondary"
                sx={{ display: 'block', fontSize: '0.66rem' }}
              >
                {score
                  ? `${score.availableCount}/${score.functionalTotal}`
                  : '0/0'}
              </Typography>
            </Box>
          </Box>

          {score && score.missingReasons.length > 0 && (
            <Box>
              <Typography
                variant="caption"
                color="warning.main"
                sx={{ fontWeight: 600, display: 'block', mb: 0.25 }}
              >
                {t('proxies.quality.missingTitle')}
              </Typography>
              <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5 }}>
                {score.missingReasons.map((reason) => (
                  <Chip
                    key={reason}
                    size="small"
                    variant="outlined"
                    color="warning"
                    label={
                      reason === 'missing_latency_samples'
                        ? t(
                            'proxies.quality.missingReasons.missing_latency_samples_count',
                            { count: score.delaySampleCount },
                          )
                        : t(`proxies.quality.missingReasons.${reason}`)
                    }
                    sx={{ height: 22, fontSize: '0.68rem' }}
                  />
                ))}
              </Box>
            </Box>
          )}

          <Divider />

          <Box>
            <Typography
              variant="caption"
              color="text.secondary"
              sx={{ display: 'block', mb: 0.5 }}
            >
              {t('proxies.quality.metrics.services')} (
              {score?.availableCount ?? 0} /{' '}
              {selectedFunctionalTargetIds.length})
            </Typography>
            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5 }}>
              {selectedFunctionalTargetIds.map((targetId) => {
                const obs = snapshot?.serviceResults[targetId]
                const name =
                  obs?.name ?? targetNameMap.get(targetId) ?? targetId
                const outcome: ServiceOutcome = obs?.outcome ?? 'pending'
                const exitUnconfirmed =
                  obs &&
                  (outcome === 'available' || outcome === 'restricted') &&
                  obs.exitEvidence.status !== 'confirmed'
                return (
                  <Chip
                    key={targetId}
                    size="small"
                    variant="outlined"
                    color={getOutcomeChipColor(outcome)}
                    label={`${name} · ${t(`tests.outcomes.${outcome}`)}${
                      exitUnconfirmed
                        ? ` · ${t('proxies.quality.status.exitUnconfirmed')}`
                        : ''
                    }`}
                    onClick={() => handleJumpService(targetId)}
                  />
                )
              })}
            </Box>
          </Box>

          <Typography variant="caption" color="text.secondary">
            {`${t('proxies.quality.metrics.delayTestUrl')}: ${score?.delayTestUrl ?? snapshot?.delayTestUrl ?? '--'}`}
            {score?.scoreScale ? ` · ${score.scoreScale}` : ''}
          </Typography>
        </Box>
      </BaseDialog>

      <IpHealthReportDialog
        open={reportOpen}
        onClose={() => setReportOpen(false)}
        snapshot={snapshot}
      />
    </>
  )
}
