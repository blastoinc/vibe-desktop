const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const PUBLIC_KEY = 'blasto-release-key.asc'
const SUMS = 'SHA256SUMS'

function fingerprintOf(env) {
  const fingerprint = String(env.LINUX_GPG_FINGERPRINT || '').replace(/\s/g, '').toUpperCase()
  if (!/^[0-9A-F]{40}$/.test(fingerprint)) {
    throw new Error('LINUX_GPG_FINGERPRINT must be the full 40-character fingerprint.')
  }
  return fingerprint
}

function writeSums(files, outDir) {
  const lines = files.map(file => {
    const hash = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
    return `${hash}  ${path.basename(file)}`
  })
  const sums = path.join(outDir, SUMS)
  fs.writeFileSync(sums, lines.join('\n') + '\n')
  return sums
}

function signFile(gpg, fingerprint, passphrase, file) {
  const signature = file + '.asc'
  gpg(['--pinentry-mode', 'loopback', '--passphrase-fd', '0', '--local-user', fingerprint,
    '--armor', '--output', signature, '--detach-sign', file], passphrase + '\n')
  const status = gpg(['--status-fd', '1', '--verify', signature, file])
  // VALIDSIG ends with the primary key fingerprint, including when a subkey signed.
  const valid = status.split(/\r?\n/).some(line => line.startsWith('[GNUPG:] VALIDSIG ') && line.trim().endsWith(' ' + fingerprint))
  if (!valid) throw new Error(`${path.basename(file)} was not signed by LINUX_GPG_FINGERPRINT.`)
  return signature
}

function signPackages(files, outDir, env = process.env) {
  if (!files.length) throw new Error('No Linux packages to sign.')
  const fingerprint = fingerprintOf(env)
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gpg-'))
  const gpg = (args, input) => execFileSync('gpg', ['--homedir', home, '--batch', '--yes', ...args], {
    input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'inherit']
  })
  try {
    gpg(['--import'], env.LINUX_GPG_PRIVATE_KEY + '\n')
    const signatures = files.map(file => signFile(gpg, fingerprint, env.LINUX_GPG_PASSPHRASE, file))
    const sums = writeSums(files, outDir)
    const sumsSignature = signFile(gpg, fingerprint, env.LINUX_GPG_PASSPHRASE, sums)
    const publicKey = path.join(outDir, PUBLIC_KEY)
    gpg(['--armor', '--output', publicKey, '--export', fingerprint])
    return [...signatures, sums, sumsSignature, publicKey]
  } finally {
    try {
      execFileSync('gpgconf', ['--homedir', home, '--kill', 'gpg-agent'], { stdio: 'ignore' })
    } finally {
      fs.rmSync(home, { recursive: true, force: true })
    }
  }
}

function afterAllArtifactBuild({ outDir, artifactPaths }) {
  return signPackages(artifactPaths.filter(file => /\.(AppImage|deb)$/.test(file)), outDir)
}

module.exports = { PUBLIC_KEY, SUMS, signPackages, afterAllArtifactBuild }
