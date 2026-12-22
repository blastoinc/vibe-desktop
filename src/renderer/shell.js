const api = window.blastoDesktop
const element = id => document.getElementById(id)
const statusLine = element('status')
let messages

function list(key, entries, select) {
  const container = element(key)
  container.replaceChildren()
  if (!entries.length) return
  const heading = document.createElement('h2')
  heading.textContent = messages[key]
  container.append(heading)
  for (const entry of entries) {
    const button = document.createElement('button')
    button.className = 'entry secondary'
    button.textContent = entry
    button.onclick = () => select(entry)
    container.append(button)
  }
}

function render(data) {
  messages = data.messages
  document.documentElement.lang = data.language
  document.querySelectorAll('[data-text]').forEach(node => { node.textContent = messages[node.dataset.text] })
  for (const key of ['language', 'theme', 'kind']) {
    element(key).setAttribute('aria-label', messages[key] || messages.identifier)
  }
  element('language').value = data.preference
  element('theme').value = data.theme
  element('title').textContent = messages[data.mode]
  element('intro').textContent = data.mode === 'first' ? messages.intro + " " + messages.signIn : data.mode === 'offline' ? messages.failed : ''
  element('safe').hidden = data.mode !== 'safe'
  element('setup').hidden = data.mode === 'safe'
  element('launch').hidden = data.mode !== 'launcher'
  element('connect').textContent = data.mode === 'offline' ? messages.retry : messages.connect
  list('projects', data.projects, id => api.launch('project', id))
  list('recent', data.recentWorkspaces, url => {
    element('workspace').value = url
    element('workspace').focus()
  })
  statusLine.textContent = ''
  document.body.hidden = false
}

async function probe(connect) {
  element('connect').disabled = element('check').disabled = true
  statusLine.textContent = messages.checking
  try { statusLine.textContent = await api.probe(element('workspace').value, connect) }
  catch { statusLine.textContent = messages.failed }
  finally { element('connect').disabled = element('check').disabled = false }
}
element('server').onsubmit = event => { event.preventDefault(); probe(true) }
element('check').onclick = () => probe(false)
element('reset').onclick = () => api.reset()
element('jump').onsubmit = async event => {
  event.preventDefault()
  if (!await api.launch(element('kind').value, element('identifier').value.trim())) statusLine.textContent = messages.badId
}
for (const key of ['language', 'theme']) {
  element(key).onchange = async event => render(await api.preference(key, event.target.value))
}
api.state().then(data => {
  element('workspace').value = data.workspace
  render(data)
  element(data.mode === 'launcher' ? 'identifier' : data.mode === 'safe' ? 'reset' : 'workspace').focus()
})

api.onLocaleChanged(() => api.state().then(render))
