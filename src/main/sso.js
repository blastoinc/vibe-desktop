const { createHash, randomBytes } = require('node:crypto')
const { parse, workspace, workspaceOrigin, trusted, coreRoute } = require('./security')
const { callback, startLoopbackAuth } = require('./auth')

const loginPath = '/api/auth/sso/login'
// Vibe serves the same fields at either path.
const statusPaths = ['/api/auth/status', '/api/auth/session']
const flowTimeout = 180000
const random = () => randomBytes(32).toString('base64url')
const text = value => typeof value === 'string' && /^[!-~]{1,16384}$/.test(value)

/** Requests without cookies that report redirects instead of following them. Passing fields sends a form POST. */
function createRequest(net, timeout = 10000) {
  return (url, fields) => new Promise((resolve, reject) => {
    const request = net.request({
      url, method: fields ? 'POST' : 'GET', redirect: 'manual', credentials: 'omit', cache: 'no-store'
    })
    const timer = setTimeout(() => request.abort(), timeout)
    const settle = (done, value) => { clearTimeout(timer); done(value) }
    const fail = error => settle(reject, error || new Error('Request ended early'))
    request.on('error', fail)
    request.on('abort', () => fail())
    request.on('redirect', (status, method, location) => settle(resolve, { status, location, data: null }))
    request.on('response', response => {
      const chunks = []
      let size = 0
      response.on('error', fail)
      response.on('aborted', () => fail())
      response.on('data', chunk => {
        size += chunk.length
        if (size > 262144) request.abort()
        else chunks.push(chunk)
      })
      response.on('end', () => {
        let data = null
        try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch {}
        settle(resolve, { status: response.statusCode, location: null, data })
      })
    })
    request.setHeader('Accept', 'application/json')
    if (!fields) return request.end()
    request.setHeader('Content-Type', 'application/x-www-form-urlencoded')
    request.end(new URLSearchParams(fields).toString())
  })
}

/** The Core behind a workspace, or null when it does not use Core. Throws when Core cannot be confirmed. */
async function discoverCore(origin, request, pinned = null) {
  let status
  for (const path of statusPaths) {
    const response = await request(origin + path)
    if (response.status >= 500) throw new Error('Workspace unavailable')
    if (response.status === 200 && typeof response.data?.sso_enabled === 'boolean') {
      status = response.data
      break
    }
  }
  if (!status?.sso_enabled) return null
  if (status.sso_login_url !== loginPath) throw new Error('Unexpected Core sign-in URL')
  let issuer = pinned
  if (!issuer) {
    const target = parse((await request(origin + loginPath)).location)
    issuer = target?.pathname === '/authorize' ? workspace(target.origin) : null
    if (!issuer) throw new Error('Invalid Core redirect')
  }
  const { data } = await request(issuer + '/.well-known/openid-configuration')
  const methods = data?.code_challenge_methods_supported
  if (data?.issuer !== issuer || (methods && !methods.includes('S256')) ||
      !trusted(data.authorization_endpoint, issuer) || !trusted(data.token_endpoint, issuer)) {
    throw new Error('Invalid Core configuration')
  }
  return {
    issuer, authorizeUrl: data.authorization_endpoint, tokenUrl: data.token_endpoint,
    logoutUrl: trusted(data.end_session_endpoint, issuer) ? data.end_session_endpoint : null
  }
}

function pkce(verifier = random()) {
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') }
}

// The ID token comes straight from the token endpoint over TLS, which OpenID Connect Core 3.1.3.7 accepts
// in place of a signature check. The workspace verifies the access token with Core itself.
function idClaims(token, { issuer, clientId, nonce, sub }) {
  const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'))
  if (claims.iss !== issuer || ![claims.aud].flat().includes(clientId) || (claims.azp && claims.azp !== clientId) ||
      !text(claims.sub) || (sub && claims.sub !== sub) || (nonce && claims.nonce !== nonce) ||
      !(claims.exp > Date.now() / 1000 - 300)) throw new Error('Invalid Core ID token')
  return claims
}

