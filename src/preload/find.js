const { ipcRenderer } = require('electron')
ipcRenderer.on('labels', (_, labels) => {
  document.querySelector('input').setAttribute('aria-label', labels.find)
  for (const button of document.querySelectorAll('button')) {
    button.title = labels[button.id]
    button.setAttribute('aria-label', labels[button.id])
  }
})
window.addEventListener('DOMContentLoaded', () => {
  const field = document.querySelector('input')
  const find = (forward, next) => ipcRenderer.invoke('find', field.value, forward, next)
  field.oninput = () => find(true, false)
  document.getElementById('previous').onclick = () => find(false, true)
  document.getElementById('next').onclick = () => find(true, true)
  document.getElementById('close').onclick = () => window.close()
  window.onkeydown = event => {
    if (event.key === 'Enter') find(!event.shiftKey, true)
    if (event.key === 'Escape') window.close()
  }
})
