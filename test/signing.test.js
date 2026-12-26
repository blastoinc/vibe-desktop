const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { parse } = require('yaml')
const { CREDENTIALS, requireCredentials, signedConfig, applySigningEnv } = require('../scripts/signing')
const { PUBLIC_KEY, SUMS, afterAllArtifactBuild, signPackages } = require('../scripts/sign-linux')
const { embedWindowsPublisher } = require('../scripts/embed-windows-publisher')
const { updateMacUpdateMetadata, fileSha512, rebuildDmgBlockmaps } = require('../scripts/notarize-macos')
const { scripts } = require('../package.json')
const read = file => fs.readFileSync(file, 'utf8')
const complete = platform => Object.fromEntries(Object.keys(CREDENTIALS[platform]).map(name =>
  [name, name === 'APPLE_TEAM_ID' ? 'ABCDE12345' : 'set']))

test('signing fails when any credential is missing or blank', () => {
  for (const [platform, settings] of Object.entries(CREDENTIALS)) {
    assert.doesNotThrow(() => requireCredentials(platform, complete(platform)))
    for (const [name, setting] of Object.entries(settings)) {
      for (const value of [undefined, '', ' ']) {
        assert.throws(() => signedConfig(platform, { ...complete(platform), [name]: value }),
          error => error.message.includes(`missing: ${setting}. `))
      }
    }
  }
  assert.throws(() => requireCredentials('freebsd', {}), /not supported/)
  assert.throws(() => signedConfig('darwin', { ...complete('darwin'), APPLE_TEAM_ID: 'short' }),
    /variable APPLE_TEAM_ID/)
})

test('signed builds require a signature on every platform', () => {
  const mac = signedConfig('darwin', complete('darwin')).mac
  assert.equal(mac.forceCodeSigning, true)
  assert.equal(mac.notarize, true)
  assert.equal(mac.hardenedRuntime, true)
  assert.equal(signedConfig('linux', complete('linux')).afterAllArtifactBuild, './scripts/sign-linux.js')
  const { win } = signedConfig('win32', complete('win32'))
  assert.equal(win.forceCodeSigning, true)
  assert.equal(win.signtoolOptions.sign, './scripts/sign-windows.js')
  const app = signedConfig('win32', { ...complete('win32'), WINDOWS_SIGNING_STAGE: 'app' }).win
  assert.equal(app.forceCodeSigning, false)
  assert.equal(app.signtoolOptions.sign, undefined)
  const published = signedConfig('win32', { ...complete('win32'), WINDOWS_PUBLISHER_NAME: 'Example Publisher' }).win
  assert.equal(published.signtoolOptions.publisherName, 'Example Publisher')
  const pinned = signedConfig('win32', { ...complete('win32'), AZURE_SIGNER_NAME: 'Blasto Inc' }).win
  assert.equal(pinned.signtoolOptions.publisherName, 'Blasto Inc')
  for (const platform of Object.keys(CREDENTIALS)) {
    assert.equal(signedConfig(platform, complete(platform)).extends, './electron-builder.yml')
  }
})

test('macOS signing maps the uniform secrets onto electron-builder and notarytool', t => {
  const env = {
    ...complete('darwin'),
    APPLE_API_KEY_P8: '-----BEGIN PRIVATE KEY-----\ntest\n-----END PRIVATE KEY-----',
    APPLE_API_KEY_ID: 'KEY123'
  }
  applySigningEnv('darwin', env)
  t.after(() => fs.rmSync(env.APPLE_API_KEY, { force: true }))
  assert.equal(env.CSC_LINK, 'set')
  assert.equal(env.CSC_KEY_PASSWORD, 'set')
  assert.equal(env.APPLE_API_ISSUER, 'set')
  assert.equal(env.APPLE_TEAM_ID, 'ABCDE12345')
  assert.equal(path.basename(env.APPLE_API_KEY), 'AuthKey_KEY123.p8')
  assert.match(read(env.APPLE_API_KEY), /BEGIN PRIVATE KEY/)
})