/** Trades a code or refresh token for a session. An error with refused set means that Core ended the grant. */
async function exchange(request, grant, fields) {
  const { status, data } = await request(grant.tokenUrl, { client_id: grant.clientId, ...fields })
  if (status !== 200) {
    throw Object.assign(new Error('Core refused the token request'), { refused: data?.error === 'invalid_grant' })
  }
  if (!text(data?.access_token) || !text(data.id_token) || !/^bearer$/i.test(data.token_type)) {
    throw new Error('Invalid Core token response')
  }
  const claims = idClaims(data.id_token, grant)
  const { workspace, issuer, clientId, tokenUrl, logoutUrl } = grant
  return {
    workspace, issuer, clientId, tokenUrl, logoutUrl, sub: claims.sub,
    email: typeof claims.email === 'string' ? claims.email : claims.sub,
    displayName: typeof claims.name === 'string' ? claims.name : (claims.email || claims.sub),
    avatarUrl: typeof claims.picture === 'string' ? claims.picture : null,
    access: data.access_token, idToken: data.id_token,
    refresh: text(data.refresh_token) ? data.refresh_token : grant.refresh ?? null,
    expires: Date.now() + (data.expires_in > 0 ? data.expires_in : 300) * 1000
  }
}

/** QR sign-in returns no ID token. The first renewal adds one. */
function usable(session) {
  return ['workspace', 'issuer', 'clientId', 'tokenUrl', 'sub', 'access'].every(key => text(session?.[key])) &&
    (!session.idToken || text(session.idToken)) && Number.isFinite(session.expires)
}

