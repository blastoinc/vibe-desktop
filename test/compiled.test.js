const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { parse } = require('yaml')
const paths = require('../src/main/paths')
const { findAsars, verifyAsar, verifyDir } = require('../scripts/verify-compiled')
const spec = require('../spec/service.json')
const { scripts } = require('../package.json')

const code = 'x'.repeat(200)
const compiled = {
  'preload-switcher.js': code, 'renderer/switcher.html': '<p>', 'renderer/switcher.js': code, 'renderer/switcher.css': code,
  'main.js': code, 'preload.js': code, 'preload-find.js': code,
  'renderer/shell.html': '<p>', 'renderer/shell.js': code, 'renderer/shell.css': code,
  'renderer/find.html': '<p>', 'renderer/find.css': code,
  ...Object.fromEntries(['geist', 'outfit'].flatMap(name => [['renderer/fonts/' + name + '.woff2', 'wOF2'], ['renderer/fonts/' + name + '-LICENSE.txt', 'license']]))
}
const packaged = {
  ...Object.fromEntries(['command-center', 'core', 'vibe', 'pulse', 'bots', 'admin'].map(id => ['assets/repo-icons/' + id + '.svg', 'svg'])),
  ...Object.fromEntries(Object.entries(compiled).map(([name, content]) => ['dist-app/' + name, content])),
  'package.json': '{"main":"dist-app/main.js"}', 'assets/icon-256.png': 'png', 'assets/tray-icon.png': 'png'
}

function temporary(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'compiled-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function write(dir, files) {
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true })
    fs.writeFileSync(path.join(dir, name), content)
  }
  return dir
}

function asar(files) {
  const header = { files: {} }
  let offset = 0
  for (const [name, content] of Object.entries(files)) {
    const parts = name.split('/')
    const last = parts.pop()
    let node = header
    for (const part of parts) node = node.files[part] ??= { files: {} }
    node.files[last] = { size: content.length, offset: String(offset) }
    offset += content.length
  }
  const json = Buffer.from(JSON.stringify(header))
  const padded = Math.ceil(json.length / 4) * 4
  const prefix = Buffer.alloc(16 + padded)
  prefix.writeUInt32LE(4, 0)
  prefix.writeUInt32LE(8 + padded, 4)
  prefix.writeUInt32LE(4 + padded, 8)
  prefix.writeUInt32LE(json.length, 12)
  json.copy(prefix, 16)
  return Buffer.concat([prefix, Buffer.from(Object.values(files).join(''))])
}

const rejected = [
  [{ 'dist-app/main.js.map': '{}' }, /main\.js\.map/],
  [{ 'dist-app/src/main.js': code }, /src\/main\.js/],
  [{ 'dist-app/index.ts': code }, /index\.ts/],
  [{ 'dist-app/notes.txt': 'x' }, /notes\.txt/],
  [{ 'dist-app/renderer/fonts/other.ttf': 'x' }, /other\.ttf/],
  [{ 'dist-app/main.js': code + '//# sourceMappingURL=main.js.map' }, /source map reference/],
  [{ 'dist-app/main.js': 'const a = 1\n'.repeat(50) }, /not minified/]
]

test('compiled directories reject source, maps and missing entry points', t => {
  const dir = temporary(t)
  const build = (name, files) => write(path.join(dir, name), files)
  assert.deepEqual(verifyDir(build('valid', compiled)), [])
  rejected.forEach(([extra, message], index) => {
    const files = Object.fromEntries(Object.entries(extra).map(([name, content]) => [name.slice('dist-app/'.length), content]))
    assert.match(verifyDir(build('bad' + index, { ...compiled, ...files })).join(), message)
  })
  const { 'main.js': _, ...incomplete } = compiled
  assert.deepEqual(verifyDir(build('incomplete', incomplete)), ['missing dist-app/main.js'])
})

test('packaged archives contain only compiled output', t => {
  const dir = temporary(t)
  const file = path.join(dir, 'linux-unpacked/resources/app.asar')
  const check = files => {
    write(dir, { 'linux-unpacked/resources/app.asar': asar(files) })
    return verifyAsar(file)
  }
  assert.deepEqual(check(packaged), [])
  assert.deepEqual(findAsars(dir), [file])
  for (const [extra, message] of [
    ...rejected,
    [{ 'src/main/index.js': code }, /src\/main\/index\.js/],
    [{ 'spec/service.json': '{}' }, /spec\/service\.json/],
    [{ 'scripts/signing.js': code }, /scripts\/signing\.js/],
    [{ 'node_modules/semver/index.js': code }, /node_modules/],
    [{ 'package.json': '{"main":"src/main/index.js"}' }, /package\.json main/]
  ]) assert.match(check({ ...packaged, ...extra }).join(), message)
  const verify = target => execFileSync(process.execPath, ['scripts/verify-compiled.js', '--asar', target], { stdio: 'pipe' })
  assert.throws(() => verify(dir), error => error.status === 1)
  check(packaged)
  assert.match(verify(dir).toString(), /only compiled output/)
  assert.throws(() => verify(temporary(t)), error => /No app\.asar/.test(error.stderr))
})

test('packages ship the bundle and workflows verify it', () => {
  const config = parse(fs.readFileSync('electron-builder.yml', 'utf8'))
  assert.equal(config.asar, true)
  assert.equal(config.extraMetadata.main, spec.distribution.entry)
  assert.deepEqual(config.files.filter(pattern => !pattern.startsWith('!')), spec.distribution.contents)
  for (const name of ['build', 'build:signed']) assert.match(scripts[name], /^npm run bundle && electron-builder /)
  const steps = (name, job) => parse(fs.readFileSync(`.github/workflows/${name}.yml`, 'utf8')).jobs[job].steps
  const ci = steps('ci', 'verify').map(step => step.run)
  assert.ok(ci.indexOf('npm run bundle') < ci.indexOf('node scripts/verify-compiled.js --dir dist-app'))
  assert.ok(ci.includes('npm run bundle'))
  const release = steps('release', 'package')
  const verify = release.findIndex(step => step.run === 'node scripts/verify-compiled.js --dir dist-app --asar dist')
  assert.equal(release[verify].if, undefined)
  assert.match(release[verify + 1].uses, /^actions\/upload-artifact@/)
})

test('development paths resolve to source files', () => {
  for (const file of [paths.switcher, paths.switcherPreload, paths.shell, paths.find, paths.preload, paths.findPreload, paths.asset('tray-icon.png')]) {
    assert.ok(fs.existsSync(file), file)
  }
})
