// @vitest-environment happy-dom
import { act, createElement, type ComponentType } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { applyEvent, emptyTranscript, type TranscriptState } from '../src/renderer/src/state/transcript'
import { arrivedNotes, finishedReply, LINE_KEEPS_MS, PROGRESS_EVERY_MS, replySaid } from '../src/renderer/src/state/replyAnnouncer'
import { DEFAULT_DISPLAY } from '../src/renderer/src/state/display'

/** What a screen reader hears of a chat: one line beside a transcript that announces nothing itself. */

const path = '../src/renderer/src/components/Transcript.tsx'
let Transcript: ComponentType<Record<string, unknown>>
let root: Root | null = null
let host: HTMLDivElement
const heard: string[] = []

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  ;(window as unknown as { conduit: unknown }).conduit = new Proxy({ platform: 'linux' } as Record<string, unknown>, {
    get: (target, key: string) => (key in target ? target[key] : () => () => {})
  })
  localStorage.clear()
  Transcript ??= ((await import(/* @vite-ignore */ path)) as { Transcript: typeof Transcript }).Transcript
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  heard.length = 0
})
afterEach(() => {
  act(() => root?.unmount())
  root = null
  host.remove()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const line = () => host.querySelector('[data-reply-announcer]')!.textContent
/** Draws a state and notes the line's words when they changed. */
let shown = ''
function show(state: TranscriptState, props: Record<string, unknown> = {}) {
  act(() => root!.render(createElement(Transcript, { state, loading: false, error: null, chatId: 'c1', author: 'Hermes', display: DEFAULT_DISPLAY, ...props })))
  tick(0)
}
function tick(ms: number) {
  act(() => vi.advanceTimersByTime(ms))
  const now = line() ?? ''
  if (now && now !== shown) heard.push(now)
  shown = now
}
const event = (state: TranscriptState, type: string, payload: Record<string, unknown> = {}) => applyEvent(state, { type, payload } as never)
const asked: TranscriptState = { ...emptyTranscript, items: [{ kind: 'user', key: 'row-1', text: 'Plan Saturday', at: 1 }] }

beforeEach(() => {
  shown = ''
})

describe('a streamed reply', () => {
  it('is said once, whole, when it is done, and never in fragments or with its tools’ details', () => {
    let state = asked
    show(state)
    const step = (type: string, payload: Record<string, unknown> = {}) => show((state = event(state, type, payload)))
    step('message.start')
    step('tool.start', { tool_id: 't1', name: 'web_search', args: { query: 'SECRET-QUERY' } })
    step('tool.complete', { tool_id: 't1', name: 'web_search', result: 'RAW-RESULT' })
    for (const word of ['Take ', 'the ', '**early** ', 'train.']) step('message.delta', { text: word })
    step('message.complete', { text: 'Take the **early** train.', status: 'complete' })
    expect(heard).toEqual(['Thinking…', 'Hermes: Take the early train.'])
    expect(host.textContent).toContain('Take the early train.')
    // Drawn again later: not said twice.
    show({ ...state })
    tick(LINE_KEEPS_MS)
    expect(line()).toBe('')
    expect(heard).toHaveLength(2)
  })

  it('leaves the transcript itself without a live region', () => {
    show(asked)
    const transcript = host.querySelector('.transcript')!
    expect(transcript.closest('[aria-live]')).toBeNull()
    show(event(asked, 'message.start'))
    expect(host.querySelector('.status-line')!.getAttribute('role')).toBeNull()
  })

  it('says what a long turn is doing at most every ten seconds', () => {
    let state = event(asked, 'message.start')
    show(asked)
    show(state)
    for (let i = 0; i < 24; i++) {
      state = event(state, 'tool.start', { tool_id: `t${i}`, name: i % 2 ? 'web_search' : 'terminal' })
      show(state)
      tick(1000)
      state = event(state, 'tool.complete', { tool_id: `t${i}`, name: i % 2 ? 'web_search' : 'terminal' })
    }
    expect(heard.length).toBeGreaterThan(1)
    expect(heard.length).toBeLessThanOrEqual(1 + Math.ceil(24_000 / PROGRESS_EVERY_MS))
  })

  it('only says it is ready with Read finished replies in full off, or when there is nothing to say', () => {
    const running = event(asked, 'message.start')
    show(asked, { display: { ...DEFAULT_DISPLAY, readWholeReplies: false } })
    show(running, { display: { ...DEFAULT_DISPLAY, readWholeReplies: false } })
    show(event(running, 'message.complete', { text: 'Take the train.' }), { display: { ...DEFAULT_DISPLAY, readWholeReplies: false } })
    expect(heard.at(-1)).toBe('Hermes’s reply is ready.')
    expect(replySaid('Hermes', '```\nls\n```', true)).toBe('Hermes’s reply is ready.')
  })
})

describe('what is not said as a reply', () => {
  const running = event(asked, 'message.start')

  it('a stopped one: only that it stopped', () => {
    const partly = event(running, 'message.delta', { text: 'Take the' })
    show(asked)
    show(partly)
    show(event(partly, 'message.complete', { status: 'interrupted', text: 'Take the' }))
    expect(heard.at(-1)).toBe('Stopped')
    expect(heard.join()).not.toContain('Take the')
  })

  it('a chat’s history, opened, switched to or read in again', () => {
    const history: TranscriptState = { running: false, items: [...asked.items, { kind: 'assistant', key: 'row-2', text: 'An old reply.', streaming: false }] }
    show(asked, { loading: true })
    show(history)
    show({ ...history, items: [{ kind: 'user', key: 'row-9', text: 'Another chat' }, { kind: 'assistant', key: 'row-10', text: 'Its reply.', streaming: false }] }, { chatId: 'c2' })
    show({ ...history, items: [{ kind: 'assistant', key: 'row-0', text: 'Older.', streaming: false }, ...history.items] }, { chatId: 'c2' })
    expect(heard).toEqual([])
  })

  it('an earlier reply whose rows came back under new keys, after a turn that drew none', () => {
    const before: TranscriptState = { running: true, turnFrom: 2, turnAt: 5, items: [{ kind: 'user', key: 'u1', text: 'Hi' }, { kind: 'assistant', key: 'a1', text: 'Done.', streaming: false }] }
    const after: TranscriptState = { running: false, items: [{ kind: 'user', key: 'row-1', text: 'Hi' }, { kind: 'assistant', key: 'row-2', text: 'Done.', streaming: false }] }
    expect(finishedReply(before, after)).toBeNull()
    // The same answer to a second question is a reply of its own.
    const again: TranscriptState = { running: false, items: [...after.items, { kind: 'user', key: 'row-3', text: 'And now?' }, { kind: 'assistant', key: 'row-4', text: 'Done.', streaming: false }] }
    expect(finishedReply({ ...before, turnFrom: 3, items: [...before.items, { kind: 'user', key: 'u2', text: 'And now?' }] }, again)?.key).toBe('row-4')
  })

  it('one a voice call or Read replies aloud speaks', () => {
    show(asked, { inCall: true })
    show(running, { inCall: true })
    show(event(running, 'message.complete', { text: 'Take the train.' }), { inCall: true })
    expect(heard).toEqual([])
  })
})

describe('what else comes in at the end of the chat', () => {
  it('a turn that failed, and a command’s output', () => {
    const running = event(asked, 'message.start')
    expect(arrivedNotes(running, event(running, 'message.complete', { status: 'error', error: 'No credit left.' }))).toEqual(['No credit left.'])
    expect(arrivedNotes(asked, { ...asked, items: [...asked.items, { kind: 'output', key: 'note-1', text: '**12%** used', format: 'markdown' }] })).toEqual(['12% used'])
  })

  it('a card to connect or install something, by the card’s own heading', () => {
    const card = (kind: string, more = {}) => ({ kind: 'connection', key: `c-${kind}`, card: { opId: 'o', seq: 1, settled: false, targets: [{ name: 'x', kind }], ...more } }) as never
    const said = (item: never) => arrivedNotes(asked, { ...asked, items: [...asked.items, item] })
    expect(said(card('connector'))).toEqual(['Connect for Hermes'])
    expect(said(card('plugin'))).toEqual(['Install for Hermes'])
    expect(said(card('connector', { suggested: [] }))).toEqual(['Apps Hermes can use for you'])
    expect(said(card('connector', { settled: true }))).toEqual([])
  })

  it('a workstream’s result, by its name, and a question Hermes stopped waiting for', () => {
    expect(arrivedNotes(asked, { ...asked, items: [...asked.items, { kind: 'result', key: 'w1', ref: 'W65', title: 'Flights', body: 'Long details' }] })).toEqual(['Report: W65 Flights'])
    const lapsed = { request: { id: 'q1', method: 'clarify', sessionId: 's', receivedAt: 1, params: { questions: [{ qid: 'x', question: 'Which day?', choices: [] }] } }, locked: {} }
    show(asked)
    show(asked, { expired: [lapsed] })
    expect(heard).toEqual(['Question from Hermes: No longer active'])
  })

  it('waits while the window is behind another app, then says the newest', () => {
    const running = event(asked, 'message.start')
    const focused = vi.spyOn(document, 'hasFocus').mockReturnValue(false)
    show(asked)
    show(running)
    show(event(running, 'message.complete', { text: 'Take the train.' }))
    expect(heard).toEqual([])
    focused.mockReturnValue(true)
    act(() => window.dispatchEvent(new Event('focus')))
    tick(0)
    expect(heard).toEqual(['Hermes: Take the train.'])
  })

  it('never moves the keyboard out of a draft', () => {
    const field = document.createElement('textarea')
    field.setAttribute('aria-label', 'Message')
    document.body.append(field)
    field.value = 'half a sentence'
    field.focus()
    const running = event(asked, 'message.start')
    show(asked)
    show(running)
    show(event(running, 'message.complete', { text: 'Take the train.' }))
    expect(heard.at(-1)).toBe('Hermes: Take the train.')
    expect(document.activeElement).toBe(field)
    field.remove()
  })
})
