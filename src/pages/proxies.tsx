import { WarningRounded } from '@mui/icons-material'
import { Box } from '@mui/material'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import {
  BaseEmpty,
  BaseLoading,
  BasePage,
  TooltipIcon,
} from '@/components/base'
import { ProviderButton } from '@/components/proxy/provider-button'
import { ProxyChainButton } from '@/components/proxy/proxy-chain-button'
import { ProxyGroups } from '@/components/proxy/proxy-groups'
import { ProxyMasterDetail } from '@/components/proxy/proxy-master-detail'
import { ModeSegmentedControl } from '@/components/shared/mode-segmented-control'
import { useClashModeController } from '@/hooks/use-clash-mode-controller'
import { useLocalStorage } from '@/hooks/use-local-storage'
import { useProfiles } from '@/hooks/use-profiles'
import { diagnosticController } from '@/services/diagnostic-controller'

const readGroup = (value: string): string =>
  value.startsWith('"') ? JSON.parse(value) : value

const ProxyPage = () => {
  const { t } = useTranslation()

  useEffect(() => {
    diagnosticController.init().catch(() => {})
  }, [])

  const [isChainMode, setIsChainMode] = useState(() => {
    try {
      const saved = localStorage.getItem('proxy-chain-mode-enabled')
      return saved === 'true'
    } catch {
      return false
    }
  })

  const { currentMode, isPending } = useClashModeController()
  const { current } = useProfiles()
  const [selectedGroup, setSelectedGroup] = useLocalStorage(
    `proxy-chain-group:${current?.uid}`,
    '',
    readGroup,
  )
  const [target, setTarget] = useState<{
    uid: string
    editorMode: string
    mode: string
  }>()
  const editorMode =
    target && target.uid === current?.uid && target.mode === currentMode
      ? target.editorMode
      : undefined
  const chainWarning = t('proxies.page.chain.warning')

  const applyChainMode = (enabled: boolean) => {
    if (!enabled) setTarget(undefined)
    setIsChainMode(enabled)
    localStorage.setItem('proxy-chain-mode-enabled', enabled.toString())
  }

  const openGroup = (group: string) => {
    if (!current?.uid || !currentMode) return
    if (group !== 'GLOBAL') setSelectedGroup(group)
    setTarget({
      uid: current.uid,
      editorMode: group === 'GLOBAL' ? 'global' : 'rule',
      mode: currentMode,
    })
    if (!isChainMode) applyChainMode(true)
  }

  const onExitChainMode = () => applyChainMode(false)

  return (
    <BasePage
      full
      contentStyle={{ height: '100%' }}
      title={
        isChainMode ? (
          <Box
            component="span"
            data-tauri-drag-region="true"
            sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.75 }}
          >
            {t('proxies.page.title.chainMode')}
            <TooltipIcon
              title={chainWarning}
              icon={WarningRounded}
              color="warning"
              sx={{ p: 0.25 }}
            />
          </Box>
        ) : (
          t('proxies.page.title.default')
        )
      }
      center={
        <ModeSegmentedControl onBeforeChange={() => setTarget(undefined)} />
      }
      header={
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <ProviderButton />

          <ProxyChainButton
            key={current?.uid}
            profile={current}
            editing={isChainMode}
            onToggle={applyChainMode}
            onOpenGroup={openGroup}
          />
        </Box>
      }
    >
      {currentMode ? (
        isChainMode ? (
          <ProxyGroups
            mode={editorMode ?? currentMode}
            chainGroup={selectedGroup}
            onGroupSelect={setSelectedGroup}
            isChainMode={isChainMode}
            onExitChainMode={onExitChainMode}
          />
        ) : (
          <ProxyMasterDetail mode={editorMode ?? currentMode} />
        )
      ) : isPending ? (
        <BaseLoading />
      ) : (
        <BaseEmpty textKey="home.components.clashMode.errors.communication" />
      )}
    </BasePage>
  )
}

export default ProxyPage
