const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { parse } = require('yaml')
const { CREDENTIALS, requireCredentials, signedConfig } = require('../scripts/signing')
const { PUBLIC_KEY, afterAllArtifactBuild, signPackages } = require('../scripts/sign-linux')
const { scripts } = require('../package.json')
const read = file => fs.readFileSync(file, 'utf8')
const complete = platform => Object.fromEntries(Object.keys(CREDENTIALS[platform]).map(name => [name, 'set']))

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
})

test('signed builds require a signature on every platform', () => {
  assert.equal(signedConfig('darwin', complete('darwin')).mac.forceCodeSigning, true)
  assert.equal(signedConfig('linux', complete('linux')).afterAllArtifactBuild, './scripts/sign-linux.js')
  const env = { ...complete('win32'), AZURE_SIGNER_NAME: 'Example Publisher' }
  const { win } = signedConfig('win32', env)
  assert.equal(win.forceCodeSigning, true)
  assert.equal(win.signtoolOptions.sign, './scripts/sign-windows.js')
  assert.equal(win.signtoolOptions.publisherName, 'Example Publisher')
  const app = signedConfig('win32', { ...env, WINDOWS_SIGNING_STAGE: 'app' }).win
  assert.equal(app.forceCodeSigning, false)
  assert.equal(app.signtoolOptions.sign, undefined)
  assert.equal(app.signtoolOptions.publisherName, 'Example Publisher')
  for (const platform of Object.keys(CREDENTIALS)) {
    assert.equal(signedConfig(platform, complete(platform)).extends, './electron-builder.yml')
  }
})

test('packages are unsigned by default and no build script publishes', () => {
  assert.equal(scripts.build, 'npm run bundle && electron-builder --publish never')
  assert.equal(scripts['build:signed'], 'npm run bundle && electron-builder --config electron-builder.signed.js --publish never')
  assert.doesNotMatch(read('electron-builder.yml'), /forceCodeSigning|signtoolOptions|azureSignOptions/)
  const source = read('.github/workflows/release.yml')
  const workflow = parse(source)
  assert.equal(workflow.on.workflow_dispatch.inputs.sign.type, 'boolean')
  assert.equal(workflow.on.workflow_dispatch.inputs.sign.default, false)
  const { steps } = workflow.jobs.package
  assert.equal(steps.find(step => step.run === 'npm run build').if, "env.SIGN != 'true'")
  for (const step of steps) {
    if (/secrets\.|azure\//.test(JSON.stringify(step))) assert.match(step.if, /^env\.SIGN == 'true'/, step.name)
  }
  assert.equal(workflow.jobs.draft.if, "needs.plan.outputs.draft == 'true'")
  assert.doesNotMatch(source, /WIN_CERTIFICATE|WIN_PASSWORD/)
})

test('the workflow and setup guide cover every signing setting', () => {
  const workflow = read('.github/workflows/release.yml')
  const guide = read('docs/SIGNING.md')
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

  assert.deepEqual(signPackages(files, dir, env), [...files.map(file => file + '.asc'), path.join(dir, PUBLIC_KEY)])
  assert.match(read(path.join(dir, PUBLIC_KEY)), /BEGIN PGP PUBLIC KEY BLOCK/)
  for (const file of files) gpg('--verify', file + '.asc', file)
  fs.appendFileSync(files[0], 'changed')
  assert.throws(() => gpg('--verify', files[0] + '.asc', files[0]))

  assert.throws(() => signPackages(files, dir, { ...env, LINUX_GPG_FINGERPRINT: 'A'.repeat(40) }))
  assert.throws(() => signPackages(files, dir, { ...env, LINUX_GPG_PASSPHRASE: 'wrong' }))
  assert.throws(() => afterAllArtifactBuild({ outDir: dir, artifactPaths: [path.join(dir, 'latest-linux.yml')] }), /No Linux packages/)
})
