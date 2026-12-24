const SPECIAL_NON_GEO_NAMES = new Set([
  'DIRECT',
  'REJECT',
  'REJECT-DROP',
  'PASS',
  'COMPATIBLE',
])

const FLAG_EMOJI_REGEX = /([\u{1F1E6}-\u{1F1FF}]{2})/u

const REGIONAL_INDICATOR_BASE = 0x1f1e6
const ASCII_A = 0x41

export const FLAG_EMOJI_FONT_FAMILY =
  '"twemoji mozilla", "Apple Color Emoji", "Segoe UI Emoji", sans-serif'

/**
 * Convert an ISO 3166-1 alpha-2 country/region code (e.g. "US", "FI") to a flag emoji.
 */
export const countryCodeToFlag = (countryCode?: string | null): string => {
  if (!countryCode) return ''
  const normalized = countryCode.trim().toUpperCase()
  if (!/^[A-Z]{2}$/.test(normalized)) return ''

  const first = REGIONAL_INDICATOR_BASE + normalized.charCodeAt(0) - ASCII_A
  const second = REGIONAL_INDICATOR_BASE + normalized.charCodeAt(1) - ASCII_A
  return String.fromCodePoint(first, second)
}

const flagEmojiToCountryCode = (flag: string): string | null => {
  const codePoints = Array.from(flag, (char) => char.codePointAt(0) ?? 0)
  if (codePoints.length !== 2) return null

  const chars = codePoints.map((cp) => {
    const offset = cp - REGIONAL_INDICATOR_BASE
    if (offset < 0 || offset > 25) return null
    return String.fromCharCode(ASCII_A + offset)
  })

  if (chars[0] == null || chars[1] == null) return null
  return `${chars[0]}${chars[1]}`
}

