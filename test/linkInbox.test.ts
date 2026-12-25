import type { IpcMainInvokeEvent } from 'electron'
import { describe, expect, it } from 'vitest'
import { LinkInbox } from '../src/main/linkInbox'
import { pendingInbox } from '../src/preload/listenPending'
import { IPC } from '../src/shared/ipc'
import { linkUrl, linkUrlFromArgs } from '../src/shared/linkUrls'

const guest = 'conduit://guest#synthetic'
const link = 'conduit://link/synthetic'
const chat = 'conduit://new?text=synthetic&send=1'
const notice = { owner: 'example', ownerName: null, bots: ['test'] }

function setup() {
  const inbox = new LinkInbox()
  const handlers = new Map<string, (event: IpcMainInvokeEvent) => unknown>()
  const main = {} as IpcMainInvokeEvent
  const dashboard = {} as IpcMainInvokeEvent
  const notices = [notice]
  inbox.register({ handle: (channel, listener) => handlers.set(channel, listener) }, event => event === main, () => notices.splice(0))
  const take = (event: IpcMainInvokeEvent, channel: string) => handlers.get(channel)!(event)
  return { inbox, main, dashboard, take, notices }
}

describe('OS links and guest notices belong to the main window', () => {
  it.each(['main', 'dashboard'])('cold launch with %s mounting first', first => {
    const { inbox, main, dashboard, take } = setup()
    inbox.enqueue(linkUrlFromArgs(['Conduit', guest])!)
    inbox.enqueue(linkUrl(link)!)
    inbox.enqueue(linkUrl(chat)!)
    for (const event of first === 'main' ? [main, dashboard] : [dashboard, main]) {
      expect(take(event, IPC.guestTakeInvite)).toEqual(event === main ? [guest] : [])
      expect(take(event, IPC.takeLinkUrl)).toEqual(event === main ? [link, chat] : [])
      expect(take(event, IPC.guestTakeRevoked)).toEqual(event === main ? [notice] : [])
    }
    for (const channel of [IPC.guestTakeInvite, IPC.takeLinkUrl, IPC.guestTakeRevoked]) {
      expect(take(main, channel)).toEqual([])
    }
  })

  it('takes queued and live revocations once even when the wake overlaps mount', async () => {
    const { main, dashboard, take, notices } = setup()
    const received: unknown[] = []
    let wake = () => {}
    const stop = pendingInbox<unknown>(async () => take(main, IPC.guestTakeRevoked) as unknown[])(listener => {
      wake = listener
      return () => {}
    }, item => received.push(item))
    const next = { ...notice, owner: 'next' }
    notices.push(next)
    expect(take(dashboard, IPC.guestTakeRevoked)).toEqual([])
    wake()
    wake()
    await Promise.resolve()
    expect(received).toEqual([notice, next])
    stop()
  })

  it.each([
    [guest, IPC.guestInvite, IPC.guestTakeInvite],
    [link, IPC.linkUrl, IPC.takeLinkUrl],
    [chat, IPC.linkUrl, IPC.takeLinkUrl]
  ])('delivers %s once per opening across missed, overlapping and warm wakes', async (url, signal, channel) => {
    const { inbox, main, dashboard, take } = setup()
    const received: string[] = []
    let wake: (() => void) | undefined
    const open = () => {
      expect(inbox.enqueue(url)).toBe(signal)
      expect(take(dashboard, channel)).toEqual([])
      wake?.()
    }
    open() // loaded, not subscribed yet
    const stop = pendingInbox<string>(async () => {
      expect(wake).toBeDefined()
      return take(main, channel) as string[]
    })(listener => {
      wake = listener
      return () => { wake = undefined }
    }, item => received.push(item))
    wake?.() // delayed wake for the item already taken on mount
    await Promise.resolve()
    expect(received).toEqual([url])
    open()
    open()
    await Promise.resolve()
    expect(received).toEqual([url, url, url])
    stop()
    open()
    expect(take(main, channel)).toEqual([url])
  })
})

