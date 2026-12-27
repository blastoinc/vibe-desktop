const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { normalizeBlastoUrl, workspaceOrigin } = require('../src/main/security')
const { sharedDir, sharedFile, createSharedAccounts, accountId } = require('../src/main/shared-accounts')
const { migrate } = require('../src/main/store')

test('Blasto URLs normalize bare hosts and allow explicit loopback HTTP', () => {
  assert.equal(normalizeBlastoUrl('vibe.customer.test'), 'https://vibe.customer.test')
  assert.equal(normalizeBlastoUrl('https://vibe.customer.test/'), 'https://vibe.customer.test')
  assert.equal(normalizeBlastoUrl('http://localhost:3000'), 'http://localhost:3000')
  assert.equal(normalizeBlastoUrl('http://127.0.0.1'), 'http://127.0.0.1')
  assert.equal(normalizeBlastoUrl('http://example.com'), null)
  assert.equal(normalizeBlastoUrl(''), null)
  assert.equal(workspaceOrigin('http://localhost:8080'), 'http://localhost:8080')
  assert.equal(migrate().workspace, '')
  assert.equal(migrate().configured, false)
  assert.equal(migrate().lastBlastoUrl, '')
})

test('shared account paths follow the OS Blasto directory and the test override', () => {
  const home = '/Users/chris'
  assert.equal(sharedDir({}, 'darwin', home), path.join(home, 'Library', 'Application Support', 'Blasto'))
  assert.equal(sharedFile({}, 'darwin', home), path.join(home, 'Library', 'Application Support', 'Blasto', 'shared-accounts.json'))
  assert.equal(sharedDir({ APPDATA: '/tmp/appdata' }, 'win32', home), path.join('/tmp/appdata', 'Blasto'))
  assert.equal(sharedDir({ XDG_CONFIG_HOME: '/tmp/xdg' }, 'linux', home), path.join('/tmp/xdg', 'Blasto'))
  assert.equal(sharedDir({}, 'linux', home), path.join(home, '.config', 'Blasto'))
  assert.equal(sharedFile({ BLASTO_SHARED_ACCOUNTS_PATH: '/tmp/custom/accounts.json' }, 'linux', home),
    path.resolve('/tmp/custom/accounts.json'))
})

test('shared accounts encrypt tokens, keep schema version 1 and switch the active account', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blasto-accounts-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'shared-accounts.json')
  const store = createSharedAccounts({ file })
  const first = store.upsert({
    baseUrl: 'https://one.example', coreUrl: 'https://core.example', email: 'ada@example.test',
    displayName: 'Ada', avatarUrl: null,
    tokens: { accessToken: 'access-one', refreshToken: 'refresh-one', idToken: 'id-one', expiresAt: 10 }
  })
  assert.equal(first.schemaVersion, 1)
  assert.equal(first.activeAccountId, accountId('https://one.example', 'ada@example.test'))
  const disk = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.equal(disk.schemaVersion, 1)
  assert.match(disk.accounts[0].tokens.accessToken, /^enc:v1:/)
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /access-one|refresh-one|id-one/)
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(dir).mode & 0o777, 0o700)
    assert.equal(fs.statSync(file).mode & 0o777, 0o600)
    assert.equal(fs.statSync(path.join(dir, 'shared-accounts.key')).mode & 0o777, 0o600)
  }
  assert.equal(fs.readFileSync(path.join(dir, 'shared-accounts.key')).length, 32)
  store.upsert({
    baseUrl: 'https://two.example', coreUrl: 'https://core.example', email: 'grace@example.test',
    displayName: 'Grace', tokens: { accessToken: 'access-two', refreshToken: 'refresh-two', expiresAt: 20 }
  })
  assert.equal(store.snapshot().accounts.length, 2)
  const switched = store.setActive(accountId('https://one.example', 'ada@example.test'))
  assert.equal(switched.email, 'ada@example.test')
  assert.equal(store.active().tokens.accessToken, 'access-one')
  const again = createSharedAccounts({ file })
  assert.equal(again.active().tokens.refreshToken, 'refresh-one')
  again.remove(again.active().id)
  assert.equal(again.snapshot().accounts.length, 1)
  again.clear()
  assert.deepEqual(again.snapshot(), { schemaVersion: 1, activeAccountId: null, accounts: [] })
})

test('shared account mutations reload under a lock so concurrent apps keep both writes', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blasto-accounts-lock-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'shared-accounts.json')
  const first = createSharedAccounts({ file })
  const second = createSharedAccounts({ file })
  first.upsert({
    baseUrl: 'https://one.example', coreUrl: 'https://core.example', email: 'ada@example.test',
    displayName: 'Ada', tokens: { accessToken: 'access-one', refreshToken: 'refresh-one', expiresAt: 10 }
  })
  second.upsert({
    baseUrl: 'https://two.example', coreUrl: 'https://core.example', email: 'grace@example.test',
    displayName: 'Grace', tokens: { accessToken: 'access-two', refreshToken: 'refresh-two', expiresAt: 20 }
  })
  first.load()
  assert.equal(first.snapshot().accounts.length, 2)
  assert.deepEqual(first.snapshot().accounts.map(item => item.email).sort(), ['ada@example.test', 'grace@example.test'])
})

