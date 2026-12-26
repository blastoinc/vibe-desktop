const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync, spawnSync } = require('node:child_process')
const { parse, stringify } = require('yaml')
const { applySigningEnv } = require('./signing')

function run(command, args, options = {}) {
  return execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...options })
}

function list(dir, match) {
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(dir, entry.name)
    if (entry.isDirectory() && entry.name.endsWith('.app')) return match(file) ? [file] : []
    if (entry.isDirectory()) return list(file, match)
    return match(file) ? [file] : []
  })
}

function detailsOf(target) {
  const result = spawnSync('codesign', ['--display', '--verbose=2', target], { encoding: 'utf8' })
  if (result.status) throw new Error(result.stderr || `codesign could not read ${target}.`)
  return `${result.stdout || ''}${result.stderr || ''}`
}

function loginKeychain() {
  return path.join(os.homedir(), 'Library/Keychains/login.keychain-db')
}

function userKeychainSearchList() {
  return run('security', ['list-keychains', '-d', 'user'])
    .split(/\r?\n/)
    .map(line => {
      const trimmed = line.trim()
      const quoted = trimmed.match(/^"(.*)"$/)
      return quoted ? quoted[1] : trimmed
    })
    .filter(Boolean)
}

function setUserKeychainSearchList(keychains) {
  if (!keychains.length) return
  run('security', ['list-keychains', '-d', 'user', '-s', ...keychains])
}

function importIdentity(env, work) {
  const keychain = path.join(work, 'signing.keychain-db')
  const password = crypto.randomBytes(16).toString('hex')
  const p12 = path.join(work, 'certificate.p12')
  fs.writeFileSync(p12, Buffer.from(env.MACOS_CERTIFICATE_P12, 'base64'), { mode: 0o600 })
  run('security', ['create-keychain', '-p', password, keychain])
  run('security', ['set-keychain-settings', '-lut', '3600', keychain])
  run('security', ['unlock-keychain', '-p', password, keychain])
  run('security', ['import', p12, '-k', keychain, '-P', env.MACOS_CERTIFICATE_PASSWORD, '-T', '/usr/bin/codesign'])
  run('security', ['set-key-partition-list', '-S', 'apple-tool:,apple:,codesign:', '-s', '-k', password, keychain])
  run('security', ['list-keychains', '-d', 'user', '-s', keychain, loginKeychain()])
  const identities = run('security', ['find-identity', '-v', '-p', 'codesigning', keychain])
  const match = identities.split('\n').find(line =>
    line.includes('Developer ID Application: ') && line.includes(`(${env.APPLE_TEAM_ID})`))
  const identity = match && match.trim().split(/\s+/)[1]
  if (!/^[0-9A-F]{40}$/.test(identity || '')) {
    throw new Error('Expected one valid Developer ID Application certificate for APPLE_TEAM_ID.')
  }
  return { keychain, identity }
}

function notarize(file, env) {
  const output = run('xcrun', [
    'notarytool', 'submit', file,
    '--key', env.APPLE_API_KEY,
    '--key-id', env.APPLE_API_KEY_ID,
    '--issuer', env.APPLE_API_ISSUER_ID,
    '--wait', '--timeout', '30m', '--output-format', 'json'
  ])
  const result = JSON.parse(output)
  if (result.status !== 'Accepted') {
    try {
      execFileSync('xcrun', [
        'notarytool', 'log', result.id,
        '--key', env.APPLE_API_KEY,
        '--key-id', env.APPLE_API_KEY_ID,
        '--issuer', env.APPLE_API_ISSUER_ID
      ], { stdio: 'inherit' })
    } catch {}
    throw new Error(`Apple rejected ${path.basename(file)}. Read the notarization log.`)
  }
}

function verifyApp(app, teamId) {
  run('codesign', ['--verify', '--deep', '--strict', '--verbose=2', app])
  const details = detailsOf(app)
  if (!details.includes('Authority=Developer ID Application: ')) {
    throw new Error(`${app} is not signed with Developer ID Application.`)
  }
  if (!/flags=.*runtime/.test(details)) throw new Error(`${app} is missing the hardened runtime.`)
  if (!new RegExp(`^TeamIdentifier=${teamId}$`, 'm').test(details)) {
    throw new Error(`${app} is not signed by APPLE_TEAM_ID.`)
  }
  if (!/^Timestamp=/m.test(details)) throw new Error(`${app} has no secure timestamp.`)
  run('xcrun', ['stapler', 'validate', app])
  run('spctl', ['--assess', '--type', 'execute', '--verbose', app])
}

function verifyDmg(dmg, teamId) {
  run('codesign', ['--verify', '--strict', '--verbose=2', dmg])
  const details = detailsOf(dmg)
  if (!details.includes('Authority=Developer ID Application: ')) {
    throw new Error(`${dmg} is not signed with Developer ID Application.`)
  }
  if (!new RegExp(`^TeamIdentifier=${teamId}$`, 'm').test(details)) {
    throw new Error(`${dmg} is not signed by APPLE_TEAM_ID.`)
  }
  if (!/^Timestamp=/m.test(details)) throw new Error(`${dmg} has no secure timestamp.`)
  run('xcrun', ['stapler', 'validate', dmg])
  run('spctl', ['--assess', '--type', 'open', '--context', 'context:primary-signature', '--verbose', dmg])
}

