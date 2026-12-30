const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const path = require('node:path')
const { notify } = require('../src/main/notifications')
const { folder } = require('../src/main/folder')
const { updates } = require('../src/main/updater')
const { menu } = require('../src/main/menu')
const { createTray } = require('../src/main/tray')
const { translator } = require('../src/shared/i18n')

test('chooser returns only normalized directory metadata or cancellation', async () => {
  const dir = path.resolve('work')
  const dialog = { showOpenDialog: async (_, options) => {
    assert.deepEqual(options.properties, ['openDirectory'])
    return { filePaths: [dir + '/nested/../repo'], bookmarks: ['secret'] }
  } }
  assert.deepEqual(await folder(dialog, {}, 'Select'), { name: 'repo', path: path.join(dir, 'repo') })
  dialog.showOpenDialog = async () => ({ canceled: true })
  assert.equal(await folder(dialog), null)
})

test('clicking an OS notification routes validated links only', () => {
  let route
  class Notice extends EventEmitter {
    static isSupported() { return true }
    constructor(options) {
      super()
      assert.equal(options.title, translator('es')('notice'))
    }
    show() { this.emit('click') }
  }
  const send = link => notify(Notice, translator('es'), 'Activity', link, target => { route = target })
  assert.equal(send('https://example.org'), false)
  assert.equal(send('blasto-vibe://project/1'), true)
  assert.equal(route, '/vibe/?project=1')
})

test('localized menu and tray share shortcuts and actions', () => {
  let template, context, opened = 0
  const Menu = { buildFromTemplate: value => value, setApplicationMenu: value => { template = value } }
  const actions = { launcher: () => opened++, language: () => {}, open: () => {} }
  const state = { workspace: 'https://team.example', language: 'auto' }
  const t = translator('es')
  menu({ Menu, t, state, actions })
  const launcher = template.flatMap(item => item.submenu).find(item => item.accelerator === 'CmdOrCtrl+K')
  assert.equal(launcher.label, t('launcher'))
  launcher.click()
  class Tray extends EventEmitter {
    setToolTip() {}
    setContextMenu(value) { context = value }
  }
  const nativeImage = { createFromPath: () => ({ resize() {} }) }
  createTray({ Tray, nativeImage, Menu }, '', actions)(t, state, 'online')
  context.find(item => item.label === t('launcher')).click()
  assert.match(context[0].label, /team\.example/)
  assert.equal(opened, 2)
  assert.equal(template.flatMap(item => item.submenu || []).some(item => item.accelerator === 'CmdOrCtrl+Shift+I'), false)
})

test('updates skip recovery and require restart consent', async () => {
  let enabled = false, checks = 0, installs = 0, response = 1
  const updater = new EventEmitter()
  updater.checkForUpdates = async () => checks++
  updater.quitAndInstall = () => installs++
  const check = updates(updater, { showMessageBox: async () => ({ response }) }, translator('en'), () => enabled)
  await check()
  assert.equal(checks, 0)
  enabled = true
  await check()
  assert.equal(checks, 1)
  assert.equal(updater.autoInstallOnAppQuit, false)
  const downloaded = updater.listeners('update-downloaded')[0]
  await downloaded()
  assert.equal(installs, 0)
  response = 0
  await downloaded()
  assert.equal(installs, 1)
})

test('every installation sends the same update ID, starting with the first check', async () => {
  let sent
  const updater = Object.assign(new EventEmitter(), { async checkForUpdates() { sent = this.requestHeaders } })
  await updates(updater, {}, translator('en'), () => true)()
  // electron-updater writes these over the random ID that it makes up.
  assert.deepEqual(sent, { 'x-user-staging-id': '00000000-0000-0000-0000-000000000000' })
})

test('the automatic update check does not silence one that the person started', async () => {
  const messages = []
  const updater = Object.assign(new EventEmitter(), { checkForUpdates: async () => {} })
  const check = updates(updater, { showMessageBox: async ({ message }) => { messages.push(message) } }, translator('en'), () => true)
  await check()
  updater.emit('update-not-available')
  assert.deepEqual(messages, [])
  await check(true)
  await check()
  updater.emit('update-not-available')
  assert.deepEqual(messages, [translator('en')('current')])
})
