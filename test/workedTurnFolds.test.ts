/** @vitest-environment happy-dom */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_DISPLAY, type ChatDisplay } from '../src/renderer/src/state/display'
import { foldChoice, forgetFolds, rememberFold, runFoldKeys } from '../src/renderer/src/state/foldChoices'
import { lastRun } from '../src/renderer/src/state/stepSummaries'
import { foldRuns, foldsRunningTurn, workedSpan, workedStart } from '../src/renderer/src/state/runs'
import { drawFromElsewhere, messageStartingTurn } from '../src/renderer/src/state/chatCatchUp'
import { addPendingUser, applyEvent, emptyTranscript, fromHistory, startQueuedWords, type AssistantItem, type TranscriptItem, type TranscriptState, type UserItem } from '../src/renderer/src/state/transcript'

const transcriptPath = '../src/renderer/src/components/Transcript'
let Transcript: Parameters<typeof createElement>[0]
let host: HTMLDivElement | null = null
let root: Root | null = null

beforeEach(async () => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  ;(window as unknown as { conduit: unknown }).conduit = new Proxy({ platform: 'linux' } as Record<string, unknown>, {
    get: (target, key: string) => (key in target ? target[key] : () => () => {})
  })
  Transcript ??= ((await import(/* @vite-ignore */ transcriptPath)) as { Transcript: typeof Transcript }).Transcript
})

afterEach(() => {
  act(() => root?.unmount())
  root = null
  host?.remove()
  host = null
  vi.useRealTimers()
})

const user = (key: string, at: number): TranscriptItem => ({ kind: 'user', key, text: 'Hi', at })
const note = (key: string, at: number, text = 'Checking'): AssistantItem => ({ kind: 'assistant', key, commentaryOf: 'row-5', text, at, streaming: false })
const tool = (key: string, at: number): TranscriptItem => ({ kind: 'tool', key, toolId: 'call_abcdef123456', name: 'terminal', status: 'done', at, durationS: 1 })
const answer = (key: string, at: number, text = 'Done.'): AssistantItem => ({ kind: 'assistant', key, text, at, streaming: false })

const folding: ChatDisplay = { ...DEFAULT_DISPLAY, foldNotes: true }
const turn = (prompt: string, promptOrdinal: number, section: number) => ({ prompt, promptOrdinal, section })

function mountState(state: TranscriptState, display: ChatDisplay = folding) {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  act(() =>
    root!.render(
      createElement(Transcript as never, {
        state,
        loading: false,
        error: null,
        display
      } as never)
    )
  )
}

function mount(items: TranscriptItem[], display: ChatDisplay = folding, running = false) {
  mountState({ ...emptyTranscript, items, running }, display)
}

const stepHead = () => host!.querySelector<HTMLButtonElement>('.step-run-head')!

