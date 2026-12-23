const preferences = Object.freeze({
  contextIsolation: true, nodeIntegration: false, sandbox: true,
  webSecurity: true, spellcheck: true, webviewTag: false
})

function parse(value) {
  if (typeof value !== 'string' || /[\x00-\x20\\]/.test(value)) return null
  try {
    const url = new URL(value)
    return url.username || url.password ? null : url
  } catch { return null }
}

function workspace(value) {
  if (typeof value !== 'string' || !/^https:\/\/[^/?#]+\/?$/i.test(value.trim())) return null
  const url = parse(value.trim())
  return url?.protocol === 'https:' && url.href === url.origin + '/' ? url.origin : null
}

function trusted(value, origin, shellURL) {
  const url = parse(value)
  return !!url && (url.href === shellURL || (url.protocol === 'https:' && url.origin === origin))
}

/** The only Core pages that the workspace window may show: sign-in and sign-out. */
function coreRoute(value, core) {
  if (!core || !trusted(value, core)) return false
  const { pathname } = new URL(value)
  return ['/authorize', '/logout'].includes(pathname) || pathname.startsWith('/api/auth/sso/')
}

function external(value) {
  const url = parse(value)
  if (url?.protocol === 'https:') return url.href
  if (url?.protocol === 'mailto:' && !/%0[ad]/i.test(value)) return url.href
  if (url?.protocol === 'blasto-pulse:' && url.hostname) return url.href
  return null
}

function guard(contents, origin, shellURL, open, route, signIn = () => false, sso = () => false) {
  const allowed = value => trusted(value, origin(), shellURL) || sso(value)
  function outside(value) {
    if (value.startsWith('blasto-vibe://')) return route(value)
    const href = external(value)
    if (href) open(href).catch(() => {})
  }
  function navigate(event, details) {
    const value = typeof details === 'string' ? details : details?.url ?? event.url
    if (signIn(value)) return event.preventDefault()
    if (!allowed(value)) {
      event.preventDefault()
      if (typeof value === 'string') outside(value)
    }
  }
  contents.on('will-navigate', navigate)
  contents.on('will-frame-navigate', (event, details) => {
    const frame = details?.url ? details : event
    if (frame.isMainFrame === false && frame.url !== 'about:blank' && !trusted(frame.url, origin())) {
      event.preventDefault()
    }
  })
  contents.on('will-redirect', (event, details) => {
    const value = typeof details === 'string' ? details : details?.url ?? event.url
    if (!allowed(value)) event.preventDefault()
  })
  contents.setWindowOpenHandler(({ url }) => {
    if (signIn(url)) return { action: 'deny' }
    if (trusted(url, origin(), shellURL)) contents.loadURL(url).catch(() => {})
    else outside(url)
    return { action: 'deny' }
  })
}
module.exports = { parse, preferences, workspace, trusted, coreRoute, external, guard }
