const test = require('node:test')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { EventEmitter } = require('node:events')
const fs = require('node:fs')
const path = require('node:path')
const { tmpdir } = require('node:os')
const { createRequest, discoverCore, idClaims, loginPath, pkce, ssoManager } = require('../src/main/sso')
const { coreRoute, guard } = require('../src/main/security')
const { syncHeaders } = require('../src/main/sync')
const { createStore, createVault, migrate } = require('../src/main/store')
const { menu } = require('../src/main/menu')
const { callback, parseAuthCallback } = require('../src/main/auth')
const service = require('../spec/service.json')

const origin = 'https://vibe.blasto.dev'
const issuer = 'https://core.blasto.dev'
const clientId = 'vibe-desktop'
const local = 'file:///app/shell.html'
const idToken = claims => ['e30', Buffer.from(JSON.stringify(claims)).toString('base64url'), 'x'].join('.')

/** A workspace and Core that answer like the real servers. Override answers by URL without its query. */
function servers(overrides = {}) {
  const calls = []
  let issued = 0
  const seen = { calls, nonce: null, redirect: null }
  const answers = {
    [origin + '/api/auth/status']: () => ({ status: 401, data: { error: 'unauthorized' } }),
    [origin + '/api/auth/session']: () => ({ status: 200, data: { sso_enabled: true, sso_login_url: loginPath } }),
    [origin + loginPath]: () => ({ status: 302, location: issuer + '/authorize?client_id=vibe' }),
    [issuer + '/.well-known/openid-configuration']: () => ({ status: 200, data: {
      issuer, authorization_endpoint: issuer + '/authorize', token_endpoint: issuer + '/token',
      end_session_endpoint: issuer + '/logout', code_challenge_methods_supported: ['S256']
    } }),
    [issuer + '/authorize']: url => {
      seen.nonce = url.searchParams.get('nonce')
      return { status: 302, location: url.searchParams.get('redirect_uri') + '?error=login_required' }
    },
    [issuer + '/token']: (_, fields) => {
      issued++
      return { status: 200, data: {
        access_token: 'access' + issued, refresh_token: 'refresh' + issued, token_type: 'Bearer', expires_in: 300,
        id_token: idToken({
          iss: issuer, aud: clientId, azp: clientId, sub: 'owner', exp: Date.now() / 1000 + 300,
          ...(fields.grant_type === 'authorization_code' && { nonce: seen.nonce })
        })
      } }
    },
    [issuer + '/logout']: () => ({ status: 302, location: issuer + '/' }),
    ...overrides
  }
  seen.request = async (value, fields) => {
    const url = new URL(value)
    const key = url.origin + url.pathname
    calls.push([key, fields])
    assert.ok(answers[key], 'Unexpected request to ' + key)
    return answers[key](url, fields)
  }
  seen.count = key => calls.filter(([url]) => url === key).length
  return seen
}

function manager(core, options = {}) {
  const state = { launched: [], saved: [], workspace: origin }
  let finished
  state.finished = new Promise(resolve => { finished = resolve })
  state.sso = ssoManager({
    origin: () => state.workspace, settings: () => migrate({}), language: () => 'en', request: core.request,
    open: async url => { state.launched.push(new URL(url)) }, changed() {}, done: finished,
    vault: { read: () => options.session ?? null, save: value => state.saved.push(value) },
    ...options.hooks
  })
  return state
}
const saved = patch => ({
  workspace: origin, issuer, clientId, tokenUrl: issuer + '/token', logoutUrl: issuer + '/logout', sub: 'owner',
  access: 'old', refresh: 'old-refresh', idToken: 'old-id', expires: Date.now() + 300000, ...patch
})

