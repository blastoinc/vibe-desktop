const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { readFileSync } = require('node:fs')
const { runInNewContext } = require('node:vm')
const { menu } = require('../src/main/menu')
const { deepLink, helpRoutes, newSession, sendHelp, sendNewSession } = require('../src/main/deep-links')
const { translator } = require('../src/shared/i18n')
const spec = require('../spec/service.json')

test('Help menu labels, accelerators and destinations in both languages', () => {
  for (const [language, label, docs, assistant] of [
    ['en', 'Help', 'Documentation', 'Help Assistant'],
    ['es', 'Ayuda', 'Documentación', 'Asistente de ayuda']
  ]) {
    let template
    const Menu = { buildFromTemplate: value => value, setApplicationMenu: value => { template = value } }
    const visited = []
    const actions = Object.fromEntries(Object.entries(helpRoutes).map(([key, route]) => [key, () => visited.push(route)]))
    const t = translator(language)
    menu({ Menu, t, actions, state: { language } })
    const { submenu } = template.find(item => item.label === label)
    for (const [name, shortcut] of [[docs, 'F1'], [assistant, 'CmdOrCtrl+Shift+H']]) {
      const item = submenu.find(entry => entry.label === name)
      assert.equal(item.accelerator, shortcut)
      item.click()
    }
    assert.deepEqual(visited, ['/#help/docs', '/#help/assistant'])
    assert.ok(submenu.some(item => item.label === t('update')))
  }
})

test('only exact Help links reach the active workspace preload', () => {
  const location = new URL('https://team.example:8443/vibe/?project=demo&tab=code#old')
  const ipcRenderer = new EventEmitter()
  const events = []
  let api
  const contextBridge = { exposeInMainWorld(name, value) {
    assert.equal(name, 'blastoDesktop')
    api = value
  } }
  runInNewContext(readFileSync('src/preload/index.js', 'utf8'), {
    require: () => ({ contextBridge, ipcRenderer }), process: { isMainFrame: true }, location,
    HashChangeEvent: class { constructor(type) { this.type = type } },
    window: { dispatchEvent: event => events.push(event.type) }
  })
  assert.equal(api.platform, 'desktop')
  const contents = {
    isLoadingMainFrame: () => false,
    send: (channel, hash) => ipcRenderer.emit(channel, {}, hash)
  }
  for (const [path, key] of [['help/docs', 'documentation'], ['help/assistant', 'helpAssistant']]) {
    assert.ok(spec.deepLinks.routes.includes(path))
    const route = deepLink('blasto-vibe://' + path)
    assert.equal(route, '/#' + path)
    assert.equal(route, helpRoutes[key])
    assert.equal(route.slice(1), spec.help[key].hash)
    assert.equal(sendHelp(undefined, route), false)
    assert.equal(sendHelp({ isLoadingMainFrame: () => true }, route), false)
    assert.equal(sendHelp(contents, route), true)
    assert.equal(location.href, 'https://team.example:8443/vibe/?project=demo&tab=code#' + path)
  }
  sendHelp(contents, helpRoutes.helpAssistant)
  assert.deepEqual(events, ['hashchange'])
  for (const path of ['help', 'help/', 'help/other', 'help/docs/', 'help/docs?x', 'help/assistant#x', 'help/%64ocs']) {
    assert.equal(deepLink('blasto-vibe://' + path), null)
  }
  assert.equal(sendHelp(contents, '/#help/other'), false)
  ipcRenderer.emit('open-help', {}, '#help/other')
  assert.equal(location.hash, '#help/assistant')
})

test('New session is in the File menu in both languages and changes only the fragment of the Coding page', () => {
  for (const [language, file, label] of [['en', 'File', 'New session'], ['es', 'Archivo', 'Nueva sesión']]) {
    let template, started = 0
    const Menu = { buildFromTemplate: value => value, setApplicationMenu: value => { template = value } }
    menu({ Menu, t: translator(language), actions: { newSession: () => started++ }, state: { language } })
    const items = template.flatMap(group => group.submenu).filter(item => item.accelerator === 'CmdOrCtrl+N')
    assert.deepEqual(items.map(item => item.label), [label])
    assert.ok(template.find(group => group.label === file).submenu.includes(items[0]))
    items[0].click()
    assert.equal(started, 1)
  }
  assert.deepEqual([newSession, 'CmdOrCtrl+N'], [spec.newSession.route, spec.newSession.accelerator])

  const location = new URL('https://team.example:8443/vibe/?project=demo')
  const ipcRenderer = new EventEmitter()
  runInNewContext(readFileSync('src/preload/index.js', 'utf8'), {
    require: () => ({ contextBridge: { exposeInMainWorld() {} }, ipcRenderer }), process: { isMainFrame: true }, location, window: {}
  })
  const contents = (url, loading = false) => ({ isLoadingMainFrame: () => loading, getURL: () => url, send: channel => ipcRenderer.emit(channel, {}) })
  assert.equal(sendNewSession(undefined), false)
  assert.equal(sendNewSession(contents(location.href, true)), false)
  for (const page of ['/', '/vibe/settings.html', '/vibe/rules.html']) assert.equal(sendNewSession(contents(location.origin + page)), false, page)
  assert.equal(location.hash, '')
  assert.equal(sendNewSession(contents(location.href)), true)
  assert.equal(location.href, 'https://team.example:8443/vibe/?project=demo#new')
})

test('a language change reaches the web client without changing its page language', () => {
  const ipcRenderer = new EventEmitter()
  const stored = {}, events = []
  const document = { documentElement: { lang: 'en', dataset: {} } }
  runInNewContext(readFileSync('src/preload/index.js', 'utf8'), {
    require: () => ({ contextBridge: { exposeInMainWorld() {} }, ipcRenderer }), process: { isMainFrame: true },
    location: new URL('https://team.example/vibe/'), document,
    localStorage: { getItem: key => stored[key] ?? null, setItem(key, value) { stored[key] = value } },
    CustomEvent: class { constructor(type, { detail }) { Object.assign(this, { type, detail }) } },
    window: { dispatchEvent: event => events.push([event.type, event.detail]) }
  })
  ipcRenderer.emit('locale', {}, 'es')
  assert.equal(stored['vibe.preferred_language'], 'es')
  assert.equal(document.documentElement.lang, 'en')
  assert.deepEqual(events, [['blasto:locale-change', 'es']])
})

test('desktop Help has no external documentation links', () => {
  for (const file of ['main/menu.js', 'main/index.js', 'main/deep-links.js', 'preload/index.js',
    'shared/locales/en.json', 'shared/locales/es.json', 'renderer/shell.html', 'renderer/shell.js']) {
    assert.doesNotMatch(readFileSync('src/' + file, 'utf8'), /blasto\.dev\/docs/i, file)
  }
})