// Ordered so longer / more specific names appear before shorter substrings
// (e.g. 印度尼西亚 before 印度, 澳大利亚 before 奥地利).
const CJK_REGION_RULES: ReadonlyArray<readonly [string, string]> = [
  ['印度尼西亚', 'ID'],
  ['印度尼西亞', 'ID'],
  ['哈萨克斯坦', 'KZ'],
  ['哈薩克斯坦', 'KZ'],
  ['乌兹别克斯坦', 'UZ'],
  ['烏茲別克斯坦', 'UZ'],
  ['白俄罗斯', 'BY'],
  ['白俄羅斯', 'BY'],
  ['阿拉伯联合酋长国', 'AE'],
  ['沙特阿拉伯', 'SA'],
  ['布宜诺斯艾利斯', 'AR'],
  ['约翰内斯堡', 'ZA'],
  ['斯德哥尔摩', 'SE'],
  ['阿姆斯特丹', 'NL'],
  ['伊斯坦布尔', 'TR'],
  ['圣彼得堡', 'RU'],
  ['新西伯利亚', 'RU'],
  ['哥本哈根', 'DK'],
  ['拉斯维加斯', 'US'],
  ['哥斯达黎加', 'CR'],
  ['澳大利亚', 'AU'],
  ['澳大利亞', 'AU'],
  ['马来西亚', 'MY'],
  ['馬來西亞', 'MY'],
  ['巴基斯坦', 'PK'],
  ['斯里兰卡', 'LK'],
  ['斯里蘭卡', 'LK'],
  ['哥伦比亚', 'CO'],
  ['哥倫比亞', 'CO'],
  ['委内瑞拉', 'VE'],
  ['厄瓜多尔', 'EC'],
  ['克罗地亚', 'HR'],
  ['塞尔维亚', 'RS'],
  ['斯洛伐克', 'SK'],
  ['斯洛文尼亚', 'SI'],
  ['保加利亚', 'BG'],
  ['保加利亞', 'BG'],
  ['罗马尼亚', 'RO'],
  ['羅馬尼亞', 'RO'],
  ['尼日利亚', 'NG'],
  ['尼日利亞', 'NG'],
  ['亚美尼亚', 'AM'],
  ['格鲁吉亚', 'GE'],
  ['爱沙尼亚', 'EE'],
  ['拉脱维亚', 'LV'],
  ['摩尔多瓦', 'MD'],
  ['塞浦路斯', 'CY'],
  ['杜塞尔多夫', 'DE'],
  ['巴塞罗那', 'ES'],
  ['布鲁塞尔', 'BE'],
  ['特拉维夫', 'IL'],
  ['班加罗尔', 'IN'],
  ['布里斯班', 'AU'],
  ['新加坡', 'SG'],
  ['菲律宾', 'PH'],
  ['菲律賓', 'PH'],
  ['俄罗斯', 'RU'],
  ['俄羅斯', 'RU'],
  ['加拿大', 'CA'],
  ['土耳其', 'TR'],
  ['阿根廷', 'AR'],
  ['爱尔兰', 'IE'],
  ['愛爾蘭', 'IE'],
  ['奥地利', 'AT'],
  ['奧地利', 'AT'],
  ['比利时', 'BE'],
  ['比利時', 'BE'],
  ['葡萄牙', 'PT'],
  ['乌克兰', 'UA'],
  ['烏克蘭', 'UA'],
  ['以色列', 'IL'],
  ['阿联酋', 'AE'],
  ['阿聯酋', 'AE'],
  ['墨西哥', 'MX'],
  ['新西兰', 'NZ'],
  ['新西蘭', 'NZ'],
  ['纽西兰', 'NZ'],
  ['紐西蘭', 'NZ'],
  ['卢森堡', 'LU'],
  ['盧森堡', 'LU'],
  ['匈牙利', 'HU'],
  ['意大利', 'IT'],
  ['義大利', 'IT'],
  ['西班牙', 'ES'],
  ['孟加拉', 'BD'],
  ['柬埔寨', 'KH'],
  ['立陶宛', 'LT'],
  ['马耳他', 'MT'],
  ['摩洛哥', 'MA'],
  ['肯尼亚', 'KE'],
  ['乌拉圭', 'UY'],
  ['巴拿马', 'PA'],
  ['尼泊尔', 'NP'],
  ['卡塔尔', 'QA'],
  ['科威特', 'KW'],
  ['洛杉矶', 'US'],
  ['洛杉磯', 'US'],
  ['圣何塞', 'US'],
  ['聖荷西', 'US'],
  ['西雅图', 'US'],
  ['西雅圖', 'US'],
  ['芝加哥', 'US'],
  ['达拉斯', 'US'],
  ['達拉斯', 'US'],
  ['凤凰城', 'US'],
  ['鳳凰城', 'US'],
  ['迈阿密', 'US'],
  ['邁阿密', 'US'],
  ['阿什本', 'US'],
  ['弗吉尼亚', 'US'],
  ['俄勒冈', 'US'],
  ['旧金山', 'US'],
  ['舊金山', 'US'],
  ['华盛顿', 'US'],
  ['波士顿', 'US'],
  ['亚特兰大', 'US'],
  ['休斯顿', 'US'],
  ['法兰克福', 'DE'],
  ['法蘭克福', 'DE'],
  ['慕尼黑', 'DE'],
  ['曼彻斯特', 'GB'],
  ['鹿特丹', 'NL'],
  ['苏黎世', 'CH'],
  ['蘇黎世', 'CH'],
  ['日内瓦', 'CH'],
  ['墨尔本', 'AU'],
  ['多伦多', 'CA'],
  ['多倫多', 'CA'],
  ['温哥华', 'CA'],
  ['溫哥華', 'CA'],
  ['蒙特利尔', 'CA'],
  ['蒙特婁', 'CA'],
  ['渥太华', 'CA'],
  ['赫尔辛基', 'FI'],
  ['赫爾辛基', 'FI'],
  ['奥斯陆', 'NO'],
  ['马德里', 'ES'],
  ['馬德里', 'ES'],
  ['都柏林', 'IE'],
  ['维也纳', 'AT'],
  ['維也納', 'AT'],
  ['布拉格', 'CZ'],
  ['里斯本', 'PT'],
  ['莫斯科', 'RU'],
  ['新德里', 'IN'],
  ['胡志明', 'VN'],
  ['吉隆坡', 'MY'],
  ['雅加达', 'ID'],
  ['马尼拉', 'PH'],
  ['圣保罗', 'BR'],
  ['奥克兰', 'NZ'],
  ['名古屋', 'JP'],
  ['香港', 'HK'],
  ['台湾', 'TW'],
  ['台灣', 'TW'],
  ['澳门', 'MO'],
  ['澳門', 'MO'],
  ['日本', 'JP'],
  ['狮城', 'SG'],
  ['獅城', 'SG'],
  ['美国', 'US'],
  ['美國', 'US'],
  ['韩国', 'KR'],
  ['韓國', 'KR'],
  ['英国', 'GB'],
  ['英國', 'GB'],
  ['德国', 'DE'],
  ['德國', 'DE'],
  ['法国', 'FR'],
  ['法國', 'FR'],
  ['荷兰', 'NL'],
  ['荷蘭', 'NL'],
  ['澳洲', 'AU'],
  ['芬兰', 'FI'],
  ['芬蘭', 'FI'],
  ['印度', 'IN'],
  ['巴西', 'BR'],
  ['大马', 'MY'],
  ['大馬', 'MY'],
  ['泰国', 'TH'],
  ['泰國', 'TH'],
  ['越南', 'VN'],
  ['印尼', 'ID'],
  ['瑞士', 'CH'],
  ['瑞典', 'SE'],
  ['挪威', 'NO'],
  ['丹麦', 'DK'],
  ['丹麥', 'DK'],
  ['波兰', 'PL'],
  ['波蘭', 'PL'],
  ['捷克', 'CZ'],
  ['希腊', 'GR'],
  ['希臘', 'GR'],
  ['迪拜', 'AE'],
  ['杜拜', 'AE'],
  ['沙特', 'SA'],
  ['南非', 'ZA'],
  ['智利', 'CL'],
  ['秘鲁', 'PE'],
  ['冰岛', 'IS'],
  ['冰島', 'IS'],
  ['埃及', 'EG'],
  ['缅甸', 'MM'],
  ['老挝', 'LA'],
  ['蒙古', 'MN'],
  ['朝鲜', 'KP'],
  ['伊朗', 'IR'],
  ['伊拉克', 'IQ'],
  ['巴林', 'BH'],
  ['阿曼', 'OM'],
  ['约旦', 'JO'],
  ['加纳', 'GH'],
  ['中国', 'CN'],
  ['中國', 'CN'],
  ['欧洲', 'EU'],
  ['歐洲', 'EU'],
  ['东京', 'JP'],
  ['東京', 'JP'],
  ['大阪', 'JP'],
  ['埼玉', 'JP'],
  ['福冈', 'JP'],
  ['首尔', 'KR'],
  ['首爾', 'KR'],
  ['春川', 'KR'],
  ['釜山', 'KR'],
  ['台北', 'TW'],
  ['高雄', 'TW'],
  ['新北', 'TW'],
  ['彰化', 'TW'],
  ['台中', 'TW'],
  ['硅谷', 'US'],
  ['矽谷', 'US'],
  ['纽约', 'US'],
  ['紐約', 'US'],
  ['丹佛', 'US'],
  ['柏林', 'DE'],
  ['伦敦', 'GB'],
  ['倫敦', 'GB'],
  ['巴黎', 'FR'],
  ['马赛', 'FR'],
  ['悉尼', 'AU'],
  ['珀斯', 'AU'],
  ['华沙', 'PL'],
  ['華沙', 'PL'],
  ['米兰', 'IT'],
  ['米蘭', 'IT'],
  ['罗马', 'IT'],
  ['雅典', 'GR'],
  ['基辅', 'UA'],
  ['伯力', 'RU'],
  ['孟买', 'IN'],
  ['曼谷', 'TH'],
  ['河内', 'VN'],
  ['新山', 'MY'],
  ['里约', 'BR'],
  ['上海', 'CN'],
  ['北京', 'CN'],
  ['广州', 'CN'],
  ['深圳', 'CN'],
  ['杭州', 'CN'],
  ['成都', 'CN'],
]

