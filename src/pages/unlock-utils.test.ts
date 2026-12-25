import { describe, expect, it } from 'vitest'

import {
  normalizeCustomTargetUrl,
  validateCustomTargetUrl,
} from '@/utils/custom-url'

import {
  formatDisplayHost,
  mergeUnlockItems,
  parseStoredCustomTargets,
} from './unlock-utils'

describe('normalizeCustomTargetUrl', () => {
  it('normalizes bare domains and preserves valid http/https URLs', () => {
    expect(normalizeCustomTargetUrl('github.com')).toBe('https://github.com/')
    expect(normalizeCustomTargetUrl('https://x.com/home')).toBe(
      'https://x.com/home',
    )
    expect(normalizeCustomTargetUrl('http://localhost:8080/ping')).toBe(
      'http://localhost:8080/ping',
    )
  })

  it('rejects empty, malformed, non-http(s), or credential-bearing URLs', () => {
    expect(normalizeCustomTargetUrl('')).toBeNull()
    expect(normalizeCustomTargetUrl('   ')).toBeNull()
    expect(normalizeCustomTargetUrl('not-a-domain')).toBeNull()
    expect(normalizeCustomTargetUrl('javascript:alert(1)')).toBeNull()
    expect(normalizeCustomTargetUrl('ftp://example.com')).toBeNull()

    expect(validateCustomTargetUrl('https://user:pass@example.com')).toEqual({
      ok: false,
      reason: 'credentials',
    })
    expect(validateCustomTargetUrl('https://user@example.com/test')).toEqual({
      ok: false,
      reason: 'credentials',
    })
    expect(validateCustomTargetUrl('user:pass@example.com')).toEqual({
      ok: false,
      reason: 'credentials',
    })
    expect(normalizeCustomTargetUrl('https://user:pass@example.com')).toBeNull()
  })
})

describe('parseStoredCustomTargets', () => {
  it('filters invalid or credential-bearing entries and deduplicates by name', () => {
    const raw = JSON.stringify([
      { name: 'GitHub', url: 'github.com' },
      { name: 'github', url: 'https://duplicate.example.com' },
      { name: '', url: 'https://empty-name.com' },
      { name: 'BadUrl', url: 'javascript:void(0)' },
      { name: 'WithCreds', url: 'https://alice:secret@example.com/api' },
      { name: 'Reddit', url: 'https://www.reddit.com' },
    ])

    expect(parseStoredCustomTargets(raw)).toEqual([
      { name: 'GitHub', url: 'https://github.com/' },
      { name: 'Reddit', url: 'https://www.reddit.com/' },
    ])
  })
})

describe('mergeUnlockItems', () => {
  it('preserves built-in order, drops removed legacy items, and appends custom targets', () => {
    const builtins = [
      { name: 'Gemini', status: 'Pending', region: null, check_time: null },
      {
        name: 'Antigravity',
        status: 'Pending',
        region: null,
        check_time: null,
      },
      { name: 'ChatGPT', status: 'Pending', region: null, check_time: null },
    ]
    const customTargets = [
      { name: 'GitHub', url: 'https://github.com/' },
      { name: 'Gemini', url: 'https://duplicate.example.com/' },
    ]
    const storedResults = [
      {
        name: 'Netflix',
        status: 'Yes',
        region: '🇸🇬SG',
        check_time: '2026-12-22 21:52:57',
      },
      {
        name: 'Gemini',
        status: 'Yes',
        region: '🇺🇸USA',
        check_time: '2026-12-22 21:52:49',
      },
      {
        name: 'GitHub',
        status: 'Yes',
        region: null,
        check_time: '2026-12-24 10:00:00',
      },
    ]

    expect(mergeUnlockItems(builtins, customTargets, storedResults)).toEqual([
      {
        name: 'Gemini',
        status: 'Yes',
        region: '🇺🇸USA',
        check_time: '2026-12-22 21:52:49',
      },
      {
        name: 'Antigravity',
        status: 'Pending',
        region: null,
        check_time: null,
      },
      { name: 'ChatGPT', status: 'Pending', region: null, check_time: null },
      {
        name: 'GitHub',
        status: 'Yes',
        region: null,
        check_time: '2026-12-24 10:00:00',
        url: 'https://github.com/',
        isCustom: true,
      },
    ])
  })
})

describe('formatDisplayHost', () => {
  it('formats host and non-root path cleanly without query strings or credentials', () => {
    expect(formatDisplayHost('https://github.com/')).toBe('github.com')
    expect(formatDisplayHost('https://x.com/explore')).toBe('x.com/explore')
    expect(formatDisplayHost('https://example.com/check?token=secret123')).toBe(
      'example.com/check',
    )
    expect(formatDisplayHost('https://user:pass@example.com/check')).toBe(
      'example.com/check',
    )
  })
})
