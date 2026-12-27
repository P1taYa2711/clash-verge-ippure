import { styled } from '@mui/material/styles'
import { default as MuiSwitch, SwitchProps } from '@mui/material/Switch'

/**
 * MUI Switch delivers the boolean as the second onChange argument, so
 * switch handlers use this adapter to stay boolean-only.
 */
export const switchChangeValue = (_event: unknown, value: boolean): boolean =>
  value

export const Switch = styled((props: SwitchProps) => (
  <MuiSwitch disableRipple {...props} />
))(({ theme, size }) => {
  const compact = size === 'small'
  const width = compact ? 38 : 44
  const height = compact ? 22 : 26
  const inset = 2
  const diameter = height - inset * 2

  return {
    width,
    height,
    padding: 0,
    marginRight: compact ? 0 : 1,
    '& .MuiSwitch-switchBase': {
      padding: inset,
      color: '#fff',
      transitionDuration: '240ms',
      '&.Mui-checked': {
        transform: `translateX(${width - height}px)`,
        '& + .MuiSwitch-track': {
          backgroundColor:
            theme.palette.mode === 'dark' ? '#2563EB' : '#34C759',
          opacity: 1,
          border: 0,
        },
        '&.Mui-disabled + .MuiSwitch-track': {
          opacity: 0.5,
        },
      },
      '&.Mui-focusVisible .MuiSwitch-thumb': {
        color: theme.palette.mode === 'dark' ? '#2563EB' : '#34C759',
        border: '5px solid #fff',
      },
      '&.Mui-disabled .MuiSwitch-thumb': {
        color:
          theme.palette.mode === 'light'
            ? theme.palette.grey[100]
            : theme.palette.grey[600],
      },
      '&.Mui-disabled + .MuiSwitch-track': {
        opacity: theme.palette.mode === 'light' ? 0.7 : 0.3,
      },
    },
    '& .MuiSwitch-thumb': {
      boxSizing: 'border-box',
      width: diameter,
      height: diameter,
      boxShadow: '0 1px 3px rgba(0, 0, 0, 0.25)',
    },
    '& .MuiSwitch-track': {
      borderRadius: height / 2,
      backgroundColor: theme.palette.mode === 'light' ? '#E5E5EA' : '#39393D',
      opacity: 1,
      transition: theme.transitions.create(['background-color'], {
        duration: 280,
      }),
    },
  }
})
