import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { liveBar } from '../src/renderer/src/state/liveDoing'
import { movedToBackground, stepLimit, stepProgress } from '../src/renderer/src/state/stepLimit'
import { liveLine } from '../src/renderer/src/state/liveLine'
import { applyEvent, emptyTranscript, fromHistory } from '../src/renderer/src/state/transcript'

afterEach(() => vi.useRealTimers())

const start = (name: string, args?: unknown, id = 'a') => ({ type: 'tool.start', payload: { tool_id: id, name, args } })

/** How long a running step can last, on the step and the status line (issue 2690). */
describe('the limit a call gives', () => {
  it('reads a wait and a command', () => {
    expect(stepLimit('process_manage', { action: 'wait', session_id: 'p', timeout: 120 })).toEqual({ seconds: 120, wait: true })
    expect(stepLimit('process', '{"action":"wait","timeout":30}')).toEqual({ seconds: 30, wait: true })
    expect(stepLimit('wait', { seconds: 90 })).toEqual({ seconds: 90, wait: true })
    expect(stepLimit('terminal', { command: 'x', timeout: 300 })).toEqual({ seconds: 300 })
  })
  it('is the host’s own word when it sends one', () => {
    expect(stepLimit('wait', {}, 30)).toEqual({ seconds: 30, wait: true })
    expect(stepLimit('process_manage', { action: 'wait', timeout: 900 }, 180)).toEqual({ seconds: 180, wait: true })
    expect(stepLimit('terminal', { command: 'x' }, 60)).toEqual({ seconds: 60 })
    expect(stepLimit('wait', { seconds: 90 }, null)).toEqual({ seconds: 90, wait: true })
    const state = applyEvent(emptyTranscript, { type: 'tool.start', payload: { tool_id: 'a', name: 'wait', args: {}, deadline_s: 240 } })
    expect(state.items.at(-1)).toMatchObject({ limit: { seconds: 240, wait: true } })
  })
  it('stays a wait’s when the start is sent again without its arguments', () => {
    let state = applyEvent(emptyTranscript, start('process_manage', { action: 'wait', timeout: 90 }))
    state = applyEvent(state, { type: 'tool.start', payload: { tool_id: 'a', name: 'process_manage', deadline_s: 60 } })
    expect(state.items.at(-1)).toMatchObject({ limit: { seconds: 60, wait: true } })
  })
  it('guesses none', () => {
    for (const [name, args] of [
      ['process_manage', { action: 'wait' }],
      ['process_manage', { action: 'poll', timeout: 5 }],
      ['wait', {}],
      ['wait', { seconds: 0 }],
      ['wait', { seconds: '90' }],
      ['terminal', { command: 'x' }],
      ['terminal', { command: 'x', timeout: 300, background: true }],
      // Over the cap Hermes runs it in the background at once.
      ['terminal', { command: 'x', timeout: 900 }],
      ['web_search', { timeout: 5 }],
      ['terminal', 'not json'],
      ['terminal', undefined]
    ] as const)
      expect(stepLimit(name, args), `${name} ${JSON.stringify(args)}`).toBeUndefined()
  })
})

describe('a command that moved to the background', () => {
  it('is told from one that finished or was started there', () => {
    const moved = (result: unknown) => movedToBackground('terminal', result)
    expect(moved({ status: 'yielded_to_background', session_id: 'p' })).toBe(true)
    expect(moved('{"session_id":"p","promoted_from_foreground":"why"}')).toBe(true)
    expect(moved({ session_id: 'p', auto_backgrounded: 'why' })).toBe(true)
    expect(moved({ session_id: 'p', status: 'running', background_reason: 'window' })).toBe(true)
    expect(moved({ session_id: 'p', output: 'Background process started' })).toBe(false)
    expect(moved({ exit_code: 0, output: 'yielded_to_background' })).toBe(false)
    expect(movedToBackground('read_file', { status: 'yielded_to_background', session_id: 'p' })).toBe(false)
  })
  it('is marked as it completes', () => {
    let state = applyEvent(applyEvent(emptyTranscript, { type: 'message.start' }), start('terminal', { timeout: 60 }))
    state = applyEvent(state, { type: 'tool.complete', payload: { tool_id: 'a', name: 'terminal', result: { status: 'yielded_to_background', session_id: 'p' } } })
    expect(state.items.at(-1)).toMatchObject({ status: 'done', moved: true })
  })
})

describe('a kept row', () => {
  it('that moved says so, also under the name an older gateway kept in tool_name', () => {
    const text = '{"status":"yielded_to_background","session_id":"p"}'
    const row = (names: object) => fromHistory([{ role: 'tool', tool_call_id: 'a', text, ...names }] as never)[0]
    expect(row({ name: 'terminal' })).toMatchObject({ moved: true })
    expect(row({ name: '', tool_name: 'terminal' })).toMatchObject({ moved: true })
    expect(row({ name: 'read_file' })).not.toHaveProperty('moved')
  })
})

