import { describe, expect, it } from 'vitest'

import {
  countryCodeToFlag,
  detectCountryCodeFromName,
  extractNodeFlag,
} from './country-flag'

describe('countryCodeToFlag', () => {
  it('converts valid ISO alpha-2 codes to regional indicator flags', () => {
    expect(countryCodeToFlag('US')).toBe('🇺🇸')
    expect(countryCodeToFlag('fi')).toBe('🇫🇮')
    expect(countryCodeToFlag('ca')).toBe('🇨🇦')
    expect(countryCodeToFlag('HK')).toBe('🇭🇰')
  })

  it('returns empty string for invalid or empty codes', () => {
    expect(countryCodeToFlag('')).toBe('')
    expect(countryCodeToFlag(undefined)).toBe('')
    expect(countryCodeToFlag(null)).toBe('')
    expect(countryCodeToFlag('USA')).toBe('')
    expect(countryCodeToFlag('1A')).toBe('')
  })
})

describe('detectCountryCodeFromName', () => {
  it('detects English country names and 2-letter codes from real proxy node names', () => {
    expect(detectCountryCodeFromName('Finland-GCP')).toBe('FI')
    expect(detectCountryCodeFromName('US-East-GCP')).toBe('US')
    expect(detectCountryCodeFromName('US-Altare')).toBe('US')
    expect(detectCountryCodeFromName('Finland-GCP 家宽')).toBe('FI')
    expect(detectCountryCodeFromName('US-East-GCP 家宽')).toBe('US')
    expect(detectCountryCodeFromName('主 CA Bell 99fc')).toBe('CA')
    expect(detectCountryCodeFromName('主 KR KT 3dd7')).toBe('KR')
    expect(detectCountryCodeFromName('HK01-IEPL')).toBe('HK')
    expect(detectCountryCodeFromName('UK-London-02')).toBe('GB')
    expect(detectCountryCodeFromName('JP-Tokyo-01')).toBe('JP')
    expect(detectCountryCodeFromName('SG-AWS-03')).toBe('SG')
  })

  it('detects Chinese country, region, and city names cleanly', () => {
    expect(detectCountryCodeFromName('香港 IEPL 01')).toBe('HK')
    expect(detectCountryCodeFromName('台湾 Hinet 家宽')).toBe('TW')
    expect(detectCountryCodeFromName('日本 东京 02')).toBe('JP')
    expect(detectCountryCodeFromName('新加坡 狮城 BGP')).toBe('SG')
    expect(detectCountryCodeFromName('印度尼西亚 01')).toBe('ID')
    expect(detectCountryCodeFromName('印度 孟买')).toBe('IN')
    expect(detectCountryCodeFromName('澳大利亚 悉尼')).toBe('AU')
    expect(detectCountryCodeFromName('美国 洛杉矶 CN2')).toBe('US')
  })

  it('avoids false positives on non-geographic node and group names', () => {
    expect(detectCountryCodeFromName('DIRECT')).toBeNull()
    expect(detectCountryCodeFromName('REJECT')).toBeNull()
    expect(detectCountryCodeFromName('家宽自动')).toBeNull()
    expect(detectCountryCodeFromName('AI 服务')).toBeNull()
    expect(detectCountryCodeFromName('Auto Fallback')).toBeNull()
    expect(detectCountryCodeFromName('Check in node')).toBeNull()
    expect(detectCountryCodeFromName('DO-Server-01')).toBeNull()
  })

  it('respects uppercase-only matching for ambiguous 2-letter codes', () => {
    expect(detectCountryCodeFromName('IN-01')).toBe('IN')
    expect(detectCountryCodeFromName('IT-02')).toBe('IT')
    expect(detectCountryCodeFromName('NO-01')).toBe('NO')
    expect(detectCountryCodeFromName('in-test')).toBeNull()
    expect(detectCountryCodeFromName('no-proxy')).toBeNull()
  })
})

describe('extractNodeFlag', () => {
  it('extracts and deduplicates leading flag emojis', () => {
    expect(extractNodeFlag('🇺🇸 美国 01')).toEqual({
      flag: '🇺🇸',
      countryCode: 'US',
      displayName: '美国 01',
    })
  })

  it('preserves original name when inferring flag from text', () => {
    expect(extractNodeFlag('Finland-GCP')).toEqual({
      flag: '🇫🇮',
      countryCode: 'FI',
      displayName: 'Finland-GCP',
    })
    expect(extractNodeFlag('DIRECT')).toEqual({
      flag: '',
      countryCode: null,
      displayName: 'DIRECT',
    })
  })
})
