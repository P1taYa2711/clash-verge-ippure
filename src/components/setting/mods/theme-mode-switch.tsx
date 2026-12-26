import {
  DarkModeOutlined,
  LightModeOutlined,
  SettingsBrightnessOutlined,
} from '@mui/icons-material'
import { ButtonBase } from '@mui/material'
import { useTranslation } from 'react-i18next'

type ThemeValue = IVergeConfig['theme_mode']

interface Props {
  value?: ThemeValue
  onChange?: (value: ThemeValue) => void
}

export const ThemeModeSwitch = (props: Props) => {
  const { value, onChange } = props
  const { t } = useTranslation()

  const modes = [
    ['light', LightModeOutlined],
    ['dark', DarkModeOutlined],
    ['system', SettingsBrightnessOutlined],
  ] as const

  return (
    <div
      className="cv-segments cv-theme-picker"
      role="group"
      aria-label={t('settings.components.verge.basic.fields.themeMode')}
    >
      {modes.map(([mode, Icon]) => (
        <ButtonBase
          key={mode}
          aria-pressed={mode === value}
          onClick={() => onChange?.(mode)}
          sx={{
            fontSize: 13,
            px: 1,
            py: 0.5,
            gap: 0.5,
            borderRadius: '999px',
            color: mode === value ? 'text.primary' : 'text.secondary',
          }}
        >
          <Icon sx={{ fontSize: 16 }} />
          {t(`settings.sections.appearance.${mode}`)}
        </ButtonBase>
      ))}
    </div>
  )
}
