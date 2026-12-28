const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const Module = require('node:module')
const { EventEmitter } = require('node:events')
const { pathToFileURL } = require('node:url')
const { runInNewContext } = require('node:vm')
const { catalogs } = require('../src/shared/i18n')
const ORIGIN = 'https://team.example'
const paths = require('../src/main/paths')
const read = file => fs.readFileSync(file, 'utf8')
const noop = () => {}
const settle = () => new Promise(resolve => setImmediate(resolve))

/** Runs the real shell script against a small DOM. */
async function openShell(data, bridge = {}) {
  const make = () => ({
    dataset: {}, children: [], textContent: '', value: '', append(...items) { this.children.push(...items) },
    replaceChildren(...items) { this.children = items }, setAttribute(key, value) { this[key] = value },
    querySelectorAll: () => themes, focus() { document.focused = this }, hidden: false
  })
  const themes = ['system', 'light', 'dark'].map(themeValue => Object.assign(make(), { dataset: { themeValue } }))
  const nodes = {}
  const document = {
    documentElement: make(), body: make(), createElement: make, querySelectorAll: () => [],
    getElementById: id => nodes[id] ??= make()
  }
  let changed
  const model = { workspace: '', lastBlastoUrl: '', theme: 'system', theme_preference: 'system', preference: 'auto',
    recentWorkspaces: [], projects: [], language: 'en', messages: catalogs.en, ...data }
  const blastoDesktop = { state: async () => model, onLocaleChanged: callback => { changed = callback }, ...bridge }
  runInNewContext(read('src/renderer/shell.js'), { document, window: { blastoDesktop } })
  await settle()
  return { nodes, document, themes, model, changed: async () => { changed(); await settle() } }
}

test('every shell view shows a title, one short status and only its own controls', async () => {
  for (const [language, messages] of Object.entries(catalogs)) {
    for (const [mode, visible, focused] of [
      ['first', ['login'], 'blasto'], ['settings', ['setup'], 'workspace'], ['offline', ['login'], 'blasto'],
      ['launcher', ['launch'], 'identifier'], ['safe', ['safe'], 'reset']
    ]) {
      const { nodes, document } = await openShell({ mode, language, messages })
      assert.equal(document.body.hidden, false)
      assert.equal(document.documentElement.lang, language)
      const heading = mode === 'safe' ? nodes['safe-title'] : mode === 'launcher' ? nodes['launch-title'] :
        mode === 'settings' ? nodes['setup-title'] : nodes.title
      assert.equal(heading.textContent, mode === 'first' ? messages.signInTitle : messages[mode])
      assert.deepEqual(['safe', 'launch', 'setup', 'login'].filter(id => !nodes[id].hidden),
        ['safe', 'launch', 'setup', 'login'].filter(id => visible.includes(id)))
      assert.equal(nodes.status.textContent, mode === 'offline' ? messages.failed : '')
      assert.equal(nodes.retry.hidden, mode !== 'offline')
      assert.equal(document.focused, nodes[focused])
    }
  }
})

