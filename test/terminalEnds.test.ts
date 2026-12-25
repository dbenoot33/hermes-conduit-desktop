import { beforeEach, describe, expect, it, vi } from 'vitest'
import { endTerminal, isTerminalEnding, resetTerminalEnds, subscribeTerminalEnds, takeTerminalEndRefusal, terminalEndKey } from '../src/renderer/src/state/terminalEnds'

beforeEach(() => { resetTerminalEnds() })

describe('the shared terminal End gate', () => {
  it('sends one DELETE at a time per shell and keeps a refusal until it is taken once', async () => {
    const key = terminalEndKey('https://studio.example', 'dev', 't1')
    let fail!: (reason: unknown) => void
    const send = vi.fn(() => new Promise<void>((_, reject) => { fail = reject }))
    const changes = vi.fn()
    const off = subscribeTerminalEnds(changes)
    const first = endTerminal(key, send)
    expect(isTerminalEnding(key)).toBe(true)
    expect(first).toBeInstanceOf(Promise)
    // Another page cannot send a second End while this one is out.
    expect(await endTerminal(key, send)).toEqual({ ok: false, error: 'That terminal is already ending.' })
    expect(send).toHaveBeenCalledTimes(1)
    await Promise.resolve()
    fail(new Error('Terminal disabled'))
    expect(await first).toEqual({ ok: false, error: 'Terminal disabled' })
    expect(isTerminalEnding(key)).toBe(false)
    expect(takeTerminalEndRefusal(key)).toBe('Terminal disabled')
    expect(takeTerminalEndRefusal(key)).toBeNull()
    expect(changes.mock.calls.length).toBeGreaterThanOrEqual(2)
    off()
  })

  it('counts an already-gone 404 as done and never keeps a refusal for it', async () => {
    const key = terminalEndKey(null, 'dev', 't1')
    const result = await endTerminal(key, async () => { throw Object.assign(new Error('Not Found'), { code: 404 }) })
    expect(result).toEqual({ ok: true })
    expect(isTerminalEnding(key)).toBe(false)
    expect(takeTerminalEndRefusal(key)).toBeNull()
  })

  it('keeps another dashboard or profile apart from the same shell id', () => {
    expect(terminalEndKey('a', 'dev', 't1')).not.toBe(terminalEndKey('b', 'dev', 't1'))
    expect(terminalEndKey('a', 'dev', 't1')).not.toBe(terminalEndKey('a', 'work', 't1'))
    expect(terminalEndKey(null, undefined, 't1')).toBe('|default|t1')
  })
})
