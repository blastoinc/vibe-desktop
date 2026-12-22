const { parseAuthCallback } = require('./auth')
const views = { home: '/', allProjects: '/projects', ideas: '/ideas', worksheets: '/worksheets',
  vcs: '/vcs', shared: '/shared', context: '/context', webSettings: '/settings' }

function resource(kind, id) {
  if (!['project', 'worksheet'].includes(kind) || typeof id !== 'string' ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(id)) return null
  return '/' + kind + 's/' + id
}

function deepLink(value) {
  if (typeof value !== 'string' || value.length > 8192 || /[\\#\r\n]/.test(value)) return null
  const match = /^blasto-vibe:\/\/(project|worksheet|home|projects|ideas|worksheets|vcs|shared|context|settings|handoff)(?:\/([\w-]*))?(?:\?(.+))?$/.exec(value)
  if (!match) return null
  const [, kind, id, query] = match
  if (kind === 'handoff' && !id) {
    const params = new URLSearchParams(query)
    const title = params.get('title')?.trim()
    const summary = params.get('summary')?.trim() || ''
    if (!title || title.length > 200 || summary.length > 2000) return null
    return '/ideas?' + new URLSearchParams({ title, summary })
  }
  if (query) return null
  const path = kind === 'home' ? '/' : '/' + kind
  if (Object.values(views).includes(path)) return id ? null : path
  return resource(kind, id)
}

function register(app, receive, focus) {
  const argv = args => {
    const link = args.find(arg => deepLink(arg) || parseAuthCallback(arg))
    if (link) receive(link)
  }
  app.on('open-url', (event, url) => { event.preventDefault(); receive(url) })
  app.on('second-instance', (_, args) => { focus(); argv(args) })
  argv(process.argv.slice(1))
}
module.exports = { views, deepLink, resource, register }
