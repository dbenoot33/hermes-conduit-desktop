/**
 * One guest chat (Chat mockup): the owner's page of it, this computer's own
 * turns as the main process places them, and what each reply says while it
 * runs, stops or fails. Conduit on iPhone's twins are GuestChatView and
 * GuestChatModel.
 */
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent } from 'react'
import { t } from '@shared/i18n'
import type { GuestPrompt } from '@shared/guestTranscript'
import { isClosed } from '@shared/guestTranscript'
import type { GuestBotRow, GuestMessageRow, GuestOwner, GuestPageRows, GuestSendProgress, GuestStagedRow, GuestTurnRow } from '@shared/guestTypes'
import { MAX_FILES_PER_SEND, MAX_FILE_BYTES, fitsMessage } from '@shared/guestFiles'
import { authorName, chatTurns, guestFileSize, offersAlways, ownUserTexts, ownerLabel, pasteLeftOutMessage, refusedTurn, replyView, requestErrorMessage, retryToolLines, SHARED_REFRESH_MS, stageErrorMessage, tooManyFilesMessage } from '../../state/guestCopy'
import { GUEST_CHAT_REFRESH_EVENT } from '@shared/guestReminders'
import { LONG_PASTE_CHARACTERS, displayName, pastedTextName } from '../../state/attachments'
import { boxWords, joinWords, keepUnsentWords, moveWords, placeKey, setBoxWords, takeUnsentWords, useUnsentWords, type GuestDraftPlace } from '../../state/guestUnsent'
import { blobToBase64, durationLabel, voiceFileName } from '../../state/voice'
import { useRecorder, type Recording } from '../../state/useRecorder'
import { GuestClassicBar } from './GuestClassicBar'
import { GuestLiveBar } from './GuestLiveBar'
import { GuestCards, GuestFiles } from './GuestMedia'
import { guestOnScreen } from '../../state/guestNotify'
import { useGuestTurns } from '../../state/guestApp'
import { ask } from '../../state/dialogs'
import { Markdown, StreamingMarkdown } from '../Markdown'
import { Icon } from '../icons'
import { ScreenshotButton } from '../ScreenshotButton'


type SeenMessage = GuestMessageRow & { firstSeenAt: number; returnedAt: number }

interface History {
  /** Only the newest read can account for a newly sent turn. */
  readAt: number
  newest: SeenMessage[]
  messages: SeenMessage[]
  /** A page can be as short as one large message. Keep a cursor at every unfilled gap. */
  earlier: Set<number>
}

function mergePage(previous: History, page: GuestPageRows, askedAt: number, returnedAt: number, before?: number): History {
  if (before !== undefined && !previous.earlier.has(before)) return previous
  // The owner dates messages, but this local observation and sentAt share a clock.
  // Re-reading a row cannot turn it into a copy of a later identical send.
  const seen = new Map(previous.messages.map(row => [row.id, row]))
  // Earlier rows inherit the cursor's entire observation interval, not the
  // later time when the user clicked Show earlier messages.
  const cursor = before === undefined ? undefined : seen.get(before)
  const incoming = page.messages.filter(row => before === undefined || row.id < before)
    .map(row => {
      const known = seen.get(row.id) ?? cursor
      return { ...row, firstSeenAt: Math.min(known?.firstSeenAt ?? askedAt, row.firstSeenAt ?? askedAt),
        returnedAt: Math.min(known?.returnedAt ?? returnedAt, row.returnedAt ?? returnedAt) }
    })
  const first = incoming[0]?.id
  if (page.more && first === undefined) return previous

  // The mailbox returns ascending message ids. Replace only the range it answered.
  const older = page.more ? previous.messages.filter((row) => row.id < first) : []
  const newer = before === undefined ? [] : previous.messages.filter((row) => row.id >= before)
  const earlier = new Set(older.filter((row) => previous.earlier.has(row.id)).map((row) => row.id))
  for (const row of newer) {
    if (row.id !== before && previous.earlier.has(row.id)) earlier.add(row.id)
  }
  // A disjoint refresh must not strand messages between the loaded history and the newest page.
  if (page.more && older.at(-1)?.id !== first - 1 && (previous.earlier.has(first) || !previous.messages.some((row) => row.id === first))) earlier.add(first)
  const messages = [...older, ...new Map(incoming.map((row) => [row.id, row])).values(), ...newer]
  return { messages, earlier, readAt: before === undefined ? askedAt : previous.readAt, newest: before === undefined ? incoming : previous.newest }
}

export type GuestCallKind = 'classic' | 'live'

