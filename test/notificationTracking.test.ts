import { afterEach, describe, expect, it } from 'vitest'
import {
  closeCompletionNotificationsForSessions,
  closeTrackedNotifications,
  completionClearedBy,
  clearMatchesNotification,
  MAX_WAITING_SEEN,
  reconcileWaitingNotifications,
  resetTrackedNotifications,
  trackNotification,
  trackedNotifications,
  waitingClearedBy,
  waitingListIds,
  waitingSeenBounds,
  type NotificationClearItem,
  type NotificationMeta
} from '../src/renderer/src/state/notificationTracking'

class FakeNotification {
  onclose: ((this: Notification, ev: Event) => unknown) | null = null
  closed = 0
  closedByClose = false
  private closeListeners = new Set<() => void>()
  constructor(readonly tag = '') {}
  addEventListener(type: string, listener: () => void) {
    if (type === 'close') this.closeListeners.add(listener)
  }
  removeEventListener(type: string, listener: () => void) {
    if (type === 'close') this.closeListeners.delete(listener)
  }
  close() {
    this.closed += 1
    this.closedByClose = true
    for (const listener of [...this.closeListeners]) listener()
    this.onclose?.call(this as unknown as Notification, new Event('close'))
  }
}

const fake = (tag: string) => new FakeNotification(tag) as unknown as Notification & FakeNotification
const meta = (over: Partial<NotificationMeta> & Pick<NotificationMeta, 'tag' | 'kind'>): NotificationMeta => ({
  shownAt: 1,
  ...over
})
const clear = (over: Partial<NotificationClearItem> & Pick<NotificationClearItem, 'kind'>): NotificationClearItem => ({
  sessionIds: [],
  ...over
})

afterEach(() => resetTrackedNotifications())

