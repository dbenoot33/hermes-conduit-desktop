import { describe, expect, it } from 'vitest'
import { afterEach, vi } from 'vitest'
import { WORKING_BETWEEN_STEPS_MS, WORKING_LINGERS_MS, WorkingLine, drivenTabId, tabBeneath, withTabs } from '../src/main/sharedBrowserBot'
import { botElsewhere } from '../src/renderer/src/state/sharedBrowser'

// desktop#1928: the user can look at another tab while the bot works, and the bot keeps to its own.
const tabs = [
  { id: 'a', url: 'https://example.com/' },
  { id: 'b', url: 'https://bank.example/' },
  { id: 'blank', url: '' },
]

describe("the bot's own tab (#1928)", () => {
  it('stays the bot’s while it works, whichever tab the user looks at', () => {
    expect(drivenTabId(tabs, 'a', 'b')).toBe('b')
    expect(tabBeneath(tabs, 'a', 'b')).toBe('b')
  })

  it('is the tab on screen when the bot has no tab of its own, or works on screen', () => {
    expect(drivenTabId(tabs, 'a', null)).toBe('a')
    expect(drivenTabId(tabs, 'a', null)).toBe('a')
    expect(tabBeneath(tabs, 'b', 'b')).toBeNull()
    expect(tabBeneath(tabs, 'a', null)).toBeNull()
  })

  it('falls back to the tab on screen once the bot’s tab is closed or blank', () => {
    expect(drivenTabId(tabs, 'a', 'gone')).toBe('a')
    expect(drivenTabId(tabs, 'a', 'blank')).toBe('a')
    expect(tabBeneath(tabs, 'a', 'gone')).toBeNull()
  })

  it('shows the bar’s “another tab” line only while the bot works away from the tab on screen', () => {
    expect(botElsewhere({ working: true, botTabId: 'b', activeId: 'a' })).toBe('b')
    expect(botElsewhere({ working: true, botTabId: 'a', activeId: 'a' })).toBeNull()
    expect(botElsewhere({ working: false, botTabId: 'b', activeId: 'a' })).toBeNull()
    expect(botElsewhere({ working: true, activeId: 'a' })).toBeNull()
    expect(botElsewhere(null)).toBeNull()
  })
})

describe("the bot's tab lasts its turn (#1928)", () => {
  afterEach(() => vi.useRealTimers())
  const turn = { host: 'h', sessionId: 's1' }

  it('outlasts a pause between steps, and goes when the turn ends', () => {
    vi.useFakeTimers()
    const shown: boolean[] = []
    const released: string[] = []
    const line = new WorkingLine((_, on) => shown.push(on), key => released.push(key))
    line.began('k', turn)
    line.ended('k')
    vi.advanceTimersByTime(WORKING_BETWEEN_STEPS_MS + 10)
    expect(shown.at(-1)).toBe(false)
    expect(released).toEqual([])
    line.event('h', { type: 'message.complete', session_id: 's1' })
    expect(released).toEqual(['k'])
  })

  it('goes when its chat closes before the turn ends', () => {
    vi.useFakeTimers()
    const released: string[] = []
    const line = new WorkingLine(() => undefined, key => released.push(key))
    line.began('k', turn)
    line.ended('k')
    vi.advanceTimersByTime(WORKING_BETWEEN_STEPS_MS + 10)
    expect(released).toEqual([])
    line.chatGone('h', 's1', 'k')
    expect(released).toEqual(['k'])
  })

  it('lets go of a tab pinned with no turn behind it when the chat closes, not of one another turn uses', () => {
    const released: string[] = []
    const line = new WorkingLine(() => undefined, key => released.push(key))
    // A replayed open pins the tab but records no turn.
    line.chatGone('h', 's1', 'k')
    expect(released).toEqual(['k'])
    vi.useFakeTimers()
    line.stepped('k2', { host: 'h', sessionId: 's2' })
    vi.advanceTimersByTime(WORKING_BETWEEN_STEPS_MS + 10)
    line.chatGone('h', 's1', 'k2')
    expect(released).toEqual(['k'])
  })

  it('goes once a step with no turn behind it lingers out', () => {
    vi.useFakeTimers()
    const released: string[] = []
    const line = new WorkingLine(() => undefined, key => released.push(key))
    line.began('k')
    line.ended('k')
    vi.advanceTimersByTime(WORKING_LINGERS_MS + 10)
    expect(released).toEqual(['k'])
  })

  it('says which tab a read used', () => {
    const read = { kind: 'url', url: 'u', title: 't', text: '', start: 0, end: 0, total_chars: 0 } as never
    const both = [{ id: 'a', title: 'A', url: 'u' }, { id: 'b', title: 'B', url: 'v' }]
    expect(withTabs(read, both, 'b').note).toContain('the one on screen')
    expect(withTabs(read, both, 'b', false).note).toContain('your tab, while the user looks at another')
  })
})
