const { contextBridge, ipcRenderer } = require('electron')

// Workspace API. Each invocation is also authorized in the main process.
function subscribe(channel, callback) {
  if (typeof callback !== 'function') throw new TypeError()
  const handler = (_, payload) => callback(payload)
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}

const api = {
  platform: 'desktop',
  onLocaleChanged: callback => subscribe('locale', callback),
  onThemeChanged: callback => subscribe('theme', callback),
  startOAuthFlow: (provider, transport) => ipcRenderer.invoke('oauth', provider, transport),
  onAuthCallback(callback) {
    const unsubscribe = subscribe('auth-callback', callback)
    ipcRenderer.invoke('auth-ready').catch(() => {})
    return unsubscribe
  },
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

if (process.isMainFrame && ['https:', 'http:'].includes(location.protocol)) {
  if (window.addEventListener) window.addEventListener('blasto:entitlements-change', event => {
    const revision = event.detail?.revision
    if (Number.isSafeInteger(revision)) ipcRenderer.invoke('entitlement-revision', revision).catch(() => {})
  })
  subscribe('open-help', hash => {
    if (hash !== '#help/docs' && hash !== '#help/assistant') return
    if (location.hash === hash) {
      window.dispatchEvent(new HashChangeEvent('hashchange', { oldURL: location.href, newURL: location.href }))
    } else location.hash = hash
  })
  api.onLocaleChanged(language => {
    document.documentElement.lang = language
    window.dispatchEvent(new CustomEvent('blasto:locale-change', { detail: language }))
  })
  api.onThemeChanged(theme => {
    document.documentElement.dataset.desktopTheme = theme.dark ? 'dark' : 'light'
    window.dispatchEvent(new CustomEvent('blasto:theme-change', { detail: theme }))
  })
}
