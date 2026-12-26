import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { hasBearer, hostSupport, mountAcpRoutes, resolvedHostVersion, SUPPORTED_LINE } from '../../lib/host.js'

const manifest = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))

/** A web server that records routes; `enforces: false` models dsh < 0.3. */
function mount(token) {
  const routes = new Map()
  const reached = []
  const stop = mountAcpRoutes(
    { register: (route) => { routes.set(route.path, route); return () => routes.delete(route.path) } },
    token,
    (req) => { reached.push(req) },
  )
  const call = (path, headers = {}, peer) => {
    let status = 200
    const res = { writeHead(code) { status = code; return this }, end() {} }
    routes.get(path).handler({ headers }, res, peer)
    return status
  }
  const policy = (path, headers = {}) => routes.get(path).auth({ headers, url: new URL('http://127.0.0.1/'), transport: 'http' })
  return { routes, reached, stop, call, policy }
}

test('the host sign-in is required unless the exact token is presented', () => {
  const { policy } = mount('secret')
  for (const path of ['/acp', '/acp/stream']) {
    assert.equal(policy(path), 'required')
    assert.equal(policy(path, { authorization: 'Bearer nope' }), 'required')
    assert.equal(policy(path, { authorization: 'secret' }), 'required')
    assert.equal(policy(path, { authorization: 'Bearer secret' }), 'anonymous')
  }
  assert.equal(policy('/acp/healthz'), 'anonymous')
})

test('without a configured token no header opens the routes', () => {
  for (const token of [undefined, '']) {
    const { policy } = mount(token)
    for (const authorization of ['Bearer ', 'Bearer', 'Bearer undefined', '']) assert.equal(policy('/acp', { authorization }), 'required')
  }
})

test('a host that ignores the auth declaration is refused, not exposed', () => {
  const { call, reached } = mount('secret')
  assert.equal(call('/acp'), 401)
  assert.equal(call('/acp/stream', { authorization: 'Bearer nope' }), 401)
  assert.equal(reached.length, 0)
  assert.equal(call('/acp', { authorization: 'Bearer secret' }), 200)
  assert.equal(call('/acp', {}, { id: 'signed-in' }), 200)
  assert.equal(reached.length, 2)
})

test('disposing removes every route', () => {
  const { routes, stop } = mount('secret')
  assert.equal(routes.size, 3)
  stop()
  assert.equal(routes.size, 0)
})

test('hasBearer reads Fetch headers too', () => {
  assert.equal(hasBearer(new Headers({ authorization: 'Bearer x' }), 'x'), true)
  assert.equal(hasBearer(new Headers(), 'x'), false)
})

test('host versions are classified against the supported line', () => {
  assert.equal(hostSupport('0.3.0-rc.4').kind, 'supported')
  assert.equal(hostSupport('0.3.7').kind, 'supported')
  assert.equal(hostSupport('0.2.2-rc.5').kind, 'unsupported')
  assert.equal(hostSupport('0.4.0-rc.1').kind, 'untested')
  assert.equal(hostSupport('1.0.0').kind, 'untested')
  assert.equal(hostSupport(undefined).kind, 'untested')
})

test('the resolved host version is readable', async () => {
  assert.ok((await resolvedHostVersion())?.startsWith(`${SUPPORTED_LINE}.`))
})

test('dsh packages are never bundled as private copies', () => {
  const bundled = Object.keys(manifest.dependencies).filter((name) => name.startsWith('@deepseek-ai/'))
  assert.deepEqual(bundled, [])
})
