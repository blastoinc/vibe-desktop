function languageMenu(t, state, set) {
  return { label: t('language'), submenu: ['auto', 'en', 'es'].map(language => ({
    label: t(language), type: 'radio', checked: state.language === language, click: () => set(language)
  })) }
}

function menu({ Menu, t, state, actions }) {
  const mac = process.platform === 'darwin'
  const role = (role, key = role) => ({ role, label: t(key) })
  const item = (key, accelerator) => ({ label: t(key), accelerator, click: actions[key] })
  const group = (key, submenu) => ({ label: t(key), submenu })
  const quit = item('quit', 'CmdOrCtrl+Q')
  const template = [
    group('file', [item('launcher', 'CmdOrCtrl+K'), item('ideas', 'CmdOrCtrl+Shift+I'),
      item('settings', 'CmdOrCtrl+,'), role('close'), ...mac ? [] : [quit]]),
    group('edit', ['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll'].map(name => role(name))),
    group('view', [role('reload'), role('togglefullscreen', 'fullscreen'), languageMenu(t, state, actions.language)]),
    group('window', [role('minimize'), item('open')]),
    group('help', [item('update'), ...mac ? [] : [role('about')]])
  ]
  if (mac) template.unshift({ label: 'Blasto Vibe Desktop', submenu: [role('about'), role('hide'), quit] })
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}
module.exports = { menu, languageMenu }
