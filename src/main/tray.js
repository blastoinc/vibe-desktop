const { languageMenu, themeMenu } = require('./menu')
function createTray({ Tray, Menu, nativeImage }, path, actions) {
  const icon = nativeImage.createFromPath(path)
  const tray = new Tray(process.platform === 'darwin' ? icon.resize({ width: 18 }) : icon)
  tray.on('click', actions.open)
  return (t, state, status) => {
    const host = state.workspace ? new URL(state.workspace).host : t('local')
    const label = host + ' · ' + t(status)
    tray.setToolTip(t('appName') + ' · ' + label)
    const item = name => ({ label: t(name), click: actions[name] })
    tray.setContextMenu(Menu.buildFromTemplate([
      { label, enabled: false }, item('open'), item('launcher'), item('settings'),
      languageMenu(t, state, actions.language), themeMenu(t, state, actions.theme),
      { type: 'separator' }, item('quit')
    ]))
  }
}
module.exports = { createTray }
