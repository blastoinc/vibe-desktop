const { signedConfig, applySigningEnv } = require('./scripts/signing')

module.exports = () => {
  applySigningEnv()
  return signedConfig()
}
