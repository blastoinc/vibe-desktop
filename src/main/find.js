const { pathToFileURL } = require('node:url')
const paths = require('./paths')
const { preferences } = require('./security')
const { canvas } = require('../shared/theme')

function finder({ BrowserWindow, ipcMain }, parent, messages, target = parent.webContents, background = () => canvas(false)) {
  const url = pathToFileURL(paths.find).href
  let panel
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
      panel = new BrowserWindow({ parent, width: 440, height: 56, useContentSize: true, resizable: false,
        title: messages().find, backgroundColor: background(),
        webPreferences: { ...preferences, preload: paths.findPreload } })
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
