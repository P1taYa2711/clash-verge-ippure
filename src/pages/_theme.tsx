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
  primary_color: '#28A745',
  secondary_color: '#248A3D',
  primary_text: '#1D1D1F',
  secondary_text: '#6E6E73',
  info_color: '#28A745',
  error_color: '#FF3B30',
  warning_color: '#FF9500',
  success_color: '#34C759',
  background_color: '#F5F5F7',
  font_family: WINDOWS_APPLE_FONT_STACK,
}

// Dark mode (Apple HIG elevated graphite surfaces + deep blue accent, 1:1 structural parity with light mode)
export const defaultDarkTheme = {
  ...defaultTheme,
  primary_color: '#2563EB',
  secondary_color: '#3B82F6',
  primary_text: '#F5F5F7',
  secondary_text: 'rgba(235, 235, 245, 0.62)',
  info_color: '#3B82F6',
  error_color: '#FF453A',
  warning_color: '#FF9F0A',
  success_color: '#30D158',
  background_color: '#161618',
}
