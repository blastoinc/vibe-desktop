const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { systemLanguage, acceptLanguage, syncHeaders, workspaceRequest, themePayload } = require('../src/main/sync')
const { callback, parseAuthCallback, startLoopbackAuth, authentication, callbackPage } = require('../src/main/auth')
const { canvas, preference, themeCookie, cookieTheme, profileTheme } = require('../src/shared/theme')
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
  const blastospec = JSON.parse(fs.readFileSync('spec/service.blastospec', 'utf8'))
  assert.deepEqual(blastospec.views, spec.workspace.views)
  assert.deepEqual(blastospec.navigate.map(item => item.link), ['home', 'settings'])
  for (const { link, route } of blastospec.navigate) assert.equal(deepLink('blasto-vibe://' + link), route)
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
  assert.equal(canvas(false), '#FAF8F5')
  assert.equal(canvas(true), '#1A1B1E')
  const tokens = fs.readFileSync('src/renderer/tokens.css', 'utf8')
  const pairs = Object.fromEntries([...tokens.matchAll(/--([\w-]+): light-dark\((#\w{6}), (#\w{6})\);/g)]
    .map(([, name, light, dark]) => [name, [light, dark]]))
  for (const [name, light, dark] of [
    ['bg', canvas(false).toLowerCase(), canvas(true).toLowerCase()],
    ['surface', '#ffffff', '#222427'], ['surface-subtle', '#f3f0ea', '#222427'], ['surface-raised', '#ffffff', '#2a2d32'],
    ['hover', '#eae6db', '#2f3237'], ['line', '#e6e1d6', '#2f3237'], ['line2', '#d6d0c2', '#41454b'],
    ['ink', '#1f1e1b', '#e8e8e6'], ['soft', '#57544d', '#b4b7bb'], ['mute', '#66625a', '#a3a7ad'],
    ['accent', '#c96442', '#f29a75'], ['accent-strong', '#b04f2e', '#f29a75'], ['accent-hover', '#984225', '#f7ad8d'],
    ['green', '#2f6f43', '#86c795'], ['red', '#b3341c', '#ec8f7f']
  ]) assert.deepEqual(pairs[name], [light, dark], name)
  const blastospec = JSON.parse(fs.readFileSync('spec/service.blastospec', 'utf8'))
  assert.deepEqual(pairs.accent, [blastospec.theme.accent.light.toLowerCase(), blastospec.theme.accent.dark.toLowerCase()])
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
  assert.match(page, /light-dark\(#faf8f5,#1a1b1e\)/)
  assert.match(page, /Sign-in received/)
})

test('Geist and Outfit ship with the app and load only from its files', () => {
  const tokens = fs.readFileSync('src/renderer/tokens.css', 'utf8')
  const faces = [...tokens.matchAll(/@font-face \{ font-family: "(\w+)"; src: url\("([^"]+)"\)/g)]
  assert.deepEqual(faces.map(([, name]) => name), ['Geist', 'Outfit'])
  for (const [, name, file] of faces) {
    assert.equal(fs.readFileSync('src/renderer/' + file).toString('ascii', 0, 4), 'wOF2')
    assert.match(fs.readFileSync('src/renderer/' + file.replace('.woff2', '-LICENSE.txt'), 'utf8'), /SIL OPEN FONT LICENSE/i, name)
  }
  assert.match(tokens, /--sans: "Geist"/)
  assert.match(tokens, /--display: "Outfit"/)
  assert.doesNotMatch(tokens, /https?:/)
  for (const name of ['shell', 'switcher', 'find']) {
    assert.match(fs.readFileSync('src/renderer/' + name + '.html', 'utf8'), /font-src 'self'/, name)
  }
})

test('text colors keep WCAG AA contrast in both themes', () => {
  const pairs = Object.fromEntries([...fs.readFileSync('src/renderer/tokens.css', 'utf8')
    .matchAll(/--([\w-]+): light-dark\((#\w{6}), (#\w{6})\);/g)].map(([, name, ...values]) => [name, values]))
  const luminance = hex => {
    const [r, g, b] = hex.match(/\w\w/g).map(part => parseInt(part, 16) / 255)
      .map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  const contrast = (a, b) => {
    const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y)
    return (high + 0.05) / (low + 0.05)
  }
  for (const mode of [0, 1]) {
    for (const [text, backgrounds] of Object.entries({
      ink: ['bg', 'surface', 'surface-raised', 'hover', 'selected'], soft: ['bg', 'surface', 'surface-raised'],
      mute: ['bg', 'surface', 'surface-raised'], 'accent-strong': ['bg', 'surface'], red: ['bg', 'surface'],
      'on-accent': ['accent-strong', 'accent-hover']
    })) {
      for (const background of backgrounds) {
        assert.ok(contrast(pairs[text][mode], pairs[background][mode]) >= 4.5, [text, background, mode].join(' '))
      }
    }
  }
})

test('the web client and desktop share the theme cookie', () => {
  const hosted = themeCookie('https://vibe.blasto.dev', 'dark')
  assert.ok(hosted.expirationDate > Date.now() / 1000 + 31000000)
  assert.deepEqual({ ...hosted, expirationDate: 0 }, {
    url: 'https://vibe.blasto.dev', name: 'blasto_theme_preference', value: 'dark', path: '/', sameSite: 'lax', secure: true,
    domain: '.blasto.dev', expirationDate: 0
  })
  for (const [own, secure] of [[origin + ':8443', true], ['http://localhost:8787', false], ['https://notblasto.dev', true]]) {
    const cookie = themeCookie(own, 'light')
    assert.equal(Object.hasOwn(cookie, 'domain'), false, own)
    assert.equal(cookie.secure, secure, own)
  }
  assert.equal(themeCookie(origin, 'purple').value, 'system')
  const cookie = { name: 'blasto_theme_preference', value: 'light', domain: 'team.example', hostOnly: true }
  assert.equal(cookieTheme(cookie, origin), 'light')
  assert.equal(cookieTheme({ ...cookie, domain: '.blasto.dev', hostOnly: false }, 'https://vibe.blasto.dev'), 'light')
  for (const [changed, target] of [[{ name: 'session' }, origin], [{ value: 'purple' }, origin], [{}, null],
    [{}, 'https://other.example'], [{ domain: 'example', hostOnly: true }, origin]]) {
    assert.equal(cookieTheme({ ...cookie, ...changed }, target), null)
  }
})
