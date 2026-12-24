const { workspaceOrigin: workspace } = require('./security')
const capabilities = ['workspace', 'vcs', 'ideas', 'planning', 'context', 'collaboration'].map(name => 'vibe.' + name + '.v1')

async function discover(origin, request = fetch, headers = {}) {
  if (!workspace(origin)) throw new TypeError('Invalid origin')
  async function probe(endpoint) {
    try {
      const response = await request(workspace(origin) + '/api/' + endpoint, {
        headers, signal: AbortSignal.timeout(6000), redirect: 'error', credentials: 'omit'
      })
      if (!response.ok) return null
      const data = await response.json()
      return data && typeof data === 'object' ? data : null
    } catch { return null }
  }
  const [info, health] = await Promise.all([probe('capabilities'), probe('health')])
  const list = info?.capabilities ?? info ?? {}
  const supported = capabilities.filter(id => Array.isArray(list)
    ? list.some(item => item === id || item?.id === id) : !!list[id])
  return { online: !!health && health.ok !== false && !['down', 'error', 'unhealthy'].includes(health.status),
    discovered: !!info, supported }
}
module.exports = { capabilities, discover }
