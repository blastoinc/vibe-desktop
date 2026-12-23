const http = require('node:http')
const { randomBytes } = require('node:crypto')
const { translator } = require('../shared/i18n')

const callback = 'blasto-vibe://auth/callback'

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
function startLoopbackAuth({ state = randomBytes(32).toString('hex'), language, receive, timeout = 180000, core = false }) {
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
        'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "default-src 'none'", Connection: 'close'
      })
      res.end('<!doctype html><html lang="' + lang + '"><p>' +
        translator(lang)(ok ? 'authComplete' : 'authInvalid') + '</p></html>')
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
function authentication({ origin, active, language, confirm, open, focus }) {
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
      const result = transport === 'loopback' ? await startLoopbackAuth({ language, receive }) :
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

module.exports = { callback, parseAuthCallback, startLoopbackAuth, authentication }
