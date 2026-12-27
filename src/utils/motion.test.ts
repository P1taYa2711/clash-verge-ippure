import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { effectsEnabled, mirrorTheme, setEffectsEnabled } from './motion'

describe('theme motion policy', () => {
  const attributes = new Set<string>()
  const apply = vi.fn(async () => {})
  const start = vi.fn()

  beforeEach(() => {
    attributes.clear()
    vi.clearAllMocks()
    vi.stubGlobal('document', {
      hidden: false,
      documentElement: {
        hasAttribute: (key: string) => attributes.has(key),
        setAttribute: (key: string) => attributes.add(key),
        removeAttribute: (key: string) => attributes.delete(key),
        toggleAttribute: (key: string, on: boolean) =>
          on ? attributes.add(key) : attributes.delete(key),
      },
      getElementById: () => null,
      startViewTransition: start,
    })
    vi.stubGlobal('window', {
      innerWidth: 1200,
      innerHeight: 800,
      devicePixelRatio: 1,
      matchMedia: () => ({ matches: false }),
    })
  })

  afterEach(() => vi.unstubAllGlobals())

  it.each(['reduced', 'hidden', 'tray', 'large', 'startup', 'no API'])(
    'applies the theme once without taking snapshots when %s',
    (condition) => {
      if (condition === 'reduced')
        Object.assign(window, { matchMedia: () => ({ matches: true }) })
      if (condition === 'hidden') Object.assign(document, { hidden: true })
      if (condition === 'tray') attributes.add('data-cv-hidden')
      if (condition === 'large') Object.assign(window, { devicePixelRatio: 2 })
      if (condition === 'startup')
        Object.assign(document, { getElementById: () => ({}) })
      if (condition === 'no API')
        Object.assign(document, { startViewTransition: undefined })
      mirrorTheme(apply)
      expect(start).not.toHaveBeenCalled()
      expect(apply).toHaveBeenCalledTimes(1)
    },
  )

  it('respects the local opt-out even with unavailable storage', () => {
    vi.stubGlobal('localStorage', {
      setItem: () => {
        throw new Error('storage unavailable')
      },
    })
    setEffectsEnabled(false)
    expect(effectsEnabled()).toBe(false)
    mirrorTheme(apply)
    expect(start).not.toHaveBeenCalled()
    expect(apply).toHaveBeenCalledTimes(1)
    setEffectsEnabled(true)
    expect(effectsEnabled()).toBe(true)
  })

  it('recovers from capture failure without leaving transition styles enabled', () => {
    start.mockImplementationOnce(() => {
      throw new Error('capture failed')
    })
    mirrorTheme(apply)
    expect(attributes.size).toBe(0)
    expect(apply).toHaveBeenCalledTimes(1)
  })

  it('keeps the newer mirror active when the interrupted one finishes', async () => {
    const skip = vi.fn()
    let finish!: () => void
    const first = new Promise<void>((resolve) => {
      finish = resolve
    })
    let finishNext!: () => void
    const second = new Promise<void>((resolve) => {
      finishNext = resolve
    })
    for (const finished of [first, second]) {
      start.mockImplementationOnce((commit: typeof apply) => ({
        ready: commit(),
        finished,
        skipTransition: skip,
      }))
    }
    mirrorTheme(apply)?.()
    mirrorTheme(apply)
    finish()
    await first
    expect(skip).toHaveBeenCalledOnce()
    expect(attributes.has('data-cv-mirror')).toBe(true)
    finishNext()
    await second
    expect(attributes.size).toBe(0)
  })
})
