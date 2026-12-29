const { openOrigin } = require('./switcher')
const { parseAuthCallback } = require('./auth')
const helpRoutes = Object.freeze({ documentation: '/#help/docs', helpAssistant: '/#help/assistant' })
// Vibe opens /vibe/ itself after sign-in and setup, but drops the query of /.
const views = { home: '/', webSettings: '/vibe/settings.html' }
const newSession = '/vibe/#new'

function sendHelp(contents, route) {
  if (!Object.values(helpRoutes).includes(route) || !contents || contents.isLoadingMainFrame()) return false
  contents.send('open-help', route.slice(1))
  return true
}

/** Starts a new session in the open Coding page. False on any other page, so the caller loads newSession instead. */
function sendNewSession(contents) {
  if (!contents || contents.isLoadingMainFrame() || new URL(contents.getURL()).pathname !== '/vibe/') return false
  contents.send('new-session')
  return true
}

function resource(kind, id) {
  if (kind !== 'project' || typeof id !== 'string' ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(id)) return null
  return '/vibe/?project=' + encodeURIComponent(id)
}

function deepLink(value) {
  if (typeof value !== 'string' || value.length > 8192 || /[\\#\r\n]/.test(value)) return null
  if (value === 'blasto-vibe://help/docs') return helpRoutes.documentation
  if (value === 'blasto-vibe://help/assistant') return helpRoutes.helpAssistant
  const match = /^blasto-vibe:\/\/(project|home|settings|handoff)(?:\/([\w-]*))?(?:\?(.+))?$/.exec(value)
  if (!match) return null
  const [, kind, id, query] = match
  if (kind === 'handoff' && !id) {
    const params = new URLSearchParams(query)
    const title = params.get('title')?.trim()
    const summary = params.get('summary')?.trim() || ''
    // The web client reads neither value, so keep them out of the address.
    return !title || title.length > 200 || summary.length > 2000 ? null : views.home
  }
  if (query) return null
  if (kind === 'home' || kind === 'settings') return id ? null : kind === 'home' ? views.home : views.webSettings
  return resource(kind, id)
}

function register(app, receive, focus) {
  const argv = args => {
    const link = args.find(arg => openOrigin(arg) || deepLink(arg) || parseAuthCallback(arg))
    if (link) receive(link)
  }
  app.on('open-url', (event, url) => { event.preventDefault(); receive(url) })
  app.on('second-instance', (_, args) => { focus(); argv(args) })
  argv(process.argv.slice(1))
}
module.exports = { views, helpRoutes, newSession, sendHelp, sendNewSession, deepLink, resource, register }
