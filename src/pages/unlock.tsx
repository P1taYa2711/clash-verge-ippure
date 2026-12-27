import {
  AddRounded,
  CancelOutlined,
  CheckCircleOutlined,
  DeleteOutlineRounded,
  EditOutlined,
  HelpOutlined,
  PendingOutlined,
  RefreshRounded,
  ReplayRounded,
  SearchRounded,
  StopRounded,
  WarningAmberRounded,
} from '@mui/icons-material'
import {
  Alert,
  Box,
  Button,
  Card,
  Checkbox,
  Chip,
  CircularProgress,
  Divider,
  Grid,
  IconButton,
  InputBase,
  LinearProgress,
  MenuItem,
  TextField,
  Tooltip,
  Typography,
  alpha,
  useTheme,
} from '@mui/material'
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { useTranslation } from 'react-i18next'
import { useLocation } from 'react-router'

import { BaseDialog, BaseEmpty, BasePage } from '@/components/base'
import { diagnosticController } from '@/services/diagnostic-controller'
import {
  isServiceOutcomeRetryable,
  type ServiceCategory,
  type ServiceObservation,
  type ServiceOutcome,
  type ServiceTargetDef,
} from '@/services/diagnostic-types'
import { FLAG_EMOJI_FONT_FAMILY } from '@/utils/country-flag'

import { formatDisplayHost } from './unlock-utils'

type StatusFilter =
  | 'all'
  | 'available'
  | 'restricted'
  | 'unconfirmed'
  | 'failed'

const CATEGORIES: readonly ('all' | ServiceCategory)[] = [
  'all',
  'ai',
  'dev',
  'media',
  'social',
  'custom',
  'other',
]

const STATUS_FILTERS: readonly StatusFilter[] = [
  'all',
  'available',
  'restricted',
  'unconfirmed',
  'failed',
]

const matchesStatusFilter = (
  outcome: ServiceOutcome,
  filter: StatusFilter,
): boolean => {
  if (filter === 'all') return true
  if (filter === 'available') {
    return outcome === 'available' || outcome === 'web_reachable'
  }
  if (filter === 'restricted') return outcome === 'restricted'
  if (filter === 'unconfirmed') {
    return (
      outcome === 'pending' ||
      outcome === 'region_only' ||
      outcome === 'challenge' ||
      outcome === 'login_required' ||
      outcome === 'forbidden' ||
      outcome === 'rate_limited'
    )
  }
  return (
    outcome === 'error_tls' ||
    outcome === 'error_dns' ||
    outcome === 'error_timeout' ||
    outcome === 'error_network' ||
    outcome === 'cancelled'
  )
}

