const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { readFileSync } = require('node:fs')
const { runInNewContext } = require('node:vm')
const { register } = require('../src/main/deep-links')
const { appOrigin, openOrigin, parseSwitcher, probe, handoff, entitlements } = require('../src/main/switcher')
const { catalogs } = require('../src/shared/i18n')
const { menu } = require('../src/main/menu')
const { migrate } = require('../src/main/store')

const origin = 'https://vibe.customer.test'
const vibe = { id: 'vibe', name: 'Blasto Vibe', icon_key: 'vibe', uri_scheme: 'blasto-vibe://', web_url: origin, sso_handoff: true }
const pulse = { ...vibe, id: 'pulse', name: 'Blasto Pulse', icon_key: 'pulse', uri_scheme: 'blasto-pulse://', web_url: 'https://pulse.customer.test:8080/' }
const core = { ...vibe, id: 'core', name: 'Blasto Core', icon_key: 'core', uri_scheme: null, web_url: 'https://core.customer.test' }
const data = (rows = [core, vibe, pulse], revision = 3) => ({
  api_version: '1', switcher: { current_app: 'vibe', revision, entitled_apps: rows }
})
const reply = (status, body) => ({ status, json: async () => body })
const noop = () => {}

test('only the exact switcher v1 shape, brand identities and unique ordered rows are accepted', () => {
  const rows = [pulse, core, vibe]
  assert.deepEqual(parseSwitcher({ ...data(rows), other: true }).entitled_apps, rows)
  // An older workspace still lists Blasto Admin. The other apps have to stay.
  const admin = { ...core, id: 'admin', name: 'Blasto Admin', icon_key: 'admin' }
  assert.deepEqual(parseSwitcher(data([pulse, admin, vibe])).entitled_apps, [pulse, vibe])
  for (const invalid of [null, {}, { ...data(), api_version: 1 }, data([pulse, pulse]),
    data([], -1), data([], 1.25), { ...data(), switcher: { ...data().switcher, current_app: 'bots' } },
    { ...data(), switcher: { ...data().switcher, extra: 1 } }]) assert.equal(parseSwitcher(invalid), null)
  for (const patch of [{ id: 'website' }, { name: 'Free' }, { icon_key: '../pulse' }, { locked: true },
    { uri_scheme: 'file://' }, { web_url: origin + '?token=x' }, { sso_handoff: 0 }]) {
    assert.equal(parseSwitcher(data([{ ...pulse, ...patch }])), null)
  }
})

test('only pure origins, explicit loopback mode and no HTTP Core issuer', t => {
  for (const invalid of [undefined, 'file:///tmp', 'http://server', 'http://[::1]', 'http://127.1',
    'https://example.com', 'https://a.invalid', 'https://placeholder.test', 'https://a..b', 'https://*.test',
    'https://user@server', origin + '/path', origin + '#x', origin + '?', origin + ':65536', origin + '\n']) {
    assert.equal(appOrigin(invalid, true), null, invalid)
  }
  assert.equal(appOrigin('https://[::1]:443/'), 'https://[::1]')
  const before = process.env.BLASTO_LOCAL_MODE
  t.after(() => {
    if (before === undefined) delete process.env.BLASTO_LOCAL_MODE
    else process.env.BLASTO_LOCAL_MODE = before
  })
  process.env.BLASTO_LOCAL_MODE = 'true'
  for (const host of ['http://localhost:8080', 'http://127.0.0.1']) {
    assert.equal(appOrigin(host, false), null)
    assert.equal(openOrigin('blasto-vibe://open?origin=' + encodeURIComponent(host)), host)
    const state = migrate({ workspace: host, coreOrigin: host })
    assert.equal(state.workspace, host)
    assert.equal(state.coreOrigin, null)
  }
})

test('OS events forward only the parsed tenant origin, ignoring outside secrets', () => {
  const base = 'blasto-vibe://open?origin='
  const link = base + encodeURIComponent(origin) + '&token=ignored&secret=ignored'
  const received = [], app = new EventEmitter()
  register(app, url => received.push(openOrigin(url)), noop)
  app.emit('open-url', { preventDefault: noop }, link)
  app.emit('second-instance', {}, ['app', '--flag', link])
  assert.deepEqual(received, [origin, origin])
  for (const invalid of [link + '&origin=x', link + '#fragment', base, base + encodeURIComponent(origin + '?token=x'),
    base + 'javascript:bad', link.replace('open?', 'open/path?'), link.replace('vibe', 'pulse')]) {
    assert.equal(openOrigin(invalid), null)
  }
})

