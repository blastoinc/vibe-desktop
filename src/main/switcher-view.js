const { pathToFileURL } = require('node:url')
const { preferences, trusted } = require('./security')
const { entitlements, probe } = require('./switcher')
const paths = require('./paths')

function switcherView(electron, win, workspace, client, origin, labels, updateMenu, logout, accounts) {
  const { WebContentsView, app, ipcMain, shell, powerMonitor } = electron
  const header = new WebContentsView({ webPreferences: { ...preferences, preload: paths.switcherPreload } })
  const page = header.webContents
  const url = pathToFileURL(paths.switcher).href
  header.setBackgroundColor('#00000000')
  win.contentView.addChildView(workspace)
  win.contentView.addChildView(header)
  let expanded = false, ready = false, signedOut = false
  let bearer, restoreWorkspace
  const cache = entitlements((target, options) => {
    if (!origin() || !trusted(target, origin())) throw new Error('Workspace changed')
    if (bearer?.origin === origin()) options.headers.Authorization = bearer.value
    return client.fetch(target, options)
  }, () => {
    render()
    updateMenu()
  })
  const multiple = () => ready && cache.rows().length > 1
  // Quitting destroys the workspace view while its last requests are still reaching the session.
  const fromWorkspace = id => !!workspace.webContents && id === workspace.webContents.id
  function layout() {
    const [width, height] = win.getContentSize()
    workspace.setBounds({ x: 0, y: 48, width, height: Math.max(0, height - 48) })
    header.setBounds({ x: 0, y: 0, width, height: expanded ? height : 48 })
  }
  function render() {
    if (!ready) return
    if (!multiple() && !accounts) {
      expanded = false
      layout()
    }
    page.send('apps', { ...labels(), suspended: cache.suspended(),
      apps: cache.rows().map(({ id, name, icon_key }) => ({ id, name, icon_key })) })
    if (accounts) page.send('accounts', { ...labels(), ...accounts.state() })
  }
  function refresh(throttle = false) {
    if (!signedOut) return cache.refresh(origin(), throttle)
  }
  function clear() {
    signedOut = true
    bearer = null
    cache.reset(origin(), cache.suspended())
  }
  function authenticate(credential, now = true) {
    signedOut = false
    bearer = credential
    cache.reset(origin(), cache.suspended())
    if (now) refresh()
  }
  // Token-only workspaces supply their own bearer on same-origin API requests.
  function observe(details, value) {
    if (signedOut || !fromWorkspace(details.webContentsId) || !origin() ||
        details.frame !== workspace.webContents.mainFrame || !trusted(details.url, origin()) ||
        !/^Bearer [!-~]{1,16384}$/i.test(value) || bearer?.value === value) return
    const path = new URL(details.url).pathname
    if (path.startsWith('/api/') && path !== '/api/auth/logout') authenticate({ origin: origin(), value })
  }
  function jump() {
    if (multiple()) {
      if (!expanded) restoreWorkspace = workspace.webContents.isFocused()
      page.focus()
      page.send('jump')
    }
  }
  ipcMain.handle('switcher', async (event, ...args) => {
    const frame = event.senderFrame
    if (event.sender !== page || !frame || frame !== page.mainFrame || frame.url !== url ||
        args.length !== 1 || typeof args[0] !== 'string') return false
    const [action] = args
    if (action === 'close' || action === 'restore' || action === 'expand') {
      expanded = action === 'expand'
      layout()
      if (expanded) page.focus()
      else {
        if (action === 'restore' && restoreWorkspace) workspace.webContents.focus()
        restoreWorkspace = false
      }
      return true
    }
    const web = action.startsWith('browser:')
    const id = web ? action.slice(8) : action
    if (!multiple() || !origin() || !cache.rows().some(row => row.id === id)) return false
    return cache.launch(id, scheme => !web && probe(scheme, app), link => shell.openExternal(link)).catch(() => false)
  })
  if (accounts) ipcMain.handle('account', async (event, ...args) => {
    const frame = event.senderFrame
    if (event.sender !== page || !frame || frame !== page.mainFrame || frame.url !== url ||
        args.length !== 2 || typeof args[0] !== 'string' ||
        !(args[1] === null || typeof args[1] === 'string')) return false
    const [action, id] = args
    if (action === 'switch' && typeof id === 'string') return accounts.switchTo(id)
    if (action === 'add') return accounts.add()
    if (action === 'sign-out') return accounts.signOut()
    if (action === 'sign-out-all') return accounts.signOutAll()
    if (action === 'link' || action === 'link-refresh') return accounts.link()
    return false
  })
  page.setWindowOpenHandler(() => ({ action: 'deny' }))
  for (const event of ['will-navigate', 'will-frame-navigate', 'will-redirect']) {
    page.on(event, e => e.preventDefault())
  }
  page.on('did-finish-load', () => {
    ready = page.getURL() === url
    expanded = false
    layout()
    render()
    updateMenu()
  })
  page.on('render-process-gone', () => {
    ready = expanded = false
    layout()
    updateMenu()
  })
  win.on('resize', layout)
  layout()
  page.loadURL(url).catch(() => {})
  const resume = () => refresh(true)
  win.on('focus', resume)
  powerMonitor.on('resume', resume)
  win.on('closed', () => {
    powerMonitor.off('resume', resume)
    ready = false
    page.close()
    workspace.webContents?.close()
  })

  // Observe removals immediately. Only workspace responses can signal a new cookie session,
  // so a sliding expiry on the switcher's own requests cannot trigger a fetch loop.
  client.cookies.on('changed', (_, cookie, cause, removed) => {
    if (!removed || cause === 'overwrite' || !origin() || bearer || !cookie.domain ||
        !/session|auth|token|sid/i.test(cookie.name)) return
    const host = new URL(origin()).hostname
    const domain = cookie.domain.replace(/^\./, '')
    if (host !== domain && (cookie.hostOnly || !host.endsWith('.' + domain))) return
    clear()
  })
  client.webRequest.onBeforeRequest((details, done) => {
    if (fromWorkspace(details.webContentsId) && origin() && trusted(details.url, origin()) &&
        /^\/(api\/auth\/)?logout\/?$/.test(new URL(details.url).pathname)) {
      clear()
      logout()
    }
    done({})
  })
  client.webRequest.onCompleted(({ url, statusCode, responseHeaders, webContentsId }) => {
    if (!origin() || !trusted(url, origin())) return
    const path = new URL(url).pathname
    if (statusCode === 402) return cache.reset(origin(), true)
    if (!fromWorkspace(webContentsId)) return
    if (statusCode === 401 && path.startsWith('/api/')) return cache.reset(origin(), cache.suspended())
    if (statusCode < 200 || statusCode >= 400) return
    const header = name => Object.entries(responseHeaders || {}).find(([key]) => key.toLowerCase() === name)?.[1]
    const login = /^\/api\/auth\/(login|verify|sso\/callback|github\/callback|cloudflare\/callback)$/.test(path)
    const cookie = header('set-cookie')?.some(line => /^[^=;]*(session|auth|token|sid)[^=;]*=[^;]+/i.test(line))
    if (login || (cookie && !signedOut && !bearer)) {
      authenticate()
    } else if (path === '/api/entitlements/sync') {
      revision(Infinity)
    } else {
      const value = Number((header('x-blasto-switcher-revision') || header('x-entitlements-revision'))?.[0])
      if (Number.isSafeInteger(value) && value >= 0) revision(value)
    }
  })
  function revision(value) {
    if (!signedOut) cache.revisionChanged(value)
  }
  return { render, refresh, clear, authenticate, observe, multiple, jump, revision, suspended: cache.suspended }
}

module.exports = { switcherView }
