const PREFERENCES = ['system', 'light', 'dark']
const CANVAS = { light: '#FAF9F5', dark: '#18191B' }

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

module.exports = { PREFERENCES, CANVAS, preference, canvas, payload, applyNative, profileTheme }
