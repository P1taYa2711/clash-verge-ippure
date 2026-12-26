import {
  AssessmentOutlined,
  CheckRounded,
  ChevronRightRounded,
  NetworkCheckRounded,
  SearchRounded,
  SortRounded,
  StarBorderRounded,
  StarRounded,
} from '@mui/icons-material'
import {
  Box,
  Button,
  Chip,
  CircularProgress,
  IconButton,
  InputBase,
  MenuItem,
  TextField,
  Tooltip,
  Typography,
  alpha,
  useTheme,
} from '@mui/material'
import { useLockFn } from 'ahooks'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { useGroupsDelays } from '@/hooks/use-group-delays'
import { useProxySelection } from '@/hooks/use-proxy-selection'
import { useVerge } from '@/hooks/use-verge'
import {
  useAppRefreshers,
  useProxiesData,
  useSystemData,
} from '@/providers/app-data-context'
import delayManager, { type DelaySnapshot } from '@/services/delay'
import { compareScoredNodes } from '@/services/node-scoring'
import {
  findCurrentGroupMember,
  isInteractableMember,
  resolveMember,
  type ProxyGroupView,
  type ResolvedProxyMember,
} from '@/types/proxy-view'
import { extractNodeFlag, FLAG_EMOJI_FONT_FAMILY } from '@/utils/country-flag'

import { NodeQualityDialog } from './node-quality-dialog'
import { ProxyEmptyState } from './proxy-empty-state'
import { resolveEmptyListReason } from './proxy-empty-state-model'
import { useNodeQuality } from './use-node-quality'

interface ProxyMasterDetailProps {
  mode: string
}

const getMemberName = (member: ResolvedProxyMember): string =>
  member.kind === 'node'
    ? member.node.name
    : member.kind === 'group'
      ? member.group.name
      : member.ref.name

const getMemberType = (member: ResolvedProxyMember): string =>
  member.kind === 'node'
    ? member.node.type
    : member.kind === 'group'
      ? member.group.type
      : ''

const getMemberDelay = (
  member: ResolvedProxyMember,
  groupName: string,
  delays?: DelaySnapshot,
): number => {
  if (delays) return delays.of(member)
  return delayManager.getDelayFix(member, groupName)
}

