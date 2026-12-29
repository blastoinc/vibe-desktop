const electron = require('electron')
const { app, BrowserWindow, ipcMain, nativeTheme, dialog, Notification, session, shell, screen } = electron
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { copies, preferences, workspace, normalizeBlastoUrl, trusted, guard } = require('./security')
const { createStore, createVault, startup } = require('./store')
const { createSharedAccounts } = require('./shared-accounts')
const { register, resource, deepLink, views, helpRoutes, newSession, sendHelp, sendNewSession } = require('./deep-links')
const { discover } = require('./discovery')
const { folder } = require('./folder')
const { notify } = require('./notifications')
const { menu } = require('./menu')
const { createTray } = require('./tray')
const { updates } = require('./updater')
const { catalogs, translator, dateTime } = require('../shared/i18n')

const { systemLanguage, acceptLanguage, syncHeaders, themePayload } = require('./sync')
const { applyNative, canvas, preference, themeCookie, cookieTheme, profileTheme } = require('../shared/theme')
const { authentication, parseAuthCallback } = require('./auth')
const { loginPath, createRequest, discoverCore, ssoManager } = require('./sso')
const { createQrLogin, approvedSession } = require('./qr-login')
const { downloads } = require('./downloads')
const { contextMenu } = require('./context-menu')
const { finder } = require('./find')
const paths = require('./paths')

const { openOrigin } = require('./switcher')
const { switcherView } = require('./switcher-view')
let view, contents, switcher, waiting
const shellURL = pathToFileURL(paths.shell).href
let auth, sso, client, find, initialToken, shared
let win, store, tray, checkUpdates, language, t, pending
// 'opening' until the accounts are read, then the name of a local screen or 'remote' for the workspace.
let mode = 'opening', quitting = false, generation = 0, stableTimer
let addingAccount = false, loginFailed = false, applyingAccount = false
let qrFlow = null
const qr = createQrLogin()
const state = () => store.get()
const origin = () => state().workspace
const local = () => contents.getURL() === shellURL