function fileSha512(file) {
  return crypto.createHash('sha512').update(fs.readFileSync(file)).digest('base64')
}

function builderSearchPaths() {
  const search = [path.join(__dirname, '..')]
  for (const name of ['electron-builder', 'app-builder-lib']) {
    try { search.push(path.dirname(require.resolve(`${name}/package.json`))) } catch {}
    try { search.push(path.dirname(require.resolve(name))) } catch {}
  }
  return search
}

function resolveFromBuilder(request) {
  for (const from of builderSearchPaths()) {
    try { return require.resolve(request, { paths: [from] }) } catch {}
  }
  return null
}

function loadBuildBlockMap() {
  const pkg = resolveFromBuilder('app-builder-lib/package.json')
  if (!pkg) return null
  const file = path.join(path.dirname(pkg), 'out/targets/blockmap/blockmap.js')
  if (!fs.existsSync(file)) return null
  const { buildBlockMap } = require(file)
  return typeof buildBlockMap === 'function' ? buildBlockMap : null
}

function appBuilderPath() {
  for (const from of builderSearchPaths()) {
    try {
      const resolved = require(require.resolve('app-builder-bin', { paths: [from] })).appBuilderPath
      if (resolved && fs.existsSync(resolved)) return resolved
    } catch {}
  }
  return null
}

async function rebuildDmgBlockmaps(dmgs) {
  const buildBlockMap = loadBuildBlockMap()
  if (buildBlockMap) {
    for (const dmg of dmgs) await buildBlockMap(dmg, 'gzip', `${dmg}.blockmap`)
    return
  }
  const builder = appBuilderPath()
  if (!builder) {
    throw new Error('electron-builder blockmap support is missing. Install dependencies before refreshing DMG metadata.')
  }
  for (const dmg of dmgs) {
    execFileSync(builder, ['blockmap', '--input', dmg, '--output', `${dmg}.blockmap`], { stdio: 'inherit' })
  }
}

function updateMacUpdateMetadata(outDir, dmgs) {
  const latest = path.join(outDir, 'latest-mac.yml')
  if (!fs.existsSync(latest)) throw new Error(`${latest} is missing.`)
  const config = parse(fs.readFileSync(latest, 'utf8')) || {}
  const byName = Object.fromEntries(dmgs.map(dmg => [path.basename(dmg), dmg]))
  const refresh = entry => {
    const dmg = entry && byName[entry.url]
    if (!dmg) return
    entry.sha512 = fileSha512(dmg)
    entry.size = fs.statSync(dmg).size
    const blockmap = `${dmg}.blockmap`
    if (fs.existsSync(blockmap)) entry.blockMapSize = fs.statSync(blockmap).size
  }
  for (const entry of config.files || []) refresh(entry)
  if (byName[config.path]) config.sha512 = fileSha512(byName[config.path])
  fs.writeFileSync(latest, stringify(config))
  return latest
}

async function notarizeMacos(outDir = 'dist', env = process.env) {
  applySigningEnv('darwin', env)
  const apps = list(outDir, file => file.endsWith('.app'))
  const dmgs = list(outDir, file => file.endsWith('.dmg'))
  if (!apps.length) throw new Error('No macOS apps to staple.')
  if (!dmgs.length) throw new Error('No macOS disk images to staple.')

  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'notarize-'))
  let previousKeychains
  try {
    previousKeychains = userKeychainSearchList()
    const { keychain, identity } = importIdentity(env, work)
    for (const app of apps) run('xcrun', ['stapler', 'staple', app])
    for (const dmg of dmgs) {
      run('codesign', ['--force', '--sign', identity, '--keychain', keychain, '--timestamp', dmg])
      notarize(dmg, env)
      run('xcrun', ['stapler', 'staple', dmg])
    }
    await rebuildDmgBlockmaps(dmgs)
    updateMacUpdateMetadata(outDir, dmgs)
    for (const app of apps) verifyApp(app, env.APPLE_TEAM_ID)
    for (const dmg of dmgs) verifyDmg(dmg, env.APPLE_TEAM_ID)
  } finally {
    if (previousKeychains) {
      try { setUserKeychainSearchList(previousKeychains) } catch {}
    }
    try { run('security', ['delete-keychain', path.join(work, 'signing.keychain-db')]) } catch {}
    fs.rmSync(work, { recursive: true, force: true })
    if (env.APPLE_API_KEY) fs.rmSync(env.APPLE_API_KEY, { force: true })
  }
}

module.exports = {
  notarizeMacos, verifyApp, verifyDmg, updateMacUpdateMetadata, fileSha512, rebuildDmgBlockmaps
}

if (require.main === module) {
  Promise.resolve()
    .then(() => notarizeMacos(process.argv[2] || 'dist'))
    .catch(error => {
      console.error(process.env.GITHUB_ACTIONS ? `::error::${error.message}` : error.message)
      process.exitCode = 1
    })
}
