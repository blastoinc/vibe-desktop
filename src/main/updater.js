// electron-updater makes up an ID for each installation and sends it with every request. Everyone sends this one instead.
const ID = { 'x-user-staging-id': '00000000-0000-0000-0000-000000000000' }

function updates(updater, dialog, translate, enabled, checked) {
  let manual = false
  const message = key => dialog.showMessageBox({ message: translate(key), detail: checked?.(), buttons: [translate('ok')] })
  updater.requestHeaders = ID
  updater.autoInstallOnAppQuit = false
  updater.allowDowngrade = false
  updater.allowPrerelease = false
  updater.on('error', () => {
    if (manual) message('unavailable')
    manual = false
  })
  updater.on('update-not-available', () => {
    if (manual) message('current')
    manual = false
  })
  updater.on('update-downloaded', async () => {
    if (!enabled()) return
    const { response } = await dialog.showMessageBox({
      message: translate('ready'), detail: checked?.(), buttons: ['restart', 'later'].map(k => translate(k)), cancelId: 1
    })
    if (!response && enabled()) updater.quitAndInstall()
  })
  return async (interactive = false) => {
    if (!enabled()) return interactive && message('unavailable')
    manual ||= interactive // The automatic check must not silence one that the person started.
    try { await updater.checkForUpdates() }
    catch {
      if (manual) message('unavailable')
      manual = false
    }
  }
}
module.exports = { updates }
