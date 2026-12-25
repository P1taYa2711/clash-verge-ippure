import {
  AccessTimeOutlined,
  AddRounded,
  CancelOutlined,
  CheckCircleOutlined,
  DeleteOutlineRounded,
  HelpOutlined,
  PendingOutlined,
  RefreshRounded,
} from '@mui/icons-material'
import {
  Box,
  Button,
  Card,
  Chip,
  CircularProgress,
  Divider,
  Grid,
  IconButton,
  TextField,
  Tooltip,
  Typography,
  alpha,
  useTheme,
} from '@mui/material'
import { Channel } from '@tauri-apps/api/core'
import { useLockFn } from 'ahooks'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { BaseDialog, BaseEmpty, BasePage } from '@/components/base'
import {
  checkCustomUnlockItem,
  checkMediaUnlock,
  checkMediaUnlockItem,
  getUnlockItems,
  type UnlockItem,
} from '@/services/cmds'
import { showNotice } from '@/services/notice-service'
import { FLAG_EMOJI_FONT_FAMILY } from '@/utils/country-flag'
import { validateCustomTargetUrl } from '@/utils/custom-url'
import { sanitizeErrorMessage } from '@/utils/sanitize-sensitive'

import {
  dedupeUnlockItems,
  formatDisplayHost,
  mergeUnlockItems,
  normalizeUnlockName,
  parseStoredCustomTargets,
  type CustomUnlockTarget,
  type UnlockDisplayItem,
} from './unlock-utils'

const UNLOCK_RESULTS_STORAGE_KEY = 'clash_verge_unlock_results'
const CUSTOM_UNLOCK_TARGETS_STORAGE_KEY = 'clash_verge_custom_unlock_targets'

const STATUS_LABEL_KEYS: Record<string, string> = {
  Pending: 'tests.statuses.test.pending',
  Yes: 'tests.statuses.test.yes',
  No: 'tests.statuses.test.no',
  Failed: 'tests.statuses.test.failed',
  Risky: 'tests.statuses.test.risky',
  Completed: 'tests.statuses.test.completed',
  'Disallowed ISP': 'tests.statuses.test.disallowedIsp',
  'Originals Only': 'tests.statuses.test.originalsOnly',
  'No (IP Banned By Disney+)': 'tests.statuses.test.noDisney',
  'Unsupported Country/Region': 'tests.statuses.test.unsupportedRegion',
  'Failed (Network Connection)': 'tests.statuses.test.failedNetwork',
  'Failed (TLS Certificate)': 'tests.statuses.test.failedTls',
}

const stripDisplayMetadata = (items: UnlockDisplayItem[]): UnlockItem[] =>
  items.map(({ name, status, region, check_time }) => ({
    name,
    status,
    region,
    check_time,
  }))