export const ProxyMasterDetail = ({ mode }: ProxyMasterDetailProps) => {
  const { t } = useTranslation()
  const theme = useTheme()
  const { verge } = useVerge()
  const { proxyView, isProxyViewError } = useProxiesData()
  const { runningMode } = useSystemData()
  const { refreshProxy } = useAppRefreshers()
  const { select } = useProxySelection()

  const [selectedGroupName, setSelectedGroupName] = useState<string>('')
  const [searchText, setSearchText] = useState('')
  const [sortMode, setSortMode] = useState<'default' | 'delay' | 'score'>(
    'delay',
  )
  const [scoreFamily, setScoreFamily] = useState<'ipv4' | 'ipv6'>('ipv4')
  const [onlyFavorites, setOnlyFavorites] = useState(false)
  const [onlyResidential, setOnlyResidential] = useState(false)
  const [onlyValidScore, setOnlyValidScore] = useState(false)
  const [serviceFilterId, setServiceFilterId] = useState<string>('')
  const [detailTarget, setDetailTarget] = useState<{
    member: ResolvedProxyMember
    name: string
  } | null>(null)
  const [checkingGroup, setCheckingGroup] = useState(false)

  const {
    diag,
    targetNameMap,
    activeBaseline,
    lookupMember,
    toggleMemberFavorite,
  } = useNodeQuality(scoreFamily)

  const groups: ProxyGroupView[] = useMemo(() => {
    if (!proxyView) return []
    if (mode === 'rule') {
      const list =
        proxyView.groups.length || !proxyView.global
          ? proxyView.groups
          : [proxyView.global]
      return list.filter((g) => !g.hidden)
    }
    const { global } = proxyView
    if (!global) return []
    const current = findCurrentGroupMember(proxyView, global)?.member
    return current?.kind === 'group' ? [global, current.group] : [global]
  }, [mode, proxyView])

  const groupNames = useMemo(() => groups.map((g) => g.name), [groups])
  const groupDelays = useGroupsDelays(groupNames)

  const activeGroup = useMemo(() => {
    if (!groups.length) return null
    return groups.find((g) => g.name === selectedGroupName) ?? groups[0] ?? null
  }, [groups, selectedGroupName])

  const activeGroupDelays = activeGroup
    ? groupDelays.get(activeGroup.name)
    : undefined

  const activeMembers = useMemo(() => {
    if (!proxyView || !activeGroup) return []
    const resolved = activeGroup.members.map((m, idx) => {
      const member = resolveMember(proxyView, m)
      const quality = lookupMember(member, activeGroup.name)
      return { idx, member, quality }
    })
    const query = searchText.trim().toLowerCase()
    const filtered = resolved.filter(({ member, quality }) => {
      if (query && !getMemberName(member).toLowerCase().includes(query)) {
        return false
      }
      if (onlyFavorites && !quality.isFavorite) return false
      if (onlyResidential) {
        const obs = quality.snapshot?.ipObservations.find(
          (entry) => entry.family === scoreFamily,
        )
        if (obs?.purity.networkType.value !== 'residential') return false
      }
      if (onlyValidScore && (quality.score?.total ?? null) === null) {
        return false
      }
      if (serviceFilterId) {
        const svc = quality.snapshot?.serviceResults[serviceFilterId]
        if (
          !svc ||
          svc.legacyPendingRetest ||
          svc.outcome !== 'available' ||
          svc.exitEvidence.status !== 'confirmed' ||
          svc.exitEvidence.family !== scoreFamily
        ) {
          return false
        }
      }
      return true
    })

    if (sortMode === 'default') return filtered
    if (sortMode === 'score') {
      return [...filtered].sort((a, b) =>
        compareScoredNodes(
          { score: a.quality.score, originalIndex: a.idx },
          { score: b.quality.score, originalIndex: b.idx },
          activeBaseline,
        ),
      )
    }

    return [...filtered].sort((a, b) => {
      const da = getMemberDelay(a.member, activeGroup.name, activeGroupDelays)
      const db = getMemberDelay(b.member, activeGroup.name, activeGroupDelays)
      const va = da > 0 ? da : Number.MAX_SAFE_INTEGER
      const vb = db > 0 ? db : Number.MAX_SAFE_INTEGER
      return va - vb
    })
  }, [
    activeBaseline,
    activeGroup,
    activeGroupDelays,
    lookupMember,
    onlyFavorites,
    onlyResidential,
    onlyValidScore,
    proxyView,
    scoreFamily,
    searchText,
    serviceFilterId,
    sortMode,
  ])

  const activeNowDelay = useMemo(() => {
    if (!activeGroup?.now) return undefined
    const found = activeMembers.find(
      ({ member }) => getMemberName(member) === activeGroup.now,
    )
    if (!found) return undefined
    const d = getMemberDelay(found.member, activeGroup.name, activeGroupDelays)
    return d > 0 ? d : undefined
  }, [activeGroup, activeGroupDelays, activeMembers])

  const timeout = verge?.default_latency_timeout || 10000

  const handleCheckGroupDelay = useLockFn(async () => {
    if (!proxyView || !activeGroup) return
    setCheckingGroup(true)
    try {
      const interactable = activeGroup.members
        .map((m) => resolveMember(proxyView, m))
        .filter(isInteractableMember)
      await delayManager.checkListDelay(interactable, activeGroup.name, timeout)
    } finally {
      setCheckingGroup(false)
      void refreshProxy()
    }
  })

  const handleCheckSingleDelay = useLockFn(
    async (member: ResolvedProxyMember) => {
      if (!activeGroup || !isInteractableMember(member)) return
      await delayManager.checkDelay(member, activeGroup.name, timeout)
      void refreshProxy()
    },
  )

  const handleSelectNode = (name: string) => {
    if (!activeGroup) return
    if (activeGroup.type !== 'Selector' && activeGroup.type !== 'Fallback') {
      return
    }
    select(activeGroup.name, name)
  }

  if (!groups.length || !activeGroup) {
    return (
      <ProxyEmptyState
        reason={resolveEmptyListReason({ runningMode, isProxyViewError })}
      />
    )
  }

  const formatDelayColor = (delay: number) => {
    if (delay <= 0) return 'text.disabled'
    if (delay < 150) return 'success.main'
    if (delay < 400) return 'warning.main'
    return 'error.main'
  }

  const formatDelayText = (delay: number) => {
    if (delay === -2) return '...'
    if (delay > 0) return `${delay} ms`
    if (delay === 0) return t('shared.labels.timeout')
    return '-'
  }

  return (
    <Box
      sx={{
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        px: 3,
        py: 2,
        gap: 2,
        boxSizing: 'border-box',
        maxWidth: 1280,
        mx: 'auto',
      }}
    >
      {/* Top Strategy Status & Control Bar */}
      <Box
        sx={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 1.5,
          px: 2,
          py: 1.25,
          boxShadow: 'var(--cv-elevation)',
          borderRadius: '14px',
          bgcolor: 'var(--cv-card-bg)',
          border: '1px solid var(--cv-border-color)',
        }}
      >
        <Box
          sx={{
            display: 'flex',
            alignItems: 'center',
            gap: 1,
            minWidth: 0,
            flex: '1 1 240px',
          }}
        >
          <Box
            sx={{
              width: 8,
              height: 8,
              borderRadius: '50%',
              bgcolor: theme.palette.mode === 'dark' ? '#3B82F6' : '#34C759',
              flexShrink: 0,
            }}
          />
          <Typography
            variant="body2"
            noWrap
            sx={{
              fontSize: '13.5px',
              fontWeight: 500,
              color: 'text.primary',
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            {activeGroup.name}
            {activeGroup.now ? ` → ${activeGroup.now}` : ''}
          </Typography>
          {activeNowDelay && (
            <Typography
              component="span"
              sx={{
                fontSize: '13px',
                fontWeight: 600,
                color: formatDelayColor(activeNowDelay),
                fontVariantNumeric: 'tabular-nums',
                flexShrink: 0,
              }}
            >
              · {activeNowDelay} ms
            </Typography>
          )}
        </Box>

        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <Box
            sx={{
              display: 'flex',
              alignItems: 'center',
              gap: 0.75,
              px: 1.25,
              py: 0.45,
              borderRadius: '999px',
              bgcolor: 'var(--cv-inset-bg)',
              border: '1px solid var(--cv-border-color)',
              width: 170,
            }}
          >
            <SearchRounded sx={{ fontSize: 16, color: 'text.secondary' }} />
            <InputBase
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder={t('shared.placeholders.filter')}
              sx={{
                fontSize: '12.5px',
                color: 'text.primary',
                width: '100%',
                '& input': { p: 0 },
              }}
            />
          </Box>

          <Button
            size="small"
            variant="outlined"
            startIcon={<SortRounded sx={{ fontSize: 16 }} />}
            onClick={() =>
              setSortMode((prev) => (prev === 'delay' ? 'default' : 'delay'))
            }
            sx={{
              borderRadius: '999px',
              px: 1.5,
              py: 0.45,
              fontSize: '12.5px',
              color: sortMode === 'delay' ? 'primary.main' : 'text.primary',
              borderColor:
                sortMode === 'delay'
                  ? 'primary.main'
                  : 'var(--cv-border-color)',
              bgcolor:
                sortMode === 'delay'
                  ? alpha(theme.palette.primary.main, 0.12)
                  : 'var(--cv-inset-bg)',
            }}
          >
            {t('proxies.page.tooltips.sortDelay')}
          </Button>

          <Button
            size="small"
            variant="outlined"
            startIcon={<AssessmentOutlined sx={{ fontSize: 16 }} />}
            onClick={() =>
              setSortMode((prev) => (prev === 'score' ? 'default' : 'score'))
            }
            sx={{
              borderRadius: '999px',
              px: 1.5,
              py: 0.45,
              fontSize: '12.5px',
              color: sortMode === 'score' ? 'primary.main' : 'text.primary',
              borderColor:
                sortMode === 'score'
                  ? 'primary.main'
                  : 'var(--cv-border-color)',
              bgcolor:
                sortMode === 'score'
                  ? alpha(theme.palette.primary.main, 0.12)
                  : 'var(--cv-inset-bg)',
            }}
          >
            {t('proxies.quality.actions.sortScore')}
          </Button>

          <Button
            size="small"
            variant="outlined"
            disabled={checkingGroup}
            startIcon={
              checkingGroup ? (
                <CircularProgress size={13} color="inherit" />
              ) : (
                <NetworkCheckRounded sx={{ fontSize: 16 }} />
              )
            }
            onClick={() => void handleCheckGroupDelay()}
            sx={{
              borderRadius: '999px',
              px: 1.75,
              py: 0.45,
              fontSize: '12.5px',
              fontWeight: 600,
              color: theme.palette.mode === 'dark' ? '#60A5FA' : '#248A3D',
              borderColor:
                theme.palette.mode === 'dark'
                  ? alpha('#3B82F6', 0.45)
                  : alpha('#34C759', 0.4),
              bgcolor:
                theme.palette.mode === 'dark'
                  ? alpha('#2563EB', 0.2)
                  : alpha('#34C759', 0.14),
              '&:hover': {
                borderColor:
                  theme.palette.mode === 'dark' ? '#60A5FA' : '#28A745',
                bgcolor:
                  theme.palette.mode === 'dark'
                    ? alpha('#2563EB', 0.3)
                    : alpha('#34C759', 0.22),
              },
            }}
          >
            {t('proxies.page.tooltips.delayCheck')}
          </Button>
        </Box>

        {/* Compact quality filter strip (never switches active proxy) */}
        <Box
          sx={{
            display: 'flex',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 0.75,
            width: '100%',
            pt: 0.5,
          }}
        >
          <Chip
            size="small"
            icon={<StarRounded sx={{ fontSize: '14px !important' }} />}
            label={t('proxies.quality.filters.favorites')}
            color={onlyFavorites ? 'warning' : 'default'}
            variant={onlyFavorites ? 'filled' : 'outlined'}
            onClick={() => setOnlyFavorites((prev) => !prev)}
          />
          <Chip
            size="small"
            label={t('proxies.quality.filters.residential')}
            color={onlyResidential ? 'success' : 'default'}
            variant={onlyResidential ? 'filled' : 'outlined'}
            onClick={() => setOnlyResidential((prev) => !prev)}
          />
          <Chip
            size="small"
            label={t('proxies.quality.filters.validScore')}
            color={onlyValidScore ? 'primary' : 'default'}
            variant={onlyValidScore ? 'filled' : 'outlined'}
            onClick={() => setOnlyValidScore((prev) => !prev)}
          />
          <Chip
            size="small"
            variant="outlined"
            label={scoreFamily.toUpperCase()}
            onClick={() =>
              setScoreFamily((prev) => (prev === 'ipv4' ? 'ipv6' : 'ipv4'))
            }
          />
          <TextField
            select
            size="small"
            value={serviceFilterId}
            onChange={(e) => setServiceFilterId(e.target.value)}
            sx={{
              minWidth: 136,
              '& .MuiInputBase-input': { py: 0.35, fontSize: '12px' },
            }}
            slotProps={{ select: { displayEmpty: true } }}
          >
            <MenuItem value="">
              {t('proxies.quality.filters.allServices')}
            </MenuItem>
            {diag.selectedTargetIds.map((id) => (
              <MenuItem key={id} value={id}>
                {targetNameMap.get(id) ?? id}
              </MenuItem>
            ))}
          </TextField>
        </Box>
      </Box>

      {/* Master-Detail Split View */}
      <Box
        sx={{
          display: 'flex',
          flex: 1,
          minHeight: 0,
          gap: 2,
        }}
      >
        {/* Left Column: Proxy Groups Inset Grouped List */}
        <Box
          sx={{
            flex: '0 0 250px',
            display: 'flex',
            flexDirection: 'column',
            minHeight: 0,
          }}
        >
          <Typography
            variant="caption"
            sx={{
              px: 0.75,
              pb: 0.75,
              fontSize: '12px',
              fontWeight: 600,
              color: 'text.secondary',
            }}
          >
            {t('proxies.page.title.default')} ({groups.length})
          </Typography>
          <Box
            sx={{
              flex: 1,
              overflowY: 'auto',
              boxShadow: 'var(--cv-elevation)',
              borderRadius: '14px',
              bgcolor: 'var(--cv-card-bg)',
              border: '1px solid var(--cv-border-color)',
            }}
          >
            {groups.map((group, idx) => {
              const isSelected = group.name === activeGroup.name
              return (
                <Box
                  key={group.name}
                  onClick={() => setSelectedGroupName(group.name)}
                  sx={{
                    px: 1.75,
                    py: 1.25,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 1,
                    boxShadow: isSelected
                      ? 'inset 3px 0 var(--cv-accent)'
                      : undefined,
                    bgcolor: isSelected
                      ? 'var(--cv-pill-active-bg)'
                      : 'transparent',
                    borderBottom:
                      idx < groups.length - 1
                        ? '1px solid var(--divider-color)'
                        : 'none',
                    transition: 'background-color 0.14s ease',
                    '&:hover': {
                      bgcolor: isSelected
                        ? 'var(--cv-pill-active-bg)'
                        : 'var(--cv-hover-bg)',
                    },
                  }}
                >
                  <Box sx={{ minWidth: 0, flex: 1 }}>
                    <Typography
                      variant="body2"
                      noWrap
                      sx={{
                        fontSize: '13.5px',
                        fontWeight: isSelected ? 600 : 500,
                        color: 'text.primary',
                      }}
                    >
                      {group.name}
                    </Typography>
                    <Typography
                      variant="caption"
                      noWrap
                      sx={{
                        display: 'block',
                        fontSize: '11.5px',
                        color: 'text.secondary',
                      }}
                    >
                      {group.now || group.type}
                    </Typography>
                  </Box>
                  {isSelected && (
                    <ChevronRightRounded
                      sx={{
                        fontSize: 18,
                        color: 'text.secondary',
                        flexShrink: 0,
                      }}
                    />
                  )}
                </Box>
              )
            })}
          </Box>
        </Box>

        {/* Right Column: Nodes Inset Grouped List */}
        <Box
          sx={{
            flex: 1,
            display: 'flex',
            flexDirection: 'column',
            minWidth: 0,
            minHeight: 0,
          }}
        >
          <Typography
            variant="caption"
            sx={{
              px: 0.75,
              pb: 0.75,
              fontSize: '12px',
              fontWeight: 600,
              color: 'text.secondary',
            }}
          >
            {activeGroup.name} ({activeMembers.length})
          </Typography>
          <Box
            sx={{
              flex: 1,
              overflowY: 'auto',
              boxShadow: 'var(--cv-elevation)',
              borderRadius: '14px',
              bgcolor: 'var(--cv-card-bg)',
              border: '1px solid var(--cv-border-color)',
            }}
          >
            {activeMembers.map(({ idx, member, quality }, rowIdx) => {
              const name = getMemberName(member)
              const { flag, displayName } = extractNodeFlag(name)
              const type = getMemberType(member)
              const isSelected = activeGroup.now === name
              const delay = getMemberDelay(
                member,
                activeGroup.name,
                activeGroupDelays,
              )
              const score = quality.score
              const scoreLabel = !score
                ? t('proxies.quality.status.pending')
                : score.total !== null
                  ? `${score.total}`
                  : score.expired
                    ? t('proxies.quality.status.expired')
                    : !score.attributable
                      ? t('proxies.quality.status.unattributed')
                      : t('proxies.quality.status.unconfirmed')
              const scoreColor =
                score?.total !== null && score?.total !== undefined
                  ? score.total >= 80
                    ? 'success'
                    : score.total >= 60
                      ? 'info'
                      : 'warning'
                  : 'default'

              return (
                <Box
                  key={`${activeGroup.name}:${idx}:${name}`}
                  onClick={() => handleSelectNode(name)}
                  sx={{
                    px: 2,
                    minHeight: 46,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 1.5,
                    boxShadow: isSelected
                      ? 'inset 3px 0 var(--cv-accent)'
                      : undefined,
                    bgcolor: isSelected
                      ? 'var(--cv-pill-active-bg)'
                      : 'transparent',
                    borderBottom:
                      rowIdx < activeMembers.length - 1
                        ? '1px solid var(--divider-color)'
                        : 'none',
                    transition: 'background-color 0.14s ease',
                    '&:hover': {
                      bgcolor: isSelected
                        ? 'var(--cv-pill-active-bg)'
                        : 'var(--cv-hover-bg)',
                    },
                  }}
                >
                  <Box
                    sx={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 1,
                      minWidth: 0,
                      flex: 1,
                    }}
                  >
                    <Box
                      sx={{
                        width: 18,
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        flexShrink: 0,
                      }}
                    >
                      {isSelected && (
                        <CheckRounded
                          sx={{
                            fontSize: 17,
                            color:
                              theme.palette.mode === 'dark'
                                ? '#60A5FA'
                                : '#248A3D',
                          }}
                        />
                      )}
                    </Box>
                    {member.kind === 'node' && (
                      <Tooltip
                        title={t('proxies.quality.actions.favorite')}
                        arrow
                      >
                        <IconButton
                          size="small"
                          aria-label={t('proxies.quality.actions.favorite')}
                          disabled={quality.ambiguous}
                          onClick={(e) => {
                            e.stopPropagation()
                            toggleMemberFavorite(member)
                          }}
                          sx={{
                            p: 0.25,
                            color: quality.isFavorite
                              ? 'warning.main'
                              : 'text.disabled',
                          }}
                        >
                          {quality.isFavorite ? (
                            <StarRounded sx={{ fontSize: 16 }} />
                          ) : (
                            <StarBorderRounded sx={{ fontSize: 16 }} />
                          )}
                        </IconButton>
                      </Tooltip>
                    )}
                    {flag && (
                      <Box
                        component="span"
                        aria-hidden="true"
                        sx={{
                          fontSize: '16px',
                          lineHeight: 1,
                          width: 20,
                          textAlign: 'center',
                          flexShrink: 0,
                          fontFamily: FLAG_EMOJI_FONT_FAMILY,
                        }}
                      >
                        {flag}
                      </Box>
                    )}
                    <Typography
                      variant="body2"
                      noWrap
                      sx={{
                        fontSize: '13.5px',
                        fontWeight: isSelected ? 600 : 400,
                        color: 'text.primary',
                      }}
                      title={name}
                    >
                      {displayName}
                    </Typography>
                    {type && (
                      <Box
                        component="span"
                        sx={{
                          px: 0.9,
                          py: 0.2,
                          borderRadius: '6px',
                          fontSize: '11px',
                          fontWeight: 500,
                          color: 'text.secondary',
                          bgcolor: 'var(--cv-inset-bg)',
                          border: '1px solid var(--cv-border-color)',
                          flexShrink: 0,
                        }}
                      >
                        {type}
                      </Box>
                    )}
                  </Box>

                  <Box
                    sx={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 0.75,
                      flexShrink: 0,
                    }}
                  >
                    {score && score.purityScore !== null && (
                      <Chip
                        size="small"
                        variant="outlined"
                        label={`P ${Math.round(score.purityScore)}`}
                        sx={{ height: 22, fontSize: '0.68rem' }}
                        onClick={(e) => {
                          e.stopPropagation()
                          setDetailTarget({ member, name })
                        }}
                      />
                    )}
                    {score && score.functionalTotal > 0 && (
                      <Chip
                        size="small"
                        variant="outlined"
                        label={`${score.availableCount}/${score.functionalTotal}`}
                        sx={{ height: 22, fontSize: '0.68rem' }}
                        onClick={(e) => {
                          e.stopPropagation()
                          setDetailTarget({ member, name })
                        }}
                      />
                    )}
                    {member.kind === 'node' && (
                      <Chip
                        size="small"
                        color={scoreColor}
                        variant={
                          score?.total !== null && score ? 'filled' : 'outlined'
                        }
                        label={scoreLabel}
                        sx={{
                          height: 22,
                          minWidth: 42,
                          fontSize: '0.7rem',
                          fontWeight:
                            score?.total !== null && score ? 600 : 400,
                        }}
                        onClick={(e) => {
                          e.stopPropagation()
                          setDetailTarget({ member, name })
                        }}
                      />
                    )}

                    <Box
                      onClick={(e) => {
                        e.stopPropagation()
                        void handleCheckSingleDelay(member)
                      }}
                      title={t('proxies.page.tooltips.delayCheck')}
                      sx={{
                        px: 1,
                        py: 0.3,
                        borderRadius: '6px',
                        fontSize: '12.5px',
                        fontWeight: 600,
                        color: formatDelayColor(delay),
                        fontVariantNumeric: 'tabular-nums',
                        flexShrink: 0,
                        '&:hover': {
                          bgcolor: 'var(--cv-hover-bg)',
                        },
                      }}
                    >
                      {formatDelayText(delay)}
                    </Box>
                  </Box>
                </Box>
              )
            })}
          </Box>
        </Box>
      </Box>

      {detailTarget && (
        <NodeQualityDialog
          open
          onClose={() => setDetailTarget(null)}
          nodeName={detailTarget.name}
          score={lookupMember(detailTarget.member, activeGroup.name).score}
          snapshot={
            lookupMember(detailTarget.member, activeGroup.name).snapshot
          }
          isFavorite={
            lookupMember(detailTarget.member, activeGroup.name).isFavorite
          }
          onToggleFavorite={() => toggleMemberFavorite(detailTarget.member)}
          selectedFunctionalTargetIds={diag.selectedTargetIds}
          targetNameMap={targetNameMap}
        />
      )}
    </Box>
  )
}
