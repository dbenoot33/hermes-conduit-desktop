/**
 * Every owner this computer is a guest of: one GuestSession each, started when
 * the app is ready, paused while the computer sleeps. The IPC handlers in
 * index.ts call it; it never imports Electron, so the tests drive it whole.
 * The renderer gets owners, bots, chats, pages and turn snapshots, never keys.
 */
import type { GuestFileOutcome, GuestOutcome, GuestOwner, GuestRevokedNotice, GuestSendProgress, GuestStagedRow, GuestTurnEvent, GuestTurnRow, GuestInvitePreview } from '../shared/guestTypes'
import { isOwnerInbox, type GuestFileRow } from '../shared/guestFiles'
import { GuestUploads } from './guestUploads'
import { GuestDownloads } from './guestDownloads'
import { isJoined, type GuestAccess, type GuestAccessStore } from './guestAccess'
import { inviteExpired, parseGuestInvite, type GuestBot } from './guestInvite'
import { finishJoin, GuestJoinError, joinAsGuest, randomId, realClock, type JoinClock } from './guestJoin'
import type { GuestMailboxing } from './guestMailbox'
import { GuestRequestError, GuestSession, type GuestChatRow, type GuestPage } from './guestSession'

export interface GuestServiceOptions {
  store: GuestAccessStore
  mailboxFor: (url: string) => GuestMailboxing
  deviceName: () => string
  onTurn: (event: GuestTurnEvent) => void
  onRevoked: (notice: GuestRevokedNotice) => void
  /** The owners changed: joined, left or revoked. */
  onOwners: () => void
  /** A send's files are being stored: how many chunks of the total have gone. */
  onSendProgress?: (owner: string, progress: GuestSendProgress) => void
  clock?: JoinClock
  requestWait?: number
  /** Where staged uploads and fetched files live (under the app's data folder); each owner has a folder in each. */
  uploadsRoot?: string
  filesRoot?: string
  /** A fetched file's address for the page (viewFiles.viewGuestFile). */
  fileUrl?: (path: string, name: string) => string
}

const ownerOf = (access: GuestAccess): GuestOwner => ({
  inbox: access.ownerInbox, ownerName: access.ownerName, guestName: access.guestName, guestId: access.guestId, bots: access.bots,
  joined: isJoined(access), features: access.features ?? [], notify: access.notify !== false,
})

/** A thrown refusal as the renderer reads it: its code, never a stack. */
export function codeOf(error: unknown): string {
  if (error instanceof GuestRequestError || error instanceof GuestJoinError) return error.code
  return 'unavailable'
}

export class GuestService {
  private readonly sessions = new Map<string, GuestSession>()
  private readonly joining = new Set<string>()
  /** Revoked notices no window has taken yet (a revoke read while every window was closed). */
  private notices: GuestRevokedNotice[] = []
  private readonly clock: JoinClock
  private readonly uploadsFor = new Map<string, GuestUploads>()
  private readonly downloadsFor = new Map<string, GuestDownloads>()
  /** Sends storing files, by owner then send id: cancelling one stops its next chunk. */
  private readonly sends = new Map<string, Map<string, { cancelled: boolean }>>()

  constructor(private readonly options: GuestServiceOptions) {
    this.clock = options.clock ?? realClock
  }

  /** An owner the renderer names: only an owner inbox ever names a folder. */
  private checked(owner: string): string {
    if (!isOwnerInbox(owner)) throw new GuestRequestError('revoked')
    return owner
  }

  private uploads(owner: string): GuestUploads {
    if (!this.options.uploadsRoot) throw new GuestRequestError('unavailable')
    this.checked(owner)
    let uploads = this.uploadsFor.get(owner)
    if (!uploads) this.uploadsFor.set(owner, (uploads = new GuestUploads(this.options.uploadsRoot, owner)))
    return uploads
  }

  private downloads(owner: string): GuestDownloads {
    if (!this.options.filesRoot) throw new GuestRequestError('unavailable')
    this.checked(owner)
    let downloads = this.downloadsFor.get(owner)
    if (!downloads) this.downloadsFor.set(owner, (downloads = new GuestDownloads(this.options.filesRoot, owner)))
    return downloads
  }

  /** Leave or revoke: this owner's files go too. */
  private wipe(owner: string): void {
    try {
      if (this.options.uploadsRoot) this.uploads(owner).wipe()
      if (this.options.filesRoot) this.downloads(owner).wipe()
    } catch { /* best effort */ }
    this.uploadsFor.delete(owner)
    this.downloadsFor.delete(owner)
  }

  /** At launch: a session per joined owner, and a join cut short by a quit finished. */
  start(): void {
    for (const access of this.options.store.list()) {
      if (this.options.uploadsRoot) {
        try { this.uploads(access.ownerInbox).sweep() } catch { /* swept next time */ }
      }
      if (isJoined(access)) this.startSession(access)
      else if (access.pendingJoin) void this.finish(access).catch(() => undefined)
    }
  }