test('packages are unsigned by default and no build script publishes', () => {
  assert.equal(scripts.build, 'npm run bundle && electron-builder --publish never')
  assert.equal(scripts['build:signed'], 'npm run bundle && electron-builder --config electron-builder.signed.js --publish never')
  assert.doesNotMatch(read('electron-builder.yml'), /forceCodeSigning|signtoolOptions|azureSignOptions/)
  const source = read('.github/workflows/release.yml')
  const workflow = parse(source)
  assert.ok('workflow_dispatch' in workflow.on)
  assert.equal(workflow.on.workflow_dispatch?.inputs, undefined)
  const { steps } = workflow.jobs.package
  assert.equal(steps.find(step => step.run === 'npm run build').if, "env.SIGN != 'true'")
  for (const step of steps) {
    if (/secrets\.|vars\.|azure\//.test(JSON.stringify(step))) assert.match(step.if, /^env\.SIGN == 'true'/, step.name)
  }
  assert.equal(workflow.jobs.draft.if, "needs.plan.outputs.draft == 'true'")
  assert.match(source, /Tagged releases are never unsigned/)
  assert.match(source, /Release tags and manual release builds are never unsigned/)
  assert.match(source, /node scripts\/embed-windows-publisher\.js dist\/win-unpacked/)
  assert.match(source, /node scripts\/notarize-macos\.js dist/)
  assert.ok(source.indexOf('embed-windows-publisher.js') < source.indexOf('--prepackaged dist/win-unpacked'))
  assert.doesNotMatch(source, /WIN_CERTIFICATE|WIN_PASSWORD|MAC_CERTIFICATE|MAC_PASSWORD|APPLE_APP_SPECIFIC_PASSWORD|environment:|secrets\.AZURE_(CLIENT_ID|TENANT_ID|SUBSCRIPTION_ID|SIGNING_)|secrets\.APPLE_API_KEY_ID|secrets\.APPLE_API_ISSUER_ID|vars\.LINUX_GPG_/)
  assert.match(source, /vars\.AZURE_CLIENT_ID/)
  assert.match(source, /vars\.APPLE_TEAM_ID/)
  assert.match(source, /secrets\.AZURE_SIGNER_NAME/)
  assert.match(source, /timestamp-rfc3161: http:\/\/timestamp\.acs\.microsoft\.com/)
})

test('the signed Windows app keeps the verified publisher in app-update.yml', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'win-publisher-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const resources = path.join(dir, 'resources')
  fs.mkdirSync(resources)
  const file = path.join(resources, 'app-update.yml')
  fs.writeFileSync(file, 'provider: github\nowner: blastoinc\nrepo: vibe-desktop\n')
  embedWindowsPublisher(dir, 'Example Publisher')
  assert.deepEqual(parse(read(file)).publisherName, ['Example Publisher'])
  assert.throws(() => embedWindowsPublisher(dir, ' '), /WINDOWS_PUBLISHER_NAME/)
  assert.throws(() => embedWindowsPublisher(path.join(dir, 'missing'), 'Example Publisher'), /app-update\.yml/)
})

test('stapled DMGs rebuild blockmaps with electron-builder', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mac-blockmap-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const dmg = path.join(dir, 'Blasto-Vibe-Desktop-1.0.0-arm64.dmg')
  fs.writeFileSync(dmg, Buffer.alloc(64 * 1024, 7))
  await rebuildDmgBlockmaps([dmg])
  const blockmap = `${dmg}.blockmap`
  assert.ok(fs.existsSync(blockmap))
  assert.ok(fs.statSync(blockmap).size > 0)
  assert.deepEqual([...fs.readFileSync(blockmap).subarray(0, 2)], [0x1f, 0x8b])
})

