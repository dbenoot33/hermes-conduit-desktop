// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook, settle } from './hookHarness'

const http = vi.fn()
vi.mock('../src/renderer/src/gateway', () => ({
  gateway: { http: vi.fn() },
  keptGateway: () => ({ http: vi.fn() }),
  shownHostHttp: (host: string) => (...args: unknown[]) => http(host, ...args)
}))

const { ASK_GAP_MS, askable, forgetReplyCards, useReplyCard } = await import('../src/renderer/src/state/replyCards')
const { withReplyCardsSaid } = await import('../src/renderer/src/state/replyCardBlocks')
const { namingFiles, splitReply } = await import('../src/renderer/src/state/media')
const { copyableReply } = await import('../src/renderer/src/state/quote')
const { plainLine } = await import('../src/renderer/src/state/text')

const place = { host: 'https://a', profile: 'work' }
const BLOCK = '<Card title="Bagels">\n<Text>Hi</Text>\n</Card>'
const REPLY = `Here:\n\n\`\`\`ui\n${BLOCK}\n\`\`\`\nEnjoy.`
/** A plugin that answers with a card of the Text tags closed so far. */
const compiled = (markup: string) => {
  const items = [...markup.matchAll(/<Text>(.*?)<\/Text>/g)].map(match => ({ kind: 'text', text: match[1] }))
  return { cards: [items.length ? { card: { type: 'composed', sections: [{ items }] }, markdown: 'Hi' } : null] }
}
type Asked = { blocks: { markup: string; final: boolean }[] }
const asks = () => http.mock.calls.map(call => (call[3] as Asked).blocks[0]!)
const texts = (shown: unknown) => (shown as { card: { sections: { items: { text: string }[] }[] } } | null)?.card.sections[0]!.items.map(item => item.text)

beforeEach(() => {
  forgetReplyCards()
  http.mockReset()
  http.mockImplementation(async (_host: string, _method: string, _path: string, body: Asked) => compiled(body.blocks[0]!.markup))
})
afterEach(() => vi.useRealTimers())