const ENGLISH_REGION_RULES: ReadonlyArray<readonly [string, string]> = [
  ['united arab emirates', 'AE'],
  ['united states', 'US'],
  ['united kingdom', 'GB'],
  ['hong kong', 'HK'],
  ['hongkong', 'HK'],
  ['new zealand', 'NZ'],
  ['south korea', 'KR'],
  ['south africa', 'ZA'],
  ['saudi arabia', 'SA'],
  ['czech republic', 'CZ'],
  ['sri lanka', 'LK'],
  ['costa rica', 'CR'],
  ['los angeles', 'US'],
  ['san francisco', 'US'],
  ['san jose', 'US'],
  ['new york', 'US'],
  ['las vegas', 'US'],
  ['sao paulo', 'BR'],
  ['buenos aires', 'AR'],
  ['johannesburg', 'ZA'],
  ['kuala lumpur', 'MY'],
  ['ho chi minh', 'VN'],
  ['netherlands', 'NL'],
  ['switzerland', 'CH'],
  ['philippines', 'PH'],
  ['kazakhstan', 'KZ'],
  ['uzbekistan', 'UZ'],
  ['luxembourg', 'LU'],
  ['bangladesh', 'BD'],
  ['singapore', 'SG'],
  ['australia', 'AU'],
  ['indonesia', 'ID'],
  ['argentina', 'AR'],
  ['venezuela', 'VE'],
  ['stockholm', 'SE'],
  ['amsterdam', 'NL'],
  ['frankfurt', 'DE'],
  ['melbourne', 'AU'],
  ['vancouver', 'CA'],
  ['montreal', 'CA'],
  ['barcelona', 'ES'],
  ['rotterdam', 'NL'],
  ['manchester', 'GB'],
  ['copenhagen', 'DK'],
  ['bucharest', 'RO'],
  ['istanbul', 'TR'],
  ['bangalore', 'IN'],
  ['finland', 'FI'],
  ['germany', 'DE'],
  ['france', 'FR'],
  ['holland', 'NL'],
  ['britain', 'GB'],
  ['england', 'GB'],
  ['scotland', 'GB'],
  ['ireland', 'IE'],
  ['austria', 'AT'],
  ['belgium', 'BE'],
  ['denmark', 'DK'],
  ['iceland', 'IS'],
  ['hungary', 'HU'],
  ['romania', 'RO'],
  ['bulgaria', 'BG'],
  ['ukraine', 'UA'],
  ['belarus', 'BY'],
  ['estonia', 'EE'],
  ['croatia', 'HR'],
  ['slovakia', 'SK'],
  ['slovenia', 'SI'],
  ['moldova', 'MD'],
  ['czechia', 'CZ'],
  ['portugal', 'PT'],
  ['malaysia', 'MY'],
  ['thailand', 'TH'],
  ['vietnam', 'VN'],
  ['pakistan', 'PK'],
  ['cambodia', 'KH'],
  ['myanmar', 'MM'],
  ['armenia', 'AM'],
  ['georgia', 'GE'],
  ['mongolia', 'MN'],
  ['nigeria', 'NG'],
  ['morocco', 'MA'],
  ['colombia', 'CO'],
  ['ecuador', 'EC'],
  ['uruguay', 'UY'],
  ['america', 'US'],
  ['canada', 'CA'],
  ['mexico', 'MX'],
  ['brazil', 'BR'],
  ['russia', 'RU'],
  ['sweden', 'SE'],
  ['norway', 'NO'],
  ['poland', 'PL'],
  ['greece', 'GR'],
  ['cyprus', 'CY'],
  ['serbia', 'RS'],
  ['latvia', 'LV'],
  ['lithuania', 'LT'],
  ['turkey', 'TR'],
  ['turkiye', 'TR'],
  ['israel', 'IL'],
  ['emirates', 'AE'],
  ['kuwait', 'KW'],
  ['bahrain', 'BH'],
  ['jordan', 'JO'],
  ['taiwan', 'TW'],
  ['europe', 'EU'],
  ['helsinki', 'FI'],
  ['seattle', 'US'],
  ['chicago', 'US'],
  ['phoenix', 'US'],
  ['ashburn', 'US'],
  ['virginia', 'US'],
  ['silicon', 'US'],
  ['fremont', 'US'],
  ['buffalo', 'US'],
  ['houston', 'US'],
  ['honolulu', 'US'],
  ['atlanta', 'US'],
  ['toronto', 'CA'],
  ['ottawa', 'CA'],
  ['london', 'GB'],
  ['berlin', 'DE'],
  ['munich', 'DE'],
  ['zurich', 'CH'],
  ['geneva', 'CH'],
  ['vienna', 'AT'],
  ['dublin', 'IE'],
  ['madrid', 'ES'],
  ['warsaw', 'PL'],
  ['prague', 'CZ'],
  ['brussels', 'BE'],
  ['lisbon', 'PT'],
  ['athens', 'GR'],
  ['budapest', 'HU'],
  ['moscow', 'RU'],
  ['mumbai', 'IN'],
  ['bangkok', 'TH'],
  ['manila', 'PH'],
  ['jakarta', 'ID'],
  ['sydney', 'AU'],
  ['auckland', 'NZ'],
  ['taipei', 'TW'],
  ['marseille', 'FR'],
  ['japan', 'JP'],
  ['korea', 'KR'],
  ['macau', 'MO'],
  ['macao', 'MO'],
  ['china', 'CN'],
  ['india', 'IN'],
  ['italy', 'IT'],
  ['spain', 'ES'],
  ['malta', 'MT'],
  ['qatar', 'QA'],
  ['dubai', 'AE'],
  ['egypt', 'EG'],
  ['kenya', 'KE'],
  ['chile', 'CL'],
  ['panama', 'PA'],
  ['nepal', 'NP'],
  ['tokyo', 'JP'],
  ['osaka', 'JP'],
  ['seoul', 'KR'],
  ['paris', 'FR'],
  ['milan', 'IT'],
  ['sofia', 'BG'],
  ['delhi', 'IN'],
  ['hanoi', 'VN'],
  ['perth', 'AU'],
  ['dallas', 'US'],
  ['miami', 'US'],
  ['denver', 'US'],
  ['boston', 'US'],
  ['oregon', 'US'],
  ['newark', 'US'],
  ['austin', 'US'],
  ['laos', 'LA'],
  ['iran', 'IR'],
  ['iraq', 'IQ'],
  ['oman', 'OM'],
  ['peru', 'PE'],
  ['oslo', 'NO'],
  ['rome', 'IT'],
  ['kyiv', 'UA'],
]

