import {
  ListItem,
  ListItemButton,
  ListItemIcon,
  ListItemText,
} from '@mui/material'
import type { ReactNode } from 'react'
import { useMatch, useNavigate, useResolvedPath } from 'react-router'

import type { SortableItemRenderProps } from '@/components/base/sortable-item'
import { useVerge } from '@/hooks/use-verge'

interface Props {
  to: string
  children: string
  icon: ReactNode[]
  sortable?: SortableItemRenderProps
}

export const LayoutItem = (props: Props) => {
  const { to, children, icon, sortable } = props
  const { verge } = useVerge()
  const { menu_icon } = verge ?? {}
  const navCollapsed = verge?.collapse_navbar ?? false
  const resolved = useResolvedPath(to)
  const match = useMatch({ path: resolved.pathname, end: true })
  const navigate = useNavigate()

  const effectiveMenuIcon =
    navCollapsed && menu_icon === 'disable' ? 'monochrome' : menu_icon

  return (
    <ListItem
      ref={sortable?.ref}
      style={sortable?.style}
      sx={{ py: 0.25, px: 0, maxWidth: 250, mx: 'auto' }}
    >
      <ListItemButton
        ref={sortable?.handleRef}
        selected={!!match}
        sx={({ palette }) => ({
          borderRadius: '10px',
          mx: 1.5,
          px: 1.5,
          py: 0.85,
          minHeight: 38,
          gap: 1.25,
          cursor: 'pointer',
          transition: 'background-color 0.16s ease, color 0.16s ease',
          '&:hover': {
            bgcolor: 'var(--cv-hover-bg)',
          },
          '& .MuiListItemIcon-root': {
            minWidth: 20,
            color: match
              ? palette.mode === 'light'
                ? '#248A3D'
                : '#60A5FA'
              : 'text.secondary',
            '& svg': {
              fontSize: 19,
            },
          },
          '& .MuiListItemText-primary': {
            fontSize: '13.5px',
            fontWeight: match ? 600 : 500,
            color: match
              ? palette.mode === 'light'
                ? '#1E7A34'
                : '#FFFFFF'
              : 'text.secondary',
            letterSpacing: '-0.005em',
          },
          '&.Mui-selected': {
            bgcolor: 'var(--cv-pill-active-bg)',
          },
          '&.Mui-selected:hover': {
            bgcolor: 'var(--cv-pill-active-bg)',
          },
        })}
        title={navCollapsed ? children : undefined}
        aria-label={navCollapsed ? children : undefined}
        onClick={() => navigate(to)}
      >
        {(effectiveMenuIcon === 'monochrome' || !effectiveMenuIcon) && (
          <ListItemIcon sx={{ cursor: 'inherit' }}>{icon[0]}</ListItemIcon>
        )}
        {effectiveMenuIcon === 'colorful' && (
          <ListItemIcon sx={{ cursor: 'inherit' }}>{icon[1]}</ListItemIcon>
        )}
        <ListItemText
          sx={{
            m: 0,
            textAlign: 'left',
          }}
          primary={children}
        />
      </ListItemButton>
    </ListItem>
  )
}
