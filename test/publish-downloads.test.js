const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { execFileSync } = require('node:child_process')
const { site, feeds, latest, checksums, checkRelease, checkLinks } = require('../scripts/publish-downloads')

const version = '1.2.3'
const copies = latest(version)
const packages = Object.values(copies)
const pick = ending => packages.find(name => name.endsWith(ending))
const describe = (...names) => `version: ${version}\nfiles:\n` + names.map(name =>
  `  - url: ${name}\n    sha512: ${createHash('sha512').update(name).digest('base64')}\n    size: 1\n`).join('') +
  `path: ${names[0]}\n`

// The files of a signed run, before Draft release adds the copies and the signed list.
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'downloads-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const home = path.join(root, 'home'), dir = path.join(root, 'release')
  fs.mkdirSync(home, { mode: 0o700 })
  fs.mkdirSync(dir)
  const gpg = (...args) => execFileSync('gpg', ['--homedir', home, '--batch', '--pinentry-mode', 'loopback', '--passphrase', 'secret', ...args],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  t.after(() => execFileSync('gpgconf', ['--homedir', home, '--kill', 'all']))
  gpg('--quick-gen-key', 'Release test', 'ed25519', 'sign', '1d')
  const env = {
    LINUX_GPG_PRIVATE_KEY: gpg('--armor', '--export-secret-keys'), LINUX_GPG_PASSPHRASE: 'secret',
    LINUX_GPG_FINGERPRINT: gpg('--with-colons', '--list-keys').match(/^fpr:+([0-9A-F]+):/m)[1]
  }
  fs.writeFileSync(path.join(dir, 'blasto-release-key.asc'), gpg('--armor', '--export'))
  for (const name of packages) {
    fs.writeFileSync(path.join(dir, name), name)
    if (/\.(AppImage|deb)$/.test(name)) gpg('--armor', '--detach-sign', path.join(dir, name))
  }
  for (const name of feeds) fs.writeFileSync(path.join(dir, name), describe(...packages))
  // Signs the list alone, like a release from before the copies existed.
  const signList = names => {
    const sums = path.join(dir, 'SHA256SUMS')
    fs.writeFileSync(sums, names.map(name => execFileSync('sha256sum', [name], { cwd: dir, encoding: 'utf8' })).join(''))
    gpg('--yes', '--armor', '--detach-sign', sums)
  }
  return { dir, env, signList }
}

const linux = { skip: process.platform !== 'linux' }
test('a release holds a signed copy of each package under the name of its download link', linux, t => {
  const { dir, env } = fixture(t)
  checksums(dir, version, env)
  checkRelease(dir, version, env)
  const list = fs.readFileSync(path.join(dir, 'SHA256SUMS'), 'utf8')
  for (const [name, source] of Object.entries(copies)) {
    assert.equal(fs.readFileSync(path.join(dir, name), 'utf8'), source)
    assert.ok(list.includes('  ' + name + '\n'), name)
  }
  // Running it again makes new copies, so an old one never stays.
  fs.writeFileSync(path.join(dir, Object.keys(copies)[0]), 'old')
  checksums(dir, version, env)
  checkRelease(dir, version, env)
})

test('publishing refuses a draft that was signed before the copies existed', linux, t => {
  const { dir, env, signList } = fixture(t)
  const names = fs.readdirSync(dir)
  assert.throws(() => checkRelease(dir, version, env), /no signed SHA256SUMS.*Draft release/)
  signList(names)
  assert.throws(() => checkRelease(dir, version, env), /signed without .*Build and sign a new version/)
  // Adding the files afterwards does not help, because the signature does not cover them.
  for (const [name, source] of Object.entries(copies)) fs.copyFileSync(path.join(dir, source), path.join(dir, name))
  assert.throws(() => checkRelease(dir, version, env), /signed without/)
})

test('publishing refuses a wrong key, a changed file, an extra file and a missing or unsigned package', linux, t => {
  const { dir, env, signList } = fixture(t)
  checksums(dir, version, env)
  const check = () => checkRelease(dir, version, env)
  assert.throws(() => checkRelease(dir, version, { LINUX_GPG_FINGERPRINT: 'A'.repeat(40) }), /Unexpected signing key/)
  assert.throws(() => checkRelease(dir, version, {}), /LINUX_GPG_FINGERPRINT/)
  assert.throws(() => checkRelease(dir, '../1.2.3', env), /Enter a version/)
  const dmg = pick('.dmg')
  fs.writeFileSync(path.join(dir, dmg), 'rebuilt')
  assert.throws(check, /Checksum differs/)
  signList(fs.readdirSync(dir).filter(name => !name.startsWith('SHA256SUMS')))
  assert.throws(check, new RegExp('is not a copy of ' + dmg.replaceAll('.', '\\.')))
  fs.writeFileSync(path.join(dir, dmg), dmg)
  checksums(dir, version, env)
  check()

  fs.writeFileSync(path.join(dir, 'extra.exe'), 'extra')
  assert.throws(check, /SHA256SUMS does not list extra\.exe/)
  fs.rmSync(path.join(dir, 'extra.exe'))
  fs.appendFileSync(path.join(dir, 'SHA256SUMS'), '0'.repeat(64) + '  other\n')
  assert.throws(check)
  checksums(dir, version, env)
  check()

  const deb = pick('.deb')
  fs.rmSync(path.join(dir, deb + '.asc'))
  assert.throws(() => checksums(dir, version, env))
  fs.rmSync(path.join(dir, deb))
  assert.throws(() => checksums(dir, version, env), error => error.message.includes('The release has no ' + deb))
})