function focus() {
  if (!win || win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

function active() {
  if (!win || win.isDestroyed() || mode !== 'remote' || state().recovery || !state().configured) return
  if (trusted(contents.getURL(), origin())) return contents
}

// Core sign-in works from the launcher too, but never before the accounts are read, during setup or in recovery.
const ssoOrigin = () => !sso || state().recovery || !state().configured ? null : origin()

/** Runs a request of the person now, or once the accounts are read. Only the last one counts. */
function whenRead(action) {
  focus()
  if (sso) action()
  else waiting = action
}

async function confirm(key, target = origin()) {
  const { response } = await dialog.showMessageBox(win, {
    message: t(key, { host: new URL(target).host }), buttons: [t('allow'), t('cancel')],
    defaultId: 1, cancelId: 1
  })
  return response === 0
}

function syncWindow() {
  win.setTitle(t('title', { screen: t(mode === 'remote' ? 'online' : mode) }))
  find.refresh()
  switcher?.render()
  if ((mode !== 'remote' && local()) || active()) {
    contents.send('locale', language)
    contents.send('theme', themePayload(nativeTheme, state().theme_preference))
  }
}

function paint() {
  applyNative(nativeTheme, state().theme_preference)
  const color = canvas(nativeTheme.shouldUseDarkColors)
  if (win && !win.isDestroyed()) {
    win.setBackgroundColor(color)
    view.setBackgroundColor(color)
  }
  return color
}

function setTheme(value) {
  store.save({ theme: value, theme_preference: value })
  refresh()
}

/** Gives the web client this choice, so the next page starts with it and its theme control agrees. */
function shareTheme() {
  const source = ssoOrigin()
  if (source) client.cookies.set(themeCookie(source, state().theme_preference)).catch(() => {})
}

async function workspaceTheme(value) {
  if (!client || !sso || !state().configured || state().recovery) return null
  const source = origin()
  let token = null
  try { token = await sso.token() } catch { token = null }
  const remote = await profileTheme((url, options) => client.fetch(url, options), source, token, value)
  return source === origin() ? remote : null
}

function updateMenu() {
  if (t) menu({ Menu: electron.Menu, t, actions, state: state(), sso: sso?.enabled(), multiple: switcher?.multiple() })
}

function refresh() {
  const data = state()
  language = systemLanguage(app, data.language)
  t = translator(language)
  paint()
  syncWindow()
  updateMenu()
  tray(t, data, mode === 'remote' ? 'online' : mode === 'offline' || mode === 'opening' ? mode :
    data.recovery ? 'safe' : 'local')
}

/** Shows the outline of the workspace while the accounts are read. A slow disk must not hold them back for long. */
function showOutline() {
  refresh()
  return Promise.race([
    contents.loadURL(shellURL).catch(() => {}), new Promise(resolve => setTimeout(resolve, 1000))
  ]).then(() => new Promise(resolve => setImmediate(resolve))) // The outline still asks for its language.
}

/** Runs background checks once the workspace page has loaded, or after ten seconds, so they never compete with it. */
function afterLoad(run) {
  const timer = setTimeout(start, 10000).unref()
  const check = () => { if (active()) start() }
  function start() {
    clearTimeout(timer)
    contents.off('did-finish-load', check)
    if (!quitting) run()
  }
  contents.on('did-finish-load', check)
}

function showShell(next) {
  auth.cancel()
  initialToken = null
  generation++
  mode = state().recovery ? 'safe' : next
  refresh()
  focus()
  contents.focus()
  contents.loadURL(shellURL).catch(() => {})
}

function sessionFromAccount(account) {
  if (!account?.tokens?.accessToken || !account.coreUrl) return null
  return {
    workspace: account.baseUrl, issuer: account.coreUrl,
    clientId: account.clientId || state().ssoClientId,
    tokenUrl: account.tokenUrl || account.coreUrl + '/token',
    logoutUrl: account.logoutUrl || account.coreUrl + '/logout',
    sub: account.sub || account.email, email: account.email,
    displayName: account.displayName, avatarUrl: account.avatarUrl,
    access: account.tokens.accessToken, refresh: account.tokens.refreshToken,
    idToken: account.tokens.idToken, expires: account.tokens.expiresAt || 0
  }
}

function newerTokens(active) {
  try {
    shared.load()
    const account = shared.snapshot().accounts.find(item => item.baseUrl === active.workspace &&
      item.coreUrl === active.issuer && (item.sub === active.sub || (!!active.email && item.email === active.email)))
    if (!account) return null
    const next = sessionFromAccount(account)
    if (!next?.refresh || next.refresh === active.refresh || !(next.expires > active.expires)) return undefined
    const { access, refresh, idToken, expires, clientId } = next
    return { access, refresh, idToken, expires, clientId }
  } catch { return undefined }
}

function persistAccount(session, makeActive = true) {
  if (!session || !shared) return
  shared.upsert({
    baseUrl: session.workspace, coreUrl: session.issuer, email: session.email || session.sub,
    displayName: session.displayName || session.email || session.sub, avatarUrl: session.avatarUrl,
    sub: session.sub, clientId: session.clientId, tokenUrl: session.tokenUrl, logoutUrl: session.logoutUrl,
    tokens: {
      accessToken: session.access, refreshToken: session.refresh, idToken: session.idToken,
      expiresAt: session.expires
    }
  }, makeActive)
}

async function applyAccount(account, route = '/') {
  if (!account?.baseUrl || state().recovery) return false
  applyingAccount = true
  addingAccount = false
  try {
    if (account.baseUrl !== origin() || !state().configured) store.connect(account.baseUrl)
    const session = sessionFromAccount(account)
    if (session) sso.restore(session)
    else sso.forget()
    shared.setActive(account.id)
    // At the start the switcher waits for the page, like the other background checks.
    switcher?.authenticate(undefined, mode !== 'opening')
    visit(route)
    return true
  } finally { applyingAccount = false }
}

async function restoreSharedAccount() {
  if (!shared || state().recovery || addingAccount) return false
  shared.load()
  const account = shared.active()
  if (!account) {
    if (sso?.snapshot() || (shared.exists() && state().configured)) {
      sso?.forget()
      switcher?.clear()
      store.save({ configured: false })
      showShell('first')
    }
    return false
  }
  const current = sso.snapshot()
  const sameAccount = state().configured && account.baseUrl === origin() &&
    (current?.sub === (account.sub || account.email) || current?.email === account.email)
  if (sameAccount) {
    const session = sessionFromAccount(account)
    if (session && current?.access !== account.tokens?.accessToken) sso.restore(session)
    if (mode === 'remote' || mode === 'settings' || mode === 'launcher') return true
  }
  return applyAccount(account, pending || '/')
}

function visit(route) {
  pending = route
  focus()
  if (!sso) {
    waiting = null
    return
  }
  if (!state().configured || state().recovery) return showShell('first')
  if (sendHelp(active(), route)) {
    pending = null
    return
  }
  const revision = ++generation
  mode = 'remote'
  shareTheme()
  refresh()
  contents.focus()
  contents.loadURL(origin() + route).then(() => {
    if (generation === revision) pending = null
  }).catch(error => {
    if (generation === revision && error.code !== 'ERR_ABORTED') showShell('offline')
  })
}

function ssoMessage(key) {
  focus()
  dialog.showMessageBox(win, { type: 'warning', message: t(key), buttons: [t('ok')] }).catch(() => {})
}

/** Signs in through the system browser, whose Core session all Blasto apps share, or else in this window. */
async function signIn(transport) {
  const source = ssoOrigin()
  const started = await sso.signIn(transport)
  if (started !== false || source !== ssoOrigin()) return !!started
  if (!sso.enabled()) {
    ssoMessage('ssoFailed')
    return false
  }
  sso.forget()
  visit(loginPath)
  return true
}

async function signOut() {
  const source = ssoOrigin()
  const current = shared?.active()
  if (current) shared.remove(current.id)
  if (!source) {
    const next = shared?.active()
    if (next) return applyAccount(next)
    store.save({ configured: false })
    return showShell('first')
  }
  switcher.clear()
  // The first call drops the token at once, so the second ends a session made in this window.
  const results = await Promise.all([sso.signOut(), client.fetch(source + '/api/auth/logout', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    redirect: 'error', credentials: 'include', signal: AbortSignal.timeout(10000)
  }).then(response => response.ok, () => false)])
  const next = shared?.active()
  if (next) await applyAccount(next)
  else {
    store.save({ configured: false })
    showShell('first')
  }
  if (results.includes(false)) ssoMessage('ssoSignOutFailed')
}

async function signOutAll() {
  const source = ssoOrigin()
  shared?.clear()
  addingAccount = false
  if (source) {
    switcher.clear()
    await Promise.all([sso.signOut(), client.fetch(source + '/api/auth/logout', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
      redirect: 'error', credentials: 'include', signal: AbortSignal.timeout(10000)
    }).then(response => response.ok, () => false)])
  } else sso.forget()
  store.save({ configured: false })
  showShell('first')
}

