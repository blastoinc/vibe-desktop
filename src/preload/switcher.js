const { contextBridge, ipcRenderer } = require('electron')

if (process.isMainFrame) contextBridge.exposeInMainWorld('switcher', {
  onApps: callback => ipcRenderer.on('apps', (_, data) => callback(data)),
  onJump: callback => ipcRenderer.on('jump', () => callback()),
  expand: (open, restore) => ipcRenderer.invoke('switcher', open ? 'expand' : restore ? 'restore' : 'close'),
  launch: (id, web) => ipcRenderer.invoke('switcher', web ? 'browser:' + id : id),
  onAccounts: callback => ipcRenderer.on('accounts', (_, data) => callback(data)),
  account: (action, id) => ipcRenderer.invoke('account', action, id ?? null)
})
