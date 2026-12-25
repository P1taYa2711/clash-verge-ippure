const URL_PATTERN = /\b(?:https?|wss?|socks5h?):\/\/[^\s"'<>)\]]+/gi

const AUTH_HEADER_PATTERN = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{4,}/gi

const SENSITIVE_HEADER_PATTERN =
  /\b(X-Api-Key|Api-Key|X-Auth-Token|Access-Token|Refresh-Token)\s*:\s*([^\s;,)"']+)/gi

const SENSITIVE_JSON_KV_PATTERN =
  /"(token|access_token|refresh_token|api[_-]?key|secret|password|passwd|pwd|authorization)"\s*:\s*"([^"]+)"/gi

const SENSITIVE_EQUALS_PATTERN =
  /\b(token|access_token|refresh_token|api[_-]?key|secret|password|passwd|pwd|auth|key|signature|sig)\s*=\s*([^\s&;,)"']+)/gi

const IPV4_EXACT_PATTERN =
  /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/

const IPV4_PATTERN =
  /\b(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\b/g

const VERSION_PREFIX_PATTERN =
  /(?:^|[\s(;,])(?:v|ver|version|release|build)[\s:=]*$/i

const PRODUCT_VERSION_SLASH_PATTERN =
  /(?:^|[\s(,])[A-Za-z][A-Za-z0-9._-]{1,31}\/$/

const IPV6_CANDIDATE_PATTERN =
  /(?<![0-9a-fA-F:.])[0-9a-fA-F:]{2,39}(?:\.(?:[0-9]{1,3}\.){2}[0-9]{1,3})?(?![0-9a-fA-F:.])/g

const HEX_GROUP_PATTERN = /^[0-9a-fA-F]{1,4}$/

const isLocalIpv4 = (ip: string): boolean =>
  ip === '0.0.0.0' || ip.startsWith('127.')

const isLocalIpv6 = (ip: string): boolean => {
  const lower = ip.toLowerCase()
  return lower === '::1' || lower === '::'
}

const isValidIpv6Token = (candidate: string): boolean => {
  if (!candidate.includes(':')) return false
  const colonCount = candidate.split(':').length - 1
  if (colonCount < 2) return false

  const halves = candidate.split('::')
  if (halves.length > 2) return false

  const parseGroups = (segment: string, allowIpv4Tail: boolean): number => {
    if (segment === '') return 0
    const parts = segment.split(':')
    let count = 0
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]
      const isLast = i === parts.length - 1
      if (allowIpv4Tail && isLast && part.includes('.')) {
        if (!IPV4_EXACT_PATTERN.test(part)) return -1
        count += 2
      } else {
        if (!HEX_GROUP_PATTERN.test(part)) return -1
        count += 1
      }
    }
    return count
  }

  if (halves.length === 1) {
    return parseGroups(halves[0], true) === 8
  }

  const leftCount = parseGroups(halves[0], false)
  const rightCount = parseGroups(halves[1], true)
  if (leftCount < 0 || rightCount < 0) return false
  return leftCount + rightCount <= 7
}

const redactPublicIps = (
  text: string,
  options?: { inUrlPath?: boolean },
): string => {
  const afterIpv6 = text.replace(IPV6_CANDIDATE_PATTERN, (candidate) => {
    if (!isValidIpv6Token(candidate)) return candidate
    return isLocalIpv6(candidate) ? candidate : '[redacted-ip]'
  })
  return afterIpv6.replace(
    IPV4_PATTERN,
    (ip, offset: number, fullText: string) => {
      if (isLocalIpv4(ip)) return ip
      if (!options?.inUrlPath) {
        const before = fullText.slice(Math.max(0, offset - 40), offset)
        if (
          VERSION_PREFIX_PATTERN.test(before) ||
          PRODUCT_VERSION_SLASH_PATTERN.test(before)
        ) {
          return ip
        }
      }
      return '[redacted-ip]'
    },
  )
}

const sanitizeEmbeddedUrl = (rawUrl: string): string => {
  const trailingPunctuation = /[.,;:!?]+$/.exec(rawUrl)?.[0] ?? ''
  const core = trailingPunctuation
    ? rawUrl.slice(0, -trailingPunctuation.length)
    : rawUrl

  try {
    const parsed = new URL(core)
    const hadCredentials = Boolean(parsed.username || parsed.password)
    const hadQuery = Boolean(parsed.search)
    const host = parsed.host
    const sanitizedPath =
      parsed.pathname && parsed.pathname !== '/'
        ? redactPublicIps(parsed.pathname, { inUrlPath: true })
        : ''
    const credPrefix = hadCredentials ? '[redacted]@' : ''
    const querySuffix = hadQuery ? '?[redacted]' : ''
    return `${parsed.protocol}//${credPrefix}${host}${sanitizedPath}${querySuffix}${trailingPunctuation}`
  } catch {
    return `[redacted-url]${trailingPunctuation}`
  }
}

export const sanitizeSensitiveText = (input: string): string => {
  if (!input) return input

  let result = input.replace(URL_PATTERN, (match) => sanitizeEmbeddedUrl(match))
  result = result.replace(AUTH_HEADER_PATTERN, '$1 [redacted]')
  result = result.replace(SENSITIVE_HEADER_PATTERN, '$1: [redacted]')
  result = result.replace(SENSITIVE_JSON_KV_PATTERN, '"$1": "[redacted]"')
  result = result.replace(SENSITIVE_EQUALS_PATTERN, '$1=[redacted]')
  result = redactPublicIps(result)

  return result
}

export const sanitizeErrorMessage = (error: unknown): string => {
  if (error instanceof Error) {
    const combined = error.message
      ? `${error.name}: ${error.message}`
      : error.name
    return sanitizeSensitiveText(combined.trim())
  }
  if (typeof error === 'string') {
    return sanitizeSensitiveText(error)
  }
  return ''
}

export const sanitizeLogValue = (value: unknown): unknown => {
  if (typeof value === 'string') {
    return sanitizeSensitiveText(value)
  }
  if (value instanceof Error) {
    return sanitizeErrorMessage(value)
  }
  return value
}
