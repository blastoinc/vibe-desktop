const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { execFileSync } = require('node:child_process')
const { folder, feeds, latest, checksums, publish, checkLinks } = require('../scripts/publish-downloads')

const version = '1.2.3'
const packages = Object.values(latest(version))
const feedText = names => `version: ${version}\nfiles:\n` + names.map(name =>
  `  - url: ${name}\n    sha512: ${createHash('sha512').update(name).digest('base64')}\n    size: 1\n`).join('') +
  `path: ${names[0]}\n`

// The files of a signed run and a bucket kept in memory.
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'downloads-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const home = path.join(root, 'home'), dir = path.join(root, 'release')
  fs.mkdirSync(home, { mode: 0o700 })
  fs.mkdirSync(dir)
  const gpg = (...args) => execFileSync('gpg', ['--homedir', home, '--batch', '--pinentry-mode', 'loopback', '--passphrase', 'secret', ...args],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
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
  execFileSync('gpgconf', ['--homedir', home, '--kill', 'all'])
  for (const name of feeds) fs.writeFileSync(path.join(dir, name), feedText(packages))
  const objects = new Map(), uploads = []
  const run = (action, ...args) => {
    const option = name => args[args.indexOf(name) + 1]
    const key = option('--key')
    if (action === 'get-object') {
      if (!objects.has(key)) return { ok: false, problem: 'An error occurred (NoSuchKey) when calling the GetObject operation' }
      fs.writeFileSync(args.at(-1), objects.get(key).body)
      return { ok: true }
    }
    uploads.push(key)
    objects.set(key, { body: fs.readFileSync(option('--body'), 'utf8'), cache: option('--cache-control'), args })
    return { ok: true }
  }
  return { dir, env, objects, uploads, run }
}

const linux = { skip: process.platform !== 'linux' }
test('publishing uploads a version once and then moves the public links', linux, t => {
  const { dir, env, objects, uploads, run } = fixture(t)
  checksums(dir, version, env)
  publish(dir, version, env, run)
  const [name, source] = Object.entries(latest(version))[0]
  const current = objects.get(`${folder}/latest/${name}`)
  assert.equal(current.body, source)
  assert.equal(current.cache, 'no-cache')
  assert.ok(current.args.includes(`attachment; filename="${source}"`))
  assert.match(objects.get(`${folder}/v${version}/${source}`).cache, /immutable/)
  const moving = [...Object.keys(latest(version)), 'SHA256SUMS', 'SHA256SUMS.asc'].map(file => `${folder}/latest/${file}`)
    .concat(feeds.map(file => `${folder}/${file}`))
  // The checksums mark a complete version. Links and update files change only after it.
  assert.equal(uploads.at(-moving.length - 1), `${folder}/v${version}/SHA256SUMS`)
  assert.deepEqual(uploads.slice(-moving.length), moving)

  uploads.length = 0
  publish(dir, version, env, run)
  assert.deepEqual(uploads, moving)

  uploads.length = 0
  fs.writeFileSync(path.join(dir, packages.find(file => file.endsWith('.dmg'))), 'rebuilt')
  assert.throws(() => publish(dir, version, env, run), /Checksum differs/)
  checksums(dir, version, env)
  assert.throws(() => publish(dir, version, env, run), /already published with other files/)
  assert.deepEqual(uploads, [])
})

test('installed apps find updates in the folder of their version', linux, t => {
  const { dir, env, objects, uploads, run } = fixture(t)
  checksums(dir, version, env)
  publish(dir, version, env, run)
  for (const name of feeds) {
    const { body, cache } = objects.get(`${folder}/${name}`)
    assert.equal(cache, 'no-cache')
    const links = [...body.matchAll(/(?:url|path): (\S+)/g)].map(match => match[1])
    assert.equal(links.length, packages.length + 1)
    for (const link of links) assert.ok(objects.has(`${folder}/${link}`), link)
  }
  uploads.length = 0
  fs.writeFileSync(path.join(dir, feeds[0]), feedText(packages).replace(/sha512: \S+/g, 'sha512: wrong'))
  checksums(dir, version, env)
  assert.throws(() => publish(dir, version, env, run), /wrong checksum/)
  fs.writeFileSync(path.join(dir, feeds[0]), feedText(packages).replace(version, '1.2.2'))
  checksums(dir, version, env)
  assert.throws(() => publish(dir, version, env, run), /does not describe version/)
  assert.deepEqual(uploads, [])
})

test('publishing stops on a wrong key, an unsigned or missing package or a storage problem', linux, t => {
  const { dir, env, uploads, run } = fixture(t)
  checksums(dir, version, env)
  assert.throws(() => publish(dir, version, { LINUX_GPG_FINGERPRINT: 'A'.repeat(40) }, run), /Unexpected signing key/)
  assert.throws(() => publish(dir, version, {}, run), /LINUX_GPG_FINGERPRINT/)
  assert.throws(() => publish(dir, '../1.2.3', env, run), /Enter a version/)
  assert.throws(() => publish(dir, version, env, () => ({ ok: false, problem: '(AccessDenied)' })), /AccessDenied/)
  const deb = packages.find(name => name.endsWith('.deb'))
  fs.rmSync(path.join(dir, deb + '.asc'))
  assert.throws(() => checksums(dir, version, env))
  fs.rmSync(path.join(dir, deb))
  assert.throws(() => checksums(dir, version, env), error => error.message.includes('The release has no ' + deb))
  assert.deepEqual(uploads, [])
})

test('the public links must serve the published files', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'links-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  for (const name of [...packages, 'SHA256SUMS', 'SHA256SUMS.asc']) fs.writeFileSync(path.join(dir, name), name)
  const asked = []
  const answer = (url, extra = 0) => {
    asked.push(url)
    const name = path.posix.basename(url)
    return new Response(null, { headers: { 'content-length': String((latest(version)[name] || name).length + extra) } })
  }
  await checkLinks(dir, version, async url => answer(url))
  assert.equal(asked[0], `https://downloads.blasto.dev/${folder}/latest/${Object.keys(latest(version))[0]}`)
  assert.equal(asked.length, packages.length + 2)
  await assert.rejects(checkLinks(dir, version, async url => answer(url, 1)), /does not serve/)
  await assert.rejects(checkLinks(dir, version, async () => { throw Error('ENOTFOUND') }), /custom domain/)
})

test('the public names match the spec and only a started workflow drafts or publishes', () => {
  const { downloads } = require('../spec/service.json').distribution
  assert.equal(downloads.address, `https://downloads.blasto.dev/${folder}/`)
  assert.deepEqual(downloads.latest, Object.keys(latest(version)).map(name => 'latest/' + name))
  const builder = fs.readFileSync('electron-builder.yml', 'utf8')
  // Installed apps keep the update address that they were built with.
  assert.match(builder, new RegExp(`publish:\\r?\\n  provider: generic\\r?\\n  url: https://downloads\\.blasto\\.dev/${folder}\\r?\\n`))
  for (const name of ['draft-release', 'publish-download']) {
    const workflow = fs.readFileSync(`.github/workflows/${name}.yml`, 'utf8').replace(/\r/g, '')
    assert.match(workflow, /^on:\n  workflow_dispatch:\n/m)
    assert.doesNotMatch(workflow, /^  (push|pull_request|schedule|workflow_run):/m)
  }
  assert.match(fs.readFileSync('.github/workflows/publish-download.yml', 'utf8'), /^  contents: read\r?$/m)
})
