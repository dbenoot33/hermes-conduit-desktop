/**
 * A notification this page shows, made by the main process (main/pageNotice.ts): the page's own, from
 * `new Notification`, is dropped by Chromium once Windows puts its toast away into Notification Center, and a click on
 * it there then does nothing. This one has the parts of the web one Conduit uses.
 */
import type { OpenChatRequest, PageNoticeEvent } from '../../../shared/ipc'

/** What the notification registry (notificationTracking.ts) needs of one, the web's or this page's. */
export interface ShownNotification {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the web's own handler types its `this`
  onclose: ((this: any, event: Event) => unknown) | null
  addEventListener?(type: 'close', listener: () => void): void
  close(): void
}

/** Kept until clicked or gone, so a click always finds its handler. */
const shown = new Map<string, SystemNotification>()
const listening = new WeakSet<object>()

function hear(event: PageNoticeEvent): void {
  const notification = shown.get(event.id)
  if (!notification) return
  shown.delete(event.id)
  if (event.what === 'click') notification.onclick?.()
  // Clicked or not, it's gone from the screen and from Notification Center.
  notification.gone()
}

export class SystemNotification extends EventTarget implements ShownNotification {
  onclick: (() => unknown) | null = null
  onclose: ((event: Event) => unknown) | null = null
  private readonly id = crypto.randomUUID()

  /** `chat`: what a click opens when this page is no longer there to hear it. */
  constructor(title: string, options: NotificationOptions, chat?: OpenChatRequest | null) {
    super()
    // Refused by the system or the user, as the web's own would be: nothing shows.
    if (Notification.permission !== 'granted') return
    const notice = window.conduit.notice
    if (!listening.has(notice)) {
      listening.add(notice)
      notice.onEvent(hear)
    }
    shown.set(this.id, this)
    notice.show({ id: this.id, tag: options.tag ?? '', title, body: options.body ?? '', silent: options.silent === true, ...(chat ? { chat } : {}) })
  }

  close(): void {
    if (!shown.delete(this.id)) return
    window.conduit.notice.close(this.id)
    this.gone()
  }

  gone(): void {
    const event = new Event('close')
    this.dispatchEvent(event)
    this.onclose?.(event)
  }
}
