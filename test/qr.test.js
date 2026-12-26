const test = require('node:test')
const assert = require('node:assert/strict')
const { encode, svg } = require('../src/shared/qr')
const { payload, createQrLogin, approvedSession } = require('../src/main/qr-login')

test('QR payloads follow the canonical v=1 approve and link protocol', () => {
  const core = 'https://core.customer.test'
  assert.equal(
    payload(core, 'approve', { challenge: 'chal-1' }),
    'blasto://qr-login?v=1&core=https%3A%2F%2Fcore.customer.test&mode=approve&challenge=chal-1'
  )
  assert.equal(
    payload(core, 'link', { code: 'link-9' }),
    'blasto://qr-login?v=1&core=https%3A%2F%2Fcore.customer.test&mode=link&code=link-9'
  )
  const qr = encode(payload(core, 'approve', { challenge: 'chal-1' }))
  assert.ok(qr.size >= 21)
  assert.match(svg(payload(core, 'link', { code: 'link-9' })), /^<svg /)
})

test('QR create and status talk only to the entered Core origin', async () => {
  const calls = []
  const client = createQrLogin({
    request: async (url, options = {}) => {
      calls.push([url, options])
      if (url.endsWith('/api/auth/qr/create')) {
        if (options.body.mode === 'approve') {
          return { status: 200, data: { challengeId: 'chal-1', pollToken: 'poll-1', expiresIn: 90 } }
        }
        return { status: 200, data: { code: 'link-9', expiresIn: 60 } }
      }
      return { status: 200, data: { status: 'approved', accessToken: 'access', refreshToken: 'refresh', idToken: 'id', email: 'ada@example.test' } }
    }
  })
  const approve = await client.create('https://core.customer.test', 'approve')
  assert.equal(approve.payload, payload('https://core.customer.test', 'approve', { challenge: 'chal-1' }))
  assert.equal(calls[0][0], 'https://core.customer.test/api/auth/qr/create')
  assert.deepEqual(calls[0][1].body, { mode: 'approve' })
  const linked = await client.create('https://core.customer.test', 'link', 'token-1')
  assert.equal(linked.payload, payload('https://core.customer.test', 'link', { code: 'link-9' }))
  assert.equal(calls[1][1].headers.Authorization, 'Bearer token-1')
  const status = await client.status('https://core.customer.test', 'chal-1', 'poll-1')
  assert.equal(status.status, 'approved')
  assert.equal(calls[2][0], 'https://core.customer.test/api/auth/qr/status?challengeId=chal-1')
  assert.equal(calls[2][1].headers['X-QR-Poll-Token'], 'poll-1')
  const session = approvedSession(status, {
    workspace: 'https://vibe.customer.test', coreUrl: 'https://core.customer.test', clientId: 'vibe-desktop'
  })
  assert.equal(session.email, 'ada@example.test')
  assert.equal(session.access, 'access')
})
