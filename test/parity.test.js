const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { systemLanguage, acceptLanguage, syncHeaders, workspaceRequest, themePayload } = require('../src/main/sync')
const { callback, parseAuthCallback, startLoopbackAuth, authentication, callbackPage } = require('../src/main/auth')
const { canvas, preference, profileTheme } = require('../src/shared/theme')
const fs = require('node:fs')
const { sanitizeFilename, downloads } = require('../src/main/downloads')
const { contextMenu } = require('../src/main/context-menu')
const { deepLink, views } = require('../src/main/deep-links')
const { translator } = require('../src/shared/i18n')
const spec = require('../spec/service.json')
const origin = 'https://team.example'

test('language negotiation, fallback and live origin-scoped headers', () => {
  const app = { getLocale: () => 'es-MX', getPreferredSystemLanguages: () => ['fr'] }
  assert.equal(systemLanguage(app, 'auto'), 'es')
  assert.equal(systemLanguage(app, 'en'), 'en')
  app.getPreferredSystemLanguages = () => ['en-GB']
  assert.equal(systemLanguage(app, 'auto'), 'en')
  assert.equal(systemLanguage({ getLocale: app.getLocale }, 'auto'), 'es')
  assert.equal(systemLanguage({}, 'auto'), 'en')
  assert.equal(acceptLanguage('en'), 'en-US,en;q=0.9')
  assert.equal(acceptLanguage('es'), 'es-ES,es;q=0.9')
  let handler, language = 'en'
  syncHeaders({ webRequest: { onBeforeSendHeaders(fn) { handler = fn } } }, () => origin, () => language)
  const headers = url => handler({ url, requestHeaders: { 'accept-language': 'fr', Accept: 'text/event-stream' } },
    result => result.requestHeaders)
  for (const url of [origin + '/events', 'wss://team.example/voice_ws', 'ws://team.example/socket']) {
    assert.ok(workspaceRequest(url, origin))
    handler({ url, requestHeaders: { 'accept-language': 'fr', Accept: 'text/event-stream' } },
      result => assert.deepEqual(result.requestHeaders, { 'Accept-Language': acceptLanguage(language), Accept: 'text/event-stream' }))
    language = 'es'
  }
  for (const url of ['wss://team.example.evil', 'https://team.example:444', 'ws://user@team.example']) {
    assert.equal(workspaceRequest(url, origin), false)
    assert.equal(headers(url)['accept-language'], 'fr')
  }
})

test('theme payload tracks the effective OS appearance and preference', () => {
  for (const source of ['light', 'dark', 'system']) {
    const dark = source !== 'light'
    assert.deepEqual(themePayload({ themeSource: source, shouldUseDarkColors: dark }),
      { source, preference: source, dark })
    assert.deepEqual(themePayload({ themeSource: 'system', shouldUseDarkColors: dark }, source),
      { source, preference: source, dark })
  }
})

test('all web views have deep links', () => {
  assert.deepEqual(Object.values(views), spec.workspace.views)
  for (const path of spec.workspace.views) assert.equal(deepLink('blasto-vibe://' + (path.slice(1) || 'home')), path)
  const blastospec = JSON.parse(fs.readFileSync('spec/service.blastospec', 'utf8'))
  assert.deepEqual(blastospec.views, spec.workspace.views)
  for (const path of ['/ideas', '/worksheets', '/vcs', '/projects', '/shared', '/context']) {
    assert.equal(spec.workspace.views.includes(path), false)
    assert.equal(blastospec.views.includes(path), false)
  }
})

test('callback data is bounded and unambiguous', () => {
  assert.deepEqual(parseAuthCallback(callback + '?token=t%2B1'), { token: 't+1' })
  assert.deepEqual(parseAuthCallback(callback + '?code=a&state=b'), { code: 'a', state: 'b' })
  for (const suffix of ['?code=a', '?token=', '?token=a&token=b', '?code=c&token=t&state=s',
    '?token=a#b', '?token=%00', '?token=x&redirect=y', '/extra?token=x', '?token=' + 'x'.repeat(8192)]) {
    assert.equal(parseAuthCallback(callback + suffix), null)
  }
})

test('protocol codes require a live flow and cannot be replayed', async t => {
  let target
  const received = []
  const frame = { send: (...args) => received.push(args) }
  const auth = authentication({ origin: () => origin, active: () => ({ mainFrame: frame }),
    confirm: async () => false, focus() {}, open: url => { target = new URL(url) } })
  t.after(auth.cancel)
  assert.equal(await auth.start('other', 'protocol'), false)
  assert.equal(await auth.start('github', 'protocol'), true)
  assert.equal(target.origin + target.pathname, origin + '/api/auth/github')
  assert.equal(target.searchParams.get('redirect_uri'), callback)
  const data = { code: 'demo', state: target.searchParams.get('state') }
  assert.equal(await auth.receive({ token: 'x' }), false)
  assert.equal(await auth.receive({ ...data, state: 'wrong' }), false)
  assert.equal(await auth.receive(data), true)
  auth.listen(frame)
  assert.equal(await auth.receive(data), false)
  assert.deepEqual(received, [['auth-callback', data]])
})

test('loopback requires correct path, method and state, then closes', async t => {
  for (const lang of ['es', 'en']) {
    const received = []
    const flow = await startLoopbackAuth({ language: () => lang, receive: data => received.push(data) })
    t.after(flow.close)
    assert.equal(new URL(flow.redirectUri).hostname, '127.0.0.1')
    const url = flow.redirectUri + '?code=demo&state=' + flow.state
    for (const bad of [url + 'x', url.replace('/callback', '/wrong'), flow.redirectUri + '?token=x']) {
      assert.equal((await fetch(bad)).status, 400)
    }
    assert.equal((await fetch(url, { method: 'POST' })).status, 400)
    assert.deepEqual(received, [])
    const response = await fetch(url)
    assert.equal(response.status, 200)
    assert.ok((await response.text()).includes(translator(lang)('authComplete')))
    assert.deepEqual(received, [{ code: 'demo', state: flow.state }])
    await assert.rejects(fetch(url))
  }
})

