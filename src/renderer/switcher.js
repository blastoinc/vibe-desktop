const bridge = window.switcher
const brand = document.querySelector('#brand')
const notice = document.querySelector('header [role=status]')
const current = { id: 'vibe', icon_key: 'vibe', name: 'Blasto Vibe' }
let apps = [], messages, mac, trigger, panel, lastModel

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
  } else {
    trigger.setAttribute('aria-expanded', 'true')
    panel.querySelector('h2').textContent = messages.switcher_menu_label
    panel.querySelector('footer span').textContent = messages.switcher_shortcut_hint
    panel.querySelector('kbd').textContent = mac ? '⌘K' : 'Ctrl+K'
  }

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
  mac = model.mac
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
