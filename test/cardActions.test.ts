import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { boardFrom, drawnCard, type Card } from '../src/renderer/src/state/boards'

const gatewayHttp = vi.fn()
const keptHttp = vi.fn()
vi.mock('../src/renderer/src/gateway', () => ({
  gateway: { http: (...args: unknown[]) => gatewayHttp(...args) },
  // Pinned to the host the chat is on, as main pins it.
  shownHostHttp:
    (host: string) =>
    (...args: unknown[]) =>
      gatewayHttp(host, ...args),
  keptGateway: (host: string) => ({ http: (...args: unknown[]) => keptHttp(host, ...args) })
}))

const cardActions = await import('../src/renderer/src/state/cardActions')
const { CardChatContext, fieldValues, numberText, numbersFit, plainMessage, sendTap, tapMessage } = cardActions
type CardChat = import('../src/renderer/src/state/cardActions').CardChat

const booking: Card = {
  type: 'composed',
  title: 'Table',
  sections: [
    {
      items: [
        { kind: 'text', text: 'Dinner' },
        { kind: 'field', id: 'guests', input: 'number', label: 'Guests', min: 1, max: 8, value: '2' },
        { kind: 'field', id: 'note', input: 'text', label: 'Note' },
        { kind: 'field', id: 'patio', input: 'toggle', label: 'Patio' },
        { kind: 'field', id: 'day', input: 'date', label: 'Day' },
        { kind: 'field', id: 'time', input: 'choice', label: 'Time', options: ['7 pm', '8 pm'], value: '7 pm' }
      ]
    }
  ],
  actions: [
    { label: 'Book it', action: 'tap', id: 'book', style: 'primary' },
    { label: 'Ask', action: 'send', target: 'Any other times?' },
    { label: 'Copy', action: 'copy', target: 'Dinner' }
  ]
}

function chat(over: Partial<CardChat> = {}): CardChat {
  const value: CardChat = {
    chat: 'https://a\u001Fdefault\u001Fs1',
    host: 'https://a',
    profile: 'default',
    sessionIds: ['s1', 's2', 's3', 's4', 's5'],
    canSend: true,
    taps: true,
    drops: true,
    states: true,
    written: true,
    send: vi.fn(async () => true),
    latest: () => ({ chat: value.chat, canSend: value.canSend }),
    ...over
  }
  return value
}

async function draw(card: Card, context: CardChat | null): Promise<string> {
  const path = '../src/renderer/src/components/BoardView.tsx'
  const { BoardView } = (await import(/* @vite-ignore */ path)) as { BoardView: unknown }
  const board = boardFrom('conduit_show', { ok: true, cards: [card], markdown: 'fallback' }, undefined)!
  return renderToStaticMarkup(createElement(CardChatContext.Provider, { value: context }, createElement(BoardView as never, { board })))
}

afterEach(() => {
  gatewayHttp.mockReset()
  keptHttp.mockReset()
})