test('accounts from other Blasto apps survive a change made in Vibe', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blasto-accounts-shared-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'shared-accounts.json')
  const store = createSharedAccounts({ file })
  const ada = {
    baseUrl: 'https://one.example', coreUrl: 'https://core.example', email: 'ada@example.test',
    displayName: 'Ada', tokens: { accessToken: 'access-one', refreshToken: 'refresh-one', idToken: 'id-one', expiresAt: 10 }
  }
  store.upsert(ada)
  const disk = JSON.parse(fs.readFileSync(file, 'utf8'))
  disk.accounts[0].surface = 'desktop'
  disk.accounts[0].tokens.expiresAt = '2030-01-01T00:00:00.000Z'
  const other = { id: 'node|ada', baseUrl: 'http://core.lan', tokens: { sessionCookie: 'enc:v1:a:b:c' } }
  disk.accounts.push(other)
  disk.activeAccountId = other.id
  fs.writeFileSync(file, JSON.stringify(disk))
  store.load()
  assert.equal(store.active().tokens.expiresAt, Date.parse('2030-01-01T00:00:00.000Z'))
  store.upsert({ ...ada, baseUrl: 'https://two.example' }, false)
  let saved = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.deepEqual(saved.accounts.find(account => account.id === other.id), other)
  assert.equal(saved.accounts.find(account => account.baseUrl === ada.baseUrl).surface, 'desktop')
  assert.equal(saved.activeAccountId, other.id)
  store.setActive(accountId(ada.baseUrl, ada.email))
  saved = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.equal(saved.accounts.length, 3)
  assert.equal(saved.activeAccountId, accountId(ada.baseUrl, ada.email))
})

test('a key file that another app is still writing is waited for, but not one it abandoned', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blasto-accounts-'))
  const file = path.join(dir, 'shared-accounts.json'), keyFile = path.join(dir, 'shared-accounts.key')
  const account = {
    baseUrl: 'https://one.example.test', coreUrl: 'https://core.example.test', email: 'ada@example.test', sub: 'ada',
    subject: 'ada', id: 'https://one.example.test|ada@example.test', tokens: { accessToken: 'one', refreshToken: 'two', expiresAt: Date.now() }
  }
  const key = require('node:crypto').randomBytes(32)
  fs.writeFileSync(keyFile, '')
  const writer = require('node:child_process').spawn(process.execPath,
    ['-e', "setTimeout(() => require('node:fs').writeFileSync(process.argv[1], Buffer.from(process.argv[2], 'hex')), 100)",
      keyFile, key.toString('hex')])
  t.after(() => writer.kill())
  createSharedAccounts({ file }).upsert(account)
  assert.deepEqual(fs.readFileSync(keyFile), key)
  assert.equal(createSharedAccounts({ file }).active().tokens.accessToken, 'one')
  fs.writeFileSync(keyFile, '')
  const old = new Date(Date.now() - 60000)
  fs.utimesSync(keyFile, old, old)
  const started = Date.now()
  assert.throws(() => createSharedAccounts({ file }).upsert(account))
  assert.ok(Date.now() - started < 4000)
})

test('tokens renewed for an account that is no longer open are saved without opening it', t => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'blasto-accounts-')), 'shared-accounts.json')
  const store = createSharedAccounts({ file })
  const make = name => ({
    id: 'https://one.example.test|' + name, baseUrl: 'https://one.example.test', coreUrl: 'https://core.example.test', email: name,
    displayName: name, avatarUrl: '', sub: name, subject: name, clientId: 'first-app',
    tokens: { accessToken: name + '-access', refreshToken: name + '-refresh', expiresAt: 1000 }
  })
  store.upsert(make('ada@example.test'))
  store.upsert(make('bob@example.test'))
  const read = () => {
    const fresh = createSharedAccounts({ file })
    return [fresh.active().email, fresh.snapshot().accounts.find(account => account.email === 'ada@example.test')]
  }
  const renewed = { access: 'new', refresh: 'next', idToken: 'id', expires: Date.now() + 300000, clientId: 'second-app' }
  store.renew('unknown', renewed)
  store.renew(null, renewed)
  assert.equal(read()[1].tokens.accessToken, 'ada@example.test-access')
  store.renew('ada@example.test-refresh', renewed)
  const [active, ada] = read()
  assert.equal(active, 'bob@example.test')
  assert.deepEqual([ada.tokens.accessToken, ada.tokens.refreshToken, ada.tokens.idToken, ada.clientId], ['new', 'next', 'id', 'second-app'])
  // Newer tokens and a removed account both stay as they are.
  store.renew('ada@example.test-refresh', { ...renewed, access: 'late' })
  assert.equal(read()[1].tokens.accessToken, 'new')
  store.remove(ada.id)
  store.renew('next', renewed)
  assert.equal(read()[1], undefined)
})
