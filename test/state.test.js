const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { migrate, startup, DEFAULT, createStore } = require('../src/main/store')
const { discover, capabilities } = require('../src/main/discovery')
const ORIGIN = 'https://team.example'

test('migration, sanitization and newer schema protection', () => {
  const bounds = { x: -1100, y: 0, width: 1000, height: 600 }
  const data = migrate({ version: 1, serverUrl: 'https://one.example/', language: 'es', theme: 'purple',
    recentWorkspaces: [ORIGIN, 'http://bad', ORIGIN], projects: ['a', '../b', 'a'], bounds })
  assert.equal(data.workspace, 'https://one.example')
  assert.equal(data.configured, true)
  assert.equal(data.theme, 'system')
  assert.equal(data.theme_preference, 'system')
  assert.equal(data.language, 'es')
  assert.equal(migrate({ theme: 'dark' }).theme_preference, 'dark')
  assert.equal(migrate({ theme_preference: 'light', theme: 'dark' }).theme, 'light')
  assert.deepEqual(data.bounds, bounds)
  assert.deepEqual(data.recentWorkspaces, [ORIGIN])
  assert.deepEqual(data.projects, ['a'])
  assert.deepEqual(migrate(data), data)
  assert.throws(() => migrate({ version: 3 }))
  assert.equal(migrate().configured, false)
  assert.equal(migrate().workspace, DEFAULT)
  assert.equal(DEFAULT, '')
})

test('rapid unclean starts enter persistent recovery and clean starts do not', () => {
  let state = migrate()
  for (const time of [0, 10000, 20000]) {
    state = { ...state, ...startup(state, time) }
    assert.equal(state.recovery, false)
  }
  assert.equal(startup(state, 30001).recovery, false)
  state = startup(state, 30000)
  assert.equal(state.recovery, true)
  assert.equal(startup(state, 99999).recovery, true)
  assert.equal(startup(migrate(), 99999).recovery, false)
})

test('persistent settings, scoped projects, bounded history and reset', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vibe-'))
  t.after(() => fs.rmSync(dir, { recursive: true }))
  const file = path.join(dir, 'settings.json')
  fs.writeFileSync(file, '{')
  const store = createStore(file)
  store.connect(ORIGIN)
  store.save({ projects: ['one'], theme: 'dark', language: 'es' })
  assert.equal(store.get().theme_preference, 'dark')
  store.save({ theme_preference: 'light' })
  assert.equal(store.get().theme, 'light')
  assert.deepEqual(createStore(file).get(), store.get())
  for (let i = 0; i < 10; i++) store.connect('https://team' + i + '.example')
  assert.equal(store.get().recentWorkspaces.length, 8)
  assert.deepEqual(store.get().projects, [])
  store.reset()
  assert.deepEqual(createStore(file).get(), migrate())
})

test('discovery tolerates extensions, partial failures and timeouts', async () => {
  const calls = []
  const result = await discover(ORIGIN, async (url, options) => {
    calls.push(url)
    assert.equal(options.redirect, 'error')
    assert.ok(options.signal)
    return { ok: true, json: async () => url.endsWith('health') ? { ok: true } :
      { capabilities: [...capabilities, 'future.v2'] } }
  })
  assert.deepEqual(calls, [ORIGIN + '/api/capabilities', ORIGIN + '/api/health'])
  assert.deepEqual(result, { online: true, discovered: true, supported: capabilities })
  const partial = await discover(ORIGIN, async url => {
    if (!url.endsWith('health')) throw new Error('Timeout')
    return { ok: true, json: async () => ({ status: 'ok' }) }
  })
  assert.equal(partial.online, true)
  assert.equal(partial.discovered, false)
  assert.equal((await discover(ORIGIN, async () => ({ ok: false }))).online, false)
  await assert.rejects(discover('file:///etc'))
})
