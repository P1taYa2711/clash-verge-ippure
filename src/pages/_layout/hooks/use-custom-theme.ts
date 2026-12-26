import { alpha, createTheme, Theme as MuiTheme, Shadows } from '@mui/material'
import {
  getCurrentWebviewWindow,
  WebviewWindow,
} from '@tauri-apps/api/webviewWindow'
import { Theme as TauriOsTheme } from '@tauri-apps/api/window'
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'

import { useVerge } from '@/hooks/use-verge'
import { defaultDarkTheme, defaultTheme } from '@/pages/_theme'
import { useSetThemeMode, useThemeMode } from '@/services/states'
import getSystem from '@/utils/get-system'
import { mirrorTheme } from '@/utils/motion'

const CSS_INJECTION_SCOPE_ROOT = '[data-css-injection-root]'
const CSS_INJECTION_SCOPE_LIMIT =
  ':is(.monaco-editor .view-lines, .monaco-editor .view-line, .monaco-editor .margin, .monaco-editor .margin-view-overlays, .monaco-editor .view-overlays, .monaco-editor [class^="mtk"], .monaco-editor [class*=" mtk"])'
const TOP_LEVEL_AT_RULES = [
  '@charset',
  '@import',
  '@namespace',
  '@font-face',
  '@keyframes',
  '@counter-style',
  '@page',
  '@property',
  '@font-feature-values',
  '@color-profile',
]
let cssScopeSupport: boolean | null = null

const canUseCssScope = () => {
  if (cssScopeSupport !== null) {
    return cssScopeSupport
  }
  try {
    const testStyle = document.createElement('style')
    testStyle.textContent = '@scope (:root) { }'
    document.head.appendChild(testStyle)
    cssScopeSupport = !!testStyle.sheet?.cssRules?.length
    document.head.removeChild(testStyle)
  } catch {
    cssScopeSupport = false
  }
  return cssScopeSupport
}

const wrapCssInjectionWithScope = (css?: string) => {
  if (!css?.trim()) {
    return ''
  }
  const lowerCss = css.toLowerCase()
  const hasTopLevelOnlyRule = TOP_LEVEL_AT_RULES.some((rule) =>
    lowerCss.includes(rule),
  )
  if (hasTopLevelOnlyRule) {
    return null
  }
  const scopeRoot = CSS_INJECTION_SCOPE_ROOT
  const scopeLimit = `${CSS_INJECTION_SCOPE_LIMIT} > *`
  const scopedBlock = `@scope (${scopeRoot}) to (${scopeLimit}) {
${css}
}`
  return scopedBlock
}

/**
 * custom theme
 */
