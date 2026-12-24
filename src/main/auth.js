const http = require('node:http')
const { randomBytes } = require('node:crypto')
const { translator } = require('../shared/i18n')

const callback = 'blasto-vibe://auth/callback'

function callbackPage(lang, ok, preference = 'system') {
  const theme = ['system', 'light', 'dark'].includes(preference) ? preference : 'system'
  const title = translator(lang)(ok ? 'authComplete' : 'authInvalid')
  return '<!doctype html><html lang="' + lang + '" data-theme="' + theme + '" data-module="vibe"><head>' +
    '<meta charset="utf-8"><meta name="color-scheme" content="light dark"><style>' +
    ':root{color-scheme:light;--bg:#F8F7FC;--surface:#FFFFFF;--ink:#161529;--muted:#5B587A;--line:#E3E0F2;' +
    '--accent:#7C3AED;--ok:#0B7D72;--okbg:#E6FAF8;--bad:#D11B43;--badbg:#FFEBEF}' +
    ':root[data-theme=dark]{color-scheme:dark;--bg:#141318;--surface:#1E1D24;--ink:#F6F5FA;--muted:#A4A1B5;' +
    '--line:#2E2C3A;--accent:#FF785A;--ok:#34D399;--okbg:rgba(52,211,153,.15);--bad:#FB7185;--badbg:rgba(251,113,133,.16)}' +
    '@media (prefers-color-scheme:dark){:root:not([data-theme=light]):not([data-theme=dark]){color-scheme:dark;' +
    '--bg:#141318;--surface:#1E1D24;--ink:#F6F5FA;--muted:#A4A1B5;--line:#2E2C3A;--accent:#FF785A;' +
    '--ok:#34D399;--okbg:rgba(52,211,153,.15);--bad:#FB7185;--badbg:rgba(251,113,133,.16)}}' +
    'body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--ink);' +
    'font:16px/1.5 Geist,Inter,system-ui,sans-serif}main{background:var(--surface);border:1px solid var(--line);' +
    'border-radius:20px;padding:28px 32px;max-width:28rem;box-shadow:0 8px 28px rgba(76,58,158,.08)}' +
    'p{margin:0;padding:8px 12px;border-radius:999px;font-weight:600;background:' + (ok ? 'var(--okbg);color:var(--ok)' : 'var(--badbg);color:var(--bad)') + '}' +
    '</style></head><body><main><p>' + title + '</p></main></body></html>'
}

function parseAuthCallback(value) {
  if (typeof value !== 'string' || value.length > 8192 || !value.startsWith(callback + '?') ||
      /[\s#\\]|%(?![a-f\d]{2})/i.test(value)) return null
  const params = new URL(value).searchParams
  for (const [key, data] of params) {
    if (!['token', 'code', 'state'].includes(key) || params.getAll(key).length !== 1 ||
        !/^[!-~]+$/.test(data)) return null
  }
  const token = params.get('token'), code = params.get('code'), state = params.get('state')
  if (token && !code) return state ? { token, state } : { token }
  return code && state && !token ? { code, state } : null
}

// Core registers /auth/callback for loopback addresses and only returns codes.
function startLoopbackAuth({ state = randomBytes(32).toString('hex'), language, theme = () => 'system', receive, timeout = 180000, core = false }) {
  const path = core ? '/auth/callback' : '/callback'
  return new Promise((resolve, reject) => {
    let timer, closed = false
    const close = () => {
      if (closed) return
      closed = true
      clearTimeout(timer)
      server.close()
      server.closeAllConnections()
    }
    const server = http.createServer((req, res) => {
      const result = req.url.startsWith(path + '?') && parseAuthCallback(callback + req.url.slice(path.length))
      const ok = !closed && req.method === 'GET' && req.headers.host === '127.0.0.1:' + server.address().port &&
        result && result.state === state && (!core || !!result.code)
      const lang = language()
      res.writeHead(ok ? 200 : 400, {
        'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'", Connection: 'close'
      })
      res.end(callbackPage(lang, ok, theme()))
      if (ok) {
        closed = true
        clearTimeout(timer)
        server.close()
        res.once('finish', () => server.closeAllConnections())
        receive(result)
      }
    })
    server.on('error', error => { close(); reject(error) })
    server.listen(0, '127.0.0.1', () => {
      timer = setTimeout(close, timeout)
      resolve({ state, redirectUri: 'http://127.0.0.1:' + server.address().port + path, close })
    })
  })
}

// Keep credentials in memory, scoped to one workspace and one sign-in.
function authentication({ origin, active, language, theme = () => 'system', confirm, open, focus }) {
  let flow, pending, listener, timer, revision = 0
  function cancel() {
    revision++
    clearTimeout(timer)
    flow?.close?.()
    flow = pending = null
  }
  function flush() {
    if (!pending || !listener || !active() || pending.origin !== origin()) return
    if (listener !== active().mainFrame) return
    clearTimeout(timer)
    listener.send('auth-callback', pending.data)
    pending = null
  }
  async function receive(data) {
    if (!active()) return false
    const source = origin(), current = revision
    if (data.state) {
      if (!flow || flow.origin !== source || flow.state !== data.state) return false
    } else if (!data.token || !await confirm('confirmToken') || current !== revision ||
               !active() || source !== origin()) return false
    revision++
    flow?.close?.()
    flow = null
    clearTimeout(timer)
    timer = setTimeout(cancel, 60000)
    pending = { origin: source, data }
    focus()
    flush()
    return true
  }
  async function start(provider, transport = 'loopback') {
    if (!['github', 'cloudflare'].includes(provider) || !['loopback', 'protocol'].includes(transport)) return false
    const source = origin(), current = ++revision
    flow?.close?.()
    flow = pending = null
    clearTimeout(timer)
    try {
      const result = transport === 'loopback' ? await startLoopbackAuth({ language, theme, receive }) :
        { state: randomBytes(32).toString('hex'), redirectUri: callback }
      if (revision !== current || !active() || origin() !== source) {
        result.close?.()
        return false
      }
      flow = { ...result, origin: source }
      timer = setTimeout(cancel, 180000)
      const query = new URLSearchParams({ state: flow.state, redirect_uri: flow.redirectUri })
      await open(source + '/api/auth/' + provider + '?' + query)
      return true
    } catch {
      if (current === revision) cancel()
      return false
    }
  }
  function listen(frame) {
    listener = frame
    flush()
  }
  return { start, receive, cancel, listen }
}

module.exports = { callback, parseAuthCallback, startLoopbackAuth, authentication, callbackPage }
