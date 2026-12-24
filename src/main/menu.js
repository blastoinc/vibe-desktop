const { views } = require('./deep-links')
function languageMenu(t, state, set) {
  return { label: t('language'), submenu: ['auto', 'en', 'es'].map(language => ({
    label: t(language), type: 'radio', checked: state.language === language, click: () => set(language)
  })) }
}

function themeMenu(t, state, set) {
  const current = state.theme_preference || state.theme
  return { label: t('theme'), submenu: ['system', 'light', 'dark'].map(theme => ({
    label: t(theme), type: 'radio', checked: current === theme, click: () => set(theme)
  })) }
}

function menu({ Menu, t, state, actions, sso = false, multiple = false }) {
  const mac = process.platform === 'darwin'
  const role = (role, key = role) => ({ role, label: t(key) })
  const item = (key, accelerator) => ({ label: t(key), accelerator, click: actions[key] })
  const group = (key, submenu) => ({ label: t(key), submenu })
  const quit = item('quit', 'CmdOrCtrl+Q')
  const template = [
    group('file', [item('launcher', multiple ? undefined : 'CmdOrCtrl+K'),
      ...multiple ? [item('switcher_shortcut_hint', 'CmdOrCtrl+K')] : [], item('ideas', 'CmdOrCtrl+Shift+I'),
      item('settings', 'CmdOrCtrl+,'),
      ...sso ? [item('ssoSignIn'), item('ssoSignOut')] : [], role('close'), ...mac ? [] : [quit]]),
    group('edit', ['undo', 'redo', 'cut', 'copy', 'paste', 'pasteAndMatchStyle', 'selectAll'].map(name => role(name))),
    group('navigate', [
      item('back', 'CmdOrCtrl+['), item('forward', 'CmdOrCtrl+]'),
      ...Object.keys(views).map((key, index) => item(key, 'CmdOrCtrl+' + (index + 1)))
    ]),
    group('view', [item('find', 'CmdOrCtrl+F'), item('reload', 'CmdOrCtrl+R'), item('forceReload', 'CmdOrCtrl+Shift+R'),
      role('zoomIn'), role('zoomOut'), role('resetZoom'), role('togglefullscreen', 'fullscreen'),
      languageMenu(t, state, actions.language), themeMenu(t, state, actions.theme)]),
    group('window', [role('minimize'), item('open')]),
    group('help', [item('documentation', 'F1'), item('helpAssistant', 'CmdOrCtrl+Shift+H'),
      { type: 'separator' }, item('update'), ...mac ? [] : [role('about')]])
  ]
  if (mac) template.unshift({ label: t('appName'), submenu: [role('about'), role('hide'), quit] })
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}
module.exports = { menu, languageMenu, themeMenu }
