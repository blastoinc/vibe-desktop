const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { copies, preferences, workspace, workspaceOrigin, normalizeBlastoUrl, trusted, external, guard } = require('../src/main/security')
const { deepLink, resource, register } = require('../src/main/deep-links')
const origin = 'https://team.example'
const local = 'file:///app/shell.html'

test('sandboxed web preferences and exact origins', () => {
  assert.deepEqual(preferences, { contextIsolation: true, nodeIntegration: false, sandbox: true,
    webSecurity: true, spellcheck: true, webviewTag: false })
  assert.equal(workspace(' HTTPS://TEAM.example:443/ '), origin)
  for (const value of [null, {}, 'http://team.example', origin + '/foo', origin + '?key', 'https://a:b@team.example']) {
    assert.equal(workspace(value), null)
  }
  for (const value of [origin + '.evil', origin + ':8888', local + '?url', 'file:///other', 'data:,abc', 'blob:' + origin + '/a']) {
    assert.equal(trusted(value, origin, local), false)
  }
  assert.ok(trusted(local, origin, local))
  assert.ok(trusted(origin + '/vibe/settings.html', origin, local))
  assert.equal(normalizeBlastoUrl('team.example'), origin)
  assert.equal(workspaceOrigin('http://127.0.0.1:9'), 'http://127.0.0.1:9')
})

test('only the workspace page may put text on the clipboard, and nothing may read it', () => {
  const write = 'clipboard-sanitized-write', main = { isMainFrame: true }
  assert.equal(copies(write, origin, origin, main), true)
  assert.equal(copies(write, origin + '/vibe/start.html', origin, main), true)
  for (const [permission, source, details] of [['clipboard-read', origin, main], ['media', origin, main], [write, 'https://elsewhere.example', main],
    [write, origin, { isMainFrame: false }], [write, origin, undefined], [write, undefined, main]]) {
    assert.equal(copies(permission, source, origin, details), false)
  }
})

test('external protocol allowlist and guarded navigation', () => {
  for (const value of ['javascript:alert(1)', 'file:///tmp', 'http://example.com', 'blasto-other://a', 'mailto:a%0Ab']) {
    assert.equal(external(value), null)
  }
  assert.ok(external('mailto:user@example.org'))
  assert.ok(external('blasto-pulse://home'))
  const contents = new EventEmitter()
  const opened = [], loaded = [], links = []
  contents.setWindowOpenHandler = fn => { contents.popup = fn }
  contents.loadURL = async url => loaded.push(url)
  guard(contents, () => origin, local, async url => opened.push(url), link => links.push(link))
  let prevented = 0
  const event = { preventDefault: () => prevented++ }
  contents.emit('will-navigate', event, origin)
  contents.emit('will-navigate', event, 'https://elsewhere.example')
  contents.emit('will-redirect', event, 'https://elsewhere.example')
  assert.equal(prevented, 2)
  for (const url of ['file:///secret', origin, 'blasto-vibe://settings']) {
    assert.deepEqual(contents.popup({ url }), { action: 'deny' })
  }
  assert.deepEqual(opened, ['https://elsewhere.example/'])
  assert.deepEqual(loaded, [origin])
  assert.deepEqual(links, ['blasto-vibe://settings'])
})

test('links map to bounded routes and keep Pulse input out of the address', () => {
  for (const [value, route] of Object.entries({
    'project/a-1': '/vibe/?project=a-1', settings: '/vibe/settings.html', home: '/',
    'handoff?title=A%26B&summary=two%20words&url=bad': '/'
  })) assert.equal(deepLink('blasto-vibe://' + value), route)
  for (const value of ['project/../a', 'worksheet/a_b', 'worksheet/%2f', 'settings/abc', 'home/abc', 'webSettings', 'vibe', 'constructor', 'ideas', 'ideas?x',
    'projects', 'worksheets', 'vcs', 'shared', 'context', 'handoff', 'project/', 'user@settings',
    'handoff?title=' + 'x'.repeat(201)]) {
    assert.equal(deepLink('blasto-vibe://' + value), null)
  }
  assert.equal(resource('project', 'x'.repeat(129)), null)
  assert.equal(resource('worksheet', 'a_b'), null)
  assert.equal(deepLink('https://ideas'), null)
})

test('single instance events route macOS and argv links', () => {
  const app = new EventEmitter(), received = []
  let focus = 0
  register(app, link => received.push(link), () => focus++)
  app.emit('open-url', { preventDefault() {} }, 'blasto-vibe://home')
  app.emit('second-instance', {}, ['app', '--flag', 'blasto-vibe://settings'])
  assert.equal(focus, 1)
  assert.deepEqual(received, ['blasto-vibe://home', 'blasto-vibe://settings'])
})