describe('folding a turn behind its worked row', () => {
  it('folds progress notes and tools into one Worked for row and keeps the answer visible', () => {
    mount([user('u1', 1000), note('n1', 2000), tool('t1', 3000), note('n2', 4000, 'Still checking'), answer('a1', 72_000)])
    expect(host!.innerHTML).toContain('Worked for 1m 11s · 1 tool')
    expect(host!.querySelector('.assistant[data-key="n1"]')).toBeNull()
    expect(host!.querySelector('.assistant[data-key="a1"]')?.textContent).toContain('Done.')
    expect(stepHead().getAttribute('aria-expanded')).toBe('false')

    act(() => stepHead().click())
    expect(stepHead().getAttribute('aria-expanded')).toBe('true')
    expect(host!.textContent).toContain('Checking')
    expect(host!.textContent).toContain('Still checking')
    expect(host!.querySelector('.assistant[data-key="a1"]')?.textContent).toContain('Done.')
  })

  it('does not count hidden tool cards in the worked row', () => {
    mount([user('u1', 1000), note('n1', 2000), tool('t1', 3000), answer('a1', 72_000)], { ...folding, toolCards: false })
    expect(host!.innerHTML).toContain('Worked for 1m 11s')
    expect(host!.innerHTML).not.toContain('1 tool')
    act(() => stepHead().click())
    expect(host!.textContent).toContain('Checking')
    expect(host!.textContent).toContain('Done.')
  })

  it('folds a live progress note and keeps the final reply visible', () => {
    const liveNote: AssistantItem = { kind: 'assistant', key: 'n1', interim: 'whole', text: 'Looking now.', at: 2000, streaming: false }
    mount([user('u1', 1000), liveNote, answer('a1', 7000)])
    expect(host!.innerHTML).toContain('Worked for 6s')
    expect(host!.querySelector('.assistant[data-key="n1"]')).toBeNull()
    expect(host!.querySelector('.assistant[data-key="a1"]')?.textContent).toContain('Done.')
  })

  it('reads Hermes’ turn duration from history and folds with it', () => {
    const items = fromHistory([
      { role: 'user', content: 'Check', row_id: 1, timestamp: 1_700_000_000 },
      { role: 'assistant', content: '', row_id: 2, timestamp: 1_700_000_002, display_commentary: ['Checking'], _turnDuration: 72 },
      { role: 'assistant', content: 'Done.', row_id: 3, timestamp: 1_700_000_075, _turnDuration: 72 }
    ])
    expect(items[1]).toMatchObject({ commentaryOf: 'row-2', turnDuration: 72 })
    mount(items)
    expect(host!.innerHTML).toContain('Worked for 1m 12s')
  })

  it('keys a worked section by its prompt occurrence, section ordinal and first settled words, independent of live/history ids', () => {
    const keys = runFoldKeys('n1', [note('n1', 2000)], turn('Check', 1, 0))
    expect(keys).toEqual([expect.stringMatching(/^steps:section:/)])
    const liveKeys = runFoldKeys(
      'interim-1',
      [{ kind: 'assistant', key: 'interim-1', interim: 'whole', text: 'Checking', streaming: false }],
      turn('Check', 1, 0)
    )
    const historyKeys = runFoldKeys('row-5', [note('row-5', 2000)], turn('Check', 1, 0))
    expect(liveKeys[0]).toBe(historyKeys[0])
  })

  it('keeps two worked sections in one turn independent even with identical words', () => {
    forgetFolds()
    const first = runFoldKeys('n1', [note('n1', 2000, 'Checking')], turn('Check', 1, 0))
    const second = runFoldKeys('n2', [note('n2', 3000, 'Checking')], turn('Check', 1, 1))
    expect(first[0]).not.toBe(second[0])
    rememberFold('probe-chat', first, true)
    expect(foldChoice('probe-chat', second)).toBeUndefined()
    forgetFolds()
  })

  it('keeps two turns with the same prompt and words independent', () => {
    forgetFolds()
    const first = runFoldKeys('n1', [note('n1', 2000, 'Checking')], turn('Continue', 1, 0))
    const second = runFoldKeys('n2', [note('n2', 3000, 'Checking')], turn('Continue', 2, 0))
    expect(first[0]).not.toBe(second[0])
    rememberFold('probe-chat', first, true)
    expect(foldChoice('probe-chat', second)).toBeUndefined()
    forgetFolds()
  })

  it('keeps the section identity when notes grow, a tool joins or the preview leaves', () => {
    forgetFolds()
    const single = note('n1', 2000, 'Checking')
    const grown = [single, note('n2', 3000, 'Still checking')]
    const withTool = [
      note('history-a', 2000, 'Checking'),
      { kind: 'tool' as const, key: 't1', toolId: 'call_abcdef123456', name: 'terminal', status: 'done' as const, at: 3000 }
    ]
    const shrunk = [note('history-b', 4000, 'Checking')]
    const keys = runFoldKeys('n1', [single], turn('Check', 1, 0))
    expect(runFoldKeys('interim-2', grown, turn('Check', 1, 0))[0]).toBe(keys[0])
    expect(runFoldKeys('tool-1', withTool, turn('Check', 1, 0))).toContain(keys[0])
    rememberFold('probe-chat', keys, false)
    const joined = runFoldKeys('tool-1', withTool, turn('Check', 1, 0))
    expect(foldChoice('probe-chat', joined)).toBe(false)
    rememberFold('probe-chat', joined, true)
    expect(foldChoice('probe-chat', runFoldKeys('history-row', shrunk, turn('Check', 1, 0)))).toBe(true)
    forgetFolds()
  })

  it('bounds the last run with progress notes without counting them as steps', () => {
    const run = lastRun([user('u1', 1000), tool('c1', 2000), note('n1', 3000), tool('c2', 4000), answer('a1', 5000)], true)
    expect(run?.map(item => item.key)).toEqual(['c1', 'c2'])
  })

  it('times a section by its turn, and numbers repeated prompts and sections', () => {
    const rows = foldRuns([user('u1', 1000), note('n1', 2000), answer('r1', 3000), note('n2', 4000), user('u2', 5000), note('n3', 6000), answer('r2', 9000)], { foldNotes: true })
    const runs = rows.flatMap(r => (r.type === 'steps' ? [r] : []))
    expect(runs.map(r => r.worked)).toMatchObject([turn('Hi', 1, 0), turn('Hi', 1, 1), turn('Hi', 2, 0)])
    expect(workedStart(runs[2]!)).toBe(5000)
    expect(workedSpan(runs[2]!)).toBe(4)
  })

  it('off, the default, leaves notes as rows and a run of steps with its count', () => {
    mount([user('u1', 1000), tool('t1', 3000), tool('t2', 4000), note('n1', 5000), tool('t3', 6000), answer('a1', 72_000)], DEFAULT_DISPLAY)
    expect(host!.textContent).toContain('2 steps')
    expect(host!.textContent).not.toContain('Worked')
    expect(host!.querySelector('.assistant[data-key="n1"]')).not.toBeNull()
    expect(host!.querySelectorAll('.step-run').length).toBe(1)
    expect(host!.querySelectorAll('.lone-step').length).toBe(1)
  })

  it('counts from the turn while Hermes works, and stays open', () => {
    vi.useFakeTimers()
    vi.setSystemTime(31_000)
    mount([user('u1', 1000), note('n1', 2000), tool('t1', 3000)], folding, true)
    expect(host!.querySelector('.step-run-title')!.textContent).toBe('Working for 30s · 1 tool')
    expect(stepHead().getAttribute('aria-expanded')).toBe('true')
  })

  it('folds words said on the way to a tool, streamed or read back, once a reply follows them', () => {
    let live = applyEvent(emptyTranscript, { type: 'message.start' })
    live = applyEvent(live, { type: 'message.delta', payload: { text: 'Looking now.' } })
    live = applyEvent(live, { type: 'message.interim', payload: { text: 'Looking now.', already_streamed: true } })
    live = applyEvent(live, { type: 'tool.start', payload: { tool_id: 'call_abcdef123456', name: 'terminal' } })
    const rows = (state: TranscriptState) => foldRuns(state.items, { foldNotes: true, running: state.running }).map(r => r.type)
    expect(rows(live)).toEqual(['steps'])
    live = applyEvent(live, { type: 'message.delta', payload: { text: 'Done.' } })
    live = applyEvent(live, { type: 'message.complete', payload: { text: 'Done.' } })
    expect(rows(live)).toEqual(['steps', 'item'])

    const said = { role: 'assistant', content: 'Looking now.', row_id: 2 }
    const ran = { role: 'tool', name: 'terminal', tool_call_id: 'c1', row_id: 3 }
    const read = (...more: object[]) => foldRuns(fromHistory([{ role: 'user', content: 'Check', row_id: 1 }, said, ran, ...(more as never[])]), { foldNotes: true }).map(r => r.type)
    expect(read({ role: 'assistant', content: 'Done.', row_id: 4 })).toEqual(['item', 'steps', 'item'])
    // Nothing followed them: they are the reply.
    expect(read()).toEqual(['item', 'item', 'steps'])
  })

  it('keeps the words leading into a question out, and a previewed reply as the reply', () => {
    const items = fromHistory([
      { role: 'user', content: 'Book it', row_id: 1 },
      { role: 'assistant', content: 'One thing first.', row_id: 2 },
      { role: 'tool', name: 'clarify', tool_call_id: 'c1', row_id: 3 },
      { role: 'assistant', content: 'Booked.', row_id: 4 }
    ])
    expect(foldRuns(items, { foldNotes: true }).map(r => r.type)).toEqual(['item', 'item', 'item', 'item'])

    let live = applyEvent(emptyTranscript, { type: 'message.start' })
    live = applyEvent(live, { type: 'message.interim', payload: { text: 'All clear.', already_streamed: false } })
    live = applyEvent(live, { type: 'message.complete', payload: { text: 'All clear.' } })
    expect(live.items.map(i => i.kind)).toEqual(['assistant'])
    expect(foldRuns(live.items, { foldNotes: true }).map(r => r.type)).toEqual(['item'])
  })

  it('draws a whole reply that comes after whole commentary', () => {
    let live = applyEvent(emptyTranscript, { type: 'message.start' })
    live = applyEvent(live, { type: 'message.interim', payload: { text: 'Looking now.', already_streamed: false } })
    const done = applyEvent(live, { type: 'message.complete', payload: { text: 'All clear.' } })
    expect(done.items.map(i => i.kind === 'assistant' && i.text)).toEqual(['Looking now.', 'All clear.'])
    const stopped = applyEvent(live, { type: 'message.complete', payload: { text: 'Interrupted.', status: 'interrupted' } })
    expect(stopped.items.filter(i => i.kind === 'assistant')).toHaveLength(1)
  })

  it('keeps live words leading into a question out, as history does', () => {
    let live = applyEvent(emptyTranscript, { type: 'message.start' })
    live = applyEvent(live, { type: 'message.delta', payload: { text: 'One thing first.' } })
    live = applyEvent(live, { type: 'message.interim', payload: { text: 'One thing first.', already_streamed: true } })
    live = applyEvent(live, { type: 'tool.start', payload: { tool_id: 'c1', name: 'clarify' } })
    expect(foldRuns(live.items, { foldNotes: true, running: true }).map(r => r.type)).toEqual(['item', 'item'])
  })

  it('draws a whole reply that comes after streamed commentary', () => {
    let live = applyEvent(emptyTranscript, { type: 'message.start' })
    live = applyEvent(live, { type: 'message.delta', payload: { text: 'Looking now.' } })
    live = applyEvent(live, { type: 'message.interim', payload: { text: 'Looking now.', already_streamed: true } })
    live = applyEvent(live, { type: 'tool.start', payload: { tool_id: 'c1', name: 'terminal' } })
    const texts = (state: TranscriptState) => state.items.flatMap(i => (i.kind === 'assistant' ? [i.text] : []))
    expect(texts(applyEvent(live, { type: 'message.complete', payload: { text: 'All clear.' } }))).toEqual(['Looking now.', 'All clear.'])
    expect(texts(applyEvent(live, { type: 'message.complete', payload: { text: 'Looking now.' } }))).toEqual(['Looking now.'])
  })

  it('marks streamed commentary when a steer lands before Hermes says it was commentary', () => {
    let live = applyEvent(emptyTranscript, { type: 'message.start' })
    live = applyEvent(live, { type: 'message.delta', payload: { text: 'Looking now.' } })
    live = { ...live, items: [...live.items, { kind: 'user', key: 's', text: 'Logs too', at: 1, steer: true }] }
    live = applyEvent(live, { type: 'message.interim', payload: { text: 'Looking now.', already_streamed: true } })
    expect(live.items[0]).toMatchObject({ kind: 'assistant', interim: 'streamed' })
  })

  it('keeps saved commentary leading into a question out', () => {
    const items = fromHistory([
      { role: 'user', content: 'Book it', row_id: 1 },
      { role: 'assistant', content: '', display_commentary: ['One thing first.'], row_id: 2 },
      { role: 'tool', name: 'clarify', tool_call_id: 'c1', row_id: 3 },
      { role: 'assistant', content: 'Booked.', row_id: 4 }
    ] as never[])
    expect(items.map(i => i.kind)).toEqual(['user', 'assistant', 'tool', 'assistant'])
    expect(foldRuns(items, { foldNotes: true }).map(r => r.type)).toEqual(['item', 'item', 'item', 'item'])
  })

  it('counts the whole turn when its reply was said before its last tools', () => {
    vi.useFakeTimers({ now: 1_000_000 })
    let live = applyEvent(emptyTranscript, { type: 'message.start' })
    live = applyEvent(live, { type: 'message.interim', payload: { text: 'All clear.', already_streamed: false } })
    live = applyEvent(live, { type: 'tool.start', payload: { tool_id: 'c1', name: 'todo' } })
    vi.advanceTimersByTime(72_000)
    live = applyEvent(live, { type: 'message.complete', payload: { text: 'All clear.' } })
    expect(live.items.find(i => i.kind === 'assistant')).toMatchObject({ text: 'All clear.', turnDuration: 72 })
  })

  it('keeps words out past thinking on the way to a question, and words that draw a board', () => {
    const clarify: TranscriptItem = { ...(tool('q', 3) as Extract<TranscriptItem, { kind: 'tool' }>), name: 'clarify' }
    const thinking = { kind: 'thinking', key: 'th', text: 'Which day', at: 2, streaming: false } as unknown as TranscriptItem
    const types = (items: TranscriptItem[]) => foldRuns(items, { foldNotes: true }).map(r => r.type)
    expect(types([user('u', 0), note('n', 1), thinking, clarify])).toEqual(['item', 'item', 'steps', 'item'])
    expect(types([user('u', 0), note('n', 1, '::conduit-board{id="cb-0123456789ab"}'), tool('t', 2), answer('a', 3)])).toEqual(['item', 'item', 'steps', 'item'])
    const show: TranscriptItem = { ...(tool('s', 2) as Extract<TranscriptItem, { kind: 'tool' }>), name: 'conduit_show', status: 'running' }
    expect(types([user('u', 0), note('n', 1), show])).toEqual(['item', 'item', 'steps'])
  })

  it('counts a turn joined while it ran from its prompt', () => {
    vi.useFakeTimers({ now: 1_000_000 })
    const joined: TranscriptState = { ...emptyTranscript, running: true, turnFrom: 1, items: [user('u', 1_000_000), { ...answer('a', 1_000_000, 'All clear.'), interim: 'whole' }] }
    vi.advanceTimersByTime(72_000)
    expect(applyEvent(joined, { type: 'message.complete', payload: { text: 'All clear.' } }).items[1]).toMatchObject({ turnDuration: 72 })
  })

  it("keeps a finished turn's last words out of the worked section while another app's message isn't drawn", () => {
    // The turn ended on words said before a tool call, nothing after them: they are its reply.
    const finished = fromHistory([
      { role: 'user', content: 'Check', row_id: 1 },
      { role: 'assistant', content: 'Looking now.', row_id: 2 },
      { role: 'tool', name: 'terminal', tool_call_id: 'call_abcdef123456', row_id: 3 }
    ])
    const types = (state: TranscriptState) => foldRuns(state.items, { foldNotes: true, running: foldsRunningTurn(state) }).map(r => r.type)
    const done: TranscriptState = { ...emptyTranscript, items: finished }
    expect(types(done)).toEqual(['item', 'item', 'steps'])

    // Another app starts a turn: Hermes sends no message for it, so the last rows are still the finished turn's.
    const started = applyEvent(done, { type: 'message.start' })
    expect(started.running).toBe(true)
    expect(started.turnElsewhere).toBe(true)
    expect(foldsRunningTurn(started)).toBe(false)
    expect(types(started)).toEqual(['item', 'item', 'steps'])

    // Its message drawn, the notes are the running turn's own again (issue 2701).
    const item = messageStartingTurn([{ role: 'user', content: 'From my phone', row_id: 4 }]) as UserItem
    const drawn = drawFromElsewhere(started, item, 3) as TranscriptState
    expect(drawn.turnElsewhere).toBeUndefined()
    expect(foldsRunningTurn(drawn)).toBe(true)
    expect(types(drawn)).toEqual(['item', 'item', 'steps', 'item'])

    // A turn this window sends between turns is its own: the fold runs from its first rows.
    const mine = applyEvent(addPendingUser(done, 'Again'), { type: 'message.start' })
    expect(mine.turnElsewhere).toBeUndefined()
    expect(foldsRunningTurn(mine)).toBe(true)
  })

  it("clears the elsewhere mark when the queued words of another app's start are drawn", () => {
    // `hermes dashboard`: the phone sends right after a turn ends, so the live-work read catches its message
    // queued ahead and the relayed start arrives unnamed (the otherStartAhead path).
    const finished = fromHistory([
      { role: 'user', content: 'Check', row_id: 1 },
      { role: 'assistant', content: 'Looking now.', row_id: 2 },
      { role: 'tool', name: 'terminal', tool_call_id: 'call_abcdef123456', row_id: 3 }
    ])
    const types = (state: TranscriptState) => foldRuns(state.items, { foldNotes: true, running: foldsRunningTurn(state) }).map(r => r.type)
    const done: TranscriptState = { ...emptyTranscript, items: finished, ahead: [{ admission: 'adm-phone', sequence: 1 }] }

    const started = applyEvent(done, { type: 'message.start' })
    expect(started.otherStarts).toEqual(['adm-phone'])
    expect(started.turnElsewhere).toBe(true)
    expect(foldsRunningTurn(started)).toBe(false)
    expect(types(started)).toEqual(['item', 'item', 'steps'])

    // Its words come from the queue (useChat's queuedStarted -> startQueuedWords): the message is drawn now.
    const drawn = startQueuedWords(started, 'adm-phone', 'From my phone')
    expect(drawn.items.at(-1)).toMatchObject({ kind: 'user', text: 'From my phone' })
    expect(drawn.turnElsewhere).toBeUndefined()
    expect(foldsRunningTurn(drawn)).toBe(true)
    expect(types(drawn)).toEqual(['item', 'item', 'steps', 'item'])
  })

  it("draws a finished turn's last words as their own row while another app's message isn't here yet", () => {
    const finished = fromHistory([
      { role: 'user', content: 'Check', row_id: 1 },
      { role: 'assistant', content: 'Looking now.', row_id: 2 },
      { role: 'tool', name: 'terminal', tool_call_id: 'call_abcdef123456', row_id: 3 }
    ])
    mountState(applyEvent({ ...emptyTranscript, items: finished }, { type: 'message.start' }))
    expect(host!.querySelector('.assistant[data-key="row-2"]')?.textContent).toContain('Looking now.')
  })
})
