// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { emptyTranscript, type TranscriptItem, type TranscriptState } from '../src/renderer/src/state/transcript'

// Issue 1013: every chat's history rows carry the same keys (row-0, row-1, …), and the transcript
// stays mounted as another chat opens. A card that keeps its fold in component state must not open
// in the chat that opens next because a card at the same row key was open in the one before.

// A .tsx module, read as the other component tests read theirs (the tests' tsconfig has no JSX).
const transcriptPath = '../src/renderer/src/components/Transcript.tsx'
let Transcript: Parameters<typeof createElement>[0]

beforeEach(async () => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  ;(window as unknown as { conduit: unknown }).conduit = new Proxy({ platform: 'linux' } as Record<string, unknown>, {
    get: (target, key: string) => (key in target ? target[key] : () => () => {})
  })
  Transcript ??= ((await import(/* @vite-ignore */ transcriptPath)) as { Transcript: typeof Transcript }).Transcript
})

let root: Root | null = null
afterEach(() => {
  act(() => root?.unmount())
  root = null
})

const report = (job: string) => `${job} finished.\n\n` + 'Every playlist was read and two tracks were added.\n'.repeat(40)
const task = (bot: string) => `${bot}'s brief.\n\n` + 'Read the folder, then write the summary the reader asked for.\n'.repeat(20)

function host(): HTMLElement {
  const el = document.createElement('div')
  document.body.append(el)
  root = createRoot(el)
  return el
}

function show(el: HTMLElement, chatId: string, state: TranscriptState) {
  act(() => root!.render(createElement(Transcript as never, { state, loading: false, error: null, chatId })))
  return el
}

it('projects only bound rows after live Work catches up, then reconnects with the owner paste intact', async () => {
  const { LiveTranscript } = await import(/* @vite-ignore */ transcriptPath)
  const { TranscriptStore } = await import('../src/renderer/src/state/transcriptStore')
  const { fromHistory } = await import('../src/renderer/src/state/transcript')
  const { messageStartingTurn } = await import('../src/renderer/src/state/chatCatchUp')
  const prefix = "You're working on a task for Herta, who coordinates the user's work."
  const tail = '\n\nOriginal assignment (later direction may amend it):\nCheck the build.\nDirection order: current user instructions supersede old directions.\n\nAssignment runtime: a turn ending is not completion.'
  const brief = prefix.padEnd(9744 - tail.length, 'x') + tail
  const update = 'Herta, who coordinates this work, passes on:\nKeep the tests.'.padEnd(511, '.')
  const rows = [brief, update, update].map((content, index) => ({ content, role: 'user', row_id: index + 1 }))
  const receipts = [{ kind: 'start', row_id: 1, bytes: 9744 }, { kind: 'send', row_id: 2, bytes: 511 }]
  const store = new TranscriptStore({ ...emptyTranscript, items: [messageStartingTurn(rows.slice(0, 1))!] })
  const el = host()
  const draw = (coordinatorRows: unknown[]) => act(() => root!.render(createElement(LiveTranscript, { store, loading: false, error: null, chatId: 'W63', coordinatorRows })))
  // Before the host proves any row, the brief is known by its words.
  draw([])
  expect(el.querySelectorAll('.brief-card')).toHaveLength(1)
  draw(receipts)
  expect(el.querySelectorAll('.brief-card')).toHaveLength(1)
  act(() => store.set({ ...emptyTranscript, items: JSON.parse(JSON.stringify(fromHistory(rows))) }))
  expect(el.querySelectorAll('.brief-card')).toHaveLength(2)
  expect(el.querySelectorAll('.user')).toHaveLength(1)
  expect(el.textContent).toContain('Check the build.')
  expect(el.textContent).not.toContain('Assignment runtime:')
  const button = el.querySelector<HTMLButtonElement>('.brief-card button')!
  act(() => button.click())
  expect(button.getAttribute('aria-expanded')).toBe('true')
  expect(el.textContent).not.toContain('Direction order:')
  expect(store.get().items[0]).toMatchObject({ kind: 'user', text: brief })
})

const folded = (el: HTMLElement, selector: string) => {
  const button = el.querySelector<HTMLButtonElement>(selector)
  return { expanded: button?.getAttribute('aria-expanded'), label: button?.textContent }
}

const cronChat = (chat: string): TranscriptState => ({
  ...emptyTranscript,
  items: [
    { kind: 'user', key: 'row-0', text: `${chat}: run the job` },
    { kind: 'cron', key: 'row-1', job: `${chat} job`, report: report(chat) }
  ] as TranscriptItem[]
})

const briefChat = (chat: string): TranscriptState => ({
  ...emptyTranscript,
  items: [{ kind: 'brief', key: 'row-1', bot: `${chat} bot`, task: task(chat) }] as TranscriptItem[]
})