describe('tracked local notifications', () => {
  it('tracks by tag and metadata and forgets one when it closes itself', () => {
    const n = fake('turn-1')
    trackNotification(n, meta({ tag: 'turn-1', kind: 'completion', sessionIds: ['live-1', 'stored-1'] }))
    expect(trackedNotifications()).toMatchObject([{ tag: 'turn-1', kind: 'completion', sessionIds: ['live-1', 'stored-1'] }])
    n.close()
    expect(trackedNotifications()).toEqual([])
  })

  it('closes only completion notifications for a chat that was read', () => {
    const completion = fake('turn-a')
    const otherChat = fake('turn-b')
    const waiting = fake('ask-r1')
    trackNotification(completion, meta({ tag: 'turn-a', kind: 'completion', sessionIds: ['live-a', 'stored-a'] }))
    trackNotification(otherChat, meta({ tag: 'turn-b', kind: 'completion', sessionIds: ['live-b', 'stored-b'] }))
    trackNotification(waiting, meta({ tag: 'ask-r1', kind: 'waiting', sessionIds: ['live-a'], requestId: 'r1' }))

    expect(closeCompletionNotificationsForSessions(['stored-a'])).toBe(1)
    expect(completion.closed).toBe(1)
    expect(otherChat.closed).toBe(0)
    expect(waiting.closed).toBe(0)
    expect(trackedNotifications().map(n => n.tag).sort()).toEqual(['ask-r1', 'turn-b'])
  })

  it('matches a completion clear by session ids, chat or room, and never a waiting or other one', () => {
    const completion: NotificationMeta = { tag: 'turn-s1', kind: 'completion', sessionIds: ['s1', 'chat-root'], shownAt: 1 }
    const waiting: NotificationMeta = { tag: 'ask-r1', kind: 'waiting', sessionIds: ['s1'], requestId: 'r1', shownAt: 1 }
    const other: NotificationMeta = { tag: 'missed-1', kind: 'other', sessionIds: ['s1'], shownAt: 1 }
    expect(completionClearedBy(completion, clear({ kind: 'completion', sessionIds: ['s1'] }))).toBe(true)
    expect(completionClearedBy(completion, clear({ kind: 'completion', chat: 'chat-root' }))).toBe(true)
    expect(completionClearedBy(completion, clear({ kind: 'completion', room: 'room-1' }))).toBe(false)
    expect(completionClearedBy(completion, clear({ kind: 'waiting', sessionIds: ['s1'] }))).toBe(false)
    expect(completionClearedBy(waiting, clear({ kind: 'completion', sessionIds: ['s1'] }))).toBe(false)
    expect(completionClearedBy(other, clear({ kind: 'completion', sessionIds: ['s1'] }))).toBe(false)
    // A room clear matches a completion notification carrying that room.
    expect(completionClearedBy({ ...completion, room: 'room-1' }, clear({ kind: 'completion', room: 'room-1' }))).toBe(true)
  })

  it('matches a waiting clear by exact request id, else by session, and never cross-kind', () => {
    const asked: NotificationMeta = { tag: 'ask-req1', kind: 'waiting', sessionIds: ['s1'], requestId: 'req1', shownAt: 1 }
    const newer: NotificationMeta = { tag: 'ask-req2', kind: 'waiting', sessionIds: ['s1'], requestId: 'req2', shownAt: 1 }
    const completion: NotificationMeta = { tag: 'turn-s1', kind: 'completion', sessionIds: ['s1'], shownAt: 1 }
    const approval = fake('ask-req1')
    const newerNotification = fake('ask-req2')
    const completionNotification = fake('turn-s1')
    trackNotification(approval, asked)
    trackNotification(newerNotification, newer)
    trackNotification(completionNotification, completion)

    expect(waitingClearedBy(asked, clear({ kind: 'waiting', requestId: 'req1', sessionIds: ['s1'] }))).toBe(true)
    expect(waitingClearedBy(newer, clear({ kind: 'waiting', requestId: 'req1', sessionIds: ['s1'] }))).toBe(false)
    expect(waitingClearedBy(completion, clear({ kind: 'waiting', sessionIds: ['s1'] }))).toBe(false)
    expect(clearMatchesNotification(asked, clear({ kind: 'waiting', requestId: 'req1' }))).toBe(true)

    // A request-id clear closes only that exact request, not a newer question in the same chat.
    expect(closeTrackedNotifications(entry => clearMatchesNotification(entry, clear({ kind: 'waiting', requestId: 'req1', sessionIds: ['s1'] })))).toBe(1)
    expect(approval.closed).toBe(1)
    expect(newerNotification.closed).toBe(0)
    expect(completionNotification.closed).toBe(0)

    // Without a request id it closes the chat's waiting notification, still never a completion.
    closeTrackedNotifications(entry => clearMatchesNotification(entry, clear({ kind: 'waiting', sessionIds: ['s1'] })))
    expect(newerNotification.closed).toBe(1)
    expect(completionNotification.closed).toBe(0)
  })

  it('reconciles waiting notifications against authoritative lists without closing on unavailable state', () => {
    const n = fake('ask-req1')
    trackNotification(n, meta({ tag: 'ask-req1', kind: 'waiting', sessionIds: ['s1'], requestId: 'req1' }))
    expect(reconcileWaitingNotifications({ requestIds: ['req1'] }, { loaded: false })).toBe(0)
    expect(reconcileWaitingNotifications({ requestIds: ['req1'] })).toBe(0)
    expect(reconcileWaitingNotifications({ requestIds: [] }, { loaded: false })).toBe(0)
    expect(n.closed).toBe(0)
    expect(reconcileWaitingNotifications({ requestIds: [] })).toBe(1)
    expect(n.closed).toBe(1)
    expect(trackedNotifications()).toEqual([])

    // An approval without a request id reconciles by its chat's session id.
    const approval = fake('ask-a')
    trackNotification(approval, meta({ tag: 'ask-a', kind: 'waiting', sessionIds: ['s2'] }))
    expect(reconcileWaitingNotifications({ sessionIds: ['s2'] })).toBe(0)
    expect(approval.closed).toBe(0)
    expect(reconcileWaitingNotifications({ sessionIds: [] })).toBe(1)
    expect(approval.closed).toBe(1)
  })

  it('lists the request and session ids of requests, presented prompts and waiting rows', () => {
    expect(
      waitingListIds({
        requests: [{ id: 'r1', sessionId: 'live1' }],
        presented: [{ prompt: { id: 'p1', sessionId: 'live2' } }, { prompt: { id: 'p2', sessionId: null } }],
        waitingRows: [{ sessionIds: ['live3', 'stored3'], decision: { requestId: 'd1' } }]
      })
    ).toEqual({
      requestIds: ['r1', 'p1', 'p2', 'd1'],
      sessionIds: ['live1', 'live2', 'live3', 'stored3']
    })
  })

  it('keeps the waiting reconciliation memory bounded to recent ids', () => {
    for (let i = 0; i < MAX_WAITING_SEEN + 20; i++) {
      trackNotification(fake(`ask-${i}`), meta({ tag: `ask-${i}`, kind: 'waiting', sessionIds: [`s${i}`], requestId: `req-${i}` }))
    }
    expect(waitingSeenBounds()).toEqual({ requests: MAX_WAITING_SEEN, sessions: MAX_WAITING_SEEN })
    const latest = trackedNotifications().at(-1)!
    expect(latest.requestId).toBe(`req-${MAX_WAITING_SEEN + 19}`)
  })

  it('scopes clears and reads to the notification’s host and profile', () => {
    const entry = meta({ tag: 'turn-s1', kind: 'completion', sessionIds: ['s1'], host: 'https://host.example', profile: 'Work' })
    const c = clear({ kind: 'completion', sessionIds: ['s1'] })
    expect(completionClearedBy(entry, c, { host: 'https://host.example/', profile: 'work' })).toBe(true)
    expect(completionClearedBy(entry, c, { host: 'https://other.example', profile: 'work' })).toBe(false)
    expect(completionClearedBy(entry, c, { host: 'https://host.example', profile: 'other' })).toBe(false)
    const waitingEntry = meta({ tag: 'ask-r1', kind: 'waiting', sessionIds: ['s1'], requestId: 'r1', host: 'https://host.example', profile: 'work' })
    expect(waitingClearedBy(waitingEntry, clear({ kind: 'waiting', requestId: 'r1' }), { host: 'https://host.example', profile: 'work' })).toBe(true)
    expect(waitingClearedBy(waitingEntry, clear({ kind: 'waiting', requestId: 'r1' }), { host: 'https://host.example', profile: 'default' })).toBe(false)

    const a = fake('a')
    const b = fake('b')
    trackNotification(a, entry)
    trackNotification(b, { ...entry, host: 'https://other.example' })
    expect(closeCompletionNotificationsForSessions(['s1'], { host: 'https://host.example', profile: 'work' })).toBe(1)
    expect(a.closed).toBe(1)
    expect(b.closed).toBe(0)
  })

  it('reset forgets all tracked notifications', () => {
    trackNotification(fake('a'), meta({ tag: 'a', kind: 'completion' }))
    expect(trackedNotifications()).toHaveLength(1)
    resetTrackedNotifications()
    expect(trackedNotifications()).toEqual([])
  })
})