const getOutcomeColor = (
  outcome: ServiceOutcome,
): 'default' | 'success' | 'error' | 'warning' | 'info' => {
  switch (outcome) {
    case 'available':
      return 'success'
    case 'web_reachable':
      return 'info'
    case 'restricted':
    case 'error_tls':
    case 'error_dns':
    case 'error_timeout':
    case 'error_network':
      return 'error'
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

const getOutcomeIcon = (outcome: ServiceOutcome) => {
  switch (outcome) {
    case 'available':
    case 'web_reachable':
      return <CheckCircleOutlined />
    case 'restricted':
    case 'error_tls':
    case 'error_dns':
    case 'error_timeout':
    case 'error_network':
      return <CancelOutlined />
    case 'challenge':
    case 'login_required':
    case 'forbidden':
    case 'rate_limited':
    case 'region_only':
      return <WarningAmberRounded />
    case 'pending':
    case 'cancelled':
      return <PendingOutlined />
    default:
      return <HelpOutlined />
  }
}

interface UnlockLocationState {
  focusTargetId?: string
  filterCategory?: 'all' | ServiceCategory
  filterStatus?: StatusFilter
}

const UnlockPage = () => {
  const { t } = useTranslation()
  const theme = useTheme()
  const location = useLocation()
  const cardMapRef = useRef<Record<string, HTMLDivElement | null>>({})
  const lastLocationKeyRef = useRef(location.key)

  const diag = useSyncExternalStore(
    diagnosticController.subscribe,
    diagnosticController.getSnapshot,
  )

  const initialLocState = location.state as UnlockLocationState | null
  const [searchText, setSearchText] = useState('')
  const [categoryFilter, setCategoryFilter] = useState<'all' | ServiceCategory>(
    () => initialLocState?.filterCategory ?? 'all',
  )
  const [statusFilter, setStatusFilter] = useState<StatusFilter>(
    () => initialLocState?.filterStatus ?? 'all',
  )
  const [highlightedId, setHighlightedId] = useState<string | null>(
    () => initialLocState?.focusTargetId ?? null,
  )
  const [checkedIds, setCheckedIds] = useState<string[]>([])
  const [nowMs, setNowMs] = useState(() => Date.now())

  // Add / Edit custom target modal state
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editingTargetId, setEditingTargetId] = useState<string | null>(null)
  const [customName, setCustomName] = useState('')
  const [customUrl, setCustomUrl] = useState('')
  const [customCategory, setCustomCategory] =
    useState<ServiceCategory>('custom')
  const [customFormError, setCustomFormError] = useState<string | null>(null)

  useEffect(() => {
    diagnosticController.init().catch(() => {})
  }, [])

  // Consume deep-link state from B (IP report) or D (node detail) without triggering new checks.
  useEffect(() => {
    const state = location.state as UnlockLocationState | null
    let stateTimer: number | undefined
    let scrollTimer: number | undefined
    if (lastLocationKeyRef.current !== location.key) {
      lastLocationKeyRef.current = location.key
      if (state) {
        stateTimer = window.setTimeout(() => {
          if (state.filterCategory) {
            setCategoryFilter(state.filterCategory)
          }
          if (state.filterStatus) {
            setStatusFilter(state.filterStatus)
          }
          if (state.focusTargetId) {
            setHighlightedId(state.focusTargetId)
          }
        }, 0)
      }
    }
    if (state?.focusTargetId) {
      const targetId = state.focusTargetId
      scrollTimer = window.setTimeout(() => {
        cardMapRef.current[targetId]?.scrollIntoView({
          behavior: 'smooth',
          block: 'center',
        })
      }, 120)
    }
    return () => {
      if (stateTimer !== undefined) {
        window.clearTimeout(stateTimer)
      }
      if (scrollTimer !== undefined) {
        window.clearTimeout(scrollTimer)
      }
    }
  }, [location.key, location.state])

  const hasActiveCooldown = useMemo(
    () =>
      Object.values(diag.serviceResults).some(
        (obs) =>
          obs.outcome === 'rate_limited' && obs.retryAfterUntilMs !== null,
      ),
    [diag.serviceResults],
  )

  useEffect(() => {
    if (!hasActiveCooldown) return
    const kickoff = window.setTimeout(() => setNowMs(Date.now()), 0)
    const interval = window.setInterval(() => setNowMs(Date.now()), 1000)
    return () => {
      window.clearTimeout(kickoff)
      window.clearInterval(interval)
    }
  }, [hasActiveCooldown])

  const isRunning = diag.loadingTargetIds.length > 0

  const filteredTargets = useMemo(() => {
    const query = searchText.trim().toLowerCase()
    return diag.targets.filter((target) => {
      if (categoryFilter !== 'all' && target.category !== categoryFilter) {
        return false
      }
      const obs = diag.serviceResults[target.id]
      const outcome: ServiceOutcome = obs?.outcome ?? 'pending'
      if (!matchesStatusFilter(outcome, statusFilter)) {
        return false
      }
      if (!query) return true
      return (
        target.name.toLowerCase().includes(query) ||
        (target.url?.toLowerCase().includes(query) ?? false) ||
        (obs?.region?.toLowerCase().includes(query) ?? false)
      )
    })
  }, [
    categoryFilter,
    diag.serviceResults,
    diag.targets,
    searchText,
    statusFilter,
  ])

  const retryableCount = useMemo(
    () =>
      diag.targets.filter((target) => {
        const obs = diag.serviceResults[target.id]
        return obs ? isServiceOutcomeRetryable(obs.outcome) : false
      }).length,
    [diag.serviceResults, diag.targets],
  )

  const handleOpenAddDialog = () => {
    setEditingTargetId(null)
    setCustomName('')
    setCustomUrl('')
    setCustomCategory('custom')
    setCustomFormError(null)
    setDialogOpen(true)
  }

  const handleOpenEditDialog = (target: ServiceTargetDef) => {
    setEditingTargetId(target.id)
    setCustomName(target.name)
    setCustomUrl(target.url ?? '')
    setCustomCategory(target.category)
    setCustomFormError(null)
    setDialogOpen(true)
  }

  const handleCloseDialog = () => {
    setDialogOpen(false)
    setEditingTargetId(null)
    setCustomFormError(null)
  }

  const handleSaveCustomTarget = () => {
    const res = editingTargetId
      ? diagnosticController.updateCustomTarget(editingTargetId, {
          name: customName,
          url: customUrl,
          category: customCategory,
        })
      : diagnosticController.addCustomTarget({
          name: customName,
          url: customUrl,
          category: customCategory,
        })

    if (!res.ok) {
      switch (res.reason) {
        case 'name_required':
          setCustomFormError(t('tests.modals.test.errors.nameRequired'))
          break
        case 'duplicate':
          setCustomFormError(
            t('tests.unlock.page.customModal.errors.duplicateName'),
          )
          break
        case 'empty':
          setCustomFormError(t('tests.modals.test.errors.urlRequired'))
          break
        case 'credentials':
          setCustomFormError(
            t('tests.unlock.page.customModal.errors.credentialsForbidden'),
          )
          break
        default:
          setCustomFormError(
            t('tests.unlock.page.customModal.errors.invalidUrl'),
          )
      }
      return
    }
    handleCloseDialog()
  }

  const toggleChecked = (id: string) => {
    setCheckedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    )
  }

  const isDark = theme.palette.mode === 'dark'
  const attribution = diag.context?.attribution

  const getStatusBorderColor = (outcome: ServiceOutcome) => {
    const color = getOutcomeColor(outcome)
    if (color === 'success') return theme.palette.success.main
    if (color === 'info') return theme.palette.info.main
    if (color === 'warning') return theme.palette.warning.main
    if (color === 'error') return theme.palette.error.main
    return theme.palette.divider
  }

  return (
    <BasePage
      title={t('tests.unlock.page.title')}
      header={
        <Box
          sx={{
            display: 'flex',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 0.75,
          }}
        >
          {isRunning ? (
            <Button
              size="small"
              variant="outlined"
              color="warning"
              startIcon={<StopRounded fontSize="small" />}
              onClick={() => diagnosticController.cancelServiceCheck()}
            >
              {t('tests.unlock.page.actions.cancel')}
            </Button>
          ) : (
            <>
              {retryableCount > 0 && (
                <Button
                  size="small"
                  variant="outlined"
                  startIcon={<ReplayRounded fontSize="small" />}
                  onClick={() =>
                    void diagnosticController.retryFailedServices()
                  }
                >
                  {t('tests.unlock.page.actions.retryFailed', {
                    count: retryableCount,
                  })}
                </Button>
              )}
              {checkedIds.length > 0 && (
                <Button
                  size="small"
                  variant="outlined"
                  onClick={() =>
                    void diagnosticController.runServiceCheck(checkedIds)
                  }
                >
                  {t('tests.unlock.page.actions.testSelected', {
                    count: checkedIds.length,
                  })}
                </Button>
              )}
            </>
          )}

          <Tooltip title={t('tests.unlock.page.actions.add')} arrow>
            <span>
              <IconButton
                size="small"
                aria-label={t('tests.unlock.page.actions.add')}
                disabled={isRunning}
                onClick={handleOpenAddDialog}
                sx={{
                  width: 34,
                  height: 34,
                  borderRadius: '10px',
                  bgcolor: 'var(--cv-card-bg)',
                  border: '1px solid var(--cv-border-color)',
                  color: 'text.primary',
                  '&:hover': { bgcolor: 'var(--cv-hover-bg)' },
                }}
              >
                <AddRounded fontSize="small" />
              </IconButton>
            </span>
          </Tooltip>

          <Tooltip
            title={
              isRunning
                ? t('tests.unlock.page.actions.testing')
                : t('tests.page.actions.testAll')
            }
            arrow
          >
            <span>
              <IconButton
                size="small"
                aria-label={t('tests.page.actions.testAll')}
                disabled={diag.targets.length === 0 || isRunning}
                onClick={() => void diagnosticController.runServiceCheck()}
                sx={{
                  width: 34,
                  height: 34,
                  borderRadius: '10px',
                  bgcolor: theme.palette.primary.main,
                  color: theme.palette.primary.contrastText,
                  '&:hover': { bgcolor: theme.palette.primary.dark },
                  '&.Mui-disabled': {
                    bgcolor: alpha(theme.palette.primary.main, 0.35),
                    color: alpha(theme.palette.primary.contrastText, 0.7),
                  },
                }}
              >
                {isRunning ? (
                  <CircularProgress size={16} color="inherit" />
                ) : (
                  <RefreshRounded fontSize="small" />
                )}
              </IconButton>
            </span>
          </Tooltip>
        </Box>
      }
    >
      <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
        {/* Attribution banner + search + filters */}
        <Box
          sx={{
            p: 1.25,
            borderRadius: '12px',
            bgcolor: 'var(--cv-card-bg)',
            border: '1px solid var(--cv-border-color)',
            display: 'flex',
            flexDirection: 'column',
            gap: 1,
          }}
        >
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
                variant="outlined"
                color={attribution?.attributable ? 'success' : 'default'}
                label={
                  attribution?.attributable && attribution.nodeName
                    ? t('tests.unlock.page.attribution.confirmed', {
                        node: attribution.nodeName,
                      })
                    : t('tests.unlock.page.attribution.unattributed')
                }
              />
              <Typography variant="caption" color="text.secondary">
                {t('tests.unlock.page.batchHint', {
                  concurrency: 3,
                })}
              </Typography>
            </Box>

            <Box
              sx={{
                display: 'flex',
                alignItems: 'center',
                gap: 0.75,
                px: 1.25,
                py: 0.35,
                borderRadius: '999px',
                bgcolor: 'var(--cv-inset-bg)',
                border: '1px solid var(--cv-border-color)',
                width: { xs: '100%', sm: 210 },
              }}
            >
              <SearchRounded sx={{ fontSize: 16, color: 'text.secondary' }} />
              <InputBase
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
                placeholder={t('shared.placeholders.filter')}
                sx={{ fontSize: '12.5px', width: '100%', '& input': { p: 0 } }}
              />
            </Box>
          </Box>

          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75 }}>
            {CATEGORIES.map((category) => (
              <Chip
                key={category}
                size="small"
                label={t(`tests.categories.${category}`)}
                color={categoryFilter === category ? 'primary' : 'default'}
                variant={categoryFilter === category ? 'filled' : 'outlined'}
                onClick={() => setCategoryFilter(category)}
              />
            ))}
            <Divider orientation="vertical" flexItem sx={{ mx: 0.25 }} />
            {STATUS_FILTERS.map((status) => (
              <Chip
                key={status}
                size="small"
                label={t(`tests.filters.${status}`)}
                color={statusFilter === status ? 'secondary' : 'default'}
                variant={statusFilter === status ? 'filled' : 'outlined'}
                onClick={() => setStatusFilter(status)}
              />
            ))}
          </Box>

          {isRunning && <LinearProgress sx={{ borderRadius: 999 }} />}
          {diag.batchError && (
            <Alert severity="warning" sx={{ py: 0.25 }}>
              {diag.batchError}
            </Alert>
          )}
        </Box>

        {filteredTargets.length === 0 ? (
          <Box
            sx={{
              display: 'flex',
              justifyContent: 'center',
              alignItems: 'center',
              py: 6,
            }}
          >
            <BaseEmpty textKey="tests.unlock.page.empty" />
          </Box>
        ) : (
          <Grid container spacing={1.5} columns={{ xs: 1, sm: 2, md: 3 }}>
            {filteredTargets.map((target) => {
              const obs: ServiceObservation | undefined =
                diag.serviceResults[target.id]
              const outcome: ServiceOutcome = obs?.outcome ?? 'pending'
              const isItemLoading = diag.loadingTargetIds.includes(target.id)
              const isFocused = highlightedId === target.id
              const isCoolingDown =
                obs?.outcome === 'rate_limited' &&
                obs.retryAfterUntilMs !== null &&
                obs.retryAfterUntilMs > nowMs
              const inScoreSet = diag.selectedTargetIds.includes(target.id)

              return (
                <Grid size={1} key={target.id}>
                  <Card
                    className={
                      isItemLoading
                        ? 'cv-surface cv-glint cv-testing'
                        : 'cv-surface'
                    }
                    ref={(el) => {
                      cardMapRef.current[target.id] = el
                    }}
                    variant="outlined"
                    sx={{
                      height: '100%',
                      borderRadius: '14px',
                      borderLeft: `4px solid ${getStatusBorderColor(outcome)}`,
                      outline: isFocused
                        ? `2px solid ${theme.palette.primary.main}`
                        : 'none',
                      backgroundColor: 'var(--cv-card-bg)',
                      overflow: 'hidden',
                      display: 'flex',
                      flexDirection: 'column',
                      '&:hover': {
                        backgroundColor: isDark
                          ? alpha(theme.palette.primary.dark, 0.05)
                          : alpha(theme.palette.primary.light, 0.05),
                      },
                    }}
                  >
                    <Box sx={{ p: 1.3, flex: 1, minWidth: 0 }}>
                      <Box
                        sx={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'flex-start',
                          gap: 0.75,
                          mb: 0.75,
                        }}
                      >
                        <Box
                          sx={{
                            display: 'flex',
                            alignItems: 'flex-start',
                            gap: 0.5,
                            minWidth: 0,
                            flex: 1,
                          }}
                        >
                          <Checkbox
                            size="small"
                            sx={{ p: 0.25, mt: 0.1 }}
                            checked={checkedIds.includes(target.id)}
                            onChange={() => toggleChecked(target.id)}
                            slotProps={{
                              input: {
                                'aria-label': t(
                                  'tests.unlock.page.actions.selectItem',
                                  { name: target.name },
                                ),
                              },
                            }}
                          />
                          <Box sx={{ minWidth: 0, flex: 1 }}>
                            <Typography
                              variant="subtitle1"
                              noWrap
                              title={target.name}
                              sx={{
                                fontWeight: 600,
                                fontSize: '0.96rem',
                                color: 'text.primary',
                              }}
                            >
                              {target.name}
                            </Typography>
                            {target.isCustom && target.url && (
                              <Typography
                                variant="caption"
                                noWrap
                                title={formatDisplayHost(target.url)}
                                sx={{
                                  display: 'block',
                                  color: 'text.secondary',
                                  fontSize: '0.7rem',
                                }}
                              >
                                {formatDisplayHost(target.url)}
                              </Typography>
                            )}
                          </Box>
                        </Box>

                        <Box
                          sx={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 0.25,
                            flexShrink: 0,
                          }}
                        >
                          {target.isCustom && (
                            <>
                              <Tooltip title={t('shared.actions.edit')} arrow>
                                <span>
                                  <IconButton
                                    size="small"
                                    aria-label={t('shared.actions.edit')}
                                    disabled={isItemLoading || isRunning}
                                    onClick={() => handleOpenEditDialog(target)}
                                    sx={{ width: 28, height: 28 }}
                                  >
                                    <EditOutlined fontSize="small" />
                                  </IconButton>
                                </span>
                              </Tooltip>
                              <Tooltip title={t('shared.actions.delete')} arrow>
                                <span>
                                  <IconButton
                                    size="small"
                                    aria-label={t('shared.actions.delete')}
                                    disabled={isItemLoading || isRunning}
                                    onClick={() =>
                                      diagnosticController.removeCustomTarget(
                                        target.id,
                                      )
                                    }
                                    sx={{
                                      width: 28,
                                      height: 28,
                                      '&:hover': { color: 'error.main' },
                                    }}
                                  >
                                    <DeleteOutlineRounded fontSize="small" />
                                  </IconButton>
                                </span>
                              </Tooltip>
                            </>
                          )}

                          <Tooltip
                            title={t('tests.components.item.actions.test')}
                            arrow
                          >
                            <span>
                              <Button
                                size="small"
                                variant="outlined"
                                color="primary"
                                aria-label={t(
                                  'tests.components.item.actions.test',
                                )}
                                disabled={
                                  isItemLoading || isRunning || isCoolingDown
                                }
                                sx={{
                                  minWidth: '30px',
                                  width: '30px',
                                  height: '30px',
                                  borderRadius: '50%',
                                  p: 0,
                                }}
                                onClick={() =>
                                  void diagnosticController.runServiceCheck([
                                    target.id,
                                  ])
                                }
                              >
                                <RefreshRounded
                                  sx={{
                                    fontSize: 16,
                                    animation: isItemLoading
                                      ? 'spin 1s linear infinite'
                                      : 'none',
                                    '@keyframes spin': {
                                      '0%': { transform: 'rotate(0deg)' },
                                      '100%': { transform: 'rotate(360deg)' },
                                    },
                                  }}
                                />
                              </Button>
                            </span>
                          </Tooltip>
                        </Box>
                      </Box>

                      <Box
                        sx={{
                          display: 'flex',
                          alignItems: 'center',
                          flexWrap: 'wrap',
                          gap: 0.6,
                          mb: 0.75,
                        }}
                      >
                        <Chip
                          label={t(`tests.outcomes.${outcome}`)}
                          color={getOutcomeColor(outcome)}
                          size="small"
                          icon={getOutcomeIcon(outcome)}
                          sx={{
                            fontWeight: outcome === 'pending' ? 'normal' : 600,
                          }}
                        />
                        <Chip
                          size="small"
                          variant="outlined"
                          label={t(`tests.categories.${target.category}`)}
                          sx={{ height: 22, fontSize: '0.68rem' }}
                        />
                        {target.goal === 'web_reachability' && (
                          <Chip
                            size="small"
                            variant="outlined"
                            color="info"
                            label={t('tests.goals.webReachability')}
                            sx={{ height: 22, fontSize: '0.68rem' }}
                          />
                        )}
                        {obs?.region && (
                          <Chip
                            label={obs.region}
                            size="small"
                            variant="outlined"
                            color="info"
                            sx={{
                              fontFamily: FLAG_EMOJI_FONT_FAMILY,
                              height: 22,
                            }}
                          />
                        )}
                        {obs &&
                          outcome !== 'pending' &&
                          outcome !== 'cancelled' && (
                            <Chip
                              size="small"
                              variant="outlined"
                              color={
                                obs.exitEvidence.status === 'confirmed'
                                  ? 'success'
                                  : 'default'
                              }
                              label={
                                obs.exitEvidence.status === 'confirmed'
                                  ? t(
                                      'tests.unlock.page.exitEvidence.confirmed',
                                      {
                                        family:
                                          obs.exitEvidence.family.toUpperCase(),
                                      },
                                    )
                                  : t(
                                      'tests.unlock.page.exitEvidence.unconfirmed',
                                    )
                              }
                              sx={{ height: 22, fontSize: '0.66rem' }}
                            />
                          )}
                        {obs?.legacyPendingRetest && (
                          <Chip
                            size="small"
                            color="warning"
                            variant="outlined"
                            label={t('tests.unlock.page.legacyPendingRetest')}
                            sx={{ height: 22, fontSize: '0.68rem' }}
                          />
                        )}
                        {target.goal === 'feature_availability' && (
                          <Chip
                            size="small"
                            variant={inScoreSet ? 'filled' : 'outlined'}
                            color={inScoreSet ? 'primary' : 'default'}
                            label={t('tests.unlock.page.inScoreSet')}
                            sx={{ height: 22, fontSize: '0.66rem' }}
                            onClick={() =>
                              diagnosticController.toggleTargetSelection(
                                target.id,
                              )
                            }
                          />
                        )}
                      </Box>

                      {(obs?.verificationScope || obs?.evidenceDetail) && (
                        <Typography
                          variant="caption"
                          color="text.secondary"
                          sx={{
                            display: 'block',
                            wordBreak: 'break-word',
                            fontSize: '0.72rem',
                          }}
                        >
                          {obs.evidenceDetail ?? obs.verificationScope}
                        </Typography>
                      )}
                      {isCoolingDown && obs.retryAfterSecs !== null && (
                        <Typography
                          variant="caption"
                          color="warning.main"
                          sx={{
                            display: 'block',
                            fontSize: '0.7rem',
                            mt: 0.25,
                          }}
                        >
                          {t('tests.unlock.page.rateLimitCooldown', {
                            seconds: Math.max(
                              1,
                              Math.ceil(
                                (obs.retryAfterUntilMs! - nowMs) / 1000,
                              ),
                            ),
                          })}
                        </Typography>
                      )}
                    </Box>

                    <Divider
                      sx={{
                        borderStyle: 'dashed',
                        borderColor: alpha(theme.palette.divider, 0.2),
                        mx: 1,
                      }}
                    />

                    <Box
                      sx={{
                        px: 1.3,
                        py: 0.4,
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 1,
                      }}
                    >
                      <Typography
                        variant="caption"
                        color="text.secondary"
                        sx={{
                          fontSize: '0.68rem',
                          fontVariantNumeric: 'tabular-nums',
                        }}
                      >
                        {obs?.latencyMs !== null && obs?.latencyMs !== undefined
                          ? `${obs.latencyMs} ms`
                          : '-- ms'}
                        {obs?.httpStatus ? ` · HTTP ${obs.httpStatus}` : ''}
                      </Typography>
                      <Typography
                        variant="caption"
                        color="text.secondary"
                        sx={{ fontSize: '0.68rem', textAlign: 'right' }}
                      >
                        {obs?.checkTime || '-- --'}
                      </Typography>
                    </Box>
                  </Card>
                </Grid>
              )
            })}
          </Grid>
        )}
      </Box>

      <BaseDialog
        open={dialogOpen}
        title={
          editingTargetId
            ? t('tests.unlock.page.customModal.editTitle')
            : t('tests.unlock.page.customModal.title')
        }
        contentSx={{ width: 400, maxWidth: '100%', pb: 1 }}
        okBtn={t('shared.actions.save')}
        cancelBtn={t('shared.actions.cancel')}
        onOk={handleSaveCustomTarget}
        onCancel={handleCloseDialog}
        onClose={handleCloseDialog}
      >
        <TextField
          fullWidth
          size="small"
          margin="normal"
          autoFocus
          autoComplete="off"
          label={t('shared.labels.name')}
          placeholder={t('tests.unlock.page.customModal.namePlaceholder')}
          value={customName}
          onChange={(e) => {
            setCustomName(e.target.value)
            if (customFormError) setCustomFormError(null)
          }}
        />
        <TextField
          fullWidth
          size="small"
          margin="normal"
          autoComplete="off"
          label={t('tests.modals.test.fields.url')}
          placeholder={t('tests.unlock.page.customModal.urlPlaceholder')}
          value={customUrl}
          error={Boolean(customFormError)}
          helperText={customFormError ?? ' '}
          onChange={(e) => {
            setCustomUrl(e.target.value)
            if (customFormError) setCustomFormError(null)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              handleSaveCustomTarget()
            }
          }}
        />
        <TextField
          fullWidth
          select
          size="small"
          margin="dense"
          label={t('tests.unlock.page.customModal.categoryLabel')}
          value={customCategory}
          onChange={(e) => setCustomCategory(e.target.value as ServiceCategory)}
        >
          {(['ai', 'dev', 'media', 'social', 'custom', 'other'] as const).map(
            (cat) => (
              <MenuItem key={cat} value={cat}>
                {t(`tests.categories.${cat}`)}
              </MenuItem>
            ),
          )}
        </TextField>
        <Typography
          variant="caption"
          color="text.secondary"
          sx={{ display: 'block', mt: 1 }}
        >
          {t('tests.unlock.page.customModal.persistenceHint')}
        </Typography>
      </BaseDialog>
    </BasePage>
  )
}

export default UnlockPage