export function GuestChat({ owner, bot, chat: openedChat, shared: openedShared, onChat, onClosed, call: openedCall }: {
  /** Opened to call the bot. */
  call?: GuestCallKind
  owner: GuestOwner
  bot: GuestBotRow
  /** null: a new chat, named by the owner's accept. */
  chat: string | null
  /** Others can post here: read again every 30 s while open. null: a notification opened it, so the owner's list says. */
  shared: boolean | null
  onChat?: (chat: string) => void
  /** The owner said this chat isn't this guest's (any more). */
  onClosed?: () => void
}) {
  const [chat, setChat] = useState(openedChat)
  const [learned, setLearned] = useState<boolean | null>(null)
  const shared = openedShared ?? learned
  const [calling, setCalling] = useState(openedCall ?? null)
  const [{ messages, earlier, newest, readAt }, setPage] = useState<History>({ messages: [], earlier: new Set(), newest: [], readAt: 0 })
  const [reading, setReading] = useState(false)
  /** Sends in flight: retry, card follow-ups and voice count too, each on its own. */
  const [sending, setSending] = useState(0)
  const inFlight = useRef(0)
  /** The send ids this chat started, so another chat's progress never shows here. */
  const activeSends = useRef(new Set<string>())
  const sendSeq = useRef(0)
  /** Unique per chat mount and window: ids from another mount or window never collide in main's send map. */
  const sendPrefix = useRef(`${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`)
  const [notice, setNotice] = useState<string | null>(null)
  /** Counts what was left out, so the same notice given again is brought into view again. */
  const [leftOut, setLeftOut] = useState(0)
  // A new chat's draft until it has its id. A call has one of its own: its first words name its chat, and must not
  // take along what waits in the bot's new chat.
  const [newDraft] = useState(() => (openedCall ? `call:${crypto.randomUUID()}` : 'new'))
  const placeOf = useCallback((id: string | null): GuestDraftPlace =>
    ({ owner: owner.inbox, bot: bot.id, chat: id ?? newDraft, ...(bot.share ? { share: bot.share } : {}) }), [owner.inbox, bot.id, bot.share, newDraft])
  const [draft, setDraft] = useState(() => boxWords(placeOf(openedChat)))
  /** The files of a send still being stored with the owner: its progress, and a Cancel. */
  const [progress, setProgress] = useState<GuestSendProgress | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const turns = useGuestTurns(owner.inbox)
  const inbox = owner.inbox
  const api = window.conduit.guest
  /** The owner's plugin takes files and voice messages (plugin 0.310+). */
  const canAttach = (owner.features ?? []).includes('files')
  /** Files kept for the next send; `pending` counts the ones still being kept. */
  const [staged, setStaged] = useState<GuestStagedRow[]>([])
  /** A refused voice recording kept to send again as a voice message, not as a file. */
  const [stagedVoice, setStagedVoice] = useState<GuestStagedRow | null>(null)
  const stagedVoiceRef = useRef<GuestStagedRow | null>(null)
  stagedVoiceRef.current = stagedVoice
  const [pending, setPending] = useState(0)
  /** The box as of the last render, for a check made after an await (a voice send refused late). */
  const stagedRef = useRef<GuestStagedRow[]>([])
  stagedRef.current = staged
  const pendingRef = useRef(0)
  pendingRef.current = pending
  /** Files of the message being sent: back in the box if it is refused, so they count against the cap. */
  const [sendingFiles, setSendingFiles] = useState(0)
  const sendingFilesRef = useRef(0)
  sendingFilesRef.current = sendingFiles
  /** Uploads this window is sending or recording for: theirs until the owner answers, so a read of the draft leaves them out. */
  const outgoing = useRef(new Set<string>())
  const recordings = useRef(0)
  const chatRef = useRef(chat)
  chatRef.current = chat
  const draftRef = useRef('')
  draftRef.current = draft
  const unsent = useUnsentWords(placeOf(chat))
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  // The box's words, for when this chat is opened again.
  useEffect(() => { setBoxWords(placeOf(chatRef.current), draft) }, [placeOf, draft])
  const recorder = useRecorder()
  const picker = useRef<HTMLInputElement>(null)
  const box = useRef<HTMLTextAreaElement>(null)

  const take = useCallback((code: string) => {
    if (code === 'not_yours' || code === 'revoked') onClosed?.()
    else setNotice(requestErrorMessage(code, bot.name, owner.ownerName))
  }, [bot.name, owner.ownerName, onClosed])

  // The files waiting on this chat's draft, kept by the main process: left by this chat closed or a quit, or
  // changed in another window. The last read wins.
  const stagedRead = useRef(0)
  const readStaged = useCallback(async () => {
    if (!canAttach || !api.staged) return
    const read = (stagedRead.current += 1)
    const rows = await api.staged(inbox, chat ?? newDraft, bot.id).catch(() => null)
    if (!Array.isArray(rows) || read !== stagedRead.current) return
    const waiting = rows.filter((row) => !outgoing.current.has(row.upload))
    setStaged(waiting.filter((row) => !row.voice))
    if (!recordings.current) setStagedVoice(waiting.filter((row) => row.voice).at(-1) ?? null)
  }, [api, inbox, chat, newDraft, bot.id, canAttach])
  useEffect(() => {
    void readStaged()
    const off = api.onStaged?.((owner) => { if (owner === inbox) void readStaged() })
    return () => {
      stagedRead.current += 1
      off?.()
    }
  }, [api, inbox, readStaged])

  /** A new chat got its id: the files and words waiting for it follow it. */
  const nameChat = useCallback((named: string) => {
    // Closed since: what's in the bot's new chat may be the next one's by now.
    if (mounted.current) {
      const files = [...stagedRef.current, ...(stagedVoiceRef.current ? [stagedVoiceRef.current] : [])].map((row) => row.upload)
      if (files.length) void api.moveStaged?.(inbox, files, named, bot.id)
      moveWords(placeOf(chatRef.current), placeOf(named))
    }
    chatRef.current = named
    setChat(named)
    onChat?.(named)
  }, [api, inbox, bot.id, placeOf, onChat])

  /** Keeps a file on this chat's draft, wherever that is once it's kept: a new chat can get its id meanwhile. */
  const stage = useCallback(async (name: string, mime: string, base64: string, voice = false) => {
    const from = chatRef.current
    const kept = await api.stage(inbox, name, mime, base64, { ...(bot.share ? { share: bot.share } : {}), chat: from ?? newDraft, bot: bot.id, ...(voice ? { voice } : {}) })
    const now = chatRef.current
    if (kept.ok && now && now !== from) void api.moveStaged?.(inbox, [kept.value.upload], now, bot.id)
    return kept
  }, [api, inbox, bot.id, bot.share, newDraft])

  // Words refused while this chat was closed are in its box when it opens again. Taken once per place, outside
  // the updater: StrictMode replays mount effects and runs updaters twice, and a second take would empty the strip.
  const boxTakenFor = useRef<string | null>(null)
  useEffect(() => {
    const place = placeOf(chatRef.current)
    const key = placeKey(place)
    if (boxTakenFor.current === key) return
    boxTakenFor.current = key
    if (draftRef.current) return
    const words = takeUnsentWords(place, true)
    if (words) setDraft((now) => now || words)
  }, [placeOf])

  // One flight per open chat. Coalesce refreshes (including a turn closing while we
  // fetch history); a second click must never reread the same cursor.
  const flight = useRef<{ refresh: boolean } | null>(null)
  useEffect(() => {
    setPage({ messages: [], earlier: new Set(), newest: [], readAt: 0 })
    setReading(false)
    return () => { flight.current = null }
  }, [inbox, chat])
  const load = useCallback(async (before?: number) => {
    if (!chat || chat === 'new') return
    if (flight.current) {
      if (before === undefined) flight.current.refresh = true
      return
    }
    const active = { refresh: false }
    flight.current = active
    setReading(true)
    try {
      do {
        active.refresh = false
        const cursor = before
        // When this read was asked for, not when it answered: a read already in
        // flight when a turn is sent holds rows that were there before that send.
        const askedAt = Date.now() / 1000
        const page = await api.page(inbox, chat, cursor)
        if (flight.current !== active) return
        if (page.ok) {
          const returnedAt = Date.now() / 1000
          setPage((previous) => mergePage(previous, page.value, askedAt, returnedAt, cursor))
        } else {
          take(page.code)
          if (page.code === 'revoked' || page.code === 'not_yours') return
        }
        before = undefined
      } while (active.refresh)
    } catch {
      if (flight.current === active) take('unavailable')
    } finally {
      if (flight.current === active) {
        flight.current = null
        setReading(false)
      }
    }
  }, [api, inbox, chat, take])

  // Every turn sent to this chat, from this window, another one or before a relaunch (main keeps them).
  const pageUserTexts = useMemo(() => ownUserTexts(newest, owner.guestId), [newest, owner.guestId])
  // Rows kept from earlier pages: a busy chat's refresh can push a turn's own message off the newest page.
  const retainedUserTexts = useMemo(() => {
    const onNewest = new Set(newest.map((m) => m.id))
    return ownUserTexts(messages.filter((m) => !onNewest.has(m.id)), owner.guestId)
  }, [messages, newest, owner.guestId])
  const pageNewestAt = useMemo(() => newest.reduce((at, m) => Math.max(at, m.at), 0), [newest])
  // The turn started from a new chat on screen: its accept may name its chat before the screen switches,
  // so the row keeps drawing (and stays the watched chat) until the switch.
  const [newChatTurn, setNewChatTurn] = useState<string | null>(null)
  const [newTurn, setNewTurn] = useState<string | null>(null)
  useEffect(() => {
    if (chat && chat !== 'new') {
      setNewChatTurn(null)
      return
    }
    const fresh = [...turns.values()].filter((row) => !row.gone && row.chat === 'new' && row.bot === bot.id && !refusedTurn(row.snapshot.state))
    if (fresh.length) setNewChatTurn(fresh.at(-1)!.snapshot.turn)
  }, [turns, chat, bot.id])
  const historyState = useMemo(() => ({ claims: new Map<number, string>(), retries: new Map<string, number>() }), [inbox, chat])
  const { rows, claims, hidden } = useMemo(() => {
    const claims = new Map<number, string>()
    for (const message of messages) {
      const claimant = historyState.claims.get(message.id) ?? message.retiredBy
      if (claimant) claims.set(message.id, claimant)
    }
    const hidden = new Set<number>()
    const rows = chatTurns(turns, chat, bot.id, pageUserTexts, pageNewestAt, newChatTurn ?? newTurn, retainedUserTexts,
      { messages, earlier, readAt, claims, hidden })
    return { rows, claims, hidden }
  }, [turns, chat, bot.id, pageUserTexts, pageNewestAt, newChatTurn, newTurn, retainedUserTexts, messages, earlier, readAt, historyState])
  useLayoutEffect(() => {
    historyState.claims = claims
    const awaiting = new Map<string, number>()
    for (const { snapshot } of rows) {
      if (snapshot.state.kind === 'done' && (snapshot.text || snapshot.files?.length || snapshot.cards)) {
        awaiting.set(snapshot.turn, historyState.retries.get(snapshot.turn) ?? 5)
      }
    }
    historyState.retries = awaiting
  }, [historyState, claims, rows])
  // A refused not_yours/revoked new-chat turn that was already there when this chat opened belongs to an
  // earlier attempt; only one refused while this chat is open closes it.
  const [staleRefused] = useState(() => new Set([...turns.values()]
    .filter((row) => row.chat === 'new' && row.bot === bot.id && refusedTurn(row.snapshot.state)).map((row) => row.snapshot.turn)))
  // A turn the owner refused as not ours (or revoked): close the chat as an immediate refusal does.
  const refused = useMemo(() => {
    if (chat && chat !== 'new') return rows.some((row) => refusedTurn(row.snapshot.state))
    return [...turns.values()].some((row) => !row.gone && refusedTurn(row.snapshot.state) && row.bot === bot.id
      && !staleRefused.has(row.snapshot.turn)
      && (row.chat === 'new' || row.snapshot.turn === newTurn || row.snapshot.turn === newChatTurn))
  }, [rows, turns, chat, bot.id, newTurn, newChatTurn, staleRefused])
  useEffect(() => {
    if (refused) onClosed?.()
  }, [refused, onClosed])
  // A reply that finishes is read back from the page, so the chat shows what the owner keeps.
  const closedCount = useMemo(() => [...turns.values()].filter((row) => row.chat === chat && isClosed(row.snapshot.state)).length, [turns, chat])

  useEffect(() => { void load() }, [inbox, chat, closedCount]) // eslint-disable-line react-hooks/exhaustive-deps
  // A reminder written into this chat as a message while it's open: read the page again.
  useEffect(() => {
    const onRefresh = (event: Event) => {
      const detail = (event as CustomEvent<{ owner: string; chat: string }>).detail
      if (detail?.owner === inbox && chat && detail?.chat === chat) void load()
    }
    window.addEventListener(GUEST_CHAT_REFRESH_EVENT, onRefresh)
    return () => window.removeEventListener(GUEST_CHAT_REFRESH_EVENT, onRefresh)
  }, [inbox, chat, load])
  // This chat is on screen: its replies don't notify while the window has focus.
  useEffect(() => {
    const pending = chat === null || chat === 'new' ? newChatTurn ?? newTurn : null
    Object.assign(guestOnScreen, { owner: inbox, bot: bot.id, chat, turn: pending })
    return () => {
      if (guestOnScreen.owner === inbox && guestOnScreen.bot === bot.id && guestOnScreen.chat === chat) {
        Object.assign(guestOnScreen, { owner: null, bot: null, chat: null, turn: null })
      }
    }
  }, [inbox, bot.id, chat, newChatTurn, newTurn])
  useEffect(() => {
    if (shared !== null || !chat || chat === 'new') return
    let stale = false
    const ask = async () => {
      const outcome = await window.conduit.guest.chats(inbox, bot.id)
      const row = outcome.ok ? outcome.value.find((r) => r.id === chat) : undefined
      if (!stale && row) setLearned(!row.mine)
    }
    void ask()
    const timer = setInterval(() => void ask(), SHARED_REFRESH_MS)
    return () => { stale = true; clearInterval(timer) }
  }, [shared, chat, inbox, bot.id])
  useEffect(() => {
    if (shared === false || !chat) return
    const timer = setInterval(() => void load(), SHARED_REFRESH_MS)
    return () => clearInterval(timer)
  }, [shared, chat, load])
  // "Taking a moment" turns on by the clock, not by a new envelope.
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now())
      if (!chat || chat === 'new' || flight.current) return
      let refresh = false
      for (const [turn, remaining] of historyState.retries) {
        if (remaining <= 0) continue
        historyState.retries.set(turn, remaining - 1)
        refresh = true
      }
      if (refresh) void load()
    }, 1000)
    return () => clearInterval(timer)
  }, [chat, historyState, load])
  // A microphone that couldn't start says why, as the main composer does.
  useEffect(() => {
    if (recorder.error === 'denied') setNotice(t("CollaborativeIA can't use the microphone. Allow it for CollaborativeIA in your computer's privacy settings, then try again."))
    else if (recorder.error === 'missing') setNotice(t('No microphone found.'))
    else if (recorder.error) setNotice(recorder.error)
  }, [recorder.error])
  // How much of a send's files has been stored, until all of them are (or it is cancelled).
  useEffect(() => {
    if (!api.onSendProgress) return
    return api.onSendProgress((event) => {
      // Only a send this chat started shows here; another window's or chat's doesn't.
      if (event.owner !== inbox || !activeSends.current.has(event.sendId)) return
      setProgress(event.done >= event.total ? null : { sendId: event.sendId, done: event.done, total: event.total, name: event.name })
    })
  }, [api, inbox])

  // A new chat's send that stopped waiting for its accept: a late accept names this chat.
  useEffect(() => {
    if (!newTurn || (chat && chat !== 'new')) return
    const named = turns.get(newTurn)?.chat
    if (!named || named === 'new') return
    setNewTurn(null)
    nameChat(named)
  }, [turns, newTurn, chat, nameChat])

  const running = useMemo(() => [...rows].reverse().find((row) => !isClosed(row.snapshot.state))?.snapshot.turn ?? null, [rows])
  const retried = useMemo(() => new Set([...turns.values()].flatMap((row) => (row.retryOf ? [row.retryOf] : []))), [turns])

  /** Sends; false when refused (the refusal's words show). The message shows at once, from main. */
  async function send(text: string, retryOf: string | null = null, uploads: string[] = [], voice: { upload: string; words?: string } | null = null,
    call?: { marker: string; live?: { call: string; delegation: string }; sent?: (turn: string) => void }): Promise<boolean> {
    if (inFlight.current > 0 || (calling && !call)) return false
    inFlight.current += 1
    const sendId = `${sendPrefix.current}-${(sendSeq.current += 1)}`
    activeSends.current.add(sendId)
    setSending((n) => n + 1)
    setNotice(null)
    try {
      const outcome = call?.live ? await api.liveSend(inbox, chat ?? 'new', bot.id, text, call.marker, call.live.call, call.live.delegation)
        : call ? await api.classicSend(inbox, chat ?? 'new', bot.id, text, call.marker)
        : await api.send(inbox, chat ?? 'new', bot.id, text, retryOf, uploads, voice, sendId)
      if (!outcome.ok) {
        take(outcome.code)
        return false
      }
      call?.sent?.(outcome.value.turn)
      if (outcome.value.chat !== 'new' && outcome.value.chat !== chat) {
        nameChat(outcome.value.chat)
      } else if (outcome.value.chat === 'new') setNewTurn(outcome.value.turn)
      return true
    } finally {
      inFlight.current -= 1
      activeSends.current.delete(sendId)
      setSending((n) => Math.max(0, n - 1))
      setProgress((now) => (now?.sendId === sendId ? null : now))
    }
  }

  async function submit() {
    const text = draft.trim()
    if ((!text && !staged.length && !stagedVoice) || running || inFlight.current > 0 || pending) return
    const files = staged
    const voice = stagedVoice
    setDraft('')
    draftRef.current = ''
    // Now, not with the next redraw: a chat closed at once must not open with words it sent.
    setBoxWords(placeOf(chatRef.current), '')
    setStaged([])
    setStagedVoice(null)
    // The sending message's files (and voice) still count against the cap, so a refusal can put them all back.
    // Added and taken off the count rather than written over it: a voice send may still be staging (and
    // counting) while this message goes, and its own finally must not subtract from the wrong number.
    const sendingCount = files.length + (voice ? 1 : 0)
    setSendingFiles((n) => n + sendingCount)
    const going = [...files.map((f) => f.upload), ...(voice ? [voice.upload] : [])]
    for (const upload of going) outgoing.current.add(upload)
    try {
      // Refused (busy, too long, a file the owner didn't take, unavailable): the files go back to send
      // again. So do the words, into an empty box; one with the next message begun is left alone, and
      // they wait above it. A chat closed meanwhile has them when it's opened again.
      if (!(await send(text, null, files.map((f) => f.upload), voice ? { upload: voice.upload } : null))) {
        if (mounted.current && !draftRef.current) setDraft(text)
        else keepUnsentWords(placeOf(chatRef.current), text)
        // The failed message's files back, ahead of any picked meanwhile.
        setStaged((now) => [...files, ...now.filter((f) => !files.some((g) => g.upload === f.upload))])
        if (voice) {
          // A newer recording kept meanwhile stays; this one's staged copy goes.
          const newer = stagedVoiceRef.current
          if (newer && newer.upload !== voice.upload) void api.unstage(inbox, voice.upload)
          else setStagedVoice((now) => now ?? voice)
        }
      }
    } finally {
      for (const upload of going) outgoing.current.delete(upload)
      setSendingFiles((n) => Math.max(0, n - sendingCount))
      if (going.length) void readStaged()
    }
  }

  function putBack() {
    const text = takeUnsentWords(placeOf(chatRef.current))
    if (text === null) return
    setDraft((now) => joinWords(now, text))
    box.current?.focus()
  }

  function leaveOut(why: string) {
    setNotice(why)
    setLeftOut((n) => n + 1)
  }

  /** Keeps files picked, pasted or dropped for the next send. True when every one was kept. */
  async function addFiles(list: readonly File[]): Promise<boolean> {
    if (!canAttach || !list.length) return false
    setNotice(null)
    let all = true
    if (staged.length + sendingFiles + pending + (stagedVoice ? 1 : 0) + list.length > MAX_FILES_PER_SEND) {
      leaveOut(tooManyFilesMessage())
      return false
    }
    for (const file of list) {
      if (file.size > MAX_FILE_BYTES) {
        leaveOut(stageErrorMessage('too_large', bot.name, owner.ownerName))
        all = false
        continue
      }
      setPending((n) => n + 1)
      try {
        const kept = await stage(file.name || 'file', file.type || 'application/octet-stream', await blobToBase64(file))
        if (kept.ok) setStaged((rows) => [...rows.filter((row) => row.upload !== kept.value.upload), kept.value])
        else {
          leaveOut(stageErrorMessage(kept.code, bot.name, owner.ownerName))
          all = false
        }
      } finally {
        setPending((n) => n - 1)
      }
    }
    return all
  }

  /**
   * Text that would make a message too long to send never goes in the box: it goes as a text file,
   * as a picked one would, or is left out and the notice says why. Short text always goes in.
   * True when it was taken here; Send waits while the file is being kept. A drop goes in at the
   * pointer and replaces nothing, so it passes no selection.
   */
  function takesLongText(added: string, from: number, to: number): boolean {
    if (added.length <= LONG_PASTE_CHARACTERS || fitsMessage(draft.slice(0, from) + added + draft.slice(to))) return false
    if (!canAttach) {
      leaveOut(pasteLeftOutMessage())
      return true
    }
    const before = draft
    void addFiles([new File([added], pastedTextName(), { type: 'text/plain' })]).then((kept) => {
      // A paste replaces what was selected, once it's kept and unless the words changed meanwhile.
      if (!kept || from === to) return
      setDraft((now) => (now === before ? before.slice(0, from) + before.slice(to) : now))
    })
    return true
  }

  function unstage(file: GuestStagedRow) {
    setStaged((rows) => rows.filter((row) => row.upload !== file.upload))
    void api.unstage(inbox, file.upload)
  }

  function onPaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    const files = [...event.clipboardData.files]
    if (canAttach && files.length) {
      event.preventDefault()
      void addFiles(files)
      return
    }
    const { selectionStart, selectionEnd } = event.currentTarget
    if (takesLongText(event.clipboardData.getData('text/plain'), selectionStart, selectionEnd)) event.preventDefault()
  }

  /** The box's own words dragged within it, which add nothing. */
  const ownDrag = useRef(false)

  function onTextDrop(event: DragEvent<HTMLTextAreaElement>) {
    if (ownDrag.current || event.dataTransfer.files.length) return
    if (takesLongText(event.dataTransfer.getData('text/plain'), 0, 0)) event.preventDefault()
  }

  function onDrop(event: DragEvent<HTMLDivElement>) {
    if (!canAttach || !event.dataTransfer.files.length) return
    event.preventDefault()
    void addFiles([...event.dataTransfer.files])
  }

  /** Stages a recording and sends it as a voice message; a refused send keeps it in the box to send again. */
  async function sendVoice(recording: Recording): Promise<boolean> {
    // The voice send counts against the files-per-send cap while it runs (like submit's sendingFiles).
    setSendingFiles((n) => n + 1)
    recordings.current += 1
    try {
      const extension = recording.mime.includes('ogg') ? 'ogg' : recording.mime.includes('mp4') ? 'm4a' : 'webm'
      const kept = await stage(voiceFileName(extension), recording.mime, await blobToBase64(recording.blob), true)
      if (!kept.ok) {
        setNotice(stageErrorMessage(kept.code, bot.name, owner.ownerName))
        return false
      }
      if (!(await send('', null, [], { upload: kept.value.upload }))) {
        const previous = stagedVoiceRef.current
        if (previous && previous.upload !== kept.value.upload) void api.unstage(inbox, previous.upload)
        // A refused recording comes back to the box only while the box still fits under the cap: the
        // staged files, the ones still being staged and the files of a send in flight (which may come
        // back if it is refused), plus this recording. sendingFiles already counts this voice.
        if (stagedRef.current.length + pendingRef.current + sendingFilesRef.current > MAX_FILES_PER_SEND) {
          void api.unstage(inbox, kept.value.upload)
          setNotice(tooManyFilesMessage())
          return false
        }
        setStagedVoice(kept.value)
        return false
      }
      // Sent: the newer recording replaces the refused one, in the box too.
      const older = stagedVoiceRef.current
      if (older && older.upload !== kept.value.upload) {
        void api.unstage(inbox, older.upload)
        setStagedVoice((now) => (now?.upload === older.upload ? null : now))
      }
      return true
    } finally {
      recordings.current -= 1
      setSendingFiles((n) => Math.max(0, n - 1))
    }
  }

  /** The microphone: the recording goes as a voice message, and the owner's Hermes hears its words. */
  async function toggleRecording() {
    if (!recorder.recording) {
      if (running) return setNotice(t('Voice messages send once the reply has finished.'))
      if (inFlight.current > 0) return setNotice(t('Wait for the message to send.'))
      await recorder.start({ onCapped: (recording) => void sendVoice(recording) })
      return
    }
    const recording = await recorder.stop()
    if (!recording) return
    await sendVoice(recording)
  }

  async function stop() {
    if (!running) return
    const outcome = await api.stop(inbox, running)
    if (!outcome.ok) take(outcome.code)
  }

  async function retry(row: GuestTurnRow) {
    if (retried.has(row.snapshot.turn) || inFlight.current > 0) return
    const lines = retryToolLines(row.snapshot, bot.name)
    if (lines.length && !(await ask([t('Try again anyway?'), ...lines].join('\n'), { confirm: t('Retry') }))) return
    await send(row.text, row.snapshot.turn)
  }

  async function answer(turn: string, prompt: GuestPrompt, choice: string) {
    const outcome = await api.answer(inbox, turn, prompt.id, choice)
    if (!outcome.ok) take(outcome.code)
  }

  const bottom = useRef<HTMLDivElement>(null)
  useEffect(() => bottom.current?.scrollIntoView?.({ block: 'end' }), [messages.length, rows])
  // Why something didn't go, or a paste was left out, is under the last message: brought into view.
  useEffect(() => {
    if (notice) bottom.current?.scrollIntoView?.({ block: 'end' })
  }, [notice, leftOut])

  function onKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      void submit()
    }
  }

  return (
    <div className="guest-chat">
      <header className="guest-chat-header">
        <h2>{bot.name}</h2>
        {shared ? <span className="guest-chip">{t('Shared with {owner}', { owner: ownerLabel(owner.ownerName) })}</span> : null}
      </header>
      <div className="guest-chat-body">
        {messages.filter((message) => !hidden.has(message.id)).map((message) => (
          <Fragment key={message.id}>
            {earlier.has(message.id) ? <button className="link-button" type="button" disabled={reading} onClick={() => void load(message.id)}>{t('Show earlier messages')}</button> : null}
            <GuestMessage message={message} owner={owner} onFollowUp={calling || running || sending > 0 ? undefined : (text) => void send(text)} />
          </Fragment>
        ))}
        {rows.map((row) => (
          <GuestTurn key={row.snapshot.turn} row={row} bot={bot} owner={inbox} now={now} retried={retried.has(row.snapshot.turn)}
            onFollowUp={calling || running || sending > 0 ? undefined : (text) => void send(text)}
            onRetry={calling ? undefined : () => void retry(row)} onCheckAgain={(after) => void api.sync(inbox, row.snapshot.turn, after)}
            onAnswer={(prompt, choice) => void answer(row.snapshot.turn, prompt, choice)} />
        ))}
        {notice ? <div className="error-text" role="alert">{notice}</div> : null}
        <div ref={bottom} />
      </div>
      {unsent.length && !calling ? (
        <div className="guest-unsent" role="group" aria-label={t('Not sent')}>
          <div className="guest-unsent-text">
            <span className="hint">{t('Not sent')}</span>
            <p>{unsent.map((words) => words.slice(0, 200)).join('\n').slice(0, 200)}</p>
          </div>
          <button type="button" className="link-button" onClick={putBack}>{t('Put back')}</button>
          <button type="button" className="icon-button" onClick={() => takeUnsentWords(placeOf(chat))} aria-label={t('Remove')} title={t('Remove')}><Icon name="close" /></button>
        </div>
      ) : null}
      {staged.length || stagedVoice || pending ? (
        <div className="guest-staged" aria-label={t('Files to send')}>
          {staged.map((file) => (
            <span key={file.upload} className="guest-staged-file">
              <Icon name={file.kind === 'image' ? 'image' : file.kind === 'audio' ? 'audio' : file.kind === 'video' ? 'video' : 'file'} />
              <span className="guest-file-name">{displayName(file.name)}</span>
              <span className="hint">{guestFileSize(file.size)}</span>
              <button type="button" className="icon-button" onClick={() => unstage(file)} aria-label={t('Remove {name}', { name: displayName(file.name) })} title={t('Remove')}><Icon name="close" /></button>
            </span>
          ))}
          {stagedVoice ? (
            <span className="guest-staged-file">
              <Icon name="audio" />
              <span className="guest-file-name">{stagedVoice.name}</span>
              <span className="hint">{guestFileSize(stagedVoice.size)}</span>
              <button type="button" className="icon-button" onClick={() => { setStagedVoice(null); void api.unstage(inbox, stagedVoice.upload) }} aria-label={t('Remove {name}', { name: stagedVoice.name })} title={t('Remove')}><Icon name="close" /></button>
            </span>
          ) : null}
          {pending ? <span className="hint">{t('Adding…')}</span> : null}
        </div>
      ) : null}
      {progress ? (
        <div className="guest-sending" role="status">
          <span className="hint">{t('Sending {name}… {percent}%', { name: displayName(progress.name), percent: Math.min(100, Math.round((progress.done / progress.total) * 100)) })}</span>
          <button type="button" className="link-button" onClick={() => void api.cancelSend?.(inbox, progress.sendId)}>{t('Cancel')}</button>
        </div>
      ) : null}
      {recorder.recording ? (
        <div className="voice-strip" role="status">
          <span className="voice-dot" />
          <span className="voice-time">{durationLabel(recorder.elapsed)}</span>
        </div>
      ) : null}
      {calling === 'live' ? <GuestLiveBar owner={inbox} bot={bot.id} botName={bot.name} stop={running ? stop : undefined} close={() => setCalling(null)}
        request={(words, marker, id, delegation) => send(words, null, [], null, { marker, live: { call: id, delegation } })} />
        : calling ? <GuestClassicBar owner={inbox} bot={bot.id} turns={turns} stop={stop} close={() => setCalling(null)}
        send={async (words, marker) => {
          let turn: string | undefined
          await send(words, null, [], null, { marker, sent: id => { turn = id } })
          return turn
        }} /> : <div className="guest-composer" onDragOver={canAttach ? (event) => event.preventDefault() : undefined} onDrop={onDrop}>
        {canAttach ? (
          <>
            <input ref={picker} type="file" multiple hidden tabIndex={-1} aria-label={t('Attach files')} onChange={(event) => {
              const files = [...(event.target.files ?? [])]
              event.target.value = ''
              void addFiles(files)
            }} />
            <button type="button" className="icon-button" onClick={() => picker.current?.click()} aria-label={t('Attach files')} title={t('Attach files')}><Icon name="paperclip" /></button>
            <ScreenshotButton className="icon-button" onStart={() => picture => void addFiles([picture])} onFailed={setNotice} />
          </>
        ) : null}
        <textarea ref={box} rows={1} value={draft} onChange={(event) => setDraft(event.target.value)} onKeyDown={onKey} onPaste={onPaste}
          onDrop={onTextDrop} onDragStart={() => { ownDrag.current = true }} onDragEnd={() => { ownDrag.current = false }}
          placeholder={t('Message {bot}', { bot: bot.name })} aria-label={t('Message {bot}', { bot: bot.name })} />
        {canAttach && (!running || recorder.recording) ? (
          <button type="button" className={`icon-button${recorder.recording ? ' recording' : ''}`} onClick={() => void toggleRecording()}
            aria-label={recorder.recording ? t('Send voice message') : t('Record a voice message')}
            title={recorder.recording ? t('Send voice message') : t('Record a voice message')}><Icon name="mic" /></button>
        ) : null}
        {running ? (
          <button type="button" className="guest-send" onClick={() => void stop()} aria-label={t('Stop')} title={t('Stop')}><Icon name="stop" /></button>
        ) : (
          <button type="button" className="guest-send" onClick={() => void submit()} disabled={(!draft.trim() && !staged.length && !stagedVoice) || sending > 0 || pending > 0}
            aria-label={t('Send')} title={t('Send')}><Icon name="send" /></button>
        )}
      </div>}
    </div>
  )
}

