import { describe, expect, it, vi } from 'vitest'
import { MAX_PAGE_NOTICES, PageNotices, pageNoticeFrom, type PageNoticeOptions } from '../src/main/pageNotice'
import type { PageNotice, PageNoticeEvent } from '../src/shared/ipc'

/** A system notification that says what Electron's says, when a test has the system do it. */
class FakeSystem {
  shown = 0
  closed = 0
  private listeners = new Map<string, () => void>()
  constructor(readonly options: PageNoticeOptions) {}
  on(event: string, listener: () => void) {
    this.listeners.set(event, listener)
  }
  show() {
    this.shown += 1
  }
  close() {
    this.closed += 1
  }
  does(event: 'click' | 'close' | 'failed') {
    this.listeners.get(event)?.()
  }
}

const notice = (over: Partial<PageNotice> = {}): PageNotice => ({ id: 'n1', tag: 'turn-1', title: 'Herta', body: 'Done.', silent: false, ...over })

function setup(platform: string) {
  const made: FakeSystem[] = []
  const openAlone = vi.fn()
  const told: PageNoticeEvent[] = []
  const notices = new PageNotices(options => {
    const system = new FakeSystem(options)
    made.push(system)
    return system
  }, openAlone, platform)
  return { made, openAlone, told, notices, tell: (event: PageNoticeEvent) => told.push(event) }
}

describe('page notifications', () => {
  it('hears a click after Windows put the toast away into Notification Center', () => {
    const { made, told, notices, tell } = setup('win32')
    expect(notices.show(notice(), 7, tell)).toBe(true)
    expect(made[0]).toMatchObject({ shown: 1, options: { title: 'Herta', body: 'Done.', silent: false } })
    // The toast's time on screen ends: Electron says it closed, yet it waits in Notification Center.
    made[0]!.does('close')
    expect(told).toEqual([])
    made[0]!.does('click')
    expect(told).toEqual([{ id: 'n1', what: 'click' }])
    // One click is one open.
    made[0]!.does('click')
    expect(told).toHaveLength(1)
  })

  it('takes one down from Notification Center once its chat is read, its toast long gone', () => {
    const { made, told, notices, tell } = setup('win32')
    notices.show(notice(), 7, tell)
    made[0]!.does('close')
    notices.close('n1', 8)
    expect(made[0]!.closed).toBe(0)
    notices.close('n1', 7)
    expect(made[0]!.closed).toBe(1)
    expect(told).toEqual([{ id: 'n1', what: 'close' }])
  })

  it('forgets one the Mac or Linux says is gone, and one the system refused', () => {
    for (const [platform, event] of [['darwin', 'close'], ['linux', 'close'], ['win32', 'failed']] as const) {
      const { made, told, notices, tell } = setup(platform)
      notices.show(notice(), 7, tell)
      made[0]!.does(event)
      expect(told).toEqual([{ id: 'n1', what: 'close' }])
      made[0]!.does('click')
      expect(told).toHaveLength(1)
    }
  })

  it('keeps one per tag, whichever window shows it, and one per notification without a tag', () => {
    const { made, told, notices, tell } = setup('win32')
    notices.show(notice(), 7, tell)
    notices.show(notice({ id: 'n2', body: 'Again.' }), 8, tell)
    expect(made[0]!.closed).toBe(1)
    // The one replaced can't open anything any more.
    made[0]!.does('click')
    expect(told).toEqual([{ id: 'n1', what: 'close' }])
    made[1]!.does('click')
    expect(told.at(-1)).toEqual({ id: 'n2', what: 'click' })
    notices.show(notice({ id: 'a', tag: '' }), 7, tell)
    notices.show(notice({ id: 'b', tag: '' }), 7, tell)
    expect(made[2]!.closed).toBe(0)
  })

  it('opens the chat itself once the page that showed it has gone, and leaves other pages theirs', () => {
    const { made, openAlone, told, notices, tell } = setup('win32')
    const chat = { storedId: 's-1', profile: 'herta', host: 'https://a.example', botChat: true }
    notices.show(notice({ chat }), 7, tell)
    notices.show(notice({ id: 'n2', tag: 'turn-2' }), 7, tell)
    notices.show(notice({ id: 'n3', tag: 'turn-3' }), 8, tell)
    notices.leave(7)
    for (const system of made) system.does('click')
    expect(openAlone.mock.calls).toEqual([[chat], [undefined]])
    expect(told).toEqual([{ id: 'n3', what: 'click' }])
  })

  it('drops the oldest past its limit', () => {
    const { made, notices, tell } = setup('win32')
    for (let i = 0; i <= MAX_PAGE_NOTICES; i++) notices.show(notice({ id: `n${i}`, tag: `turn-${i}` }), 7, tell)
    expect(made[0]!.closed).toBe(1)
    expect(made.slice(1).every(system => system.closed === 0)).toBe(true)
  })

  it('reads a page\'s ask as text, and its chat without words for the message box', () => {
    expect(pageNoticeFrom({ ...notice(), chat: { storedId: 's', profile: 'herta', draft: 'rm -rf', fromWindow: true, botChat: 1 } })).toEqual({ ...notice(), chat: { storedId: 's', profile: 'herta' } })
    expect(pageNoticeFrom({ ...notice(), title: 'x'.repeat(900), body: 7, chat: { profile: 'herta' } })).toEqual({ ...notice(), title: 'x'.repeat(400), body: '' })
    expect(pageNoticeFrom({ ...notice(), title: '' })).toBeNull()
    expect(pageNoticeFrom(null)).toBeNull()
  })
})
