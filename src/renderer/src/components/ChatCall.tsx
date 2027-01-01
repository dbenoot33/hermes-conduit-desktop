import { CallPetProfile } from './CallPet'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { t } from '@shared/i18n'
import type { PendingRequest } from '@shared/ipc'
import { VOICE_MODE_EVENT, VOICE_MODE_STORAGE_KEY, setVoiceMode, voiceMode, type VoiceMode } from '../state/gptLive'
import { AFTER_CALL_STALL_MS, afterCallStep, afterFailedSend, callChatId, leftByCall, type AfterCall } from '../state/afterCall'
import { consented, isLive } from '../state/consent'
import type { CallResume } from '../state/voiceSave'
import { newCallId } from '../state/voiceSave'
import { adoptJob, callEndedJob, jobTitle } from '../state/voiceJobs'
import { CALL_CONTEXT_MARKER, modelWords } from '../state/requestWords'
import { ChatReportTracker, MAX_REPORTS, type ChatReport } from '../state/chatReports'
import { sendWorkstreamRequest, workstreamForChat, workstreamSpokenLine, WORKSTREAM_CALL_UNKNOWN, type WorkstreamSendResult } from '../state/workstreamCall'
import type { WorkSnapshot } from '../state/work'
import type { CallTranscript } from '../state/voiceCalls'
import { dataUrlBlob, type CallPicture, type PictureKind, type PictureNote } from '../state/callPicture'
import { modelFrame, stageFile } from '../state/picture'
import { archiveClassicChat, tagVoiceSession } from '../state/voiceList'
import { useCallPresence } from '../state/rings'
import { lastFailureOf, readableReplyOf, settledReplyOf } from '../state/transcriptReads'
import { SEND_REFUSED } from '../state/slash'
import { TranscriptStore, useTranscriptValue } from '../state/transcriptStore'
import { emptyTranscript, type TranscriptItem } from '../state/transcript'
import type { ContextWindow } from '../state/context'
import { callWantsSideChat, continuingSideChat, homeLines, rememberedSideChat, rememberSideChat, sideChatContextBlock, sideChatWords, type SideChatScope } from '../state/callSideChat'
import { CallChatBridge, type CallChatData } from './CallChatBridge'
import type { StagedAttachment } from '../state/attachments'
import type { HeaderCall } from './ChatHeader'
import { VoiceModeCapsule } from './VoiceModeCapsule'
import { useVoiceModeChoices } from '../state/voiceModeAvailability'
import { CallPictureControls } from './CallPictureControls'
import { ProviderConsentSheet } from './ProviderConsent'
import { gptLiveMemory, type MemoryGrant } from '../state/gptLiveMemory'
import { GptLiveCall } from './GptLiveCall'
import { GeminiLiveCall } from './GeminiLiveCall'
import { GrokLiveCall } from './GrokLiveCall'
import { LocalLiveCall } from './LocalLiveCall'
import { VoiceCall } from './VoiceCall'
import type { CallBrief } from '../state/callBrief'

const NO_ITEMS: TranscriptItem[] = []
/** A side chat's transcript before its bridge draws. */
const EMPTY_SIDE_STORE = new TranscriptStore(emptyTranscript)
/** How long a side chat call's request waits for the side chat's bridge to draw. */
const SIDE_BRIDGE_WAIT_MS = 3000

const turnsOf = (items: TranscriptItem[]) =>
  items.flatMap((item): { role: 'user' | 'assistant'; text: string }[] =>
    item.kind === 'user' || item.kind === 'assistant' ? [{ role: item.kind, text: item.text }] : []
  )

export interface ChatCallOptions {
  /** The chat's profile and stored id (null for a new chat, which a call's first message makes). */
  profile: string | undefined
  chatId: string | null
  liveId: string | null | undefined
  connected: boolean
  /** Chat windows that leave calls to the main window do not need to check voice modes. */
  showVoiceModePicker?: boolean
  store: TranscriptStore
  running: boolean
  /** Counts the chat's finished turns, so the call hears each reply end. */
  turnsDone: number
  onStop: () => void
  /** Local Live's correction of what it heard, put in the chat's transcript. */
  onCorrected: (text: string, redirected?: boolean) => void
  /** A notice for the person: the main window's dialog, or a chat page's notice line. */
  tell: (message: string) => void
  /** How full the chat's context is, when it's the chat on screen: a long chat's call runs in a side chat. */
  context?: ContextWindow | null
  /** The dashboard the chat is on and its session rules, for a long chat's side chat. */
  host: string
  /** The selection for a new call, while the old target may still own draining work. */
  startScope?: SideChatScope
  sessionAuthority: boolean
  /** The chat's title, which the side chat's first request names. */
  title?: string
  /**
   * Whether the bot's pet shows by the call's bars: only for a chat on the dashboard on screen, whose pets
   * Conduit reads (a kept dashboard's socket takes no pet calls).
   */
  pets?: boolean
  /** The bot's work, so a call kept with a workstream's chat sends its requests into that workstream (workstreamCall.ts). */
  workSnapshot?: WorkSnapshot | null
  /** Whether the chat is its bot's Bot Chat, whose coordinator reports the call speaks (chatReports.ts). */
  botChat?: boolean
  /** Whether the chat's history is still opening; the report baseline waits for it. */
  chatLoading?: boolean
}

/** What the call's screen reads that the chat makes later in its render: its open requests and its send. */
export interface ChatCallView {
  requests: PendingRequest[]
  /** Every chat's open requests: a side chat call's come from its side chat. */
  everyRequest?: PendingRequest[]
  /** The chat's send: a call's words go as the user's, spoken, taking the chat over. */
  onSend: (text: string, attachments: StagedAttachment[], options: { takeOver?: boolean; spoken?: boolean }) => Promise<boolean | string | void>
}