test('download names, localized notices, reveal and context menu', () => {
  assert.equal(sanitizeFilename('../../a:b?.txt'), 'a_b_.txt')
  assert.equal(sanitizeFilename('C:\\temp\\CON.txt'), '_CON.txt')
  assert.equal(sanitizeFilename('..'), 'download')
  for (const lang of ['en', 'es']) {
    const t = translator(lang), notices = []
    let revealed
    class Notification extends EventEmitter {
      static isSupported() { return true }
      constructor(options) { super(); this.options = options }
      show() { notices.push(this) }
    }
    const session = new EventEmitter()
    downloads(session, { app: { getPath: () => '/downloads' }, Notification,
      shell: { showItemInFolder: path => { revealed = path } } }, () => true, () => lang)
    const item = Object.assign(new EventEmitter(), {
      getFilename: () => 'demo.txt', getSavePath: () => '/saved/demo.txt', setSaveDialogOptions() {},
      getTotalBytes: () => 100, getReceivedBytes: () => 55
    })
    session.emit('will-download', {}, item, {})
    item.emit('updated')
    item.emit('done', {}, 'completed')
    assert.equal(notices[1].options.body, t('progress', { name: 'demo.txt', percent: 55 }))
    assert.ok(notices[2].options.body.startsWith(t('completed', { name: 'demo.txt', time: '' }).split('·')[0]))
    notices[2].emit('click')
    assert.equal(revealed, '/saved/demo.txt')
    const items = contextMenu(t, {}, { editFlags: {}, linkURL: origin, dictionarySuggestions: ['word'] }, {})
    assert.equal(items[0].label, 'word')
    assert.deepEqual(items.slice(2).map(item => item.label),
      ['cut', 'copy', 'paste', 'pasteAndMatchStyle', 'selectAll', 'copyLink'].map(key => t(key)))
  }
})

test('Warm Light and Focused Dark tokens, preference sanitization and profile sync', async () => {
  assert.equal(preference('dark'), 'dark')
  assert.equal(preference('purple'), 'system')
  assert.equal(canvas(false), '#FAF9F5')
  assert.equal(canvas(true), '#18191B')
  const tokens = fs.readFileSync('src/renderer/tokens.css', 'utf8')
  const pairs = Object.fromEntries([...tokens.matchAll(/--([\w-]+): light-dark\((#\w{6}), (#\w{6})\);/g)]
    .map(([, name, light, dark]) => [name, [light, dark]]))
  for (const [name, light, dark] of [
    ['bg', canvas(false).toLowerCase(), canvas(true).toLowerCase()],
    ['surface', '#fffefb', '#1f2124'], ['line', '#e5e1d5', '#2b2d31'], ['ink', '#1f1e1d', '#e8e8e6'],
    ['soft', '#57544d', '#b4b7bb'], ['mute', '#6d6a61', '#92969c'], ['accent', '#d9481c', '#f29a75'],
    ['green', '#2f6f43', '#86c795'], ['red', '#b3341c', '#ec8f7f']
  ]) assert.deepEqual(pairs[name], [light, dark], name)
  for (const [name, light] of [['surface-subtle', '#f3f1e9'], ['bubble', '#efece2'], ['hover', '#e9e6db']]) {
    assert.equal(pairs[name][0], light, name)
  }
  assert.equal(pairs.line2[1], '#3a3d42')
  // System follows the OS unless the user picks an appearance.
  assert.match(tokens, /:root \{\s*color-scheme: light dark;/)
  for (const theme of ['light', 'dark']) assert.ok(tokens.includes(`:root[data-theme="${theme}"] { color-scheme: ${theme} }`))
  // Every custom property used by the renderer exists, and colors come only from the tokens.
  for (const name of ['shell', 'switcher', 'find']) {
    const css = fs.readFileSync('src/renderer/' + name + '.css', 'utf8')
    for (const [, token] of css.matchAll(/var\(--([\w-]+)\)/g)) {
      assert.ok((tokens + css).includes('--' + token + ':'), name + ': ' + token)
    }
    assert.doesNotMatch(css, /#[\da-f]{3,8}\b|rgba?\(|gradient/i, name)
  }
  assert.equal(spec.theme.default, 'system')
  assert.deepEqual(spec.theme.preference, ['system', 'light', 'dark'])
  const calls = []
  const remote = await profileTheme(async (url, options) => {
    calls.push([url, options.method || 'GET', options.headers.Authorization, options.body])
    return { ok: true, json: async () => ({ theme_preference: options.method === 'PUT' ? 'dark' : 'light' }) }
  }, origin, 'token', undefined)
  assert.equal(remote, 'light')
  assert.equal(await profileTheme(async (url, options) => {
    calls.push([url, options.method, options.body])
    return { ok: true, json: async () => ({ theme_preference: 'dark' }) }
  }, origin, 'token', 'dark'), 'dark')
  assert.equal(calls[0][0], origin + '/api/profile/theme')
  assert.equal(calls[0][2], 'Bearer token')
  assert.equal(await profileTheme(async () => ({ ok: false }), origin), null)
  assert.equal(await profileTheme(async () => { throw new Error('offline') }, origin), null)
  const page = callbackPage('en', true, 'dark')
  assert.match(page, /data-theme="dark"/)
  assert.match(page, /#18191b/)
  assert.match(page, /Sign-in received/)
})
