const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

// Environment variable → the GitHub Actions secret or variable that supplies it.
const CREDENTIALS = {
  darwin: {
    MACOS_CERTIFICATE_P12: 'secret MACOS_CERTIFICATE_P12',
    MACOS_CERTIFICATE_PASSWORD: 'secret MACOS_CERTIFICATE_PASSWORD',
    APPLE_API_KEY_P8: 'secret APPLE_API_KEY_P8',
    APPLE_API_KEY_ID: 'variable APPLE_API_KEY_ID',
    APPLE_API_ISSUER_ID: 'variable APPLE_API_ISSUER_ID',
    APPLE_TEAM_ID: 'variable APPLE_TEAM_ID'
  },
  linux: {
    LINUX_GPG_PRIVATE_KEY: 'secret LINUX_GPG_PRIVATE_KEY',
    LINUX_GPG_PASSPHRASE: 'secret LINUX_GPG_PASSPHRASE',
    LINUX_GPG_FINGERPRINT: 'secret LINUX_GPG_FINGERPRINT'
  },
  win32: {
    AZURE_CLIENT_ID: 'variable AZURE_CLIENT_ID',
    AZURE_TENANT_ID: 'variable AZURE_TENANT_ID',
    AZURE_SUBSCRIPTION_ID: 'variable AZURE_SUBSCRIPTION_ID',
    AZURE_SIGNING_ENDPOINT: 'variable AZURE_SIGNING_ENDPOINT',
    AZURE_SIGNING_ACCOUNT: 'variable AZURE_SIGNING_ACCOUNT',
    AZURE_CERTIFICATE_PROFILE: 'variable AZURE_CERTIFICATE_PROFILE'
  }
}

function requireCredentials(platform = process.platform, env = process.env) {
  const settings = CREDENTIALS[platform]
  if (!settings) throw new Error(`Signing is not supported on ${platform}.`)
  const missing = Object.keys(settings).filter(name => !env[name]?.trim())
  if (missing.length) {
    throw new Error(`Signing is on, but these are missing: ${missing.map(name => settings[name]).join(', ')}. See docs/CODE_SIGNING.md.`)
  }
  if (platform === 'darwin' && !/^[A-Z0-9]{10}$/.test(env.APPLE_TEAM_ID.trim())) {
    throw new Error('Signing is on, but variable APPLE_TEAM_ID must be the 10-character Apple Team ID. See docs/CODE_SIGNING.md.')
  }
}

function pemOrBase64(value) {
  const text = String(value || '').trim()
  if (text.includes('-----BEGIN')) return text
  const decoded = Buffer.from(text, 'base64').toString('utf8')
  return decoded.includes('-----BEGIN') ? decoded : text
}

function writePrivateFile(file, contents) {
  fs.writeFileSync(file, contents, { mode: 0o600 })
  return file
}

// Map the uniform secret names onto the variables electron-builder and notarytool expect.
function applySigningEnv(platform = process.platform, env = process.env) {
  requireCredentials(platform, env)
  if (platform === 'darwin') {
    env.CSC_LINK = env.MACOS_CERTIFICATE_P12
    env.CSC_KEY_PASSWORD = env.MACOS_CERTIFICATE_PASSWORD
    const key = writePrivateFile(
      path.join(os.tmpdir(), `AuthKey_${env.APPLE_API_KEY_ID}.p8`),
      pemOrBase64(env.APPLE_API_KEY_P8).replace(/\s+$/, '') + '\n'
    )
    env.APPLE_API_KEY = key
    env.APPLE_API_ISSUER = env.APPLE_API_ISSUER_ID
    env.APPLE_TEAM_ID = env.APPLE_TEAM_ID.trim()
  }
  if (platform === 'win32' && env.AZURE_SIGNER_NAME?.trim()) {
    env.WINDOWS_PUBLISHER_NAME = env.AZURE_SIGNER_NAME.trim()
  }
  return env
}

function signedConfig(platform = process.platform, env = process.env) {
  requireCredentials(platform, env)
  const config = { extends: './electron-builder.yml' }
  if (platform === 'darwin') {
    config.mac = { forceCodeSigning: true, notarize: true, hardenedRuntime: true }
  }
  if (platform === 'linux') config.afterAllArtifactBuild = './scripts/sign-linux.js'
  if (platform === 'win32') {
    // The workflow builds the app first, signs it with the Azure action, then builds the installer around it.
    const appOnly = env.WINDOWS_SIGNING_STAGE === 'app'
    const publisher = env.AZURE_SIGNER_NAME?.trim() || env.WINDOWS_PUBLISHER_NAME?.trim()
    config.win = {
      forceCodeSigning: !appOnly,
      signtoolOptions: {
        signingHashAlgorithms: ['sha256'],
        ...(!appOnly && { sign: './scripts/sign-windows.js' }),
        ...(publisher && { publisherName: publisher })
      }
    }
  }
  return config
}

module.exports = { CREDENTIALS, requireCredentials, signedConfig, applySigningEnv }

if (require.main === module) {
  try {
    requireCredentials()
  } catch (error) {
    console.error(process.env.GITHUB_ACTIONS ? `::error::${error.message}` : error.message)
    process.exitCode = 1
  }
}
