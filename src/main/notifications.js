const { deepLink } = require('./deep-links')
function notify(Notification, t, body, link, visit, time) {
  const route = deepLink(link)
  if (!route || typeof body !== 'string' || !body.trim() || body.length > 512 || !Notification.isSupported()) return false
  const notice = new Notification({ title: t('notice'), body: time ? t('activity', { body, time }) : body })
  notice.on('click', () => visit(route))
  notice.show()
  return true
}
module.exports = { notify }
