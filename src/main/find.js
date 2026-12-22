const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { preferences } = require('./security')

function finder({ BrowserWindow, ipcMain }, parent, messages) {
  const url = pathToFileURL(path.join(__dirname, '../renderer/find.html')).href
  let panel
  const target = parent.webContents
  ipcMain.handle('find', (event, query, forward, next) => {
    if (!panel || event.sender !== panel.webContents || !event.senderFrame ||
        event.senderFrame !== panel.webContents.mainFrame || event.senderFrame.url !== url ||
        typeof query !== 'string' || query.length > 512 ||
        typeof forward !== 'boolean' || typeof next !== 'boolean') return
    if (query) target.findInPage(query, { forward, findNext: next })
    else target.stopFindInPage('clearSelection')
  })
  function refresh() {
    if (!panel) return
    panel.setTitle(messages().find)
    panel.webContents.send('labels', messages())
  }
  target.on('did-navigate', () => panel?.close())
  return {
    refresh,
    open() {
      if (panel) return panel.focus()
      panel = new BrowserWindow({ parent, width: 490, height: 120, resizable: false,
        title: messages().find, webPreferences: { ...preferences, preload: path.join(__dirname, '../preload/find.js') } })
      panel.removeMenu()
      panel.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      panel.webContents.on('will-navigate', event => event.preventDefault())
      panel.on('closed', () => {
        panel = null
        if (!target.isDestroyed()) target.stopFindInPage('clearSelection')
      })
      panel.loadURL(url).then(refresh).catch(() => panel?.close())
    }
  }
}
module.exports = { finder }
