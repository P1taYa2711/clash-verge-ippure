import { describe, expect, it } from 'vitest'

import {
  sanitizeErrorMessage,
  sanitizeSensitiveText,
} from './sanitize-sensitive'

describe('sanitizeSensitiveText', () => {
  it('redacts embedded credentials, subscription query tokens, and auth headers', () => {
    const raw =
      'Failed to fetch https://alice:s3cr3t@sub.example.com/api/v1/client/subscribe?token=abc123xyz&flag=clash with Bearer eyJhbGciOiJIUzI1NiJ9 and Basic dXNlcjpwYXNz'
    const sanitized = sanitizeSensitiveText(raw)

    expect(sanitized).not.toContain('alice')
    expect(sanitized).not.toContain('s3cr3t')
    expect(sanitized).not.toContain('abc123xyz')
    expect(sanitized).not.toContain('eyJhbGciOiJIUzI1NiJ9')
    expect(sanitized).not.toContain('dXNlcjpwYXNz')
    expect(sanitized).toContain('https://[redacted]@sub.example.com')
    expect(sanitized).toContain('?[redacted]')
    expect(sanitized).toContain('Bearer [redacted]')
    expect(sanitized).toContain('Basic [redacted]')
  })

  it('redacts full public IPv4 and IPv6 addresses while keeping local loopback diagnostics', () => {
    const raw =
      'At 12:34:56 proxy 127.0.0.1:7897 (::1) observed exit 203.0.113.42, 2001:db8::cafe:1234, 2001:0db8:85a3:0000:0000:8a2e:0370:7334, and ::ffff:198.51.100.9'
    const sanitized = sanitizeSensitiveText(raw)

    expect(sanitized).toContain('12:34:56')
    expect(sanitized).toContain('127.0.0.1:7897')
    expect(sanitized).toContain('(::1)')
    expect(sanitized).not.toContain('203.0.113.42')
    expect(sanitized).not.toContain('2001:db8::cafe:1234')
    expect(sanitized).not.toContain('2001:0db8:85a3:0000:0000:8a2e:0370:7334')
    expect(sanitized).not.toContain('198.51.100.9')
    expect(sanitized).toContain('[redacted-ip]')
  })

  it('redacts sensitive headers, JSON fields, equals pairs, and URL path IPs', () => {
    const err = new Error(
      'Request failed: X-Api-Key: header-secret-1 api_key=sk-live-secret-9999 {"password": "json-secret-2"} for https://api.ipquery.io/198.51.100.7?format=json',
    )
    const message = sanitizeErrorMessage(err)

    expect(message).not.toContain('header-secret-1')
    expect(message).not.toContain('sk-live-secret-9999')
    expect(message).not.toContain('json-secret-2')
    expect(message).not.toContain('198.51.100.7')
    expect(message).toContain('X-Api-Key: [redacted]')
    expect(message).toContain('api_key=[redacted]')
    expect(message).toContain('"password": "[redacted]"')
    expect(message).toContain('[redacted-ip]')
  })

  it('preserves software versions, timestamps, node names, and normal error messages', () => {
    const cases = [
      'v2.6.1',
      'v2.6.1.0',
      'version 2.6.1.0',
      'Chrome/136.0.0.0',
      'build: 10.0.190.1',
      'Windows build 10.0.190.123',
      '12:34:56',
      '2026-12-25T13:19:23Z',
      '2026-12-25 08:30:00+08:00',
      '🇭🇰 Hong Kong 01 | key: direct | auth: ok',
      'US-West-02 [1.5x]',
      'Failed to read encryption key: permission denied',
      'Invalid signature: verification failed',
      'Proxy auth: required',
      'Service core rejected: permission denied; process verge-mihomo.exe (PID 123) is still running',
    ]

    for (const text of cases) {
      expect(sanitizeSensitiveText(text)).toBe(text)
    }
  })
})
