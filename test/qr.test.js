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
  const status = await client.status('https://core.customer.test', 'chal-1', 'poll-1', 'vibe-desktop')
  assert.equal(status.status, 'approved')
  assert.equal(calls[2][0], 'https://core.customer.test/api/auth/qr/status?challengeId=chal-1&clientId=vibe-desktop')
  assert.equal(calls[2][1].headers['X-QR-Poll-Token'], 'poll-1')
  const session = approvedSession(status, {
    workspace: 'https://vibe.customer.test', coreUrl: 'https://core.customer.test', clientId: 'vibe-desktop'
  })
  assert.equal(session.email, 'ada@example.test')
  assert.equal(session.access, 'access')
})

/** Both copies of the format bits, highest bit first. A scanner reads them before anything else. */
function formats(grid) {
  const last = grid.length - 1
  const near = [0, 1, 2, 3, 4, 5, 7, 8].map(row => grid[row][8]).concat([7, 5, 4, 3, 2, 1, 0].map(col => grid[8][col]))
  const far = [0, 1, 2, 3, 4, 5, 6, 7].map(i => grid[8][last - i]).concat([6, 5, 4, 3, 2, 1, 0].map(i => grid[last - i][8]))
  return [near, far].map(bits => bits.map(Number).reverse().join(''))
}

test('QR codes carry the standard format and version numbers, so phones can scan them', () => {
  // ISO/IEC 18004 lists these for error correction M, one for each mask.
  const standard = ['101010000010010', '101000100100101', '101111001111100', '101101101001011',
    '100010111111001', '100000011001110', '100111110010111', '100101010100000']
  for (const length of [14, 40, 62, 84, 106, 122, 152, 180, 213]) {
    const [near, far] = formats(encode('x'.repeat(length)).modules)
    assert.ok(standard.includes(near), length + ' characters: ' + near)
    assert.equal(far, near)
  }
  for (const [length, size, version] of [[122, 45, '000111110010010100'], [152, 49, '001000010110111100']]) {
    const grid = encode('x'.repeat(length)).modules
    assert.equal(grid.length, size)
    const bits = pick => Array.from({ length: 18 }, (_, i) => pick(Math.floor(i / 3), size - 11 + i % 3)).reverse().join('')
    assert.equal(bits((near, far) => Number(grid[near][far])), version)
    assert.equal(bits((near, far) => Number(grid[far][near])), version)
  }
})

test('QR sign-in and linking read exactly what Core sends', async () => {
  const core = 'https://core.customer.test'
  const access = ['e30', Buffer.from(JSON.stringify({ sub: 'user-1' })).toString('base64url'), 'x'].join('.')
  const link = {
    challengeId: 'chal-2', qrUri: payload(core, 'link', { code: 'link-9' }), qrSvg: '<svg/>', expiresAt: '2030-01-01T00:03:00Z'
  }
  const client = createQrLogin({ request: async () => ({ status: 200, data: link }) })
  const linked = await client.create(core, 'link', 'token-1')
  assert.equal(linked.payload, link.qrUri)
  assert.equal(linked.expiresAt, Date.parse('2030-01-01T00:03:00Z'))
  link.qrUri = 'https://core.customer.test/?code=link-9'
  await assert.rejects(client.create(core, 'link', 'token-1'))
  const approved = {
    status: 'approved', baseUrl: core, coreUrl: core, email: 'ada@example.test', displayName: 'Ada', avatarUrl: '',
    tokens: { accessToken: access, refreshToken: 'refresh', expiresAt: '2030-01-01T00:05:00Z' }
  }
  const grant = { workspace: 'https://vibe.customer.test', coreUrl: core, clientId: 'vibe-desktop' }
  const session = approvedSession(approved, grant)
  assert.equal(session.workspace, 'https://vibe.customer.test')
  assert.equal(session.sub, 'user-1')
  assert.equal(session.email, 'ada@example.test')
  assert.equal(session.idToken, null)
  assert.equal(session.expires, Date.parse('2030-01-01T00:05:00Z'))
  // Core answers this way when the person may not use Vibe.
  assert.equal(approvedSession({ status: 'approved', tokens: { accessToken: '', refreshToken: '' } }, grant), null)
})
