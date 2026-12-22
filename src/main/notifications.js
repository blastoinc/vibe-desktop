const { deepLink } = require('./deep-links')
function notify(Notification, t, body, link, visit) {
  const route = deepLink(link)
  if (!route || typeof body !== 'string' || !body.trim() || body.length > 512 || !Notification.isSupported()) return false
  const notice = new Notification({ title: t('notice'), body })
  notice.on('click', () => visit(route))
  notice.show()
  return true
}
module.exports = { notify }
