/**
 * The notifications Conduit's pages show (replies, questions, missed calls, invites), made here rather than by the
 * page. Windows puts a toast away into Notification Center after a few seconds and reports it as closed; Chromium
 * then drops the page's own notification, so a click on it there did nothing. Electron's still hears that click.
 *
 * A click goes back to the page that showed it, which opens its chat. A page that has gone since (its window closed,
 * or it reloaded) can't, so the main window opens the chat the notification names, or only comes forward.
 */
import type { OpenChatRequest, PageNotice, PageNoticeEvent } from '../shared/ipc'

/** The part of Electron's Notification this needs. */
export interface SystemPageNotice {
  on(event: 'click' | 'close' | 'failed', listener: () => void): unknown
  show(): void
  close(): void
}

export interface PageNoticeOptions {
  title: string
  body: string
  silent: boolean
}

interface Shown {
  id: string
  owner: number
  made: SystemPageNotice
  chat?: OpenChatRequest
  /** The page that showed it; null once that page is gone. */
  tell: ((event: PageNoticeEvent) => void) | null
}

/** The most kept to hear a click: on Windows nothing says one has left Notification Center. The oldest go first. */
export const MAX_PAGE_NOTICES = 200

const line = (value: unknown, max: number) => (typeof value === 'string' ? value.slice(0, max) : '')

/** The chat a page's notification opens: its ids and names alone, never words for the message box. */
function chatFrom(raw: unknown): OpenChatRequest | undefined {
  const r = (raw ?? {}) as Record<string, unknown>
  const storedId = line(r.storedId, 512)
  if (!storedId) return undefined
  return {
    storedId,
    ...(line(r.profile, 200) ? { profile: line(r.profile, 200) } : {}),
    ...(line(r.title, 200) ? { title: line(r.title, 200) } : {}),
    ...(line(r.host, 2000) ? { host: line(r.host, 2000) } : {}),
    ...(r.botChat === true ? { botChat: true } : {})
  }
}

/** A page's ask, read as text and cut to a notification's size: nothing else of it is used. */
export function pageNoticeFrom(raw: unknown): PageNotice | null {
  const r = (raw ?? {}) as Record<string, unknown>
  const notice = { id: line(r.id, 200), tag: line(r.tag, 600), title: line(r.title, 400), body: line(r.body, 2000), silent: r.silent === true }
  if (!notice.id || !notice.title) return null
  const chat = chatFrom(r.chat)
  return chat ? { ...notice, chat } : notice
}

export class PageNotices {
  /** Oldest first, by its tag (one per chat and kind, whichever window shows it), else by its id. */
  private readonly shown = new Map<string, Shown>()

  constructor(
    private readonly make: (options: PageNoticeOptions) => SystemPageNotice | null,
    /** A click on one whose page has gone. */
    private readonly openAlone: (chat: OpenChatRequest | undefined) => void,
    private readonly platform: string = process.platform
  ) {}

  /** Shows one, in place of an earlier one with its tag. */
  show(notice: PageNotice, owner: number, tell: (event: PageNoticeEvent) => void): boolean {
    const key = notice.tag || notice.id
    this.takeDown(key)
    const made = this.make({ title: notice.title, body: notice.body, silent: notice.silent })
    if (!made) return false
    const entry: Shown = { id: notice.id, owner, made, tell, ...(notice.chat ? { chat: notice.chat } : {}) }
    this.shown.set(key, entry)
    /** Forgets it, unless a newer one took its place: true for the one still shown. */
    const drop = () => this.shown.get(key) === entry && this.shown.delete(key)
    made.on('click', () => {
      if (!drop()) return
      if (entry.tell) entry.tell({ id: entry.id, what: 'click' })
      else this.openAlone(entry.chat)
    })
    made.on('close', () => {
      // Windows says this as the toast leaves the screen, and it can still be clicked in Notification Center.
      if (this.platform !== 'win32' && drop()) entry.tell?.({ id: entry.id, what: 'close' })
    })
    made.on('failed', () => {
      if (drop()) entry.tell?.({ id: entry.id, what: 'close' })
    })
    made.show()
    if (this.shown.size > MAX_PAGE_NOTICES) this.takeDown(this.shown.keys().next().value!)
    return true
  }

  /** The page takes its own down: its chat was read, or its question answered. */
  close(id: string, owner: number): void {
    for (const [key, entry] of this.shown) if (entry.id === id && entry.owner === owner) return this.takeDown(key)
  }

  /** The page closed or reloaded: what it showed stays, and a click opens its chat in the main window. */
  leave(owner: number): void {
    for (const entry of this.shown.values()) if (entry.owner === owner) entry.tell = null
  }

  private takeDown(key: string): void {
    const entry = this.shown.get(key)
    if (!entry) return
    this.shown.delete(key)
    entry.tell?.({ id: entry.id, what: 'close' })
    entry.made.close()
  }
}
