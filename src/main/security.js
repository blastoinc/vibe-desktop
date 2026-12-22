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

function external(value) {
  const url = parse(value)
  if (url?.protocol === 'https:') return url.href
  if (url?.protocol === 'mailto:' && !/%0[ad]/i.test(value)) return url.href
  if (url?.protocol === 'blasto-pulse:' && url.hostname) return url.href
  return null
}

function guard(contents, origin, shellURL, open, route) {
  function outside(value) {
    if (value.startsWith('blasto-vibe://')) return route(value)
    const href = external(value)
    if (href) open(href).catch(() => {})
  }
  function navigate(event, value = event.url) {
    if (!trusted(value, origin(), shellURL)) {
      event.preventDefault()
      if (typeof value === 'string') outside(value)
    }
  }
  contents.on('will-navigate', navigate)
  contents.on('will-redirect', (event, value = event.url) => {
    if (!trusted(value, origin(), shellURL)) event.preventDefault()
  })
  contents.setWindowOpenHandler(({ url }) => {
    if (trusted(url, origin(), shellURL)) contents.loadURL(url).catch(() => {})
    else outside(url)
    return { action: 'deny' }
  })
}
module.exports = { preferences, workspace, trusted, external, guard }
