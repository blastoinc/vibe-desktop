const bridge = window.switcher
const brand = document.querySelector('#brand')
const notice = document.querySelector('header [role=status]')
const current = { id: 'vibe', icon_key: 'vibe', name: 'Blasto Vibe' }
let apps = [], messages, trigger, panel, lastModel

function label(element, text) {
  element.setAttribute('aria-label', text)
}

function identify(element, app) {
  const icon = document.createElement('img')
  icon.src = '../../assets/repo-icons/' + app.icon_key + '.svg'
  icon.alt = ''
  icon.setAttribute('aria-hidden', 'true')
  const name = document.createElement('span')
  name.textContent = app.name
  element.append(icon, name)
}

function dismiss(restore = false) {
  if (!panel) return
  panel.remove()
  panel = null
  bridge.expand(false, restore)
  trigger.setAttribute('aria-expanded', 'false')
  trigger.focus()
}

async function select(app, event) {
  dismiss()
  if (app.id === current.id) return
  const model = lastModel
  const opened = await bridge.launch(app.id, event.ctrlKey || event.metaKey)
  if (!opened && lastModel === model) notice.textContent = messages.switcher_error
}

function show(quick) {
  if (apps.length <= 1) return
  if (quick && panel?.querySelector('input')) return panel.querySelector('input').focus()
  dismiss()
  notice.textContent = ''
  panel = document.querySelector(quick ? '#jump' : '#menu').content.firstElementChild.cloneNode(true)
  const list = panel.querySelector('#apps')
  const input = panel.querySelector('input')
  let index, results
  label(list, messages.switcher_menu_label)
  if (quick) {
    label(panel.querySelector('section'), messages.switcher_sheet_title)
    label(input, messages.switcher_search_placeholder)
    input.placeholder = messages.switcher_search_placeholder
    input.oninput = filter
    panel.onclick = event => { if (event.target === event.currentTarget) dismiss(true) }
  } else trigger.setAttribute('aria-expanded', 'true')

  function highlight(next) {
    if (!results.length) return
    index = (next + results.length) % results.length
    const option = list.children[index]
    if (quick) {
      for (const row of list.children) row.setAttribute('aria-selected', String(row === option))
      input.setAttribute('aria-activedescendant', option.id)
      option.scrollIntoView({ block: 'nearest' })
    } else option.focus()
  }

  function filter() {
    const query = input?.value.trim().toLowerCase() || ''
    results = apps.filter(app => app.name.toLowerCase().includes(query))
    list.replaceChildren()
    if (quick) {
      const empty = panel.querySelector('[role=status]')
      empty.className = results.length ? 'count' : ''
      empty.textContent = results.length ? messages.switcher_menu_label + ' (' + results.length + ')' : messages.switcher_no_results
      input.removeAttribute('aria-activedescendant')
    }
    results.forEach((app, i) => {
      const row = document.createElement(quick ? 'div' : 'button')
      row.id = 'app-' + app.id
      row.className = 'row'
      row.setAttribute('role', quick ? 'option' : 'menuitemradio')
      if (!quick) {
        row.tabIndex = -1
        row.setAttribute('aria-checked', String(app.id === current.id))
        row.onfocus = () => { index = i }
      } else {
        row.onmousedown = event => event.preventDefault()
        row.onmousemove = () => { if (index !== i) highlight(i) }
      }
      identify(row, app)
      if (app.id === current.id) {
        row.setAttribute('aria-current', 'page')
        label(row, app.name + ', ' + messages.switcher_current_badge)
        const check = document.createElement('b')
        check.setAttribute('aria-hidden', 'true')
        check.textContent = '✓'
        row.append(check)
      }
      row.onclick = event => select(app, event)
      list.append(row)
    })
    highlight(0)
  }

  panel.onkeydown = event => {
    if (event.isComposing) return
    switch (event.key) {
      case 'ArrowUp': highlight(index - 1); break
      case 'ArrowDown': highlight(index + 1); break
      case 'Home': highlight(0); break
      case 'End': highlight(results.length - 1); break
      case 'Enter': if (results[index]) select(results[index], event); break
      case 'Escape': dismiss(quick); break
      case 'Tab': if (quick) input.focus(); else dismiss(); break
      default: return
    }
    event.preventDefault()
  }
  bridge.expand(true)
  document.body.append(panel)
  input?.focus()
  filter()
}

document.addEventListener('click', event => {
  if (panel && !panel.contains(event.target) && !trigger.contains(event.target)) dismiss()
}, true)
bridge.onJump(() => show(true))
bridge.onApps(model => {
  document.documentElement.lang = model.language
  document.documentElement.dataset.theme = ['system', 'light', 'dark'].includes(model.preference)
    ? model.preference : model.dark ? 'dark' : 'light'
  const key = JSON.stringify([model.apps, model.language, model.suspended])
  if (key === lastModel) return
  lastModel = key
  dismiss()
  apps = model.apps
  messages = model.messages
  notice.textContent = model.suspended ? messages.licenseSuspended : ''
  const multiple = apps.length > 1
  trigger = document.createElement(multiple ? 'button' : 'div')
  trigger.className = 'pill'
  identify(trigger, current)
  if (multiple) {
    trigger.type = 'button'
    label(trigger, messages.switcher_aria_label)
    trigger.setAttribute('aria-haspopup', 'menu')
    trigger.setAttribute('aria-controls', 'apps')
    trigger.setAttribute('aria-expanded', 'false')
    trigger.append(document.querySelector('#chevron').content.cloneNode(true))
    trigger.onclick = () => panel ? dismiss() : show(false)
  }
  brand.replaceChildren(trigger)
})