test('publishing refuses update files that installed apps could not use', linux, t => {
  const { dir, env } = fixture(t)
  const exe = pick('.exe'), dmg = pick('.dmg')
  const wrong = name => describe(...packages).replace(new RegExp('(' + name + '\\s+sha512: )\\S+'), '$1wrong')
  for (const [text, problem] of [
    [describe(...packages).replace(version, '1.2.2'), /does not describe version 1\.2\.3/],
    [wrong(exe), /wrong checksum for/],
    [describe('missing.exe'), /names missing\.exe, which is not in the release/],
    ['version: 1.2.3\n', /does not describe version/]
  ]) for (const name of feeds) {
    fs.writeFileSync(path.join(dir, name), text)
    checksums(dir, version, env)
    assert.throws(() => checkRelease(dir, version, env), problem)
    fs.writeFileSync(path.join(dir, name), describe(...packages))
  }
  // Notarization changes the disk image after its entry is written, and updates do not use it.
  fs.writeFileSync(path.join(dir, feeds[1]), wrong(dmg))
  checksums(dir, version, env)
  checkRelease(dir, version, env)
})

test('the public links must serve the published files', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'links-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const names = [...Object.keys(copies), 'SHA256SUMS', 'SHA256SUMS.asc', ...feeds]
  for (const name of names) fs.writeFileSync(path.join(dir, name), name)
  const asked = []
  const answer = async (url, { method }) => {
    asked.push(method + ' ' + url)
    const name = path.posix.basename(url)
    return new Response(method === 'HEAD' ? null : name, { headers: { 'content-length': String(name.length) } })
  }
  await checkLinks(dir, version, { request: answer })
  assert.deepEqual(asked, names.map(name => (name in copies ? 'HEAD ' : 'GET ') + site + '/latest/download/' + name))
  // GitHub can take a moment to move the links.
  let tries = 0
  await checkLinks(dir, version, { pause: 0, request: (...args) => ++tries === 1 ? new Response(null, { status: 404 }) : answer(...args) })
  const fast = { tries: 2, pause: 0 }
  await assert.rejects(checkLinks(dir, version, { ...fast, request: async () => new Response(null, { status: 404 }) }), /answers 404.*repository is public/)
  await assert.rejects(checkLinks(dir, version, { ...fast, request: async () => { throw Error('ENOTFOUND') } }), /ENOTFOUND/)
  // The links still lead to the version before.
  await assert.rejects(checkLinks(dir, version, { ...fast,
    request: async (url, options) => options.method === 'HEAD' ? answer(url, options) : new Response('older') }),
  /SHA256SUMS does not serve version 1\.2\.3/)
  await assert.rejects(checkLinks(dir, version, { ...fast, request: async () => new Response(null, { headers: { 'content-length': '1' } }) }),
    /does not serve version/)
})

test('the public names match the spec and only a started workflow drafts or publishes', () => {
  const { downloads } = require('../spec/service.json').distribution
  assert.equal(site, 'https://github.com/blastoinc/vibe-desktop/releases')
  assert.equal(downloads.address, site + '/latest/download/')
  assert.deepEqual(downloads.latest, Object.keys(copies))
  const builder = fs.readFileSync('electron-builder.yml', 'utf8')
  // Installed apps keep the update address that they were built with.
  assert.match(builder, /^publish:\r?\n  provider: github\r?\n  owner: blastoinc\r?\n  repo: vibe-desktop\r?$/m)
  const read = name => fs.readFileSync(`.github/workflows/${name}.yml`, 'utf8').replace(/\r/g, '')
  for (const name of ['draft-release', 'publish-download']) {
    const workflow = read(name)
    assert.match(workflow, /^on:\n  workflow_dispatch:\n/m)
    assert.doesNotMatch(workflow, /^  (push|pull_request|schedule|workflow_run):/m)
    assert.doesNotMatch(workflow, /\baws\b|R2_|secrets\.\w*TOKEN/)
  }
  assert.match(read('draft-release'), /publish-downloads\.js checksums release/)
  // The checks come first, then the release becomes public, then the links are tried.
  const workflow = read('publish-download')
  const steps = ['--jq .private', 'gh release download', 'publish-downloads.js verify', 'gh release edit', 'publish-downloads.js links']
    .map(text => workflow.indexOf(text))
  assert.ok(steps.every((at, i) => at > (steps[i - 1] ?? 0)), String(steps))
  assert.match(workflow, /--draft=false --prerelease=false --latest/)
})
