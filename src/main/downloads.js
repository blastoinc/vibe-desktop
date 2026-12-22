const path = require('node:path')
const { translator, dateTime } = require('../shared/i18n')

function sanitizeFilename(value, fallback = 'download') {
  const name = String(value || '').split(/[\\/]/).pop()
    .replace(/[\x00-\x1f\x7f<>:"|?*\u202a-\u202e\u2066-\u2069]/g, '_')
    .replace(/^[. ]+/, '').slice(0, 80).replace(/[. ]+$/, '')
  if (!name) return fallback
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9]) *(\.|$)/i.test(name) ? '_' + name : name
}

function downloads(session, { app, Notification, shell }, allowed, language) {
  session.on('will-download', (event, item, contents) => {
    if (!allowed(contents)) return event.preventDefault()
    const name = sanitizeFilename(item.getFilename(), translator(language())('download'))
    item.setSaveDialogOptions({
      title: translator(language())('save'), defaultPath: path.join(app.getPath('downloads'), name)
    })
    function report(key, percent, file) {
      if (!Notification.isSupported()) return
      const lang = language(), t = translator(lang)
      const notice = new Notification({ title: t('download'),
        body: t(key, { name, percent, time: dateTime(lang, Date.now()) }) })
      if (file) notice.on('click', () => shell.showItemInFolder(file))
      notice.show()
    }
    let halfway = false
    report('starting')
    item.on('updated', () => {
      const total = item.getTotalBytes()
      const percent = Math.floor(100 * item.getReceivedBytes() / total)
      if (total > 0 && !halfway && percent >= 50 && percent < 100) {
        halfway = true
        report('progress', percent)
      }
    })
    item.once('done', (_, status) => {
      if (status === 'completed') report('completed', null, item.getSavePath())
      else if (status !== 'cancelled') report('interrupted')
    })
  })
}
module.exports = { sanitizeFilename, downloads }