function addAccount() {
  addingAccount = true
  loginFailed = false
  showShell('first')
  return true
}

async function bindWorkspace(target) {
  focus()
  if (state().recovery || switcher.suspended()) return
  if (state().configured && target === origin()) {
    if (!active() && mode !== 'remote') visit('/')
    return
  }
  const ticket = generation
  if (!await confirm('confirmWorkspace', target) || ticket !== generation || switcher.suspended()) return
  const result = await discover(target)
  if (ticket !== generation || switcher.suspended()) return
  if (!result.online) return ssoMessage('failed')
  connect(target, '/')
}

function connect(target, route) {
  initialToken = null
  auth.cancel()
  if (target !== origin()) sso.forget()
  store.connect(target)
  switcher.authenticate()
  visit(route)
}

function receive(url) {
  const target = openOrigin(url)
  if (target) {
    whenRead(() => bindWorkspace(target).catch(() => ssoMessage('failed')))
    return
  }
  const data = parseAuthCallback(url)
  if (data) {
    if (sso?.receive(data)) return
    if (!sso && data.token && !data.state) initialToken = data
    else if (active()) auth.receive(data)
    return
  }
  const route = deepLink(url)
  if (route) visit(route)
}

const actions = {
  open: focus, quit: () => app.quit(), update: () => checkUpdates(true),
  ...Object.fromEntries(Object.entries({ ...views, ...helpRoutes }).map(([key, route]) => [key, () => visit(route)])),
  newSession: () => sendNewSession(active()) ? focus() : visit(newSession),
  find: () => find.open(),
  reload: () => contents.reload(),
  forceReload: () => contents.reloadIgnoringCache(),
  back: () => { if (active()) contents.navigationHistory.goBack() },
  forward: () => { if (active()) contents.navigationHistory.goForward() },
  switcher_shortcut_hint: () => switcher.jump(),
  launcher: () => whenRead(() => showShell(state().configured ? 'launcher' : 'first')),
  settings: () => whenRead(() => showShell('settings')),
  ssoSignIn: () => signIn(), ssoSignOut: () => signOut(),
  language: language => {
    store.save({ language })
    refresh()
  },
  theme: value => {
    setTheme(value)
    shareTheme()
    workspaceTheme(preference(value)).catch(() => {})
  }
}

