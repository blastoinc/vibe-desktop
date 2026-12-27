const { promisify } = require('node:util')
const execFile = promisify(require('node:child_process').execFile)
const { parse } = require('./security')

const brands = new Map([
  ['command-center', 'Command Center'], ['core', 'Blasto Core'], ['vibe', 'Blasto Vibe'],
  ['pulse', 'Blasto Pulse'], ['bots', 'Blasto Bots'], ['admin', 'Blasto Admin']
])

function appOrigin(value, local = process.env.BLASTO_LOCAL_MODE === 'true') {
  const url = parse(value)
  if (!url || !/^(?:https:\/\/(?:[\w.-]+|\[[\da-fA-F:]+\])|http:\/\/(?:localhost|127\.0\.0\.1))(?::\d+)?\/?$/.test(value) ||
      (url.protocol === 'http:' && !local) || url.port === '0') return null
  const host = url.hostname
  if (!host.startsWith('[') && (host.length > 253 ||
      host.split('.').some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)))) return null
  if (/(^|\.)(example(?:\.(com|org|net))?|invalid|placeholder|changeme|undefined|null|your-domain|yourdomain)(\.|$)/i.test(host) ||
      ['0.0.0.0', '[::]'].includes(host)) return null
  return url.origin
}

function openOrigin(link) {
  if (typeof link !== 'string' || link.length > 8192 || !/^blasto-vibe:\/\/open\?[^\s#\\]+$/.test(link)) return null
  const values = new URL(link).searchParams.getAll('origin')
  return values.length === 1 ? appOrigin(values[0]) : null
}

function validApp(row) {
  if (!row || !brands.has(row.id) || Object.keys(row).length !== 6) return false
  const scheme = ['admin', 'core'].includes(row.id) ? null : 'blasto-' + row.id + '://'
  return row.name === brands.get(row.id) && row.icon_key === row.id && row.uri_scheme === scheme &&
    typeof row.sso_handoff === 'boolean' && !!appOrigin(row.web_url)
}

function parseSwitcher(data) {
  const s = data?.switcher
  if (data?.api_version !== '1' || s?.current_app !== 'vibe' || Object.keys(s).length !== 3 ||
      !Number.isSafeInteger(s.revision) || s.revision < 0 || !Array.isArray(s.entitled_apps)) return null
  const rows = s.entitled_apps
  if (rows.length > brands.size || !rows.every(validApp) || new Set(rows.map(row => row.id)).size !== rows.length) return null
  return s
}

async function probe(scheme, app, platform = process.platform, run = execFile) {
  if (!/^blasto-(command-center|pulse|bots):\/\/$/.test(scheme)) return false
  if (platform === 'linux') {
    const { stdout } = await run('xdg-mime', ['query', 'default', 'x-scheme-handler/' + scheme.slice(0, -3)],
      { timeout: 2500, maxBuffer: 4096 })
    return !!stdout.trim()
  }
  if (platform === 'win32') return !!(await app.getApplicationInfoForProtocol(scheme)).path
  return platform === 'darwin' && !!app.getApplicationNameForProtocol(scheme)
}

async function handoff(row, installed, open, authorized) {
  if (!validApp(row) || row.id === 'vibe' || !authorized()) return false
  if (row.uri_scheme) {
    try {
      if (await installed(row.uri_scheme) && authorized()) {
        await open(row.uri_scheme + 'open?origin=' + encodeURIComponent(row.web_url))
        return true
      }
    } catch { /* Fall through to the system browser. */ }
  }
  if (!authorized()) return false
  await open(row.web_url)
  return true
}

async function requestSwitcher(origin, request, signal) {
  for (const path of ['/api/entitlements', '/api/app-switcher']) {
    signal.throwIfAborted()
    const response = await request(origin + path, {
      method: 'GET', credentials: 'include', redirect: 'manual', cache: 'no-store',
      signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]), headers: { Accept: 'application/json' }
    })
    if (response.status === 402) return { suspended: true }
    if (response.status >= 500) throw new Error('Unavailable')
    if ([404, 405].includes(response.status)) continue
    if (response.status !== 200) return {}
    let data
    try { data = await response.json() } catch { continue }
    if (data?.switcher !== undefined) return { payload: parseSwitcher(data) }
  }
  return {}
}

// One active workspace session. Session boundaries invalidate outstanding requests and probes.
function entitlements(request, changed, now = Date.now) {
  let controller, signalled = null
  let scope, payload, epoch = 0, last = -Infinity, suspended = false, pending
  function reset(next = null, blocked = false) {
    controller?.abort()
    signalled = null
    epoch++
    scope = next
    suspended = blocked
    pending = payload = null
    last = -Infinity
    changed()
  }
  function refresh(origin, throttled = false) {
    if (!origin) return
    if (origin !== scope) reset(origin)
    if (pending || (throttled && now() - last < 30000)) return pending
    last = now()
    const ticket = epoch
    controller = new AbortController()
    pending = requestSwitcher(origin, request, controller.signal).then(result => {
      if (ticket !== epoch) return
      if (result.suspended) return reset(origin, true)
      if (result.payload) suspended = false
      payload = result.payload
      changed()
    }).catch(() => {}).finally(() => {
      if (ticket === epoch) pending = null
    })
    return pending
  }
  return {
    reset, refresh,
    revisionChanged(value) {
      // The revision is a hash of the app list, so any other value means that the list changed.
      if (!scope || value === signalled || value === payload?.revision) return
      reset(scope, suspended)
      if (Number.isSafeInteger(value)) signalled = value
      return refresh(scope)
    },
    suspended: () => suspended,
    rows: () => payload?.entitled_apps || [],
    async launch(id, installed, open) {
      const ticket = epoch
      const target = payload?.entitled_apps.find(row => row.id === id)
      if (!target || payload.entitled_apps.length <= 1) return false
      await refresh(scope)
      const allowed = () => ticket === epoch && payload?.entitled_apps.length > 1 &&
        payload.entitled_apps.some(row => row.id === id && row.web_url === target.web_url)
      return handoff(target, installed, open, allowed)
    }
  }
}

module.exports = { appOrigin, openOrigin, parseSwitcher, probe, handoff, entitlements }
