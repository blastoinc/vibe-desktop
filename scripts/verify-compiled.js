const fs = require('node:fs')
const path = require('node:path')
const { parseArgs } = require('node:util')

const icons = ['command-center', 'core', 'vibe', 'pulse', 'bots', 'admin'].map(id => 'assets/repo-icons/' + id + '.svg')
const COMPILED = ['preload-switcher.js', 'renderer/switcher.js', 'renderer/switcher.css', 'renderer/switcher.html',
  'main.js', 'preload.js', 'preload-find.js',
  'renderer/shell.html', 'renderer/shell.js', 'renderer/shell.css',
  'renderer/find.html', 'renderer/find.css',
  'renderer/fonts/geist.woff2', 'renderer/fonts/geist-LICENSE.txt',
  'renderer/fonts/outfit.woff2', 'renderer/fonts/outfit-LICENSE.txt'].map(name => 'dist-app/' + name)
const PACKAGED = [...COMPILED, ...icons, 'package.json', 'assets/icon-256.png', 'assets/tray-icon.png']
const ALLOWED = /^(dist-app\/.+\.(js|css|html)|dist-app\/renderer\/fonts\/[\w-]+\.(woff2|txt)|assets\/[^/]+\.png|package\.json|LICENSE)$/
const SOURCE = /(^|\/)(src|tests?|specs?|scripts|node_modules)\/|\.(tsx?|mts|cts|jsx|py|map)$|\.(test|spec)\.js$/i

// Both readers return a map of slash-separated file names to their contents.
function readDir(dir, prefix = '') {
  const files = new Map()
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name)
    if (entry.isDirectory()) for (const item of readDir(file, prefix + entry.name + '/')) files.set(...item)
    else files.set(prefix + entry.name, fs.readFileSync(file))
  }
  return files
}

// ASAR layout: uint32 4, uint32 header size, uint32 payload size, uint32 JSON length, JSON, file data.
function readAsar(file) {
  const archive = fs.readFileSync(file)
  if (archive.length < 16 || archive.readUInt32LE(0) !== 4) throw new Error(`${file} is not an ASAR archive.`)
  const data = 8 + archive.readUInt32LE(4)
  const header = JSON.parse(archive.toString('utf8', 16, 16 + archive.readUInt32LE(12)))
  const files = new Map()
  function walk(node, prefix) {
    for (const [name, entry] of Object.entries(node.files)) {
      if (entry.files) walk(entry, prefix + name + '/')
      else if (entry.unpacked || entry.link) throw new Error(`${file} has an unpacked or linked file: ${prefix + name}`)
      else {
        const start = data + Number(entry.offset)
        if (!(start + entry.size <= archive.length)) throw new Error(`${file} is truncated at ${prefix + name}.`)
        files.set(prefix + name, archive.subarray(start, start + entry.size))
      }
    }
  }
  walk(header, '')
  return files
}

function findAsars(target) {
  if (fs.statSync(target).isFile()) return [target]
  return fs.readdirSync(target, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(target, entry.name)
    if (entry.isDirectory()) return findAsars(file)
    return entry.isFile() && entry.name === 'app.asar' ? [file] : []
  })
}

// Minified code has very few line breaks. The source averages about 40 characters per line.
function minified(content) {
  const text = content.toString().trim()
  return text.length / text.split('\n').length >= 100
}

function problems(files, required) {
  const found = required.filter(name => !files.has(name)).map(name => `missing ${name}`)
  for (const [name, content] of files) {
    if (SOURCE.test(name) || (!icons.includes(name) && !ALLOWED.test(name))) found.push(`unexpected file ${name}`)
    else if (content.includes('sourceMappingURL')) found.push(`source map reference in ${name}`)
    else if (/\.(js|css)$/.test(name) && !minified(content)) found.push(`not minified: ${name}`)
  }
  return found
}

const verifyDir = dir => problems(readDir(dir, 'dist-app/'), COMPILED)

function verifyAsar(file) {
  const files = readAsar(file)
  const found = problems(files, PACKAGED)
  const main = files.has('package.json') && JSON.parse(files.get('package.json')).main
  if (main !== 'dist-app/main.js') found.push(`package.json main is ${main}`)
  return found
}

module.exports = { findAsars, verifyAsar, verifyDir }

if (require.main === module) {
  try {
    const { values } = parseArgs({ options: { dir: { type: 'string' }, asar: { type: 'string' } } })
    if (!values.dir && !values.asar) throw new Error('Usage: verify-compiled.js [--dir <dist-app>] [--asar <app.asar or dist>]')
    const results = values.dir ? [[values.dir, verifyDir(values.dir)]] : []
    if (values.asar) {
      const archives = findAsars(values.asar)
      if (!archives.length) throw new Error(`No app.asar found in ${values.asar}.`)
      results.push(...archives.map(file => [file, verifyAsar(file)]))
    }
    for (const [target, found] of results) {
      if (!found.length) console.log(`${target} has only compiled output.`)
      for (const problem of found) console.error(`${target}: ${problem}`)
      if (found.length) process.exitCode = 1
    }
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