test('Core discovery follows the workspace to one exact HTTPS issuer', async () => {
  const core = servers()
  assert.deepEqual(await discoverCore(origin, core.request), {
    issuer, authorizeUrl: issuer + '/authorize', tokenUrl: issuer + '/token', logoutUrl: issuer + '/logout'
  })
  const status = servers({
    [origin + '/api/auth/status']: () => ({ status: 200, data: { sso_enabled: true, sso_login_url: loginPath } })
  })
  assert.equal((await discoverCore(origin, status.request)).issuer, issuer)
  assert.equal(status.count(origin + '/api/auth/session'), 0)
  const pinned = servers()
  assert.equal((await discoverCore(origin, pinned.request, issuer)).issuer, issuer)
  assert.equal(pinned.count(origin + loginPath), 0)

  const configuration = issuer + '/.well-known/openid-configuration'
  const data = (await servers().request(configuration)).data
  for (const [url, answer] of [
    [origin + loginPath, { status: 302, location: 'http://core.blasto.dev/authorize' }],
    [origin + loginPath, { status: 302, location: 'https://user@core.blasto.dev/authorize' }],
    [origin + loginPath, { status: 302, location: issuer + '/elsewhere' }],
    [origin + loginPath, { status: 503, location: null }],
    [origin + '/api/auth/session', { status: 200, data: { sso_enabled: true, sso_login_url: 'https://evil.example/' } }],
    [configuration, { status: 200, data: { ...data, issuer: 'https://evil.example' } }],
    [configuration, { status: 200, data: { ...data, token_endpoint: 'https://evil.example/token' } }],
    [configuration, { status: 200, data: { ...data, code_challenge_methods_supported: ['plain'] } }],
    [configuration, { status: 404, data: null }]
  ]) await assert.rejects(discoverCore(origin, servers({ [url]: () => answer }).request), JSON.stringify(answer))
})

test('a workspace without Core keeps its own sign-in', async () => {
  for (const answer of [
    { status: 200, data: { sso_enabled: false, sso_login_url: null } },
    { status: 404, data: null }
  ]) {
    const core = servers({ [origin + '/api/auth/session']: () => answer })
    const { sso, launched } = manager(core)
    assert.equal(await sso.find(), null)
    assert.equal(sso.enabled(), false)
    assert.equal(sso.allows(issuer + '/authorize'), false)
    assert.equal(sso.token(), null)
    assert.equal(sso.receive({ code: 'a', state: 'b' }), false)
    assert.equal(await sso.signIn(), false)
    assert.deepEqual(launched, [])
    assert.ok(core.calls.every(([url]) => url.startsWith(origin + '/api/auth/s')))
  }
  const labels = sso => {
    let template
    const Menu = { buildFromTemplate: items => items, setApplicationMenu(items) { template = items } }
    menu({ Menu, t: key => key, state: {}, actions: {}, sso })
    return template.find(item => item.label === 'file').submenu.map(item => item.label)
  }
  assert.ok(!labels(false).includes('ssoSignIn'))
  assert.ok(labels(true).includes('ssoSignIn') && labels(true).includes('ssoSignOut'))
})

test('a failed lookup is not remembered as a workspace without Core', async () => {
  const session = origin + '/api/auth/session'
  let answer = { status: 503, data: null }
  const { sso } = manager(servers({ [session]: () => answer }), { session: saved() })
  await assert.rejects(sso.find())
  assert.equal(sso.enabled(), false)
  assert.equal(sso.token(), 'old')
  answer = { status: 200, data: { sso_enabled: true, sso_login_url: loginPath } }
  await sso.find()
  assert.equal(sso.enabled(), true)
  // Turning Core off must not leave its token in the way of a password session.
  answer = { status: 200, data: { sso_enabled: false } }
  await sso.find(true)
  assert.equal(sso.enabled(), false)
  assert.equal(sso.token(), null)
})

test('PKCE uses S256', () => {
  // RFC 7636 appendix B
  assert.equal(pkce('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk').challenge,
    'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM')
  const { verifier } = pkce()
  assert.match(verifier, /^[\w-]{43}$/)
  assert.notEqual(verifier, pkce().verifier)
})