function GuestMessage({ message, owner, onFollowUp }: { message: GuestMessageRow; owner: GuestOwner; onFollowUp?: (text: string) => void }) {
  const author = message.role === 'user' ? authorName(message, owner) : null
  return (
    <div className={`guest-message ${message.role === 'user' ? 'user' : 'bot'}`}>
      {author ? <div className="guest-author">{author}</div> : null}
      {/* Everything here comes from someone else's Hermes: drawn as outside text, nothing fetched or run. */}
      {message.text ? <Markdown text={message.text} sent /> : null}
      <GuestFiles owner={owner.inbox} files={message.files ?? []} missingPictures={message.missingPictures ?? 0} />
      <GuestCards cards={message.cards} onFollowUp={onFollowUp} />
      {message.truncated ? <p className="hint">{t("(shortened: open on {owner}'s computer for the rest)", { owner: ownerLabel(owner.ownerName) })}</p> : null}
    </div>
  )
}

export function GuestTurn({ row, bot, owner, now, retried, onRetry, onCheckAgain, onAnswer, onFollowUp }: {
  /** `wordsOnPage`: the page above already shows the message, so only the reply is drawn. */
  row: GuestTurnRow & { wordsOnPage?: boolean }
  bot: GuestBotRow
  /** The owner's inbox, for the reply's files. */
  owner?: string
  onFollowUp?: (text: string) => void
  now: number
  /** A retry of this turn was sent already: no second Retry. */
  retried: boolean
  onRetry?: () => void
  onCheckAgain: (after: number) => void
  onAnswer: (prompt: GuestPrompt, choice: string) => void
}) {
  // Main's clock is in seconds.
  const view = replyView(row.snapshot, row.sentAt * 1000, now, bot.name)
  const prompt = row.snapshot.openPrompt ?? null
  return (
    <>
      {row.wordsOnPage ? null : (
        <div className="guest-message user">
          <div className="guest-author">{t('You')}</div>
          {row.text ? <Markdown text={row.text} sent /> : null}
          {row.files?.length || row.voice ? (
            <p className="hint">{[...(row.files ?? []).map((f) => displayName(f.name)), ...(row.voice ? [t('Voice message')] : [])].join(' · ')}</p>
          ) : null}
        </div>
      )}
      <div className="guest-message bot">
        {view.kind === 'moment' ? <p className="hint">{t('{bot} is taking a moment…', { bot: bot.name })}</p> : null}
        {view.kind === 'arriving' ? (view.text ? <StreamingMarkdown text={view.text} sent /> : <span className="guest-dots" aria-hidden>…</span>) : null}
        {view.kind === 'checking' ? (
          <>
            {view.text ? <Markdown text={view.text} sent /> : null}
            <p className="hint">
              {t('Checking on this reply…')}{' '}
              <button className="link-button" type="button" onClick={() => onCheckAgain(row.snapshot.lastContiguous)}>{t('Check again')}</button>
            </p>
          </>
        ) : null}
        {view.kind === 'done' ? (
          <>
            {view.text ? <Markdown text={view.text} sent /> : null}
            {owner ? <GuestFiles owner={owner} files={row.snapshot.files ?? []} /> : null}
            <GuestCards cards={row.snapshot.cards} onFollowUp={onFollowUp} />
          </>
        ) : null}
        {view.kind === 'didnt-finish' ? (
          <>
            {view.text ? <Markdown text={view.text} sent /> : null}
            <p className="hint">{view.notice ?? t("This reply didn't finish.")}</p>
            {view.tools.map((line) => <p key={line} className="hint">{line}</p>)}
            {!retried && onRetry ? <button className="secondary" type="button" onClick={onRetry}>{row.classic ? t('Retry as text') : t('Retry')}</button> : null}
          </>
        ) : null}
        {view.kind === 'refused' ? <p className="hint">{view.words}</p> : null}
        {prompt ? <GuestPromptCard prompt={prompt} onAnswer={(choice) => onAnswer(prompt, choice)} /> : null}
      </div>
    </>
  )
}

