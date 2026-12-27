import { useEffect } from 'react'

import { hideInitialOverlay } from '../utils'

export const useLoadingOverlay = (themeReady: boolean) => {
  useEffect(() => {
    if (themeReady) hideInitialOverlay()
  }, [themeReady])
}
