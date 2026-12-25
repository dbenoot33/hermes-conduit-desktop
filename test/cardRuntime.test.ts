import { createRequire } from 'node:module'
import { describe, expect, it, vi } from 'vitest'
import { check, COMMITS, rawAt } from '../scripts/check-card-runtime.mjs'
import { FRAME_HTML, FRAME_POLICY, FRAME_SCRIPT, MAX_ANSWER } from '../src/main/cardRuntime'
import { CardStateSaver, cardStateKey, checkedCard, savedState, stateEntries } from '../src/renderer/src/state/cardRuntime'
import { drawnCard, type Card } from '../src/renderer/src/state/boards'
import { createHash } from 'node:crypto'

// The runtime's file as every Conduit loads it: it puts itself on the global object.
createRequire(import.meta.url)('../src/shared/cards/runtime.js')
const { ConduitCardRuntime } = globalThis as unknown as {
  ConduitCardRuntime: { createCard: (card: unknown, saved?: unknown) => { render: () => Record<string, unknown>; dispatch: (event: unknown) => Record<string, unknown> } }
}

// A counter: a run button adds one, a slider sets the step, a text and a progress bar follow the state.
const counter = {
  type: 'composed',
  title: 'Counter',
  state: [
    { name: 'count', number: 0 },
    { name: 'step', number: 1 }
  ],
  code: 'function add(state) { return { count: state.count + state.step } }\nfunction derive(state) { return { done: state.count / 10 } }',
  sections: [
    {
      items: [
        { kind: 'text', text: '0', bind: [{ to: 'text', expr: '"Count: " + count' }] },
        { kind: 'progress', progress: 0, bind: [{ to: 'progress', expr: 'done' }, { to: 'tone', expr: 'count > 5 ? "good" : "neutral"' }] },
        { kind: 'field', id: 'step', input: 'slider', min: 1, max: 5, bind: [{ to: 'value', expr: 'step' }] }
      ]
    }
  ],
  actions: [{ label: 'Add', action: 'run', on: 'add' }]
} as Card

