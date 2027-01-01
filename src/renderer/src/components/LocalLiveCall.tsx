import { micStep, startCallTrace, type CallTrace } from '../state/callTrace'
import { CallLines } from './CallLines'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { CALL_ME_WHEN_DONE, CallBacks, callbackScope, chatWork, jobWork, withSession, type CallWork } from '../state/callbacks'
import { language, t } from '@shared/i18n'
import type { PendingRequest } from '@shared/ipc'
import { stopReading } from '../state/readAloud'
import type { TranscriptItem } from '../state/transcript'
import { gateway } from '../gateway'
import { askedQuestionsForCall } from '../state/askedForCalls'
import { rebaseRequestCount, rebaseSideChatRequest } from '../state/sideChatRequest'
import { PERSONALITY_PATH, NO_REPLY, personaText, turnPrompt, withProfile } from '../state/gptLive'
import { FUNCTION_TOOLS, audioAppend, decode, pcmSamples, responseCreate, textTurn } from '../state/grokLive'
import { CallGap, gapNote, playDropCue } from '../state/callGap'
import {
  ASK_THREAD,
  BAD_ARGUMENTS,
  END_CONVERSATION,
  NOTHING_TO_READ,
  NO_REQUEST,
  QUEUED,
  READ_LAST_REPLY,
  SENT,
  UNKNOWN_TOOL,
  chatContext,
  clockInstructions,
  liveInstructions,
  readReply,
  SHOW_ON_SCREEN,
  screenCard,
  withCard,
  type ScreenCard
} from '../state/liveCall'
import { asksToEndCall, LeaveTaking, NOT_ENDED, withoutGoodbye } from '../state/endCall'
import { ASK_THREAD_CLAIM_NOTE, LiveWorkClaim } from '../state/liveWorkClaim'
import {
  ANSWERED_WITHOUT_HERMES,
  BUSY_LINE,
  FAILURE_LINE,
  UNCONFIRMED_CHANGE,
  KEEPALIVE,
  KEEPALIVE_MS,
  NEEDS_INPUT_LINE,
  ON_SCREEN_LINE,
  PLUGIN_MISSING,
  RESPONSE_CANCEL,
  READY_TIMED_OUT,
  READY_ASK_GRACE_MS,
  READY_UNMUTE_FALLBACK_MS,
  READY_TIMEOUT_MS,
  SAMPLE_RATE,
  SOCKET_PATH,
  SpokenSplitter,
  approvalLine,
  deltaChunks,
  readinessCheck,
  readinessMarker,
  refusedLine,
  sessionUpdate,
  spokenChoice,
  spokenQuestion,
  stopsPlayback,
  turnDelta,
  turnDone,
  turnFrame,
  correctTurn,
  AGENT_INSTRUCTIONS,
  AGENT_LOOKUPS,
  FREEZE_SNAPSHOT_PROMPT,
  REQUEST_PHOTO,
  photoSent,
  REQUEST_PHOTO_TOOL,
  STATUS_PATH,
  agentConfigure,
  agentFrame,
  agentNote,
  audioStateFrame,
  formatAskThreadStatus,
  lateResultText,
  localLiveAgent,
  localLivePersona,
  localStatus,
  outOfBandChatNote,
  toolResult,
  videoDataFrame,
  videoStateFrame,
  type AgentFrame
} from '../state/localLive'
import { ANSWER_APPROVAL, ANSWER_QUESTION, answerApproval, answerQuestion, openQuestion, plainDecision, requestUpdate, severalWaiting } from '../state/liveRequests'
import { approvalView, clarifyQuestions } from '../state/needsYou'
import { newCallId, saveCall, type CallResume, type CallTurn } from '../state/voiceSave'
import { Icon } from './icons'
import { MicLevelBars } from './MicLevelBars'
import { spokenGreeting } from '../state/liveGreeting'
import { briefBlock, spokenBrief, type CallBrief } from '../state/callBrief'
import { AskFirst, SEND_REQUEST, SET_ASK_FIRST, liveAsksFirst, switchedNote } from '../state/askFirst'
import { AskFirstButton } from './AskFirstButton'
import { CallCards } from './CallCards'
import { FIND_CHAT, READ_CHAT, chatFinder } from '../state/chatFinder'
import { dataUrlBlob, pictureNoteText, type PictureKind, type PictureNote } from '../state/callPicture'
import { modelFrame } from '../state/picture'
import { CANCEL_JOB, INTERRUPT_JOB, LIST_JOBS, START_JOB, VoiceJobs, type VoiceJob } from '../state/voiceJobs'
import { useChatReports, type ChatReport } from '../state/chatReports'
import { workstreamSpokenLine, workstreamToolResponse, type WorkstreamSendResult } from '../state/workstreamCall'
import { dashboardProfilePath, dashboardProfileQuery } from '../state/dashboardProfile'
import { RECONNECT_ATTEMPTS, isRefusalClose, reconnectDelayMs } from '@shared/liveReconnect'
import { NO_PHONE_READS, loadPhoneReads, phoneTool, type PhoneReads } from '../state/phoneReads'
import { NO_CALL_BROWSER, callBrowserBlock, callTool, loadCallBrowser, withCallBrowser, type CallBrowser } from '../state/callBrowser'
import { ECHO_TAIL_MS, SpeakerGate, echoDelay, micLatency, talksOver } from '../state/speakerGate'
import { ReplyRecord } from '../state/replyRecord'
import { applyCorrections } from '../state/dictationVocabulary'
import { LocalLiveVideoSession, watchVideoSetting, listVideoCameras, type LiveVideoSource, type VideoCameraDevice } from '../state/localLiveVideo'
import { CallPhotoRequestCard, CallVideoButton, CallVideoPreview } from './CallVideoControls'

interface Props {
  profile?: string
  /** The chat's saved session, which keeps the call's transcript when it ends. */
  chatId?: string | null
  /** The chat's live session, which takes the user's corrections to the reply running there. */
  liveId?: string | null
  /** The chat's turns, whose newest reply is spoken as it is written. */
  items: TranscriptItem[]
  /** The home chat's turns, which a side chat call starts knowing instead of its own (callSideChat.ts). */
  seed?: TranscriptItem[]
  /** The side chat a long chat's call runs its requests in, once it has one: the host recaps the call to its chat. */
  sideChatId?: string | null
  /** The chat the call's requests run in: its side chat once that is made (null before), else the chat. */
  requestChatId?: string | null
  /** Sends a turn as the chat's next message. */
  onSay: (text: string) => void
  /** Shows words the call put into the running reply in the chat. */
  onCorrected?: (text: string, redirected?: boolean) => void
  /** A reply is running in the chat. */
  running: boolean
  /** Counts the chat's finished turns: the next one after a send is its reply. */
  turnsDone: number
  /** The chat's newest reply. */
  lastReply: string | null
  /** The chat's newest visible words, including display progress notes, for an explicit read-last. */
  readableReply?: string | null
  /** Why the request's turn failed, when it gave no reply: the model tells it (hermes-conduit issue 4376). */
  lastFailure?: string | null
  onEnd: () => void
  /** The mode menu under the call's status, which moves the call to another mode. */
  modeMenu?: ReactNode
  /** Show a picture: the button on the call's row, and the waiting picture's chip. */
  pictureControls?: ReactNode
  /** A picture shown or taken off the call's chat, for the call to hear about (and Gemini and Qwen to see). */
  pictureNote?: PictureNote | null
  videoGrant?: { current: symbol | null }
  /** Ends this call and starts a Classic one in its place. */
  onClassic: () => void
  /** Requests for the chat still waiting to be sent when the call ends. */
  onLeft?: (requests: string[]) => void
  /** The approvals and questions the chat waits on, which a spoken yes, no or answer takes. */
  requests?: PendingRequest[]
  /** Resume call: the saved call this one continues, its id and turns. */
  resume?: CallResume
  /** The ring of a call from Hermes this call answers, sent with its save. */
  ringId?: string | null
  /** Why Hermes called, for a call answered from its ring: the call opens by saying so (issue 2040). */
  brief?: CallBrief | null
  /** The call's own id, shared by its voice save and its jobs' adoption. */
  callId?: string
  /** The chat this call is kept with for its jobs' adoption; none for a scheduled run's own chat. */
  keepChatId?: string | null
  /** Coordinator reports arriving in the Bot Chat while the call runs. */
  reports?: ChatReport[]
  onReportSpoken?: (id: string) => void
  /** Sends an explicit request into the workstream this call is kept with; null when its chat isn't one. */
  sendToCallWorkstream?: (request: string) => Promise<WorkstreamSendResult | null>
  /** Sends a frozen high-resolution snapshot immediately to Hermes with a silent reference prompt. */
  onSendSnapshot?: (dataUrl: string, kind: PictureKind, prompt: string) => Promise<boolean>
}

type Phase = 'starting' | 'reconnecting' | 'listening' | 'speaking' | 'failed'
interface Line {
  id: number
  who: 'user' | 'assistant'
  item?: string | null
  text: string
  open: boolean
}

