const { workspaceOrigin } = require('./security')
const { svg } = require('../shared/qr')

const CREATE = '/api/auth/qr/create'
const STATUS = '/api/auth/qr/status'
const CREATE_ROUTE = 'POST /api/auth/qr/create'
const STATUS_ROUTE = 'GET /api/auth/qr/status'

function text(value, max = 2048) {
  return typeof value === 'string' && value.length > 0 && value.length <= max ? value : null
}

function payload(coreUrl, mode, fields) {
  const query = new URLSearchParams({ v: '1', core: coreUrl, mode, ...fields })
  return 'blasto://qr-login?' + query.toString()
}

/** When something from Core ends. Core sends an ISO time. */
function expiry(data, fallback) {
  const at = typeof data?.expiresAt === 'string' ? Date.parse(data.expiresAt) : data?.expiresAt
  if (Number.isFinite(at) && at > 0) return at
  const seconds = data?.expiresIn ?? data?.expires_in
  return Date.now() + (Number.isFinite(seconds) && seconds > 0 ? seconds : fallback) * 1000
}

/** Core returns a link code inside its QR address, not as a field of its own. */
function linkCode(data) {
  try {
    const url = new URL(data.qrUri)
    if (url.protocol === 'blasto:') return url.searchParams.get('code')
  } catch {}
  return null
}

function claims(token) {
  try {
    const data = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'))
    return data && typeof data === 'object' ? data : {}
  } catch { return {} }
}

async function jsonRequest(url, { method = 'GET', body, headers = {} } = {}) {
  const response = await fetch(url, {
    method, redirect: 'error', credentials: 'omit', cache: 'no-store',
    headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(10000)
  })
  let data = null
  try { data = await response.json() } catch {}
  return { status: response.status, data }
}

function createQrLogin({ request = jsonRequest } = {}) {
  async function create(coreUrl, mode, token) {
    const core = workspaceOrigin(coreUrl)
    if (!core || !['approve', 'link'].includes(mode)) throw new Error('Invalid QR request')
    const headers = token ? { Authorization: 'Bearer ' + token } : {}
    const { status, data } = await request(core + CREATE, { method: 'POST', body: { mode }, headers })
    if (status < 200 || status >= 300 || !data) throw new Error('QR create failed')
    const challengeId = text(data.challengeId || data.challenge || data.id)
    const pollToken = text(data.pollToken || data.poll_token)
    const code = text(data.code || linkCode(data))
    if (mode === 'approve' && (!challengeId || !pollToken)) throw new Error('QR create failed')
    if (mode === 'link' && !code) throw new Error('QR create failed')
    const expiresAt = expiry(data, 120)
    const qr = mode === 'approve'
      ? payload(core, mode, { challenge: challengeId })
      : payload(core, mode, { code })
    return { coreUrl: core, mode, challengeId, pollToken, code, expiresAt, payload: qr, svg: svg(qr) }
  }

  async function status(coreUrl, challengeId, pollToken, clientId) {
    const core = workspaceOrigin(coreUrl)
    if (!core || !text(challengeId) || !text(pollToken)) throw new Error('Invalid QR poll')
    const url = core + STATUS + '?challengeId=' + encodeURIComponent(challengeId) +
      // Without its own client, Core issues tokens for another Blasto app.
      (clientId ? '&clientId=' + encodeURIComponent(clientId) : '')
    const { status, data } = await request(url, { headers: { 'X-QR-Poll-Token': pollToken } })
    if (status < 200 || status >= 300 || !data) throw new Error('QR status failed')
    return data
  }

  return { create, status }
}

function approvedSession(data, { workspace, coreUrl, clientId }) {
  if (!data || data.status !== 'approved') return null
  const access = text(data.accessToken || data.access_token || data.tokens?.accessToken, 16384)
  const idToken = text(data.idToken || data.id_token || data.tokens?.idToken, 16384)
  if (!access) return null
  // Core names the person only inside the token, and a renewal must return the same subject.
  const named = claims(idToken || access)
  const sub = text(data.sub || named.sub, 320)
  const email = text(data.email || data.tokens?.email || named.email, 320) || sub || 'account'
  return {
    workspace, issuer: coreUrl, clientId,
    tokenUrl: coreUrl + '/token', logoutUrl: coreUrl + '/logout',
    sub: sub || email, email,
    displayName: text(data.displayName || data.name, 200) || email,
    avatarUrl: text(data.avatarUrl || data.picture, 2048),
    access, refresh: text(data.refreshToken || data.refresh_token || data.tokens?.refreshToken, 16384),
    idToken,
    expires: expiry({ ...data, ...data.tokens }, 300)
  }
}

module.exports = { CREATE, STATUS, CREATE_ROUTE, STATUS_ROUTE, payload, createQrLogin, approvedSession, jsonRequest }
