const path = require('node:path')
async function folder(dialog, window, title) {
  const { canceled, filePaths } = await dialog.showOpenDialog(window, { title, properties: ['openDirectory'] })
  if (canceled || !filePaths[0] || !path.isAbsolute(filePaths[0])) return null
  const normalized = path.normalize(filePaths[0])
  return { path: normalized, name: path.basename(normalized) }
}
module.exports = { folder }
