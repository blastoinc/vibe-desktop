const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { parse } = require('yaml')
const { catalogs, locales, translator, negotiate, dateTime } = require('../src/shared/i18n')
const { CANVAS } = require('../src/shared/theme')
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
  assert.match(translator('es')('health', { time: '12:40' }), /12:40/)
})

test('user-facing copy has no em dashes', () => {
  for (const [language, catalog] of Object.entries(catalogs)) {
    for (const [key, value] of Object.entries(catalog)) assert.doesNotMatch(value, /\u2014/, language + '.' + key)
  }
  for (const name of ['shell', 'switcher', 'find']) {
    for (const type of ['html', 'js', 'css']) {
      const file = 'src/renderer/' + name + '.' + type
      if (fs.existsSync(file)) assert.doesNotMatch(read(file), /\u2014/, file)
    }
  }
})

test('Spanish copy uses formal usted and reserves em dashes for empty values', () => {
  const markers = [
    'tú|tus?|ti|contigo|tuy[oa]s?|te',
    'puedes|quieres|tienes|decides|necesitas|debes|sabes|haces|eliges|cambias|cambiáis|suscribes|solicitaste',
    'digas|puedas|quieras|tengas|hagas|necesites|inténtalo|pruébalo|conéctate|haz|pon'
  ].join('|')
  const informal = new RegExp(String.raw`(?<![\p{L}\p{N}_])(?:${markers})(?![\p{L}\p{N}_])`, 'iu')
  // Check clause openings so third-person statements like "Blasto Vibe usa …" stay valid.
  const commands = [
    'empieza|crea|elige|configura|contacta|instala|abre|selecciona|escribe|revisa|guarda|pulsa|usa|vuelve',
    'lee|descubre|conoce|conecta|activa|cambia|añade|agrega|envía|ejecuta|conserva|toma|observa|espera',
    'termina|ahorra|inicia|comprueba|introduce|restablece|continúa',
    // Require an object to distinguish commands from labels like "Descarga interrumpida".
    String.raw`(?:prueba|descarga|consulta)\s+(?:el|la|los|las|un|una|este|esta|su|sus|Blasto)`
  ].join('|')
  const command = new RegExp(String.raw`(?:^|[.!?…:·¡¿,;])\s*(?:${commands})(?![\p{L}\p{N}_])`, 'iu')

  function check(source, value) {
    const copy = value.normalize().trim()
    for (const pattern of [informal, command]) {
      assert.doesNotMatch(copy, pattern, `${source} should use usted: ${value}`)
    }
    if (!/^(?:(?:\{\w+\}|\{\{\w+\}\})\s*·\s*)?—$/u.test(copy)) {
      assert.doesNotMatch(copy, /—/u, `${source} contains an em dash: ${value}`)
    }
  }

  for (const [key, value] of Object.entries(catalogs.es)) check(`es.${key}`, value)
  for (const name of fs.readdirSync('build/es.lproj')) {
    if (!name.endsWith('.strings')) continue
    const file = path.join('build/es.lproj', name)
    for (const [, value] of read(file).matchAll(/=\s*"((?:[^"\\]|\\.)*)"\s*;/g)) check(file, value)
  }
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
  assert.equal(spec.workspace.defaultUrl, null)
  assert.equal(require('../src/main/store').DEFAULT, '')
  assert.deepEqual(spec.theme.preference, ['system', 'light', 'dark'])
  assert.equal(spec.theme.light, 'Warm Light')
  assert.equal(spec.theme.dark, 'Focused Dark')
  const blastospec = JSON.parse(read('spec/service.blastospec'))
  const { theme } = blastospec
  assert.deepEqual(theme.canvas, CANVAS)
  assert.deepEqual([theme.default, theme.light, theme.dark], [spec.theme.default, spec.theme.light, spec.theme.dark])
  assert.deepEqual(blastospec.views, spec.workspace.views)
  assert.deepEqual(blastospec.deepLinks, spec.deepLinks.routes)
  assert.deepEqual(blastospec.navigate.map(item => item.route), spec.workspace.views)
  const switcherSpec = JSON.parse(read('spec/switcher.blastospec'))
  assert.ok(switcherSpec.policy.some(rule => rule.includes('/ideas') && rule.includes('/context')))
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

test('packaged icons are Blasto Vibe assets wired through electron-builder', () => {
  const config = parse(read('electron-builder.yml'))
  assert.equal(config.icon, 'build/icon.png')
  assert.equal(config.mac.icon, 'build/icon.png')
  assert.equal(config.win.icon, 'build/icon.png')
  assert.equal(config.linux.icon, 'build/icon.png')
  assert.equal(config.mac.hardenedRuntime, true)
  const vibe = fs.readFileSync('assets/repo-icons/vibe.svg', 'utf8')
  for (const name of ['command-center', 'core', 'pulse', 'bots', 'admin']) {
    assert.notEqual(vibe, fs.readFileSync('assets/repo-icons/' + name + '.svg', 'utf8'))
  }
  assert.match(read('assets/icon.svg'), /M85 255h66l47-113/)
  assert.match(read('scripts/generate-icons.js'), /generate\(512, 'build\/icon.png'\)/)
  assert.ok(fs.existsSync('assets/tray-icon.png'))
  assert.ok(fs.existsSync('assets/icon-256.png'))
})

test('repository branding hygiene', () => {
  const banned = new RegExp([['blasto', '333'], ['fore', 'man']].map(parts => parts.join('')).join('|'), 'i')
  function scan(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (['node_modules', 'dist', 'dist-app', '.git', 'package-lock.json'].includes(entry.name)) continue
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