function bridges() {
  function handle(channel, shellOnly, callback) {
    ipcMain.handle(channel, (event, ...args) => {
      const frame = event.senderFrame
      if (event.sender !== contents || !frame || frame !== contents.mainFrame ||
          !trusted(frame.url, origin(), shellURL) || shellOnly !== (frame.url === shellURL) ||
          (!sso && channel !== 'state') ||
          (!shellOnly && (state().recovery || !state().configured || mode !== 'remote'))) {
        throw new Error('Unauthorized')
      }
      if (args.length !== callback.length) throw new Error('Invalid arguments')
      return callback(...args)
    })
  }
  handle('entitlement-revision', false, value => {
    if (Number.isSafeInteger(value) && value >= 0) switcher.revision(value)
  })
  handle('oauth', false, (provider, transport) =>
    provider === 'core' ? signIn(transport) : auth.start(provider, transport))
  handle('auth-ready', false, () => auth.listen(contents.mainFrame))
  handle('folder', false, () => folder(dialog, win, t('folder')))
  handle('notify', false, (body, link) => {
    const source = origin()
    return notify(Notification, t, body, link, route => {
      if (source === origin()) visit(route)
    }, dateTime(language, Date.now()))
  })
  function model() {
    const { workspace, theme, theme_preference, language: preference, recentWorkspaces, projects, lastBlastoUrl } = state()
    return { workspace, lastBlastoUrl, theme, theme_preference, preference, recentWorkspaces, projects, mode, language,
      messages: catalogs[language], addingAccount, retry: loginFailed, accounts: shared?.publicState() }
  }
  handle('state', true, model)
  handle('preference', true, async (key, value) => {
    if ((key === 'theme' || key === 'theme_preference') && ['system', 'light', 'dark'].includes(value)) {
      setTheme(value)
      shareTheme()
      const remote = await workspaceTheme(value)
      return { ...model(), synced: remote === null ? undefined : remote === value }
    }
    if (key === 'language' && ['auto', 'en', 'es'].includes(value)) store.save({ language: value })
    refresh()
    return model()
  })
  handle('reset', true, () => {
    if (!state().recovery) return
    sso.forget()
    switcher.clear()
    store.reset()
    pending = null
    showShell('first')
  })
  handle('launch', true, (kind, id) => {
    const route = resource(kind, id)
    if (!route || state().recovery) return false
    visit(route)
    return true
  })
  handle('probe', true, async (input, bind) => {
    const target = normalizeBlastoUrl(input)
    if (!target || typeof bind !== 'boolean' || state().recovery) return t('invalid')
    store.remember(target)
    const revision = ++generation
    const result = await discover(target, fetch, { 'Accept-Language': acceptLanguage(language) })
    if (generation !== revision || !local()) return ''
    if (!result.online) {
      loginFailed = true
      return t('failed')
    }
    if (bind) {
      const route = state().configured && target !== origin() ? '/' : pending || '/'
      addingAccount = false
      loginFailed = false
      connect(target, route)
      return ''
    }
    loginFailed = false
    return t('health', { time: dateTime(language, Date.now()) })
  })
  handle('sign-in', true, async input => {
    const target = normalizeBlastoUrl(input)
    if (!target || state().recovery) {
      loginFailed = true
      return t('invalid')
    }
    store.remember(target)
    const revision = ++generation
    const result = await discover(target, fetch, { 'Accept-Language': acceptLanguage(language) })
    if (generation !== revision || !local()) return ''
    if (!result.online) {
      loginFailed = true
      return t('failed')
    }
    addingAccount = false
    connect(target, pending || '/')
    const started = await signIn()
    if (!started) {
      loginFailed = true
      return t('ssoFailed')
    }
    loginFailed = false
    return true
  })
  handle('qr-start', true, async input => {
    const target = normalizeBlastoUrl(input)
    if (!target || state().recovery) {
      loginFailed = true
      return t('invalid')
    }
    store.remember(target)
    const revision = ++generation
    const result = await discover(target, fetch, { 'Accept-Language': acceptLanguage(language) })
    if (generation !== revision || !local()) return ''
    if (!result.online) {
      loginFailed = true
      return t('failed')
    }
    try {
      const settings = store.coreFor(target)
      const core = await discoverCore(target, createRequest(electron.net), settings.coreOrigin)
      if (!core) throw new Error('Core unavailable')
      const created = await qr.create(core.issuer, 'approve')
      qrFlow = { ...created, workspace: target, clientId: settings.ssoClientId, core }
      loginFailed = false
      return { svg: created.svg, expiresAt: created.expiresAt, payload: created.payload }
    } catch {
      qrFlow = null
      loginFailed = true
      return t('ssoFailed')
    }
  })
  handle('qr-poll', true, async () => {
    if (!qrFlow) return t('ssoFailed')
    if (Date.now() >= qrFlow.expiresAt) {
      qrFlow = null
      return 'expired'
    }
    try {
      const data = await qr.status(qrFlow.coreUrl, qrFlow.challengeId, qrFlow.pollToken, qrFlow.clientId)
      if (data.status === 'pending' || data.status === 'created') return 'pending'
      if (data.status === 'expired' || data.status === 'denied') {
        qrFlow = null
        return data.status
      }
      const session = approvedSession(data, {
        workspace: qrFlow.workspace, coreUrl: qrFlow.coreUrl, clientId: qrFlow.clientId
      })
      if (!session) {
        if (data.status !== 'approved') return 'pending'
        // Core hands out the session once and sends no tokens to someone who may not use Vibe.
        qrFlow = null
        loginFailed = true
        return t('ssoFailed')
      }
      session.tokenUrl = qrFlow.core.tokenUrl
      session.logoutUrl = qrFlow.core.logoutUrl
      const workspace = qrFlow.workspace
      addingAccount = false
      connect(workspace, '/')
      if (!sso.restore(session)) {
        qrFlow = null
        loginFailed = true
        return t('ssoFailed')
      }
      qrFlow = null
      loginFailed = false
      switcher.authenticate()
      visit('/')
      return true
    } catch {
      return 'pending'
    }
  })
  handle('qr-cancel', true, () => {
    qrFlow = null
    return true
  })
  handle('password-login', true, async (input, username, password) => {
    const target = normalizeBlastoUrl(input)
    if (!target || typeof username !== 'string' || typeof password !== 'string' ||
        !username.trim() || !password || username.length > 320 || password.length > 1024 || state().recovery) {
      loginFailed = true
      return t('invalid')
    }
    store.remember(target)
    const revision = ++generation
    const result = await discover(target, fetch, { 'Accept-Language': acceptLanguage(language) })
    if (generation !== revision || !local()) return ''
    if (!result.online) {
      loginFailed = true
      return t('failed')
    }
    try {
      const response = await client.fetch(target + '/api/auth/login', {
        method: 'POST', redirect: 'error', credentials: 'include', cache: 'no-store',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ username: username.trim(), email: username.trim(), password }),
        signal: AbortSignal.timeout(10000)
      })
      if (!response.ok) {
        loginFailed = true
        return t('passwordFailed')
      }
      addingAccount = false
      loginFailed = false
      connect(target, '/')
      return true
    } catch {
      loginFailed = true
      return t('passwordFailed')
    }
  })
}

