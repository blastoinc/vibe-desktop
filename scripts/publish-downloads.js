// Signs the checksums of a release, checks it before it is published and tries its public links. docs/DESKTOP_RELEASE.md
// explains the steps.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { execFileSync, spawnSync } = require('node:child_process')
const { setTimeout: wait } = require('node:timers/promises')

const site = 'https://github.com/blastoinc/vibe-desktop/releases'
// Each release also holds its packages under these names. blasto.dev links to them, so a new version needs no change
// there. Never rename one.
const latest = version => ({
  'Blasto-Vibe-Desktop-mac-arm64.dmg': `Blasto-Vibe-Desktop-${version}-arm64.dmg`,
  'Blasto-Vibe-Desktop-mac-x64.dmg': `Blasto-Vibe-Desktop-${version}-x64.dmg`,
  'Blasto-Vibe-Desktop-windows-x64.exe': `Blasto-Vibe-Desktop-${version}-x64.exe`,
  'Blasto-Vibe-Desktop-linux-x64.AppImage': `Blasto-Vibe-Desktop-${version}-x86_64.AppImage`,
  'Blasto-Vibe-Desktop-linux-x64.deb': `Blasto-Vibe-Desktop-${version}-amd64.deb`
})
// Installed apps read these to find an update.
const feeds = ['latest.yml', 'latest-mac.yml', 'latest-linux.yml']

const SUMS = 'SHA256SUMS'
const PUBLIC_KEY = 'blasto-release-key.asc'
const digest = (file, algorithm = 'sha256', encoding = 'hex') =>
  createHash(algorithm).update(fs.readFileSync(file)).digest(encoding)

function temporary(run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-'))
  try { return run(dir) } finally { fs.rmSync(dir, { recursive: true, force: true }) }
}

function fingerprintOf(env) {
  const fingerprint = String(env.LINUX_GPG_FINGERPRINT || '').replace(/\s/g, '').toUpperCase()
  if (!/^[0-9A-F]{40}$/.test(fingerprint)) throw Error('LINUX_GPG_FINGERPRINT must be the full 40-character fingerprint.')
  return fingerprint
}

function withKey(key, run) {
  return temporary(home => {
    const gpg = (args, input = '') => execFileSync('gpg', ['--homedir', home, '--batch', '--yes', ...args],
      { input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'inherit'] })
    try {
      gpg(['--import'], key)
      return run(gpg)
    } finally { spawnSync('gpgconf', ['--homedir', home, '--kill', 'all']) }
  })
}

// Checks signatures as a customer would, with only the public key.
function verify(dir, names, fingerprint) {
  withKey(fs.readFileSync(path.join(dir, PUBLIC_KEY)), gpg => {
    for (const name of names) {
      const file = path.join(dir, name)
      const status = gpg(['--status-fd', '1', '--verify', file + '.asc', file])
      // VALIDSIG ends with the primary key fingerprint, including when a subkey signed.
      const valid = status.split('\n').find(line => line.startsWith('[GNUPG:] VALIDSIG '))
      if (valid?.trim().split(' ').pop() !== fingerprint) throw Error('Unexpected signing key for ' + name)
    }
  })
}

function requireVersion(version) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error('Enter a version such as 1.0.0')
}

function requireFiles(names, version) {
  requireVersion(version)
  for (const name of [...Object.values(latest(version)), ...feeds])
    if (!names.includes(name)) throw Error('The release has no ' + name)
}

// The signed build covers only the Linux packages with checksums. This covers every file, and the copies for the
// download links, because a signed release never changes.
function checksums(dir, version, env = process.env) {
  const fingerprint = fingerprintOf(env)
  const copies = latest(version)
  const names = fs.readdirSync(dir).filter(name => name !== SUMS && name !== SUMS + '.asc' && !(name in copies))
  requireFiles(names, version)
  verify(dir, names.filter(name => /\.(AppImage|deb)$/.test(name)), fingerprint)
  for (const [name, source] of Object.entries(copies)) fs.copyFileSync(path.join(dir, source), path.join(dir, name))
  const sums = path.join(dir, SUMS)
  fs.writeFileSync(sums, [...names, ...Object.keys(copies)].sort().map(name => `${digest(path.join(dir, name))}  ${name}\n`).join(''))
  withKey(env.LINUX_GPG_PRIVATE_KEY, gpg => gpg(['--pinentry-mode', 'loopback', '--passphrase-fd', '0',
    '--local-user', fingerprint, '--armor', '--output', sums + '.asc', '--detach-sign', sums], env.LINUX_GPG_PASSPHRASE + '\n'))
  verify(dir, [SUMS], fingerprint)
}