export function GuestPromptCard({ prompt, onAnswer }: { prompt: GuestPrompt; onAnswer: (choice: string) => void }) {
  const [text, setText] = useState('')
  if (prompt.kind === 'approval') {
    return (
      <div className="guest-prompt">
        <div className="guest-prompt-label">{t('APPROVAL NEEDED')}</div>
        <p>{prompt.text}</p>
        <p className="hint">{t("You started this, so it's yours to approve.")}</p>
        <div className="guest-prompt-actions">
          <button className="primary" type="button" onClick={() => onAnswer('once')}>{t('Allow once')}</button>
          {offersAlways(prompt) ? <button className="secondary" type="button" onClick={() => onAnswer('always')}>{t('Always allow')}</button> : null}
          <button className="secondary danger" type="button" onClick={() => onAnswer('deny')}>{t('Deny')}</button>
        </div>
      </div>
    )
  }
  return (
    <div className="guest-prompt">
      <p>{prompt.text}</p>
      {prompt.choices.length ? (
        <div className="guest-prompt-actions">
          {prompt.choices.map((choice) => <button key={choice} className="secondary" type="button" onClick={() => onAnswer(choice)}>{choice}</button>)}
        </div>
      ) : (
        <div className="guest-prompt-actions">
          <input value={text} onChange={(event) => setText(event.target.value)} placeholder={t('Your answer')} aria-label={t('Your answer')} />
          <button className="primary" type="button" disabled={!text.trim()} onClick={() => onAnswer(text.trim())}>{t('Send')}</button>
        </div>
      )}
    </div>
  )
}
