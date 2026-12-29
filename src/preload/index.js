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
  /** @param {'theme'|'theme_preference'|'language'} key @param {string} value */
  preference: (key, value) => ipcRenderer.invoke('preference', key, value),
  /** @param {string} origin @param {boolean} connect */
  probe: (origin, connect) => ipcRenderer.invoke('probe', origin, connect),
  signIn: url => ipcRenderer.invoke('sign-in', url),
  signInQr: url => ipcRenderer.invoke('qr-start', url),
  pollQr: () => ipcRenderer.invoke('qr-poll'),
  cancelQr: () => ipcRenderer.invoke('qr-cancel'),
  passwordLogin: (url, username, password) => ipcRenderer.invoke('password-login', url, username, password),
  /** @param {'project'} kind @param {string} id */
  launch: (kind, id) => ipcRenderer.invoke('launch', kind, id),
  /** @returns {Promise<void>} */
  reset: () => ipcRenderer.invoke('reset')
})
if (process.isMainFrame) contextBridge.exposeInMainWorld('blastoDesktop', api)

function applyTheme(theme) {
  if (typeof document === 'undefined' || !document.documentElement || !theme) return
  const preference = ['system', 'light', 'dark'].includes(theme.preference || theme.source)
    ? (theme.preference || theme.source) : 'system'
  const dark = typeof theme.dark === 'boolean' ? theme.dark
    : preference === 'dark' || (preference === 'system' && typeof window !== 'undefined' &&
      !!window.matchMedia?.('(prefers-color-scheme: dark)').matches)
  document.documentElement.dataset.theme = preference
  document.documentElement.dataset.module = 'vibe'
  document.documentElement.dataset.desktopTheme = dark ? 'dark' : 'light'
  try { localStorage.setItem('blasto.theme_preference', preference) } catch {}
  try { localStorage.setItem('blasto_theme_preference', preference) } catch {}
}

if (process.isMainFrame && ['https:', 'http:'].includes(location.protocol)) {
  let cached
  try { cached = localStorage.getItem('blasto.theme_preference') || localStorage.getItem('blasto_theme_preference') } catch {}
  const initial = cached || process.argv?.find?.(value => value.startsWith('--blasto-theme='))?.slice(15)
  applyTheme({ preference: initial, source: initial })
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
  subscribe('new-session', () => { location.hash = '#new' })
  api.onLocaleChanged(language => {
    // The web client reads this choice when a page loads. It owns the lang of the page, so leave that alone.
    try { localStorage.setItem('vibe.preferred_language', language) } catch {}
    window.dispatchEvent(new CustomEvent('blasto:locale-change', { detail: language }))
  })
  api.onThemeChanged(theme => {
    applyTheme(theme)
    window.dispatchEvent(new CustomEvent('blasto:theme-change', { detail: theme }))
  })
}