function markStartup() {
  clearTimeout(stableTimer)
  store.save(startup(state(), Date.now()))
  stableTimer = setTimeout(() => store.save({ started: null, crashes: [] }), 30000)
}

/** Reads the shared accounts and the encrypted session, which can wait for the system keychain. */
function readAccounts() {
  shared = createSharedAccounts()
  const vault = createVault(path.join(app.getPath('userData'), 'core-session'), electron.safeStorage)
  sso = ssoManager({
    origin: ssoOrigin, settings: state, language: () => language, theme: () => state().theme_preference,
    request: createRequest(electron.net),
    open: url => shell.openExternal(url), changed: refresh,
    newer: newerTokens,
    keep(next, spent) { try { shared.renew(spent, next) } catch {} },
    vault: {
      read: () => vault.read(),
      save(value, { renewed = false } = {}) {
        vault.save(value)
        // Renewing in the background must not undo an account switch made in another app.
        if (value) persistAccount(value, !renewed)
        switcher?.render()
      }
    },
    ended: () => switcher?.clear(),
    done(ok) {
      if (ok) { switcher.authenticate(); visit('/') }
      else {
        loginFailed = true
        ssoMessage('ssoFailed')
      }
    }
  })
  const vaultSession = vault.read()
  if (vaultSession && !shared.snapshot().accounts.length) {
    if (shared.exists()) sso.forget()
    else persistAccount(vaultSession)
  }
  syncHeaders(client, origin, () => language, sso.token, (details, value) => switcher?.observe(details, value))
}

