import { describe, expect, it } from 'vitest'
import { GuestMailbox, GuestMailboxError } from '../src/main/guestMailbox'
import { guestInbox } from '../src/main/roomEnvelope'
import { OWNER, START, vectorKeys } from './guestFakes'

interface Call { url: string; init: RequestInit }

function mailbox(answer: (call: Call) => Response) {
  const calls: Call[] = []
  const box = new GuestMailbox('https://rooms.milim.dev', async (url, init) => {
    calls.push({ url, init })
    return answer({ url, init })
  }, () => START)
  return { box, calls }
}

const headers = (call: Call) => call.init.headers as Record<string, string>

describe('guest mailbox', () => {
  const keys = vectorKeys('guest')

  it('refuses an oversized declaration before reading or parsing a small valid body', async () => {
    let cancelled = false
    const response = new Response(new ReadableStream({
      start(controller) { controller.enqueue(new TextEncoder().encode('{"envelopes":[],"next":1}')) },
      cancel() { cancelled = true },
    }), { headers: { 'content-length': '4194305' } })
    const { box } = mailbox(() => response)
    await expect(box.fetch(keys, 0)).rejects.toMatchObject({ code: 'bad_answer', status: 200 })
    expect(cancelled).toBe(true)
  })

  it('treats an interrupted success body as uncertain delivery, not a refusal or overflow', async () => {
    const { box } = mailbox(() => new Response(new ReadableStream({
      start(controller) { controller.error(new TypeError('connection reset')) },
    }), { status: 201 }))
    await expect(box.send(OWNER.inbox, 'token', Buffer.from('x'), 'q.req_1'))
      .rejects.toMatchObject({ code: 'unreachable', retryable: true })
  })

  it('accepts exactly 4 MiB and cancels decoded overflow even with a small wire length', async () => {
    const limit = 4 * 1024 * 1024
    const text = '{"envelopes":[],"next":1}'.padEnd(limit)
    await expect(mailbox(() => new Response(text)).box.fetch(keys, 0)).resolves.toEqual({ envelopes: [], next: 1 })
    let cancelled = false
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(text))
        controller.enqueue(new Uint8Array([32]))
      },
      cancel() { cancelled = true },
    })
    const { box } = mailbox(() => new Response(body, { headers: { 'content-length': '4096' } }))
    await expect(box.register(keys)).rejects.toMatchObject({ code: 'bad_answer', status: 200 })
    expect(cancelled).toBe(true)
  })

  it('bounds refusals separately without losing status, retryability or clock skew', async () => {
    const refusal = (size: number, status: number, headers = {}) => mailbox(() =>
      new Response('{"error":"named"}'.padEnd(size), { status, headers })).box.ack(keys, 1)
    await expect(refusal(4096, 401)).rejects.toMatchObject({ code: 'named', status: 401 })
    await expect(refusal(4097, 401)).rejects.toMatchObject({ code: 'unauthorized', status: 401 })
    await expect(refusal(4097, 429)).rejects.toMatchObject({ code: 'rate_limited', retryable: true })
    await expect(refusal(4097, 401, { date: new Date((START + 3600) * 1000).toUTCString() }))
      .rejects.toMatchObject({ code: 'clock_off', status: 401 })
  })

  it('fetch signs and sends wait', async () => {
    const body = Buffer.from('envelope').toString('base64')
    const { box, calls } = mailbox(() => new Response(JSON.stringify({ envelopes: [{ seq: 13, sender: 'lane', body }], next: 13 })))
    const page = await box.fetch(keys, 12, 50, 25)
    expect(calls[0].url).toBe(`https://rooms.milim.dev/v1/inboxes/${guestInbox(keys)}/envelopes?after=12&limit=50&wait=25`)
    expect(headers(calls[0]).Authorization).toMatch(new RegExp(`^Mailbox-Ed25519 ts=${START},nonce=[A-Za-z0-9_-]+,sig=[A-Za-z0-9_-]{86}$`))
    expect(page.next).toBe(13)
    expect(page.envelopes[0].data.toString()).toBe('envelope')
  })

  it('send uses bearer and idempotency key', async () => {
    const { box, calls } = mailbox(() => new Response('{}', { status: 201 }))
    await box.send(OWNER.inbox, 'send-token-1', Buffer.from('x'), 'q.req_1')
    expect(calls[0].url).toBe(`https://rooms.milim.dev/v1/inboxes/${OWNER.inbox}/envelopes`)
    expect(headers(calls[0]).Authorization).toBe('Bearer send-token-1')
    expect(headers(calls[0])['Idempotency-Key']).toBe('q.req_1')
    await expect(box.send(OWNER.inbox, 'bad token', Buffer.from('x'), 'q.1')).rejects.toMatchObject({ code: 'bad_request' })
    expect(calls).toHaveLength(1)
  })

  it('clock off from date header', async () => {
    const far = new Date((START + 3600) * 1000).toUTCString()
    const { box } = mailbox(() => new Response('{"error":"unauthorized"}', { status: 401, headers: { date: far } }))
    await expect(box.ack(keys, 3)).rejects.toMatchObject({ code: 'clock_off', status: 401 })
    const near = new Date(START * 1000).toUTCString()
    const second = mailbox(() => new Response('{"error":"unauthorized"}', { status: 401, headers: { date: near } }))
    await expect(second.box.ack(keys, 3)).rejects.toMatchObject({ code: 'unauthorized' })
  })

  it('retryable statuses', () => {
    for (const status of [429, 502, 503, 504, 507]) expect(new GuestMailboxError('x', status).retryable).toBe(true)
    for (const status of [400, 401, 404, 409]) expect(new GuestMailboxError('x', status).retryable).toBe(false)
    expect(new GuestMailboxError('unreachable').retryable).toBe(true)
    expect(new GuestMailboxError('clock_off').retryable).toBe(false)
  })

  it('an unreachable mailbox is unreachable', async () => {
    const box = new GuestMailbox('https://rooms.milim.dev', async () => { throw new TypeError('fetch failed') }, () => START)
    await expect(box.register(keys)).rejects.toMatchObject({ code: 'unreachable', status: null })
  })
})
