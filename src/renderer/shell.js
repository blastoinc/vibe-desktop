const api = window.blastoDesktop
const element = id => document.getElementById(id)
const statusLine = element('status')
const themeGroup = element('theme')
let messages, shown, failed, qrTimer, qrTick

function note(text, kind) {
  statusLine.textContent = text || ''
  if (kind) statusLine.dataset.kind = kind
  else delete statusLine.dataset.kind
}

function appearance(value) {
  const preference = ['system', 'light', 'dark'].includes(value) ? value : 'system'
  document.documentElement.dataset.theme = preference
  for (const button of themeGroup.querySelectorAll('[data-theme-value]')) {
    button.setAttribute('aria-checked', String(button.dataset.themeValue === preference))
  }
}

function list(key, entries, select) {
  const container = element(key)
  container.replaceChildren()
  if (!entries.length) return
  const heading = document.createElement('h2')
  heading.textContent = messages[key]
  container.append(heading)
  for (const entry of entries) {
    const button = document.createElement('button')
    button.className = 'entry'
    button.textContent = entry
    button.onclick = () => select(entry)
    container.append(button)
  }
}

function more(open) {
  element('advanced').hidden = !open
  element('more').setAttribute('aria-expanded', String(open))
}

function render(data) {
  messages = data.messages
  document.documentElement.lang = data.language
  document.querySelectorAll('[data-text]').forEach(node => { node.textContent = messages[node.dataset.text] })
  element('language').setAttribute('aria-label', messages.language)
  themeGroup.setAttribute('aria-label', messages.theme)
  element('language').value = data.preference
  appearance(data.theme_preference || data.theme)
  const signedOut = data.mode === 'first' || data.mode === 'offline' || data.addingAccount
  element('title').textContent = messages[data.addingAccount ? 'addAccount' : data.mode === 'offline' ? 'offline' : 'signInTitle']
  element('safe-title').textContent = messages.safe
  element('launch-title').textContent = messages.launcher
  element('setup-title').textContent = messages.settings
  // The outline also stays while the workspace loads behind it.
  document.body.dataset.mode = data.mode === 'remote' ? 'opening' : data.mode
  element('safe').hidden = data.mode !== 'safe'
  element('login').hidden = !signedOut || data.mode === 'safe'
  element('setup').hidden = data.mode !== 'settings'
  element('launch').hidden = data.mode !== 'launcher'
  element('retry').hidden = !(failed || data.mode === 'offline' || data.retry)
  if (!element('blasto').value) element('blasto').value = data.lastBlastoUrl || data.workspace || ''
  if (!element('workspace').value) element('workspace').value = data.workspace || data.lastBlastoUrl || ''
  list('projects', data.projects, id => api.launch('project', id))
  list('recent', data.recentWorkspaces, url => {
    element('blasto').value = url
    element('blasto').focus()
  })
  const view = data.mode + data.language + String(!!data.addingAccount)
  if (view !== shown) {
    shown = view
    if (data.mode === 'offline') {
      failed = true
      note(messages.failed, 'danger')
    } else if (!failed) note('')
  }
  document.body.hidden = false
}

async function probe(connect, field) {
  const input = element(field)
  element('connect').disabled = element('check').disabled = true
  element('setup-connect').disabled = element('setup-check').disabled = true
  note(messages.checking, 'queued')
  try {
    const text = await api.probe(input.value, connect)
    const kind = !text ? '' : text === messages.failed || text === messages.invalid ? 'danger' : 'success'
    failed = kind === 'danger'
    element('retry').hidden = !failed
    note(text, kind)
  } catch {
    failed = true
    element('retry').hidden = false
    note(messages.failed, 'danger')
  } finally {
    element('connect').disabled = element('check').disabled = false
    element('setup-connect').disabled = element('setup-check').disabled = false
  }
}

async function signIn() {
  stopQr()
  element('signin-core').disabled = element('retry').disabled = true
  note(messages.checking, 'queued')
  try {
    const result = await api.signIn(element('blasto').value)
    if (result === true || result === '') {
      failed = false
      note('')
    } else {
      failed = true
      element('retry').hidden = false
      note(typeof result === 'string' && result ? result : messages.ssoFailed, 'danger')
    }
  } catch {
    failed = true
    element('retry').hidden = false
    note(messages.ssoFailed, 'danger')
  } finally {
    element('signin-core').disabled = element('retry').disabled = false
  }
}