function checkFeed(dir, name, version) {
  const text = fs.readFileSync(path.join(dir, name), 'utf8')
  const files = [...text.matchAll(/^ *- url: (\S+)\s+sha512: (?:>-\s+)?(\S+)/gm)]
  if (!files.length || !text.split('\n').includes('version: ' + version)) throw Error(name + ' does not describe version ' + version)
  for (const [, file, sha512] of files) {
    if (path.basename(file) !== file || !fs.existsSync(path.join(dir, file))) throw Error(`${name} names ${file}, which is not in the release`)
    // Notarization can change a disk image after its entry is written. Mac updates use the ZIP.
    if (!file.endsWith('.dmg') && digest(path.join(dir, file), 'sha512', 'base64') !== sha512)
      throw Error(`${name} has the wrong checksum for ${file}`)
  }
}

// Refuses a release unless the release key signed every file in it, the copies match and the update files are right.
function checkRelease(dir, version, env = process.env) {
  requireVersion(version)
  const sums = path.join(dir, SUMS)
  if (!fs.existsSync(sums) || !fs.existsSync(sums + '.asc'))
    throw Error('This release has no signed SHA256SUMS. Create the draft with the Draft release workflow.')
  verify(dir, [SUMS], fingerprintOf(env))
  const listed = new Map(fs.readFileSync(sums, 'utf8').trim().split('\n').map(line => line.split('  ').reverse()))
  for (const [name, sum] of listed)
    if (path.basename(name) !== name || !fs.existsSync(path.join(dir, name)) || digest(path.join(dir, name)) !== sum)
      throw Error('Checksum differs for ' + name)
  const copies = latest(version)
  for (const name of Object.keys(copies))
    if (!listed.has(name)) throw Error(`This release was signed without ${name}, which the download links need. ` +
      'Build and sign a new version. A signed release is never changed.')
  requireFiles([...listed.keys()], version)
  for (const [name, source] of Object.entries(copies))
    if (listed.get(name) !== listed.get(source)) throw Error(`${name} is not a copy of ${source}`)
  for (const name of fs.readdirSync(dir))
    if (!listed.has(name) && name !== SUMS && name !== SUMS + '.asc') throw Error('SHA256SUMS does not list ' + name)
  for (const name of feeds) checkFeed(dir, name, version)
}

// Asks the public address for each file without signing in, as a customer's browser would.
async function checkLinks(dir, version, { request = fetch, tries = 6, pause = 10000 } = {}) {
  const check = async name => {
    const file = path.join(dir, name), url = `${site}/latest/download/${name}`
    // The small files say which version is current, so their contents have to match.
    const small = !(name in latest(version))
    const answer = await request(url, { method: small ? 'GET' : 'HEAD', headers: { 'accept-encoding': 'identity' } })
    if (!answer.ok) throw Error(`${url} answers ${answer.status}`)
    const same = small ? Buffer.from(await answer.arrayBuffer()).equals(fs.readFileSync(file))
      : Number(answer.headers.get('content-length')) === fs.statSync(file).size
    if (!same) throw Error(`${url} does not serve version ${version}`)
    console.log('Available at ' + url)
  }
  for (const name of [...Object.keys(latest(version)), SUMS, SUMS + '.asc', ...feeds])
    for (let left = tries; ;) {
      try { await check(name); break }
      catch (error) {
        // GitHub can take a moment to move its latest links.
        if (!--left) throw Error(error.message + '. The release is published, but this download does not work. ' +
          'Check that the repository is public and that this release is marked as the latest one.')
        await wait(pause)
      }
    }
}
module.exports = { site, feeds, latest, checksums, checkRelease, checkLinks }

if (require.main === module) {
  const [command, dir, version] = process.argv.slice(2)
  const run = { checksums, verify: checkRelease, links: checkLinks }[command]
  ;(async () => {
    if (!run || !version) throw Error('Usage: node scripts/publish-downloads.js checksums|verify|links <dir> <version>')
    await run(dir, version)
  })().catch(error => {
    console.error(error.message)
    process.exitCode = 1
  })
}