test('authenticated fallback, throttled focus, network cache, revision and session reset', async () => {
  let time = 0, result = reply(200, data())
  const calls = []
  const cache = entitlements(async (url, options) => {
    calls.push(url)
    assert.equal(options.credentials, 'include')
    assert.equal(options.redirect, 'manual')
    if (url.endsWith('/entitlements')) return reply(404)
    if (!result) throw new Error('offline')
    return result
  }, noop, () => time)
  await cache.refresh(origin)
  await cache.refresh(origin, true)
  assert.deepEqual(calls, [origin + '/api/entitlements', origin + '/api/app-switcher'])
  for (result of [null, reply(503)]) {
    time += 30001
    await cache.refresh(origin, true)
    assert.equal(cache.rows().length, 3)
  }
  assert.equal(calls.length, 6)
  result = reply(200, data([vibe], 4))
  await cache.revisionChanged(4)
  assert.deepEqual(cache.rows(), [vibe])
  assert.equal(await cache.launch('pulse', noop, assert.fail), false)
  // The revision is a hash, so a lower value also means a new list. A value already seen asks for nothing.
  result = reply(200, data([core, vibe], 2))
  await cache.revisionChanged(2)
  assert.deepEqual(cache.rows(), [core, vibe])
  const count = calls.length
  await cache.revisionChanged(2)
  assert.equal(calls.length, count)
  // A signal that the list does not confirm refreshes once and never loops.
  await cache.revisionChanged(9)
  const signalled = calls.length
  assert.ok(signalled > count)
  await cache.revisionChanged(9)
  assert.equal(calls.length, signalled)
  assert.deepEqual(cache.rows(), [core, vibe])
  result = null
  await cache.refresh('https://other.test')
  assert.deepEqual(cache.rows(), [])
})

test('denial and late responses never permit stale handoffs', async () => {
  for (const status of [401, 402, 403]) {
    let response = reply(200, data())
    const cache = entitlements(() => response, noop)
    await cache.refresh(origin)
    response = reply(status)
    assert.equal(await cache.launch('pulse', () => true, assert.fail), false)
    assert.deepEqual(cache.rows(), [])
    response = reply(500)
    await cache.refresh(origin)
    assert.deepEqual(cache.rows(), [])
    let release
    response = new Promise(resolve => { release = resolve })
    const outstanding = cache.refresh(origin)
    cache.reset()
    release(reply(200, data()))
    await outstanding
    assert.deepEqual(cache.rows(), [])
  }
  const cache = entitlements(() => reply(200, data()), noop)
  await cache.refresh(origin)
  assert.equal(await cache.launch('pulse', () => { cache.reset(); return true }, assert.fail), false)
})

test('platform probes use the registered protocol without executing a shell', async () => {
  const scheme = pulse.uri_scheme
  assert.ok(await probe(scheme, { getApplicationNameForProtocol: s => s === scheme && 'Pulse' }, 'darwin'))
  assert.ok(await probe(scheme, { getApplicationInfoForProtocol: async () => ({ path: 'Pulse.exe' }) }, 'win32'))
  assert.ok(await probe(scheme, {}, 'linux', async (cmd, args) => {
    assert.equal(cmd, 'xdg-mime')
    assert.deepEqual(args, ['query', 'default', 'x-scheme-handler/blasto-pulse'])
    return { stdout: 'pulse.desktop\n' }
  }))
  assert.equal(await probe('unknown://', {}, 'linux', assert.fail), false)
})

test('native handoff includes only the encoded URL and all failures fall back to web', async () => {
  const native = pulse.uri_scheme + 'open?origin=' + encodeURIComponent(pulse.web_url)
  for (const [target, installed, fail, expected] of [
    [pulse, () => true, false, [native]], [pulse, () => false, false, [pulse.web_url]],
    [pulse, () => { throw Error() }, false, [pulse.web_url]], [pulse, () => true, true, [native, pulse.web_url]],
    [core, assert.fail, false, [core.web_url]], [vibe, assert.fail, false, []],
    [{ ...pulse, web_url: 'file:///etc' }, assert.fail, false, []]
  ]) {
    const calls = []
    await handoff(target, installed, async url => {
      calls.push(url)
      if (fail && url === native) throw Error()
    }, () => true)
    assert.deepEqual(calls, expected)
  }
})