test('loopback sign-in exchanges one code with its verifier', async () => {
  const core = servers()
  const { sso, launched, saved, finished } = manager(core)
  assert.equal(await sso.signIn(), true)
  const [url] = launched
  const query = Object.fromEntries(url.searchParams)
  assert.equal(url.origin + url.pathname, issuer + '/authorize')
  assert.match(query.redirect_uri, /^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/)
  assert.equal(query.client_id, clientId)
  assert.equal(query.response_type, 'code')
  assert.equal(query.code_challenge_method, 'S256')
  assert.ok(!('prompt' in query))

  for (const suffix of ['?code=a&state=bad', '?token=a&state=' + query.state, '/x?code=a&state=' + query.state]) {
    assert.equal((await fetch(query.redirect_uri + suffix)).status, 400)
  }
  assert.equal(core.count(issuer + '/token'), 0)
  const response = await fetch(query.redirect_uri + '?code=abc&state=' + query.state)
  assert.equal(response.status, 200)
  assert.doesNotMatch(await response.text(), /abc/)
  assert.equal(await finished, true)

  const [, fields] = core.calls.find(([key]) => key === issuer + '/token')
  assert.equal(fields.grant_type, 'authorization_code')
  assert.equal(fields.client_id, clientId)
  assert.equal(fields.code, 'abc')
  assert.equal(fields.redirect_uri, query.redirect_uri)
  assert.equal(createHash('sha256').update(fields.code_verifier).digest('base64url'), query.code_challenge)
  assert.equal(sso.token(), 'access1')
  assert.equal(saved.at(-1).refresh, 'refresh1')
})

test('protocol sign-in accepts only its own code once', async () => {
  const core = servers()
  const { sso, launched, finished } = manager(core)
  assert.equal(await sso.signIn('other'), null)
  assert.equal(await sso.signIn('protocol'), true)
  assert.equal(launched[0].searchParams.get('redirect_uri'), callback)
  const state = launched[0].searchParams.get('state')
  const data = parseAuthCallback(callback + '?code=a&state=' + state)
  assert.equal(sso.receive({ ...data, state: 'bad' }), false)
  assert.equal(sso.receive({ token: 'a' }), false)
  assert.equal(sso.receive(data), true)
  assert.equal(sso.receive(data), false)
  assert.equal(await finished, true)
})

test('an unregistered client never opens the browser', async () => {
  const { sso, launched } = manager(servers({ [issuer + '/authorize']: () => ({ status: 400, location: null }) }))
  assert.equal(await sso.signIn(), false)
  assert.equal(sso.enabled(), true)
  assert.deepEqual(launched, [])
})

test('sign-out while a code is exchanged discards the tokens', async () => {
  let answer
  const core = servers({ [issuer + '/token']: () => new Promise(resolve => { answer = resolve }) })
  const { sso, launched, saved } = manager(core)
  await sso.signIn('protocol')
  sso.receive({ code: 'a', state: launched[0].searchParams.get('state') })
  await sso.signOut()
  answer((await servers().request(issuer + '/token', {})))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(sso.token(), null)
  assert.deepEqual(saved, [])
})

test('ID token claims must match the issuer, client, nonce and user', () => {
  const claims = { iss: issuer, aud: clientId, sub: 'owner', nonce: 'n', exp: Date.now() / 1000 + 60 }
  const expected = { issuer, clientId, nonce: 'n', sub: 'owner' }
  assert.equal(idClaims(idToken(claims), expected).sub, 'owner')
  for (const patch of [{ iss: origin }, { aud: 'bots' }, { azp: 'bots' }, { nonce: 'x' }, { sub: 'other' }, { exp: 1 }, { exp: null }]) {
    assert.throws(() => idClaims(idToken({ ...claims, ...patch }), expected), JSON.stringify(patch))
  }
})

