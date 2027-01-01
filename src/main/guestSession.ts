/**
 * One owner's guest lane on this computer: reads the guest's inbox, answers
 * requests by their `req`, and places each turn's envelopes on its
 * GuestTranscript. A turn that goes quiet, or shows a gap, is asked after
 * (`guest.sync`): Recover or Reconnect, never a second run. Runs in the main
 * process (the keys never leave it); every window gets the transcripts'
 * snapshots. Conduit on iPhone's twin is Conduit/Services/Guests/GuestSession.swift.
 */
import { GuestTranscript, guestReplyAfter, PAGE_CLOCK_GRACE_S, isClosed, type GuestTurnSnapshot } from '../shared/guestTranscript'
import type { GuestAccess, GuestAccessStore, GuestOpenTurn } from './guestAccess'
import { GuestMailboxError, MAX_WAIT_S, type Delivered, type GuestMailboxing } from './guestMailbox'
import { botsOf, openFromOwner, randomId, sealToOwner } from './guestJoin'
import { isUsableBot, type GuestBot } from './guestInvite'
import { CHUNK_BYTES, FILE_WINDOW, cardsRow, featuresOf, fileRows, fitsMessage, isOfferId, type GuestCardsRow, type GuestFileRow, type GuestUploadRef, type GuestVoiceRef } from '../shared/guestFiles'
import { MAX_REMINDER_CARDS, MAX_REMINDER_SEEN, REMINDER_ID, decodeReminderCard, decodeRemindersReply, decodeRing, deviceZone, isRingId,
  type GuestReminderAction, type GuestReminderCard, type GuestRemindersData } from '../shared/guestReminders'
import type { GuestTurnMeta } from '../shared/guestTypes'

export const REQUEST_WAIT_S = 15
export const LEAVE_WAIT_S = 5
export const SYNC_EVERY_S = 20

/** A refusal from the owner's lane, with its code (`not_yours`, `busy`, `cap_reached`, …), or one of this computer's own: `unreachable`, `revoked`, `slash_refused`, `too_large`. */
export class GuestRequestError extends Error {
  constructor(readonly code: string) {
    super(code)
    this.name = 'GuestRequestError'
  }
}

export type GuestStartedBy = { kind: 'owner' } | { kind: 'guest'; id: string; name: string }
export interface GuestChatRow { id: string; title: string; updatedAt: number; startedBy: GuestStartedBy; mine: boolean }
export type GuestAuthor = { kind: 'owner' } | { kind: 'guest'; id: string | null; name: string }
interface Observation { firstSeenAt: number; returnedAt: number }
export interface GuestMessage {
  firstSeenAt?: number; returnedAt?: number; retiredBy?: string
  id: number; role: string; text: string; at: number; author: GuestAuthor | null; truncated: boolean
  files: GuestFileRow[]; cards: GuestCardsRow | null; missingPictures: number
}
export interface GuestPage { messages: GuestMessage[]; more: boolean }

type Json = Record<string, unknown>

/** A `guest.file` answer's head. */
export interface FileHead { file: string; name: string; size: number; mime: string; sha256: string; of: number; from: number }

export interface GuestSessionOptions {
  /** Unix seconds. */
  now?: () => number
  requestWait?: number
  /** A turn's reply changed. */
  onTurn?: (ownerInbox: string, snapshot: GuestTurnSnapshot, meta: GuestTurnMeta) => void
  /** A new `guest.reminder` arrived (redelivery already seen does not call it). */
  onReminder?: (ownerInbox: string, reminder: GuestReminderCard, ring: number | null) => void
  /** A reminder that calls was settled on another device, or by nobody. */
  onRingOver?: (ownerInbox: string, id: string, outcome: string) => void
  /** The owner revoked this guest (not on Leave). */
  onRevoked?: (access: GuestAccess) => void
  /** The owner's Hermes ended a Live call. */
  onLiveOver?: (ownerInbox: string, call: string, reason: string) => void
  /** The device's current IANA zone, read at each request; defaults to reading Intl now. */
  zone?: () => string
}