describe('a card written in a reply', () => {
  it('is a block of its own, still open while it streams, and stays text inside another fence', () => {
    expect(splitReply(REPLY)).toEqual([
      { kind: 'markdown', text: 'Here:\n' },
      { kind: 'card', markup: BLOCK, complete: true },
      { kind: 'markdown', text: 'Enjoy.' }
    ])
    expect(splitReply('```ui\n<Text>Hi')).toEqual([{ kind: 'card', markup: '<Text>Hi', complete: false }])
    // Tags at a line's start are the block's, never a page of their own, and a file tag in it delivers nothing.
    expect(splitReply('~~~UI\n<div>\nMEDIA:/a.png\n~~~')).toEqual([{ kind: 'card', markup: '<div>\nMEDIA:/a.png', complete: true }])
    const example = '````md\n```ui\n<Text>Hi</Text>\n```\n````'
    expect(splitReply(example)).toEqual([{ kind: 'markdown', text: example }])
  })

  it('is said by its title wherever only words go, and copied as written', () => {
    expect(plainLine(REPLY)).toBe('Here: 🗂 Bagels Enjoy.')
    expect(namingFiles(REPLY)).toContain('(a card in the chat: Bagels)')
    expect(copyableReply(REPLY)).toContain(`\`\`\`ui\n${BLOCK}\n\`\`\``)
    expect(withReplyCardsSaid('```ui\n<Text>a</Text>', title => String(title))).toBe('null')
  })

  it('asks only up to the last closed tag while it streams', () => {
    expect(askable('<Text>Hi</Text><Te', false)).toBe('<Text>Hi</Text>')
    expect(askable('<Text>Hi</Text><Te', true)).toBe('<Text>Hi</Text><Te')
    expect(askable('<Te', false)).toBe('')
  })

  it('grows with one ask at a time, the newest markup next', async () => {
    vi.useFakeTimers()
    let answer: () => void = () => undefined
    http.mockImplementationOnce((_h, _m, _p, body: Asked) => new Promise(resolve => (answer = () => resolve(compiled(body.blocks[0]!.markup)))))
    const hook = renderHook(({ markup, final }: { markup: string; final: boolean }) => useReplyCard(place, markup, final), { markup: '<Text>a</Text>', final: false })
    expect(http).toHaveBeenCalledWith('https://a', 'POST', '/api/plugins/conduit_push/boards/ui?profile=work', { blocks: [{ markup: '<Text>a</Text>', final: false }] }, 10_000)
    hook.rerender({ markup: '<Text>a</Text><Text>b</Text>', final: false })
    hook.rerender({ markup: '<Text>a</Text><Text>b</Text><Text>c</Text>', final: false })
    expect(asks()).toHaveLength(1)
    answer()
    await settle()
    expect(texts(hook.result().shown)).toEqual(['a'])
    await act(async () => void vi.advanceTimersByTime(ASK_GAP_MS))
    await settle()
    expect(asks().map(ask => ask.markup)).toEqual(['<Text>a</Text>', '<Text>a</Text><Text>b</Text><Text>c</Text>'])
    const drawn = hook.result().shown
    expect(texts(drawn)).toEqual(['a', 'b', 'c'])
    // The whole block draws the same card: the same object, so its code isn't started again.
    hook.rerender({ markup: '<Text>a</Text><Text>b</Text><Text>c</Text>', final: true })
    await settle()
    expect(asks().at(-1)!.final).toBe(true)
    expect(hook.result().shown).toBe(drawn)
    hook.unmount()
    // Drawn again in this window, it asks nothing.
    const again = renderHook(() => useReplyCard(place, '<Text>a</Text><Text>b</Text><Text>c</Text>', true), undefined)
    expect(texts(again.result().shown)).toEqual(['a', 'b', 'c'])
    expect(asks()).toHaveLength(3)
    again.unmount()
  })

  it('asks again for a whole block whose ask failed, and nothing without a plugin that compiles it', async () => {
    vi.useFakeTimers()
    http.mockRejectedValueOnce(new Error('offline'))
    const hook = renderHook(() => useReplyCard(place, '<Text>a</Text>', true), undefined)
    await settle()
    expect(hook.result().shown).toBeUndefined()
    await act(async () => void vi.advanceTimersByTime(1000))
    await settle()
    expect(texts(hook.result().shown)).toEqual(['a'])
    hook.unmount()
    http.mockClear()
    const none = renderHook(() => useReplyCard(null, '<Text>a</Text>', true), undefined)
    await settle()
    expect(http).not.toHaveBeenCalled()
    expect(none.result().shown).toBeUndefined()
    none.unmount()
  })

  it('says so when three asks in a row go unanswered, until one is answered', async () => {
    vi.useFakeTimers()
    for (let i = 0; i < 3; i++) http.mockRejectedValueOnce(new Error('offline'))
    const hook = renderHook(() => useReplyCard(place, '<Text>a</Text>', true), undefined)
    await settle()
    for (const ms of [1000, 4000]) {
      expect(hook.result().unreachable).toBe(false)
      await act(async () => void vi.advanceTimersByTime(ms))
      await settle()
    }
    expect(hook.result().unreachable).toBe(true)
    await act(async () => void vi.advanceTimersByTime(15_000))
    await settle()
    expect(hook.result().unreachable).toBe(false)
    expect(texts(hook.result().shown)).toEqual(['a'])
    hook.unmount()
  })

  it("keeps a whole card it had when an older part's answer comes after", async () => {
    const whole = '<Text>a</Text><Text>b</Text>'
    const first = renderHook(() => useReplyCard(place, whole, true), undefined)
    await settle()
    first.unmount()
    let answer: () => void = () => undefined
    http.mockImplementationOnce(() => new Promise(resolve => (answer = () => resolve(compiled('<Text>a</Text>')))))
    const hook = renderHook(({ markup, final }: { markup: string; final: boolean }) => useReplyCard(place, markup, final), { markup: '<Text>a</Text>', final: false })
    hook.rerender({ markup: whole, final: true })
    expect(texts(hook.result().shown)).toEqual(['a', 'b'])
    answer()
    await settle()
    expect(texts(hook.result().shown)).toEqual(['a', 'b'])
    hook.unmount()
  })

  it("draws what a tool's answer gave once the reply ends with it, and says which values those are", async () => {
    const card = (number: number) => ({ type: 'composed', state: [{ name: 'temp', number }], sections: [] })
    http.mockImplementation(async (_h: string, _m: string, _p: string, body: Asked) => ({
      cards: [{ card: card(body.blocks[0]!.markup.includes('got') ? 41 : 72), markdown: '', filled: ['temp'] }]
    }))
    const hook = renderHook(({ markup }: { markup: string }) => useReplyCard(place, markup, true), { markup: '<Data start={72} />' })
    await settle()
    expect(hook.result().shown).toEqual({ card: card(72), markdown: '', filled: ['temp'] })
    vi.useFakeTimers()
    hook.rerender({ markup: '<Data got={41} start={72} />' })
    await act(async () => void vi.advanceTimersByTime(ASK_GAP_MS))
    await settle()
    expect(hook.result().shown).toEqual({ card: card(41), markdown: '', filled: ['temp'] })
    hook.unmount()
  })
})