  stopAll(): void {
    for (const session of this.sessions.values()) session.stop()
    this.sessions.clear()
  }

  pause(): void {
    for (const session of this.sessions.values()) session.pause()
  }

  resume(): void {
    for (const session of this.sessions.values()) session.resume()
  }

  get available(): boolean {
    return this.options.store.available
  }

  /** The explicit recovery for an unreadable saved file (join screen): true when it cleared. */
  resetUnreadable(): boolean {
    return this.options.store.resetUnreadable()
  }

  /** Every owner, a join still finishing too (its row shows "Finishing your join…"). */
  owners(): GuestOwner[] {
    return this.options.store.list().map(ownerOf)
  }

  /** What the join card shows for pasted or opened text: null when it holds no invite. */
  readInvite(text: string): GuestInvitePreview | null {
    const invite = parseGuestInvite(text)
    if (!invite) return null
    const existing = this.options.store.access(invite.inbox)
    return {
      ownerName: invite.owner, bots: invite.bots, expired: inviteExpired(invite, this.clock.now()),
      alreadyJoined: !!existing && isJoined(existing),
    }
  }

  async join(text: string): Promise<GuestOwner> {
    const invite = parseGuestInvite(text)
    if (!invite) throw new GuestJoinError('unknown')
    if (this.joining.has(invite.inbox)) throw new GuestJoinError('joining')
    this.joining.add(invite.inbox)
    try {
      const access = await joinAsGuest(invite, this.options.deviceName(), this.options.store, this.options.mailboxFor(invite.mailbox), this.clock)
      this.startSession(access)
      this.options.onOwners()
      return ownerOf(access)
    } finally {
      this.joining.delete(invite.inbox)
    }
  }

  private async finish(saved: GuestAccess): Promise<void> {
    if (this.joining.has(saved.ownerInbox)) return
    this.joining.add(saved.ownerInbox)
    try {
      const access = await finishJoin(saved, this.options.store, this.options.mailboxFor(saved.mailbox), this.clock)
      if (isJoined(access)) {
        this.startSession(access)
        this.options.onOwners()
      }
    } finally {
      this.joining.delete(saved.ownerInbox)
    }
  }

  private startSession(access: GuestAccess): void {
    this.sessions.get(access.ownerInbox)?.stop()
    const session = new GuestSession(access, this.options.store, this.options.mailboxFor(access.mailbox), {
      now: () => this.clock.now(),
      requestWait: this.options.requestWait,
      onTurn: (owner, snapshot, meta) => this.options.onTurn({ owner, ...meta, snapshot }),
      onRevoked: (revoked) => this.revoked(revoked),
    })
    this.sessions.set(access.ownerInbox, session)
    session.start()
  }

  private revoked(access: GuestAccess): void {
    this.sessions.get(access.ownerInbox)?.stop()
    this.sessions.delete(access.ownerInbox)
    this.wipe(access.ownerInbox)
    const notice = { owner: access.ownerInbox, ownerName: access.ownerName, bots: access.bots.map((b) => b.name) }
    this.notices.push(notice)
    this.options.onRevoked(notice)
    this.options.onOwners()
  }

  /** The revoked notices waiting for a window; taken once. */
  takeRevoked(): GuestRevokedNotice[] {
    const taken = this.notices
    this.notices = []
    return taken
  }

  private session(owner: string): GuestSession {
    const session = this.sessions.get(owner)
    if (!session || session.revoked) throw new GuestRequestError('revoked')
    return session
  }

  /** Every turn this computer is still placing for an owner, for a window that opens late. */
  turns(owner: string): GuestTurnRow[] {
    return this.sessions.get(owner)?.turnRows() ?? []
  }

  /** The guest session is the only authority. A missing vault never selects a dashboard. */
  async classicGrant(owner: string, bot: string) {
    return this.session(owner).classicGrant(bot)
  }

  async classicSend(owner: string, chat: string, bot: string, text: string, marker: string) {
    if (typeof marker !== 'string' || !/^[0-9a-f]{64}$/.test(marker)) throw new GuestRequestError('unavailable')
    return this.session(owner).send(chat, bot, text, null, [], null, marker)
  }

  /** The owner's current bots, kept; every window's list is read again when they changed. */
  async bots(owner: string): Promise<GuestBot[]> {
    const session = this.session(owner)
    if (await session.refreshBots()) this.options.onOwners()
    return session.access.bots
  }

  chats(owner: string, bot: string): Promise<GuestChatRow[]> {
    return this.session(owner).chats(bot)
  }

  async page(owner: string, chat: string, before?: number): Promise<GuestPage> {
    const session = this.session(owner)
    return session.page(chat, before)
  }

