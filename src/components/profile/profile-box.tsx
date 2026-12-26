import { Box, styled } from '@mui/material'

export const ProfileBox = styled(Box)(
  ({ theme, 'aria-selected': selected }) => ({
    position: 'relative',
    display: 'block',
    cursor: 'pointer',
    textAlign: 'left',
    padding: '10px 16px',
    boxSizing: 'border-box',
    width: '100%',
    backgroundColor: 'var(--cv-card-bg)',
    border: '1px solid var(--cv-border-color)',
    boxShadow: selected
      ? 'inset 3px 0 var(--cv-accent), var(--cv-elevation)'
      : 'var(--cv-elevation)',
    borderRadius: '12px',
    color: theme.palette.text.secondary,
    '& h2': {
      color: selected ? 'var(--cv-accent)' : theme.palette.text.primary,
    },
    '&:hover': { borderColor: 'var(--cv-border-strong)' },
  }),
)