describe("an interactive card's code on desktop", () => {
  it('is drawn here, with its run button and binds', () => {
    expect(drawnCard(counter)).toBe(true)
    // A run button with no code to call keeps the card's Markdown.
    const { code: _code, ...noCode } = counter
    expect(drawnCard(noCode as Card)).toBe(false)
    expect(drawnCard({ ...counter, code: '  ' } as Card)).toBe(false)
  })

  it('takes only what the binds set from the runtime’s answer, at the same places, checked', () => {
    const runtime = ConduitCardRuntime.createCard(counter)
    runtime.dispatch({ path: 'sections.0.items.2', value: '3' })
    const answer = runtime.dispatch({ path: 'actions.0' })
    const drawn = checkedCard(counter, answer.card)
    const items = list(list(drawn.sections)[0]!.items)
    expect(items[0]!.text).toBe('Count: 3')
    expect(items[1]!.progress).toBe(0.3)
    expect(items[2]!.value).toBe('3')
    expect(answer.state).toEqual({ count: 3, step: 3 })
    // A runtime that answered more than its binds (or a different card) changes nothing else.
    const forged = checkedCard(counter, {
      sections: [{ items: [{ text: 'x'.repeat(900), kind: 'image', url: 'https://evil' }, { progress: 7, tone: 'purple' }, {}] }],
      actions: [{ label: 'Pay', action: 'send', target: '/new' }]
    })
    const forgedItems = list(list(forged.sections)[0]!.items)
    expect(forgedItems[0]!.kind).toBe('text')
    expect(forgedItems[0]!.url).toBeUndefined()
    expect(forgedItems[0]!.text).toHaveLength(500)
    expect(forgedItems[1]!.progress).toBe(1)
    expect(forgedItems[1]!.tone).toBeUndefined()
    expect(forged.actions).toEqual(counter.actions)
  })

  it('never takes a bound send message or tap label that is a command', () => {
    const card = {
      type: 'composed',
      state: [{ name: 'who', text: 'Ana' }],
      actions: [
        { label: 'Ask', action: 'send', target: 'Hi', bind: [{ to: 'target', expr: 'who' }] },
        { label: 'Book', action: 'tap', id: 'b', bind: [{ to: 'label', expr: 'who' }] }
      ]
    } as Card
    const kept = checkedCard(card, { actions: [{ target: '/new' }, { label: '!rm' }] })
    expect(list(kept.actions)[0]!.target).toBe('Hi')
    expect(list(kept.actions)[1]!.label).toBe('Book')
    const taken = checkedCard(card, { actions: [{ target: 'Hi Ana' }, { label: 'Book Ana' }] })
    expect(list(taken.actions)[0]!.target).toBe('Hi Ana')
    expect(list(taken.actions)[1]!.label).toBe('Book Ana')
  })

  it('draws a text field its user clears empty, not back at its start', () => {
    const card = {
      type: 'composed',
      state: [{ name: 'note', text: 'Draft' }],
      code: '',
      sections: [{ items: [{ kind: 'field', id: 'note', input: 'text', value: 'Draft', bind: [{ to: 'value', expr: 'note' }] }] }]
    } as Card
    const answer = ConduitCardRuntime.createCard(card).dispatch({ path: 'sections.0.items.0', value: '' })
    const field = list(list((answer.card as Card).sections)[0]!.items)[0]!
    expect(field.value).toBe('')
    expect(answer.errors ?? []).toEqual([])
    expect(list(list(checkedCard(card, answer.card).sections)[0]!.items)[0]!.value).toBe('')
  })

  it('cuts bound words between characters, as the host counts them', () => {
    const card = {
      type: 'composed',
      code: '',
      state: [{ name: 'n', number: 1 }],
      sections: [
        {
          items: [
            { kind: 'text', text: 'A', bind: [{ to: 'text', expr: "'😀'.repeat(600)" }] },
            { kind: 'table', table: { columns: ['A'], rows: [['x']] }, bind: [{ to: 'rows', expr: "[['😀'.repeat(90)]]" }] }
          ]
        }
      ]
    } as Card
    const items = list(list(checkedCard(card, ConduitCardRuntime.createCard(card).render().card).sections)[0]!.items)
    expect(items[0]!.text).toBe('😀'.repeat(500))
    expect((items[1]!.table as { rows: string[][] }).rows).toEqual([['😀'.repeat(80)]])
  })

  it('takes only the half of a chart its code may set', () => {
    const chart = { kind: 'bar', labels: ['A', 'B'], series: [{ name: 'Sales', values: [1, 2] }] }
    const drawn = (...to: string[]) => {
      const card = { type: 'composed', code: '', sections: [{ items: [{ kind: 'chart', chart, bind: to.map(key => ({ to: key, expr: 'x' })) }] }] } as Card
      const answer = { sections: [{ items: [{ chart: { ...chart, labels: ['C', 'D'], series: [{ name: 'Other', values: [8, 9] }] } }] }] }
      return list(list(checkedCard(card, answer).sections)[0]!.items)[0]!.chart
    }
    expect(drawn('labels')).toEqual({ ...chart, labels: ['C', 'D'] })
    expect(drawn('values')).toEqual({ ...chart, series: [{ name: 'Sales', values: [8, 9] }] })
    expect(drawn('labels', 'values')).toEqual({ ...chart, labels: ['C', 'D'], series: [{ name: 'Sales', values: [8, 9] }] })
  })

  it('keeps the spaces and line breaks typed into a text field', () => {
    const field = (id: string, more = {}) => ({ kind: 'field', id, input: 'text', ...more })
    const card = {
      type: 'composed',
      state: [{ name: 'note', text: '' }],
      code: '',
      sections: [{ items: [field('note', { bind: [{ to: 'value', expr: 'note' }] }), field('own')] }]
    } as Card
    const runtime = ConduitCardRuntime.createCard(card)
    runtime.dispatch({ path: 'sections.0.items.0', value: 'Buy milk \n and ' })
    const answer = runtime.dispatch({ path: 'sections.0.items.1', value: 'Two ' })
    const items = list(list(checkedCard(card, answer.card).sections)[0]!.items)
    expect(items[0]!.value).toBe('Buy milk \n and ')
    expect(items[1]!.value).toBe('Two ')
  })

  it('keeps its state on the host in the card’s own shape, under its live name or title', () => {
    expect(cardStateKey(counter)).toBe('counter')
    expect(cardStateKey({ ...counter, live: ' Gym\u200B Plan ' } as Card)).toBe('gym plan')
    expect(cardStateKey({ type: 'composed' } as Card)).toBe('card')
    expect(stateEntries(counter, { count: 4, step: 2, stray: 1 })).toEqual([
      { name: 'count', number: 4 },
      { name: 'step', number: 2 }
    ])
    expect(savedState([{ name: 'count', number: 4 }, { bad: true }])).toEqual({ count: 4 })
    // The worker's answer is the card's own code's: a value of the wrong type isn't kept, a long one is cut.
    const notes = { type: 'composed', title: 'Notes', state: [{ name: 'tags', texts: [] }, { name: 'n', number: 0 }, { name: 'note', text: '' }], code: '' } as Card
    expect(stateEntries(notes, { tags: ['a', 3], n: Infinity, note: 'x'.repeat(600) })).toEqual([{ name: 'note', text: 'x'.repeat(500) }])
    expect(stateEntries(notes, { tags: ['y'.repeat(300)], n: 2 })).toEqual([
      { name: 'tags', texts: ['y'.repeat(200)] },
      { name: 'n', number: 2 }
    ])
  })

  it('runs in a frame whose only script is its own, with no network for the worker', () => {
    const hash = createHash('sha256').update(FRAME_SCRIPT).digest('base64')
    expect(FRAME_POLICY).toContain(`script-src 'sha256-${hash}' 'unsafe-eval'`)
    expect(FRAME_POLICY).toContain("default-src 'none'")
    expect(FRAME_POLICY).toContain('worker-src blob:')
    expect(FRAME_POLICY).not.toMatch(/connect-src/)
    expect(FRAME_HTML).toContain(`<script>${FRAME_SCRIPT}</script>`)
    // The runtime's source sits in the script as a string that can't end it.
    expect(FRAME_SCRIPT).not.toMatch(/<\/script/i)
  })

  it('passes on one answer per ask, and stops a card whose answer is over the cap', () => {
    const told: { conduitCardAnswer?: { card: string; answer?: { id?: number }; failed?: boolean }; conduitCardReady?: boolean }[] = []
    const made: { onmessage: (event: { data: unknown }) => void; posted: unknown[]; ended: boolean }[] = []
    class FakeWorker {
      onmessage = (_event: { data: unknown }) => undefined
      posted: unknown[] = []
      ended = false
      constructor() { made.push(this) }
      postMessage(message: unknown) { this.posted.push(message) }
      terminate() { this.ended = true }
    }
    const parent = { postMessage: (message: (typeof told)[number]) => told.push(message) }
    let hear!: (event: unknown) => void
    new Function('parent', 'Worker', 'URL', 'addEventListener', FRAME_SCRIPT)(
      parent, FakeWorker, { createObjectURL: () => 'blob:x' }, (_type: string, listener: typeof hear) => { hear = listener })
    const ask = (id: number) => hear({ source: parent, data: { conduitCard: { card: 'a', message: { op: 'event', id } } } })
    const answers = () => told.filter(message => message.conduitCardAnswer).map(message => message.conduitCardAnswer!)
    ask(1)
    const worker = made[0]!
    for (const id of [2, 1, 1, 1]) worker.onmessage({ data: { id } })
    worker.onmessage({ data: null })
    expect(answers()).toEqual([{ card: 'a', answer: { id: 1 } }])
    ask(2)
    // Under the cap in characters, over it in bytes.
    worker.onmessage({ data: { id: 2, errors: ['é'.repeat(MAX_ANSWER / 2)] } })
    expect(answers()[1]).toEqual({ card: 'a', failed: true })
    expect(worker.ended).toBe(true)
  })

  it('checks the runtime copy against the plugin’s: behind only warns, never the plugin’s fails', async () => {
    /** GitHub with this runtime on main, and these versions of it, newest first (null: a commit that took it away). */
    const github = (main: string | null, history: (string | null)[] = []) => async (url: string) => {
      if (url === COMMITS) return Buffer.from(JSON.stringify(history.map((_, index) => ({ sha: `c${index}` }))))
      const body = url === rawAt('main') ? main : history[history.findIndex((_, index) => url === rawAt(`c${index}`))]
      return body == null ? null : Buffer.from(body)
    }
    const copy = Buffer.from('ours')
    expect((await check(copy, github('ours'))).level).toBe('ok')
    const behind = await check(copy, github('new', ['new', null, 'ours']))
    expect(behind.level).toBe('warning')
    expect(behind.text).toContain('changes to copy: 2')
    expect((await check(copy, github('new', ['new', 'ours ']))).level).toBe('error')
    expect((await check(copy, github(null))).level).toBe('error')
    // Main's raw file is served up to five minutes old: a copy of its newest version isn't behind.
    expect((await check(copy, github('old', ['ours', 'old']))).level).toBe('ok')
    const down = async (url: string) => {
      if (url === COMMITS) throw new Error('HTTP 403')
      return Buffer.from('new')
    }
    expect((await check(copy, down)).level).toBe('warning')
  })
})