export interface ChatCallState {
  calling: boolean
  /** The running call's mode (Classic after a live mode failed). */
  mode: VoiceMode
  /** The mode the next call takes, picked beside the call button or in Settings > Voice. */
  nextMode: VoiceMode
  /** Starts a call in the mode Settings > Voice has, or ends the one running. */
  toggle: () => void
  /**
   * Starts a call in the mode Settings > Voice has (a wake phrase, a ring answered: its id goes with the call's save).
   * `scheduled`: the ring came from a scheduled job's run, whose chat takes no messages (hermes-conduit issue 4376).
   */
  start: (ringId?: string, scheduled?: boolean, brief?: CallBrief | null) => void
  end: () => void
  /** A saved call's Resume: a live call in its chat that continues it, on the mode picked now. */
  resume: (callId: string, call: CallTranscript) => void
  /** What the ended call left unsent is still waiting on its chat. */
  afterCall: boolean
  /** The Call pill's controls, for the chat's header. */
  header: HeaderCall
  /** The call's screen, drawn over the chat while it runs; null otherwise. */
  view: (late: ChatCallView) => ReactNode
}

/**
 * A chat's voice call, wherever the chat is drawn: the main window's chat
 * pane, or another combined dashboard's chat docked there, whose call runs in
 * its own page and so reads and sends through that dashboard (Eric,
 * 2026-11-22). Its mode, consent, a picture shown on it, Resume, Classic's
 * own chat filed under Voice, and the call presence its dashboard holds.
 * A call is the chat's: it keeps running while another chat opens, and its
 * words and replies stay in that chat.
 */
