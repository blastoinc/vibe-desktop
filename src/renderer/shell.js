const api = window.blastoDesktop
const element = id => document.getElementById(id)
const statusLine = element('status')
const themeGroup = element('theme')
let messages, shown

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

function render(data) {
  messages = data.messages
  document.documentElement.lang = data.language
  document.querySelectorAll('[data-text]').forEach(node => { node.textContent = messages[node.dataset.text] })
  element('language').setAttribute('aria-label', messages.language)
  themeGroup.setAttribute('aria-label', messages.theme)
  element('kind').setAttribute('aria-label', messages.identifier)
  element('language').value = data.preference
  appearance(data.theme_preference || data.theme)
  element('title').textContent = messages[data.mode]
  document.body.dataset.mode = data.mode
  element('safe').hidden = data.mode !== 'safe'
  element('setup').hidden = data.mode === 'safe'
  element('launch').hidden = data.mode !== 'launcher'
  element('connect').textContent = data.mode === 'offline' ? messages.retry : messages.connect
  list('projects', data.projects, id => api.launch('project', id))
  list('recent', data.recentWorkspaces, url => {
    element('workspace').value = url
    element('workspace').focus()
  })
  // Theme changes also render, so keep the current status unless the view or language changed.
  const view = data.mode + data.language
  if (view !== shown) {
    shown = view
    if (data.mode === 'offline') note(messages.failed, 'danger')
    else note('')
  }
  document.body.hidden = false
}

async function probe(connect) {
  element('connect').disabled = element('check').disabled = true
  note(messages.checking, 'queued')
  try {
    const text = await api.probe(element('workspace').value, connect)
    const kind = !text ? '' : text === messages.failed || text === messages.invalid ? 'danger' : 'success'
    note(text, kind)
  } catch { note(messages.failed, 'danger') }
  finally { element('connect').disabled = element('check').disabled = false }
}
element('server').onsubmit = event => { event.preventDefault(); probe(true) }
element('check').onclick = () => probe(false)
element('reset').onclick = () => api.reset()
element('jump').onsubmit = async event => {
  event.preventDefault()
  if (!await api.launch(element('kind').value, element('identifier').value.trim())) note(messages.badId, 'danger')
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
  element('workspace').value = data.workspace
  render(data)
  element(data.mode === 'launcher' ? 'identifier' : data.mode === 'safe' ? 'reset' : 'workspace').focus()
})

api.onLocaleChanged(() => api.state().then(render))