test('collapsed UI is static and quick jump takes over the launcher accelerator only for multiple rows', () => {
  let render, jump, node, template
  const element = () => ({ children: [], append(...children) { this.children.push(...children) }, setAttribute(k, v) { this[k] = v } })
  const brand = { replaceChildren(value) { node = value } }
  const document = { documentElement: { dataset: {} }, addEventListener: noop,
    createElement: tag => ({ tag, ...element() }),
    querySelector: key => key === '#brand' ? brand : key === '#account' ? { replaceChildren() {}, append() {} } :
      { content: { cloneNode: () => 'chevron' } } }
  const switcher = { onApps: cb => { render = cb }, onJump: cb => { jump = cb } }
  runInNewContext(readFileSync('src/renderer/switcher.js', 'utf8'), { document, window: { switcher } })
  const Menu = { buildFromTemplate: value => value, setApplicationMenu: value => { template = value } }
  for (const apps of [[], [vibe], [core, vibe], [vibe]]) {
    render({ apps, language: 'es', messages: catalogs.es })
    const multiple = apps.length > 1
    assert.equal(node.tag, multiple ? 'button' : 'div')
    assert.equal(node.children.length, multiple ? 3 : 2)
    assert.equal(node.children[0].alt, '')
    assert.equal(node['aria-haspopup'], multiple ? 'menu' : undefined)
    assert.equal(!!node.onclick, multiple)
    if (!multiple) jump()
    menu({ Menu, state: {}, t: key => key, actions: {}, multiple })
    const shortcuts = template.flatMap(group => group.submenu).filter(item => item.accelerator === 'CmdOrCtrl+K')
    assert.deepEqual(shortcuts.map(item => item.label), [multiple ? 'switcher_shortcut_hint' : 'launcher'])
  }
})

test('all localized switcher labels and original assets exist', () => {
  const keys = Object.keys(catalogs.en).filter(key => key.startsWith('switcher_'))
  assert.equal(keys.length, 12)
  assert.deepEqual(Object.keys(catalogs.es).filter(key => key.startsWith('switcher_')), keys)
  for (const key of keys) for (const catalog of Object.values(catalogs)) assert.ok(catalog[key].trim())
  assert.equal(catalogs.es.switcher_error, 'No se pudieron cargar las aplicaciones. Inténtelo de nuevo.')
  for (const name of ['command-center', 'core', 'vibe', 'pulse', 'bots']) {
    assert.match(readFileSync('assets/repo-icons/' + name + '.svg', 'utf8'), /^<svg/)
  }
  assert.match(readFileSync('src/renderer/switcher.html', 'utf8'), /img-src 'self'/)
})

test('menu and quick jump wrap, filter, trap Tab and restore focus without reloading Vibe', () => {
  let render, jump, focused, panel
  const launched = []
  const element = () => ({
    children: [], value: '', append(...items) { this.children.push(...items) },
    replaceChildren(...items) { this.children = items },
    setAttribute(key, value) { this[key] = value }, removeAttribute(key) { delete this[key] },
    focus() { focused = this; this.onfocus?.() }, scrollIntoView: noop
  })
  const brand = element()
  function template(quick) {
    const nodes = { '#apps': element(), input: quick ? element() : null }
    return { content: { firstElementChild: { cloneNode: () => ({
      querySelector: key => key in nodes ? nodes[key] : (nodes[key] = element()),
      remove() { panel = null }
    }) } } }
  }
  const document = {
    documentElement: { dataset: {} }, body: { append(value) { panel = value } },
    addEventListener: noop, createElement: element,
    querySelector(key) {
      if (key === '#brand') return brand
      if (key === '#account') return { replaceChildren() {}, append() {}, contains: () => false }
      if (key === '#chevron') return { content: { cloneNode: element } }
      return template(key === '#jump')
    }
  }
  const switcher = { onApps: cb => { render = cb }, onJump: cb => { jump = cb }, expand: noop,
    launch: id => launched.push(id) }
  runInNewContext(readFileSync('src/renderer/switcher.js', 'utf8'), { document, window: { switcher } })
  render({ apps: [core, vibe, pulse], language: 'en', messages: catalogs.en })
  const trigger = brand.children[0]
  const key = key => panel.onkeydown({ key, preventDefault: noop })
  trigger.onclick()
  assert.equal(focused.id, 'app-core')
  key('ArrowUp')
  assert.equal(focused.id, 'app-pulse')
  key('ArrowDown')
  key('ArrowDown')
  assert.equal(focused['aria-current'], 'page')
  key('Enter')
  assert.equal(focused, trigger)
  assert.deepEqual(launched, [])
  jump()
  const input = focused
  key('End')
  assert.equal(input['aria-activedescendant'], 'app-pulse')
  key('Home')
  assert.equal(input['aria-activedescendant'], 'app-core')
  key('Tab')
  assert.equal(focused, input)
  input.value = 'uncatalogued'
  input.oninput()
  key('Enter')
  assert.equal(panel.querySelector('[role=status]').textContent, catalogs.en.switcher_no_results)
  input.value = 'uLs'
  input.oninput()
  key('Enter')
  assert.deepEqual(launched, ['pulse'])
  jump()
  key('Escape')
  assert.equal(panel, null)
})