const stepsChat = (chat: string): TranscriptState => ({
  ...emptyTranscript,
  items: [
    { kind: 'tool', key: 'row-0', toolId: `${chat}-a`, name: 'terminal', status: 'done', summary: `${chat} a` },
    { kind: 'tool', key: 'row-1', toolId: `${chat}-b`, name: 'terminal', status: 'done', summary: `${chat} b` }
  ] as TranscriptItem[]
})

const reviewsChat = (chat: string): TranscriptState => ({
  ...emptyTranscript,
  items: [
    { kind: 'review', key: 'row-0', summary: `${chat} first`, details: ['memory: a'] },
    { kind: 'review', key: 'row-1', summary: `${chat} second`, details: ['skill: b'] }
  ] as TranscriptItem[]
})

const loneStepChat = (chat: string): TranscriptState => ({
  ...emptyTranscript,
  items: [
    {
      kind: 'tool',
      key: 'row-1',
      toolId: `${chat}-only`,
      name: 'terminal',
      status: 'done',
      args: `{"command":"ls ${chat}"}`,
      result: `${chat}.txt`
    }
  ] as TranscriptItem[]
})

describe('a card’s fold belongs to its chat (issue 1013)', () => {
  it('does not open a job report card in the next chat that carries the same row key', () => {
    const el = host()
    show(el, 'a', cronChat('a'))
    const card = '.cron-report:not(.brief-card) button.link'
    expect(folded(el, card)).toEqual({ expanded: 'false', label: 'Show all' })
    act(() => el.querySelector<HTMLButtonElement>(card)!.click())
    expect(folded(el, card)).toEqual({ expanded: 'true', label: 'Show less' })

    show(el, 'b', cronChat('b'))
    expect(folded(el, card)).toEqual({ expanded: 'false', label: 'Show all' })
    // And it is the other chat's card that is drawn, folded to its first lines.
    expect(el.textContent).toContain('b job')
  })

  it('does not open a brief card in the next chat that carries the same row key', () => {
    const el = host()
    show(el, 'a', briefChat('a'))
    const card = '.brief-card button.link'
    act(() => el.querySelector<HTMLButtonElement>(card)!.click())
    expect(folded(el, card)).toEqual({ expanded: 'true', label: 'Show less' })

    show(el, 'b', briefChat('b'))
    expect(folded(el, card)).toEqual({ expanded: 'false', label: 'Show all' })
  })

  it('does not open a step run in the next chat whose first step carries the same row key', () => {
    const el = host()
    const head = '.step-run-head'
    show(el, 'a', stepsChat('a'))
    expect(el.querySelectorAll('.step-run').length).toBe(1)
    act(() => el.querySelector<HTMLButtonElement>(head)!.click())
    expect(el.querySelector('.step-run')!.className).toContain('open')

    show(el, 'b', stepsChat('b'))
    expect(el.querySelector('.step-run')!.className).not.toContain('open')
    // Opened here, the run draws this chat's own steps, not the last chat's.
    act(() => el.querySelector<HTMLButtonElement>(head)!.click())
    expect(el.querySelector('.step-run')!.textContent).toContain('b a')
    expect(el.querySelector('.step-run')!.textContent).not.toContain('a a')
  })

  it('does not open a run of self-improvement reviews in the next chat whose first review has the same key', () => {
    const el = host()
    const head = '.review-run .step-run-head'
    show(el, 'a', reviewsChat('a'))
    expect(el.querySelectorAll('.review-run').length).toBe(1)
    act(() => el.querySelector<HTMLButtonElement>(head)!.click())
    expect(el.querySelector('.review-run')!.className).toContain('open')

    show(el, 'b', reviewsChat('b'))
    expect(el.querySelector('.review-run')!.className).not.toContain('open')
    act(() => el.querySelector<HTMLButtonElement>(head)!.click())
    expect(el.querySelector('.review-run')!.textContent).toContain('b first')
  })

  it('does not open a lone step’s own details in the next chat that carries the same row key', () => {
    const el = host()
    show(el, 'a', loneStepChat('a'))
    const details = () => el.querySelector<HTMLDetailsElement>('.lone-step details.card-details')!
    act(() => {
      details().open = true
    })
    expect(details().open).toBe(true)

    show(el, 'b', loneStepChat('b'))
    expect(details().open).toBe(false)
    expect(el.querySelector('.lone-step')!.textContent).toContain('ls b')
  })

  it('keeps a card open while the chat it belongs to stays, and redraws', () => {
    const el = host()
    const card = '.cron-report:not(.brief-card) button.link'
    show(el, 'a', cronChat('a'))
    act(() => el.querySelector<HTMLButtonElement>(card)!.click())
    const grown = cronChat('a')
    grown.items = [...grown.items, { kind: 'user', key: 'row-2', text: 'and a follow-up' } as TranscriptItem]
    show(el, 'a', grown)
    expect(folded(el, card)).toEqual({ expanded: 'true', label: 'Show less' })
  })
})