describe('a link taken while its Shell unmounts', () => {
  /** A take whose answers the test releases one by one (a slow IPC reply held across a remount). */
  const slowTake = () => {
    const answers: ((items: string[]) => void)[] = []
    return {
      take: () => new Promise<string[]>(resolve => answers.push(resolve)),
      answer: (i: number, items: string[]) => answers[i](items)
    }
  }

  it('holds the answer for the next Shell of the same host, once, and never calls the stale receiver', async () => {
    const { take, answer } = slowTake()
    const links = pendingInbox<string>(take)
    const stale: string[] = []
    let wake: (() => void) | undefined
    const stop = links(w => {
      wake = w
      return () => { wake = undefined }
    }, item => stale.push(item), 'host-a')
    stop() // Lock or Edit Connection: the Shell unmounts while its mount take is still in flight
    expect(wake).toBeUndefined()
    answer(0, [chat])
    await Promise.resolve()
    expect(stale).toEqual([])
    // the same host mounts again: the held link is delivered once, before its own take answers
    const restored: string[] = []
    const stop2 = links(() => () => {}, item => restored.push(item), 'host-a')
    expect(restored).toEqual([chat])
    answer(1, [])
    await Promise.resolve()
    expect(restored).toEqual([chat])
    expect(stale).toEqual([])
    stop2()
  })

  it('does not hand a held link to another host, and gives it to its own host when that one returns', async () => {
    const { take, answer } = slowTake()
    const links = pendingInbox<string>(take)
    const stale: string[] = []
    const stop = links(() => () => {}, item => stale.push(item), 'host-a')
    stop() // host switch while the take is in flight
    // host-b mounts before host-a's take answers: the private text taken for host-a is not replayed into it
    const other: string[] = []
    const stopB = links(() => () => {}, item => other.push(item), 'host-b')
    answer(0, [chat])
    answer(1, [])
    await Promise.resolve()
    expect(other).toEqual([])
    stopB()
    expect(stale).toEqual([])
    // host-a comes back: the held link is delivered there once
    const back: string[] = []
    const stopA = links(() => () => {}, item => back.push(item), 'host-a')
    expect(back).toEqual([chat])
    answer(2, [])
    await Promise.resolve()
    expect(back).toEqual([chat])
    expect(other).toEqual([])
    stopA()
  })

  it('keeps the rest of a held batch when a receiver throws on one item', async () => {
    const { take, answer } = slowTake()
    const links = pendingInbox<string>(take)
    const stop = links(() => () => {}, () => {}, 'host-a')
    stop()
    answer(0, [link, chat])
    await Promise.resolve()
    const seen: string[] = []
    const stop2 = links(() => () => {}, item => {
      if (item === link) throw new Error('bad link')
      seen.push(item)
    }, 'host-a')
    expect(seen).toEqual([chat])
    answer(1, [])
    await Promise.resolve()
    stop2()
  })

  it('forgets a held link whose host is gone (removed, or saved at another address)', async () => {
    const { take, answer } = slowTake()
    const links = pendingInbox<string>(take)
    const stop = links(() => () => {}, () => {}, 'host-a')
    stop()
    answer(0, [chat])
    await Promise.resolve()
    // the host list no longer has host-a: its old scope can never mount again
    links.prune(scope => scope === 'host-b')
    const back: string[] = []
    const stopA = links(() => () => {}, item => back.push(item), 'host-a')
    expect(back).toEqual([])
    answer(1, [])
    await Promise.resolve()
    expect(back).toEqual([])
    stopA()
  })

  it('does not hold a take that answers after its host was already gone', async () => {
    const { take, answer } = slowTake()
    const links = pendingInbox<string>(take)
    const stop = links(() => () => {}, () => {}, 'host-a')
    stop()
    // the host is removed while its take is still in flight
    links.prune(scope => scope === 'host-b')
    answer(0, [chat])
    await Promise.resolve()
    // the old scope never mounts again; if a host comes back at that address later it does not get the stale link
    const later: string[] = []
    const stopLater = links(() => () => {}, item => later.push(item), 'host-a')
    expect(later).toEqual([])
    answer(1, [])
    await Promise.resolve()
    expect(later).toEqual([])
    stopLater()
  })
})