/** A turn Hermes never started on (the chat refused it) is let go after this. */
const SEND_STALL_MS = 20_000
const SILENCE = new Float32Array(Math.round(SAMPLE_RATE * 0.8))
/** Agent mode: Conduit's own updates wait this long after the user last spoke. */
const USER_QUIET_MS = 2000
/** Saying goodbye: the call closes once the audio has played out, or after this at most. */
const END_GRACE_MS = 1000
const END_TIMEOUT_MS = 8000
/** Asked to hang up, the model gets this long to start its goodbye. */
const END_REPLY_MS = 1500

/** The reply the call follows, from its send until its turn ends. */
interface Follow {
  /** The turn ends once the chat has finished this many turns. */
  until: number
  at: number
  started: boolean
  /** Assistant items the chat had before the send: not this reply's. */
  before: Set<string>
  /** What of each of this reply's items was spoken. */
  spoken: Map<string, string>
}

/**
 * A Local Live call in the open chat, after the phone's Local Live: you talk
 * through your own speech server, everything you say goes to Hermes as the
 * chat's next message, and Hermes' reply is spoken by that server as it is
 * written. Audio goes both ways as 24 kHz PCM over the plugin's relay, which
 * hands Conduit each turn the server asks for.
 */
export function LocalLiveCall({
  profile,
  chatId,
  liveId,
  items,
  seed,
  sideChatId,
  requestChatId = chatId,
  onSay,
  onCorrected,
  running,
  turnsDone,
  lastReply,
  readableReply = lastReply,
  lastFailure,
  onEnd,
  modeMenu,
  pictureControls,
  pictureNote,
  videoGrant,
  onClassic,
  onLeft,
  requests = [],
  resume,
  ringId,
  brief = null,
  callId: callIdProp,
  keepChatId,
  reports = [],
  onReportSpoken,
  sendToCallWorkstream,
  onSendSnapshot
}: Props) {
  const [phase, setPhase] = useState<Phase>('starting')
  const [problem, setProblem] = useState<string | null>(null)
  const [muted, setMuted] = useState(false)
  // Local Live's agent instructions' parts, built again for each connection.
  // What the user's phone lets Local Live read (phoneReads), asked as an agent call starts.
  const phoneRef = useRef<PhoneReads>(NO_PHONE_READS)
  // The browser beside the chat, as the call started: its tool is declared and answered with the phone's reads.
  const browserRef = useRef<CallBrowser>(NO_CALL_BROWSER)
  const agentWith = useRef<Parameters<typeof liveInstructions>[0] | null>(null)
  // Agent mode's asking first: the call's held request and its switch, starting as Settings say.
  const askFirst = useRef(new AskFirst(liveAsksFirst()))
  const [asking, setAsking] = useState(askFirst.current.on)
  const [agentMode, setAgentMode] = useState(false)
  const [chatEscalating, setChatEscalating] = useState(false)
  const [chatTurnSeq, setChatTurnSeq] = useState(0)
  const [videoSupported, setVideoSupported] = useState(false)
  const [freezingSnapshot, setFreezingSnapshot] = useState(false)
  const [photoRequest, setPhotoRequest] = useState<{ callId: string; reason: string } | null>(null)
  const photoRequestRef = useRef<{ callId: string; reason: string } | null>(null)
  photoRequestRef.current = photoRequest
  const [photoRequestBusy, setPhotoRequestBusy] = useState(false)
  // The request whose picture is being taken: its own answer says how that went.
  const snappingRequest = useRef<string | null>(null)
  const observedTurnsDone = useRef(turnsDone)
  const claimedTurnsDone = useRef(turnsDone)
  const videoSupportedRef = useRef(false)
  const videoEpoch = useRef(0)
  const legacyOmni = useRef(false)
  const unwatchVideo = useRef<(() => void) | null>(null)
  const [liveVideoSource, setLiveVideoSource] = useState<LiveVideoSource | null>(null)
  const [liveVideoStream, setLiveVideoStream] = useState<MediaStream | null>(null)
  const [liveVideoLabel, setLiveVideoLabel] = useState<string>('')
  const [liveVideoDeviceId, setLiveVideoDeviceId] = useState<string | null>(null)
  const [videoCameras, setVideoCameras] = useState<VideoCameraDevice[]>([])
  const videoSession = useRef<LocalLiveVideoSession | null>(null)
  // The microphone, for the orb's level.
  const [micStream, setMicStream] = useState<MediaStream | null>(null)
  const [lines, setLines] = useState<Line[]>([])
  const [cards, setCards] = useState<ScreenCard[]>([])
  const cardId = useRef(0)
  const finder = useRef(chatFinder(profile))
  const [jobList, setJobList] = useState<VoiceJob[]>([])
  const jobs = useRef<VoiceJobs | null>(null)
  // The call's id, owned by ChatCall and shared with its save and its adopts.
  const callId = useRef(callIdProp ?? resume?.callId ?? newCallId())
  // "Call me when it's done": the call's jobs and its request in the chat, as they run.
  const callbacks = useRef<CallBacks | null>(null)
  const chatRequest = useRef<CallWork | null>(null)
  const syncWork = () => {
    chatRequest.current = withSession(chatRequest.current, live.current.requestChatId)
    setChatEscalating(chatRequest.current !== null)
    callbacks.current?.sync([...(jobs.current?.jobs ?? []).map(jobWork), ...(chatRequest.current ? [chatRequest.current] : [])])
  }
  // The call's background jobs: a settled one is told at the next quiet moment.
  useEffect(() => {
    const asked = new CallBacks(profile, note => {
      if (!ended.current) updates.current.push(note)
    })
    callbacks.current = asked
    const kept = new VoiceJobs(
      profile,
      list => (setJobList(list), syncWork()),
      notice => {
        if (!ended.current) updates.current.push(notice)
      },
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      note => {
        if (!ended.current && ready.current && agent.current) send(agentNote(note))
      }
    )
    jobs.current = kept
    return () => {
      kept.dispose()
      void asked.hangUp()
    }
  }, [])
  // Jobs an earlier call in this chat left come back; this call's are kept with it and its call. A call in a new
  // chat learns its chat id after the first send, so bind then as well.
  useEffect(() => {
    const keepChat = keepChatId === undefined ? chatId : keepChatId
    jobs.current?.keepWith(keepChat, keepChat ? callId.current : null)
  }, [chatId, keepChatId])

  const socket = useRef<string | null>(null)
  // The steps Diagnostics shows for the last call: kinds and levels, never words.
  const trace = useRef<CallTrace | null>(null)
  const context = useRef<AudioContext | null>(null)
  const mic = useRef<MediaStream | null>(null)
  const processor = useRef<ScriptProcessorNode | null>(null)
  const sources = useRef(new Set<AudioBufferSourceNode>())
  const playUntil = useRef(0)
  // The microphone on the speakers: closed while the server's reply arrives and plays.
  const gate = useRef<SpeakerGate>(null!)
  gate.current ??= new SpeakerGate(talksOver())
  const echo = useRef(0)
  /** What the call saves of the reply now arriving: the words heard, if it is cut. */
  const reply = useRef<ReplyRecord>(null!)
  reply.current ??= new ReplyRecord()
  const closeReplyLine = () => setLines(current => current.map(line => (line.open && line.who === 'assistant' ? { ...line, open: false } : line)))
  /** The reply ended without its whole transcript: what was heard of it is its saved turn. */
  const keepHeard = () => {
    const heard = reply.current.ended()
    if (!heard) return
    keep('assistant', heard)
    claim.current.said(heard)
    closeReplyLine()
  }
  const ended = useRef(false)
  const ready = useRef(false)
  // The greeting goes once per call, never on a reconnect's check.
  const greeted = useRef(false)
  const mutedRef = useRef(false)
  const lineId = useRef(0)
  // The readiness check: its marker, and whether its (unspoken) response is still going.
  const marker = useRef<string | null>(null)
  const checking = useRef(false)
  // A response started since the check was asked (the check's own, once its ask came): the next one is the call's.
  const checkStarted = useRef(false)
  // A response ended with the check's ask not here yet: how long the ask may still take.
  const askTimer = useRef<number | undefined>(undefined)
  // The plugin's open turn, and the Hermes reply it speaks.
  const turn = useRef<{ id: string; spoke: boolean } | null>(null)
  const follow = useRef<Follow | null>(null)
  const splitter = useRef(new SpokenSplitter())
  const told = useRef(new Set<string>())
  // Agent mode: the fast model's instructions, and the conversation's state for when Conduit may speak up.
  const agent = useRef<string | null>(null)
  const ending = useRef(false)
  const responding = useRef(false)
  const wantsResponse = useRef(false)
  const userSpeaking = useRef(false)
  const userSpokeAt = useRef(0)
  const updates = useRef<string[]>([])
  // The user's request the model talks about but never hands over (hermes-conduit issue 5324).
  const claim = useRef(new LiveWorkClaim())
  const userStoppedAt = useRef(0)
  // Coordinator reports from the Bot Chat, relayed once the conversation is quiet.
  // Reports need a quiet, server-initiated text turn: agent mode has one; non-agent Local only speaks in a
  // turn the server opened, so it leaves them unspoken. They relay if agent mode becomes active in this same
  // call, whose quiet server turn can say them. A voice-mode switch is not that path: switchMode clears
  // ChatCall's reports and resets the tracker, so the new mode starts a fresh baseline and relays none of them.
  const reportSent = useChatReports(reports, onReportSpoken, prompt => { updates.current.push(prompt); return true }, !ended.current && agentMode, updates.current)
  const queue = useRef<string[]>([])
  const active = useRef<{ from: number; at: number; started: boolean } | null>(null)
  const answered = useRef(new Set<string>())
  // A dropped connection opens a new session, as on the phone; a call from the old one can't be answered on it.
  const connection = useRef(0)
  const attempt = useRef(0)
  const callConnection = useRef(new Map<string, number>())
  // Answers the fast model may have stopped waiting for, by call: said as an update when the plugin says so.
  const answers = useRef(new Map<string, { name: string; result: Record<string, string> }>())
  const live = useRef({ items, running, turnsDone, lastReply: readableReply, onSay, onCorrected, chatId, sideChatId, requestChatId, requests, liveId, sendToCallWorkstream })
  live.current = { items, running, turnsDone, lastReply: readableReply, onSay, onCorrected, chatId, sideChatId, requestChatId, requests, liveId, sendToCallWorkstream }
  // A side chat's first request makes its session: its watch, if the call asked for one, starts then.
  // The chat the requests run in, as it was last drawn: a request sent before the side chat was decided took the
  // home chat's turn count, while the chat it went into is the one its reply is matched against (issue 1501).
  const requestChatDrawn = useRef(requestChatId)
  useEffect(() => {
    rebaseSideChatRequest(requestChatDrawn, requestChatId, active.current, live.current.turnsDone)
    void syncWork()
  }, [requestChatId])
  // The call's finished turns, kept with the chat when it ends.
  const record = useRef<CallTurn[]>([])
  const resumed = useRef(resume)
  const saved = useRef(false)
  // What the user said is saved with their corrections made (issue 4858).
  const keep = (role: CallTurn['role'], text: string) =>
    text.trim() && record.current.push({ role, text: role === 'user' ? applyCorrections(text.trim()) : text.trim(), at: Date.now() / 1000 })
  const save = () => {
    if (saved.current) return
    saved.current = true
    // A reply still arriving when the call ends is saved as what was heard of it.
    keep('assistant', reply.current.ended())
    void saveCall(profile, callId.current, 'local-live', record.current, live.current.chatId, resumed.current?.from ?? 0, ringId, live.current.sideChatId)
  }

  const send = (message: Record<string, unknown>) => {
    if (socket.current) window.conduit.liveSend(socket.current, JSON.stringify(message))
  }

  const playing = () => (context.current ? context.current.currentTime < playUntil.current : false)

  const stopPlayback = () => {
    for (const source of sources.current) {
      try {
        source.stop()
      } catch {
        // Already ended.
      }
    }
    sources.current.clear()
    playUntil.current = 0
  }

  const play = (pcm: string) => {
    const ctx = context.current
    if (!ctx) return
    const samples = pcmSamples(pcm)
    if (!samples.length) return
    const buffer = ctx.createBuffer(1, samples.length, SAMPLE_RATE)
    buffer.copyToChannel(samples, 0)
    const source = ctx.createBufferSource()
    source.buffer = buffer
    source.connect(ctx.destination)
    const at = Math.max(ctx.currentTime + 0.02, playUntil.current)
    source.start(at)
    playUntil.current = at + buffer.duration
    sources.current.add(source)
    source.onended = () => sources.current.delete(source)
  }

  const applyVideo = (allowed: boolean) => {
    if (allowed === videoSupportedRef.current) return
    if (videoGrant) videoGrant.current = allowed ? Symbol() : null
    videoSupportedRef.current = allowed
    setVideoSupported(allowed)
    if (!allowed) {
      const focused = document.activeElement
      if (focused?.closest('.voice-call') === muteButtonRef.current?.closest('.voice-call') &&
          focused?.closest('.call-video-control, .call-video-preview:not(.call-photo-request)')) {
        muteButtonRef.current?.focus()
      }
      if (!ended.current && ready.current && videoSession.current?.active) {
        setVideoError(t('Live video stopped. Check video access before sharing again.'))
      }
      ++videoEpoch.current
      videoSession.current?.stop()
      videoSession.current = null
      if (!ended.current && ready.current) send({ ...videoStateFrame(false, 'camera'), revoked: true })
    }
  }

  const disconnectVideo = () => {
    unwatchVideo.current?.()
    unwatchVideo.current = null
    applyVideo(false)
  }

  const teardown = () => {
    disconnectVideo()
    gap.current.cancel()
    leaving.current.cancel()
    save()
    if (socket.current) window.conduit.liveClose(socket.current)
    socket.current = null
    processor.current?.disconnect()
    processor.current = null
    mic.current?.getTracks().forEach(track => track.stop())
    mic.current = null
    setMicStream(null)
    stopPlayback()
    void context.current?.close().catch(() => undefined)
    context.current = null
  }

  const fail = (message: string) => {
    if (ended.current) return
    ended.current = true
    trace.current?.end('failed')
    teardown()
    setProblem(message)
    setPhase('failed')
  }

  const finish = () => {
    if (!ended.current) {
      ended.current = true
      trace.current?.end('the call ended')
      teardown()
    }
    onEnd()
  }

  const userLine = (item: string | null, text: string, final: boolean) =>
    setLines(current => {
      const index = item ? current.findIndex(line => line.who === 'user' && line.item === item) : -1
      if (index >= 0) {
        const next = [...current]
        next[index] = { ...next[index]!, text, open: !final }
        return next
      }
      const closed = current.map(line => (line.open && line.who === 'assistant' ? { ...line, open: false } : line))
      return [...closed, { id: ++lineId.current, who: 'user' as const, item, text, open: !final }].slice(-8)
    })

  const assistantLine = (text: string, whole = false) =>
    setLines(current => {
      const index = current.findLastIndex(line => line.open && line.who === 'assistant')
      if (index >= 0) {
        const next = [...current]
        next[index] = { ...next[index]!, text: whole ? text : next[index]!.text + text, open: !whole }
        return next
      }
      if (whole && current.at(-1)?.who === 'assistant' && current.at(-1)?.text === text) return current
      return [...current, { id: ++lineId.current, who: 'assistant' as const, text, open: !whole }].slice(-8)
    })

  // MARK: Agent mode

  // A response waits while one is running: it goes once that one is done.
  const respond = () => {
    if (responding.current) wantsResponse.current = true
    else {
      responding.current = true
      send(responseCreate())
    }
  }

  // What the user says while the call reconnects reaches the model once it's back, as on the phone (issue 3874): in
  // either mode it's the next turn, so Hermes answers it when it answers each turn.
  const gap = useRef(new CallGap(profile))
  /** They said goodbye after a request made in a drop: the call ends once the model is done with the request. */
  const leaving = useRef(new LeaveTaking(() => !ended.current && endCall(), () => claim.current.isWaiting))
  const deliverGap = () => {
    if (!gap.current.pending) return leaving.current.resume()
    leaving.current.written()
    void gap.current.finish().then(words => {
      if (ended.current || ending.current) return
      if (!words) return ready.current ? leaving.current.nothing() : leaving.current.dropped()
      // Dropped again while Hermes transcribed: the words go once the call is back.
      if (!ready.current) {
        leaving.current.dropped()
        return gap.current.carry(words)
      }
      keep('user', words)
      userLine(null, words, true)
      // They asked to hang up while it was down.
      if (asksToEndCall(words)) return leaving.current.goodbyeInDrop() ? undefined : endCall()
      // A goodbye after a request, in a later drop or out loud since: the model answers the request first.
      leaving.current.came(gap.current.last, asksToEndCall(gap.current.last ?? ''))
      askFirst.current.heardInDrop(withoutGoodbye(words, gap.current.last))
      claim.current.heard(words)
      send(textTurn(gapNote(words)))
      respond()
      leaving.current.gave()
    })
  }

  // Closes once the goodbye has played out, or at the timeout. `reply`: how long the model has to start one.
  const endCall = (reply = 250) => {
    if (ending.current) return
    ending.current = true
    leaving.current.cancel()
    mic.current?.getAudioTracks().forEach(track => (track.enabled = false))
    const started = Date.now()
    const check = () => {
      if (ended.current) return
      if (Date.now() - started > END_TIMEOUT_MS || (!playing() && !responding.current)) {
        window.setTimeout(() => !ended.current && finish(), END_GRACE_MS)
        return
      }
      window.setTimeout(check, 250)
    }
    window.setTimeout(check, reply)
  }

  /** Said goodbye: at once, or once the model is done with what they asked for in a drop (hermes-conduit#5552). */
  const sayGoodbye = (reply?: number) => {
    if (!leaving.current.goodbye()) endCall(reply)
  }

  // The next request goes to the chat once it's free.
  const pump = () => {
    if (active.current || live.current.running || ending.current) return
    const next = queue.current.shift()
    if (!next) return
    active.current = { from: live.current.turnsDone, at: Date.now(), started: false }
    setChatTurnSeq(n => n + 1)
    live.current.onSay(next)
    chatRequest.current = chatWork(live.current.requestChatId, next, active.current.at)
    syncWork()
  }

  const answer = (id: string, name: string, result: Record<string, string>, speak = false) => {
    if ((callConnection.current.get(id) ?? connection.current) !== connection.current) return void trace.current?.step('Tool answer dropped: its connection was replaced')
    trace.current?.step(`Tool answered: ${result.status ?? 'ok'}`)
    if (speak) answers.current.set(id, { name, result })
    send(toolResult(id, result, speak))
    leaving.current.told(id)
  }

  // A request for the chat: it goes once the chat is free.
  const toChat = (request: string) => {
    const waits = !!active.current || live.current.running
    queue.current.push(request)
    pump()
    return waits ? QUEUED : SENT
  }

  const toolCall = (event: Extract<AgentFrame, { type: 'toolCall' }>) => {
    if (answered.current.has(event.id)) return
    answered.current.add(event.id)
    callConnection.current.set(event.id, connection.current)
    // The call is closing: nothing more goes to Hermes.
    if (ending.current) return
    trace.current?.step(`Tool call: ${event.name}`)
    claim.current.acted(event.name)
    leaving.current.handedOver(event.id)
    // A workstream's chat: its session takes the request, never a chat turn or job queued behind its question.
    const routeWorkstream = async (request: string, said: string[]): Promise<boolean> => {
      const routed = await live.current.sendToCallWorkstream?.(request)
      if (ended.current) return true
      if (!routed) return false
      if (!routed.passedOn) askFirst.current.settle(said, { status: 'error' })
      answer(event.id, event.name, workstreamToolResponse(routed), true)
      return true
    }
    if (event.args.invalid_arguments) return answer(event.id, event.name, BAD_ARGUMENTS)
    switch (event.name) {
      case ASK_THREAD: {
        const request = (event.args.request ?? '').trim()
        if (!request) return answer(event.id, event.name, NO_REQUEST)
        void askFirst.current.ask(ASK_THREAD, request).then(async asked => {
          if (ended.current) return
          if ('held' in asked) return answer(event.id, event.name, asked.held, true)
          if (await routeWorkstream(asked.request, asked.said)) return
          answer(event.id, event.name, toChat(asked.request), true)
        })
        return
      }
      case SEND_REQUEST:
        void askFirst.current.release().then(async release => {
          if (ended.current) return
          if (!release.send) return answer(event.id, event.name, release.result, true)
          if (await routeWorkstream(release.request, release.said)) return
          if (release.tool === ASK_THREAD) return answer(event.id, event.name, toChat(release.request), true)
          void jobs.current?.start(release.request).then(result => !ended.current && answer(event.id, event.name, askFirst.current.settle(release.said, result), true))
        })
        return
      case SET_ASK_FIRST: {
        const result = askFirst.current.setMode(event.args.mode)
        setAsking(askFirst.current.on)
        return answer(event.id, event.name, result)
      }
      case CALL_ME_WHEN_DONE:
        void (callbacks.current?.request(callbackScope(event.args)) ?? Promise.resolve({ status: 'unavailable', message: 'Not in a call.' })).then(
          result => !ended.current && answer(event.id, event.name, result, true)
        )
        return
      case START_JOB: {
        void askFirst.current.ask(START_JOB, (event.args.instructions ?? '').trim()).then(async asked => {
          if (ended.current) return
          if ('held' in asked) return answer(event.id, event.name, asked.held, true)
          if (await routeWorkstream(asked.request, asked.said)) return
          void jobs.current?.start(asked.request).then(result => !ended.current && answer(event.id, event.name, askFirst.current.settle(asked.said, result), true))
        })
        return
      }
      case LIST_JOBS: {
        const result = { ...(jobs.current?.list() ?? { summary: 'No background jobs are running.' }) }
        if (active.current) {
          result.active_chat_turn = formatAskThreadStatus(active.current.at)
        }
        return answer(event.id, event.name, result, true)
      }
      case REQUEST_PHOTO: {
        const reason = (event.args.reason ?? '').trim() || t('to get a clearer look')
        const displaced = photoRequestRef.current
        if (displaced && displaced.callId !== event.id && displaced.callId !== snappingRequest.current) {
          answer(displaced.callId, REQUEST_PHOTO, { status: 'superseded', message: 'A newer photo request replaced this one.' }, false)
        }
        setPhotoRequest({ callId: event.id, reason })
        return
      }
      case CANCEL_JOB:
        void jobs.current?.cancel(event.args.job_id).then(result => !ended.current && answer(event.id, event.name, result, true))
        return
      case INTERRUPT_JOB:
        void askFirst.current
          .withWords(event.args.message ?? '')
          .then(message => jobs.current?.followUp(event.args.job_id ?? '', message, event.args.kind === 'add') ?? { status: 'error', error: 'No jobs.' })
          .then(result => !ended.current && answer(event.id, event.name, result, true))
        return
      case FIND_CHAT:
        void finder.current.find(event.args.query ?? '').then(result => !ended.current && answer(event.id, event.name, result, true))
        return
      case READ_CHAT:
        void finder.current.read(event.args.number ?? '').then(result => !ended.current && answer(event.id, event.name, result, true))
        return
      case SHOW_ON_SCREEN: {
        const { card, result } = screenCard(event.args, ++cardId.current)
        if (card) setCards(current => withCard(current, card))
        return answer(event.id, event.name, result, true)
      }
      case READ_LAST_REPLY: {
        const reply = live.current.lastReply?.trim()
        return answer(event.id, event.name, reply ? readReply(reply) : NOTHING_TO_READ)
      }
      case ANSWER_APPROVAL:
        void answerApproval(live.current.requests, event.args.choice ?? '').then(result => !ended.current && answer(event.id, event.name, result, true))
        return
      case ANSWER_QUESTION:
        void answerQuestion(live.current.requests, event.args.answer ?? '').then(result => !ended.current && answer(event.id, event.name, result, true))
        return
      case END_CONVERSATION:
        // Not before the words of a drop.
        if (leaving.current.modelEnds(event.id)) return answer(event.id, event.name, NOT_ENDED)
        answer(event.id, event.name, { status: 'ending' })
        return endCall()
      default: {
        // One of the phone's reads the user lets Local Live make; the fast model speaks from its answer.
        const tool = phoneTool(phoneRef.current, event.name)
        if (!tool) return answer(event.id, event.name, UNKNOWN_TOOL)
        void callTool(profile, 'local-live', tool, event.args, browserRef.current).then(result => !ended.current && answer(event.id, event.name, result, true))
        return
      }
    }
  }

  const onAgentFrame = (frame: AgentFrame) => {
    if (frame.type === 'toolCall') return toolCall(frame)
    // The fast model stopped waiting: its answer is said as an update.
    const kept = answers.current.get(frame.id)
    if (!kept) return
    answers.current.delete(frame.id)
    updates.current.push(lateResultText(kept.name, kept.result))
  }

  // MARK: Turns

  // What the open turn said so far ends a line (or nothing was said yet).
  const endedLine = useRef(true)

  /** Words for the open turn, without blank lines: a line break ends a sentence for the server. */
  const delta = (id: string, text: string) => {
    let words = text.replace(/[ \t]*\n[\s]*/g, '\n')
    if (endedLine.current) words = words.replace(/^\s+/, '')
    if (!words) return
    endedLine.current = words.endsWith('\n')
    for (const chunk of deltaChunks(words)) send(turnDelta(id, chunk))
  }

  /** A line of the call's own after what the turn said. */
  const line = (id: string, text: string) => delta(id, `${endedLine.current ? '' : '\n'}${text}`)

  const closeTurn = (id: string) => {
    splitter.current = new SpokenSplitter()
    endedLine.current = true
    turn.current = null
    send(turnDone(id))
  }

  /** Hermes' words, as they come, into the open turn. */
  const speak = (text: string) => {
    const current = turn.current
    if (!current || !text) return
    current.spoke = true
    const spoken = splitter.current.feed(text)
    if (spoken) delta(current.id, spoken)
  }

  /** Ends the open turn: what was held is said, and the screen's part named. */
  const endTurn = () => {
    const current = turn.current
    if (!current) return
    const rest = splitter.current.finish()
    if (rest) delta(current.id, rest)
    if (splitter.current.leftOut) line(current.id, ON_SCREEN_LINE())
    closeTurn(current.id)
  }

  /** A line of the call's own in place of the rest of Hermes' reply. */
  const say = (id: string, text: string) => {
    if (turn.current?.id !== id) return
    turn.current.spoke = true
    if (text) line(id, text)
    closeTurn(id)
  }

  const assistantItems = () => live.current.items.filter((item): item is Extract<TranscriptItem, { kind: 'assistant' }> => item.kind === 'assistant' && !item.commentaryOf)

  /** Follows the reply running now: only what it writes from here on is spoken. */
  const followRunning = () => {
    const before = new Set<string>()
    const spoken = new Map<string, string>()
    for (const item of assistantItems()) {
      if (item.streaming) spoken.set(item.key, item.text)
      else before.add(item.key)
    }
    follow.current = { until: live.current.turnsDone + 1, at: Date.now(), started: live.current.running, before, spoken }
  }

  /** Hermes took the user's answer: the reply it goes on with is spoken in this turn. */
  const goOn = (id: string) => {
    if (!live.current.running) return say(id, '')
    if (!follow.current) followRunning()
  }

  /** The words of a turn the server asks for: an answer to what waits, or the chat's next message. */
  const runTurn = async (id: string, words: string) => {
    if (!words) return say(id, '')
    const waiting = live.current.requests
    // Two approvals wait (a held browser press and a Hermes approval, say): a plain yes can't say which, so each is answered on its card (#957).
    if (severalWaiting(waiting, 'approval')) return say(id, NEEDS_INPUT_LINE())
    // A plain yes or no to the approval Hermes waits on: it goes on, and its reply is spoken in this turn.
    const approval = waiting.find(r => r.method === 'approval')
    const decision = approval ? plainDecision(words) : null
    if (approval && decision) {
      const result = await answerApproval(waiting, decision)
      if (ended.current || turn.current?.id !== id) return
      if (result.status === 'sent') return goOn(id)
    } else if (approval) {
      // Anything else while it waits: the call says again what it waits on.
      const view = approvalView(approval.params)
      return say(id, approvalLine(view.description || view.command || ''))
    }
    // The answer to the question Hermes asks: its next question is read out, or its reply goes on here.
    const clarify = waiting.find(r => r.method === 'clarify' && openQuestion(r))
    if (clarify && severalWaiting(waiting, 'clarify')) return say(id, NEEDS_INPUT_LINE())
    if (clarify) {
      const result = await answerQuestion(waiting, spokenChoice(words))
      if (ended.current || turn.current?.id !== id) return
      if (result.status === 'answered') {
        const next = openQuestion(clarify)
        if (next) return say(id, spokenQuestion(next, clarifyQuestions(clarify.params).length > 1))
        return goOn(id)
      }
    }
    // A workstream's chat takes an explicit request through its send, interrupting its work or waiting on its
    // question, never as a chat turn that a busy chat would refuse.
    const routed = live.current.sendToCallWorkstream ? await live.current.sendToCallWorkstream(words) : null
    if (ended.current || turn.current?.id !== id) return
    if (routed) {
      follow.current = null
      say(id, workstreamSpokenLine(routed))
      return
    }
    // The user spoke again while Hermes was still on the call's last turn: the words go into that reply.
    const sessionId = live.current.liveId
    if (follow.current && live.current.running && sessionId) {
      const correction = await correctTurn(sessionId, words, profile)
      if (ended.current || turn.current?.id !== id) return
      if (correction === 'unconfirmed') return say(id, UNCONFIRMED_CHANGE())
      if (correction !== 'rejected') {
        // What the reply said before the user cut in isn't said again; Hermes' words from here are this turn's.
        live.current.onCorrected?.(words, correction !== 'queued')
        const queued = correction === 'queued'
        followRunning()
        if (queued && follow.current) follow.current.until += 1
        return
      }
      // The reply ended meanwhile: the words are a turn of their own.
      follow.current = null
    }
    // Hermes is on a turn the call didn't send (typed, or from another device): the chat can't take another yet.
    if (live.current.running || follow.current) return say(id, BUSY_LINE())
    const before = new Set(assistantItems().map(item => item.key))
    follow.current = { until: live.current.turnsDone + 1, at: Date.now(), started: false, before, spoken: new Map() }
    live.current.onSay(words)
  }

  const onTurn = (id: string, text: string) => {
    const words = text.trim()
    // The readiness check's ask: answered with nothing, so the server says nothing.
    if (marker.current && words === marker.current) {
      // The greeting, once per call, is the check's answer: the server reads it as written, and it's the cue to talk.
      // A call answered from Hermes' ring says why it rang instead, greeting or not (issue 2040).
      const greeting = greeted.current ? null : brief ? spokenBrief(brief) : spokenGreeting()
      if (greeting) {
        greeted.current = true
        checking.current = false
        trace.current?.step("Greeting sent as the check's answer")
        for (const chunk of deltaChunks(greeting)) send(turnDelta(id, chunk))
      }
      send(turnDone(id))
      if (!ready.current) becomeReady()
      return
    }
    checking.current = false
    // Words that end the call are no turn for Hermes, whether the server sends them as a turn or a transcript first.
    if (ending.current || asksToEndCall(words)) {
      send(turnDone(id))
      return sayGoodbye()
    }
    // The plugin cancels a turn before sending the next: whatever was open has nobody waiting.
    turn.current = { id, spoke: false }
    splitter.current = new SpokenSplitter()
    endedLine.current = true
    void runTurn(id, words).catch(() => say(id, FAILURE_LINE()))
  }

  // MARK: Readiness

  const startCheck = () => {
    const words = readinessMarker()
    marker.current = words
    checking.current = true
    checkStarted.current = false
    window.clearTimeout(askTimer.current)
    askTimer.current = undefined
    send(readinessCheck(words))
  }

  const becomeReady = () => {
    attempt.current = 0
    if (ready.current) return
    ready.current = true
    window.clearTimeout(askTimer.current)
    askTimer.current = undefined
    trace.current?.step(agent.current ? 'Session ready (agent mode, server VAD)' : 'Session ready (Hermes answers each turn, server VAD)')
    setPhase('listening')
    deliverGap()
    // No old camera or photo survives a reconnect. The new read restores
    // only the button, never an active capture session.
    unwatchVideo.current = watchVideoSetting(profile, async () => {
      const path = dashboardProfilePath(`${STATUS_PATH}?video_only=true`, profile)
      const status = await gateway.http<{ video?: boolean; speech_server?: {protocol?: string; video?: boolean} }>('GET', path, undefined, 3000)
      // New hosts answer for this socket. Legacy full status describes
      // configuration only, not whether MiniCPM dialled in audio mode.
      if (status.speech_server?.protocol === 'map.realtime') return legacyOmni.current && status.speech_server.video === true
      return status.video === true
    }, applyVideo)
    if (mutedRef.current) {
      send(audioStateFrame(true))
    }
    // A server that never ends the check's response mustn't hide the call's own replies.
    // Not a later connection's: that one has a check of its own.
    const id = connection.current
    window.setTimeout(() => {
      if (connection.current === id) checking.current = false
    }, READY_UNMUTE_FALLBACK_MS)
  }

  // MARK: The server's frames

  const onFrame = (text: string) => {
    const tool = agent.current ? agentFrame(text) : null
    if (tool) return onAgentFrame(tool)
    const frame = turnFrame(text)
    if (frame) {
      if (frame.type === 'turn') onTurn(frame.id, frame.text)
      else if (turn.current?.id === frame.id) {
        turn.current = null
        splitter.current = new SpokenSplitter()
      }
      return
    }
    if (!checking.current && stopsPlayback(text)) {
      stopPlayback()
      gate.current.replyEnded()
      reply.current.cancelled()
    }
    const event = decode(text)
    if (!event) return
    switch (event.type) {
      case 'ready':
        if (!marker.current) startCheck()
        return
      case 'error':
        trace.current?.step(marker.current ? 'Server error' : 'Server refused the setup')
        // Before the session is set up, the server refused it; a server that can't take the check goes ready anyway.
        if (!marker.current) return fail(refusedLine(event.message))
        if (!ready.current) {
          checking.current = false
          becomeReady()
        }
        return
      case 'responseStarted':
        if (checking.current) {
          // Once the check is answered, a response after its own is the call's: it plays though the server never
          // ended the check's (notifier issue 2085).
          if (!ready.current || !checkStarted.current) {
            // It may be the check's own, whose ask can take a cold server longer than the grace.
            window.clearTimeout(askTimer.current)
            askTimer.current = undefined
            checkStarted.current = true
            return
          }
          checking.current = false
        }
        responding.current = true
        leaving.current.modelSpeaks()
        gate.current.replyStarted()
        keep('assistant', reply.current.started())
        return
      case 'responseDone':
        if (checking.current) {
          if (ready.current) {
            checking.current = false
            return
          }
          // Not the check's, if its ask is still coming: one the server started by itself (a line of its own as the
          // call connects). No ask soon after means the server's model isn't Hermes here.
          checkStarted.current = false
          askTimer.current ??= window.setTimeout(() => {
            if (!ready.current) fail(ANSWERED_WITHOUT_HERMES())
          }, READY_ASK_GRACE_MS)
          return
        }
        responding.current = false
        gate.current.replyEnded()
        // A response that ended without its transcript's end (cancelled, or cut off) keeps what was heard of it.
        keepHeard()
        if (wantsResponse.current) {
          wantsResponse.current = false
          respond()
        } else leaving.current.modelFinished()
        return
      case 'speechStarted':
        userSpeaking.current = true
        userSpokeAt.current = Date.now()
        trace.current?.speechStarted()
        // The server heard the user over a reply: it drops the rest, and the saved turn is what was heard.
        if (responding.current || gate.current.replying || playing()) reply.current.cancelled()
        stopPlayback()
        gate.current.replyEnded()
        return
      case 'speechStopped':
        trace.current?.speechStopped()
        userSpeaking.current = false
        userSpokeAt.current = Date.now()
        userStoppedAt.current = Date.now()
        return
      case 'input':
        userSpokeAt.current = Date.now()
        leaving.current.heard(event.text, true)
        if (event.final && !asksToEndCall(event.text)) leaving.current.wentOn()
        askFirst.current.heard(event.text, true)
        userLine(event.itemId, event.text, event.final)
        if (event.final) {
          keep('user', event.text)
          // The transcript can come after the call it asked for.
          claim.current.heard(event.text, { saidAt: userStoppedAt.current || undefined })
          // The model may not call end_conversation, or hand the words over instead.
          if (asksToEndCall(event.text)) sayGoodbye(END_REPLY_MS)
        }
        return
      case 'audio':
        if (!checking.current && !ended.current && gate.current.audio(responding.current)) play(event.pcm)
        return
      case 'output':
        askFirst.current.modelSpoke()
        if (checking.current || !gate.current.words(responding.current)) return
        reply.current.words(event.text)
        assistantLine(event.text)
        return
      case 'outputDone': {
        if (checking.current) return
        // Cut (Interrupt, or the server heard the user): the line and the saved call keep what was heard of it,
        // not the words nobody played, and a response that ended first has saved it already.
        const turn = reply.current.transcript(event.text)
        if (turn) {
          keep('assistant', turn.keep)
          claim.current.said(turn.keep)
        }
        if (turn?.whole) assistantLine(event.text, true)
        else closeReplyLine()
        return
      }
      default:
        return
    }
  }

  // Shows speaking while the server's audio plays.
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (ended.current || !ready.current) return
      const speaking = playing() || gate.current.replying
      setPhase(current => (current === 'failed' ? current : speaking ? 'speaking' : 'listening'))
      // Agent mode: Hermes' replies and what it waits on go to the fast model once the conversation is quiet.
      const quiet = !responding.current && !speaking && !userSpeaking.current && Date.now() - userSpokeAt.current > USER_QUIET_MS
      // Without a fast model Hermes answers every turn itself, with its own tools.
      if (agent.current && quiet && !ending.current && !turn.current && !updates.current.length && claim.current.take()) {
        trace.current?.step('The model spoke of work it never handed over: told nothing ran')
        updates.current.push(ASK_THREAD_CLAIM_NOTE)
      }
      if (agent.current && quiet && !ending.current && !turn.current && updates.current.length) {
        const update = updates.current.shift()!
        if (update !== ASK_THREAD_CLAIM_NOTE) claim.current.told()
        reportSent(update)
        send(textTurn(update))
        leaving.current.modelSpeaks()
        respond()
      }
    }, 200)
    return () => window.clearInterval(timer)
  }, [])

  // Connect once; hang up on leaving.
  useEffect(() => {
    stopReading()
    // StrictMode mounts twice in a dev build with the same refs: the second run starts the call afresh, and the
    // first run's work still on its way stops at its next check instead of leaving it on Connecting… (desktop#669).
    ended.current = false
    ending.current = false
    // The first run's teardown saved its empty call: the real call saves again when it ends.
    saved.current = false
    let gone = false
    const over = () => gone || ended.current
    let readyTimer = 0
    let keepalive = 0
    const stopListening = window.conduit.onLive(event => {
      if (event.id !== socket.current) return
      if (event.type === 'open') {
        trace.current?.step('Socket open, setup sent')
        // Told asking first as the call's switch is now, a reconnect included.
        if (agent.current) send(agentConfigure(agentWith.current ? liveInstructions({ ...agentWith.current, asksFirst: askFirst.current.on }) : agent.current, [
            ...FUNCTION_TOOLS,
            REQUEST_PHOTO_TOOL,
            ...phoneRef.current.tools.map(tool => ({ type: 'function', ...tool }))
          ]))
        send(sessionUpdate())
      } else if (event.type === 'message') onFrame(event.data)
      else if (event.type === 'close') {
        socket.current = null
        trace.current?.step(`Socket closed (${event.code ?? 'no code'})`)
        if (over()) return
        if (!isRefusalClose(event.code, event.reason)) {
          // A live call that dropped opens a new session at once; a setup that failed is tried again after a pause.
          if (ready.current) return void reopen(0)
          if (attempt.current < RECONNECT_ATTEMPTS && connection.current > 0) return void retryAfter(attempt.current)
        }
        const reason = event.reason.trim() || (event.code === 1000 || event.code === 1005 ? '' : String(event.code))
        if (!ready.current) fail(refusedLine(reason))
        else fail(reason ? refusedLine(reason) : t('The connection to Hermes dropped.'))
      }
    })
    const openSocket = async (initial?: unknown): Promise<boolean> => {
      const status = initial === undefined
        ? await gateway.http('GET', dashboardProfilePath(STATUS_PATH, profile), undefined, 3000).catch(() => null)
        : initial
      if (over()) return false
      const server = (status as {speech_server?: {protocol?: string; video?: boolean}} | null)?.speech_server
      legacyOmni.current = server?.protocol === 'map.realtime' && server.video === true
      trace.current?.step('Opening the socket')
      const opened = await window.conduit.liveOpen(SOCKET_PATH, dashboardProfileQuery(profile))
      if (!opened.ok) {
        trace.current?.step('The socket did not open')
        if (attempt.current < RECONNECT_ATTEMPTS && connection.current > 0) return retryAfter(attempt.current), false
        fail(/\b404\b/.test(opened.error) ? PLUGIN_MISSING() : t('Could not open the Local Live connection.'))
        return false
      }
      if (over()) {
        window.conduit.liveClose(opened.id)
        return false
      }
      socket.current = opened.id
      window.clearTimeout(readyTimer)
      readyTimer = window.setTimeout(() => {
        if (!ready.current) fail(READY_TIMED_OUT())
      }, READY_TIMEOUT_MS)
      return true
    }
    // A new connection, and so a new session: what the old one was saying stops, and the new one is checked again.
    const reopen = (next: number) => {
      if (over()) return
      attempt.current = next
      connection.current += 1
      marker.current = null
      checking.current = false
      window.clearTimeout(askTimer.current)
      askTimer.current = undefined
      if (ready.current) {
        ready.current = false
        disconnectVideo()
        responding.current = false
        stopPlayback()
        gate.current.replyEnded()
        keepHeard()
        setPhase('reconnecting')
        // Its buttons go with it: the keyboard keeps a place in the call.
        if (document.activeElement?.closest('.call-photo-request')) muteButtonRef.current?.focus()
        setPhotoRequest(null)
        setPhotoRequestBusy(false)
        snappingRequest.current = null
        leaving.current.pause()
        askFirst.current.dropped()
        if (gap.current.begin(mic.current)) playDropCue()
        trace.current?.step('Connection lost: opening a new session')
      }
      void openSocket()
    }
    const retryAfter = (failed: number) => {
      window.clearTimeout(readyTimer)
      window.clearTimeout(askTimer.current)
      askTimer.current = undefined
      trace.current?.step(`Setup failed: trying again in ${reconnectDelayMs(failed) / 1000} s`)
      window.setTimeout(() => !over() && reopen(failed + 1), reconnectDelayMs(failed))
    }
    const connect = async () => {
      trace.current = startCallTrace('Local Live')
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
        if (over()) return stream.getTracks().forEach(track => track.stop())
        trace.current.step(micStep(stream))
        mic.current = stream
        setMicStream(stream)
        const ctx = new AudioContext({ sampleRate: SAMPLE_RATE })
        context.current = ctx
        const statusBody = await gateway.http('GET', dashboardProfilePath(STATUS_PATH, profile), undefined, 30_000).catch(() => null)
        const parsedStatus = statusBody ? localStatus(statusBody, null) : null
        if (over()) return
        if (localLiveAgent() || parsedStatus?.omniDirect) {
          // Agent mode when the host has a fast model or a speech server whose own model answers.
          // Direct-omni hosts have no separate speech server, so they always require conduit.agent.
          if (parsedStatus?.ownModel || parsedStatus?.front?.available || parsedStatus?.omniDirect) {
            const persona = localLivePersona() ? await gateway.http('GET', withProfile(PERSONALITY_PATH, profile)).then(personaText, () => '') : ''
            const turns = (seed ?? live.current.items).flatMap((item): { role: 'user' | 'assistant'; text: string }[] =>
              item.kind === 'user' || item.kind === 'assistant' ? [{ role: item.kind, text: item.text }] : []
            )
            const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
            const [asked, phoneReads, browser] = await Promise.all([askedQuestionsForCall(profile), loadPhoneReads(profile, 'local-live'), loadCallBrowser()])
            browserRef.current = browser
            phoneRef.current = withCallBrowser(phoneReads, browser)
            setAgentMode(true)
            agentWith.current = {
              lookups: AGENT_LOOKUPS,
              announces: false,
              extra: AGENT_INSTRUCTIONS + clockInstructions(new Date(), timeZone),
              language: language(),
              persona,
              asked: asked + (brief ? briefBlock(brief, false) : ''),
              chat: chatContext(resumed.current?.turns ?? turns, !!resumed.current),
              phoneNow: phoneReads.context,
              phoneTools: phoneReads.tools,
              browser: callBrowserBlock(browser)
            }
            agent.current = liveInstructions(agentWith.current)
          }
          if (over()) return
        }
        if (!(await openSocket(statusBody ?? null))) return
        const source = ctx.createMediaStreamSource(stream)
        const node = ctx.createScriptProcessor(2048, 1, 1)
        processor.current = node
        echo.current = echoDelay(ctx, micLatency(stream), node.bufferSize / ctx.sampleRate)
        trace.current?.step(
          gate.current.talkOver
            ? 'Microphone open while a reply plays (talk over it on the speaker)'
            : `Microphone closed while a reply arrives and plays, and ${Math.round(echo.current * 1000 + ECHO_TAIL_MS)} ms after`
        )
        node.onaudioprocess = event => {
          if (!ready.current || over() || mutedRef.current) return
          // While the server talks on the speakers, its own voice isn't sent back.
          if (gate.current.holds(ctx, playUntil.current, echo.current)) return
          const samples = event.inputBuffer.getChannelData(0)
          trace.current?.audio(samples, SAMPLE_RATE)
          send(audioAppend(samples))
        }
        source.connect(node)
        node.connect(ctx.destination)
        keepalive = window.setInterval(() => send(KEEPALIVE), KEEPALIVE_MS)
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e)
        if (e instanceof DOMException && (e.name === 'NotAllowedError' || e.name === 'SecurityError'))
          fail(t("CollaborativeIA can't use the microphone. Allow it for CollaborativeIA in your computer's privacy settings, then try again."))
        else if (e instanceof DOMException && e.name === 'NotFoundError') fail(t('No microphone found.'))
        else fail(message)
      }
    }
    void connect()
    return () => {
      window.clearTimeout(readyTimer)
      window.clearTimeout(askTimer.current)
      window.clearInterval(keepalive)
      stopListening()
      gone = true
      ended.current = true
      teardown()
      // Still waiting for the chat: they go once it's free.
      if (queue.current.length) onLeft?.(queue.current.splice(0))
    }
  }, [])

  // The followed reply: its new words are spoken as they're written, and its end ends the turn.
  useEffect(() => {
    const current = follow.current
    if (!current || ended.current) return
    if (running) current.started = true
    for (const item of items) {
      if (item.kind !== 'assistant' || item.commentaryOf || current.before.has(item.key)) continue
      const said = current.spoken.get(item.key)
      if (said === undefined) {
        // A new paragraph of the reply, after a tool ran.
        if (current.spoken.size) speak('\n')
        current.spoken.set(item.key, item.text)
        speak(item.text)
      } else if (item.text.length > said.length && item.text.startsWith(said)) {
        current.spoken.set(item.key, item.text)
        speak(item.text.slice(said.length))
      }
    }
    if (!running && turnsDone >= current.until) {
      claimedTurnsDone.current = Math.max(claimedTurnsDone.current, turnsDone)
      follow.current = null
      // A reply whose words never streamed is said whole.
      if (turn.current && !turn.current.spoke && lastReply?.trim()) speak(lastReply)
      endTurn()
      return
    }
    if (running || current.started) return
    // Never started (the chat refused it): let it go, so the call isn't stuck.
    const timer = window.setTimeout(() => {
      if (follow.current === current && !current.started) {
        follow.current = null
        if (turn.current) say(turn.current.id, FAILURE_LINE())
      }
    }, SEND_STALL_MS)
    return () => window.clearTimeout(timer)
  }, [items, running, turnsDone, lastReply])

  // Agent mode: a request's reply is told once its turn ends, then the next request goes.
  useEffect(() => {
    const current = active.current
    if (!current || ended.current) return
    if (running) {
      current.started = true
      return
    }
    // The side chat was decided in this commit while its id is still to come: its own count is the request's to keep.
    // No early return: the count now matches the baseline, and the never-started watchdog below stays armed.
    rebaseRequestCount(current, turnsDone)
    if (turnsDone !== current.from) {
      claimedTurnsDone.current = Math.max(claimedTurnsDone.current, turnsDone)
      active.current = null
      chatRequest.current = null
      syncWork()
      updates.current.push(turnPrompt(lastReply, lastFailure))
      pump()
      return
    }
    const timer = window.setTimeout(() => {
      if (active.current === current && !current.started) {
        active.current = null
        chatRequest.current = null
        syncWork()
        updates.current.push(NO_REPLY)
        pump()
      }
    }, SEND_STALL_MS)
    return () => window.clearTimeout(timer)
  }, [running, turnsDone, lastReply, lastFailure])

  // Mode 2: emit quiet 12 s / 20 s progress notes while an ask_thread turn runs long so the fast model doesn't re-ask.
  useEffect(() => {
    if (!agentMode || !chatEscalating) return
    let repeatTimer = 0
    const emitNote = () => {
      if (ended.current || !active.current) return
      const elapsed = Math.max(1, Math.round((Date.now() - active.current.at) / 1000))
      const note = `[Background progress only — do not speak unless asked. Hermes is still working on the current chat turn (elapsed ${elapsed}s); wait for the result instead of asking again.]`
      const existing = updates.current.findIndex(item => item.startsWith('[Background progress only — do not speak unless asked. Hermes is still working on the current chat turn'))
      if (existing >= 0) updates.current[existing] = note
      else updates.current.push(note)
    }
    const firstTimer = window.setTimeout(() => {
      emitNote()
      repeatTimer = window.setInterval(emitNote, 20_000)
    }, 12_000)
    return () => {
      window.clearTimeout(firstTimer)
      if (repeatTimer) window.clearInterval(repeatTimer)
    }
  }, [agentMode, chatEscalating, chatTurnSeq])

  // Mode 2: inject a compact quiet note when Hermes finishes an out-of-band turn in the attached chat.
  useEffect(() => {
    const prev = observedTurnsDone.current
    observedTurnsDone.current = turnsDone
    if (ended.current || !agent.current || turnsDone <= prev) return
    // Skip turns already consumed by the call's own ask_thread or follow effects.
    if (turnsDone <= claimedTurnsDone.current || active.current || follow.current) return
    const replyText = lastReply?.trim()
    if (!replyText || replyText === '[SILENT]') return
    const lastUser = [...items].reverse().find(item => item.kind === 'user')
    updates.current.push(outOfBandChatNote(lastUser?.kind === 'user' ? lastUser.text : null, replyText))
  }, [turnsDone, lastReply, items])

  // What Hermes waits on: said in the open turn and answered by the user's next words, or in agent mode told to the fast model.
  useEffect(() => {
    for (const request of requests) {
      if (told.current.has(request.id)) continue
      told.current.add(request.id)
      const current = turn.current
      if (!current) {
        const update = agent.current ? requestUpdate(request, requests) : null
        if (update) updates.current.push(update)
        continue
      }
      if (request.method === 'approval') {
        const view = approvalView(request.params)
        // Beside another approval a yes can't say which (runTurn answers neither), so the cards are named instead (#957).
        say(current.id, severalWaiting(requests, 'approval') ? NEEDS_INPUT_LINE() : approvalLine(view.description || view.command || ''))
      } else {
        const question = openQuestion(request)
        const ask = question && !severalWaiting(requests, 'clarify')
        say(current.id, ask ? spokenQuestion(question, clarifyQuestions(request.params).length > 1) : NEEDS_INPUT_LINE())
      }
    }
  }, [requests])

  // The microphone is closed while the server talks, so this is how the user cuts in: what plays stops, and the
  // server is told, since one that shuts its own microphone while it speaks listens again only then.
  const interrupt = () => {
    if (!gate.current.replying && !playing()) return
    trace.current?.step('Interrupt pressed')
    stopPlayback()
    gate.current.interrupt()
    if (gate.current.dropped) reply.current.cancelled()
    // Sent even when the reply has ended and only its tail plays: a server that shut its own microphone for the
    // reply can't know the playback stopped (the phone's ruling, hermes-conduit #1331).
    send(RESPONSE_CANCEL)
    setPhase(current => (current === 'speaking' ? 'listening' : current))
  }

  const toggleMute = () => {
    const next = !muted
    setMuted(next)
    mutedRef.current = next
    gap.current.setMuted(next)
    if (!ended.current && ready.current) send(audioStateFrame(next))
    // A muted microphone sends nothing: a short silence ends the user's turn now.
    if (next && ready.current) send(audioAppend(SILENCE))
  }

  const status =
    phase === 'starting'
      ? t('Connecting…')
      : phase === 'reconnecting'
        ? t('Reconnecting…')
      : phase === 'listening'
        ? muted
          ? t('Muted')
          : t('Listening')
        : phase === 'speaking'
          ? t('Speaking')
          : t('Interrupted')

  // A picture on the call's chat: vision-capable Local Live calls receive it as a pinned video frame.
  useEffect(() => {
    if (!pictureNote || ended.current) return
    const sameGrant = !videoGrant || (videoGrant.current !== null && pictureNote.videoGrant === videoGrant.current)
    const seen = sameGrant && pictureNote.change === 'shown' && !!pictureNote.frame && videoSupportedRef.current && ready.current && !!socket.current
    if (seen) {
      send(videoDataFrame(pictureNote.frame!, pictureNote.kind === 'screenshot' ? 'screenshot' : 'photo', true))
    }
    updates.current.push(pictureNoteText(pictureNote, seen))
  }, [pictureNote?.id])

  const [videoError, setVideoError] = useState<string | null>(null)
  const videoButtonRef = useRef<HTMLButtonElement | null>(null)
  const muteButtonRef = useRef<HTMLButtonElement | null>(null)
  const attemptingVideoSource = useRef<LiveVideoSource>('camera')

  const liveVideoErrorText = (err: unknown, source: LiveVideoSource): string | null => {
    if (source === 'screen') {
      if (err instanceof DOMException && err.name === 'AbortError') return null
      if (err instanceof DOMException && err.name === 'NotAllowedError') {
        return t('Screen sharing didn’t start.')
      }
      if (err instanceof DOMException && err.name === 'SecurityError') {
        return window.conduit.platform === 'darwin'
          ? t('CollaborativeIA couldn’t capture the screen. On a Mac, allow Screen Recording for CollaborativeIA in System Settings, then try again.')
          : t('Could not start live video.')
      }
      return t('Could not start live video.')
    }
    if (err instanceof DOMException && (err.name === 'NotAllowedError' || err.name === 'SecurityError')) {
      return t("CollaborativeIA can't use the camera. Allow it for CollaborativeIA in your computer's privacy settings, then try again.")
    }
    if (err instanceof DOMException && err.name === 'NotFoundError') {
      return t('No camera found.')
    }
    return t('Could not start live video.')
  }

  const refreshVideoCameras = () => {
    void listVideoCameras().then(list => {
      if (!ended.current) setVideoCameras(list)
    })
  }

  const startLiveVideo = (source: LiveVideoSource, deviceId?: string) => {
    setVideoError(null)
    if (ended.current || !ready.current || !videoSupportedRef.current) return
    const epoch = videoEpoch.current
    attemptingVideoSource.current = source
    videoSession.current ??= new LocalLiveVideoSession(
      (active, src, stream, label) => {
        if (active && epoch !== videoEpoch.current) return
        setLiveVideoSource(active ? src : null)
        setLiveVideoStream(stream)
        setLiveVideoLabel(active ? (label ?? '') : '')
        setLiveVideoDeviceId(active && src === 'camera' ? (videoSession.current?.currentDeviceId ?? null) : null)
        if (active) {
          setVideoError(null)
          if (src === 'camera') refreshVideoCameras()
        }
        if (!ended.current && ready.current && epoch === videoEpoch.current) send(videoStateFrame(active, src, label))
      },
      (jpegB64, src) => {
        if (!ended.current && ready.current && videoSupportedRef.current && epoch === videoEpoch.current) {
          send(videoDataFrame(jpegB64, src, false))
        }
      },
      err => {
        if (!ended.current) setVideoError(liveVideoErrorText(err, attemptingVideoSource.current))
      }
    )
    void videoSession.current.start(source, deviceId)
  }

  const stopLiveVideo = () => {
    setVideoError(null)
    videoSession.current?.stop()
  }

  /** Whether Hermes got the picture, and whether the call's model was sent it too. */
  const freezeAndSendSnapshot = async (prompt = FREEZE_SNAPSHOT_PROMPT): Promise<{ ok: boolean; seen: boolean }> => {
    setVideoError(null)
    const epoch = videoEpoch.current
    const snap = videoSession.current?.captureHighResSnapshot()
    if (!snap || !onSendSnapshot) {
      if (!ended.current) setVideoError(t('Couldn’t send the snapshot.'))
      return { ok: false, seen: false }
    }
    setFreezingSnapshot(true)
    try {
      const ok = await onSendSnapshot(snap.dataUrl, snap.source === 'screen' ? 'screenshot' : 'picture', prompt)
      if (!ok) {
        if (!ended.current) setVideoError(t('Couldn’t send the snapshot.'))
        return { ok: false, seen: false }
      }
      const seen = !ended.current && ready.current && videoSupportedRef.current && epoch === videoEpoch.current
      if (seen) {
        send(videoDataFrame(snap.relayBase64, snap.source === 'screen' ? 'screenshot' : 'photo', true))
        if (agent.current) send(agentNote('[Call environment: user froze and shared a high-resolution snapshot from live video with Hermes.]'))
      }
      return { ok: true, seen }
    } finally {
      if (!ended.current) setFreezingSnapshot(false)
    }
  }

  const handlePhotoRequestSnap = async () => {
    const req = photoRequest
    if (!req) return
    setVideoError(null)
    setPhotoRequestBusy(true)
    snappingRequest.current = req.callId
    try {
      let ok = false
      let seen = false
      const prompt = `[Requested snapshot — ${req.reason}. Reply [SILENT] unless you need to answer now.]`
      const usedLiveVideo = videoSession.current?.active === true
      if (usedLiveVideo) {
        ;({ ok, seen } = await freezeAndSendSnapshot(prompt))
      } else {
        const epoch = videoSupportedRef.current ? videoEpoch.current : null
        const shot = await window.conduit.screenshot().catch(() => null)
        if (shot && onSendSnapshot) {
          const relayFrame = videoSupportedRef.current ? await modelFrame(dataUrlBlob(shot)).catch(() => null) : null
          ok = await onSendSnapshot(shot, 'screenshot', prompt)
          if (ok && relayFrame && epoch === videoEpoch.current && !ended.current && ready.current && videoSupportedRef.current) {
            send(videoDataFrame(relayFrame, 'screenshot', true))
            seen = true
          }
        }
      }
      if (!ended.current) {
        if (!ok && !usedLiveVideo) setVideoError(t('Couldn’t send the snapshot.'))
        if (photoRequestRef.current?.callId === req.callId) {
          setPhotoRequest(null)
        }
        answer(req.callId, REQUEST_PHOTO, ok ? photoSent(seen) : { status: 'failed', message: 'Could not capture a snapshot.' }, true)
      }
    } finally {
      // After a reconnect the card may be a newer request's, busy with its own.
      if (snappingRequest.current === req.callId) {
        snappingRequest.current = null
        if (!ended.current) setPhotoRequestBusy(false)
      }
    }
  }

  const handlePhotoRequestDismiss = () => {
    const req = photoRequest
    if (!req) return
    setPhotoRequest(null)
    answer(req.callId, REQUEST_PHOTO, { status: 'declined', message: 'The user chose not to share a photo right now.' }, true)
  }

  const runningJob = jobList.find(job => job.status === 'running') ?? null
  const escalatedToHermes = agentMode && (chatEscalating || runningJob !== null)
  const escalationDetail = runningJob?.step ? ` · ${runningJob.step}` : ''

  return (
    <>
      <CallCards cards={cards} jobs={jobList} />
      <div className={`voice-call live phase-${phase}`} role="region" aria-label={t('Voice call')}>
        <div className="voice-call-status">
          <MicLevelBars stream={micStream} phase={phase} muted={muted} />
          <div className="voice-call-words">
            <strong>{status}</strong>
            {problem ? <span className="voice-call-problem">{problem}</span> : modeMenu ? null : <span className="meta">{t('Local Live')}</span>}
            {escalatedToHermes ? (
              <span className="call-escalation-badge" role="status">
                {`${t('Working in Hermes')}${escalationDetail}`}
              </span>
            ) : null}
            {modeMenu}
          </div>
        </div>
        {videoError ? (
          <div className="voice-call-problem" role="alert">
            {videoError}
          </div>
        ) : null}
        {photoRequest ? (
          <CallPhotoRequestCard
            reason={photoRequest.reason}
            hasLiveVideo={liveVideoSource !== null}
            busy={photoRequestBusy}
            focusTargetRef={videoButtonRef}
            fallbackFocusRef={muteButtonRef}
            onSnap={() => void handlePhotoRequestSnap()}
            onDismiss={handlePhotoRequestDismiss}
          />
        ) : null}
        <CallVideoPreview
          stream={liveVideoStream}
          source={liveVideoSource}
          label={liveVideoLabel}
          focusTargetRef={videoButtonRef}
          onFreeze={onSendSnapshot ? () => void freezeAndSendSnapshot() : undefined}
          freezing={freezingSnapshot}
          onStop={stopLiveVideo}
        />
        <CallLines lines={lines} />
        <div className="voice-call-buttons">
          {pictureControls}
          {videoSupported ? (
            <CallVideoButton
              activeSource={liveVideoSource}
              activeDeviceId={liveVideoDeviceId}
              cameras={videoCameras}
              canShareScreen={window.conduit.hasScreenPicker === true}
              disabled={phase === 'failed' || phase === 'starting'}
              buttonRef={videoButtonRef}
              onOpenMenu={refreshVideoCameras}
              onStart={startLiveVideo}
              onStop={stopLiveVideo}
            />
          ) : null}
          {agentMode ? (
            <AskFirstButton
              on={asking}
              onToggle={() => {
                const on = !askFirst.current.on
                const dropped = askFirst.current.set(on)
                setAsking(on)
                updates.current.push(switchedNote(on, dropped))
              }}
            />
          ) : null}
          {phase === 'failed' ? (
            <button className="secondary" onClick={onClassic}>
              {t('Classic voice')}
            </button>
          ) : null}
          {phase === 'speaking' ? (
            <button className="secondary" onClick={interrupt}>
              {t('Interrupt')}
            </button>
          ) : null}
          <button
            ref={muteButtonRef}
            className={`voice-call-round${muted ? ' on' : ''}`}
            aria-label={muted ? t('Unmute microphone') : t('Mute microphone')}
            title={muted ? t('Unmute microphone') : t('Mute microphone')}
            disabled={phase === 'failed'}
            onClick={toggleMute}
          >
            <Icon name={muted ? 'micOff' : 'mic'} />
          </button>
          <button className="voice-call-round end" aria-label={t('End call')} title={t('End call')} onClick={finish}>
            <Icon name="phoneDown" />
          </button>
        </div>
      </div>
    </>
  )
}