describe("a composed card's fields, sends and taps on desktop", () => {
  it('draws each field with its starting value, and Send and the tap only in a chat that can send', async () => {
    const html = await draw(booking, chat())
    expect(html).toContain('value="2"')
    expect(html).toContain('type="checkbox"')
    expect(html).toContain('Not set')
    expect(html).toContain('<option value="7 pm" selected="">7 pm</option>')
    for (const label of ['>Book it<', '>Ask<', '>Copy<']) expect(html).toContain(label)
    // Outside a chat (a Pulse look, a page): open and copy only, as on the phone.
    const alone = await draw(booking, null)
    expect(alone).toContain('>Copy<')
    expect(alone).not.toContain('Book it')
    expect(alone).not.toContain('>Ask<')
    // A plugin without /boards/taps: no tap button, Send still there.
    const old = await draw(booking, chat({ taps: false }))
    expect(old).not.toContain('Book it')
    expect(old).toContain('>Ask<')
  })

  it('draws no Send whose message is a command or a reference, nor a tap whose label is one, as the phone drops them', async () => {
    const card = {
      ...booking,
      actions: [
        { label: 'Reset', action: 'send', target: '/new' },
        { label: 'Ask Ana', action: 'send', target: 'ask @ana' },
        { label: 'List', action: 'send', target: '!ls' },
        { label: 'Quote', action: 'send', target: 'run `x`' },
        { label: '/undo', action: 'tap', id: 'undo' },
        { label: 'Ask', action: 'send', target: 'What else is open?' }
      ]
    } as Card
    const html = await draw(card, chat())
    expect(html).not.toContain('>Reset<')
    expect(html).not.toContain('Ask Ana')
    expect(html).not.toContain('/undo')
    expect(html).not.toContain('>List<')
    expect(html).not.toContain('>Quote<')
    expect(html).toContain('>Ask<')
  })

  it('keeps the Markdown of a card whose only buttons are dropped, never a blank card', async () => {
    const card = { type: 'composed', title: 'Reset', actions: [{ label: 'Reset', action: 'send', target: '/new' }] } as Card
    expect(drawnCard(card)).toBe(false)
    expect(drawnCard({ ...card, actions: [{ label: 'Reset', action: 'send', target: 'Start over' }] } as Card)).toBe(true)
    const inSection = { type: 'composed', sections: [{ items: [{ kind: 'button', label: '/undo', action: 'tap', id: 'u' }] }] } as Card
    expect(drawnCard(inSection)).toBe(false)
  })

  it('turns Send and the tap off while Hermes is busy or a draft is typed, never Copy', async () => {
    const html = await draw(booking, chat({ canSend: false }))
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Book it<\/button>/)
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Ask<\/button>/)
    expect(html).toMatch(/<button(?![^>]*disabled)[^>]*>Copy<\/button>/)
  })

  it('turns the tap off while a number field is out of its range, and says the range', async () => {
    const card = { ...booking, sections: [{ items: [{ kind: 'field', id: 'guests', input: 'number', min: 1, max: 8, value: '12' }] }] } as Card
    // The schema keeps a number only in range, so an out-of-range start stands in for what the user typed.
    const html = await draw(card, chat())
    expect(html).toContain('1 – 8')
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Book it<\/button>/)
  })

  it('reads number fields as the schema writes them', () => {
    const field = { id: 'n', input: 'number', min: -5, max: 10 }
    expect(numberText(field, ' 2,5 ')).toBe('2.5')
    expect(numberText(field, '')).toBe('')
    expect(numberText(field, '11')).toBeNull()
    expect(numberText(field, '1e3')).toBeNull()
    expect(numbersFit(booking, { guests: '9' })).toBe(false)
    expect(fieldValues(booking, { guests: '3,0', note: 'Window' })).toEqual({ guests: '3.0', note: 'Window', patio: 'off', day: '', time: '7 pm' })
  })

  it('names the card in the tap message only while that stays a plain message', () => {
    expect(tapMessage('Book it', 'Table')).toBe('Book it · Table')
    expect(tapMessage('Book it', '@bob')).toBe('Book it')
    expect(tapMessage('Book it', undefined)).toBe('Book it')
    expect(plainMessage('/new')).toBe(false)
    expect(plainMessage('Hi `x`')).toBe(false)
    expect(plainMessage('mail me@home')).toBe(false)
    expect(plainMessage('Book 2 seats')).toBe(true)
  })

  it('posts a tap to the chat’s profile with four of its ids, then sends the message', async () => {
    gatewayHttp.mockResolvedValueOnce({ ok: true, id: 'tap1' })
    const context = chat({ profile: 'work' })
    await sendTap(context, booking, 'book', { guests: '2' }, 'Book it · Table')
    expect(gatewayHttp).toHaveBeenCalledTimes(1)
    const [host, method, path, body] = gatewayHttp.mock.calls[0]!
    expect(host).toBe('https://a')
    expect(method).toBe('POST')
    expect(path).toBe('/api/plugins/conduit_push/boards/taps?profile=work')
    expect(body).toEqual({ card: booking, action: 'book', values: { guests: '2' }, sessions: ['s1', 's2', 's3', 's4'] })
    expect(context.send).toHaveBeenCalledWith('Book it · Table')
  })

  it('forgets the tap on the host when its message can no longer go, and sends nothing', async () => {
    gatewayHttp.mockResolvedValueOnce({ ok: true, id: 'tap2' }).mockResolvedValueOnce({ ok: true })
    const context = chat()
    // A draft was typed while the tap was on its way.
    context.latest = () => ({ chat: context.chat, canSend: false })
    await expect(sendTap(context, booking, 'book', {}, 'Book it')).rejects.toThrow()
    expect(gatewayHttp.mock.calls[1]!.slice(0, 3)).toEqual(['https://a', 'DELETE', '/api/plugins/conduit_push/boards/taps?profile=default&id=tap2'])
    expect(context.send).not.toHaveBeenCalled()
    // Another chat opened meanwhile, on a plugin that can't forget a tap: nothing is sent and nothing dropped.
    gatewayHttp.mockReset()
    gatewayHttp.mockResolvedValueOnce({ ok: true, id: 'tap3' })
    const moved = chat({ drops: false })
    moved.latest = () => ({ chat: 'https://a\u001Fdefault\u001Fother', canSend: true })
    await expect(sendTap(moved, booking, 'book', {}, 'Book it')).rejects.toThrow()
    expect(gatewayHttp).toHaveBeenCalledTimes(1)
    expect(moved.send).not.toHaveBeenCalled()
  })

  it('forgets the tap when its message is refused, through the kept connection once another dashboard is shown', async () => {
    // The shown dashboard switched while the tap was on its way: main refuses the pinned DELETE.
    gatewayHttp.mockResolvedValueOnce({ ok: true, id: 'tap4' }).mockRejectedValueOnce(new Error('another dashboard is shown'))
    keptHttp.mockResolvedValueOnce({ ok: true })
    const context = chat({ send: vi.fn(async () => false) })
    const error = await sendTap(context, booking, 'book', {}, 'Book it').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(cardActions.TapNotSent)
    expect((error as InstanceType<typeof cardActions.TapNotSent>).reached).toBe(true)
    expect(keptHttp).toHaveBeenCalledWith('https://a', 'DELETE', '/api/plugins/conduit_push/boards/taps?profile=default&id=tap4')
    // A tap that never reached the host says so, and nothing is sent.
    gatewayHttp.mockReset()
    gatewayHttp.mockRejectedValueOnce(new Error('offline'))
    const offline = chat()
    const unreached = await sendTap(offline, booking, 'book', {}, 'Book it').catch((e: unknown) => e)
    expect((unreached as InstanceType<typeof cardActions.TapNotSent>).reached).toBe(false)
    expect(offline.send).not.toHaveBeenCalled()
  })

  it('keeps trying the drop while the tap’s dashboard’s kept connection is still opening after a switch', async () => {
    vi.useFakeTimers()
    try {
      gatewayHttp.mockResolvedValueOnce({ ok: true, id: 'tap5' }).mockRejectedValue(new Error('another dashboard is shown'))
      keptHttp.mockRejectedValueOnce(new Error('not connected')).mockRejectedValueOnce(new Error('not connected')).mockResolvedValueOnce({ ok: true })
      const context = chat({ send: vi.fn(async () => false) })
      const done = sendTap(context, booking, 'book', {}, 'Book it').catch((e: unknown) => e)
      await vi.advanceTimersByTimeAsync(2000)
      expect(await done).toBeInstanceOf(cardActions.TapNotSent)
      expect(keptHttp).toHaveBeenCalledTimes(3)
      // Each round tried the pinned call first: back on the tap's dashboard it goes there.
      expect(gatewayHttp).toHaveBeenCalledTimes(4)
    } finally {
      vi.useRealTimers()
    }
  })

  it('drops through the pinned call once the tap’s dashboard is shown again, though it is no longer kept', async () => {
    vi.useFakeTimers()
    try {
      gatewayHttp
        .mockResolvedValueOnce({ ok: true, id: 'tap6' })
        .mockRejectedValueOnce(new Error('another dashboard is shown'))
        .mockResolvedValueOnce({ ok: true })
      keptHttp.mockRejectedValue(new Error('not connected'))
      const done = sendTap(chat({ send: vi.fn(async () => false) }), booking, 'book', {}, 'Book it').catch((e: unknown) => e)
      await vi.advanceTimersByTimeAsync(600)
      expect(await done).toBeInstanceOf(cardActions.TapNotSent)
      expect(gatewayHttp.mock.calls[2]!.slice(0, 2)).toEqual(['https://a', 'DELETE'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('forgets a dashboard’s kept field values when it is signed out', () => {
    cardActions.keepFieldValues(booking, 'https://a\u001Fdefault\u001Fs1', { note: 'Window' })
    cardActions.keepFieldValues(booking, 'https://b\u001Fdefault\u001Fs1', { note: 'Door' })
    cardActions.forgetCardState(['https://b'])
    expect(cardActions.keptFieldValues(booking, 'https://a\u001Fdefault\u001Fs1')).toBeNull()
    expect(cardActions.keptFieldValues(booking, 'https://b\u001Fdefault\u001Fs1')).toEqual({ note: 'Door' })
  })
})
