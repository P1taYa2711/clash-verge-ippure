import getSystem from '@/utils/get-system'

const OS = getSystem()

const WINDOWS_APPLE_FONT_STACK = [
  '"Segoe UI Variable Text"',
  '"Segoe UI"',
  '"Microsoft YaHei UI"',
  '"Microsoft YaHei"',
  '-apple-system',
  'BlinkMacSystemFont',
  '"PingFang SC"',
  '"Helvetica Neue"',
  'Arial',
  'sans-serif',
  '"Apple Color Emoji"',
  ...(OS === 'windows' ? ['"twemoji mozilla"'] : []),
].join(', ')

// Light mode (Apple HIG neutral light surfaces + green accent + Windows 11 compatible typography)
export const defaultTheme = {
  primary_color: '#087F5B',
  secondary_color: '#00796B',
  primary_text: '#192635',
  secondary_text: '#596574',
  info_color: '#126EA2',
  error_color: '#C83739',
  warning_color: '#AC610B',
  success_color: '#34C759',
  background_color: '#F3F6F9',
  font_family: WINDOWS_APPLE_FONT_STACK,
}

// Dark mode (Apple HIG elevated graphite surfaces + deep blue accent, 1:1 structural parity with light mode)
export const defaultDarkTheme = {
  ...defaultTheme,
  primary_color: '#88B2FF',
  secondary_color: '#80AEFF',
  primary_text: '#F5F5F7',
  secondary_text: 'rgba(230, 238, 255, 0.72)',
  info_color: '#80AEFF',
  error_color: '#FF8581',
  warning_color: '#FF9F0A',
  success_color: '#30D158',
  background_color: '#14171E',
}