async function start() {
  store = createStore(path.join(app.getPath('userData'), 'settings.json'))
  markStartup()
  app.setAppUserModelId('dev.blasto.vibe.desktop')
  if (app.isPackaged) app.setAsDefaultProtocolClient('blasto-vibe')
  session.defaultSession.setPermissionRequestHandler((_, __, callback) => callback(false))
  session.defaultSession.setPermissionCheckHandler(() => false)
  const partition = 'persist:blasto-vibe'
  const persistent = client = session.fromPartition(partition)
  // Connect while the outline loads and the accounts are read. No request is sent yet.
  if (state().configured && !state().recovery) client.preconnect({ url: origin() })
  persistent.setPermissionCheckHandler((contents, permission, source, details) =>
    !!contents && contents === active() && (copies(permission, source, origin(), details) ||
    permission === 'media' && source === origin() && details.mediaType === 'audio'))
  persistent.setPermissionRequestHandler((contents, permission, reply, details) => {
    if (contents && contents === active() && copies(permission, details.requestingUrl, origin(), details)) return reply(true)
    if (!contents || contents !== active() || permission !== 'media' || !details.isMainFrame ||
        !trusted(details.requestingUrl, origin()) || details.mediaTypes?.length !== 1 ||
        details.mediaTypes[0] !== 'audio') return reply(false)
    const frame = contents.mainFrame
    confirm('microphone').then(ok => reply(ok && contents === active() && frame === contents.mainFrame),
      () => reply(false))
  })
  downloads(persistent, electron, contents => !!contents && contents === active(), () => language)
  const bounds = state().bounds
  const restored = bounds && screen.getAllDisplays().some(({ workArea: a }) =>
    bounds.x >= a.x && bounds.y >= a.y && bounds.x < a.x + a.width - 80 && bounds.y < a.y + a.height - 40)
  const { width, height, x, y } = restored ? bounds : { width: 1180, height: 800 }
  const backgroundColor = paint()
  win = new BrowserWindow({
    width, height, x, y, minWidth: 720, minHeight: 540, icon: paths.asset('icon-256.png'),
    backgroundColor,
    webPreferences: preferences
  })
  view = new electron.WebContentsView({ webPreferences: {
    ...preferences, partition, preload: paths.preload,
    additionalArguments: ['--blasto-theme=' + state().theme_preference]
  } })
  view.setBackgroundColor(backgroundColor)
  contents = view.webContents
  switcher = switcherView(electron, win, view, persistent, ssoOrigin, () => ({
    language, messages: catalogs[language], dark: nativeTheme.shouldUseDarkColors,
    preference: state().theme_preference
  }), updateMenu, () => sso.signOut(), {
    state: () => shared?.publicState(),
    switchTo: async id => {
      const account = shared.setActive(id)
      return account ? applyAccount(account) : false
    },
    add: addAccount,
    signOut: async () => { await signOut(); return true },
    signOutAll: async () => { await signOutAll(); return true },
    link: async () => {
      try {
        const core = await sso.find()
        const token = await sso.token()
        if (!core || !token) return false
        const created = await qr.create(core.issuer, 'link', token)
        return { svg: created.svg, expiresAt: created.expiresAt, payload: created.payload }
      } catch { return false }
    }
  })
  find = finder(electron, win, () => catalogs[language], contents, () => canvas(nativeTheme.shouldUseDarkColors))
  auth = authentication({ origin, active, language: () => language, theme: () => state().theme_preference, confirm, focus,
    open: url => shell.openExternal(url) })
  win.on('page-title-updated', event => event.preventDefault())
  contents.on('did-start-navigation', (event, details, inPlace, main) => {
    const frame = details?.url ? details : event
    if ((frame.isMainFrame ?? main) && !(frame.isSameDocument ?? inPlace)) {
      auth.listen(null)
      // The web app opens this page after its own sign-out, so end the desktop session with it.
      if (sso?.allows(frame.url) && new URL(frame.url).pathname === '/logout') {
        switcher.clear()
        sso.signOut()
      }
    }
  })
  contents.on('did-finish-load', () => {
    syncWindow()
    if (active()) {
      sso.find().catch(() => {})
      switcher.refresh()
      workspaceTheme().then(remote => {
        if (remote && remote !== state().theme_preference) {
          setTheme(remote)
          shareTheme()
        }
      }).catch(() => {})
    }
    if (initialToken && active()) {
      auth.receive(initialToken)
      initialToken = null
    }
  })
  contents.on('context-menu', (_, params) => {
    if (!local() && !active()) return
    electron.Menu.buildFromTemplate(contextMenu(t, contents, params, electron.clipboard)).popup({ window: win })
  })
  nativeTheme.on('updated', () => {
    paint()
    switcher.render()
    if (!win.isDestroyed() && (local() || active())) {
      contents.send('theme', themePayload(nativeTheme, state().theme_preference))
    }
  })
  guard(contents, origin, shellURL, url => shell.openExternal(url), receive, url => {
    if (!active()) return false
    if (trusted(url, origin()) && new URL(url).pathname === loginPath) {
      signIn()
      return true
    }
    for (const provider of ['github', 'cloudflare']) {
      if (url === origin() + '/api/auth/' + provider) {
        auth.start(provider)
        return true
      }
    }
    return false
  }, url => !!sso?.allows(url))
  bridges()
  client.cookies.on('changed', (_, cookie, cause, removed) => {
    const value = removed ? null : cookieTheme(cookie, ssoOrigin())
    if (value && value !== state().theme_preference) setTheme(value)
  })
  tray = createTray(electron, paths.asset('tray-icon.png'), actions)
  const { autoUpdater } = require('electron-updater')
  autoUpdater.on('before-quit-for-update', () => { quitting = true })
  checkUpdates = updates(autoUpdater, dialog, key => t(key),
    () => app.isPackaged && !state().recovery && (process.platform !== 'linux' || !!process.env.APPIMAGE),
    () => t('checked', { time: dateTime(language, Date.now()) }))
  win.on('close', event => {
    store.save({ bounds: win.getNormalBounds() })
    if (!quitting) { event.preventDefault(); win.hide() }
  })
  win.on('focus', () => { restoreSharedAccount().catch(() => {}) })
  app.on('before-quit', () => {
    quitting = true
    auth.cancel()
    sso?.cancel()
    clearTimeout(stableTimer)
    store.save({ started: null, crashes: [] })
  })
  function remember(_, url) {
    if (mode !== 'remote' || !trusted(url, origin(), shellURL)) return
    const id = new URL(url).searchParams.get('project')
    if (typeof id === 'string' && /^[\w-]{1,128}$/.test(id) && state().projects[0] !== id) {
      store.save({ projects: [id, ...state().projects] })
    }
  }
  contents.on('did-navigate', remember)
  contents.on('did-navigate', (_, url) => {
    const history = contents.navigationHistory
    if (url === shellURL || history.getAllEntries().some(entry => !trusted(entry.url, origin()))) history.clear()
  })
  contents.on('did-navigate-in-page', (event, url, main) => { if (main) remember(event, url) })
  contents.on('did-fail-load', (_, code, message, url, main) => {
    if (main && code !== -3 && mode === 'remote' &&
        (trusted(url, origin(), shellURL) || sso.allows(url))) showShell('offline')
  })
  contents.on('render-process-gone', (_, details) => {
    if (quitting || details.reason === 'clean-exit') return
    markStartup()
    showShell('offline')
  })
  if (!state().recovery) await showOutline()
  if (quitting) return
  readAccounts()
  shared.watch(() => { restoreSharedAccount().then(() => switcher?.render()).catch(() => {}) })
  if (!state().recovery) afterLoad(() => {
    // The page refreshes the switcher when it loads, so this only helps when it did not.
    switcher.refresh(true)
    checkUpdates()
  })
  if (state().recovery) showShell('first')
  else if (shared.active() || shared.exists()) restoreSharedAccount().catch(() => showShell('first'))
  else if (state().configured) visit(pending || '/')
  // An accounts file without an account that Vibe can use leads to sign-in too.
  if (mode === 'opening') showShell('first')
  waiting?.()
}

if (!app.requestSingleInstanceLock()) app.quit()
else {
  register(app, receive, focus)
  app.on('activate', focus)
  app.whenReady().then(start).catch(error => {
    console.error(error)
    app.exit(1)
  })
}