export function useChatCall(options: ChatCallOptions): ChatCallState {
  const { profile, chatId, liveId, connected, store, running, turnsDone, onStop, onCorrected, tell, context, host, sessionAuthority, title, botChat = false, chatLoading = false } = options
  // The chat's send and requests as its last render drew the call (view below).
  const late = useRef<ChatCallView | null>(null)
  const [calling, setCalling] = useState(false)
  // A new peer, UI remount or mode change is not fresh consent. Freeze the
  // setting before the provider prompt and never resample it mid-call.
  const memoryGrant = useRef<MemoryGrant | undefined>(undefined)
  const captureSharing = () => {
    const target = options.startScope ?? { host, profile }
    memoryGrant.current = gptLiveMemory(target.host, target.profile).capture()
  }
  const workNow = useRef<WorkSnapshot | null | undefined>(options.workSnapshot)
  workNow.current = options.workSnapshot
  // The chat this call is kept with: a short call's chat, a long call's home; none for a scheduled run's own chat.
  const keepChatNow = useRef<string | null>(null)
  // Reports the Bot Chat drew during the call, for the live model to relay once quiet.
  const [reports, setReports] = useState<ChatReport[]>([])
  const [reportEpoch, setReportEpoch] = useState(0)
  const reportTracker = useRef<ChatReportTracker | null>(null)
  // The call id whose end was told to the plugin, so a hang-up tells it once.
  const endedCall = useRef<string | null>(null)
  // A side chat's id, kept ref-side for the adopt that names it as the call's own.
  const sideIdNow = useRef<string | null>(null)
  // The side chat adopted for this call, so later requests don't adopt it again.
  const sideAdopted = useRef<string | null>(null)
  // The call's mode, read as it starts: Settings > Voice, or Classic after a GPT-Live call failed.
  const [callMode, setCallMode] = useState<VoiceMode>('classic')
  // A live mode asks once before sending the call to its company; Allow redraws with the call.
  const [, setConsentGiven] = useState(0)
  const asksConsent = calling && isLive(callMode) && !consented(callMode)
  // Resume call, from a saved call's card: a live call in its chat that continues it, on the mode picked now.
  const [resume, setResume] = useState<CallResume | null>(null)
  // The call's own id: shared by its voice save and its jobs' adoption, reset for a new call.
  const callId = useRef(resume?.callId ?? newCallId())
  // The ring of a call from Hermes this call answers: its save hands the chat what was said (notifier#1205).
  const [ringId, setRingId] = useState<string | null>(null)
  // That ring came from a scheduled job's run: the run's chat takes no messages, so the call runs its requests in
  // a new chat of its own and is kept there (hermes-conduit issue 4376).
  const [scheduled, setScheduled] = useState(false)
  // Why Hermes called, for the mode the call opened in: it opens by saying so (desktop issue 2040). Another mode
  // picked during the call opens as usual, since the user already heard it.
  const [brief, setBrief] = useState<CallBrief | null>(null)
  useEffect(() => {
    if (calling) return
    setResume(null)
    setRingId(null)
    setScheduled(false)
    setBrief(null)
  }, [calling])
  // The mode is set with the call, never a render later: a Classic call drawn first would open the microphone.
  // A long chat's call runs its requests in a side chat, the chat staying its home (notifier issue 1247): asked
  // as the call starts, and its requests wait for the answer. A resumed call asks too (hermes-conduit issue 3916),
  // the chat it continues still its home; a call from Hermes, Classic and a new chat stay in the chat.
  const [side, setSide] = useState<object | null>(null)
  // What a live call left unsent at hang-up goes once the chat is free (hermes-conduit issue 3185):
  // its side chat's, for a long chat's call.
  const [left, setLeft] = useState<AfterCall | null>(null)
  // Whether a side chat is still being decided: the call's requests have no chat to watch until it is.
  const [deciding, setDeciding] = useState(false)
  const [sideId, setSideId] = useState<string | null>(null)
  const [sideData, setSideData] = useState<CallChatData | null>(null)
  const sideDataRef = useRef<CallChatData | null>(null)
  sideDataRef.current = sideData
  const [sideTurnsDone, setSideTurnsDone] = useState(0)
  // The same count as of this commit: a flush that runs in the commit a turn ends already counts that
  // turn, though the state above only holds it from the next render on.
  const sideTurnsNow = useRef(0)
  const sideWasRunning = useRef(false)
  const sideDecision = useRef<{ token: object; decided: Promise<boolean> } | null>(null)
  // The side chat is the call's own chat, not a job under its home: a scheduled run's call, whose run takes no
  // messages. It is neither filed under the run nor recapped to it, and the call is saved with it.
  const [sideOwn, setSideOwn] = useState(false)
  const sideOwnNow = useRef(false)
  // The home's latest turns, for the side chat's first request; emptied once sent.
  const sideContext = useRef('')
  const sideTitle = useRef('')
  // The home whose turns the first request still owes, read again at the send when the home had none loaded yet
  // (a scheduled run's chat answered from a ring is usually still loading as the call starts).
  const sideContextHome = useRef<string | null>(null)
  const drawnChat = useRef(chatId)
  drawnChat.current = chatId
  // The side chat's id and whether it is on, for a callback a call was first drawn with (onLeft).
  const sideNow = useRef<{ side: object | null; id: string | null }>({ side: null, id: null })
  sideNow.current = { side, id: sideId }
  sideIdNow.current = sideId
  // Asked as the call starts, and answered once the call's own chat is drawn: a call started in another
  // chat sets its target in the same click, so this render's options may still be the last call's.
  const [sideAsk, setSideAsk] = useState<{
    token: object
    mode: VoiceMode
    ring?: string | null
    resume: boolean
    scheduled: boolean
    answer: (on: boolean) => void
  } | null>(null)
  // An earlier side chat call's leftover, kept while this call decides whether it goes on in that side chat.
  const leftForSide = useRef<string | null>(null)
  // Whose remembered side chats this call reads and keeps: its dashboard's and profile's.
  const sideScope: SideChatScope = { host, profile }
  const dropLeft = () => {
    leftNow.current = null
    setLeft(null)
    tell(t('That didn’t reach the chat. Try again.'))
  }
  /** The decision is in: a leftover for a side chat this call doesn't go on in can't follow it. */
  const settleLeftForSide = (going: string | null) => {
    const waiting = leftForSide.current
    // Going on there: it stays held until the side chat is this call's, and the flush sends it there.
    if (waiting && waiting === going) return
    leftForSide.current = null
    if (waiting && leftNow.current?.chatId === waiting) dropLeft()
  }
  const decideSideChat = (mode: VoiceMode, ring?: string | null, resume = false, fromRun = false) => {
    setSide(null)
    setSideOwn(false)
    sideOwnNow.current = false
    setSideId(null)
    sideAdopted.current = null
    setSideData(null)
    setSideTurnsDone(0)
    sideTurnsNow.current = 0
    sideWasRunning.current = false
    sideContext.current = ''
    sideTitle.current = ''
    sideContextHome.current = null
    // What an earlier side chat call left for its side chat can't follow this call: say so, as a send it didn't take.
    // Unless this call may go on in that same side chat (its home's last): then it waits for the decision.
    // One stamped while that side chat's id was still on its way names it as null, which matches too (and can't
    // be gone on in). One an overtaken call was already holding stays held for this decision.
    const previous = sideNow.current
    const namesPrevious = !!leftNow.current && !!previous.side && leftNow.current.chatId === previous.id
    const held = leftForSide.current
    const waiting = namesPrevious ? previous.id : held && leftNow.current?.chatId === held ? held : null
    if (namesPrevious && !(waiting && drawnChat.current && rememberedSideChat(sideScope, drawnChat.current) === waiting)) {
      leftForSide.current = null
      dropLeft()
    } else leftForSide.current = waiting
    const token = {}
    let answer: (on: boolean) => void = () => undefined
    const decided = new Promise<boolean>(resolve => (answer = resolve)).then(on => {
      if (sideDecision.current?.token !== token) return false
      setDeciding(false)
      // A call that ended before the answer came keeps what it left with the chat.
      if (!on || !callChat.current.calling) {
        settleLeftForSide(null)
        return false
      }
      leftForSide.current = null
      setSide(token)
      setSideOwn(sideOwnNow.current)
      return true
    })
    // A request waits for the answer, so none goes to the chat before it.
    sideDecision.current = { token, decided }
    setDeciding(true)
    setSideAsk({ token, mode, ring, resume, scheduled: fromRun, answer })
  }
  useEffect(() => {
    if (!sideAsk) return
    const { token, mode, ring, resume, scheduled: fromRun, answer } = sideAsk
    if (sideDecision.current?.token !== token) return answer(false)
    // Only while this call is still the one deciding: a newer call holds its own leftover.
    const settle = (going: string | null) => {
      if (sideDecision.current?.token === token) settleLeftForSide(going)
    }
    if (fromRun || !isLive(mode) || ring || !chatId) settle(null)
    // A scheduled run's call, in any mode and on any host: the run refuses every message, so its requests always
    // run in a new chat, seeded with the run's latest turns (hermes-conduit issue 4376).
    if (fromRun && chatId) {
      sideContext.current = homeLines(turnsOf(store.get().items))
      sideContextHome.current = chatId
      sideTitle.current = title ?? ''
      sideOwnNow.current = true
      return answer(true)
    }
    if (!isLive(mode) || ring || !chatId) return answer(false)
    sideContext.current = homeLines(turnsOf(store.get().items))
    sideContextHome.current = chatId
    sideTitle.current = title ?? ''
    // A resumed call asks for the capability that recaps its new turns to its
    // home; a host without it keeps the call in the chat.
    const home = chatId
    void callWantsSideChat(profile, home, context, undefined, resume)
      .then(async on => {
        if (!on) {
          settle(null)
          return answer(false)
        }
        // The side chat of the home's last call within the hour goes on, its home's turns not sent again (Eric,
        // 2026-12-13): the call's chat from the start, as a new side chat is after its first request.
        const going = await continuingSideChat(sideScope, home).catch(() => null)
        if (going && sideDecision.current?.token === token) {
          sideIdNow.current = going
          setSideId(going)
          sideContext.current = ''
          sideContextHome.current = null
        }
        // A leftover for this same side chat is sent there once it's drawn (the flush routes it by id).
        settle(going)
        answer(true)
      })
      .catch(() => {
        settle(null)
        answer(false)
      })
  }, [sideAsk])
  // A side chat call's side chat, kept for its home's next call: noted as it is known and again as the call ends.
  const sideKept = useRef<{ scope: SideChatScope; home: string; side: string } | null>(null)
  useEffect(() => {
    if (side && !sideOwn && sideId && chatId) {
      sideKept.current = { scope: sideScope, home: chatId, side: sideId }
      rememberSideChat(sideScope, chatId, sideId)
    }
  }, [side, sideOwn, sideId])
  useEffect(() => {
    if (calling || !sideKept.current) return
    rememberSideChat(sideKept.current.scope, sideKept.current.home, sideKept.current.side)
    sideKept.current = null
  }, [calling])
  const start = (ring?: string, fromRun = false, why: CallBrief | null = null) => {
    const mode = voiceMode()
    setCallMode(mode)
    captureSharing()
    callId.current = newCallId()
    endedCall.current = null
    setRingId(ring || null)
    setScheduled(!!ring && fromRun)
    setBrief(ring ? why : null)
    decideSideChat(mode, ring, false, !!ring && fromRun)
    setCalling(true)
  }
  const toggle = () => {
    if (!calling) {
      const mode = voiceMode()
      setCallMode(mode)
      captureSharing()
      callId.current = newCallId()
      endedCall.current = null
      decideSideChat(mode)
    }
    setResume(null)
    setRingId(null)
    setScheduled(false)
    setCalling(!calling)
  }
  const resumeCall = (id: string, call: CallTranscript) => {
    const mode = voiceMode()
    // Manual Resume starts new audio; only the archive row and text seed carry over.
    captureSharing()
    callId.current = id
    endedCall.current = null
    setResume({ callId: id, turns: call.turns, from: call.count })
    setCallMode(mode)
    // The call continues in its chat, which is long maybe: its new requests
    // then run in a side chat, as a new call from that chat's would
    // (hermes-conduit issue 3916), which the host recaps to the chat.
    decideSideChat(mode, null, true)
    setCalling(true)
  }
  // What the ended call left, as soon as it hands it over (before the next draw shows it).
  const leftNow = useRef<AfterCall | null>(null)
  // Sends of what the ended call left still on their way (its side chat is kept for them).
  const [sideFlushing, setSideFlushing] = useState(0)
  // The side chat stays while what its call left is still being sent there.
  useEffect(() => {
    if (calling || leftNow.current || sideFlushing) return
    sideDecision.current = null
    setSide(null)
    setDeciding(false)
    setSideId(null)
    setSideData(null)
  }, [calling, left, sideFlushing])
  // The side chat's finished turns: the next one after a send is its reply.
  const sideRunning = sideData?.running ?? false
  useEffect(() => {
    if (sideWasRunning.current && !sideRunning) {
      // Counted here, before the flush effect in this same commit reads it: that flush may send the
      // next leftover, and the state alone would still hold the count from before this turn ended.
      sideTurnsNow.current += 1
      setSideTurnsDone(sideTurnsNow.current)
    }
    sideWasRunning.current = sideRunning
  }, [sideRunning])
  /** Sends a call's request into its side chat, the home's latest turns with the first; null when the call has none. */
  const sayToSideChat = async (words: string, attachments: StagedAttachment[]): Promise<Awaited<ReturnType<CallChatData['send']>> | null> => {
    const decision = sideDecision.current
    if (!decision) return null
    const on = await decision.decided
    if (!on) return null
    // A side chat call's request that a newer call overtook didn't go, rather than going to the chat.
    if (sideDecision.current !== decision) return false
    let data = sideDataRef.current
    for (let waited = 0; !data && waited < SIDE_BRIDGE_WAIT_MS && sideDecision.current === decision; waited += 50) {
      await new Promise(resolve => setTimeout(resolve, 50))
      data = sideDataRef.current
    }
    if (!data) return false
    // The home was still loading when the call started: its turns, read now, while it is still the chat drawn.
    const home = sideContextHome.current
    const first = sideContext.current || (home && drawnChat.current === home ? homeLines(turnsOf(store.get().items)) : '')
    sideContext.current = ''
    sideContextHome.current = null
    const own = sideOwnNow.current
    const sent = await data.send(sideChatWords(words) + sideChatContextBlock(first, sideTitle.current, own), attachments, { takeOver: true, spoken: true }).catch(() => false as const)
    // Not sent: the turns go with the next request, or the home is read again then if it was still loading.
    // Only while this call is still the one deciding: a newer call never gets them.
    if (sent === false && (first || home) && sideDecision.current === decision) {
      sideContext.current = first
      sideContextHome.current = home
    }
    if (typeof sent === 'string' && sideDecision.current === decision) {
      sideIdNow.current = sent
      setSideId(sent)
      // One of the call's jobs, filed under the chat it started from, as the phone files it. A scheduled run's
      // call keeps its new chat as its own, a chat like any other, never archived as a job.
      if (!own) void tagVoiceSession(profile, sent, 'job', chatId).catch(() => undefined)
    }
    // A side chat a call kept with a home Bot Chat is adopted with that home and the call's id, so its explicit
    // requests reach the coordinator with a receipt (notifier#1792). A scheduled run's own chat is never adopted.
    const side = typeof sent === 'string' ? sent : sideIdNow.current
    if ((sent === true || typeof sent === 'string') && side && !own && chatId && sideDecision.current === decision && sideAdopted.current !== side) {
      sideAdopted.current = side
      void adoptJob(profile, side, jobTitle(modelWords(words)), words, chatId, callId.current)
        .catch(() => false)
        .then(ok => {
          // A failed adoption (a capability read or POST that never got through) is tried again on the next
          // request in this side chat, not given up for the whole call.
          if (!ok && sideAdopted.current === side) sideAdopted.current = null
        })
    }
    return sent
  }
  // A call's mode menu, or the picker beside the call button during a call: Voice settings keep the
  // mode picked, and the call ends and starts again in it, in the same chat. Its own mode leaves it be.
  const switchMode = (mode: VoiceMode) => {
    setVoiceMode(mode)
    if (!calling || mode === callMode) return
    setResume(null)
    setBrief(null)
    // The call ends in this mode and starts again in the new one, which saves as its own call.
    const endedId = callId.current
    callId.current = newCallId()
    const endedChat = keepChatNow.current
    if (endedChat && endedId && endedCall.current !== endedId) {
      endedCall.current = endedId
      queueMicrotask(() => {
        void callEndedJob(profile, endedChat, endedId).catch(() => false)
      })
    }
    // The new mode starts a fresh report baseline; nothing the old mode held is relayed by the new one.
    setReports([])
    reportTracker.current = null
    setReportEpoch(n => n + 1)
    setCallMode(mode)
    // Classic stays in the chat; another live mode asks afresh, with a side chat of its own (a ring's stays in
    // the chat; a scheduled run's call takes a new chat in any mode).
    decideSideChat(mode, ringId, false, scheduled)
  }
  const choices = useVoiceModeChoices(connected && options.showVoiceModePicker !== false ? host : undefined, profile)
  const modeMenu = <VoiceModeCapsule mode={callMode} choices={choices} onPick={switchMode} />
  // The mode the next call takes, picked beside the call button or in Settings > Voice.
  const [nextMode, setNextMode] = useState<VoiceMode>(voiceMode)
  useEffect(() => {
    const changed = () => setNextMode(voiceMode())
    // A mode picked in another window (the Live call window's capsule, a chat window) reaches this one as a storage change.
    const stored = (event: StorageEvent) => {
      if (event.key === null || event.key === VOICE_MODE_STORAGE_KEY) changed()
    }
    window.addEventListener(VOICE_MODE_EVENT, changed)
    window.addEventListener('storage', stored)
    return () => {
      window.removeEventListener(VOICE_MODE_EVENT, changed)
      window.removeEventListener('storage', stored)
    }
  }, [])

  // Show a picture on a call: it waits on the call's chat for the next request, and the call hears of it.
  const [callPicture, setCallPicture] = useState<CallPicture | null>(null)
  const [pictureNote, setPictureNote] = useState<PictureNote | null>(null)
  const [pictureBusy, setPictureBusy] = useState(false)
  const pictureIds = useRef(0)
  const videoGrant = useRef<symbol | null>(null)
  const waitingPicture = useRef<CallPicture | null>(null)
  waitingPicture.current = callPicture
  useEffect(() => {
    if (calling) return
    setCallPicture(null)
    setPictureNote(null)
  }, [calling])
  const showPicture = async (file: Blob & { name?: string }, kind: PictureKind, grant = videoGrant.current) => {
    setPictureBusy(true)
    try {
      const id = ++pictureIds.current
      const named = file instanceof File ? file : new File([file], kind === 'screenshot' ? 'Screenshot.png' : 'Picture.png', { type: file.type || 'image/png' })
      const [attachment, frame] = await Promise.all([stageFile(named, `call-picture-${id}`), modelFrame(named)])
      if (attachment.kind !== 'image') {
        tell(t('That file isn’t a picture CollaborativeIA can show.'))
        return
      }
      setCallPicture({ id, kind, attachment, frame })
      setPictureNote({ id, kind, change: 'shown', frame, videoGrant: grant })
    } catch {
      tell(t('CollaborativeIA couldn’t load that picture. Try again.'))
    } finally {
      setPictureBusy(false)
    }
  }
  const screenshotForCall = async () => {
    setPictureBusy(true)
    const grant = videoGrant.current
    const shot = await window.conduit.screenshot().catch(() => null)
    setPictureBusy(false)
    if (!shot) {
      tell(t('CollaborativeIA couldn’t capture the screen. On a Mac, allow Screen Recording for CollaborativeIA in System Settings, then try again.'))
      return
    }
    await showPicture(dataUrlBlob(shot), 'screenshot', grant)
  }
  const sendSnapshotToChat = async (dataUrl: string, kind: PictureKind, prompt: string): Promise<boolean> => {
    try {
      const id = ++pictureIds.current
      const blob = dataUrlBlob(dataUrl)
      const named = new File([blob], kind === 'screenshot' ? `Snapshot-${id}.jpg` : `Frame-${id}.jpg`, {
        type: blob.type || 'image/jpeg'
      })
      const attachment = await stageFile(named, `call-snapshot-${id}`)
      if (attachment.kind !== 'image') return false
      const toSide = await sayToSideChat(prompt, [attachment])
      const send = toSide === null ? late.current?.onSend : undefined
      if (toSide === null && !send) return false
      const sent = toSide ?? (await send?.(prompt, [attachment], { takeOver: false, spoken: false }).catch(() => false as const)) ?? false
      return sent !== false && sent !== SEND_REFUSED
    } catch {
      return false
    }
  }
  const removeCallPicture = () => {
    const picture = waitingPicture.current
    if (!picture) return
    setCallPicture(null)
    setPictureNote({ id: ++pictureIds.current, kind: picture.kind, change: 'removed', frame: null })
  }
  /**
   * A call's explicit request when its chat is one of the bot's workstreams: sent into that workstream's own
   * session through its plugin, never as a chat message or a job of its own; null when it isn't one.
   */
  const sendToCallWorkstream = async (words: string): Promise<WorkstreamSendResult | null> => {
    const found = workstreamForChat(workNow.current, chatId)
    if (!found) return null
    // A long chat's call sends into its side chat: that side chat is the call's own, not a workstream.
    if (sideNow.current.side) return null
    const decision = sideDecision.current
    if (decision) {
      const on = await decision.decided.catch(() => false)
      if (on || sideNow.current.side) return null
    }
    const picture = waitingPicture.current
    // Waiting on the user, it takes their words as the answer, as they said it: no context with them.
    const cut = found.status === 'needs_you' ? words.indexOf(CALL_CONTEXT_MARKER) : -1
    const sent = await sendWorkstreamRequest(profile, found.ref, cut < 0 ? words : words.slice(0, cut), !!picture)
    const result = cut < 0 ? sent : { ...sent, leftContext: true }
    // A workstream takes only words: a picture that waited on a request that went is consumed without the
    // user-removal note and explained; a refusal leaves it staged for the retry. Only the picture this request
    // carried is cleared if the user stages another while the send is out.
    if (result.passedOn && picture) {
      if (waitingPicture.current === picture) {
        waitingPicture.current = null
        setCallPicture(null)
      }
      return { ...result, leftPicture: true }
    }
    return result
  }
  /**
   * A call's request to Hermes: the waiting picture goes with it, once. `intoChat` sends it into the
   * chat even while a side chat is on: what an earlier call left for the chat is the chat's, and a
   * newer call's side chat must not take it. `contextLeft`: the words went, the context with them (or `lines` of it) didn't.
   */
  const sayToChat = async (words: string, fromCall: object, intoChat = false, contextLeft?: (lines?: string[]) => void): Promise<boolean> => {
    // A classic call kept with a workstream's chat sends its request into that workstream too.
    if (workstreamForChat(workNow.current, chatId)) {
      const routed = await sendToCallWorkstream(words)
      if (callSent.current !== fromCall) return false
      if (routed) {
        if (routed.passedOn && (routed.leftContext || routed.leftLines)) contextLeft?.(routed.leftContext ? undefined : routed.leftLines)
        // Classic hears the outcome from callSay; after-call sends are only told when something needs saying.
        if (!routed.passedOn || routed.message.startsWith(WORKSTREAM_CALL_UNKNOWN) || routed.leftPicture)
          tell(workstreamSpokenLine(routed))
        return routed.passedOn
      }
    }
    const picture = waitingPicture.current
    if (picture) {
      waitingPicture.current = null
      setCallPicture(null)
    }
    // Only into the call that sent it, still running, with nothing newer staged meanwhile: a late
    // failure never puts an old picture on the next call or over one picked since.
    const restorePicture = () => {
      if (!picture || callSent.current !== fromCall || !callChat.current.calling || waitingPicture.current) return
      waitingPicture.current = picture
      setCallPicture(picture)
    }
    const attachments = picture ? [picture.attachment] : []
    // A long chat's call sends into its side chat; any other into the chat, and what an earlier call
    // left for the chat goes into the chat whatever this call decided.
    const toSide = intoChat ? null : await sayToSideChat(words, attachments)
    const send = toSide === null ? late.current?.onSend : undefined
    if (toSide === null && !send) {
      restorePicture()
      return false
    }
    const sent = toSide ?? (await send?.(words, attachments, { takeOver: true, spoken: true }).catch(() => false as const)) ?? false
    // A refusal already told the person what happened: no second dialog, and the picture is put back.
    if (sent === SEND_REFUSED) {
      restorePicture()
      return false
    }
    // A new chat the call made names itself in the answer: remember that id, not whatever
    // chat the user opened next (issue 550).
    // The send can resolve after this call ended: only its own generation may write the id.
    if (toSide === null && typeof sent === 'string' && callSent.current === fromCall) {
      sentCreated.current = sent
      setCreatedByCall(sent)
    }
    // The chat didn't open, or was left while it opened: the call says the words didn't go.
    if (sent === false) {
      restorePicture()
      tell(t('That didn’t reach the chat. Try again.'))
    }
    return sent !== false
  }
  // This call's own token: a send that resolves after the call ended can't write the next call's id.
  const callSent = useRef({})
  /** The id this call's own send created, when it created one. */
  const sentCreated = useRef<string | null>(null)
  // The same id as state: a Classic call files its chat once the send that made it has resolved, and
  // the chat can open before it does (desktop#529: a send still in flight never claims another chat).
  const [createdByCall, setCreatedByCall] = useState<string | null>(null)
  /** Classic's words: a workstream's send answers with the line to say; another chat turns the reply on as before. */
  const callSay = (words: string): string | null | Promise<string | null> => {
    if (!workstreamForChat(workNow.current, chatId)) {
      void sayToChat(words, callSent.current)
      return null
    }
    const fromCall = callSent.current
    return (async () => {
      const routed = await sendToCallWorkstream(words)
      if (callSent.current !== fromCall) return null
      if (!routed) {
        await sayToChat(words, fromCall)
        return null
      }
      return workstreamSpokenLine(routed)
    })()
  }
  const pictureControls = (
    <CallPictureControls
      waiting={callPicture}
      busy={pictureBusy}
      onPick={file => void showPicture(file, 'picture')}
      onScreenshot={() => void screenshotForCall()}
      onRemove={removeCallPicture}
    />
  )

  // A chat a Classic call made (started with no chat open) is filed under Voice, and archived when the
  // call ends so Hermes Desktop's list keeps the chats people work in; the chat list shows it still.
  // Only a chat the call's own request made: never one opened while the call waited (desktop#538).
  // The id comes from the send itself (createdByCall), not the chat on screen: the call's chat may open after
  // another one did, or after the call ended, and is filed (and archived) then (desktop#613 review).
  type ClassicFresh = { fresh: boolean; profile?: string; chat: { id: string; profile?: string } | null; ended: boolean }
  const classicFresh = useRef<ClassicFresh>({ fresh: false, chat: null, ended: false })
  useEffect(() => {
    if (calling && classicFresh.current.ended) classicFresh.current = { fresh: false, chat: null, ended: false }
    const kept = classicFresh.current
    if (calling && callMode === 'classic') {
      if (!kept.fresh && !kept.chat && !chatId) {
        kept.fresh = true
        kept.profile = profile
      }
      if (kept.fresh && !kept.chat && createdByCall) {
        kept.chat = { id: createdByCall, profile: kept.profile }
        void tagVoiceSession(kept.profile, createdByCall, 'classic').catch(() => undefined)
      }
      return
    }
    // Still running in another mode: the call's real end files and archives its chat (#617 review).
    if (calling) return
    if (kept.fresh && !kept.chat && createdByCall) {
      void tagVoiceSession(kept.profile, createdByCall, 'classic').catch(() => undefined)
      kept.chat = { id: createdByCall, profile: kept.profile }
    } else if (kept.fresh && !kept.chat) {
      // Ended with its first send still in flight: the chat that send makes is still this call's.
      kept.ended = true
      return
    }
    if (kept.chat) void archiveClassicChat(kept.chat.profile, kept.chat.id).catch(() => undefined)
    classicFresh.current = { fresh: false, chat: null, ended: false }
  }, [calling, callMode, chatId, profile, createdByCall])

  // While a call runs here, its dashboard holds the user's call presence, so a call from Hermes doesn't ring over it.
  useCallPresence(connected && calling, profile, host)

  // A call's transcript and last reply: a call draws them as they stream, so only a call reads them every frame.
  const items = useTranscriptValue(store, state => (calling ? state.items : null)) ?? NO_ITEMS
  const turnEnd = useTranscriptValue(store, state => (calling ? state.turnEnd : undefined))
  const homeReply = useTranscriptValue(store, state => (calling ? settledReplyOf(state.items) : null))
  const homeReadable = useTranscriptValue(store, state => (calling ? readableReplyOf(state.items) : null))
  // While a live call is kept with the Bot Chat, the hidden work-update turns it draws are queued for the model.
  const reportsActive = calling && callMode !== 'classic' && botChat && !scheduled && !sideOwn && !!chatId
  useEffect(() => {
    if (!reportsActive || chatLoading) {
      reportTracker.current = null
      if (!reportsActive) setReports(current => (current.length ? [] : current))
      return
    }
    if (!reportTracker.current) reportTracker.current = new ChatReportTracker(store.get().items)
    const fresh = reportTracker.current.push(store.get().items)
    if (fresh.length) setReports(current => [...current, ...fresh].slice(-MAX_REPORTS))
  }, [reportsActive, chatLoading, reportEpoch, items, store])
  // A side chat call hears its replies from the side chat, and starts knowing its home.
  const sideStore = sideData?.store ?? EMPTY_SIDE_STORE
  const sideItems = useTranscriptValue(sideStore, state => (calling && side ? state.items : null)) ?? NO_ITEMS
  const sideTurnEnd = useTranscriptValue(sideStore, state => (calling && side ? state.turnEnd : undefined))
  const sideReply = useTranscriptValue(sideStore, state => (calling && side ? settledReplyOf(state.items) : null))
  const sideReadable = useTranscriptValue(sideStore, state => (calling && side ? readableReplyOf(state.items) : null))
  const lastReply = side ? sideReply : homeReply
  // Explicit Read Last Reply and call context still see a display progress note (iOS #5109).
  const readableReply = side ? sideReadable : homeReadable
  // Why the request's turn failed, when it gave no reply: the call tells it rather than waiting (hermes-conduit issue 4376).
  const homeFailure = useTranscriptValue(store, state => (calling && !side ? lastFailureOf(state.items) : null))
  const sideFailure = useTranscriptValue(sideStore, state => (calling && side ? lastFailureOf(state.items) : null))
  const lastFailure = side ? sideFailure : homeFailure

  leftNow.current = left
  // A call hands them over as it unmounts, with the callback it was first drawn with, so its chat is
  // kept here: the one it started in (with the id a new chat got from it), not the chat whose opening
  // ended the call.
  const callChat = useRef({ chatId, calling: false })
  if (calling && !callChat.current.calling) {
    callSent.current = {}
    sentCreated.current = null
    if (createdByCall !== null) setCreatedByCall(null)
  }
  callChat.current = { chatId: callChatId(callChat.current.chatId, callChat.current.calling, calling, chatId, sentCreated.current), calling }
  // The chat the call is kept with for its jobs and its end: a scheduled run's own chat is kept with none.
  keepChatNow.current = !scheduled && !sideOwn && !sideOwnNow.current && chatId ? chatId : null
  const profileNow = useRef(profile)
  profileNow.current = profile
  // The call ended (hung up or unmounted while calling): tell the plugin, once, after the voice save was kicked off.
  useEffect(() => {
    if (!calling) return
    return () => {
      const id = callId.current
      const chat = keepChatNow.current
      if (!chat || !id || endedCall.current === id) return
      endedCall.current = id
      const prof = profileNow.current
      // After the committing clean-ups have kicked off the live call's voice save.
      queueMicrotask(() => {
        void callEndedJob(prof, chat, id).catch(() => false)
      })
    }
  }, [calling])
  const callLeft = (requests: string[]) => {
    const chat = sideNow.current.side ? sideNow.current.id : callChat.current.chatId
    leftNow.current = leftByCall(leftNow.current, chat, requests)
    setLeft(kept => leftByCall(kept, chat, requests))
  }
  // Drawn again once a send no reply followed has been waited on long enough.
  const [stallTick, setStallTick] = useState(0)
  useEffect(() => {
    // What the call left goes to the chat it names: its side chat while that is still this call's,
    // otherwise the chat itself. Leftovers a call left for the chat before its side chat was decided
    // (or in a short chat) are the chat's, and a newer call's side chat must not make them go in silence.
    // The side chat has no id yet while its first send is on its way; a leftover stamped then names it
    // as `null`, which must still be its side chat's rather than a chat to drop it for. Once the id
    // arrives it is put on the leftover, so the rest cannot drift to the chat mid-flush.
    // A leftover for the side chat this call may go on in waits for the decision (settleLeftForSide).
    if (side === null && left !== null && left.chatId !== null && left.chatId === leftForSide.current) return
    const leftSide = side !== null && left !== null && (left.chatId === sideId || left.chatId === null)
    const named = leftSide && left !== null && left.chatId !== sideId ? { ...left, chatId: sideId } : left
    const step = leftSide
      ? afterCallStep(named, { chatId: sideId, calling, running: sideRunning, turnsDone: sideTurnsNow.current, at: Date.now() })
      : afterCallStep(left, { chatId, calling, running, turnsDone, at: Date.now() })
    if (step.left !== left) setLeft(step.left)
    if (step.send === undefined) {
      if (!step.left || step.left.sentWhen === null || calling || (leftSide ? sideRunning : running)) return
      const timer = window.setTimeout(() => setStallTick(tick => tick + 1), Math.max(0, step.left.sentWhen + AFTER_CALL_STALL_MS - Date.now()) + 50)
      return () => window.clearTimeout(timer)
    }
    // One the chat didn't take: the rest would wait on a reply that never comes, so they go with it.
    const sentFrom = step.left
    setSideFlushing(n => n + 1)
    void sayToChat(step.send, callSent.current, !leftSide)
      .then(sent => {
        if (!sent) setLeft(now => afterFailedSend(now, sentFrom))
      })
      .finally(() => setSideFlushing(n => n - 1))
  }, [left, chatId, calling, running, turnsDone, stallTick, side, sideId, sideRunning, sideTurnsDone])

  const end = () => setCalling(false)
  const view = (drawn: ChatCallView): ReactNode => {
    late.current = drawn
    // A side chat call's approvals and questions come from its side chat too.
    const sideLive = side ? sideData?.liveId : null
    const requests = sideLive ? [...drawn.requests, ...(drawn.everyRequest ?? []).filter(r => r.sessionId === sideLive)] : drawn.requests
    const live = {
      modeMenu,
      pictureControls,
      pictureNote,
      profile,
      // A scheduled run's call is saved with its own chat once its first request made it, and nothing is recapped
      // to the run, which takes no messages.
      chatId: side && sideOwn && sideId ? sideId : chatId,
      callId: callId.current,
      keepChatId: scheduled || sideOwn ? null : chatId,
      reports,
      onReportSpoken: (id: string) => setReports(current => current.filter(report => report.id !== id)),
      sendToCallWorkstream,
      items: side ? sideItems : items,
      seed: side ? items : undefined,
      sideChatId: side && !sideOwn ? sideId : null,
      requestChatId: side ? sideId : deciding ? null : chatId,
      onSay: callSay,
      running: side ? sideRunning : running,
      turnsDone: side ? sideTurnsDone : turnsDone,
      lastReply,
      readableReply,
      lastFailure,
      onEnd: end,
      onLeft: callLeft,
      // A live call that failed falls back to Classic, which says why Hermes called if the live one didn't get to.
      onClassic: () => {
        setCallMode('classic')
        decideSideChat('classic', null, false, scheduled)
      },
      requests,
      resume: resume ?? undefined,
      // A scheduled run takes no hand-off of what was said: the call is its own chat's.
      ringId: scheduled ? null : ringId,
      brief
    }
    // The side chat, kept live while the call runs: its session, transcript and send (CallChatBridge).
    const sideBridge =
      side ? (
        <CallChatBridge
          target={{ id: sideId, profile }}
          host={host}
          sessionAuthority={sessionAuthority}
          connected={connected}
          onData={setSideData}
          onCreated={setSideId}
        />
      ) : null
    const screen = asksConsent && isLive(callMode) ? (
      <ProviderConsentSheet mode={callMode} onAllow={() => setConsentGiven(n => n + 1)} onCancel={end} />
    ) : calling && callMode === 'gpt' ? (
      <GptLiveCall key={callMode} host={host} memoryGrant={memoryGrant.current} {...live} onSay={(words, contextLeft) => sayToChat(words, callSent.current, false, contextLeft)} />
    ) : calling && (callMode === 'gemini' || callMode === 'qwen') ? (
      <GeminiLiveCall key={callMode} {...live} provider={callMode} />
    ) : calling && callMode === 'grok' ? (
      <GrokLiveCall key={callMode} {...live} />
    ) : calling && callMode === 'local' ? (
      <LocalLiveCall
        videoGrant={videoGrant}
        key={callMode}
        {...live}
        liveId={side ? sideData?.liveId ?? null : liveId}
        onCorrected={side ? sideData?.noteCorrection ?? (() => undefined) : onCorrected}
        onSendSnapshot={sendSnapshotToChat}
      />
    ) : calling ? (
      <VoiceCall
        key={callMode}
        modeMenu={modeMenu}
        pictureControls={pictureControls}
        profile={profile}
        onSay={callSay}
        running={side ? sideRunning : running}
        turnsDone={side ? sideTurnsDone : turnsDone}
        lastReply={lastReply}
        home={{ items, running, turnsDone, turnEnd, loading: chatLoading }}
        side={side ? { items: sideItems, running: sideRunning, turnsDone: sideTurnsDone, turnEnd: sideTurnEnd, loading: sideData?.loading ?? true } : undefined}
        lastFailure={lastFailure}
        onStop={side ? () => sideData?.stop() : onStop}
        onEnd={end}
        brief={brief}
      />
    ) : null
    // The call's bot's pet stands by the bars, whichever mode draws them (CallPet).
    const withPet = screen && options.pets ? <CallPetProfile.Provider value={profile ?? 'default'}>{screen}</CallPetProfile.Provider> : screen
    return sideBridge ? (
      <>
        {sideBridge}
        {withPet}
      </>
    ) : (
      withPet
    )
  }

  return {
    calling,
    mode: callMode,
    nextMode,
    toggle,
    start,
    end,
    resume: resumeCall,
    afterCall: left !== null,
    header: { calling, mode: calling ? callMode : nextMode, choices, disabled: !connected, onToggle: toggle, onMode: switchMode },
    view
  }
}
