import { beforeEach, describe, expect, it } from 'vitest'
import { PROGRESS_LASTS_MS, keepProgress, neverUsed, noteWorkOpened, readProgress, readinessOf, resetDiscoveryForTests, resumeStep, startedSince, stepFor, withWork, type GuideProgress } from '../src/renderer/src/state/discovery'
import { parseWork, type WorkItem } from '../src/renderer/src/state/work'
import { parseWorkSettings } from '../src/renderer/src/state/workSettings'

const memory = () => {
  const kept = new Map<string, string>()
  return { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value), removeItem: (key: string) => void kept.delete(key) }
}
const work = (ref: string, more: Record<string, unknown> = {}) => ({ ref, kind: 'workstream', status: 'running', title: ref, session_id: `s-${ref}`, checklist: [], ...more })
const snapshot = (items: Record<string, unknown>[], more: Record<string, unknown> = {}) => parseWork({ policy: 'lookups', work: items, counts: {}, resolved_count: 0, workstream_sessions: items.map(one => one.session_id), ...more })
const items = (...refs: string[]): WorkItem[] => snapshot(refs.map(ref => work(ref))).items
const left = (change: Partial<GuideProgress> = {}): GuideProgress => ({ step: 'ask', host: 'h', bot: 'herta', known: ['W1'], active: true, at: Date.now(), ...change })