function stopQr() {
  clearInterval(qrTimer)
  clearInterval(qrTick)
  qrTimer = qrTick = null
  api.cancelQr?.()
}

function showQr(svg) {
  const host = element('qr-image')
  host.replaceChildren()
  if (typeof DOMParser !== 'function' || typeof svg !== 'string') return
  const node = new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement
  if (node?.nodeName?.toLowerCase() === 'svg') host.append(document.importNode(node, true))
}

function tickQr(expiresAt) {
  const left = Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000))
  element('qr-countdown').textContent = messages.qrCountdown.replace('{{seconds}}', String(left))
  if (!left) {
    stopQr()
    note(messages.qrExpired, 'danger')
  }
}

async function startQr() {
  stopQr()
  element('qr-signin').disabled = element('qr-refresh').disabled = true
  note(messages.checking, 'queued')
  try {
    const result = await api.signInQr(element('blasto').value)
    if (!result || typeof result !== 'object' || !result.svg) {
      failed = true
      element('retry').hidden = false
      note(typeof result === 'string' && result ? result : messages.ssoFailed, 'danger')
      return
    }
    failed = false
    element('qr-panel').hidden = false
    showQr(result.svg)
    note(messages.qrWaiting, 'queued')
    tickQr(result.expiresAt)
    qrTick = setInterval(() => tickQr(result.expiresAt), 1000)
    qrTimer = setInterval(async () => {
      try {
        const status = await api.pollQr()
        if (status === true) {
          stopQr()
          note('')
        } else if (status === 'expired' || status === 'denied') {
          stopQr()
          failed = true
          element('retry').hidden = false
          note(status === 'expired' ? messages.qrExpired : messages.ssoFailed, 'danger')
        }
      } catch {
        stopQr()
        failed = true
        element('retry').hidden = false
        note(messages.ssoFailed, 'danger')
      }
    }, 1500)
  } catch {
    failed = true
    element('retry').hidden = false
    note(messages.ssoFailed, 'danger')
  } finally {
    element('qr-signin').disabled = element('qr-refresh').disabled = false
  }
}

async function passwordSignIn() {
  stopQr()
  element('password-submit').disabled = true
  note(messages.checking, 'queued')
  try {
    const result = await api.passwordLogin(element('blasto').value, element('username').value, element('password').value)
    if (result === true || result === '') {
      failed = false
      note('')
    } else {
      failed = true
      element('retry').hidden = false
      note(typeof result === 'string' && result ? result : messages.passwordFailed, 'danger')
    }
  } catch {
    failed = true
    element('retry').hidden = false
    note(messages.passwordFailed, 'danger')
  } finally {
    element('password-submit').disabled = false
  }
}

element('signin').onsubmit = event => { event.preventDefault(); signIn() }
element('retry').onclick = () => signIn()
element('qr-signin').onclick = () => startQr()
element('qr-refresh').onclick = () => startQr()
element('password-login').onsubmit = event => { event.preventDefault(); passwordSignIn() }
element('more').onclick = () => more(element('advanced').hidden)
element('server').onsubmit = event => { event.preventDefault(); probe(true, 'blasto') }
element('check').onclick = () => probe(false, 'blasto')
element('workspace-form').onsubmit = event => { event.preventDefault(); probe(true, 'workspace') }
element('setup-check').onclick = () => probe(false, 'workspace')
element('setup-connect').onclick = () => probe(true, 'workspace')
element('reset').onclick = () => api.reset()
element('jump').onsubmit = async event => {
  event.preventDefault()
  if (!await api.launch('project', element('identifier').value.trim())) note(messages.badId, 'danger')
}
element('language').onchange = async event => render(await api.preference('language', event.target.value))
themeGroup.onclick = async event => {
  const button = event.target.closest('[data-theme-value]')
  if (!button) return
  const data = await api.preference('theme', button.dataset.themeValue)
  render(data)
  note(data.synced === false ? messages.themeLocal : messages.themeSaved, data.synced === false ? 'warning' : 'success')
}
api.state().then(data => {
  element('blasto').value = data.lastBlastoUrl || data.workspace || ''
  element('workspace').value = data.workspace || data.lastBlastoUrl || ''
  render(data)
  const focus = data.mode === 'launcher' ? 'identifier' : data.mode === 'safe' ? 'reset' :
    data.mode === 'settings' ? 'workspace' : 'blasto'
  element(focus).focus()
})

api.onLocaleChanged(() => api.state().then(render))