test('concurrent requests share one refresh and keep the rotated token', async () => {
  const core = servers()
  const { sso, saved: writes } = manager(core, { session: saved({ expires: 0 }) })
  assert.deepEqual(await Promise.all([sso.token(), sso.token()]), ['access1', 'access1'])
  assert.equal(core.count(issuer + '/token'), 1)
  assert.deepEqual(core.calls[0][1], { client_id: clientId, grant_type: 'refresh_token', refresh_token: 'old-refresh' })
  assert.equal(writes.at(-1).refresh, 'refresh1')
  assert.equal(sso.token(), 'access1')
})

test('a session ended in another app is dropped, but an outage keeps it', async () => {
  for (const expires of [0, Date.now() + 20000]) {
    const refused = manager(servers({ [issuer + '/token']: () => ({ status: 400, data: { error: 'invalid_grant' } }) }),
      { session: saved({ expires }) })
    assert.equal(await refused.sso.token(), null)
    assert.deepEqual(refused.saved, [null])
  }
  const outage = manager(servers({ [issuer + '/token']: () => { throw new Error('offline') } }),
    { session: saved({ expires: 0 }) })
  assert.equal(await outage.sso.token(), null)
  assert.deepEqual(outage.saved, [])
})

test('sign-out ends the Core session and always drops the tokens', async () => {
  const core = servers()
  const { sso, saved: writes } = manager(core, { session: saved() })
  assert.equal(sso.token(), 'old')
  const ending = sso.signOut()
  assert.equal(sso.token(), null)
  assert.equal(await ending, true)
  assert.deepEqual(core.calls, [[issuer + '/logout', { client_id: clientId, id_token_hint: 'old-id' }]])
  assert.deepEqual(writes, [null])
  assert.equal(await sso.signOut(), true)
  for (const answer of [() => { throw new Error('offline') }, () => ({ status: 503 })]) {
    const failing = manager(servers({ [issuer + '/logout']: answer }), { session: saved() })
    assert.equal(await failing.sso.signOut(), false)
    assert.equal(failing.sso.token(), null)
  }
})

test('tokens belong to the workspace that they were issued for', async () => {
  const state = manager(servers(), { session: saved() })
  await state.sso.find()
  assert.equal(state.sso.allows(issuer + '/authorize'), true)
  state.workspace = 'https://other.example'
  assert.equal(state.sso.token(), null)
  assert.equal(state.sso.allows(issuer + '/authorize'), false)
  state.workspace = null
  assert.equal(state.sso.token(), null)
  assert.equal(await state.sso.find(), null)
})

test('windows may open only the sign-in and sign-out pages of the trusted Core', () => {
  for (const route of ['/authorize?client_id=vibe', '/api/auth/sso/start?next=x', '/logout']) {
    assert.equal(coreRoute(issuer + route, issuer), true)
    assert.equal(coreRoute(issuer + route, null), false)
    for (const other of ['http://core.blasto.dev', issuer + '.evil', issuer + ':444', 'https://user@core.blasto.dev']) {
      assert.equal(coreRoute(other + route, issuer), false)
    }
  }
  for (const route of ['/', '/token', '/authorize/x', '/logout2', '/api/auth/sso/../users', '/api/users']) {
    assert.equal(coreRoute(issuer + route, issuer), false, route)
  }
  for (const trustedCore of [issuer, null]) {
    const contents = new EventEmitter()
    const opened = []
    contents.setWindowOpenHandler = fn => { contents.popup = fn }
    guard(contents, () => origin, local, async url => opened.push(url), () => {}, undefined,
      url => coreRoute(url, trustedCore))
    const blocked = (name, url) => {
      let denied = false
      contents.emit(name, { preventDefault() { denied = true } }, url)
      return denied
    }
    for (const name of ['will-navigate', 'will-redirect']) {
      assert.equal(blocked(name, issuer + '/authorize'), !trustedCore)
      assert.equal(blocked(name, issuer + '/logout'), !trustedCore)
      assert.equal(blocked(name, issuer + '/'), true)
      assert.equal(blocked(name, 'https://evil.example/authorize'), true)
      assert.equal(blocked(name, origin + '/api/auth/sso/callback?code=a'), false)
    }
    assert.equal(contents.popup({ url: issuer + '/authorize' }).action, 'deny')
  }
})

