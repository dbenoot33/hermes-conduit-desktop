import { describe, expect, it } from 'vitest'
import { ownPeerName, ownPeersClient, parseOwnPeers } from '../src/renderer/src/state/roomOwnPeers'

describe('Your other Hermes', () => {
  it('reads the peers as the plugin lists them, leaving out a row it can’t show', () => {
    const peers = parseOwnPeers({
      ok: true,
      peers: [
        { peer_id: 'p1', handles: [' ana ', '', '  ', 3], rooms: [{ room_id: 'r1', name: ' Plans ' }, { room_id: 'r2', name: '' }], own: true },
        { peer_id: 'p2', own: false },
        { peer_id: '', own: true },
        { peer_id: 'p3' }
      ]
    })
    expect(peers).toEqual([
      { id: 'p1', handles: ['ana'], rooms: ['Plans'], own: true },
      { id: 'p2', handles: [], rooms: [], own: false }
    ])
    expect(parseOwnPeers({ ok: false, peers: [] })).toBeNull()
    expect(parseOwnPeers({ ok: true })).toBeNull()
  })

  it('names a peer by its bots, or by its id when no room names it', () => {
    expect(ownPeerName({ id: 'p1', handles: ['ana', 'bo'], rooms: [], own: false })).toBe('@ana, @bo')
    expect(ownPeerName({ id: 'p2', handles: [], rooms: [], own: false })).toBe('p2')
  })

  it('marks a peer and returns the mark the plugin now keeps', async () => {
    const calls: unknown[] = []
    const client = ownPeersClient(async (method, path, body) => {
      calls.push([method, path, body])
      return { ok: true, peer: { peer_id: 'p1', own: true } } as never
    })
    await expect(client.set('p1', true)).resolves.toBe(true)
    expect(calls).toEqual([['PUT', '/api/plugins/conduit_push/rooms/own-peers', { peer_id: 'p1', own: true }]])
    const wrong = ownPeersClient(async () => ({ ok: true, peer: { peer_id: 'p9', own: true } }) as never)
    await expect(wrong.set('p1', true)).rejects.toThrow()
    const odd = ownPeersClient(async () => ({ ok: true }) as never)
    await expect(odd.list()).rejects.toThrow()
  })
})
