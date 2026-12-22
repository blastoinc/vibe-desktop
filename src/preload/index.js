const { contextBridge, ipcRenderer } = require('electron')

// Workspace API. Each invocation is also authorized in the main process.
const api = {
  /** @returns {Promise<{name:string,path:string}|null>} */
  chooseRepository: () => ipcRenderer.invoke('folder'),
  /** @param {string} body @param {string} deepLink @returns {Promise<boolean>} */
  notify: (body, deepLink) => ipcRenderer.invoke('notify', body, deepLink)
}
if (location.protocol === 'file:') Object.assign(api, {
  /** Returns the localized shell model and recent items. */
  state: () => ipcRenderer.invoke('state'),
  /** @param {'theme'|'language'} key @param {string} value */
  preference: (key, value) => ipcRenderer.invoke('preference', key, value),
  /** @param {string} origin @param {boolean} connect */
  probe: (origin, connect) => ipcRenderer.invoke('probe', origin, connect),
  /** @param {'project'|'worksheet'} kind @param {string} id */
  launch: (kind, id) => ipcRenderer.invoke('launch', kind, id),
  /** @returns {Promise<void>} */
  reset: () => ipcRenderer.invoke('reset')
})
if (process.isMainFrame) contextBridge.exposeInMainWorld('blastoDesktop', api)