const ALPHA3_AND_AIRPORT_CODES: Readonly<Record<string, string>> = {
  USA: 'US',
  HKG: 'HK',
  TWN: 'TW',
  MAC: 'MO',
  JPN: 'JP',
  SGP: 'SG',
  KOR: 'KR',
  GBR: 'GB',
  DEU: 'DE',
  FRA: 'FR',
  NLD: 'NL',
  CAN: 'CA',
  AUS: 'AU',
  FIN: 'FI',
  RUS: 'RU',
  IND: 'IN',
  TUR: 'TR',
  ARG: 'AR',
  BRA: 'BR',
  MYS: 'MY',
  THA: 'TH',
  VNM: 'VN',
  PHL: 'PH',
  IDN: 'ID',
  CHE: 'CH',
  SWE: 'SE',
  NOR: 'NO',
  DNK: 'DK',
  POL: 'PL',
  ITA: 'IT',
  ESP: 'ES',
  IRL: 'IE',
  AUT: 'AT',
  CZE: 'CZ',
  BEL: 'BE',
  PRT: 'PT',
  GRC: 'GR',
  UKR: 'UA',
  ISR: 'IL',
  ARE: 'AE',
  SAU: 'SA',
  ZAF: 'ZA',
  MEX: 'MX',
  CHL: 'CL',
  NZL: 'NZ',
  LUX: 'LU',
  ISL: 'IS',
  HUN: 'HU',
  ROU: 'RO',
  BGR: 'BG',
  NGA: 'NG',
  EGY: 'EG',
  PAK: 'PK',
  KHM: 'KH',
  KAZ: 'KZ',
  CHN: 'CN',
  EUR: 'EU',
  // Common proxy airport codes
  SJC: 'US',
  LAX: 'US',
  SEA: 'US',
  ORD: 'US',
  DFW: 'US',
  JFK: 'US',
  IAD: 'US',
  MIA: 'US',
  ATL: 'US',
  PHX: 'US',
  SFO: 'US',
  NRT: 'JP',
  HND: 'JP',
  KIX: 'JP',
  ICN: 'KR',
  SIN: 'SG',
  TPE: 'TW',
  LHR: 'GB',
  AMS: 'NL',
  CDG: 'FR',
  HEL: 'FI',
  YYZ: 'CA',
  YVR: 'CA',
  YUL: 'CA',
  SYD: 'AU',
  MEL: 'AU',
  DXB: 'AE',
  BOM: 'IN',
}