test('the access token goes only to the workspace', async () => {
  let handler, token = 'abc'
  syncHeaders({ webRequest: { onBeforeSendHeaders(fn) { handler = fn } } }, () => origin, () => 'en', () => token)
  const headers = (url, requestHeaders = {}, details = {}) => new Promise(resolve =>
    handler({ url, requestHeaders, ...details }, data => resolve(data.requestHeaders)))
  assert.equal((await headers(origin + '/')).Authorization, 'Bearer abc')
  assert.equal((await headers('wss://vibe.blasto.dev/voice_ws')).Authorization, 'Bearer abc')
  assert.deepEqual(await headers(issuer + '/authorize'), {})
  assert.deepEqual(await headers('https://evil.example/', { Authorization: 'Bearer abc' }), {})
  assert.deepEqual(await headers('https://evil.example/', { authorization: 'Bearer own' }), { authorization: 'Bearer own' })
  assert.equal((await headers(origin + '/', { authorization: 'Bearer own' })).Authorization, undefined)
  const frame = { resourceType: 'xhr', frame: { origin: 'https://evil.example' } }
  assert.equal((await headers(origin + '/', {}, frame)).Authorization, undefined)
  token = Promise.resolve('renewed')
  assert.equal((await headers(origin + '/')).Authorization, 'Bearer renewed')
  token = Promise.reject(new Error('offline'))
  assert.equal((await headers(origin + '/')).Authorization, undefined)
})

test('Core requests report redirects without following them or sending cookies', async () => {
  const sent = []
  const net = play => ({ request(options) {
    const request = Object.assign(new EventEmitter(), {
      headers: {}, setHeader(name, value) { this.headers[name] = value }, abort() { this.emit('abort') },
      end(body) { sent.push({ options, headers: this.headers, body }); setImmediate(play, this) }
    })
    return request
  } })
  const redirect = createRequest(net(request => {
    request.emit('redirect', 302, 'GET', issuer + '/authorize')
    request.emit('error', new Error('Redirect was cancelled'))
  }))
  assert.deepEqual(await redirect(origin + loginPath), { status: 302, location: issuer + '/authorize', data: null })
  assert.equal(sent[0].options.redirect, 'manual')
  assert.equal(sent[0].options.credentials, 'omit')
  const json = createRequest(net(request => {
    const response = Object.assign(new EventEmitter(), { statusCode: 200 })
    request.emit('response', response)
    response.emit('data', Buffer.from('{"ok":'))
    response.emit('data', Buffer.from('true}'))
    response.emit('end')
  }))
  assert.deepEqual((await json(issuer + '/token', { code: 'a b' })).data, { ok: true })
  assert.equal(sent[1].options.method, 'POST')
  assert.equal(sent[1].body, 'code=a+b')
  await assert.rejects(createRequest(net(() => {}), 5)(origin), /ended early/)
})

test('the Core session is stored only with OS encryption', t => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'vibe-sso-'))
  t.after(() => fs.rmSync(dir, { recursive: true }))
  const file = path.join(dir, 'core-session')
  const storage = (available, backend) => ({
    isEncryptionAvailable: () => available, getSelectedStorageBackend: () => backend,
    encryptString: text => Buffer.from(text).reverse(), decryptString: data => Buffer.from(data).reverse().toString()
  })
  const vault = createVault(file, storage(true, 'gnome_libsecret'), 'linux')
  assert.equal(vault.read(), null)
  vault.save({ access: 'secret' })
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /secret/)
  assert.deepEqual(vault.read(), { access: 'secret' })
  for (const unsafe of [storage(false), storage(true, 'basic_text')]) {
    const memory = createVault(file, unsafe, 'linux')
    assert.equal(memory.read(), null)
    memory.save({ access: 'secret' })
    assert.equal(fs.existsSync(file), false)
  }
  vault.save({ access: 'secret' })
  vault.save(null)
  assert.equal(fs.existsSync(file), false)
})