const accountRoot = document.querySelector('#account')
let accountPanel, accountModel

function initials(account) {
  const source = (account?.displayName || account?.email || '?').trim()
  return source.split(/\s+/).slice(0, 2).map(part => part[0] || '').join('').toUpperCase() || '?'
}

function closeAccount() {
  accountPanel?.remove()
  accountPanel = null
  if (!qrPanel) bridge.expand?.(false)
}

function accountLine(account) {
  const row = document.createElement('div')
  const name = document.createElement('strong')
  name.textContent = account.displayName || account.email
  const email = document.createElement('span')
  email.textContent = account.email
  const host = document.createElement('span')
  host.textContent = account.host
  row.append(name, email, host)
  return row
}

function showAccount() {
  if (!accountRoot || !accountModel?.accounts?.length) return
  closeAccount()
  const active = accountModel.accounts.find(item => item.id === accountModel.activeAccountId) || accountModel.accounts[0]
  accountPanel = document.createElement('section')
  accountPanel.className = 'account-menu'
  accountPanel.setAttribute('role', 'menu')
  const card = accountLine(active)
  card.className = 'account-card'
  accountPanel.append(card)
  for (const account of accountModel.accounts) {
    if (account.id === active.id) continue
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'account-row'
    button.setAttribute('role', 'menuitem')
    button.append(accountLine(account))
    button.onclick = () => { closeAccount(); bridge.account('switch', account.id) }
    accountPanel.append(button)
  }
  for (const [action, key, show] of [
    ['link', 'linkDevice', true],
    ['add', 'addAccount', true],
    ['sign-out', 'signOut', true],
    ['sign-out-all', 'signOutAll', accountModel.accounts.length > 1]
  ]) {
    if (!show) continue
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'account-action'
    button.setAttribute('role', 'menuitem')
    button.textContent = accountModel.messages[key]
    button.onclick = () => {
      closeAccount()
      if (action === 'link') showLinkQr()
      else bridge.account(action)
    }
    accountPanel.append(button)
  }
  accountRoot.append(accountPanel)
  bridge.expand?.(true)
}

let qrPanel, qrTimer, qrTick

function closeLinkQr() {
  clearInterval(qrTimer)
  clearInterval(qrTick)
  qrTimer = qrTick = null
  qrPanel?.remove()
  qrPanel = null
  bridge.expand(false)
}

function showQrSvg(host, svg) {
  host.replaceChildren()
  if (typeof DOMParser !== 'function' || typeof svg !== 'string') return
  const node = new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement
  if (node?.nodeName?.toLowerCase() === 'svg') host.append(document.importNode(node, true))
}

function tickLink(expiresAt, label) {
  const left = Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000))
  label.textContent = accountModel.messages.qrCountdown.replace('{{seconds}}', String(left))
  if (!left) closeLinkQr()
}

async function showLinkQr() {
  closeLinkQr()
  const result = await bridge.account('link')
  if (!result?.svg) return
  qrPanel = document.createElement('section')
  qrPanel.className = 'account-menu qr-panel'
  const image = document.createElement('div')
  image.className = 'qr-image'
  showQrSvg(image, result.svg)
  const countdown = document.createElement('output')
  const refresh = document.createElement('button')
  refresh.type = 'button'
  refresh.className = 'account-action'
  refresh.textContent = accountModel.messages.qrRefresh
  refresh.onclick = () => showLinkQr()
  qrPanel.append(image, countdown, refresh)
  accountRoot.append(qrPanel)
  bridge.expand(true)
  tickLink(result.expiresAt, countdown)
  qrTick = setInterval(() => tickLink(result.expiresAt, countdown), 1000)
}

function renderAccount(model) {
  if (!accountRoot) return
  accountModel = model
  closeAccount()
  accountRoot.replaceChildren()
  if (!model?.accounts?.length) return
  const active = model.accounts.find(item => item.id === model.activeAccountId) || model.accounts[0]
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'avatar'
  button.textContent = initials(active)
  button.setAttribute('aria-label', model.messages.accountMenu)
  button.setAttribute('aria-haspopup', 'menu')
  button.onclick = event => {
    event.stopPropagation()
    if (accountPanel) closeAccount()
    else showAccount()
  }
  accountRoot.append(button)
}

document.addEventListener('click', event => {
  if (accountPanel && accountRoot && !accountRoot.contains(event.target)) closeAccount()
  if (qrPanel && accountRoot && !accountRoot.contains(event.target)) closeLinkQr()
}, true)
bridge.onAccounts?.(renderAccount)
