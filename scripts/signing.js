// Environment variable → the GitHub Actions setting that supplies it.
const CREDENTIALS = {
  darwin: {
    CSC_LINK: 'secret MAC_CERTIFICATE',
    CSC_KEY_PASSWORD: 'secret MAC_PASSWORD',
    APPLE_ID: 'secret APPLE_ID',
    APPLE_APP_SPECIFIC_PASSWORD: 'secret APPLE_APP_SPECIFIC_PASSWORD',
    APPLE_TEAM_ID: 'secret APPLE_TEAM_ID'
  },
  linux: {
    LINUX_GPG_PRIVATE_KEY: 'secret LINUX_GPG_PRIVATE_KEY',
    LINUX_GPG_PASSPHRASE: 'secret LINUX_GPG_PASSPHRASE',
    LINUX_GPG_FINGERPRINT: 'variable LINUX_GPG_FINGERPRINT'
  },
  win32: {
    AZURE_SIGNING_ENDPOINT: 'variable AZURE_SIGNING_ENDPOINT',
    AZURE_SIGNING_ACCOUNT: 'variable AZURE_SIGNING_ACCOUNT',
    AZURE_CERTIFICATE_PROFILE: 'variable AZURE_CERTIFICATE_PROFILE',
    AZURE_CLIENT_ID: 'variable AZURE_CLIENT_ID',
    AZURE_TENANT_ID: 'variable AZURE_TENANT_ID',
    AZURE_SUBSCRIPTION_ID: 'variable AZURE_SUBSCRIPTION_ID',
    AZURE_SIGNER_NAME: 'secret AZURE_SIGNER_NAME'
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

function signedConfig(platform = process.platform, env = process.env) {
  requireCredentials(platform, env)
  const config = { extends: './electron-builder.yml' }
  if (platform === 'darwin') config.mac = { forceCodeSigning: true }
  if (platform === 'linux') config.afterAllArtifactBuild = './scripts/sign-linux.js'
  if (platform === 'win32') {
    // The workflow builds the app first, signs it with the Azure action, then builds the installer around it.
    const appOnly = env.WINDOWS_SIGNING_STAGE === 'app'
    config.win = {
      forceCodeSigning: !appOnly,
      signtoolOptions: {
        // Written to app-update.yml so installed apps reject updates from another publisher.
        publisherName: env.AZURE_SIGNER_NAME,
        signingHashAlgorithms: ['sha256'],
        ...(!appOnly && { sign: './scripts/sign-windows.js' })
      }
    }
  }
  return config
}

module.exports = { CREDENTIALS, requireCredentials, signedConfig }

if (require.main === module) {
  try {
    requireCredentials()
  } catch (error) {
    console.error(process.env.GITHUB_ACTIONS ? `::error::${error.message}` : error.message)
    process.exitCode = 1
  }
}
