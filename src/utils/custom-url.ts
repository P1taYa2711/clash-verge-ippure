type CustomUrlValidationResult =
  | { ok: true; url: string }
  | { ok: false; reason: 'empty' | 'credentials' | 'invalid' }

export const validateCustomTargetUrl = (
  raw: string,
): CustomUrlValidationResult => {
  const trimmed = raw.trim()
  if (!trimmed) return { ok: false, reason: 'empty' }

  const candidate = trimmed.includes('://') ? trimmed : `https://${trimmed}`
  try {
    const parsed = new URL(candidate)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { ok: false, reason: 'invalid' }
    }
    if (parsed.username !== '' || parsed.password !== '') {
      return { ok: false, reason: 'credentials' }
    }
    if (!parsed.hostname) return { ok: false, reason: 'invalid' }
    if (
      parsed.hostname !== 'localhost' &&
      !parsed.hostname.includes('.') &&
      !parsed.hostname.includes(':')
    ) {
      return { ok: false, reason: 'invalid' }
    }
    return { ok: true, url: parsed.toString() }
  } catch {
    return { ok: false, reason: 'invalid' }
  }
}

export const normalizeCustomTargetUrl = (raw: string): string | null => {
  const result = validateCustomTargetUrl(raw)
  return result.ok ? result.url : null
}