test('Core settings are optional, validated and scoped to one workspace', t => {
  const { settings, client, discovery } = service.auth.coreSSO
  const { coreOrigin, ssoClientId } = migrate({})
  assert.deepEqual({ coreOrigin, ssoClientId }, settings)
  assert.equal(discovery.loginUrl, loginPath)
  assert.equal(client.pkce, 'S256')
  assert.equal(migrate({ coreOrigin: issuer + '/' }).coreOrigin, issuer)
  assert.equal(migrate({ coreOrigin: 'http://core.blasto.dev' }).coreOrigin, null)
  assert.equal(migrate({ ssoClientId: 'my-desktop' }).ssoClientId, 'my-desktop')
  for (const bad of ['', 'a b', '-x', 7, null]) {
    assert.equal(migrate({ ssoClientId: bad }).ssoClientId, clientId)
  }
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'vibe-sso-'))
  t.after(() => fs.rmSync(dir, { recursive: true }))
  const store = createStore(path.join(dir, 'settings.json'))
  store.save({ coreOrigin: issuer, ssoClientId: 'my-desktop' })
  store.connect(origin)
  assert.equal(store.get().coreOrigin, issuer)
  assert.deepEqual(store.coreFor(origin), { coreOrigin: issuer, ssoClientId: 'my-desktop' })
  assert.deepEqual(store.coreFor('https://other.example'), { coreOrigin: null, ssoClientId: clientId })
  store.connect('https://other.example')
  assert.equal(store.get().coreOrigin, null)
  assert.equal(store.get().ssoClientId, clientId)
})

test('a QR session without an ID token renews with the same person and still signs out of Core', async () => {
  const core = servers({ [issuer + '/revoke']: () => ({ status: 200, data: { ok: true } }) })
  const { sso } = manager(core)
  assert.equal(sso.restore(saved({ idToken: null })), true)
  assert.equal(await sso.signOut(), true)
  assert.deepEqual(core.calls, [[issuer + '/revoke', { token: 'old' }]])
  const renewing = manager(servers(), { session: saved({ idToken: null, expires: 0 }) })
  assert.equal(await renewing.sso.token(), 'access1')
  assert.equal(renewing.sso.snapshot().sub, 'owner')
  const refused = manager(servers({ [issuer + '/revoke']: () => ({ status: 302 }) }), { session: saved({ idToken: null }) })
  assert.equal(await refused.sso.signOut(), false)
})

test('a renewal is marked and a refused one names the session that ended', async () => {
  const session = saved({ expires: 0 })
  const run = async (core, newer) => {
    const calls = []
    const state = manager(core, { hooks: {
      vault: { read: () => session, save: (value, details) => calls.push([value?.access ?? null, details]) }, newer, patience: 0
    } })
    await state.sso.token()
    return calls
  }
  const theirs = { access: 'theirs', refresh: 'their-refresh', expires: Date.now() + 300000 }
  assert.deepEqual(await run(servers(), () => theirs), [['theirs', { renewed: true, ended: null }]])
  const refused = servers({ [issuer + '/token']: () => ({ status: 400, data: { error: 'invalid_grant' } }) })
  assert.deepEqual(await run(refused, () => undefined), [[null, { renewed: false, ended: session }]])
  // An account switch made in another app stays, because a renewal does not make its account active.
  const main = fs.readFileSync('src/main/index.js', 'utf8')
  assert.match(main, /persistAccount\(value, !renewed\)/)
})

