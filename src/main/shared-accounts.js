const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createCipheriv, createDecipheriv, randomBytes } = require('node:crypto')
const { workspaceOrigin } = require('./security')

const SCHEMA = 1
const TOKEN_KEYS = ['accessToken', 'refreshToken', 'idToken', 'sessionCookie']
const FILE_MODE = 0o600
const DIR_MODE = 0o700

function sharedDir(env = process.env, platform = process.platform, home = os.homedir()) {
  if (typeof env.BLASTO_SHARED_ACCOUNTS_PATH === 'string' && env.BLASTO_SHARED_ACCOUNTS_PATH.trim()) {
    return path.dirname(path.resolve(env.BLASTO_SHARED_ACCOUNTS_PATH.trim()))
  }
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'Blasto')
  if (platform === 'win32') return path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Blasto')
  return path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'Blasto')
}

function sharedFile(env = process.env, platform = process.platform, home = os.homedir()) {
  if (typeof env.BLASTO_SHARED_ACCOUNTS_PATH === 'string' && env.BLASTO_SHARED_ACCOUNTS_PATH.trim()) {
    return path.resolve(env.BLASTO_SHARED_ACCOUNTS_PATH.trim())
  }
  return path.join(sharedDir(env, platform, home), 'shared-accounts.json')
}

function emptyStore() {
  return { schemaVersion: SCHEMA, activeAccountId: null, accounts: [] }
}

function text(value, max = 2048) {
  return typeof value === 'string' && value.length > 0 && value.length <= max ? value : null
}

/** Other Blasto apps save times as ISO text or as milliseconds. */
function moment(value) {
  const time = typeof value === 'string' ? Date.parse(value) : value
  return Number.isFinite(time) && time > 0 ? time : null
}

function stamp(value) {
  return moment(value) || Date.now()
}

function accountId(baseUrl, emailOrSubject) {
  const origin = workspaceOrigin(baseUrl)
  const who = text(emailOrSubject, 320)
  return origin && who ? origin + '|' + who : null
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: DIR_MODE })
  try { fs.chmodSync(dir, DIR_MODE) } catch {}
}

function pause(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/** Reads the key file. Another Blasto app that starts for the first time may have created it but not filled it yet. */
function finishedKey(file) {
  const until = Math.min(Date.now(), fs.statSync(file).mtimeMs) + 5000
  let key = fs.readFileSync(file)
  while (key.length < 32 && Date.now() < until) {
    pause(20)
    key = fs.readFileSync(file)
  }
  return key
}

function readKey(dir) {
  const file = path.join(dir, 'shared-accounts.key')
  try {
    const key = fs.readFileSync(file)
    if (key.length === 32) return key
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  const key = randomBytes(32)
  try {
    fs.writeFileSync(file, key, { mode: FILE_MODE, flag: 'wx' })
    return key
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
    const existing = finishedKey(file)
    if (existing.length !== 32) throw new Error('Invalid shared accounts key')
    return existing
  }
}

function encrypt(key, value) {
  if (value == null || value === '') return value ?? null
  if (typeof value !== 'string') return null
  if (value.startsWith('enc:v1:')) return value
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
  return 'enc:v1:' + iv.toString('base64') + ':' + cipher.getAuthTag().toString('base64') + ':' + ciphertext.toString('base64')
}

function decrypt(key, value) {
  if (value == null || value === '') return value ?? null
  if (typeof value !== 'string') return null
  if (!value.startsWith('enc:v1:')) return value
  const parts = value.split(':')
  if (parts.length !== 5) return null
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(parts[2], 'base64'))
    decipher.setAuthTag(Buffer.from(parts[3], 'base64'))
    return Buffer.concat([decipher.update(Buffer.from(parts[4], 'base64')), decipher.final()]).toString('utf8')
  } catch { return null }
}

function protectTokens(tokens, key, seal) {
  const next = { expiresAt: moment(tokens?.expiresAt) }
  for (const name of TOKEN_KEYS) {
    const value = tokens?.[name]
    next[name] = value == null || value === '' ? null : seal(key, value)
  }
  return next
}

