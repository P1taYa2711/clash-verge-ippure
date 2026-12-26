// The boot script reads the same preference before the first paint.
export const effectsEnabled = () =>
  !document.documentElement.hasAttribute('data-cv-static')

export const setEffectsEnabled = (enabled: boolean) => {
  document.documentElement.toggleAttribute('data-cv-static', !enabled)
  try {
    localStorage.setItem('cv_visual_effects', enabled ? 'on' : 'off')
  } catch {
    // Storage may be unavailable. Keep the choice for this window.
  }
}

const canAnimate = () =>
  effectsEnabled() &&
  !document.hidden &&
  !document.documentElement.hasAttribute('data-cv-hidden') &&
  !window.matchMedia('(prefers-reduced-motion: reduce)').matches

let activeMirror: ViewTransition | undefined

// A view transition captures two full-size textures. Avoid that on large displays.
export const mirrorTheme = (apply: () => Promise<void>) => {
  if (
    !canAnimate() ||
    !document.startViewTransition ||
    document.getElementById('initial-loading-overlay') ||
    window.innerWidth * window.innerHeight * window.devicePixelRatio ** 2 >
      3_000_000
  ) {
    void apply()
    return
  }

  const root = document.documentElement
  root.setAttribute('data-cv-mirror', '')
  let transition: ViewTransition
  try {
    transition = document.startViewTransition(apply)
  } catch {
    root.removeAttribute('data-cv-mirror')
    void apply()
    return
  }
  activeMirror = transition
  const cleanup = () => {
    if (activeMirror !== transition) return
    activeMirror = undefined
    root.removeAttribute('data-cv-mirror')
  }
  // Skips reject ready, but the update callback must still run.
  void transition.ready.catch(() => {})
  void transition.finished.then(cleanup, cleanup)
  return () => transition.skipTransition()
}

// Bound the number of particles even when dismissing a stack of notices.
export const dissolve = (source: HTMLElement) => {
  if (!canAnimate() || !source.animate || document.querySelector('.cv-dust'))
    return
  const rect = source.getBoundingClientRect()
  const dust = document.createElement('span')
  dust.className = 'cv-dust'
  dust.setAttribute('aria-hidden', 'true')
  dust.style.left = rect.left + rect.width / 2 + 'px'
  dust.style.top = rect.top + rect.height / 2 + 'px'
  document.body.append(dust)
  const particles = Array.from({ length: 8 }, (_, i) => {
    const dot = document.createElement('i')
    dust.append(dot)
    const angle = (i * Math.PI) / 4
    const radius = i % 2 ? 25 : 36
    const x = Math.round(radius * Math.cos(angle))
    const y = Math.round(radius * Math.sin(angle)) - 7
    return dot.animate(
      [
        { transform: 'scale(1)', opacity: 1 },
        {
          transform: 'translate(' + x + 'px,' + y + 'px) scale(.16)',
          opacity: 0,
        },
      ],
      { duration: 290 + (i % 3) * 34, easing: 'ease-out', fill: 'forwards' },
    ).finished
  })
  void Promise.allSettled(particles).then(() => dust.remove())
}
