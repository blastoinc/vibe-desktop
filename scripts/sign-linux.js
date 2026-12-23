const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const PUBLIC_KEY = 'Blasto-Vibe-Desktop-signing-key.asc'

function signPackages(files, outDir, env = process.env) {
  if (!files.length) throw new Error('No Linux packages to sign.')
  const fingerprint = env.LINUX_GPG_FINGERPRINT.replace(/\s/g, '').toUpperCase()
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gpg-'))
  const gpg = (args, input) => execFileSync('gpg', ['--homedir', home, '--batch', '--yes', ...args], {
    input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'inherit']
  })
  try {
    gpg(['--import'], env.LINUX_GPG_PRIVATE_KEY + '\n')
    const signatures = files.map(file => {
      const signature = file + '.asc'
      gpg(['--pinentry-mode', 'loopback', '--passphrase-fd', '0', '--local-user', fingerprint,
        '--armor', '--output', signature, '--detach-sign', file], env.LINUX_GPG_PASSPHRASE + '\n')
      const status = gpg(['--status-fd', '1', '--verify', signature, file])
      // VALIDSIG ends with the primary key fingerprint, including when a subkey signed.
      const valid = status.split(/\r?\n/).some(line => line.startsWith('[GNUPG:] VALIDSIG ') && line.trim().endsWith(' ' + fingerprint))
      if (!valid) throw new Error(`${path.basename(file)} was not signed by LINUX_GPG_FINGERPRINT.`)
      return signature
    })
    const publicKey = path.join(outDir, PUBLIC_KEY)
    gpg(['--armor', '--output', publicKey, '--export', fingerprint])
    return [...signatures, publicKey]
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

module.exports = { PUBLIC_KEY, signPackages, afterAllArtifactBuild }
