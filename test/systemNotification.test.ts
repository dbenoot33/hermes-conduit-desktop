import { afterEach, describe, expect, it, vi } from 'vitest'
import { resetTrackedNotifications, trackedNotifications, trackNotification } from '../src/renderer/src/state/notificationTracking'
import { SystemNotification } from '../src/renderer/src/state/systemNotification'
import type { PageNotice, PageNoticeEvent } from '../src/shared/ipc'

function stub(permission: NotificationPermission = 'granted') {
  const shown: PageNotice[] = []
  const closed: string[] = []
  let hear: (event: PageNoticeEvent) => void = () => undefined
  const onEvent = vi.fn((listener: typeof hear) => {
    hear = listener
    return () => undefined
  })
  vi.stubGlobal('Notification', { permission })
  vi.stubGlobal('window', { conduit: { notice: { show: (n: PageNotice) => shown.push(n), close: (id: string) => closed.push(id), onEvent } } })
  return { shown, closed, onEvent, does: (what: PageNoticeEvent['what'], i = 0) => hear({ id: shown[i]!.id, what }) }
}

describe('a notification the main process shows for the page', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    resetTrackedNotifications()
  })

  it('runs its click once and is forgotten with it', () => {
    const { shown, onEvent, does } = stub()
    const chat = { storedId: 's-1', profile: 'herta' }
    const n = new SystemNotification('Herta', { body: 'Done.', tag: 'turn-1', silent: true }, chat)
    new SystemNotification('Raiden', { tag: 'turn-2' })
    trackNotification(n, { tag: 'turn-1', kind: 'completion', shownAt: 1 })
    n.onclick = vi.fn()
    expect(shown[0]).toEqual({ id: expect.any(String), tag: 'turn-1', title: 'Herta', body: 'Done.', silent: true, chat })
    expect(shown[1]).toEqual({ id: expect.any(String), tag: 'turn-2', title: 'Raiden', body: '', silent: false })
    expect(onEvent).toHaveBeenCalledTimes(1)
    does('click')
    does('click')
    expect(n.onclick).toHaveBeenCalledTimes(1)
    expect(trackedNotifications()).toEqual([])
  })

  it('stays tracked until it goes, so reading its chat takes it down', () => {
    const { shown, closed, does } = stub()
    const n = new SystemNotification('Herta', { tag: 'turn-1' })
    trackNotification(n, { tag: 'turn-1', kind: 'completion', shownAt: 1 })
    expect(trackedNotifications()).toHaveLength(1)
    n.close()
    n.close()
    expect(closed).toEqual([shown[0]!.id])
    expect(trackedNotifications()).toEqual([])
    const other = new SystemNotification('Raiden', { tag: 'turn-2' })
    trackNotification(other, { tag: 'turn-2', kind: 'completion', shownAt: 1 })
    does('close', 1)
    expect(trackedNotifications()).toEqual([])
  })

  it('shows nothing the system refuses', () => {
    const { shown } = stub('denied')
    new SystemNotification('Herta', { tag: 'turn-1' }).close()
    expect(shown).toEqual([])
  })
})
