const fs = require('node:fs')
const { workspaceOrigin: workspace, workspace: httpsOrigin } = require('./security')
const { preference } = require('../shared/theme')
const DEFAULT = ''
const CLIENT_ID = 'vibe-desktop'
const pick = (list, value) => list.includes(value) ? value : list[0]
const recent = values => [...new Set(values)].slice(0, 8)
const array = value => Array.isArray(value) ? value : []

function migrate(raw = {}) {
  if (!raw || typeof raw !== 'object') raw = {}
  if (raw.version > 2) throw new Error('Newer settings schema')
  const origin = workspace(raw.workspace || raw.workspaceUrl || raw.serverUrl)
  const lastBlastoUrl = workspace(raw.lastBlastoUrl) || origin || ''
  const bounds = raw.bounds || {}
  const valid = ['width', 'height', 'x', 'y'].every(k => Number.isSafeInteger(bounds[k]) && Math.abs(bounds[k]) < 65536)
  return {
    version: 2, workspace: origin || DEFAULT, configured: Boolean(origin && (raw.configured ?? raw.version !== 2)),
    lastBlastoUrl,
    // Optional Core sign-in settings. Without coreOrigin the workspace names its Core.
    coreOrigin: httpsOrigin(raw.coreOrigin),
    ssoClientId: typeof raw.ssoClientId === 'string' && /^[A-Za-z0-9][\w.-]{0,99}$/.test(raw.ssoClientId)
      ? raw.ssoClientId : CLIENT_ID,
    theme: preference(raw.theme_preference ?? raw.theme),
    theme_preference: preference(raw.theme_preference ?? raw.theme),
    language: pick(['auto', 'en', 'es'], raw.language),
    bounds: valid && bounds.width >= 720 && bounds.height >= 540
      ? { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height } : undefined,
    recentWorkspaces: recent(array(raw.recentWorkspaces).map(workspace).filter(Boolean)),
    projects: recent(array(raw.projects).filter(id => typeof id === 'string' && /^[\w-]{1,128}$/.test(id))),
    crashes: array(raw.crashes).filter(Number.isFinite),
    started: Number.isFinite(raw.started) ? raw.started : null,
    recovery: !!raw.recovery
  }
}

function startup(state, now) {
  const crashes = state.crashes.filter(t => now >= t && now - t <= 30000)
  if (state.started !== null && now >= state.started && now - state.started <= 30000) crashes.push(state.started)
  return { crashes, started: now, recovery: state.recovery || crashes.length >= 3 }
}

function createStore(file) {
  let raw
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')) }
  catch (error) {
    if (error instanceof SyntaxError) fs.renameSync(file, file + '.broken-' + Date.now())
    else if (error.code !== 'ENOENT') throw error
  }
  let state = migrate(raw)
  function save(patch) {
    const chosen = patch && (patch.theme_preference ?? patch.theme)
    const next = migrate({ ...state, ...patch, ...(chosen !== undefined && {
      theme: preference(chosen), theme_preference: preference(chosen)
    }) })
    fs.writeFileSync(file + '.tmp', JSON.stringify(next), { mode: 0o600 })
    fs.renameSync(file + '.tmp', file)
    state = next
  }
  return {
    get: () => state, save,
    reset: () => save(migrate()),
    remember(url) {
      const origin = workspace(url)
      if (origin) save({ lastBlastoUrl: origin })
      return origin
    },
    /** Core settings for a workspace. Another workspace never inherits custom ones. */
    coreFor: origin => state.configured && origin !== state.workspace
      ? { coreOrigin: null, ssoClientId: CLIENT_ID }
      : { coreOrigin: state.coreOrigin, ssoClientId: state.ssoClientId },
    connect(origin) {
      if (!workspace(origin)) throw new TypeError('Invalid origin')
      const other = state.configured && origin !== state.workspace && { projects: [], coreOrigin: null, ssoClientId: null }
      save({ workspace: origin, configured: true, lastBlastoUrl: origin, ...other,
        recentWorkspaces: [origin, ...state.recentWorkspaces] })
    }
  }
}

/** Keeps the Core session encrypted by the OS. Without OS encryption it lasts until the app quits. */
function createVault(file, safeStorage, platform = process.platform) {
  const secure = () => safeStorage.isEncryptionAvailable() &&
    (platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text')
  function read() {
    try {
      const data = fs.readFileSync(file)
      return secure() ? JSON.parse(safeStorage.decryptString(data)) : null
    } catch { return null }
  }
  function save(value) {
    try {
      if (!value || !secure()) return fs.rmSync(file, { force: true })
      fs.writeFileSync(file + '.tmp', safeStorage.encryptString(JSON.stringify(value)), { mode: 0o600 })
      fs.renameSync(file + '.tmp', file)
    } catch (error) { console.error('Core session not saved', error.code) }
  }
  return { read, save }
}
module.exports = { DEFAULT, migrate, startup, createStore, createVault }