function sanitizeAccount(raw, key, seal) {
  const baseUrl = workspaceOrigin(raw?.baseUrl)
  const email = text(raw?.email, 320)
  const subject = text(raw?.sub, 320) || email
  const id = accountId(baseUrl, email || subject) || (typeof raw?.id === 'string' ? raw.id : null)
  if (!id || !baseUrl) return null
  const coreUrl = raw?.coreUrl == null || raw.coreUrl === '' ? null : workspaceOrigin(raw.coreUrl) ||
    (typeof raw.coreUrl === 'string' && raw.coreUrl.startsWith('https://') ? raw.coreUrl.replace(/\/$/, '') : null)
  return {
    // Keep the fields that only other Blasto apps know.
    ...raw,
    id,
    baseUrl,
    coreUrl,
    email: email || subject,
    displayName: text(raw?.displayName, 200) || email || subject,
    avatarUrl: text(raw?.avatarUrl, 2048),
    tokens: protectTokens(raw?.tokens || {}, key, seal),
    addedAt: stamp(raw?.addedAt),
    lastUsedAt: stamp(raw?.lastUsedAt),
    ...(text(raw?.sub, 320) ? { sub: raw.sub } : {}),
    ...(text(raw?.clientId, 100) ? { clientId: raw.clientId } : {}),
    ...(text(raw?.tokenUrl, 2048) ? { tokenUrl: raw.tokenUrl } : {}),
    ...(text(raw?.logoutUrl, 2048) ? { logoutUrl: raw.logoutUrl } : {})
  }
}

function publicAccount(account) {
  if (!account) return null
  return {
    id: account.id,
    baseUrl: account.baseUrl,
    coreUrl: account.coreUrl,
    email: account.email,
    displayName: account.displayName,
    avatarUrl: account.avatarUrl,
    host: (() => { try { return new URL(account.baseUrl).host } catch { return account.baseUrl } })(),
    addedAt: account.addedAt,
    lastUsedAt: account.lastUsedAt
  }
}

function atomicWrite(file, data) {
  const tmp = file + '.' + process.pid + '.' + randomBytes(6).toString('hex') + '.tmp'
  fs.writeFileSync(tmp, data, { mode: FILE_MODE })
  fs.renameSync(tmp, file)
  try { fs.chmodSync(file, FILE_MODE) } catch {}
}

