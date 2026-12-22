const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { parse } = require('yaml')
const { catalogs, locales, translator, negotiate, dateTime } = require('../src/shared/i18n')
const spec = require('../spec/service.json')
const i18n = require('../spec/i18n.json')
const read = file => fs.readFileSync(file, 'utf8')

test('catalogs match the language contract and preserve placeholders', () => {
  assert.deepEqual(locales, i18n.locales)
  const keys = Object.keys(catalogs.en).sort()
  assert.deepEqual(Object.keys(catalogs.es).sort(), keys)
  const placeholders = value => (value.match(/{{\w+}}/g) || []).sort()
  for (const key of keys) {
    assert.equal(typeof catalogs.en[key], 'string', key)
    assert.equal(typeof catalogs.es[key], 'string', key)
    assert.ok(catalogs.en[key].trim() && catalogs.es[key].trim(), key)
    assert.deepEqual(placeholders(catalogs.en[key]), placeholders(catalogs.es[key]), key)
  }
  for (const lang of Object.keys(catalogs)) {
    assert.ok(read('build/' + lang + '.lproj/InfoPlist.strings').includes(catalogs[lang].microphoneUsage))
  }
  for (const [, key] of read('src/renderer/shell.html').matchAll(/data-text="(\w+)"/g)) assert.ok(keys.includes(key), key)
  assert.match(translator('es')('health', { count: 5, time: '12:40' }), /5 .*12:40/)
})

test('BCP-47 precedence and localized date and time', () => {
  assert.equal(negotiate('es', ['en-US']), 'es')
  assert.equal(negotiate('auto', ['bad_tag', 'fr', 'es-MX', 'en-US']), 'es')
  assert.equal(negotiate('auto', ['zh-Hans']), 'en')
  const value = Date.UTC(2026, 6, 8, 16)
  for (const language of ['en', 'es']) {
    assert.equal(dateTime(language, value),
      new Intl.DateTimeFormat(locales[language], { dateStyle: 'medium', timeStyle: 'short' }).format(value))
  }
  assert.notEqual(dateTime('en', value), dateTime('es', value))
})

test('v5 contract, builder targets, provider, protocol and CI', () => {
  const config = parse(read('electron-builder.yml'))
  assert.equal(spec.id, 'vibe-desktop')
  assert.equal(spec.version, 5)
  assert.equal(i18n.version, 5)
  assert.equal(config.appId, spec.appId)
  assert.equal(config.productName, 'Blasto Vibe Desktop')
  assert.deepEqual(config.protocols[0].schemes, ['blasto-vibe'])
  assert.equal(config.mac.hardenedRuntime, true)
  assert.deepEqual(config.publish, { provider: 'github', owner: 'blastoinc', repo: 'vibe-desktop', releaseType: 'draft' })
  for (const [platform, targets] of Object.entries({ mac: ['dmg', 'zip'], win: ['nsis'], linux: ['AppImage', 'deb'] })) {
    assert.deepEqual(config[platform].target.map(item => item.target), targets)
    for (const item of config[platform].target) assert.deepEqual(item.arch, platform === 'mac' ? ['arm64', 'x64'] : ['x64'])
  }
  assert.deepEqual(spec.workspace.capabilities, require('../src/main/discovery').capabilities)
  assert.equal(spec.workspace.defaultUrl, require('../src/main/store').DEFAULT)
  for (const name of ['ci', 'release']) {
    const workflow = read('.github/workflows/' + name + '.yml')
    assert.ok(parse(workflow).jobs)
    assert.match(workflow, /npm install --no-audit --no-fund/)
    assert.match(workflow, /npm test/)
  }
})

test('PNG dimensions and signature', () => {
  for (const [file, size] of [['build/icon.png', 512], ['assets/icon-256.png', 256], ['assets/tray-icon.png', 32]]) {
    const png = fs.readFileSync(file)
    assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
    assert.equal(png.toString('ascii', 12, 16), 'IHDR')
    assert.equal(png.readUInt32BE(16), size)
    assert.equal(png.readUInt32BE(20), size)
  }
})

test('repository branding hygiene', () => {
  const banned = new RegExp([['blasto', '333'], ['fore', 'man']].map(parts => parts.join('')).join('|'), 'i')
  function scan(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (['node_modules', 'dist', '.git', 'package-lock.json'].includes(entry.name)) continue
      const file = path.join(dir, entry.name)
      assert.doesNotMatch(file, banned)
      if (entry.isDirectory()) scan(file)
      if (entry.isFile()) assert.doesNotMatch(read(file), banned, file)
    }
  }
  scan('.')
})

test('all repository JavaScript parses', () => {
  require('../scripts/check-syntax')
})
