import { EventEmitter } from 'node:events'
import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { IPC } from '../src/shared/ipc'
import { Connection } from '../src/main/connection'
import { voiceBodyAtSend } from '../src/main/voiceHttp'

const path = '/api/plugins/conduit_push/gpt-live/session?profile=caller'
const host = 'https://dashboard.example'

// Hold the real connection's credential fetch or force a retry. Only the
// transport and IPC endpoints are doubles; record the serialized fetch bodies.
function connection(method: 'open' | 'browser' | 'password', fetch: typeof globalThis.fetch) {
  const client = new Connection({
    fetch,
    store: { load: () => null, save: () => {}, clear: () => {} },
    createSocket: () => { throw new Error('unexpected socket') },
    onStatus: () => {}, onEvent: () => {}
  })
  Object.assign(client, { saved: { url: host, method, cookies: method === 'password' ? { hermes_session: 'existing' } : undefined } })
  return client
}

function bridge() {
  const ipc = new EventEmitter()
  const sender = Object.assign(new EventEmitter(), { isDestroyed: () => false })
  const send = vi.fn((_channel: string, _value: { ticket: string; attempt: string }) => {})
  const request = { sender, senderFrame: { send } }
  let active = true
  const prepare = voiceBodyAtSend(ipc as unknown as IpcMain, request as unknown as IpcMainInvokeEvent, 'ticket', () => active)
  const answer = (attempt: string, body: unknown) => ipc.emit(IPC.voiceHttpBody, request, attempt, body)
  return { ipc, sender, prepare, send, answer, switchHost: () => { active = false } }
}

describe('GPT-Live permission at HTTP dispatch', () => {
  it('holds no frozen memory through a token wait or 401 retry and asks again on each send', async () => {
    const h = bridge()
    const sent: string[] = []
    let shared = true
    const first = Promise.withResolvers<Response>()
    const retry = Promise.withResolvers<Response>()
    let reads = 0
    const client = connection('open', async (url, init) => {
      if (String(url) === host + '/') return ++reads === 1 ? first.promise : retry.promise
      sent.push(String(init?.body))
      return new Response('{}', { status: sent.length === 1 ? 401 : 200 })
    })
    h.send.mockImplementation((channel, { ticket, attempt }) => {
      expect([channel, ticket]).toEqual([IPC.voiceHttpBody, 'ticket'])
      h.answer(attempt, { briefing: shared ? 'rules + memory' : 'rules' })
    })
    const offer = client.http('POST', path, h.prepare)
    expect(reads).toBe(1)
    expect(h.send).not.toHaveBeenCalled()
    first.resolve(new Response('window.__HERMES_SESSION_TOKEN__ = "first"'))
    await vi.waitFor(() => expect(reads).toBe(2))
    shared = false
    retry.resolve(new Response('window.__HERMES_SESSION_TOKEN__ = "next"'))
    await offer
    expect(sent.map(row => JSON.parse(row).briefing)).toEqual(['rules + memory', 'rules'])
    expect(h.ipc.listenerCount(IPC.voiceHttpBody)).toBe(0)
    expect(h.sender.listenerCount('destroyed')).toBe(0)
  })

  it('rechecks on a browser-cookie redirect and ignores replies for an old attempt or frame', async () => {
    const h = bridge()
    const sent: string[] = []
    const client = connection('browser', async (_url, init) => {
      sent.push(String(init?.body))
      if (sent.length === 1) return new Response(null, { status: 307, headers: { Location: '/api/redirected' } })
      return new Response('{}')
    })
    const offer = client.http('POST', path, h.prepare)
    const first = h.send.mock.calls[0]![1].attempt
    h.answer(first, { briefing: 'rules + memory' })
    await vi.waitFor(() => expect(h.send).toHaveBeenCalledTimes(2))
    const second = h.send.mock.calls[1]![1].attempt
    h.answer(first, { briefing: 'old' })
    h.ipc.emit(IPC.voiceHttpBody, { sender: h.sender, senderFrame: {} }, second, { briefing: 'foreign' })
    h.answer(second, { briefing: 'rules' })
    await offer
    expect(sent.map(row => JSON.parse(row).briefing)).toEqual(['rules + memory', 'rules'])
  })

  it.each([307, 308])('preserves password authentication when a %i sets another cookie', async status => {
    const seen: string[] = []
    const client = connection('password', async (_url, init) => {
      const cookies = new Headers(init?.headers).get('Cookie') ?? ''
      seen.push(cookies)
      if (seen.length === 1) return new Response(null, { status, headers: { Location: '/api/session', 'Set-Cookie': 'route=blue; Path=/' } })
      return new Response('{}', { status: cookies.includes('hermes_session=existing') ? 200 : 401 })
    })
    const prepare = vi.fn(async () => ({ briefing: 'rules' }))
    await expect(client.http('POST', path, prepare)).resolves.toEqual({})
    expect(prepare).toHaveBeenCalledTimes(2)
    expect(seen).toEqual(['hermes_session=existing', 'hermes_session=existing; route=blue'])
  })

  it.each(['abort', 'host', 'close', 'revoked'])('never fetches a retired recall (%s)', async reason => {
    const h = bridge()
    const fetch = vi.fn(async () => new Response('{}'))
    const client = connection('browser', fetch)
    const stop = new AbortController()
    const pending = client.http('POST', '/api/plugins/conduit_push/memory/recall', h.prepare, 2000, stop.signal)
    const id = h.send.mock.calls[0]![1].attempt
    if (reason === 'abort') stop.abort()
    if (reason === 'host') h.switchHost()
    if (reason === 'close') h.sender.emit('destroyed')
    h.answer(id, reason === 'revoked' ? null : { query: 'retired' })
    await expect(pending).rejects.toThrow()
    expect(fetch).not.toHaveBeenCalled()
    expect(h.ipc.listenerCount(IPC.voiceHttpBody)).toBe(0)
    expect(h.sender.listenerCount('destroyed')).toBe(0)
  })
})
