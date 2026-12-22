const electron = require('electron')
const { app, BrowserWindow, ipcMain, nativeTheme, dialog, Notification, session, shell, screen } = electron
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { preferences, workspace, trusted, guard } = require('./security')
const { createStore, startup } = require('./store')
const { register, resource, deepLink } = require('./deep-links')
const { discover } = require('./discovery')
const { folder } = require('./folder')
const { notify } = require('./notifications')
const { menu } = require('./menu')
const { createTray } = require('./tray')
const { updates } = require('./updater')
const { catalogs, negotiate, translator, dateTime } = require('../shared/i18n')

const shellURL = pathToFileURL(path.join(__dirname, '../renderer/shell.html')).href
const asset = name => path.join(__dirname, '../../assets', name)
let win, store, tray, checkUpdates, language, t, pending
let mode = 'first', quitting = false, generation = 0, stableTimer
const state = () => store.get()
const origin = () => state().workspace
const local = () => win.webContents.getURL() === shellURL

function focus() {
  if (!win || win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

function refresh() {
  const data = state()
  language = negotiate(data.language, app.getPreferredSystemLanguages())
  t = translator(language)
  nativeTheme.themeSource = data.theme
  menu({ Menu: electron.Menu, t, actions, state: data })
  tray(t, data, mode === 'remote' ? 'online' : mode === 'offline' ? 'offline' : data.recovery ? 'safe' : 'local')
}

function showShell(next) {
  generation++
  mode = state().recovery ? 'safe' : next
  refresh()
  focus()
  win.loadURL(shellURL).catch(() => {})
}

function visit(route) {
  pending = route
  if (!win) return
  focus()
  if (!state().configured || state().recovery) return showShell('first')
  const revision = ++generation
  mode = 'remote'
  refresh()
  win.loadURL(origin() + route).then(() => {
    if (generation === revision) pending = null
  }).catch(error => {
    if (generation === revision && error.code !== 'ERR_ABORTED') showShell('offline')
  })
}

function receive(url) {
  const route = deepLink(url)
  if (route) visit(route)
}

const actions = {
  open: focus, quit: () => app.quit(), update: () => checkUpdates(true),
  ideas: () => visit('/ideas'),
  launcher: () => showShell(state().configured ? 'launcher' : 'first'),
  settings: () => showShell('settings'),
  language: language => {
    store.save({ language })
    refresh()
    if (local()) win.reload()
  }
}

function bridges() {
  function handle(channel, shellOnly, callback) {
    ipcMain.handle(channel, (event, ...args) => {
      const frame = event.senderFrame
      if (event.sender !== win.webContents || !frame || frame !== win.webContents.mainFrame ||
          !trusted(frame.url, origin(), shellURL) || shellOnly !== (frame.url === shellURL) ||
          (!shellOnly && (state().recovery || !state().configured || mode !== 'remote'))) {
        throw new Error('Unauthorized')
      }
      return callback(...args)
    })
  }
  handle('folder', false, () => folder(dialog, win, t('folder')))
  handle('notify', false, (body, link) => {
    const source = origin()
    return notify(Notification, t, body, link, route => {
      if (source === origin()) visit(route)
    })
  })
  function model() {
    const { workspace, theme, language: preference, recentWorkspaces, projects } = state()
    return { workspace, theme, preference, recentWorkspaces, projects, mode, language, messages: catalogs[language] }
  }
  handle('state', true, model)
  handle('preference', true, (key, value) => {
    if (['theme', 'language'].includes(key) && typeof value === 'string') store.save({ [key]: value })
    refresh()
    return model()
  })
  handle('reset', true, () => {
    if (!state().recovery) return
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
  handle('probe', true, async (input, connect) => {
    const target = workspace(input)
    if (!target || state().recovery) return t('invalid')
    const revision = ++generation
    const result = await discover(target)
    if (generation !== revision || !local()) return ''
    if (!result.online) return t('failed')
    if (connect === true) {
      const route = state().configured && target !== origin() ? '/' : pending || '/'
      store.connect(target)
      visit(route)
      return ''
    }
    return t('health', { count: result.supported.length, time: dateTime(language, Date.now()) })
  })
}

function markStartup() {
  clearTimeout(stableTimer)
  store.save(startup(state(), Date.now()))
  stableTimer = setTimeout(() => store.save({ started: null, crashes: [] }), 30000)
}

function start() {
  store = createStore(path.join(app.getPath('userData'), 'settings.json'))
  markStartup()
  app.setAppUserModelId('dev.blasto.vibe.desktop')
  if (app.isPackaged) app.setAsDefaultProtocolClient('blasto-vibe')
  session.defaultSession.setPermissionRequestHandler((_, __, callback) => callback(false))
  session.defaultSession.setPermissionCheckHandler(() => false)
  const bounds = state().bounds
  const restored = bounds && screen.getAllDisplays().some(({ workArea: a }) =>
    bounds.x >= a.x && bounds.y >= a.y && bounds.x < a.x + a.width - 80 && bounds.y < a.y + a.height - 40)
  const { width, height, x, y } = restored ? bounds : { width: 1180, height: 800 }
  win = new BrowserWindow({
    width, height, x, y, minWidth: 720, minHeight: 540, icon: asset('icon-256.png'),
    backgroundColor: '#f7f6f2',
    webPreferences: { ...preferences, preload: path.join(__dirname, '../preload/index.js') }
  })
  const contents = win.webContents
  guard(contents, origin, shellURL, url => shell.openExternal(url), receive)
  bridges()
  tray = createTray(electron, asset('tray-icon.png'), actions)
  const { autoUpdater } = require('electron-updater')
  autoUpdater.on('before-quit-for-update', () => { quitting = true })
  checkUpdates = updates(autoUpdater, dialog, key => t(key),
    () => app.isPackaged && !state().recovery && (process.platform !== 'linux' || !!process.env.APPIMAGE))
  win.on('close', event => {
    store.save({ bounds: win.getNormalBounds() })
    if (!quitting) { event.preventDefault(); win.hide() }
  })
  app.on('before-quit', () => {
    quitting = true
    clearTimeout(stableTimer)
    store.save({ started: null, crashes: [] })
  })
  function remember(_, url) {
    if (mode !== 'remote' || !trusted(url, origin(), shellURL)) return
    const id = /^\/projects\/([\w-]{1,128})\/?$/.exec(new URL(url).pathname)?.[1]
    if (id && state().projects[0] !== id) store.save({ projects: [id, ...state().projects] })
  }
  contents.on('did-navigate', remember)
  contents.on('did-navigate', (_, url) => {
    if (url === shellURL) contents.navigationHistory.clear()
  })
  contents.on('did-navigate-in-page', remember)
  contents.on('did-fail-load', (_, code, message, url, main) => {
    if (main && code !== -3 && mode === 'remote' && trusted(url, origin(), shellURL)) showShell('offline')
  })
  contents.on('render-process-gone', (_, details) => {
    if (quitting || details.reason === 'clean-exit') return
    markStartup()
    showShell('offline')
  })
  if (state().configured && !state().recovery) visit(pending || '/')
  else showShell('first')
  if (!state().recovery) checkUpdates()
}

if (!app.requestSingleInstanceLock()) app.quit()
else {
  register(app, receive, focus)
  app.on('activate', focus)
  app.whenReady().then(start)
}
