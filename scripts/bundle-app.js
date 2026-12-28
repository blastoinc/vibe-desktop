const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const root = path.resolve(__dirname, '..')
const output = path.join(root, 'dist-app')

// esbuild writes no source maps unless asked. Entry points are written as output=input.
function esbuild(...args) {
  execFileSync('npx', ['--yes', 'esbuild@0.25.12', ...args, '--bundle', '--minify', '--legal-comments=none'], {
    cwd: root, stdio: 'inherit', shell: process.platform === 'win32' // npx is a .cmd file on Windows.
  })
}

fs.rmSync(output, { recursive: true, force: true })
// Runtime dependencies and the locale catalogs are bundled into main.js.
esbuild('preload-switcher=src/preload/switcher.js', 'main=src/main/index.js', 'preload=src/preload/index.js', 'preload-find=src/preload/find.js',
  '--platform=node', '--format=cjs', '--external:electron', '--outdir=dist-app')
esbuild('switcher=src/renderer/switcher.js', 'switcher=src/renderer/switcher.css',
  'shell=src/renderer/shell.js', 'shell=src/renderer/shell.css',
  'find=src/renderer/find.css',
  '--platform=browser', '--format=iife', '--external:*.woff2', '--outdir=dist-app/renderer')
fs.cpSync(path.join(root, 'src/renderer/fonts'), path.join(output, 'renderer/fonts'), { recursive: true })
for (const name of ['switcher.html', 'shell.html', 'find.html']) {
  fs.copyFileSync(path.join(root, 'src/renderer', name), path.join(output, 'renderer', name))
}