// Unambiguous 2-letter codes (matched case-insensitively on ASCII letter boundaries).
const SAFE_ALPHA2_CODES: Readonly<Record<string, string>> = {
  US: 'US',
  HK: 'HK',
  TW: 'TW',
  MO: 'MO',
  JP: 'JP',
  SG: 'SG',
  KR: 'KR',
  UK: 'GB',
  GB: 'GB',
  DE: 'DE',
  FR: 'FR',
  NL: 'NL',
  CA: 'CA',
  AU: 'AU',
  FI: 'FI',
  RU: 'RU',
  TR: 'TR',
  BR: 'BR',
  MY: 'MY',
  TH: 'TH',
  VN: 'VN',
  PH: 'PH',
  CH: 'CH',
  SE: 'SE',
  DK: 'DK',
  PL: 'PL',
  ES: 'ES',
  IE: 'IE',
  CZ: 'CZ',
  BE: 'BE',
  PT: 'PT',
  GR: 'GR',
  UA: 'UA',
  IL: 'IL',
  AE: 'AE',
  SA: 'SA',
  ZA: 'ZA',
  MX: 'MX',
  CL: 'CL',
  NZ: 'NZ',
  LU: 'LU',
  HU: 'HU',
  RO: 'RO',
  BG: 'BG',
  NG: 'NG',
  EG: 'EG',
  PK: 'PK',
  KH: 'KH',
  KZ: 'KZ',
  CN: 'CN',
  EU: 'EU',
}