test('tokens that another Blasto app renewed are used instead of signing everyone out', async () => {
  const fresh = { access: 'theirs', refresh: 'their-refresh', expires: Date.now() + 300000 }
  const refused = () => servers({ [issuer + '/token']: () => ({ status: 400, data: { error: 'invalid_grant' } }) })
  const early = servers()
  const first = manager(early, { session: saved({ expires: 0 }), hooks: { newer: () => fresh } })
  assert.equal(await first.sso.token(), 'theirs')
  assert.equal(early.count(issuer + '/token'), 0)
  // The other app saves its tokens only after Core has refused this one.
  let asked = 0
  const late = manager(refused(), { session: saved({ expires: 0 }), hooks: { newer: () => asked++ ? fresh : undefined } })
  assert.equal(await late.sso.token(), 'theirs')
  assert.equal(late.saved.includes(null), false)
  for (const hooks of [{ newer: () => null, patience: 60000 }, { newer: () => undefined, patience: 0 }]) {
    const ended = manager(refused(), { session: saved({ expires: 0 }), hooks })
    assert.equal(await ended.sso.token(), null)
    assert.deepEqual(ended.saved, [null])
  }
})

test('a renewal that finishes after an account switch keeps its tokens and does not block the new account', async () => {
  let release
  const held = new Promise(resolve => { release = resolve })
  const core = servers({ [issuer + '/token']: async (_, { refresh_token: spent }) => {
    if (spent === 'old-refresh') await held
    return { status: 200, data: {
      access_token: spent + '-access', refresh_token: spent + '-next', token_type: 'Bearer', expires_in: 300,
      id_token: idToken({ iss: issuer, aud: clientId, azp: clientId, sub: spent === 'old-refresh' ? 'owner' : 'other', exp: Date.now() / 1000 + 300 })
    } }
  } })
  const kept = []
  const { sso } = manager(core, {
    session: saved({ expires: 0 }), hooks: { keep: (next, spent) => kept.push([spent, next.sub, next.access, next.refresh]) }
  })
  const first = sso.token()
  assert.equal(sso.restore(saved({ sub: 'other', refresh: 'other-refresh', expires: 0 })), true)
  assert.equal(await sso.token(), 'other-refresh-access')
  assert.deepEqual(kept, [])
  release()
  assert.equal(await first, null)
  assert.deepEqual(kept, [['old-refresh', 'owner', 'old-refresh-access', 'old-refresh-next']])
  assert.equal(sso.snapshot().sub, 'other')
})

test('returning to an account whose renewal is still running does not spend its token twice', async () => {
  let release
  const held = new Promise(resolve => { release = resolve })
  const spent = []
  const core = servers({ [issuer + '/token']: async (_, { refresh_token: value }) => {
    spent.push(value)
    if (value === 'old-refresh') await held
    return { status: 200, data: {
      access_token: value + '-access', refresh_token: value + '-next', token_type: 'Bearer', expires_in: 300,
      id_token: idToken({ iss: issuer, aud: clientId, azp: clientId, sub: value === 'old-refresh' ? 'owner' : 'other', exp: Date.now() / 1000 + 300 })
    } }
  } })
  const kept = []
  const { sso } = manager(core, { session: saved({ expires: 0 }), hooks: { keep: (...args) => kept.push(args) } })
  const first = sso.token()
  assert.equal(sso.restore(saved({ sub: 'other', refresh: 'other-refresh', expires: 0 })), true)
  assert.equal(await sso.token(), 'other-refresh-access')
  assert.equal(sso.restore(saved({ expires: 0 })), true)
  const second = sso.token()
  release()
  assert.deepEqual(await Promise.all([first, second]), ['old-refresh-access', 'old-refresh-access'])
  assert.deepEqual(spent, ['old-refresh', 'other-refresh'])
  assert.deepEqual(kept, [])
  assert.equal(sso.snapshot().refresh, 'old-refresh-next')
})
