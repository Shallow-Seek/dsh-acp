import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { agent } from '@agentclientprotocol/sdk'
import { createAcpRouter } from '../../lib/http-transport.js'

test('an idle SSE stream is confirmed at once, not at the first 15 s ping', async () => {
  const app = agent({ name: 'test' })
    .onRequest('initialize', async () => ({ protocolVersion: 1, agentCapabilities: {} }))
  const router = createAcpRouter(app, { token: undefined, serveUi: false }, () => {})
  const server = createServer((req, res) => { void router.handle(req, res) })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    const init = await fetch(`${base}/acp`, {
      method: 'POST',
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1, clientCapabilities: {} } }),
    })
    assert.equal(init.status, 200)
    const id = init.headers.get('acp-connection-id')
    await init.text()
    // The connection stream, then the SDK client's per-session stream.
    for (const [path, extra] of [['/acp/stream', {}], ['/acp', { 'acp-session-id': 's1' }]]) {
      const stream = await fetch(`${base}${path}`, {
        headers: { accept: 'text/event-stream', 'acp-connection-id': id, ...extra },
        signal: AbortSignal.timeout(3_000),
      })
      assert.equal(stream.status, 200)
      assert.equal(stream.headers.get('content-type'), 'text/event-stream')
      await stream.body.cancel()
    }
  } finally {
    router.close()
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  }
})
