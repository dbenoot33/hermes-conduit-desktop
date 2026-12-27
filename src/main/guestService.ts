/**
 * Every owner this computer is a guest of: one GuestSession each, started when
 * the app is ready, paused while the computer sleeps. The IPC handlers in
 * index.ts call it; it never imports Electron, so the tests drive it whole.
 * The renderer gets owners, bots, chats, pages and turn snapshots, never keys.
 */
import type { GuestReminderAction, GuestReminderCard, GuestRemindersData } from '../shared/guestReminders'
import type { GuestFileOutcome, GuestInvitePreview, GuestLiveOver, GuestOutcome, GuestOwner, GuestRevokedNotice, GuestSendProgress, GuestStagePlace, GuestStagedRow, GuestTurnEvent, GuestTurnRow } from '../shared/guestTypes'
import { isOwnerInbox, type GuestFileRow } from '../shared/guestFiles'
import { GuestUploads, draftKey, type UploadDraft } from './guestUploads'
import { GuestDownloads } from './guestDownloads'
import { isJoined, type GuestAccess, type GuestAccessStore } from './guestAccess'
import { inviteExpired, parseGuestInvite, type GuestBot } from './guestInvite'
import { finishJoin, GuestJoinError, joinAsGuest, randomId, realClock, type JoinClock } from './guestJoin'
import type { GuestMailboxing } from './guestMailbox'
import { GuestRequestError, GuestSession, type GuestChatRow, type GuestPage } from './guestSession'

/** A Live call's id, as the page made it (guestLive.ts). */
const CALL_ID = /^[A-Za-z0-9_-]{8,64}$/

export interface GuestServiceOptions {
  store: GuestAccessStore
  mailboxFor: (url: string) => GuestMailboxing
  deviceName: () => string
  onTurn: (event: GuestTurnEvent) => void
  onRevoked: (notice: GuestRevokedNotice) => void
  /** The owner's Hermes ended a Live call. */
  onLiveOver?: (over: GuestLiveOver) => void
  /** The owners changed: joined, left or revoked. */
  onOwners: () => void
  /** A send's files are being stored: how many chunks of the total have gone. */
  onSendProgress?: (owner: string, progress: GuestSendProgress) => void
  /** A new `guest.reminder` arrived for an owner (not a redelivery already seen). */
  onReminder?: (owner: string, reminder: GuestReminderCard, ring: number | null) => void
  onRingOver?: (owner: string, id: string, outcome: string) => void
  /** The files waiting on an owner's drafts changed: every window reads its chat's again. */
  onStaged?: (owner: string) => void
  clock?: JoinClock
  requestWait?: number
  /** The device's current IANA zone, read at each request (tests pass a fixed one). */
  zone?: () => string
  /** Where staged uploads and fetched files live (under the app's data folder); each owner has a folder in each. */
  uploadsRoot?: string
  filesRoot?: string
  /** A fetched file's address for the page (viewFiles.viewGuestFile). */
  fileUrl?: (path: string, name: string) => string
}