// 2-letter codes that collide with common lowercase English words ("in", "is",
// "it", "no", "at", "id", "ar") — only match when explicitly uppercase.
const UPPERCASE_ONLY_ALPHA2_CODES: Readonly<Record<string, string>> = {
  IN: 'IN',
  IS: 'IS',
  IT: 'IT',
  NO: 'NO',
  AT: 'AT',
  ID: 'ID',
  AR: 'AR',
}

const escapeRegExp = (value: string) =>
  value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const ENGLISH_REGION_REGEX = new RegExp(
  `(?:^|[^a-zA-Z])(${ENGLISH_REGION_RULES.map(([k]) => escapeRegExp(k)).join('|')})(?=$|[^a-zA-Z])`,
  'i',
)

const ENGLISH_REGION_MAP: Readonly<Record<string, string>> =
  Object.fromEntries(ENGLISH_REGION_RULES)

const ASCII_TOKEN_REGEX = /[a-zA-Z]+/g

/**
 * Infer an ISO 3166-1 alpha-2 country/region code from a proxy node name.
 */
export const detectCountryCodeFromName = (name: string): string | null => {
  const trimmed = name.trim()
  if (!trimmed) return null
  if (SPECIAL_NON_GEO_NAMES.has(trimmed.toUpperCase())) return null

  // 1. Existing flag emoji in the node name.
  const flagMatch = FLAG_EMOJI_REGEX.exec(trimmed)
  if (flagMatch) {
    const code = flagEmojiToCountryCode(flagMatch[1])
    if (code) return code
  }

  // 2. Chinese country, region, or city names (earliest match wins; longer rules break ties).
  let bestCjkIndex = Number.POSITIVE_INFINITY
  let bestCjkLen = 0
  let bestCjkCode: string | null = null
  for (const [keyword, code] of CJK_REGION_RULES) {
    const idx = trimmed.indexOf(keyword)
    if (
      idx !== -1 &&
      (idx < bestCjkIndex ||
        (idx === bestCjkIndex && keyword.length > bestCjkLen))
    ) {
      bestCjkIndex = idx
      bestCjkLen = keyword.length
      bestCjkCode = code
    }
  }
  if (bestCjkCode) return bestCjkCode

  // 3. Full English country/region/city names.
  const englishMatch = ENGLISH_REGION_REGEX.exec(trimmed)
  if (englishMatch) {
    const code = ENGLISH_REGION_MAP[englishMatch[1].toLowerCase()]
    if (code) return code
  }

  // 4. 3-letter ISO/airport codes, then 2-letter country codes on ASCII letter boundaries.
  const tokens = trimmed.match(ASCII_TOKEN_REGEX)
  if (!tokens) return null

  for (const token of tokens) {
    if (token.length === 3) {
      const code = ALPHA3_AND_AIRPORT_CODES[token.toUpperCase()]
      if (code) return code
    }
  }

  for (const token of tokens) {
    if (token.length === 2) {
      const upper = token.toUpperCase()
      if (SAFE_ALPHA2_CODES[upper]) return SAFE_ALPHA2_CODES[upper]
      if (token === upper && UPPERCASE_ONLY_ALPHA2_CODES[token]) {
        return UPPERCASE_ONLY_ALPHA2_CODES[token]
      }
    }
  }

  return null
}

/**
 * Extract the country flag for a proxy node name and strip any duplicate leading
 * flag emoji from the display text so the flag renders once in its dedicated slot.
 */
export const extractNodeFlag = (
  name: string,
): { flag: string; countryCode: string | null; displayName: string } => {
  const trimmed = name.trim()
  const leadingFlagMatch = /^([\u{1F1E6}-\u{1F1FF}]{2})\s*/u.exec(trimmed)
  if (leadingFlagMatch) {
    const flag = leadingFlagMatch[1]
    const countryCode = flagEmojiToCountryCode(flag)
    const rest = trimmed.slice(leadingFlagMatch[0].length)
    return {
      flag,
      countryCode,
      displayName: rest || trimmed,
    }
  }

  const countryCode = detectCountryCodeFromName(name)
  return {
    flag: countryCodeToFlag(countryCode),
    countryCode,
    displayName: name,
  }
}
