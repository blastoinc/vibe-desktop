const fs = require('node:fs')
const path = require('node:path')
const { parse, stringify } = require('yaml')

// electron-builder skips rewriting app-update.yml when --prepackaged is set.
// Write the verified Authenticode publisher into the unpacked app before the installer build.
function embedWindowsPublisher(appOutDir, publisherName) {
  const name = String(publisherName || '').trim()
  if (!name) throw new Error('WINDOWS_PUBLISHER_NAME is missing.')
  const file = path.join(appOutDir, 'resources', 'app-update.yml')
  if (!fs.existsSync(file)) throw new Error(`${file} is missing.`)
  const config = parse(fs.readFileSync(file, 'utf8')) || {}
  config.publisherName = [name]
  fs.writeFileSync(file, stringify(config))
  return file
}

module.exports = { embedWindowsPublisher }

if (require.main === module) {
  try {
    const file = embedWindowsPublisher(process.argv[2], process.argv[3] || process.env.WINDOWS_PUBLISHER_NAME)
    console.log(`Wrote publisherName to ${file}`)
  } catch (error) {
    console.error(process.env.GITHUB_ACTIONS ? `::error::${error.message}` : error.message)
    process.exitCode = 1
  }
}
