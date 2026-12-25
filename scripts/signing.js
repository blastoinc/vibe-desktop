const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

// Environment variable → the GitHub Actions secret that supplies it.
const CREDENTIALS = {
  darwin: {
    MACOS_CERTIFICATE_P12: 'secret MACOS_CERTIFICATE_P12',
    MACOS_CERTIFICATE_PASSWORD: 'secret MACOS_CERTIFICATE_PASSWORD',
    APPLE_API_KEY_P8: 'secret APPLE_API_KEY_P8',
    APPLE_API_KEY_ID: 'secret APPLE_API_KEY_ID',
    APPLE_API_ISSUER_ID: 'secret APPLE_API_ISSUER_ID'
  },
  linux: {
    LINUX_GPG_PRIVATE_KEY: 'secret LINUX_GPG_PRIVATE_KEY',
    LINUX_GPG_PASSPHRASE: 'secret LINUX_GPG_PASSPHRASE',
    LINUX_GPG_FINGERPRINT: 'secret LINUX_GPG_FINGERPRINT'
  },
  win32: {
    AZURE_CLIENT_ID: 'secret AZURE_CLIENT_ID',
    AZURE_TENANT_ID: 'secret AZURE_TENANT_ID',
    AZURE_SUBSCRIPTION_ID: 'secret AZURE_SUBSCRIPTION_ID',
    AZURE_SIGNING_ENDPOINT: 'secret AZURE_SIGNING_ENDPOINT',
    AZURE_SIGNING_ACCOUNT: 'secret AZURE_SIGNING_ACCOUNT',
    AZURE_CERTIFICATE_PROFILE: 'secret AZURE_CERTIFICATE_PROFILE'
  }
}

function requireCredentials(platform = process.platform, env = process.env) {
  const settings = CREDENTIALS[platform]
  if (!settings) throw new Error(`Signing is not supported on ${platform}.`)
  const missing = Object.keys(settings).filter(name => !env[name]?.trim())
  if (missing.length) {
    throw new Error(`Signing is on, but these are missing: ${missing.map(name => settings[name]).join(', ')}. See docs/SIGNING.md.`)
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
    config.win = {
      forceCodeSigning: !appOnly,
      signtoolOptions: {
        signingHashAlgorithms: ['sha256'],
        ...(!appOnly && { sign: './scripts/sign-windows.js' }),
        ...(env.WINDOWS_PUBLISHER_NAME?.trim() && { publisherName: env.WINDOWS_PUBLISHER_NAME.trim() })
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