describe('the one-line row', () => {
  it('has the running step’s limit, as it hides the cards and the status line', () => {
    const state = applyEvent(applyEvent(emptyTranscript, { type: 'message.start' }), start('wait', { seconds: 90 }))
    expect(liveLine(state.items as never)).toMatchObject({ bar: { limit: { seconds: 90, wait: true } } })
    expect(liveLine(applyEvent(state, { type: 'tool.complete', payload: { tool_id: 'a' } }).items as never)).not.toHaveProperty('bar')
  })
})

describe('a tool that says how far it is', () => {
  const said = (payload: object) => ({ type: 'tool.progress', payload: { tool_id: 'a', name: 'mcp_x', ...payload } })
  it('is read with a percent, a total, or words alone', () => {
    expect(stepProgress({ progress: 2, total: 5, percent: 40, message: ' Page 2\n of 5 ' })).toEqual({ fraction: 0.4, message: 'Page 2 of 5' })
    expect(stepProgress({ progress: 1, total: 4 })).toEqual({ fraction: 0.25 })
    expect(stepProgress({ progress: 9, total: 4 })).toEqual({ fraction: 1 })
    expect(stepProgress({ progress: 7, total: null, percent: null, message: 'Reading' })).toEqual({ message: 'Reading' })
    expect(stepProgress({ progress: 7 })).toBeNull()
  })
  it('draws on its running step, ahead of its limit, and not once it ended', () => {
    let state = applyEvent(applyEvent(emptyTranscript, { type: 'message.start' }), { type: 'tool.start', payload: { tool_id: 'a', name: 'mcp_x', deadline_s: 60 } })
    state = applyEvent(state, said({ progress: 1, total: 2, percent: 50, message: 'Half' }))
    expect(liveBar(state.items)).toEqual({ fraction: 0.5 })
    expect(liveLine(state.items as never)).toMatchObject({ detail: 'Half', bar: { fraction: 0.5 } })
    expect(liveBar(applyEvent(state, said({ progress: 1, message: 'Still on it' })).items)).toEqual({ fraction: 0.5 })
    expect(applyEvent(state, said({ tool_id: 'other', percent: 90 }))).toBe(state)
    expect(applyEvent(state, said({ tool_id: '', percent: 90 }))).toBe(state)
    state = applyEvent(state, { type: 'tool.complete', payload: { tool_id: 'a', name: 'mcp_x', result: 'ok' } })
    expect(liveBar(state.items)).toBeNull()
    expect(applyEvent(state, said({ percent: 90 }))).toBe(state)
  })
})

describe('the status line', () => {
  it('has the running step’s limit, and none under a status, or once it ends', () => {
    vi.useFakeTimers()
    vi.setSystemTime(10_000)
    let state = applyEvent(applyEvent(emptyTranscript, { type: 'message.start' }), start('wait', { seconds: 90 }))
    expect(liveBar(state.items)).toEqual({ since: 10_000, limit: { seconds: 90, wait: true } })
    expect(liveBar(state.items, 'Retrying')).toBeNull()
    // Sent again without its arguments (a resync): the limit it gave stays.
    state = applyEvent(state, start('wait'))
    expect(liveBar(state.items)).toMatchObject({ limit: { seconds: 90 } })
    state = applyEvent(state, { type: 'tool.complete', payload: { tool_id: 'a', name: 'wait', result: {} } })
    expect(liveBar(state.items)).toBeNull()
    expect(liveBar(applyEvent(state, start('wait', {}, 'b')).items)).toBeNull()
  })
})

describe('what is drawn', () => {
  let bar: (since: number, limit: object) => string
  let words: (since: number, limit: object) => string
  beforeAll(async () => {
    const path = '../src/renderer/src/components/StepBar.tsx'
    const parts = (await import(/* @vite-ignore */ path)) as Record<string, never>
    const draw = (name: string) => (since: number, limit: object) => renderToStaticMarkup(createElement(parts[name] as unknown as string, { bar: { since, limit } } as never))
    bar = draw('StepBar')
    words = draw('StepBarText')
  })
  it('fills toward the limit and stays full past it', () => {
    vi.useFakeTimers()
    vi.setSystemTime(100_000)
    expect(bar(85_000, { seconds: 60, wait: true })).toContain('width:25%')
    expect(bar(1_000, { seconds: 60, wait: true })).toContain('width:100%')
    expect(words(85_000, { seconds: 90, wait: true })).toMatch(/up to 1\s?m,? 30\s?s/)
  })
  it('a command shows its limit only once it has run a while', () => {
    vi.useFakeTimers()
    vi.setSystemTime(100_000)
    expect(bar(97_000, { seconds: 60 }) + words(97_000, { seconds: 60 })).toBe('')
    expect(bar(94_000, { seconds: 60 })).toContain('width:10%')
  })
})
