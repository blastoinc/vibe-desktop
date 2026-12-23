const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

function check(dir) {
  for (const file of fs.readdirSync(dir, { withFileTypes: true })) {
    const name = path.join(dir, file.name)
    if (file.isDirectory() && !['node_modules', 'dist', 'dist-app', '.git'].includes(file.name)) check(name)
    if (file.isFile() && name.endsWith('.js')) execFileSync(process.execPath, ['--check', name], { stdio: 'inherit' })
  }
}
check('.')
