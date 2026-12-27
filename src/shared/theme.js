const PREFERENCES = ['system', 'light', 'dark']
const CANVAS = { light: '#FAF8F5', dark: '#1A1B1E' }
const COOKIE = 'blasto_theme_preference'

function preference(value) {
  return PREFERENCES.includes(value) ? value : 'system'
}

function canvas(dark) {
  return dark ? CANVAS.dark : CANVAS.light
}

function payload(native, value) {
  const source = preference(value ?? native.themeSource)
  return { source, preference: source, dark: !!native.shouldUseDarkColors }
}

function applyNative(native, value) {
  native.themeSource = preference(value)
}

/** The cookie that the web client reads before its first paint, with the attributes that the web client gives it. */
function themeCookie(origin, value) {
  const { hostname, protocol } = new URL(origin)
  const shared = hostname === 'blasto.dev' || hostname.endsWith('.blasto.dev')
  return {
    url: origin, name: COOKIE, value: preference(value), path: '/', sameSite: 'lax', secure: protocol === 'https:',
    ...(shared && { domain: '.blasto.dev' }), expirationDate: Math.floor(Date.now() / 1000) + 31536000
  }
}

/** The choice in a cookie that belongs to this workspace, or null. */
function cookieTheme(cookie, origin) {
  if (!origin || cookie.name !== COOKIE || !PREFERENCES.includes(cookie.value)) return null
  const host = new URL(origin).hostname
  const domain = (cookie.domain || '').replace(/^\./, '')
  return host === domain || (!cookie.hostOnly && host.endsWith('.' + domain)) ? cookie.value : null
}

async function profileTheme(request, origin, token, value) {
  if (typeof origin !== 'string' || !origin) return null
  const headers = { Accept: 'application/json' }
  if (typeof token === 'string' && token) headers.Authorization = 'Bearer ' + token
  const options = {
    headers, redirect: 'error', credentials: 'include', cache: 'no-store',
    signal: AbortSignal.timeout(8000)
  }
  if (value !== undefined) {
    if (!PREFERENCES.includes(value)) return null
    options.method = 'PUT'
    options.headers = { ...headers, 'Content-Type': 'application/json' }
    options.body = JSON.stringify({ theme_preference: value })
  }
  try {
    const response = await request(origin + '/api/profile/theme', options)
    if (!response?.ok) return null
    const data = await response.json()
    return PREFERENCES.includes(data?.theme_preference) ? data.theme_preference : null
  } catch {
    return null
  }
}

module.exports = { PREFERENCES, CANVAS, preference, canvas, payload, applyNative, themeCookie, cookieTheme, profileTheme }