const UnlockPage = () => {
  const { t } = useTranslation()
  const theme = useTheme()

  const [unlockItems, setUnlockItems] = useState<UnlockDisplayItem[]>([])
  const unlockItemsRef = useRef<UnlockDisplayItem[]>([])
  const [isCheckingAll, setIsCheckingAll] = useState(false)
  const [loadingItems, setLoadingItems] = useState<string[]>([])

  // Add custom target modal state
  const [addDialogOpen, setAddDialogOpen] = useState(false)
  const [customName, setCustomName] = useState('')
  const [customUrl, setCustomUrl] = useState('')
  const [customFormError, setCustomFormError] = useState<string | null>(null)

  const saveResultsToStorage = (items: UnlockDisplayItem[]) => {
    try {
      localStorage.setItem(
        UNLOCK_RESULTS_STORAGE_KEY,
        JSON.stringify(stripDisplayMetadata(items)),
      )
    } catch (err) {
      console.error(
        'Failed to save results to storage:',
        sanitizeErrorMessage(err),
      )
    }
  }

  const saveCustomTargetsToStorage = (items: UnlockDisplayItem[]) => {
    const customTargets: CustomUnlockTarget[] = items
      .filter((item): item is UnlockDisplayItem & { url: string } =>
        Boolean(item.isCustom && item.url),
      )
      .map(({ name, url }) => ({ name, url }))
    try {
      localStorage.setItem(
        CUSTOM_UNLOCK_TARGETS_STORAGE_KEY,
        JSON.stringify(customTargets),
      )
    } catch (err) {
      console.error(
        'Failed to save custom unlock targets to storage:',
        sanitizeErrorMessage(err),
      )
    }
  }

  useEffect(() => {
    let storedItems: UnlockItem[] = []
    try {
      const itemsJson = localStorage.getItem(UNLOCK_RESULTS_STORAGE_KEY)
      if (itemsJson) {
        storedItems = dedupeUnlockItems(JSON.parse(itemsJson) as UnlockItem[])
      }
    } catch (err) {
      console.error(
        'Failed to load results from storage:',
        sanitizeErrorMessage(err),
      )
    }

    const customTargets = parseStoredCustomTargets(
      localStorage.getItem(CUSTOM_UNLOCK_TARGETS_STORAGE_KEY),
    )

    void (async () => {
      try {
        const defaultItems = await getUnlockItems()
        const mergedItems = mergeUnlockItems(
          defaultItems,
          customTargets,
          storedItems,
        )
        unlockItemsRef.current = mergedItems
        setUnlockItems(mergedItems)
      } catch (err: any) {
        console.error('Failed to get unlock items:', sanitizeErrorMessage(err))
      }
    })()
  }, [])

  const applySingleResult = (
    targetName: string,
    result: UnlockItem,
  ): UnlockDisplayItem[] => {
    const updatedItems = unlockItemsRef.current.map((item) =>
      item.name === targetName ? { ...item, ...result, name: item.name } : item,
    )
    unlockItemsRef.current = updatedItems
    setUnlockItems(updatedItems)
    return updatedItems
  }

  // Test all built-in and custom targets concurrently
  const checkAllMedia = useLockFn(async () => {
    const snapshot = unlockItemsRef.current
    const customItems = snapshot.filter(
      (item): item is UnlockDisplayItem & { url: string } =>
        Boolean(item.isCustom && item.url),
    )

    const onComplete = new Channel<UnlockItem>((result) => {
      applySingleResult(result.name, result)
      setLoadingItems((items) => items.filter((name) => name !== result.name))
    })

    try {
      setIsCheckingAll(true)
      setLoadingItems(snapshot.map((item) => item.name))

      const builtinPromise = checkMediaUnlock(onComplete)
      const customPromises = customItems.map(async (customItem) => {
        try {
          const result = await checkCustomUnlockItem(
            customItem.name,
            customItem.url,
          )
          applySingleResult(customItem.name, result)
        } catch (err) {
          console.error(
            `Failed to check custom target ${customItem.name}:`,
            sanitizeErrorMessage(err),
          )
          applySingleResult(customItem.name, {
            name: customItem.name,
            status: 'Failed',
            region: null,
            check_time: null,
          })
        } finally {
          setLoadingItems((items) =>
            items.filter((name) => name !== customItem.name),
          )
        }
      })

      const [builtinResults] = await Promise.all([
        builtinPromise,
        Promise.all(customPromises),
      ])

      const builtinMap = new Map(
        builtinResults.map((item) => [normalizeUnlockName(item.name), item]),
      )
      const finalItems = unlockItemsRef.current.map((item) => {
        if (item.isCustom) return item
        const matched = builtinMap.get(normalizeUnlockName(item.name))
        return matched ? { ...item, ...matched, name: item.name } : item
      })

      unlockItemsRef.current = finalItems
      setUnlockItems(finalItems)
      saveResultsToStorage(finalItems)
    } catch (err: any) {
      showNotice.error('tests.unlock.page.messages.detectionTimeout', err)
      console.error('Failed to check media unlock:', sanitizeErrorMessage(err))
    } finally {
      setLoadingItems([])
      setIsCheckingAll(false)
    }
  })

  // Test a single built-in or custom target
  const checkSingleMedia = async (item: UnlockDisplayItem) => {
    const { name } = item
    setLoadingItems((items) =>
      items.includes(name) ? items : [...items, name],
    )
    try {
      const result =
        item.isCustom && item.url
          ? await checkCustomUnlockItem(name, item.url)
          : await checkMediaUnlockItem(name)
      const updatedItems = applySingleResult(name, result)
      saveResultsToStorage(updatedItems)
    } catch (err: any) {
      showNotice.error(
        'tests.unlock.page.messages.detectionFailedWithName',
        { name },
        err,
      )
      console.error(`Failed to check ${name}:`, sanitizeErrorMessage(err))
    } finally {
      setLoadingItems((items) => items.filter((entry) => entry !== name))
    }
  }

  const handleOpenAddDialog = () => {
    setCustomName('')
    setCustomUrl('')
    setCustomFormError(null)
    setAddDialogOpen(true)
  }

  const handleCloseAddDialog = () => {
    setAddDialogOpen(false)
    setCustomFormError(null)
  }

  const handleSaveCustomTarget = () => {
    const trimmedName = customName.trim()
    if (!trimmedName) {
      setCustomFormError(t('tests.modals.test.errors.nameRequired'))
      return
    }

    if (
      unlockItemsRef.current.some(
        (item) =>
          normalizeUnlockName(item.name) === normalizeUnlockName(trimmedName),
      )
    ) {
      setCustomFormError(
        t('tests.unlock.page.customModal.errors.duplicateName'),
      )
      return
    }

    const urlValidation = validateCustomTargetUrl(customUrl)
    if (!urlValidation.ok) {
      if (urlValidation.reason === 'empty') {
        setCustomFormError(t('tests.modals.test.errors.urlRequired'))
      } else if (urlValidation.reason === 'credentials') {
        setCustomFormError(
          t('tests.unlock.page.customModal.errors.credentialsForbidden'),
        )
      } else {
        setCustomFormError(t('tests.unlock.page.customModal.errors.invalidUrl'))
      }
      return
    }

    const nextItem: UnlockDisplayItem = {
      name: trimmedName,
      status: 'Pending',
      region: null,
      check_time: null,
      url: urlValidation.url,
      isCustom: true,
    }

    const nextItems = [...unlockItemsRef.current, nextItem]
    unlockItemsRef.current = nextItems
    setUnlockItems(nextItems)
    saveCustomTargetsToStorage(nextItems)
    saveResultsToStorage(nextItems)
    setAddDialogOpen(false)
    setCustomName('')
    setCustomUrl('')
    setCustomFormError(null)
  }

  const handleDeleteCustomTarget = (targetName: string) => {
    const nextItems = unlockItemsRef.current.filter(
      (item) => item.name !== targetName,
    )
    unlockItemsRef.current = nextItems
    setUnlockItems(nextItems)
    saveCustomTargetsToStorage(nextItems)
    saveResultsToStorage(nextItems)
  }

  // Status badge color
  const getStatusColor = (status: string) => {
    if (status === 'Pending') return 'default'
    if (status === 'Yes') return 'success'
    if (status === 'No') return 'error'
    if (status === 'Soon' || status === 'Risky') return 'warning'
    if (status.includes('Failed')) return 'error'
    if (status === 'Completed') return 'info'
    if (
      status === 'Disallowed ISP' ||
      status === 'Blocked' ||
      status === 'Unsupported Country/Region'
    ) {
      return 'error'
    }
    return 'default'
  }

  // Status badge icon
  const getStatusIcon = (status: string) => {
    if (status === 'Pending') return <PendingOutlined />
    if (status === 'Yes') return <CheckCircleOutlined />
    if (status === 'No') return <CancelOutlined />
    if (status === 'Soon') return <AccessTimeOutlined />
    return <HelpOutlined />
  }

  // Card left accent border color
  const getStatusBorderColor = (status: string) => {
    if (status === 'Yes') return theme.palette.success.main
    if (status === 'No') return theme.palette.error.main
    if (status === 'Soon' || status === 'Risky')
      return theme.palette.warning.main
    if (status.includes('Failed')) return theme.palette.error.main
    if (status === 'Completed') return theme.palette.info.main
    if (
      status === 'Disallowed ISP' ||
      status === 'Blocked' ||
      status === 'Unsupported Country/Region'
    ) {
      return theme.palette.error.main
    }
    return theme.palette.divider
  }

  const isDark = theme.palette.mode === 'dark'
  const testAllDisabled =
    unlockItems.length === 0 || isCheckingAll || loadingItems.length > 0

  return (
    <BasePage
      title={t('tests.unlock.page.title')}
      header={
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
          <Tooltip title={t('tests.unlock.page.actions.add')} arrow>
            <span>
              <IconButton
                size="small"
                aria-label={t('tests.unlock.page.actions.add')}
                disabled={isCheckingAll}
                onClick={handleOpenAddDialog}
                sx={{
                  width: 34,
                  height: 34,
                  borderRadius: '10px',
                  bgcolor: 'var(--cv-card-bg)',
                  border: '1px solid var(--cv-border-color)',
                  color: 'text.primary',
                  '&:hover': {
                    bgcolor: 'var(--cv-hover-bg)',
                  },
                }}
              >
                <AddRounded fontSize="small" />
              </IconButton>
            </span>
          </Tooltip>

          <Tooltip
            title={
              isCheckingAll
                ? t('tests.unlock.page.actions.testing')
                : t('tests.page.actions.testAll')
            }
            arrow
          >
            <span>
              <IconButton
                size="small"
                aria-label={t('tests.page.actions.testAll')}
                disabled={testAllDisabled}
                onClick={checkAllMedia}
                sx={{
                  width: 34,
                  height: 34,
                  borderRadius: '10px',
                  bgcolor: theme.palette.primary.main,
                  color: theme.palette.primary.contrastText,
                  '&:hover': {
                    bgcolor: theme.palette.primary.dark,
                  },
                  '&.Mui-disabled': {
                    bgcolor: alpha(theme.palette.primary.main, 0.35),
                    color: alpha(theme.palette.primary.contrastText, 0.7),
                  },
                }}
              >
                {isCheckingAll ? (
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
      {unlockItems.length === 0 ? (
        <Box
          sx={{
            display: 'flex',
            justifyContent: 'center',
            alignItems: 'center',
            height: '50%',
          }}
        >
          <BaseEmpty textKey="tests.unlock.page.empty" />
        </Box>
      ) : (
        <Grid container spacing={1.5} columns={{ xs: 1, sm: 2, md: 3 }}>
          {unlockItems.map((item) => {
            const isItemLoading = loadingItems.includes(item.name)
            return (
              <Grid size={1} key={item.name}>
                <Card
                  variant="outlined"
                  sx={{
                    height: '100%',
                    borderRadius: 2,
                    borderLeft: `4px solid ${getStatusBorderColor(item.status)}`,
                    backgroundColor: 'var(--cv-card-bg)',
                    position: 'relative',
                    overflow: 'hidden',
                    '&:hover': {
                      backgroundColor: isDark
                        ? alpha(theme.palette.primary.dark, 0.05)
                        : alpha(theme.palette.primary.light, 0.05),
                    },
                    display: 'flex',
                    flexDirection: 'column',
                  }}
                >
                  <Box sx={{ p: 1.3, flex: 1 }}>
                    <Box
                      sx={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'flex-start',
                        gap: 1,
                        mb: 0.75,
                      }}
                    >
                      <Box sx={{ minWidth: 0, flex: 1 }}>
                        <Typography
                          variant="subtitle1"
                          noWrap
                          title={item.name}
                          sx={{
                            fontWeight: 600,
                            fontSize: '1rem',
                            color: 'text.primary',
                          }}
                        >
                          {item.name}
                        </Typography>
                        {item.isCustom && item.url && (
                          <Typography
                            variant="caption"
                            noWrap
                            title={formatDisplayHost(item.url)}
                            sx={{
                              display: 'block',
                              color: 'text.secondary',
                              fontSize: '0.72rem',
                            }}
                          >
                            {formatDisplayHost(item.url)}
                          </Typography>
                        )}
                      </Box>

                      <Box
                        sx={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 0.5,
                          flexShrink: 0,
                        }}
                      >
                        {item.isCustom && (
                          <Tooltip title={t('shared.actions.delete')} arrow>
                            <span>
                              <IconButton
                                size="small"
                                aria-label={t('shared.actions.delete')}
                                disabled={isItemLoading || isCheckingAll}
                                onClick={() =>
                                  handleDeleteCustomTarget(item.name)
                                }
                                sx={{
                                  width: 30,
                                  height: 30,
                                  color: 'text.secondary',
                                  '&:hover': {
                                    color: 'error.main',
                                  },
                                }}
                              >
                                <DeleteOutlineRounded fontSize="small" />
                              </IconButton>
                            </span>
                          </Tooltip>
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
                              disabled={isItemLoading || isCheckingAll}
                              sx={{
                                minWidth: '32px',
                                width: '32px',
                                height: '32px',
                                borderRadius: '50%',
                              }}
                              onClick={() => void checkSingleMedia(item)}
                            >
                              <RefreshRounded
                                sx={{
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
                        gap: 1,
                      }}
                    >
                      <Chip
                        label={t(STATUS_LABEL_KEYS[item.status] ?? item.status)}
                        color={getStatusColor(item.status)}
                        size="small"
                        icon={getStatusIcon(item.status)}
                        sx={{
                          fontWeight:
                            item.status === 'Pending' ? 'normal' : 'bold',
                        }}
                      />

                      {item.region && (
                        <Chip
                          label={item.region}
                          size="small"
                          variant="outlined"
                          color="info"
                          sx={{ fontFamily: FLAG_EMOJI_FONT_FAMILY }}
                        />
                      )}
                    </Box>
                  </Box>

                  <Divider
                    sx={{
                      borderStyle: 'dashed',
                      borderColor: alpha(theme.palette.divider, 0.2),
                      mx: 1,
                    }}
                  />

                  <Box sx={{ px: 1.5, py: 0.2 }}>
                    <Typography
                      variant="caption"
                      sx={{
                        display: 'block',
                        color: 'text.secondary',
                        fontSize: '0.7rem',
                        textAlign: 'right',
                      }}
                    >
                      {item.check_time || '-- --'}
                    </Typography>
                  </Box>
                </Card>
              </Grid>
            )
          })}
        </Grid>
      )}

      <BaseDialog
        open={addDialogOpen}
        title={t('tests.unlock.page.customModal.title')}
        contentSx={{ width: 390, maxWidth: '100%', pb: 1 }}
        okBtn={t('shared.actions.save')}
        cancelBtn={t('shared.actions.cancel')}
        onOk={handleSaveCustomTarget}
        onCancel={handleCloseAddDialog}
        onClose={handleCloseAddDialog}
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
        <Typography
          variant="caption"
          color="text.secondary"
          sx={{ display: 'block', mt: 0.5 }}
        >
          {t('tests.unlock.page.customModal.persistenceHint')}
        </Typography>
      </BaseDialog>
    </BasePage>
  )
}

export default UnlockPage