test('stapled DMGs refresh latest-mac.yml checksums and sizes', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mac-meta-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const dmg = path.join(dir, 'Blasto-Vibe-Desktop-1.0.0-arm64.dmg')
  fs.writeFileSync(dmg, 'stapled-dmg')
  fs.writeFileSync(`${dmg}.blockmap`, 'blockmap')
  fs.writeFileSync(path.join(dir, 'latest-mac.yml'), [
    'version: 1.0.0',
    'files:',
    '  - url: Blasto-Vibe-Desktop-1.0.0-arm64.dmg',
    '    sha512: stale',
    '    size: 1',
    '    blockMapSize: 1',
    '  - url: Blasto-Vibe-Desktop-1.0.0-arm64-mac.zip',
    '    sha512: zip-hash',
    '    size: 9',
    'path: Blasto-Vibe-Desktop-1.0.0-arm64-mac.zip',
    'sha512: zip-hash',
    ''
  ].join('\n'))
  updateMacUpdateMetadata(dir, [dmg])
  const config = parse(read(path.join(dir, 'latest-mac.yml')))
  assert.equal(config.files[0].sha512, fileSha512(dmg))
  assert.equal(config.files[0].size, fs.statSync(dmg).size)
  assert.equal(config.files[0].blockMapSize, fs.statSync(`${dmg}.blockmap`).size)
  assert.equal(config.files[1].sha512, 'zip-hash')
  assert.equal(config.sha512, 'zip-hash')
})

test('the workflow and setup guide cover every signing setting', () => {
  const workflow = read('.github/workflows/release.yml')
  const guide = read('docs/CODE_SIGNING.md')
  assert.match(guide, /`AZURE_SIGNER_NAME`/)
  assert.match(read('docs/SIGNING.md'), /CODE_SIGNING\.md/)
  for (const settings of Object.values(CREDENTIALS)) {
    for (const [name, setting] of Object.entries(settings)) {
      const [kind, key] = setting.split(' ')
      const source = kind === 'secret' ? 'secrets.' : 'vars.'
      assert.match(workflow, new RegExp(`^ +${name}: .*${source}${key}\\b`, 'm'))
      assert.ok(guide.includes('`' + key + '`'), key)
    }
  }
})

test('Linux packages get detached signatures from the expected key', { skip: process.platform !== 'linux' }, t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sign-'))
  const home = path.join(dir, 'home')
  fs.mkdirSync(home, { mode: 0o700 })
  t.after(() => {
    execFileSync('gpgconf', ['--homedir', home, '--kill', 'gpg-agent'])
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const gpg = (...args) => execFileSync('gpg', ['--homedir', home, '--batch', '--pinentry-mode', 'loopback',
    '--passphrase', 'test only', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  gpg('--quick-generate-key', 'Signing test <test@blasto.dev>', 'ed25519', 'sign', '1d')
  const fingerprint = gpg('--with-colons', '--list-keys').match(/^fpr:+(\w+):/m)[1]
  const env = {
    LINUX_GPG_PRIVATE_KEY: gpg('--armor', '--export-secret-keys', fingerprint),
    LINUX_GPG_PASSPHRASE: 'test only',
    LINUX_GPG_FINGERPRINT: fingerprint.replace(/(.{4})/g, '$1 ').toLowerCase()
  }
  const files = ['app.AppImage', 'app.deb'].map(name => path.join(dir, name))
  for (const file of files) fs.writeFileSync(file, file)

  assert.deepEqual(signPackages(files, dir, env), [
    ...files.map(file => file + '.asc'),
    path.join(dir, SUMS),
    path.join(dir, SUMS + '.asc'),
    path.join(dir, PUBLIC_KEY)
  ])
  assert.match(read(path.join(dir, PUBLIC_KEY)), /BEGIN PGP PUBLIC KEY BLOCK/)
  assert.match(read(path.join(dir, SUMS)), /app\.AppImage/)
  assert.match(read(path.join(dir, SUMS)), /app\.deb/)
  for (const file of [...files, path.join(dir, SUMS)]) gpg('--verify', file + '.asc', file)
  fs.appendFileSync(files[0], 'changed')
  assert.throws(() => gpg('--verify', files[0] + '.asc', files[0]))

  assert.throws(() => signPackages(files, dir, { ...env, LINUX_GPG_FINGERPRINT: 'A'.repeat(40) }))
  assert.throws(() => signPackages(files, dir, { ...env, LINUX_GPG_PASSPHRASE: 'wrong' }))
  assert.throws(() => signPackages(files, dir, { ...env, LINUX_GPG_FINGERPRINT: 'short' }), /40-character/)
  assert.throws(() => afterAllArtifactBuild({ outDir: dir, artifactPaths: [path.join(dir, 'latest-linux.yml')] }), /No Linux packages/)
})