function createSharedAccounts(options = {}) {
  const env = options.env || process.env
  const file = options.file || sharedFile(env, options.platform, options.home)
  const dir = path.dirname(file)
  let cache = emptyStore()
  // Accounts that another Blasto app saved in a way that Vibe cannot use. They go back unchanged.
  let others = []
  let otherActive = null
  let watcher

  function load() {
    ensureDir(dir)
    const key = readKey(dir)
    let raw
    try { raw = JSON.parse(fs.readFileSync(file, 'utf8')) }
    catch (error) {
      if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error
      cache = emptyStore()
      others = []
      otherActive = null
      return cache
    }
    others = []
    otherActive = null
    if (!raw || raw.schemaVersion !== SCHEMA || !Array.isArray(raw.accounts)) {
      cache = emptyStore()
      return cache
    }
    const accounts = []
    for (const item of raw.accounts) {
      const account = sanitizeAccount(item, key, decrypt)
      if (account) accounts.push(account)
      else if (text(item?.id)) others.push(item)
    }
    const active = accounts.some(item => item.id === raw.activeAccountId) ? raw.activeAccountId : null
    otherActive = others.some(item => item.id === raw.activeAccountId) ? raw.activeAccountId : null
    cache = { schemaVersion: SCHEMA, activeAccountId: active, accounts }
    return cache
  }

  function persist(next) {
    ensureDir(dir)
    const key = readKey(dir)
    const accounts = next.accounts.map(item => sanitizeAccount(item, key, encrypt)).filter(Boolean)
    const active = accounts.some(item => item.id === next.activeAccountId) ? next.activeAccountId : null
    const payload = { schemaVersion: SCHEMA, activeAccountId: active || otherActive, accounts: [...accounts, ...others] }
    atomicWrite(file, JSON.stringify(payload))
    cache = {
      schemaVersion: SCHEMA,
      activeAccountId: active,
      accounts: accounts.map(item => sanitizeAccount(item, key, decrypt)).filter(Boolean)
    }
    return cache
  }

  function snapshot() {
    return {
      schemaVersion: cache.schemaVersion,
      activeAccountId: cache.activeAccountId,
      accounts: cache.accounts.map(account => ({ ...account, tokens: { ...account.tokens } }))
    }
  }

  function active() {
    const data = snapshot()
    return data.accounts.find(item => item.id === data.activeAccountId) ||
      [...data.accounts].sort((a, b) => b.lastUsedAt - a.lastUsedAt)[0] || null
  }

  function withLock(mutate) {
    ensureDir(dir)
    const lock = file + '.lock'
    for (let attempt = 0; attempt < 320; attempt++) {
      try {
        fs.writeFileSync(lock, String(process.pid), { flag: 'wx', mode: FILE_MODE })
        try {
          load()
          return mutate()
        } finally {
          try { fs.unlinkSync(lock) } catch {}
        }
      } catch (error) {
        // Windows reports EPERM while another app is removing the lock.
        if (error.code !== 'EEXIST' && error.code !== 'EPERM') throw error
        try {
          const age = Date.now() - fs.statSync(lock).mtimeMs
          if (age > 5000) fs.unlinkSync(lock)
        } catch {}
        pause(25)
      }
    }
    throw new Error('Shared accounts busy')
  }

  function upsert(account, makeActive = true) {
    return withLock(() => upsertNow(account, makeActive))
  }

  function upsertNow(account, makeActive = true) {
    const data = snapshot()
    const now = Date.now()
    const current = data.accounts.find(item => item.id === account.id ||
      (item.baseUrl === account.baseUrl && item.email === account.email))
    const next = {
      ...current,
      ...account,
      addedAt: current?.addedAt || now,
      lastUsedAt: now,
      tokens: { ...current?.tokens, ...account.tokens }
    }
    const id = accountId(next.baseUrl, next.email || next.sub)
    if (!id) throw new TypeError('Invalid account')
    next.id = id
    const accounts = [next, ...data.accounts.filter(item => item.id !== id && item.id !== current?.id)]
    return persist({ schemaVersion: SCHEMA, activeAccountId: makeActive ? id : data.activeAccountId, accounts })
  }

  /** Saves tokens renewed for an account that is no longer open. Skips one that was removed or already has other tokens. */
  function renew(spent, session) {
    return withLock(() => {
      const data = snapshot()
      const account = data.accounts.find(item => spent && item.tokens.refreshToken === spent)
      if (!account) return null
      Object.assign(account.tokens, {
        accessToken: session.access, refreshToken: session.refresh, expiresAt: session.expires,
        ...(session.idToken && { idToken: session.idToken })
      })
      account.clientId = session.clientId
      persist(data)
      return account
    })
  }

  function setActive(id) {
    return withLock(() => setActiveNow(id))
  }

  function setActiveNow(id) {
    const data = snapshot()
    const account = data.accounts.find(item => item.id === id)
    if (!account) return null
    account.lastUsedAt = Date.now()
    persist({ ...data, activeAccountId: id, accounts: data.accounts })
    return active()
  }

  function remove(id) {
    return withLock(() => removeNow(id))
  }

  function removeNow(id) {
    const data = snapshot()
    const accounts = data.accounts.filter(item => item.id !== id)
    const nextActive = data.activeAccountId === id
      ? ([...accounts].sort((a, b) => b.lastUsedAt - a.lastUsedAt)[0]?.id || null)
      : data.activeAccountId
    persist({ schemaVersion: SCHEMA, activeAccountId: nextActive, accounts })
    return active()
  }

  function clear() {
    return withLock(() => {
      others = []
      otherActive = null
      persist(emptyStore())
      return snapshot()
    })
  }

  function watch(callback) {
    ensureDir(dir)
    try { watcher?.close() } catch {}
    watcher = fs.watch(dir, (_, name) => {
      if (!name || name === path.basename(file) || name === 'shared-accounts.key') {
        try { load(); callback(snapshot()) } catch {}
      }
    })
    watcher.unref?.()
    return () => { try { watcher.close() } catch {} }
  }

  load()
  return {
    file, dir, load, snapshot, active, upsert, renew, setActive, remove, clear, watch,
    exists() {
      try { fs.accessSync(file); return true } catch { return false }
    },
    publicState() {
      const data = snapshot()
      return {
        activeAccountId: data.activeAccountId,
        accounts: data.accounts.map(publicAccount)
      }
    }
  }
}

module.exports = {
  SCHEMA, TOKEN_KEYS, sharedDir, sharedFile, emptyStore, accountId, encrypt, decrypt,
  createSharedAccounts, publicAccount
}
