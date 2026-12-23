const path = require('node:path')

// Development runs from src/main. Packages run the bundled dist-app/main.js.
const development = path.basename(__dirname) === 'main'
const file = (source, compiled) => path.join(__dirname, development ? source : compiled)

module.exports = {
  shell: file('../renderer/shell.html', 'renderer/shell.html'),
  find: file('../renderer/find.html', 'renderer/find.html'),
  preload: file('../preload/index.js', 'preload.js'),
  findPreload: file('../preload/find.js', 'preload-find.js'),
  asset: name => path.join(file('../../assets', '../assets'), name)
}
