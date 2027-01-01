import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ASK_MS, createVoiceControl, KEEP_SCROLLING_MS, LISTEN_MS, type Ear, type VoiceView } from '../src/renderer/src/state/voiceControl'

let views: VoiceView[]
let words: string
let opens: () => Promise<string | null>
let scroll: ReturnType<typeof vi.fn>
let send: ReturnType<typeof vi.fn>
let stopScroll: ReturnType<typeof vi.fn>
let ear: { [K in keyof Ear]: ReturnType<typeof vi.fn> }
let refusal: string | null
let control: ReturnType<typeof createVoiceControl>
const now = () => views.at(-1)!
const settle = () => vi.advanceTimersByTimeAsync(0)
const say = async (text: string) => {
  words = text
  control.press()
  await settle()
  control.press()
  await settle()
}

beforeEach(() => {
  vi.useFakeTimers()
  views = []
  words = ''
  refusal = null
  opens = async () => null
  scroll = vi.fn(async () => ({ ok: true, message: '' }))
  send = vi.fn(async () => null)
  stopScroll = vi.fn()
  ear = { open: vi.fn(() => opens()), finish: vi.fn(async () => words), cancel: vi.fn() }
  control = createVoiceControl({
    ear: () => ear as unknown as Ear, view: v => views.push(v), refusal: () => refusal, scroll: scroll as never, stopScroll: stopScroll as never, send: send as never, languages: () => ['en'], now: () => Date.now()
  })
})
afterEach(() => vi.useRealTimers())

describe('Voice Control', () => {
  it('scrolls once a known phrase is finished, and not before', async () => {
    words = 'scroll down'
    control.press()
    await settle()
    expect(now().at).toBe('listening')
    expect(scroll).not.toHaveBeenCalled()
    control.press()
    await settle()
    expect(scroll.mock.calls).toEqual([['scroll down']])
    expect(now()).toMatchObject({ at: 'done', title: 'Scrolled down.', bad: false })
  })

  it('asks before anything goes to Hermes, and sends it once', async () => {
    await say('email the invoice to Anna')
    expect(now()).toMatchObject({ at: 'ask', text: 'email the invoice to Anna' })
    expect(send).not.toHaveBeenCalled()
    control.yes()
    control.yes()
    await settle()
    expect(send.mock.calls).toEqual([['email the invoice to Anna']])
    expect(scroll).not.toHaveBeenCalled()
  })

  it('takes a spoken yes, asks again for anything else, and lets a question run out', async () => {
    await say('email the invoice')
    await say('yes but tomorrow')
    expect(now()).toMatchObject({ at: 'ask', text: 'email the invoice', note: 'I heard “yes but tomorrow”.' })
    // A known phrase said to a question isn't an answer, and doesn't run either.
    await say('scroll down')
    expect(scroll).not.toHaveBeenCalled()
    expect(now().at).toBe('ask')
    await say('yes')
    expect(send.mock.calls).toEqual([['email the invoice']])
    await vi.advanceTimersByTimeAsync(10_000)
    await say('email the invoice')
    await vi.advanceTimersByTimeAsync(ASK_MS)
    expect(send).toHaveBeenCalledTimes(1)
    control.yes()
    await settle()
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('does nothing with words that come after Escape', async () => {
    let late: (text: string) => void = () => undefined
    ear.finish.mockImplementation(() => new Promise(resolve => (late = resolve)))
    control.press()
    await settle()
    control.press()
    control.cancel()
    late('scroll down')
    await settle()
    expect(scroll).not.toHaveBeenCalled()
    expect(ear.cancel).not.toHaveBeenCalled()
    expect(now()).toMatchObject({ at: 'done', title: 'Cancelled.' })
  })

  it('lets a microphone that opens after Escape go', async () => {
    let open: (refused: string | null) => void = () => undefined
    opens = () => new Promise(resolve => (open = resolve))
    control.press()
    control.cancel()
    expect(ear.cancel).toHaveBeenCalledTimes(1)
    open(null)
    await settle()
    expect(now().at).toBe('done')
  })

  it('stops scrolling at a press, at Escape, at a refusal and after its limit', async () => {
    await say('keep scrolling')
    expect(now().at).toBe('scrolling')
    await vi.advanceTimersByTimeAsync(1000)
    const before = scroll.mock.calls.length
    expect(before).toBeGreaterThan(1)
    control.press()
    expect(stopScroll).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(2000)
    expect(scroll).toHaveBeenCalledTimes(before)
    await say('keep scrolling')
    await vi.advanceTimersByTimeAsync(KEEP_SCROLLING_MS + 500)
    expect(now().at).not.toBe('scrolling')
    scroll.mockResolvedValue({ ok: false, message: 'No window is on screen.' })
    await say('keep scrolling')
    expect(now()).toMatchObject({ at: 'done', title: 'No window is on screen.', bad: true })
  })

  it('repeats a scroll that worked, only for a moment', async () => {
    await say('scroll up')
    await say('again')
    expect(scroll.mock.calls).toEqual([['scroll up'], ['scroll up']])
    await vi.advanceTimersByTimeAsync(20_000)
    await say('again')
    expect(now().at).toBe('ask')
  })

  it('says why it can’t start, opens no microphone, and closes one left open', async () => {
    refusal = 'Not connected to Hermes.'
    control.press()
    expect(ear.open).not.toHaveBeenCalled()
    expect(now()).toMatchObject({ title: 'Not connected to Hermes.', bad: true })
    refusal = null
    control.press()
    await settle()
    await vi.advanceTimersByTimeAsync(LISTEN_MS)
    expect(ear.finish).toHaveBeenCalledTimes(1)
  })
})
