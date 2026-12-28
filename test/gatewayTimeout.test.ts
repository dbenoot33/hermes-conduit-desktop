import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { setImmediate } from 'node:timers/promises'
import { expect, it, vi } from 'vitest'
import WebSocket, { WebSocketServer } from 'ws'
import { Connection } from '../src/main/connection'
import type { WebSocketLike } from '../src/vendor/hermes-shared/json-rpc-gateway'

it('can retry a gateway that never answers the upgrade without an uncaught ws error (#2668)', async () => {
  const server = createServer()
  const gateway = new WebSocketServer({ noServer: true })
  const sockets: WebSocket[] = []
  const retries: (() => void)[] = []
  server.on('upgrade', (request, socket, head) => {
    if (sockets.length <= 2) {
      socket.resume() // accept the connection but never answer the upgrade
      return
    }
    if (sockets.length === 3) return socket.end('HTTP/1.1 403 Forbidden\r\n\r\n')
    gateway.handleUpgrade(request, socket, head, () => {})
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  const connection = new Connection({
    store: { load: () => ({ method: 'token', url, token: 'fixture' }), save() {}, clear() {} },
    fetch: async () => new Response('{}', { status: 404 }),
    createSocket: address => {
      const socket = new WebSocket(address)
      sockets.push(socket)
      return socket as unknown as WebSocketLike
    },
    onStatus() {},
    onEvent() {},
    setTimeout: retry => retries.push(retry)
  })
  try {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let restoring: Promise<void> | undefined
    for (let i = 0; i < 2; i++) {
      const upgrade = once(server, 'upgrade')
      if (i === 0) restoring = connection.restore()
      else retries.shift()!()
      await upgrade
      expect(sockets[i].readyState).toBe(WebSocket.CONNECTING)
      vi.advanceTimersByTime(15_000)
      await setImmediate() // ws emits error then close on nextTick, after the timeout returned
      expect(connection.current()).toMatchObject({ phase: 'reconnecting', error: expect.stringContaining('no WebSocket open') })
      expect(retries).toHaveLength(1)
      expect(sockets[i].readyState).toBe(WebSocket.CLOSED)
      expect(sockets[i].listenerCount('error')).toBe(0)
      expect(sockets[i].listenerCount('open')).toBe(0)
    }
    await restoring
    vi.useRealTimers()
    retries.shift()!()
    await vi.waitFor(() => expect(sockets[2]?.readyState).toBe(WebSocket.CLOSED), { timeout: 5000 })
    expect(connection.current()).toMatchObject({ phase: 'reconnecting', error: expect.stringContaining('WebSocket error before open') })
    expect(sockets[2].listenerCount('error')).toBe(0)
    retries.shift()!()
    await vi.waitFor(() => expect(connection.current().phase).toBe('open'), { timeout: 5000 })
    // An old socket's late events cannot take down the replacement.
    sockets[0].emit('open')
    sockets[0].emit('close', 1006, Buffer.alloc(0))
    expect(connection.current().phase).toBe('open')
    expect(sockets[3].listenerCount('error')).toBe(0)
    expect(retries).toHaveLength(0)
  } finally {
    vi.useRealTimers()
    connection.close()
    for (const socket of sockets) socket.terminate()
    for (const peer of gateway.clients) peer.terminate()
    gateway.close()
    server.close()
  }
})
