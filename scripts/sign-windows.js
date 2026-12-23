const path = require('node:path')
const { execFileSync } = require('node:child_process')

// electron-builder calls this for the uninstaller, the elevation helper and the installer.
// Signing during the build keeps the checksums in latest.yml and the blockmap correct.
function sign({ path: file }) {
  execFileSync('pwsh', ['-NoProfile', '-NonInteractive', '-File', path.join(__dirname, 'sign-windows.ps1'), '-Path', file], { stdio: 'inherit' })
}

module.exports = { sign }