test('the outline shows while the app opens and while the workspace loads, in both languages', async () => {
  for (const [language, messages] of Object.entries(catalogs)) {
    const { document, nodes, model, changed } = await openShell({ mode: 'opening', language, messages })
    assert.equal(document.body.hidden, false)
    assert.equal(document.body.dataset.mode, 'opening')
    for (const [mode, shown] of [['remote', 'opening'], ['first', 'first']]) {
      model.mode = mode
      await changed()
      assert.equal(document.body.dataset.mode, shown)
    }
    assert.equal(nodes.title.textContent, messages.signInTitle)
  }
  const html = read('src/renderer/shell.html'), css = read('src/renderer/shell.css')
  assert.match(html, /<body hidden>/)
  assert.match(html, /<div id="outline">\s*<span data-text="opening"><\/span>/)
  assert.match(css, /#outline, \[data-mode="opening"\] :is\(header, main\) \{ display: none \}/)
  assert.match(css, /\[data-mode="opening"\] #outline \{[^}]*display: grid/)
})

test('status survives a theme refresh, and system stays the default appearance', async () => {
  const { nodes, document, themes, model, changed } = await openShell({ mode: 'offline', theme: 'purple', theme_preference: undefined })
  assert.equal(document.documentElement.dataset.theme, 'system')
  assert.deepEqual(themes.map(item => item['aria-checked']), ['true', 'false', 'false'])
  nodes.status.textContent = 'kept'
  await changed()
  assert.equal(nodes.status.textContent, 'kept')
  Object.assign(model, { language: 'es', messages: catalogs.es })
  await changed()
  assert.equal(nodes.status.textContent, catalogs.es.failed)
})

test('connection checks report progress, success and failure', async () => {
  for (const [reply, kind] of [['Server available', 'success'], [catalogs.en.failed, 'danger'], [catalogs.en.invalid, 'danger']]) {
    let release
    const { nodes } = await openShell({ mode: 'first' }, { probe: () => new Promise(resolve => { release = resolve }) })
    nodes.more.onclick()
    nodes.check.onclick()
    assert.equal(nodes.status.textContent, catalogs.en.checking)
    assert.equal(nodes.status.dataset.kind, 'queued')
    assert.ok(nodes.connect.disabled && nodes.check.disabled)
    release(reply)
    await settle()
    assert.equal(nodes.status.textContent, reply)
    assert.equal(nodes.status.dataset.kind, kind)
    assert.ok(!nodes.connect.disabled && !nodes.check.disabled)
  }
})

test('markup stays minimal, labeled and behind its content security policy', () => {
  const shell = read('src/renderer/shell.html')
  for (const id of ['language', 'theme', 'title', 'status', 'reset', 'identifier', 'projects', 'workspace', 'connect', 'check', 'recent', 'blasto', 'more', 'retry', 'signin-core', 'qr-signin', 'qr-panel', 'username', 'password']) {
    assert.ok(shell.includes(`id="${id}"`), id)
  }
  assert.equal(shell.match(/<p\b/g).length, 1)
  for (const id of ['identifier', 'workspace', 'blasto', 'username', 'password']) assert.ok(shell.includes(`<label for="${id}"`), id)
  assert.match(shell, /<form id="password-login" method="post">/)
  assert.match(shell, /name="username"[^>]*autocomplete="username"|autocomplete="username"[^>]*name="username"/)
  assert.match(shell, /name="password"[^>]*autocomplete="current-password"|autocomplete="current-password"[^>]*name="password"/)
  assert.match(shell, /id="password-submit"[^>]*type="submit"|type="submit"[^>]*id="password-submit"/)
  assert.doesNotMatch(shell, /id="username"[^>]*autocomplete="off"|id="password"[^>]*autocomplete="off"/)
  assert.match(shell, /repo-icons\/vibe\.svg/)
  assert.doesNotMatch(shell, /blasto\.dev/)
  for (const name of ['shell', 'switcher', 'find']) {
    const html = read('src/renderer/' + name + '.html')
    assert.match(html, /Content-Security-Policy" content="default-src 'none'/, name)
    assert.doesNotMatch(html, /unsafe|\sstyle=|\son\w+=|https?:\/\//, name)
  }
  assert.doesNotMatch(read('src/renderer/switcher.html'), /<footer|<kbd|<h2/)
})

test('find buttons keep their icons and take localized names', () => {
  const buttons = ['previous', 'next', 'close'].map(id => ({ id, textContent: 'icon', setAttribute(key, value) { this[key] = value } }))
  const input = { setAttribute(key, value) { this[key] = value } }
  let label
  runInNewContext(read('src/preload/find.js'), {
    require: () => ({ ipcRenderer: { on: (_, callback) => { label = callback } } }), window: { addEventListener: noop },
    document: { querySelector: () => input, querySelectorAll: () => buttons }
  })
  label({}, catalogs.es)
  assert.equal(input['aria-label'], catalogs.es.find)
  for (const button of buttons) {
    assert.equal(button['aria-label'], catalogs.es[button.id])
    assert.equal(button.title, catalogs.es[button.id])
    assert.equal(button.textContent, 'icon')
  }
})

test('main serves every bridge channel, renders the shell and connects a workspace', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vibe-main-'))
  process.env.BLASTO_SHARED_ACCOUNTS_PATH = path.join(dir, 'shared-accounts.json')
  const handlers = {}, loaded = [], views = [], cookies = []
  // Unlisted Electron members accept any call and do nothing.
  const loose = target => new Proxy(target, { get: (object, key) => key in object || typeof key === 'symbol' ? object[key] : noop })
  const emitter = members => loose(Object.assign(new EventEmitter(), members))
  const contents = () => emitter({
    mainFrame: { url: '' }, navigationHistory: { clear: noop, getAllEntries: () => [] },
    getURL() { return this.mainFrame.url },
    async loadURL(url) { this.mainFrame.url = url; loaded.push(url) }
  })
  const app = emitter({ requestSingleInstanceLock: () => true, whenReady: async () => {}, getPath: () => dir, getLocale: () => 'en-US' })
  const jar = Object.assign(new EventEmitter(), { set: async cookie => { cookies.push([cookie.url, cookie.name, cookie.value]) } })
  const partition = emitter({ cookies: jar, webRequest: loose({}), fetch: async () => { throw new Error('offline') } })
  const electron = {
    app, ipcMain: { handle(channel, callback) { handlers[channel] = callback } },
    nativeTheme: emitter({ shouldUseDarkColors: false }), powerMonitor: new EventEmitter(), net: {}, safeStorage: loose({}),
    session: { defaultSession: loose({}), fromPartition: () => partition }, screen: {}, shell: loose({}), dialog: loose({}),
    Menu: loose({}), nativeImage: { createFromPath: () => loose({}) }, Tray: function () { return loose({}) },
    BrowserWindow: function () { return emitter({ contentView: loose({}), getContentSize: () => [800, 600], isDestroyed: () => false }) },
    WebContentsView: function () { return views[views.push(loose({ webContents: contents() })) - 1] }
  }
  const load = Module._load, request = global.fetch
  Module._load = (id, ...rest) => id === 'electron' ? electron
    : id === 'electron-updater' ? { autoUpdater: emitter({}) } : load(id, ...rest)
  global.fetch = async () => ({ ok: true, json: async () => ({ ok: true }) })
  t.after(() => {
    app.emit('before-quit')
    Module._load = load
    global.fetch = request
    fs.rmSync(dir, { recursive: true, force: true })
    delete process.env.BLASTO_SHARED_ACCOUNTS_PATH
  })
  require('../src/main/index')
  // The outline comes first, and sign-in once the accounts are read.
  for (let i = 0; i < 3; i++) await settle()

  for (const file of ['index', 'find', 'switcher']) {
    for (const [, channel] of read('src/preload/' + file + '.js').matchAll(/invoke\('([\w-]+)'/g)) {
      assert.equal(typeof handlers[channel], 'function', channel)
    }
  }
  const page = views[0].webContents
  const event = { sender: page, senderFrame: page.mainFrame }
  assert.equal(page.mainFrame.url, pathToFileURL(paths.shell).href)
  const model = await handlers.state(event)
  assert.equal(model.mode, 'first')
  assert.equal(model.theme_preference, 'system')
  assert.equal(model.messages, catalogs.en)
  assert.throws(() => handlers.state({ ...event, senderFrame: { url: page.mainFrame.url } }), /Unauthorized/)
  assert.throws(() => handlers.state(event, 'extra'), /Invalid arguments/)

  assert.equal(await handlers.probe(event, 'http://bad.example', true), catalogs.en.invalid)
  assert.match(await handlers.probe(event, ORIGIN, false), /^Server available · .*\d/)
  assert.equal(page.mainFrame.url, pathToFileURL(paths.shell).href)
  assert.equal(await handlers.probe(event, 'team.example', true), '')
  assert.equal(loaded.at(-1), ORIGIN + '/')
  // The web client starts with the desktop theme, and a choice made on the web comes back.
  assert.deepEqual(cookies.at(-1), [ORIGIN, 'blasto_theme_preference', 'system'])
  const cookie = { name: 'blasto_theme_preference', value: 'dark', domain: 'team.example', hostOnly: true }
  const saved = () => JSON.parse(read(path.join(dir, 'settings.json'))).theme_preference
  jar.emit('changed', {}, { ...cookie, domain: 'other.example' }, 'explicit', false)
  jar.emit('changed', {}, cookie, 'explicit', true)
  assert.equal(saved(), 'system')
  jar.emit('changed', {}, cookie, 'explicit', false)
  assert.equal(saved(), 'dark')
  // The workspace page must not reach shell-only channels.
  assert.throws(() => handlers.state(event), /Unauthorized/)
})