test('isolated header accepts only its own frame and active IDs, drops account data on logout', async () => {
  const { switcherView } = require('../src/main/switcher-view')
  let ipc, model, completed, before, signedOut = false, fetches = 0
  const opened = []
  const page = Object.assign(new EventEmitter(), {
    mainFrame: {}, setWindowOpenHandler: noop, focus: noop,
    async loadURL(url) { this.mainFrame.url = url },
    getURL() { return this.mainFrame.url },
    send(channel, value) { if (channel === 'apps') model = value }
  })
  class WebContentsView {
    webContents = page
    setBackgroundColor() {}
    setBounds(bounds) { this.bounds = bounds }
  }
  const electron = { WebContentsView, ipcMain: { handle(name, callback) { ipc = callback } },
    shell: { openExternal: url => opened.push(url) }, powerMonitor: new EventEmitter() }
  const win = Object.assign(new EventEmitter(), { getContentSize: () => [800, 600], contentView: { addChildView: noop } })
  const workspace = { webContents: { id: 7, mainFrame: {} }, setBounds: noop }
  const client = { cookies: new EventEmitter(), webRequest: {
    onCompleted: cb => { completed = cb }, onBeforeRequest: cb => { before = cb }
  }, fetch: async () => { fetches++; return reply(200, data()) } }
  const view = switcherView(electron, win, workspace, client, () => origin, () => ({}), noop, () => { signedOut = true })
  page.emit('did-finish-load')
  await view.refresh()
  const event = { sender: page, senderFrame: page.mainFrame }
  assert.deepEqual(Object.keys(model.apps[0]), ['id', 'name', 'icon_key'])
  assert.equal(await ipc({ ...event, sender: workspace.webContents }, 'core'), false)
  assert.equal(await ipc({ ...event, senderFrame: { ...page.mainFrame } }, 'core'), false)
  for (const args of [['admin'], [core], ['core', 'extra'], [core.web_url]]) assert.equal(await ipc(event, ...args), false)
  assert.equal(await ipc(event, 'core'), true)
  assert.deepEqual(opened, [core.web_url])
  const details = { webContentsId: 7, url: origin + '/api/auth/logout' }
  before(details, noop)
  assert.ok(signedOut)
  await view.refresh()
  assert.deepEqual(model.apps, [])
  completed({ ...details, url: origin + '/api/auth/login', statusCode: 200 })
  await view.refresh()
  assert.equal(model.apps.length, 3)
  for (const [name, value, refreshes] of [['X-Blasto-Switcher-Revision', '1', true], ['x-entitlements-revision', '2', true],
    ['X-Blasto-Switcher-Revision', '3', false], ['X-Blasto-Switcher-Revision', 'bad', false]]) {
    const count = fetches
    completed({ ...details, url: origin + '/api/projects', statusCode: 200, responseHeaders: { [name]: [value] } })
    assert.equal(fetches > count, refreshes, name + ' ' + value)
    await view.refresh()
  }
  // An older workspace can still answer like this. It is an ordinary error, so the apps stay.
  completed({ ...details, url: origin + '/api/projects', statusCode: 402 })
  assert.equal(model.apps.length, 3)

  // Quitting destroys the workspace view before its last requests finish.
  delete workspace.webContents
  signedOut = false
  for (const webContentsId of [7, undefined]) {
    let done = 0
    before({ ...details, webContentsId }, () => done++)
    assert.equal(done, 1)
    completed({ ...details, webContentsId, url: origin + '/api/auth/login', statusCode: 200 })
    view.observe({ ...details, webContentsId }, 'Bearer late')
  }
  assert.equal(signedOut, false)
  page.close = noop
  win.emit('closed')
})