function list(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? (value as Record<string, unknown>[]) : []
}

describe("a card's saves (CardStateSaver)", () => {
  const host = (answers: Array<boolean | 'throws'> = []) => {
    const saved: unknown[] = []
    const held: Array<() => void> = []
    let holds = false
    const post = (state: unknown) => {
      saved.push(state)
      const answer = answers.length ? answers.shift()! : true
      if (answer === 'throws') return Promise.reject(new Error('offline'))
      return holds ? new Promise<boolean>(resolve => held.push(() => resolve(answer))) : Promise.resolve(answer)
    }
    return {
      saved,
      post,
      hold: () => (holds = true),
      release: () => {
        holds = false
        held.splice(0).forEach(go => go())
      }
    }
  }
  const settle = () => new Promise(resolve => setTimeout(resolve, 0))

  it('saves only what differs from what the host keeps, a second after the last change', async () => {
    vi.useFakeTimers()
    try {
      const h = host()
      const saver = new CardStateSaver(h.post, 'a')
      saver.want('a', 'a')
      vi.advanceTimersByTime(2000)
      expect(h.saved).toEqual([])
      saver.want('b', 'b')
      vi.advanceTimersByTime(500)
      saver.want('c', 'c')
      vi.advanceTimersByTime(999)
      expect(h.saved).toEqual([])
      vi.advanceTimersByTime(1)
      expect(h.saved).toEqual(['c'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('saves one at a time, the newest last', async () => {
    const h = host()
    h.hold()
    const saver = new CardStateSaver(h.post, 'a')
    saver.want('b', 'b')
    saver.flush()
    saver.want('c', 'c')
    saver.flush()
    await settle()
    expect(h.saved).toEqual(['b'])
    h.release()
    await settle()
    expect(h.saved).toEqual(['b', 'c'])
  })

  it('sends the first values again after a save on its way overwrote them, so the host ends with what the card shows', async () => {
    const h = host()
    h.hold()
    const saver = new CardStateSaver(h.post, 'a')
    saver.want('b', 'b')
    saver.flush()
    saver.want('a', 'a')
    saver.flush()
    await settle()
    h.release()
    await settle()
    await settle()
    // The save on its way (b) lands, so a goes after it: the host ends with what the card shows.
    expect(h.saved).toEqual(['b', 'a'])
  })

  it('sends a failed save again on the next flush, not in a loop', async () => {
    const h = host([false])
    const saver = new CardStateSaver(h.post, 'a')
    saver.want('b', 'b')
    saver.flush()
    await settle()
    await settle()
    expect(h.saved).toEqual(['b'])
    saver.flush()
    await settle()
    expect(h.saved).toEqual(['b', 'b'])
  })

  it('sends a failed save again with the next change', async () => {
    vi.useFakeTimers()
    try {
      const h = host([false])
      const saver = new CardStateSaver(h.post, 'a', 10)
      saver.want('b', 'b')
      await vi.advanceTimersByTimeAsync(10)
      expect(h.saved).toEqual(['b'])
      saver.want('c', 'c')
      await vi.advanceTimersByTimeAsync(10)
      expect(h.saved).toEqual(['b', 'c'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('counts a save that throws as failed, so the next one still goes', async () => {
    const h = host(['throws'])
    const saver = new CardStateSaver(h.post, 'a')
    saver.want('b', 'b')
    saver.flush()
    await settle()
    expect(h.saved).toEqual(['b'])
    saver.flush()
    await settle()
    expect(h.saved).toEqual(['b', 'b'])
  })
})