const ownerOf = (access: GuestAccess): GuestOwner => ({
  inbox: access.ownerInbox, ownerName: access.ownerName, guestName: access.guestName, guestId: access.guestId,
  bots: access.bots.map((b) => (access.botShares?.[b.id] ? { ...b, share: access.botShares[b.id] } : b)),
  joined: isJoined(access), features: access.features ?? [], notify: access.notify !== false,
  reminders: access.reminders ?? [],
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
  private readonly sends = new Map<string, Map<string, { cancelled: boolean; uploads: string[] }>>()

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
        // A quit after a send named its files and before their copies went: a turn is saved only once
        // the owner holds its files, so they're that message's, and never wait on a draft again.
        try {
          this.uploads(access.ownerInbox).finished(access.openTurns.flatMap((open) => [
            ...(open.files ?? []).map((file) => file.upload), ...(open.voice ? [open.voice.upload] : [])]))
        } catch { /* left off the draft while the turn is on its way, all the same */ }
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
      zone: this.options.zone,
      onTurn: (owner, snapshot, meta) => this.options.onTurn({ owner, ...meta, snapshot }),
      onReminder: (owner, reminder, ring) => {
        this.options.onReminder?.(owner, reminder, ring)
        this.options.onOwners()
      },
      onRingOver: (owner, id, outcome) => {
        this.options.onRingOver?.(owner, id, outcome)
        if (outcome === 'withdrawn') this.options.onOwners()
      },
      onRevoked: (revoked) => this.revoked(revoked),
      onLiveOver: (owner, call, reason) => this.options.onLiveOver?.({ owner, call, reason }),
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

  async liveStart(owner: string, call: string, bot: string, marker: string, offer: string) {
    if (typeof marker !== 'string' || !/^[0-9a-f]{64}$/.test(marker) || !CALL_ID.test(call) || typeof offer !== 'string' || offer.length > 64 * 1024) {
      throw new GuestRequestError('unavailable')
    }
    return this.session(owner).liveStart(call, bot, marker, offer)
  }

  async liveOn(owner: string, call: string) {
    return this.session(owner).liveOn(String(call))
  }

  async liveEnd(owner: string, call: string) {
    return this.session(owner).liveEnd(String(call))
  }

  async liveSend(owner: string, chat: string, bot: string, text: string, marker: string, call: string, delegation: string) {
    if (typeof marker !== 'string' || !/^[0-9a-f]{64}$/.test(marker) || !CALL_ID.test(call) || typeof delegation !== 'string' || !delegation) {
      throw new GuestRequestError('unavailable')
    }
    return this.session(owner).send(chat, bot, text, null, [], null, marker, { call, delegation })
  }

  /** The owner's current bots, kept; every window's list is read again when they changed. */
  async bots(owner: string): Promise<GuestBot[]> {
    const session = this.session(owner)
    if (await session.refreshBots()) {
      if (this.options.uploadsRoot) {
        try { this.uploads(owner).dropBots(new Set(session.access.bots.map((b) => b.id))) } catch { /* swept later */ }
        this.options.onStaged?.(owner)
      }
      this.options.onOwners()
    }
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
    const all = [...uploads, ...(voice ? [voice.upload] : [])]
    const token = { cancelled: false, uploads: all }
    const running = this.sends.get(owner) ?? new Map<string, { cancelled: boolean; uploads: string[] }>()
    // Another window is sending one of these: the same file never goes in two messages.
    if ([...running.values()].some((send) => send.uploads.some((upload) => all.includes(upload)))) throw new GuestRequestError('busy')
    running.set(sendId, token)
    this.sends.set(owner, running)
    this.options.onStaged?.(owner)
    try {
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
      // Gone with the message, or back on the draft when it was refused.
      this.options.onStaged?.(owner)
    }
  }

  /** The person cancelled one send still storing its files: it stops at the next chunk. */
  cancelSend(owner: string, sendId: string): void {
    const token = this.sends.get(owner)?.get(sendId)
    if (token) token.cancelled = true
  }

  /** `to`: the draft it waits on, so its chat still has it when it's opened again. */
  stage(owner: string, name: string, mime: string, base64: string, to?: GuestStagePlace): GuestStagedRow {
    const session = this.session(owner)
    if (base64.length > 4 * Math.ceil((16 * 1024 * 1024) / 3) + 4) throw new GuestRequestError('too_large')
    // Read while the owner stopped sharing the bot, or stopped and shared it again: not this sharing's.
    if (to && (!session.access.bots.some((b) => b.id === to.bot) || session.access.botShares?.[to.bot] !== to.share)) throw new GuestRequestError('not_yours')
    const on = to ? this.draftOf(session, to.chat, to.bot) : undefined
    const kept = this.uploads(owner).stage(name, Buffer.from(base64, 'base64'), mime, on, to?.voice === true)
    this.options.onStaged?.(owner)
    return kept
  }

  private draftOf(session: GuestSession, chat: string, bot: string): UploadDraft {
    const share = session.access.botShares?.[bot]
    return { draft: draftKey(chat, bot), bot, device: session.access.deviceId, ...(share ? { share } : {}) }
  }

  /** The files waiting on a chat's draft (`new`: a new chat's with that bot), but for a send's own. Only for a bot shared now. */
  staged(owner: string, chat: string, bot: string): GuestStagedRow[] {
    const session = this.session(owner)
    if (!session.access.bots.some((b) => b.id === bot)) return []
    const taken = new Set([...session.uploadsOnTheirWay(), ...[...(this.sends.get(owner)?.values() ?? [])].flatMap((send) => send.uploads)])
    return this.uploads(owner).waiting(this.draftOf(session, chat, bot), taken)
  }

  /** A new chat got its id: what was picked for it is that chat's. */
  moveStaged(owner: string, uploads: string[], chat: string, bot: string): void {
    this.session(owner)
    this.uploads(owner).move(uploads, draftKey(chat, bot))
    this.options.onStaged?.(owner)
  }

  unstage(owner: string, upload: string): void {
    this.uploads(owner).remove(upload)
    this.options.onStaged?.(owner)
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

  /** Lists, pauses, resumes or deletes a reminder for one owner. */
  reminders(owner: string, action: GuestReminderAction = 'list', id?: string): Promise<GuestRemindersData> {
    return this.session(owner).reminders(action, id)
  }

  settleRing(owner: string, id: string, did: 'answer' | 'decline'): Promise<string> {
    return this.session(owner).settleRing(id, did)
  }

  /** Dismisses one arrived reminder card on the guest's saved record; the record's copy goes with the rest on Leave/revoke. */
  dismissReminder(owner: string, id: string): void {
    this.checked(owner)
    const session = this.sessions.get(owner)
    if (session && !session.revoked) {
      if (session.dismissReminder(id)) this.options.onOwners()
      return
    }
    const access = this.options.store.access(owner)
    if (!access) return
    const current = access.reminders ?? []
    const next = current.filter((row) => row.id !== id)
    if (next.length === current.length) return
    this.options.store.save({ ...access, reminders: next })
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