const seconds = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0)
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export class GuestSession {
  access: GuestAccess
  readonly transcripts = new Map<string, GuestTranscript>()
  /** The chat each of this computer's turns runs in, from the send's accept. */
  readonly chatOfTurn = new Map<string, string>()
  /** What each turn sent, kept after it closes so a window opened later still draws it. */
  private readonly sentTurns = new Map<string, Omit<GuestTurnMeta, 'gone'>>()
  // A second window must not treat a previously seen answer as new evidence.
  // Bound observations separately from transcript contents; store no message text.
  private readonly observations = new Map<string, Observation>()
  // Independent of observation churn: browsing older pages must not let a
  // second identical send spend the same question and answer IDs again.
  private readonly retiredBy = new Map<string, string>()
  private readonly finished = new Set<string>()
  revoked = false

  private readonly now: () => number
  private readonly requestWait: number
  private readonly zone: () => string
  private reader: AbortController | null = null
  private watchdog: ReturnType<typeof setInterval> | null = null
  private waiting = new Map<string, (reply: Json | null) => void>()
  private early = new Map<string, Json>()
  /** Sends that stopped waiting for their accept, by req: a late accept still names the turn's chat. */
  private lateSends = new Map<string, string>()
  private syncRequests = new Map<string, string>()
  /** Each upload chunk's req, by req, so a refused chunk's reply is kept for its upload's attach. */
  private chunkReqs = new Map<string, string>()
  private uploadRefusals = new Map<string, string>()
  /** `guest.file` requests waiting for their chunks, by req. */
  private chunkWaiters = new Map<string, { chunks: Map<number, Buffer>; want: Set<number> | null; wake: (() => void) | null }>()
  private lastHeard = new Map<string, number>()
  private lastSync = new Map<string, number>()
  private unansweredSyncs = new Map<string, number>()
  private resentUnknown = new Set<string>()
  private leaving = false
  /** Set by stop(): work still in flight then changes nothing saved, so a removed record is never written back. */
  private stopped = false
  private readonly writes = new AbortController()

  constructor(access: GuestAccess, private readonly store: GuestAccessStore, private readonly mailbox: GuestMailboxing,
    private readonly options: GuestSessionOptions = {}) {
    this.access = structuredClone(access)
    this.now = options.now ?? (() => Date.now() / 1000)
    this.requestWait = options.requestWait ?? REQUEST_WAIT_S
    this.zone = options.zone ?? deviceZone
    for (const open of access.openTurns) {
      this.transcripts.set(open.turn, new GuestTranscript(open.turn))
      this.sentTurns.set(open.turn, { chat: open.chat, bot: open.bot, text: open.text, sentAt: open.sentAt, retryOf: open.retryOf,
        files: open.files ?? [], voice: open.voice ?? null, ...(open.classic ? { classic: true } : {}) })
      if (open.chat !== 'new') this.chatOfTurn.set(open.turn, open.chat)
    }
  }

  get ownerInbox() {
    return this.access.ownerInbox
  }

  start(): void {
    if (this.reader || this.revoked || this.stopped) return
    // A turn still open from before a relaunch is asked after at once: its text wasn't kept, so from the start.
    for (const open of this.access.openTurns) this.sync(open.turn, -1)
    const reader = new AbortController()
    this.reader = reader
    void this.readLoop(reader.signal)
    this.watchdog = setInterval(() => this.checkOpenTurns(), 5000)
  }

  stop(): void {
    this.stopped = true
    this.writes.abort()
    this.syncRequests.clear()
    this.reader?.abort()
    this.reader = null
    if (this.watchdog) clearInterval(this.watchdog)
    this.watchdog = null
    for (const resolve of this.waiting.values()) resolve(null)
    this.waiting.clear()
    // A file window waiting on its chunks has nothing more coming: wake it, which clears its timer too.
    for (const waiter of this.chunkWaiters.values()) waiter.wake?.()
  }

  /** The computer is going to sleep: stop the long poll, keep everything else. */
  pause(): void {
    this.reader?.abort()
    this.reader = null
  }

  /** Back from sleep: read on from the saved cursor and ask after open turns. */
  resume(): void {
    if (this.stopped || this.revoked || this.reader) return
    const reader = new AbortController()
    this.reader = reader
    void this.readLoop(reader.signal)
    this.checkOpenTurns()
  }

  private async readLoop(signal: AbortSignal): Promise<void> {
    let failures = 0
    while (!signal.aborted && !this.revoked) {
      try {
        const page = await this.mailbox.fetch(this.access.keys, this.access.cursor, 50, MAX_WAIT_S, signal)
        if (signal.aborted || this.stopped) return
        failures = 0
        for (const delivered of page.envelopes) {
          this.handle(delivered)
          // A revoke stops the session synchronously: no later rows or ack for this page.
          if (signal.aborted || this.stopped) return
        }
        const last = page.envelopes.at(-1)
        if (last) await this.mailbox.ack(this.access.keys, last.seq).catch(() => undefined)
        if (page.next > this.access.cursor) {
          this.access.cursor = page.next
          this.persist()
        }
      } catch {
        if (signal.aborted) return
        failures += 1
        await sleep(Math.min(30, 2 * failures) * 1000)
      }
    }
  }

  /** One envelope from the inbox (the reader's, and the tests'). */
  handle(delivered: Delivered): void {
    const opened = openFromOwner(this.access, delivered, this.now())
    if (!opened) return
    const body = opened.body
    switch (opened.kind) {
      case 'guest.reply': {
        const req = typeof body.req === 'string' ? body.req : null
        if (!req) return
        const turn = this.syncRequests.get(req)
        const upload = this.chunkReqs.get(req)
        if (upload !== undefined) {
          this.chunkReqs.delete(req)
          if (body.ok === false && !this.uploadRefusals.has(upload)) this.uploadRefusals.set(upload, typeof body.code === 'string' ? body.code : 'unavailable')
        } else if (turn !== undefined) {
          this.syncRequests.delete(req)
          if (body.ok === false) this.syncRefused(turn, typeof body.code === 'string' ? body.code : 'unavailable')
        } else if (this.waiting.has(req)) {
          const resolve = this.waiting.get(req)!
          this.waiting.delete(req)
          resolve(body)
        } else if (this.lateSends.has(req)) {
          // The accept of a send that stopped waiting: its turn runs in the chat it names.
          const late = this.lateSends.get(req)!
          this.lateSends.delete(req)
          this.resolveLateSend(late, body)
        } else {
          // A stale reply backlog must not permanently lock out new replies racing their POST.
          if (this.early.size >= 64) this.early.delete(this.early.keys().next().value!)
          this.early.set(req, body)
        }
        return
      }
      case 'guest.stream': case 'guest.prompt': case 'guest.done': case 'guest.failed': {
        const turn = typeof body.turn === 'string' ? body.turn : null
        if (!turn) return
        const transcript = this.transcripts.get(turn) ?? new GuestTranscript(turn)
        this.transcripts.set(turn, transcript)
        if (transcript.place(opened.kind, body)) {
          transcript.heard()
          this.lastHeard.set(turn, this.now())
          this.unansweredSyncs.set(turn, 0)
          this.changed(turn)
        }
        if (isClosed(transcript.state)) this.closed(turn)
        return
      }
      case 'guest.chunk': {
        const req = typeof body.req === 'string' ? body.req : null
        const waiter = req ? this.chunkWaiters.get(req) : undefined
        if (!waiter || typeof body.i !== 'number' || !Number.isInteger(body.i) || body.i < 0 || typeof body.data !== 'string') return
        // A chunk is at most CHUNK_BYTES (base64 a third longer): a longer one is dropped unread.
        if (body.data.length > Math.ceil(CHUNK_BYTES / 3) * 4) return
        if (waiter.chunks.size < FILE_WINDOW * 2) waiter.chunks.set(body.i, Buffer.from(body.data, 'base64'))
        if (waiter.want && [...waiter.want].every((i) => waiter.chunks.has(i))) waiter.wake?.()
        return
      }
      case 'guest.live.over':
        if (typeof body.call === 'string') this.options.onLiveOver?.(this.ownerInbox, body.call, typeof body.reason === 'string' ? body.reason : 'lost')
        return
      case 'guest.reminder': {
        this.reminderArrived(body)
        return
      }
      case 'guest.ring_over':
        if (this.leaving || !isRingId(body.id) || typeof body.outcome !== 'string') return
        // Taken back while it rang: its card goes too.
        if (body.outcome === 'withdrawn') this.dismissReminder(body.id)
        this.options.onRingOver?.(this.ownerInbox, body.id, body.outcome)
        return
      case 'guest.revoked':
        this.revokedNow()
    }
  }

  /** The watchdog's tick: asks after every open turn that needs it, at most once per SYNC_EVERY_S. */
  checkOpenTurns(): void {
    if (this.stopped || this.revoked || this.leaving) return
    const moment = this.now()
    for (const open of this.access.openTurns) {
      const transcript = this.transcripts.get(open.turn)
      if (!transcript) continue
      const heard = this.lastHeard.get(open.turn) ?? open.sentAt
      if (!transcript.needsSync(moment, heard) || moment - (this.lastSync.get(open.turn) ?? -Infinity) < SYNC_EVERY_S) continue
      const unanswered = (this.unansweredSyncs.get(open.turn) ?? 0) + 1
      this.unansweredSyncs.set(open.turn, unanswered)
      if (unanswered >= 3) {
        transcript.markChecking()
        this.changed(open.turn)
      }
      this.sync(open.turn, transcript.lastContiguousN)
    }
  }

  snapshot(turn: string): GuestTurnSnapshot | null {
    return this.transcripts.get(turn)?.snapshot() ?? null
  }

  // Requests

  async bots(): Promise<GuestBot[]> {
    return (await this.botsReply()).bots
  }

  async classicGrant(bot: string): Promise<string> {
    const { bots, classic } = await this.botsReply(bot)
    if (this.stopped || !bots.some(row => row.id === bot) || typeof classic !== 'string' || !/^[0-9a-f]{64}$/.test(classic)) {
      throw new GuestRequestError('unavailable')
    }
    return classic
  }

  /** Starts a Live call: the answer to this computer's WebRTC offer, never a key. A repeat is the same call. */
  async liveStart(call: string, bot: string, marker: string, offer: string): Promise<string> {
    const { sdp } = await this.request('guest.live', { call, bot, classic: marker, sdp: offer })
    if (typeof sdp !== 'string' || !sdp.startsWith('v=0')) throw new GuestRequestError('live_failed')
    return sdp
  }

  async liveOn(call: string): Promise<void> {
    await this.request('guest.live.on', { call })
  }

  async liveEnd(call: string): Promise<void> {
    await this.request('guest.live.end', { call })
  }

  private async botsReply(bot?: string): Promise<{ bots: GuestBot[]; features: string[]; classic: unknown }> {
    const data = await this.request('guest.bots', bot ? { classic_bot: bot } : {})
    // A malformed/partial answer must not read as "all bots gone"; keep what was known.
    // A padded id is refused rather than trimmed: ids are matched against grants verbatim,
    // so trimming could remap a grant. Display names are kept exactly as the owner sent them.
    const bots = botsOf(data.bots)
    if (!Array.isArray(data.bots) || !bots || bots.length !== data.bots.length
      || !bots.every(isUsableBot)
      || new Set(bots.map(bot => bot.id)).size !== bots.length) {
      throw new GuestRequestError('unavailable')
    }
    return { bots, features: featuresOf(data.features), classic: data.classic }
  }

  /** Asks the owner which bots they share now (and what their plugin takes) and keeps the answer, so a
   * bot added or taken back shows without another invite; true when it changed. */
  async refreshBots(): Promise<boolean> {
    const { bots, features } = await this.botsReply()
    if (JSON.stringify(bots) === JSON.stringify(this.access.bots)
      && JSON.stringify(features) === JSON.stringify(this.access.features ?? [])) return false
    // A bot taken away takes its reminders along, so they aren't there if it's shared again.
    if (this.access.reminders) this.access.reminders = this.access.reminders.filter((card) => bots.some((b) => b.id === card.bot))
    const old = new Set(this.access.bots.map((b) => b.id))
    this.access.botShares = Object.fromEntries(bots.flatMap(({ id }) => {
      const share = old.has(id) ? this.access.botShares?.[id] : randomId(12)
      return share ? [[id, share]] : []
    }))
    this.access.bots = bots
    this.access.features = features
    this.persist()
    return true
  }

  /** Reminder actions never leave this computer without the feature; every success answers with the whole list. */
  async reminders(action: GuestReminderAction = 'list', id?: string): Promise<GuestRemindersData> {
    if (!(this.access.features ?? []).includes('reminders')) throw new GuestRequestError('unavailable')
    if (action !== 'list' && action !== 'pause' && action !== 'resume' && action !== 'delete') throw new GuestRequestError('unavailable')
    if (action !== 'list' && !(typeof id === 'string' && REMINDER_ID.test(id))) throw new GuestRequestError('unavailable')
    const fields: Json = { zone: this.zone(), rings: true, do: action, ...(action !== 'list' ? { id } : {}) }
    const data = await this.request('guest.reminders', fields)
    const decoded = decodeRemindersReply(data)
    // A malformed list is an error, never an empty list.
    if (!decoded) throw new GuestRequestError('unavailable')
    return decoded
  }

  /** Dismisses one arrived reminder card on the saved record; its id stays seen so redelivery never shows it again. */
  dismissReminder(id: string): boolean {
    if (this.stopped || this.revoked) return false
    const current = this.access.reminders ?? []
    const next = current.filter((row) => row.id !== id)
    if (next.length === current.length) return false
    this.access.reminders = next
    this.persist()
    return true
  }

  private reminderArrived(body: Json): void {
    if (this.stopped || this.revoked || this.leaving) return
    const reminder = decodeReminderCard(body)
    // One of a bot that's no longer shared came round too late.
    if (!reminder || !this.access.bots.some((b) => b.id === reminder.bot)) return
    const seen = this.access.reminderSeen ?? []
    if (seen.includes(reminder.id)) return
    const before = { reminders: this.access.reminders, reminderSeen: this.access.reminderSeen }
    this.access.reminderSeen = [...seen, reminder.id].slice(-MAX_REMINDER_SEEN)
    this.access.reminders = [...(this.access.reminders ?? []), reminder].slice(-MAX_REMINDER_CARDS)
    if (!this.persist()) {
      // Nothing else holds its words: the page stays in the inbox and is read again (readLoop).
      this.access.reminders = before.reminders
      this.access.reminderSeen = before.reminderSeen
      throw new Error('a reminder could not be saved')
    }
    this.options.onReminder?.(this.access.ownerInbox, reminder, decodeRing(body))
  }

  /** Answers or declines a reminder that calls. Only the first device's answer gets the words to read. */
  async settleRing(id: string, did: 'answer' | 'decline'): Promise<string> {
    if (!isRingId(id)) throw new GuestRequestError('gone')
    const data = await this.request('guest.ring', { id, did })
    return typeof data.text === 'string' ? data.text : ''
  }

  async chats(bot: string): Promise<GuestChatRow[]> {
    const data = await this.request('guest.chats', { bot })
    return (Array.isArray(data.chats) ? data.chats : []).flatMap((row: unknown) => {
      const r = row as Json
      if (!r || typeof r.id !== 'string') return []
      const by = r.started_by as Json | undefined
      const startedBy: GuestStartedBy = by && typeof by === 'object' && typeof by.id === 'string'
        ? { kind: 'guest', id: by.id, name: typeof by.name === 'string' ? by.name : '' }
        : { kind: 'owner' }
      return [{ id: r.id, title: typeof r.title === 'string' ? r.title : '', updatedAt: seconds(r.updated_at), startedBy, mine: r.mine === true }]
    })
  }

  async page(chat: string, before?: number): Promise<GuestPage> {
    const askedAt = this.now()
    const data = await this.request('guest.page', before === undefined ? { chat } : { chat, before })
    const messages = (Array.isArray(data.messages) ? data.messages : []).flatMap((row: unknown) => {
      const r = row as Json
      if (!r || typeof r.id !== 'number' || typeof r.role !== 'string') return []
      let author: GuestAuthor | null = null
      if (r.author === 'owner') author = { kind: 'owner' }
      else if (r.author && typeof r.author === 'object' && typeof (r.author as Json).name === 'string') {
        const a = r.author as Json
        author = { kind: 'guest', id: typeof a.id === 'string' ? a.id : null, name: a.name as string }
      }
      const missing = typeof r.missing_pictures === 'number' && Number.isInteger(r.missing_pictures) ? Math.max(0, Math.min(r.missing_pictures, 50)) : 0
      return [{ id: r.id, role: r.role, text: typeof r.text === 'string' ? r.text : '', at: seconds(r.at), author, truncated: r.truncated === true,
        files: fileRows(r.files), cards: cardsRow(r.cards), missingPictures: missing }]
    })
    const returnedAt = this.now()
    // Rows before this cursor already existed when its page was read.
    // A later pagination click cannot make them evidence for a new send.
    const cursor = before === undefined ? undefined : this.observations.get(`${chat}:${before}`)
    for (const row of messages) {
      const key = `${chat}:${row.id}`
      const prior = this.observations.get(key)
      const timing = prior ?? { firstSeenAt: cursor?.firstSeenAt ?? askedAt, returnedAt: cursor?.returnedAt ?? returnedAt }
      this.observations.delete(key)
      this.observations.set(key, timing)
      Object.assign(row, { firstSeenAt: timing.firstSeenAt, returnedAt: timing.returnedAt })
    }
    while (this.observations.size > 1000) this.observations.delete(this.observations.keys().next().value!)
    const page: GuestPage = { messages, more: data.more === true }
    if (before === undefined) this.pruneClosed(chat, page, askedAt)
    for (const row of page.messages) {
      const turn = this.retiredBy.get(`${chat}:${row.id}`)
      if (turn) row.retiredBy = turn
    }
    return page
  }

  /**
   * Sends a message: a new turn, its id made here so every resend is the same turn. Returns the
   * turn and its chat (a `new` chat's id comes from the owner's accept; while it hasn't come, the
   * turn stays open and is asked after, so this returns "new" then).
   */
  async send(chat: string, bot: string | null, text: string, retryOf: string | null = null,
    files: GuestUploadRef[] = [], voice: GuestVoiceRef | null = null, classic?: string, live?: GuestOpenTurn['live']): Promise<{ turn: string; chat: string }> {
    if (text.startsWith('/')) throw new GuestRequestError('slash_refused')
    // A retry names the files and recording its message sent: they're still with the owner, so the same refs go again.
    const retried = retryOf && !files.length && !voice ? this.sentTurns.get(retryOf) : undefined
    if (retried) {
      files = retried.files ?? []
      voice = retried.voice ?? null
    }
    if ((!text && !files.length && !voice) || !fitsMessage(text)) throw new GuestRequestError('too_large')
    const turn = 't' + randomId(21)
    this.access.openTurns.push({ turn, chat, bot: bot ?? '', text, lastContiguous: -1, sentAt: this.now(), retryOf, files, voice, ...(classic ? { classic } : {}), ...(live ? { live } : {}) })
    this.transcripts.set(turn, new GuestTranscript(turn))
    this.sentTurns.set(turn, { chat, bot: bot ?? '', text, sentAt: this.now(), retryOf, files, voice, ...(classic ? { classic: true } : {}) })
    this.persist()
    this.changed(turn)
    try {
      const data = await this.sendTurn(turn, chat, bot, text, retryOf, files, voice, classic, live)
      const accepted = typeof data.chat === 'string' ? data.chat : chat
      this.accept(turn, accepted)
      return { turn, chat: accepted }
    } catch (error) {
      if (error instanceof GuestRequestError && error.code === 'unreachable') return { turn, chat: this.chatOfTurn.get(turn) ?? chat }
      this.forget(turn)
      throw error
    }
  }

  async stopTurn(turn: string): Promise<void> {
    await this.request('guest.stop', { turn })
  }

  async answer(turn: string, prompt: string, choice: string): Promise<void> {
    await this.request('guest.answer', { turn, prompt, choice })
    this.transcripts.get(turn)?.answered(prompt, choice)
    this.changed(turn)
  }

  /** One chunk of an upload. A chunk the owner takes gets no answer; a refused one's reply is dropped, and
   * the attach after the last chunk says what the owner holds (or refuses with the code). */
  async uploadChunk(chunk: { upload: string; name: string; size: number; sha256: string; i: number; of: number; data: Buffer }): Promise<void> {
    const req = 'u' + randomId(15)
    if (this.chunkReqs.size > 4096) this.chunkReqs.clear()
    this.chunkReqs.set(req, chunk.upload)
    await this.post('guest.upload', req, {
      req, upload: chunk.upload, name: chunk.name, size: chunk.size, sha256: chunk.sha256, i: chunk.i, of: chunk.of,
      data: chunk.data.toString('base64'),
    })
  }

  /** What the owner holds of an upload: stored whole, or the chunks it still needs. A chunk the owner refused
   * (too large, over the day's budget) refuses the attach with its code. */
  async attach(upload: string): Promise<{ stored: true; size: number; name: string } | { stored: false; missing: number[] }> {
    const data = await this.request('guest.attach', { upload })
    const refused = this.uploadRefusals.get(upload)
    if (refused !== undefined) {
      this.uploadRefusals.delete(upload)
      if (data.stored !== true) throw new GuestRequestError(refused)
    }
    if (data.stored === true) return { stored: true, size: seconds(data.size), name: typeof data.name === 'string' ? data.name : '' }
    const missing = Array.isArray(data.missing) ? data.missing.filter((i): i is number => Number.isInteger(i) && (i as number) >= 0) : []
    return { stored: false, missing }
  }

  /**
   * One window of an offered file: its head (`{file, name, size, mime, sha256, of, from}`) and the
   * chunks that arrived within the request wait, from `from` up to FILE_WINDOW of them. A chunk
   * that didn't arrive is asked for again by the caller (`from` = the first gap).
   */
  async fileWindow(offer: string, from: number): Promise<{ head: FileHead; chunks: Map<number, Buffer> }> {
    if (!isOfferId(offer)) throw new GuestRequestError('not_yours')
    const req = 'f' + randomId(15)
    const waiter: { chunks: Map<number, Buffer>; want: Set<number> | null; wake: (() => void) | null } = { chunks: new Map(), want: null, wake: null }
    this.chunkWaiters.set(req, waiter)
    try {
      const data = await this.request('guest.file', { file: offer, from }, undefined, req)
      const head: FileHead = {
        file: offer, name: typeof data.name === 'string' ? data.name : '', size: seconds(data.size),
        mime: typeof data.mime === 'string' ? data.mime : 'application/octet-stream',
        sha256: typeof data.sha256 === 'string' ? data.sha256 : '', of: Math.max(0, seconds(data.of)), from: seconds(data.from),
      }
      const end = Math.min(head.of, head.from + FILE_WINDOW)
      waiter.want = new Set(Array.from({ length: Math.max(0, end - head.from) }, (_, k) => head.from + k))
      // After a stop the wait would be for chunks that no longer come, and stop() has already woken the
      // waiters it could see: the request answered from `early` lands here with wake still unset.
      if (!this.stopped && ![...waiter.want].every((i) => waiter.chunks.has(i))) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, this.requestWait * 1000)
          waiter.wake = () => { clearTimeout(timer); resolve() }
        })
      }
      const chunks = new Map([...waiter.chunks].filter(([i]) => waiter.want!.has(i)))
      return { head, chunks }
    } finally {
      this.chunkWaiters.delete(req)
    }
  }

  /** Asks the owner where a turn stands. Its answer is the turn's envelopes; only a refusal is a reply. */
  sync(turn: string, after: number): void {
    if (this.stopped || this.revoked || this.leaving) return
    const req = 's' + randomId(15)
    this.syncRequests.set(req, turn)
    this.lastSync.set(turn, this.now())
    this.post('guest.sync', req, { req, turn, after }).catch(() => this.syncRequests.delete(req))
  }

  /** Leave: tells the owner, waits a moment for its answer, and forgets this owner whatever came back. */
  async leave(): Promise<void> {
    this.leaving = true
    const req = 'l' + randomId(15)
    await this.post('guest.leave', req, { req }).catch(() => undefined)
    const until = this.now() + LEAVE_WAIT_S
    while (!this.revoked && this.now() < until) await sleep(250)
    this.stop()
    this.revoked = true
    if (!this.store.remove(this.access.ownerInbox)) throw new GuestRequestError('storage_unavailable')
  }

  // Helpers

  private changed(turn: string, gone = false) {
    const row = this.row(turn)
    if (row) this.options.onTurn?.(this.access.ownerInbox, row.snapshot, { ...row, gone })
  }

  private row(turn: string): (GuestTurnMeta & { snapshot: GuestTurnSnapshot }) | null {
    const transcript = this.transcripts.get(turn)
    const sent = this.sentTurns.get(turn)
    if (!transcript || !sent) return null
    return { ...sent, chat: this.chatOfTurn.get(turn) ?? sent.chat, gone: false, snapshot: transcript.snapshot() }
  }

  /** The uploads named by turns still on their way: sent already, or sent again as the same turn. */
  uploadsOnTheirWay(): string[] {
    return this.access.openTurns.flatMap((open) => [...(open.files ?? []).map((file) => file.upload), ...(open.voice ? [open.voice.upload] : [])])
  }

  /** Every turn this session is placing or placed, with what it sent, for a window that opens late. */
  turnRows(): (GuestTurnMeta & { snapshot: GuestTurnSnapshot })[] {
    return [...this.transcripts.keys()].flatMap((turn) => this.row(turn) ?? [])
  }

  private sendTurn(turn: string, chat: string, bot: string | null, text: string, retryOf: string | null,
    files: GuestUploadRef[] = [], voice: GuestVoiceRef | null = null, classic?: string, live?: GuestOpenTurn['live']): Promise<Json> {
    return this.request(live ? 'guest.live.turn' : classic ? 'guest.classic' : 'guest.send', {
      zone: this.zone(), rings: true,
      ...(classic ? { classic } : {}), ...(live ?? {}),
      turn, chat, text, ...(bot ? { bot } : {}), ...(retryOf ? { retry_of: retryOf } : {}),
      ...(files.length ? { files: files.map((f) => ({ upload: f.upload, name: f.name })) } : {}),
      ...(voice ? { voice: { upload: voice.upload, name: voice.name, ...(voice.words ? { words: voice.words } : {}) } } : {}),
    }, turn)
  }

  /**
   * A request and its answer: sent, answered within the request wait or sent once more with the
   * same `req` (the owner answers a repeat from its reply cache), then `unreachable`.
   */
  /** `lateTurn`: a send's turn, whose answer is still taken after this stops waiting. */
  private async request(kind: string, fields: Json, lateTurn?: string, givenReq?: string): Promise<Json> {
    if (this.revoked) throw new GuestRequestError('revoked')
    const req = givenReq ?? 'q' + randomId(15)
    const body = { req, ...fields }
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        await this.post(kind, req, body)
      } catch (error) {
        if (lateTurn && error instanceof GuestRequestError && error.code === 'unreachable') this.trackLateSend(req, lateTurn)
        throw error
      }
      const reply = await this.waitReply(req)
      if (!reply) continue
      if (reply.ok !== true) throw new GuestRequestError(typeof reply.code === 'string' ? reply.code : 'unavailable')
      return (reply.data && typeof reply.data === 'object' ? reply.data : {}) as Json
    }
    if (lateTurn) this.trackLateSend(req, lateTurn)
    throw new GuestRequestError('unreachable')
  }

  /** The owner can answer before the HTTP receipt fails, or any time afterwards. */
  private trackLateSend(req: string, turn: string) {
    const reply = this.early.get(req)
    if (reply) {
      this.early.delete(req)
      this.resolveLateSend(turn, reply)
      return
    }
    if (this.lateSends.size >= 64) this.lateSends.delete(this.lateSends.keys().next().value!)
    this.lateSends.set(req, turn)
  }

  private resolveLateSend(late: string, body: Json) {
    const data = body.data as Json | undefined
    if (body.ok === true && data && typeof data.chat === 'string') this.accept(late, data.chat)
    else if (body.ok === false) {
      const code = typeof body.code === 'string' ? body.code : 'unavailable'
      // Refused after all: the turn shows the owner's refusal, not a message that never arrived.
      this.transcripts.get(late)?.fail(code)
      this.changed(late)
      this.closed(late)
      if (code === 'not_yours' || code === 'revoked') this.drop(late)
    }
  }

  private async post(kind: string, req: string, body: Json): Promise<void> {
    // A stopped or revoked session sends nothing more (a request woken by stop() would otherwise post again).
    if (this.stopped || this.revoked) throw new GuestRequestError(this.revoked ? 'revoked' : 'unavailable')
    const token = this.access.sendToken
    if (!token) throw new GuestRequestError('revoked')
    const id = `q.${req}`
    const data = sealToOwner(this.access, kind, id, body, this.now())
    try {
      await this.mailbox.send(this.access.ownerInbox, token, data, id, this.writes.signal)
    } catch (error) {
      if (this.stopped) throw new GuestRequestError(this.revoked ? 'revoked' : 'unavailable')
      if (error instanceof GuestMailboxError && (error.status === 401 || error.status === 403)) {
        this.revokedNow()
        throw new GuestRequestError('revoked')
      }
      if (error instanceof GuestMailboxError) {
        // Even an oversized success receipt can mean the turn went through. Keep its id for sync.
        const uncertainSend = ['guest.send', 'guest.classic', 'guest.live.turn'].includes(kind) && error.status !== null && error.status >= 200 && error.status < 300
        throw new GuestRequestError(error.retryable || uncertainSend ? 'unreachable' : 'unavailable')
      }
      throw error
    }
  }

  private waitReply(req: string): Promise<Json | null> {
    const early = this.early.get(req)
    if (early) {
      this.early.delete(req)
      return Promise.resolve(early)
    }
    if (this.stopped) return Promise.resolve(null)
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (this.waiting.get(req) === done) this.waiting.delete(req)
        resolve(null)
      }, this.requestWait * 1000)
      const done = (reply: Json | null) => {
        clearTimeout(timer)
        resolve(reply)
      }
      this.waiting.set(req, done)
    })
  }

  private accept(turn: string, chat: string) {
    this.chatOfTurn.set(turn, chat)
    const open = this.access.openTurns.find((o) => o.turn === turn)
    if (open && open.chat !== chat) {
      open.chat = chat
      this.persist()
    }
    this.changed(turn)
  }

  /** A new window still needs the completed answer while history contains
   * only the question. Never prune by a later timestamp or another guest's
   * words alone. Each assistant row can retire at most one kept answer. */
  pruneClosed(chat: string, page: GuestPage, askedAt: number): void {
    const used = new Set(page.messages.filter(row => this.retiredBy.has(`${chat}:${row.id}`)).map(row => row.id))
    for (const [turn, sent] of this.sentTurns) {
      if ((this.chatOfTurn.get(turn) ?? sent.chat) !== chat) continue
      const transcript = this.transcripts.get(turn)
      if (transcript?.state.kind !== 'done' || this.access.openTurns.some(open => open.turn === turn)) continue
      const question = page.messages.filter(row => row.role === 'user' && !used.has(row.id) && row.text === sent.text
        && (row.returnedAt ?? Infinity) >= sent.sentAt
        && Math.abs(row.at - sent.sentAt) <= PAGE_CLOCK_GRACE_S && (row.author === null || (row.author.kind === 'guest'
          && this.access.guestId !== null && row.author.id === this.access.guestId)))
        // A distinct post-send row takes precedence over a closer, ambiguous
        // row from an earlier read, just as in the renderer.
        .sort((a, b) => Number((a.firstSeenAt ?? Infinity) < sent.sentAt) - Number((b.firstSeenAt ?? Infinity) < sent.sentAt)
          || Math.abs(a.at - sent.sentAt) - Math.abs(b.at - sent.sentAt))[0]
      if (!question) continue
      const spanning = (question.firstSeenAt ?? Infinity) < sent.sentAt
      if (spanning && (!transcript.text || askedAt < sent.sentAt)) continue
      const reply = guestReplyAfter(page.messages, question.id, transcript.text, used, undefined, spanning ? sent.sentAt : undefined, undefined, transcript.snapshot().files)
      if (reply === undefined) continue
      for (const id of [question.id, reply]) {
        used.add(id)
        this.retiredBy.set(`${chat}:${id}`, turn)
      }
      while (this.retiredBy.size > 1000) this.retiredBy.delete(this.retiredBy.keys().next().value!)
      this.drop(turn)
    }
  }

  private closed(turn: string) {
    if (!this.access.openTurns.some((o) => o.turn === turn)) return
    this.access.openTurns = this.access.openTurns.filter((o) => o.turn !== turn)
    // Bound recovery of answers that never reached the loaded window, as
    // on iOS. Failed/lost turns with Retry are never eviction candidates.
    if (this.transcripts.get(turn)?.state.kind === 'done') {
      this.finished.add(turn)
      if (this.finished.size > 100) this.drop(this.finished.values().next().value!)
    }
    this.persist()
  }

  private forget(turn: string) {
    this.changed(turn, true)
    this.drop(turn)
    this.closed(turn)
  }

  /** Drops a turn's state without a gone event (a refused turn already told the windows its refusal). */
  private drop(turn: string) {
    this.finished.delete(turn)
    this.transcripts.delete(turn)
    this.sentTurns.delete(turn)
    this.chatOfTurn.delete(turn)
    this.lastHeard.delete(turn)
    this.lastSync.delete(turn)
    this.unansweredSyncs.delete(turn)
    this.resentUnknown.delete(turn)
  }

  /** A sync the owner refused. `unknown`: its send never reached the ledger, so it's sent again as the same turn (once). `not_yours`: it can't be read any more. */
  private syncRefused(turn: string, code: string) {
    if (code === 'unknown') {
      const open = this.access.openTurns.find((o) => o.turn === turn)
      if (!open || this.resentUnknown.has(turn)) {
        this.transcripts.get(turn)?.fail('not_sent')
        this.changed(turn)
        this.closed(turn)
        return
      }
      this.resentUnknown.add(turn)
      this.sendTurn(turn, open.chat, open.bot || null, open.text, open.retryOf, open.files ?? [], open.voice ?? null, open.classic, open.live)
        .then((data) => this.accept(turn, typeof data.chat === 'string' ? data.chat : open.chat))
        .catch((error: unknown) => {
          // A call's request goes only while that call is on: it won't run.
          if (!(error instanceof GuestRequestError) || error.code !== 'call_ended') return
          this.transcripts.get(turn)?.fail('call_ended')
          this.changed(turn)
          this.closed(turn)
        })
    } else if (code === 'not_yours' || code === 'revoked') {
      this.transcripts.get(turn)?.fail(code)
      this.changed(turn)
      this.closed(turn)
      this.drop(turn)
    }
    // unavailable: asked again on the next tick
  }

  private revokedNow() {
    if (this.revoked) return
    this.revoked = true
    this.stop()
    // Best effort: the session is stopped, and a failed delete leaves the record for a later read.
    this.store.remove(this.access.ownerInbox)
    if (!this.leaving) this.options.onRevoked?.(this.access)
  }

  /** False when the record couldn't be saved. */
  private persist(): boolean {
    if (this.revoked || this.stopped) return false
    return this.store.save(this.access)
  }
}