export const useCustomTheme = () => {
  const appWindow: WebviewWindow = useMemo(() => getCurrentWebviewWindow(), [])
  const { verge } = useVerge()
  const { theme_mode, theme_setting } = verge ?? {}
  const mode = useThemeMode()
  const setMode = useSetThemeMode()
  const userBackgroundImage = theme_setting?.background_image || ''
  const hasUserBackground = !!userBackgroundImage

  // Release the WebView snapshot only after React commits the new palette.
  const renderedModeRef = useRef(mode)
  const finishRef = useRef<(() => void) | null>(null)
  useLayoutEffect(() => {
    renderedModeRef.current = mode
    finishRef.current?.()
    finishRef.current = null
  }, [mode])

  useEffect(() => {
    let isMounted = true
    let cancel: (() => void) | undefined
    let revision = 0
    const interrupt = () => {
      cancel?.()
      cancel = undefined
      finishRef.current?.()
      finishRef.current = null
    }
    const update = (next: typeof mode) => {
      if (!isMounted) return
      const request = ++revision
      interrupt()
      if (renderedModeRef.current === next) {
        setMode(next)
        return
      }
      cancel = mirrorTheme(
        () =>
          new Promise<void>((resolve) => {
            if (!isMounted || revision !== request) {
              resolve()
              return
            }
            finishRef.current = resolve
            setMode(next)
          }),
      )
    }
    const stop = () => {
      isMounted = false
      interrupt()
    }

    if (theme_mode !== 'system') {
      if (theme_mode === 'light' || theme_mode === 'dark') update(theme_mode)
      return stop
    }

    const timerId = setTimeout(() => {
      if (!isMounted) return
      appWindow
        .theme()
        .then((systemTheme) => {
          if (!revision && systemTheme) {
            update(systemTheme)
          }
        })
        .catch((err) => {
          console.error('Failed to get initial system theme:', err)
        })
    }, 0)

    const unlistenPromise = appWindow.onThemeChanged(({ payload }) => {
      update(payload)
    })

    return () => {
      stop()
      clearTimeout(timerId)
      unlistenPromise
        .then((unlistenFn) => {
          if (typeof unlistenFn === 'function') {
            unlistenFn()
          }
        })
        .catch((err) => {
          console.error('Failed to unlisten from theme changes:', err)
        })
    }
  }, [theme_mode, appWindow, setMode])

  useEffect(() => {
    if (theme_mode === undefined) {
      return
    }

    if (theme_mode === 'system') {
      appWindow.setTheme(null).catch((err) => {
        console.error(
          'Failed to set window theme to follow system (setTheme(null)):',
          err,
        )
      })
    } else if (mode) {
      appWindow.setTheme(mode as TauriOsTheme).catch((err) => {
        console.error(`Failed to set window theme to ${mode}:`, err)
      })
    }
    if (getSystem() === 'macos' && mode) {
      const background = mode === 'light' ? defaultTheme : defaultDarkTheme
      appWindow.setBackgroundColor(background.background_color).catch((err) => {
        console.error('Failed to set window background:', err)
      })
    }
  }, [mode, appWindow, theme_mode])

  const theme = useMemo(() => {
    const setting = theme_setting || {}
    const dt = mode === 'light' ? defaultTheme : defaultDarkTheme
    let muiTheme: MuiTheme

    try {
      muiTheme = createTheme({
        breakpoints: {
          values: { xs: 0, sm: 650, md: 900, lg: 1200, xl: 1536 },
        },
        palette: {
          mode,
          primary: { main: setting.primary_color || dt.primary_color },
          secondary: { main: setting.secondary_color || dt.secondary_color },
          info: { main: setting.info_color || dt.info_color },
          error: { main: setting.error_color || dt.error_color },
          warning: { main: setting.warning_color || dt.warning_color },
          success: { main: setting.success_color || dt.success_color },
          text: {
            primary: setting.primary_text || dt.primary_text,
            secondary: setting.secondary_text || dt.secondary_text,
          },
          background: {
            paper: dt.background_color,
            default: dt.background_color,
          },
        },
        shape: {
          borderRadius: 12,
        },
        shadows: Array(25).fill('none') as Shadows,
        typography: {
          fontFamily: setting.font_family
            ? `${setting.font_family}, ${dt.font_family}`
            : dt.font_family,
        },
        components: {
          MuiCssBaseline: {
            styleOverrides: {
              body: {
                WebkitFontSmoothing: 'antialiased',
                MozOsxFontSmoothing: 'grayscale',
              },
            },
          },
          MuiButton: {
            styleOverrides: {
              root: {
                textTransform: 'none',
                borderRadius: 8,
                fontWeight: 500,
              },
            },
          },
          MuiChip: {
            styleOverrides: {
              root: {
                borderRadius: 8,
                fontWeight: 500,
              },
            },
          },
          MuiSwitch: {
            styleOverrides: {
              root: {
                width: 42,
                height: 24,
                padding: 0,
              },
              switchBase: {
                padding: 0,
                margin: 2,
                transitionDuration: '200ms',
                '&.Mui-checked': {
                  transform: 'translateX(18px)',
                  color: '#fff',
                  '& + .MuiSwitch-track': {
                    backgroundColor: mode === 'light' ? '#34C759' : '#2563EB',
                    opacity: 1,
                    border: 0,
                  },
                },
              },
              thumb: {
                boxSizing: 'border-box',
                width: 20,
                height: 20,
                backgroundColor: '#FFFFFF',
                boxShadow: '0 1px 3px rgba(0, 0, 0, 0.28)',
              },
              track: {
                borderRadius: 12,
                backgroundColor:
                  mode === 'light'
                    ? 'rgba(120, 120, 128, 0.28)'
                    : 'rgba(120, 120, 128, 0.36)',
                opacity: 1,
              },
            },
          },
          MuiOutlinedInput: {
            styleOverrides: {
              root: {
                borderRadius: 10,
              },
            },
          },
          MuiDialog: {
            styleOverrides: {
              paper: {
                borderRadius: 16,
                border:
                  mode === 'light'
                    ? '1px solid rgba(0, 0, 0, 0.08)'
                    : '1px solid rgba(255, 255, 255, 0.1)',
              },
            },
          },
          MuiDivider: {
            styleOverrides: {
              root: {
                borderColor:
                  mode === 'light'
                    ? 'rgba(0, 0, 0, 0.07)'
                    : 'rgba(255, 255, 255, 0.08)',
              },
            },
          },
        },
      })
    } catch (e) {
      console.error('Error creating MUI theme, falling back to defaults:', e)
      muiTheme = createTheme({
        breakpoints: {
          values: { xs: 0, sm: 650, md: 900, lg: 1200, xl: 1536 },
        },
        palette: {
          mode,
          primary: { main: dt.primary_color },
          secondary: { main: dt.secondary_color },
          info: { main: dt.info_color },
          error: { main: dt.error_color },
          warning: { main: dt.warning_color },
          success: { main: dt.success_color },
          text: { primary: dt.primary_text, secondary: dt.secondary_text },
          background: {
            paper: dt.background_color,
            default: dt.background_color,
          },
        },
        typography: { fontFamily: dt.font_family },
      })
    }

    const rootEle = document.documentElement
    if (rootEle) {
      const isLight = mode === 'light'
      const backgroundColor = dt.background_color
      const selectColor = isLight
        ? 'rgba(0, 0, 0, 0.06)'
        : 'rgba(255, 255, 255, 0.09)'
      const scrollColor = isLight
        ? 'rgba(0, 0, 0, 0.22)'
        : 'rgba(255, 255, 255, 0.22)'
      const dividerColor = isLight
        ? 'rgba(0, 0, 0, 0.07)'
        : 'rgba(255, 255, 255, 0.08)'
      rootEle.style.setProperty(
        '--cv-accent',
        isLight
          ? muiTheme.palette.primary.dark
          : muiTheme.palette.primary.light,
      )
      rootEle.style.setProperty(
        '--cv-shadow',
        isLight ? 'rgba(24, 46, 74, .07)' : 'rgba(0, 0, 0, .20)',
      )
      rootEle.style.setProperty('--divider-color', dividerColor)
      rootEle.style.setProperty('--background-color', backgroundColor)
      rootEle.style.setProperty('--cv-canvas-bg', backgroundColor)
      rootEle.style.setProperty(
        '--cv-sidebar-bg',
        isLight ? '#FAFCFE' : '#191D25',
      )
      rootEle.style.setProperty('--cv-card-bg', isLight ? '#FFFFFF' : '#202530')
      rootEle.style.setProperty(
        '--cv-inset-bg',
        isLight ? '#F0F4F8' : '#2A303B',
      )
      rootEle.style.setProperty(
        '--cv-hover-bg',
        isLight ? 'rgba(0, 0, 0, 0.04)' : 'rgba(255, 255, 255, 0.06)',
      )
      rootEle.style.setProperty(
        '--cv-border-color',
        isLight ? 'rgba(39, 70, 99, 0.10)' : 'rgba(183, 202, 237, 0.12)',
      )
      rootEle.style.setProperty(
        '--cv-border-strong',
        isLight ? 'rgba(0, 0, 0, 0.14)' : 'rgba(255, 255, 255, 0.15)',
      )
      rootEle.style.setProperty(
        '--cv-segment-bg',
        isLight ? 'rgba(0, 0, 0, 0.06)' : 'rgba(255, 255, 255, 0.07)',
      )
      rootEle.style.setProperty(
        '--cv-segment-active-bg',
        isLight ? '#FFFFFF' : '#3A4353',
      )
      rootEle.style.setProperty(
        '--cv-pill-active-bg',
        alpha(muiTheme.palette.primary.main, isLight ? 0.11 : 0.21),
      )
      rootEle.style.setProperty('--selection-color', selectColor)
      rootEle.style.setProperty('--scroller-color', scrollColor)
      rootEle.style.setProperty('--primary-main', muiTheme.palette.primary.main)
      rootEle.style.setProperty(
        '--background-color-alpha',
        alpha(muiTheme.palette.primary.main, 0.12),
      )
      rootEle.style.setProperty(
        '--window-border-color',
        isLight ? 'rgba(0, 0, 0, 0.09)' : 'rgba(255, 255, 255, 0.09)',
      )
      rootEle.style.setProperty('--scrollbar-bg', 'transparent')
      rootEle.style.setProperty(
        '--scrollbar-thumb',
        isLight ? 'rgba(0, 0, 0, 0.2)' : 'rgba(255, 255, 255, 0.18)',
      )
      rootEle.style.setProperty(
        '--user-background-image',
        hasUserBackground ? `url('${userBackgroundImage}')` : 'none',
      )
      rootEle.style.setProperty(
        '--background-blend-mode',
        setting.background_blend_mode || 'normal',
      )
      rootEle.style.setProperty(
        '--background-opacity',
        setting.background_opacity !== undefined
          ? String(setting.background_opacity)
          : '1',
      )
      rootEle.setAttribute('data-css-injection-root', 'true')
    }

    let styleElement = document.querySelector('style#verge-theme')
    if (!styleElement) {
      styleElement = document.createElement('style')
      styleElement.id = 'verge-theme'
      document.head.appendChild(styleElement!)
    }

    if (styleElement) {
      let scopedCss: string | null = null
      if (canUseCssScope() && setting.css_injection) {
        scopedCss = wrapCssInjectionWithScope(setting.css_injection)
      }
      const effectiveInjectedCss = scopedCss ?? setting.css_injection ?? ''
      const globalStyles = `
        /* 修复滚动条样式 */
        ::-webkit-scrollbar {
          width: 8px;
          height: 8px;
          background-color: var(--scrollbar-bg);
        }
        ::-webkit-scrollbar-thumb {
          background-color: var(--scrollbar-thumb);
          border-radius: 4px;
        }
        ::-webkit-scrollbar-thumb:hover {
          background-color: ${mode === 'light' ? '#a1a1a1' : '#666666'};
        }

        /* 背景图处理 */
        body {
          font-family: ${dt.font_family};
          background-color: var(--background-color);
          ${
            hasUserBackground
              ? `
            background-image: var(--user-background-image);
            background-size: cover;
            background-position: center;
            background-attachment: fixed;
            background-blend-mode: var(--background-blend-mode);
            opacity: var(--background-opacity);
          `
              : ''
          }
        }

        /* 修复可能的白色边框 */
        .MuiPaper-root {
          border-color: var(--window-border-color) !important;
        }

        /* 确保模态框和对话框使用统一表面色 */
        .MuiDialog-paper {
          background-color: var(--cv-card-bg) !important;
        }

        .cv-tabular {
          font-variant-numeric: tabular-nums;
        }

        :is(button, a, [role="button"], [role="tab"]):focus-visible {
          outline: 2px solid var(--primary-main);
          outline-offset: 2px;
        }
      `

      styleElement.innerHTML = effectiveInjectedCss + globalStyles
    }

    return muiTheme
  }, [mode, theme_setting, userBackgroundImage, hasUserBackground])

  useEffect(() => {
    const id = setTimeout(() => {
      const dom = document.querySelector('#Gradient2')
      if (dom) {
        dom.innerHTML = `
        <stop offset="0%" stop-color="${theme.palette.primary.main}" />
        <stop offset="80%" stop-color="${theme.palette.primary.dark}" />
        <stop offset="100%" stop-color="${theme.palette.primary.dark}" />
        `
      }
    }, 0)
    return () => clearTimeout(id)
  }, [theme.palette.primary.main, theme.palette.primary.dark])

  return { theme }
}