  /**
   * Sends a message and its files: each staged upload is stored with the owner first (resuming
   * from what it holds), and the send goes only once all are; then the staged copies go.
   */
  async send(owner: string, chat: string, bot: string | null, text: string, retryOf: string | null = null,
    uploads: string[] = [], voice: { upload: string; words?: string } | null = null, givenSendId: string | null = null) {
    const session = this.session(owner)
    if (!uploads.length && !voice) return session.send(chat, bot, text, retryOf)
    const store = this.uploads(owner)
    const sendId = givenSendId || randomId(16)
    const token = { cancelled: false }
    const running = this.sends.get(owner) ?? new Map<string, { cancelled: boolean }>()
    running.set(sendId, token)
    this.sends.set(owner, running)
    try {
      const all = [...uploads, ...(voice ? [voice.upload] : [])]
      const refs = await store.store(session, all, {
        onProgress: (done, total, name) => {
          if (!token.cancelled) this.options.onSendProgress?.(owner, { sendId, done, total, name })
        },
        cancelled: () => token.cancelled,
      })
      const files = refs.slice(0, uploads.length)
      const voiced = voice ? refs[uploads.length] ?? null : null
      if (token.cancelled) throw new GuestRequestError('cancelled')
      const sent = await session.send(chat, bot, text, retryOf, files,
        voiced ? { ...voiced, ...(voice?.words ? { words: voice.words } : {}) } : null)
      store.finished(all)
      return sent
    } finally {
      running.delete(sendId)
      if (!running.size) this.sends.delete(owner)
    }
  }

  /** The person cancelled one send still storing its files: it stops at the next chunk. */
  cancelSend(owner: string, sendId: string): void {
    const token = this.sends.get(owner)?.get(sendId)
    if (token) token.cancelled = true
  }

  stage(owner: string, name: string, mime: string, base64: string): GuestStagedRow {
    this.session(owner)
    if (base64.length > 4 * Math.ceil((16 * 1024 * 1024) / 3) + 4) throw new GuestRequestError('too_large')
    return this.uploads(owner).stage(name, Buffer.from(base64, 'base64'), mime)
  }

  unstage(owner: string, upload: string): void {
    this.uploads(owner).remove(upload)
  }

  /** A path a file was fetched to, or why not. */
  async fetchFile(owner: string, file: GuestFileRow): Promise<{ kind: 'ready'; path: string } | { kind: 'unavailable' } | { kind: 'failed' }> {
    const downloads = this.downloads(owner)
    const kept = downloads.kept(file)
    if (kept) return { kind: 'ready', path: kept }
    return downloads.fetch(this.session(owner), file)
  }

  async file(owner: string, file: GuestFileRow): Promise<GuestFileOutcome> {
    const fetched = await this.fetchFile(owner, file)
    if (fetched.kind !== 'ready') return fetched
    return { kind: 'ready', url: this.options.fileUrl?.(fetched.path, file.name) ?? fetched.path }
  }

  /** A bot's picture's address, fetched once per revision; null without one (the starter face). */
  async avatar(owner: string, bot: string): Promise<string | null> {
    const session = this.session(owner)
    const avatar = session.access.bots.find((b) => b.id === bot)?.avatar
    if (!avatar) return null
    const fetched = await this.downloads(owner).fetchAvatar(session, bot, avatar)
    return fetched.kind === 'ready' ? (this.options.fileUrl?.(fetched.path, 'avatar.png') ?? fetched.path) : null
  }

  /** Settings > Notifications for one owner. */
  setNotify(owner: string, on: boolean): void {
    const access = this.options.store.access(owner)
    if (!access) return
    const session = this.sessions.get(owner)
    if (session) {
      session.access.notify = on
      this.options.store.save(session.access)
    } else this.options.store.save({ ...access, notify: on })
    this.options.onOwners()
  }

  stopTurn(owner: string, turn: string) {
    return this.session(owner).stopTurn(turn)
  }

  answer(owner: string, turn: string, prompt: string, choice: string) {
    return this.session(owner).answer(turn, prompt, choice)
  }

  sync(owner: string, turn: string, after: number): void {
    this.session(owner).sync(turn, after)
  }

  async leave(owner: string): Promise<void> {
    this.checked(owner)
    const session = this.sessions.get(owner)
    try {
      if (session) {
        this.sessions.delete(owner)
        await session.leave()
      } else if (!this.options.store.remove(owner)) throw new GuestRequestError('storage_unavailable')
      this.wipe(owner)
    } finally {
      this.options.onOwners()
    }
  }
}

/** Runs a call and gives the renderer its outcome: the value, or the refusal's code. */
export async function outcome<T>(run: () => T | Promise<T>): Promise<GuestOutcome<T>> {
  try {
    return { ok: true, value: await run() }
  } catch (error) {
    return { ok: false, code: codeOf(error) }
  }
}