// origin returns null while the app must not use the workspace.
// newer returns tokens that another Blasto app saved for this session after the current ones, undefined while there are
// none, and null once the account is gone.
// keep saves tokens that Core renewed for a session after the person switched away from it.
function ssoManager({
  origin, settings, language, theme = () => 'system', request, open, vault, changed, done, ended = () => {},
  newer = () => null, keep = () => {}, patience = 4000
}) {
  let found, flow
  let session = vault.read()
  if (!usable(session)) session = null

  const known = () => found && found.origin === origin() ? found : null
  // A workspace that stopped using Core must see its own sign-in, not a Core token.
  const current = () => session && session.workspace === origin() && known()?.core !== null ? session : null

  // Core accepts each refresh token once, so its renewal is shared even when the person leaves the account and returns.
  const renewals = new Map()
  const grantOf = value => value.refresh || value
  const isOpen = value => !!session && grantOf(session) === grantOf(value)

  /** Saves a session. A renewal is marked, and an ended session is passed along so that only its account changes. */
  function save(next, renewed = false) {
    const last = next ? null : session
    session = next
    vault.save(next, { renewed, ended: last })
    if (!next) ended()
  }
  function cancel() {
    flow?.close()
    flow = null
  }
  function forget() {
    cancel()
    if (session) save(null)
  }

  /** Looks up Core once per workspace, or again for a new sign-in. A failed lookup throws and keeps the last result. */
  async function find(again = false) {
    const target = origin()
    if (!target) return null
    if (!again && known()) return found.core
    const core = await discoverCore(target, request, settings().coreOrigin)
    if (origin() !== target) return null
    found = { origin: target, core }
    changed()
    return core
  }

  async function finish(grant, fields) {
    // Holds the place of the finished flow, so a sign-out or a new sign-in discards the result.
    const pending = flow = { close() {} }
    let next = null
    try { next = await exchange(request, grant, fields) } catch {}
    if (flow !== pending) return
    flow = null
    if (grant.workspace !== origin()) return
    if (next) save(next)
    done(!!next)
  }

  /** True once the browser opened, false if Core cannot be used this way, null if replaced or not valid. */
  async function signIn(transport = 'loopback') {
    const target = origin()
    if (!target || !['loopback', 'protocol'].includes(transport)) return null
    cancel()
    const attempt = flow = { transport, close() {} }
    const state = random(), nonce = random()
    const { verifier, challenge } = pkce()
    try {
      const core = await find(true)
      if (flow !== attempt) return null
      if (!core) throw new Error('Core sign-in is not available')
      const grant = { ...core, workspace: target, clientId: settings().ssoClientId, nonce }
      let redirectUri = callback, close = () => {}
      attempt.complete = data => {
        if (flow !== attempt || !data.code || data.state !== state || origin() !== target) return false
        clearTimeout(attempt.timer)
        finish(grant, {
          grant_type: 'authorization_code', code: data.code, redirect_uri: redirectUri, code_verifier: verifier
        })
        return true
      }
      if (transport === 'loopback') {
        const listener = await startLoopbackAuth({ state, language, theme, receive: attempt.complete, core: true })
        redirectUri = listener.redirectUri
        close = listener.close
      }
      attempt.close = () => { clearTimeout(attempt.timer); close() }
      if (flow !== attempt) {
        attempt.close()
        return null
      }
      const url = new URL(core.authorizeUrl)
      for (const [name, value] of Object.entries({
        response_type: 'code', client_id: grant.clientId, redirect_uri: redirectUri,
        scope: 'openid profile email offline_access', state, nonce,
        code_challenge: challenge, code_challenge_method: 'S256', surface: 'desktop'
      })) url.searchParams.set(name, value)
      // Core only redirects back to a registered client. Without one the browser would stop at an error page.
      const probe = await request(url.href + '&prompt=none')
      if (flow !== attempt) return null
      if (!probe.location?.startsWith(redirectUri + '?')) throw new Error('Core does not know this client')
      attempt.timer = setTimeout(() => { if (flow === attempt) cancel() }, flowTimeout)
      attempt.timer.unref()
      await open(url.href)
      return true
    } catch {
      if (flow !== attempt) return null
      cancel()
      return false
    }
  }

  /** Uses tokens that another Blasto app already renewed. Core accepts each refresh token only once. */
  function takeNewer(active) {
    const tokens = newer(active)
    if (!tokens) return null
    const next = { ...active, ...tokens }
    // A renewal that is already running continues with these tokens, so callers must keep sharing it.
    if (renewals.has(grantOf(active))) renewals.set(grantOf(next), renewals.get(grantOf(active)))
    save(next, true)
    return session
  }

  /**
   * Core refuses a refresh token that another Blasto app used a moment earlier. That app may still be saving its new
   * tokens, so wait for them before treating the session as ended.
   */
  async function awaitNewer(active) {
    for (let left = patience; isOpen(active); left -= 200) {
      const renewed = takeNewer(active)
      if (renewed) return renewed
      if (left <= 0 || newer(active) === null) return null
      await new Promise(resolve => setTimeout(resolve, 200))
    }
    return null
  }

  async function refresh(active) {
    active = takeNewer(active) || active
    if (Date.now() < active.expires - 30000) return active.access
    let next
    try {
      if (!active.refresh) throw Object.assign(new Error('No refresh token'), { refused: true })
      next = await exchange(request, active, { grant_type: 'refresh_token', refresh_token: active.refresh })
    } catch (error) {
      if (!isOpen(active)) return null
      const renewed = error.refused && await awaitNewer(active)
      if (renewed) return Date.now() < renewed.expires ? renewed.access : refresh(renewed)
      if (!isOpen(active)) return null
      // Core ended the session, for example because the person signed out in another Blasto app.
      if (error.refused) save(null)
      return !error.refused && Date.now() < active.expires ? active.access : null
    }
    if (!isOpen(active)) {
      // Core has already replaced the old tokens, so the account that was open keeps the new ones.
      keep(next, active.refresh)
      return null
    }
    save(next, true)
    return next.access
  }
  /** The access token for the current workspace, or a promise of it while Core renews it. */
  function token() {
    const active = current()
    if (!active) return null
    if (Date.now() < active.expires - 30000) return active.access
    // Core accepts each refresh token once, so requests share one renewal.
    const key = grantOf(active)
    if (!renewals.has(key)) {
      const renewal = {}
      renewals.set(key, renewal)
      renewal.promise = refresh(active).finally(() => {
        for (const [name, running] of renewals) if (running === renewal) renewals.delete(name)
      })
    }
    return renewals.get(key).promise
  }

  /** Ends the Core session for every Blasto app. False means that Core did not confirm it. */
  async function signOut() {
    const active = session && session.workspace === origin() ? session : null
    forget()
    if (!active) return true
    // Core ignores a sign-out page visit that does not name the session.
    const named = text(active.idToken)
    const url = named ? active.logoutUrl : active.issuer + '/revoke'
    if (!url) return false
    try {
      const { status } = await request(url, named
        ? { client_id: active.clientId, id_token_hint: active.idToken } : { token: active.access })
      return status >= 200 && status < (named ? 400 : 300)
    } catch { return false }
  }

  function restore(next) {
    if (!next) return forget()
    if (!usable(next)) return false
    save(next)
    return true
  }

  return {
    find, signIn, signOut, token, forget, cancel, restore,
    snapshot: () => session,
    enabled: () => !!known()?.core,
    allows: url => coreRoute(url, known()?.core?.issuer),
    receive: data => flow?.transport === 'protocol' && !!flow.complete?.(data)
  }
}

module.exports = { loginPath, createRequest, discoverCore, pkce, idClaims, ssoManager }