describe('the Workstreams guide’s rules', () => {
  beforeEach(() => {
    resetDiscoveryForTests()
    Object.assign(globalThis, { localStorage: memory() })
  })

  it('offers itself only where the host said that the bot has never run a workstream', () => {
    expect(neverUsed(null)).toBe(false)
    expect(neverUsed(snapshot([]))).toBe(true)
    expect(neverUsed(snapshot([work('W1')]))).toBe(false)
    expect(neverUsed(snapshot([], { resolved_count: 2 }))).toBe(false)
    expect(neverUsed(snapshot([], { policy: 'off' }))).toBe(false)
  })

  it('counts only what the try started: not older work, a call’s job or another bot’s', () => {
    const now = snapshot([work('W10'), work('W2'), work('W1'), work('W3', { from_call: 'phone' }), work('A4', { kind: 'ask_out' })]).items
    expect(startedSince(now, ['W1']).map(item => item.ref)).toEqual(['W2', 'W10'])
  })

  it('moves a try on by that work, and never back', () => {
    expect(stepFor(left(), items('W1'))).toBe('ask')
    expect(stepFor(left(), items('W1', 'W2'))).toBe('askAgain')
    expect(stepFor(left(), items('W1', 'W2', 'W3'))).toBe('open')
    expect(stepFor(left({ step: 'askAgain' }), items('W1'))).toBe('askAgain')
    expect(stepFor(left({ step: 'open' }), items('W1'))).toBe('open')
  })

  it('resumes by the work it has now, and starts over once it was finished', () => {
    expect(resumeStep(left({ step: 'open' }), items('W1', 'W2', 'W3'))).toBe('open')
    expect(resumeStep(left({ step: 'open' }), items('W1', 'W3'))).toBe('askAgain')
    expect(resumeStep(left({ step: 'open' }), items('W1'))).toBe('ask')
    expect(resumeStep(left({ step: 'setup' }), [])).toBe('setup')
    expect(resumeStep(left({ step: 'done' }), [])).toBe('teaser')
  })

  it('resumes by what it started, one resolved since too, and names none that’s gone', () => {
    expect(resumeStep(left({ step: 'askAgain', tried: ['W2'] }), items('W1'))).toBe('askAgain')
    expect(resumeStep(left({ step: 'askAgain', tried: ['W2'] }), items('W1', 'W3'))).toBe('open')
    expect(resumeStep(left({ step: 'open', tried: ['W2', 'W3'] }), items('W1'))).toBe('askAgain')
    // Put away: by what is still there.
    expect(resumeStep(left({ step: 'askAgain', tried: ['W2'], active: false }), items('W1'))).toBe('ask')
    expect(resumeStep(left({ step: 'open', tried: ['W2', 'W3'], active: false }), items('W1', 'W3'))).toBe('askAgain')
  })

  it('ends with going back into one the try started, on its own host and bot only', () => {
    const now = items('W1', 'W2', 'W3')
    keepProgress(left({ step: 'open' }))
    noteWorkOpened('h', 'herta', { ref: 'W1' }, now)
    noteWorkOpened('h', 'furina', { ref: 'W2' }, now)
    noteWorkOpened('other', 'herta', { ref: 'W2' }, now)
    noteWorkOpened('h', 'herta', { ref: 'W9' }, now)
    expect(readProgress()?.step).toBe('open')
    noteWorkOpened('h', 'herta', { ref: 'W2' }, now)
    expect(readProgress()?.step).toBe('done')
  })

  it('leaves a try that was put away alone', () => {
    keepProgress(left({ step: 'open', active: false }))
    noteWorkOpened('h', 'herta', { ref: 'W2' }, items('W1', 'W2', 'W3'))
    expect(readProgress()?.step).toBe('open')
  })

  it('isn’t over with one started, and is with two, read or not since the guide last looked', () => {
    keepProgress(left({ step: 'askAgain' }))
    noteWorkOpened('h', 'herta', { ref: 'W2' }, items('W1', 'W2'))
    expect(readProgress()?.step).toBe('askAgain')
    noteWorkOpened('h', 'herta', { ref: 'W2' }, items('W1', 'W2', 'W3'))
    expect(readProgress()?.step).toBe('done')
  })

  it('remembers what the try started, one put away since too', () => {
    const one = withWork(left(), items('W1', 'W2'))
    expect(one.tried).toEqual(['W2'])
    expect(withWork(one, items('W1', 'W2'))).toBe(one)
    expect(stepFor(one, items('W1'))).toBe('askAgain')
    expect(stepFor(one, items('W1', 'W3'))).toBe('open')
  })

  it('takes the first list it reads for what was there before, when it began without one', () => {
    const early = left({ known: [], unread: true })
    expect(stepFor(early, items('W1', 'W2', 'W3'))).toBe('ask')
    const read = withWork(early, items('W1', 'W2'))
    expect(read.known).toEqual(['W1', 'W2'])
    expect(stepFor(read, items('W1', 'W2', 'W3'))).toBe('askAgain')
    keepProgress(early)
    expect(readProgress()?.unread).toBe(true)
  })

  it('goes on with the same first try when it’s asked for again, and begins anew after it was put away', () => {
    expect(resumeStep(left(), items('W1', 'W2'))).toBe('askAgain')
    expect(resumeStep(left({ active: false }), items('W1', 'W2'))).toBe('ask')
    // Nothing can be named before the bot's work is read.
    expect(resumeStep(left({ step: 'open' }), null)).toBe('askAgain')
  })

  it('keeps where someone is for a day, and reads nothing from what it can’t', () => {
    keepProgress(left())
    expect(readProgress()?.known).toEqual(['W1'])
    expect(readProgress(Date.now() + PROGRESS_LASTS_MS + 1000)).toBe(null)
    localStorage.setItem('conduit.discovery', '{"workstreams":{"step":"nowhere"}}')
    expect(readProgress()).toBe(null)
  })

  it('goes on without a store', () => {
    Object.assign(globalThis, { localStorage: { getItem: () => { throw new Error('off') }, setItem: () => { throw new Error('off') }, removeItem: () => { throw new Error('off') } } })
    keepProgress(left())
    expect(readProgress()?.step).toBe('ask')
  })

  it('tells a bot that can’t from one that is off', () => {
    expect(readinessOf(parseWorkSettings({ policy: 'lookups' }))).toBe('ready')
    expect(readinessOf(parseWorkSettings({ policy: 'off' }))).toBe('off')
    expect(readinessOf(parseWorkSettings({ policy: 'lookups', unavailable: 'Too old' }))).toBe('unavailable')
  })
})
