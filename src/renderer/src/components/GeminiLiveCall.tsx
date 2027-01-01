import { micStep, startCallTrace, type CallTrace } from '../state/callTrace'
import { CallLines } from './CallLines'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { CALL_ME_WHEN_DONE, CallBacks, callbackScope, chatWork, jobWork, withSession, type CallWork } from '../state/callbacks'
import { language, t } from '@shared/i18n'
import { gateway } from '../gateway'
import { stopReading } from '../state/readAloud'
import { rebaseRequestCount, rebaseSideChatRequest } from '../state/sideChatRequest'
import type { TranscriptItem } from '../state/transcript'
import { MEMORY_PATH, NO_REPLY, PERSONALITY_PATH, memoryText, personaText, turnPrompt, withProfile } from '../state/gptLive'
import {
  ASK_THREAD,
  BAD_ARGUMENTS,
  END_CONVERSATION,
  NOTHING_TO_READ,
  NO_REQUEST,
  MEMORY_RECALL_PATH,
  READ_LAST_REPLY,
  RECALL_MEMORY,
  UNKNOWN_TOOL,
  canRecall,
  chatContext,
  recallAnswer,
  pcmSamples,
  readReply,
  SHOW_ON_SCREEN,
  screenCard,
  withCard,
  joinSpoken,
  type ScreenCard
} from '../state/liveCall'
import { asksToEndCall, GOODBYE_HELD, LastUtterance, LeaveTaking, mayBeGoodbye, NOT_ENDED, withoutGoodbye } from '../state/endCall'
import { ASK_THREAD_CLAIM_NOTE, LiveWorkClaim } from '../state/liveWorkClaim'
import {
  DEFAULT_MODEL,
  INPUT_RATE,
  OUTPUT_RATE,
  START_TIMEOUT_MS,
  TOKEN_PATH,
  audioMessage,
  audioStreamEnd,
  closeReason,
  decode,
  geminiSendsMemory,
  geminiSendsPersona,
  geminiThinking,
  modelThinks,
  noteThinkingStall,
  clearThinkingStall,
  thinkingStalledRecently,
  ThinkingStall,
  geminiVoice,
  instructions,
  quotaExhausted,
  resolvedSearch,
  searchMode,
  setupMessage,
  textTurn,
  toolResponse,
  withoutScheduling,
  type Search,
  type ServerEvent,
  type Thinking
} from '../state/geminiLive'
import {
  DEFAULT_MODEL as QWEN_MODEL,
  DEFAULT_VOICE as QWEN_VOICE,
  QwenAdapter,
  callVoice,
  QwenIdleClose,
  QwenLiveError,
  TOKEN_PATH as QWEN_TOKEN_PATH,
  WEB_SEARCH,
  qwenSendsMemory,
  qwenSendsPersona,
  qwenVoice,
  webSearch,
  webSearchAvailable
} from '../state/qwenLive'
import { newCallId, saveCall, type CallResume, type CallTurn } from '../state/voiceSave'
import type { PendingRequest } from '@shared/ipc'
import { ANSWER_APPROVAL, ANSWER_QUESTION, answerApproval, answerQuestion, requestUpdate } from '../state/liveRequests'
import { Icon } from './icons'
import { MicLevelBars } from './MicLevelBars'
import { openingTurn } from '../state/liveGreeting'
import { briefBlock, briefOpeningTurn, type CallBrief } from '../state/callBrief'
import { AskFirst, SEND_REQUEST, SET_ASK_FIRST, liveAsksFirst, switchedNote } from '../state/askFirst'
import { AskFirstButton } from './AskFirstButton'
import { CallCards } from './CallCards'
import { FIND_CHAT, READ_CHAT, chatFinder } from '../state/chatFinder'
import { pictureNoteText, type PictureNote, imageFrame } from '../state/callPicture'
import { CANCEL_JOB, INTERRUPT_JOB, LIST_JOBS, START_JOB, VoiceJobs, type VoiceJob } from '../state/voiceJobs'
import { useChatReports, type ChatReport } from '../state/chatReports'
import { workstreamToolResponse, type WorkstreamSendResult } from '../state/workstreamCall'
import { RECONNECT_ATTEMPTS, isRefusalClose, isResumptionLost, reconnectDelayMs, rejoinPrompt } from '@shared/liveReconnect'
import { LiveHandoff } from '@shared/liveHandoff'
import { askedQuestionsForCall } from '../state/askedForCalls'
import { NO_PHONE_READS, loadPhoneReads, phoneTool, type PhoneReads } from '../state/phoneReads'
import { NO_CALL_BROWSER, callBrowserBlock, callTool, loadCallBrowser, withCallBrowser, type CallBrowser } from '../state/callBrowser'
import { ECHO_TAIL_MS, SpeakerGate, echoDelay, micLatency, talksOver } from '../state/speakerGate'
import { CallGap, gapNote, playDropCue } from '../state/callGap'
import { applyCorrections } from '../state/dictationVocabulary'

interface Props {
  profile?: string
  /** The chat's saved session, which keeps the call's transcript when it ends. */
  chatId?: string | null
  /** The chat's turns so far, which the call starts knowing. */
  items: TranscriptItem[]
  /** The home chat's turns, which a side chat call starts knowing instead of its own (callSideChat.ts). */
  seed?: TranscriptItem[]
  /** The side chat a long chat's call runs its requests in, once it has one: the host recaps the call to its chat. */
  sideChatId?: string | null
  /** The chat the call's requests run in: its side chat once that is made (null before), else the chat. */
  requestChatId?: string | null
  /** Sends a request as the chat's next message. */
  onSay: (text: string) => void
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
  /** Ends this call and starts a Classic one in its place. */
  onClassic: () => void
  /** Requests for the chat still waiting to be sent when the call ends. */
  onLeft?: (requests: string[]) => void
  /** Gemini, or Qwen on the same shell through the phone's adapter. */
  provider?: 'gemini' | 'qwen'
  /** The approvals and questions the chat waits on, which the call can answer by voice. */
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
}

/** What the call says, by provider: each a literal key, so translations find it. */
const COPY = {
  gemini: {
    name: () => t('Gemini Live'),
    couldNot: () => t("Couldn't connect to Gemini Live."),
    couldNotBecause: (reason: string) => t("Couldn't connect to Gemini Live: {reason}", { reason }),
    refused: (reason: string) => t('Gemini Live refused the connection: {reason}', { reason })
  },
  qwen: {
    name: () => t('Qwen Live'),
    couldNot: () => t("Couldn't connect to Qwen Live."),
    couldNotBecause: (reason: string) => t("Couldn't connect to Qwen Live: {reason}", { reason }),
    refused: (reason: string) => t('Qwen Live refused the connection: {reason}', { reason })
  }
}

type Phase = 'starting' | 'reconnecting' | 'listening' | 'speaking' | 'ending' | 'failed'
interface Line {
  id: number
  who: 'user' | 'assistant'
  text: string
  open: boolean
}

/** Saying goodbye: the call closes once the model's audio has played out, or after this at most. */
const END_GRACE_MS = 1000
const END_TIMEOUT_MS = 8000
/** A request Hermes never started on (the chat refused it) is let go after this. */
const SEND_STALL_MS = 20_000
/** Conduit's own messages wait this long after the user last spoke. */
const USER_QUIET_MS = 2000

/**
 * A Gemini Live call in the open chat, after the phone's GeminiLiveConversationController:
 * you talk with Gemini, and what you ask it to do goes to Hermes as the chat's
 * next message. Its ask_thread call stays open (NON_BLOCKING) until Hermes
 * replies, and the reply is told once Gemini is idle.
 */
export function GeminiLiveCall({
  profile,
  chatId,
  items,
  seed,
  sideChatId,
  requestChatId = chatId,
  onSay,
  running,
  turnsDone,
  lastReply,
  readableReply = lastReply,
  lastFailure,
  onEnd,
  modeMenu,
  pictureControls,
  pictureNote,
  onClassic,
  onLeft,
  provider = 'gemini',
  requests = [],
  resume,
  ringId,
  brief = null,
  callId: callIdProp,
  keepChatId,
  reports = [],
  onReportSpoken,
  sendToCallWorkstream
}: Props) {
  const qwen = provider === 'qwen'
  const copy = COPY[provider]
  const [phase, setPhase] = useState<Phase>('starting')
  const [problem, setProblem] = useState<string | null>(null)
  const [muted, setMuted] = useState(false)
  // Asking first: the call's held request and its switch, starting as Settings say.
  const askFirst = useRef(new AskFirst(liveAsksFirst()))
  const [asking, setAsking] = useState(askFirst.current.on)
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
  // The steps Diagnostics shows for the last Qwen Live call: kinds and levels, never words.
  const trace = useRef<CallTrace | null>(null)
  // Qwen's events in and out of the Gemini frames this call speaks.
  const adapter = useRef<QwenAdapter | null>(null)
  const capture = useRef<AudioContext | null>(null)
  const speaker = useRef<AudioContext | null>(null)
  const mic = useRef<MediaStream | null>(null)
  const processor = useRef<ScriptProcessorNode | null>(null)
  const sources = useRef(new Set<AudioBufferSourceNode>())
  const playUntil = useRef(0)
  // The microphone on the speakers: closed while the model's turn arrives and plays.
  const gate = useRef<SpeakerGate>(null!)
  gate.current ??= new SpeakerGate(talksOver())
  const echo = useRef(0)
  const ended = useRef(false)
  const ending = useRef(false)
  const ready = useRef(false)
  // The greeting goes once per call, at the first ready, never on a reconnect or handoff.
  const opened = useRef(false)
  // A replaced connection, as on the phone: Gemini's newest resumption handle, the attempt since the last ready,
  // the connection a GoAway hands off to while the current one serves, and a recap owed to a session that lost the call.
  const resumeHandle = useRef<string | null>(null)
  const attempt = useRef(0)
  const handoff = useRef(new LiveHandoff(id => window.conduit.liveClose(id)))
  const connection = useRef(0)
  const owesRecap = useRef(false)
  // The recap is owed because thinking stalled (issue 4588): the new session is asked to run what was asked.
  const recapStalled = useRef(false)
  // The stalled session's handle, kept while the fresh one sets up: a stall that turns out not to be one resumes with it.
  const stalledHandle = useRef<string | null>(null)
  const startHandoff = useRef<((next: number) => void) | null>(null)
  // Thinking that keeps saying it's checking and never calls a function hands off to a session without it.
  const stall = useRef(new ThinkingStall())
  const thinkingStalled = useRef<(() => void) | null>(null)
  const stallCancelled = useRef<(() => void) | null>(null)
  const mutedRef = useRef(false)
  const lineId = useRef(0)
  const modelTurn = useRef(false)
  // Gemini with a thinking level: its tool answers go without scheduling, and while it works on after speaking
  // (interactionStatus IN_PROGRESS) queued updates wait, so nothing cuts that work off.
  const thinks = useRef(false)
  const working = useRef(false)
  const userSpokeAt = useRef(0)
  const answered = useRef(new Set<string>())
  // What the user's phone lets this mode read (phoneReads), asked as the call starts.
  const phoneRef = useRef<PhoneReads>(NO_PHONE_READS)
  // The browser beside the chat, as the call started: its tool is declared and answered with the phone's reads.
  const browserRef = useRef<CallBrowser>(NO_CALL_BROWSER)
  // This turn's words, kept as the call's turns when it completes.
  const heard = useRef('')
  const spoken = useRef('')
  // The user's request the model talks about but never hands over (hermes-conduit issue 5324).
  const claim = useRef(new LiveWorkClaim())
  // How much of this turn's words it has read: a reply the user cut into is read then, not at its turn's end.
  const judged = useRef(0)
  const judge = () => {
    claim.current.said(spoken.current.slice(judged.current))
    judged.current = spoken.current.length
  }
  // Messages for calls that are no longer open, sent once the conversation is quiet.
  const updates = useRef<string[]>([])
  // Coordinator reports from the Bot Chat, relayed once the conversation is quiet.
  const reportSent = useChatReports(reports, onReportSpoken, prompt => { updates.current.push(prompt); return true }, !ended.current, updates.current)
  // Requests for Hermes, one at a time in the chat, each with the ask_thread call it answers.
  const queue = useRef<{ request: string; call: string }[]>([])
  const active = useRef<{ from: number; at: number; started: boolean; call: string } | null>(null)
  const openCalls = useRef(new Set<string>())
  // A held request's send_request is answered under its own name.
  const callNames = useRef(new Map<string, string>())
  // The latest props, for the socket's handlers.
  const live = useRef({ running, turnsDone, lastReply: readableReply, onSay, chatId, sideChatId, requestChatId, requests, sendToCallWorkstream })
  live.current = { running, turnsDone, lastReply: readableReply, onSay, chatId, sideChatId, requestChatId, requests, sendToCallWorkstream }
  // A side chat's first request makes its session: its watch, if the call asked for one, starts then.
  // The chat the requests run in, as it was last drawn: a request sent before the side chat was decided took the
  // home chat's turn count, while the chat it went into is the one its reply is matched against (issue 1501).
  const requestChatDrawn = useRef(requestChatId)
  useEffect(() => {
    rebaseSideChatRequest(requestChatDrawn, requestChatId, active.current, live.current.turnsDone)
    void syncWork()
  }, [requestChatId])
  // Requests the model was told about, so each is told once.
  const told = useRef(new Set<string>())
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
    void saveCall(profile, callId.current, qwen ? 'qwen-live' : 'gemini-live', record.current, live.current.chatId, resumed.current?.from ?? 0, ringId, live.current.sideChatId)
  }

  // What the user says while the call reconnects reaches the model once it's back, as on the phone (issue 3874).
  const gap = useRef(new CallGap(profile))
  /** They said goodbye after a request made in a drop: the call ends once the model is done with the request. */
  const leaving = useRef(new LeaveTaking(() => !ended.current && endCall(), () => claim.current.isWaiting))
  const dropped = () => {
    leaving.current.pause()
    askFirst.current.dropped()
    if (gap.current.begin(mic.current)) playDropCue()
  }
  const deliverGap = () => {
    if (!gap.current.pending) return leaving.current.resume()
    leaving.current.written()
    void gap.current.finish().then(words => {
      if (ended.current || ending.current) return
      if (!words) return ready.current ? leaving.current.nothing() : leaving.current.dropped()
      // Dropped again while Hermes transcribed: the words go once the call is back.
      if (!ready.current || !socket.current) {
        leaving.current.dropped()
        return gap.current.carry(words)
      }
      keep('user', words)
      addLine('user', words)
      closeLines()
      // They asked to hang up while it was down.
      if (asksToEndCall(words)) return leaving.current.goodbyeInDrop() ? undefined : endCall()
      // A goodbye after a request, in a later drop or out loud since: the model answers the request first.
      leaving.current.came(gap.current.last, asksToEndCall(gap.current.last ?? ''))
      askFirst.current.heardInDrop(withoutGoodbye(words, gap.current.last))
      claim.current.heard(words)
      send(textTurn(gapNote(words)))
      leaving.current.gave()
    })
  }

  const send = (message: Record<string, unknown>) => {
    if (!socket.current) return
    if (adapter.current) adapter.current.send(message)
    else window.conduit.liveSend(socket.current, JSON.stringify(thinks.current ? withoutScheduling(message) : message))
  }

  const playing = () => (speaker.current ? speaker.current.currentTime < playUntil.current : false)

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
    const ctx = speaker.current
    if (!ctx) return
    const samples = pcmSamples(pcm)
    if (!samples.length) return
    const buffer = ctx.createBuffer(1, samples.length, OUTPUT_RATE)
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

  const teardown = () => {
    save()
    gap.current.cancel()
    leaving.current.cancel()
    // Every connection the call owns closes, as on the phone: the live one and a GoAway's next one, open or in setup.
    if (socket.current) window.conduit.liveClose(socket.current)
    socket.current = null
    handoff.current.drop()
    processor.current?.disconnect()
    processor.current = null
    mic.current?.getTracks().forEach(track => track.stop())
    mic.current = null
    setMicStream(null)
    stopPlayback()
    void capture.current?.close().catch(() => undefined)
    void speaker.current?.close().catch(() => undefined)
    capture.current = null
    speaker.current = null
  }

  const fail = (message: string) => {
    if (ended.current) return
    ended.current = true
    trace.current?.end('failed')
    teardown()
    setProblem(message)
    setPhase('failed')
  }

  // Hangs up, also after a failure (whose screen stays until it's closed).
  const finish = () => {
    if (!ended.current) {
      ended.current = true
      trace.current?.end(ending.current ? 'the call ended' : 'hung up')
      teardown()
    }
    onEnd()
  }

  // The user's last words, for a goodbye the model doesn't call end_conversation on.
  const lastWords = useRef(new LastUtterance(qwen))

  // Closes once the goodbye has played out, or at the timeout.
  const endCall = () => {
    if (ending.current) return
    ending.current = true
    leaving.current.cancel()
    setPhase('ending')
    mic.current?.getAudioTracks().forEach(track => (track.enabled = false))
    const started = Date.now()
    const check = () => {
      if (ended.current) return
      if (Date.now() - started > END_TIMEOUT_MS || (!playing() && !modelTurn.current)) {
        window.setTimeout(() => !ended.current && finish(), END_GRACE_MS)
        return
      }
      window.setTimeout(check, 250)
    }
    window.setTimeout(check, 400)
  }

  /** Said goodbye: at once, or once the model is done with what they asked for in a drop (hermes-conduit#5552). */
  const sayGoodbye = () => {
    if (!leaving.current.goodbye()) endCall()
  }

  const addLine = (who: Line['who'], text: string) =>
    setLines(current => {
      const last = current.at(-1)
      if (last && last.open && last.who === who) return [...current.slice(0, -1), { ...last, text: who === 'assistant' ? joinSpoken(last.text, text) : last.text + text }]
      const closed = current.map(line => (line.open ? { ...line, open: false } : line))
      return [...closed, { id: ++lineId.current, who, text, open: true }].slice(-8)
    })

  const closeLines = () => setLines(current => current.map(line => (line.open ? { ...line, open: false } : line)))

  // The next request goes once the chat is free.
  const pump = () => {
    if (active.current || live.current.running || ending.current) return
    const next = queue.current.shift()
    if (!next) return
    active.current = { from: live.current.turnsDone, at: Date.now(), started: false, call: next.call }
    live.current.onSay(next.request)
    chatRequest.current = chatWork(live.current.requestChatId, next.request, active.current.at)
    syncWork()
  }

  // A request's outcome: on its call while it's open, otherwise as a message once the conversation is quiet.
  const deliver = (call: string, text: string) => {
    claim.current.told()
    leaving.current.told(call)
    if (openCalls.current.delete(call)) send(toolResponse(call, callNames.current.get(call) ?? ASK_THREAD, { status: 'done', result: text }, 'WHEN_IDLE'))
    else updates.current.push(text)
  }

  // A request for the chat, its call left open: answered with Hermes' reply.
  const toChat = (call: string, request: string) => {
    openCalls.current.add(call)
    queue.current.push({ request, call })
    pump()
  }

  /** The model isn't done: what they said in a drop comes first. */
  const holdEnd = (id: string, name: string) => {
    leaving.current.told(id)
    send(toolResponse(id, name, leaving.current.isWriting ? NOT_ENDED : GOODBYE_HELD, 'WHEN_IDLE'))
  }

  const toolCall = (event: Extract<ServerEvent, { type: 'toolCall' }>) => {
    if (answered.current.has(event.id)) return
    answered.current.add(event.id)
    // The call is closing: nothing more goes to Hermes. Nor do words that end it.
    if (ending.current) return
    if (event.name === ASK_THREAD && lastWords.current.ends) {
      if (!leaving.current.goodbye()) return endCall()
      // What they asked for in a drop still goes, never the goodbye itself.
      if (asksToEndCall(event.args.request ?? '')) return holdEnd(event.id, event.name)
    }
    trace.current?.step(`Tool call: ${event.name}`)
    claim.current.acted(event.name)
    leaving.current.handedOver(event.id)
    const answer = (result: Record<string, string>) => {
      trace.current?.step(`Tool answered: ${result.status ?? 'ok'}`)
      send(toolResponse(event.id, event.name, result, 'WHEN_IDLE'))
      leaving.current.told(event.id)
    }
    // A workstream's chat: its session takes the request, never a chat turn or job queued behind its question.
    const routeWorkstream = async (request: string, said: string[]): Promise<boolean> => {
      const routed = await live.current.sendToCallWorkstream?.(request)
      if (ended.current) return true
      if (!routed) return false
      if (!routed.passedOn) askFirst.current.settle(said, { status: 'error' })
      answer(workstreamToolResponse(routed))
      return true
    }
    if (event.args.invalid_arguments) return answer(BAD_ARGUMENTS)
    switch (event.name) {
      case ASK_THREAD: {
        const request = (event.args.request ?? '').trim()
        if (!request) return answer(NO_REQUEST)
        void askFirst.current.ask(ASK_THREAD, request).then(async asked => {
          if (ended.current) return
          if ('held' in asked) return answer(asked.held)
          if (await routeWorkstream(asked.request, asked.said)) return
          toChat(event.id, asked.request)
        })
        return
      }
      case SEND_REQUEST:
        void askFirst.current.release().then(async release => {
          if (ended.current) return
          if (!release.send) return answer(release.result)
          if (await routeWorkstream(release.request, release.said)) return
          if (release.tool === ASK_THREAD) {
            callNames.current.set(event.id, SEND_REQUEST)
            return toChat(event.id, release.request)
          }
          void jobs.current?.start(release.request).then(result => !ended.current && answer(askFirst.current.settle(release.said, result)))
        })
        return
      case SET_ASK_FIRST: {
        const result = askFirst.current.setMode(event.args.mode)
        setAsking(askFirst.current.on)
        return answer(result)
      }
      case CALL_ME_WHEN_DONE:
        void (callbacks.current?.request(callbackScope(event.args)) ?? Promise.resolve({ status: 'unavailable', message: 'Not in a call.' })).then(
          result => !ended.current && answer(result)
        )
        return
      case START_JOB: {
        void askFirst.current.ask(START_JOB, (event.args.instructions ?? '').trim()).then(async asked => {
          if (ended.current) return
          if ('held' in asked) return answer(asked.held)
          if (await routeWorkstream(asked.request, asked.said)) return
          void jobs.current?.start(asked.request).then(result => !ended.current && answer(askFirst.current.settle(asked.said, result)))
        })
        return
      }
      case LIST_JOBS: {
        const result = jobs.current?.list() ?? { summary: 'No background jobs are running.' }
        return answer(result)
      }
      case CANCEL_JOB:
        void jobs.current?.cancel(event.args.job_id).then(result => !ended.current && answer(result))
        return
      case INTERRUPT_JOB:
        void askFirst.current
          .withWords(event.args.message ?? '')
          .then(message => jobs.current?.followUp(event.args.job_id ?? '', message) ?? { status: 'error', error: 'No jobs.' })
          .then(result => !ended.current && answer(result))
        return
      case FIND_CHAT:
        void finder.current.find(event.args.query ?? '').then(result => !ended.current && answer(result))
        return
      case READ_CHAT:
        void finder.current.read(event.args.number ?? '').then(result => !ended.current && answer(result))
        return
      case SHOW_ON_SCREEN: {
        const { card, result } = screenCard(event.args, ++cardId.current)
        if (card) setCards(current => withCard(current, card))
        return answer(result)
      }
      case READ_LAST_REPLY: {
        const reply = live.current.lastReply?.trim()
        return answer(reply ? readReply(reply) : NOTHING_TO_READ)
      }
      case ANSWER_APPROVAL:
        void answerApproval(live.current.requests, event.args.choice ?? '').then(result => !ended.current && answer(result))
        return
      case ANSWER_QUESTION:
        void answerQuestion(live.current.requests, event.args.answer ?? '').then(result => !ended.current && answer(result))
        return
      case WEB_SEARCH:
        void webSearch(profile, event.args.query ?? '').then(result => !ended.current && answer(result))
        return
      case RECALL_MEMORY: {
        const query = (event.args.query ?? '').trim()
        if (!query) return answer({ status: 'error', error: 'No query was given.' })
        void gateway
          .http('POST', withProfile(MEMORY_RECALL_PATH, profile), { query }, 15_000)
          .then(recallAnswer, (e: unknown) => ({ status: 'error', error: e instanceof Error ? e.message : String(e) }))
          .then(result => !ended.current && answer(result))
        return
      }
      case END_CONVERSATION:
        // Left unanswered: the call closes once the goodbye has played. Not before the words of a drop.
        return leaving.current.modelEnds(event.id, heard.current) ? holdEnd(event.id, event.name) : endCall()
      default: {
        // One of Conduit's own: the phone's reads the user lets this mode make, and the browser beside the chat.
        const tool = phoneTool(phoneRef.current, event.name)
        if (!tool) return answer(UNKNOWN_TOOL)
        void callTool(profile, qwen ? 'qwen-live' : 'gemini-live', tool, event.args, browserRef.current).then(result => !ended.current && answer(result))
        return
      }
    }
  }

  const sendOpening = () => {
    const opening = brief ? briefOpeningTurn(brief) : openingTurn()
    if (opened.current || !opening) return
    opened.current = true
    trace.current?.step('Opening sent')
    send(textTurn(opening))
  }

  const handle = (event: ServerEvent) => {
    switch (event.type) {
      case 'ready':
        attempt.current = 0
        // A session that started fresh mid-call hears what was said so far.
        if (owesRecap.current) {
          owesRecap.current = false
          send(textTurn(rejoinPrompt(record.current.map(turn => ({ role: turn.role === 'user' ? 'user' : 'assistant', text: turn.text })), recapStalled.current ? 'thinkingStalled' : 'broke')))
          recapStalled.current = false
        }
        if (!ready.current) {
          ready.current = true
          trace.current?.step('Session ready')
          setPhase('listening')
          deliverGap()
        }
        sendOpening()
        return
      case 'audio':
        if (ended.current) return
        modelTurn.current = true
        leaving.current.modelSpeaks()
        if (gate.current.audio()) play(event.pcm)
        return
      case 'input':
        userSpokeAt.current = Date.now()
        leaving.current.heard(event.text)
        askFirst.current.heard(event.text)
        heard.current += event.text
        if (!mayBeGoodbye(heard.current)) leaving.current.wentOn()
        lastWords.current.heard(event.text)
        claim.current.heard(heard.current, { more: heard.current !== event.text })
        addLine('user', event.text)
        return
      case 'output':
        modelTurn.current = true
        askFirst.current.modelSpoke()
        lastWords.current.spoke()
        if (!gate.current.words()) return
        if (heard.current.trim()) {
          keep('user', heard.current)
          heard.current = ''
        }
        spoken.current = joinSpoken(spoken.current, event.text)
        addLine('assistant', event.text)
        return
      case 'interrupted':
        // The user cut in: playback stops now.
        judge()
        lastWords.current.interrupted()
        stopPlayback()
        gate.current.replyEnded()
        userSpokeAt.current = Date.now()
        return
      case 'working':
        working.current = thinks.current && !event.idle
        if (thinks.current) stall.current.status(event.idle)
        return
      case 'turnComplete':
        if (thinks.current && stall.current.turnComplete()) thinkingStalled.current?.()
        modelTurn.current = false
        gate.current.replyEnded()
        keep('user', heard.current)
        keep('assistant', spoken.current)
        judge()
        heard.current = ''
        spoken.current = ''
        judged.current = 0
        closeLines()
        if (lastWords.current.answered()) sayGoodbye()
        leaving.current.modelFinished()
        return
      case 'toolCall':
        // A function call before the fresh session took over: it wasn't a stall, so the call stays on this session.
        if (recapStalled.current) stallCancelled.current?.()
        stall.current.toolCalled()
        toolCall(event)
        return
      case 'toolCancel':
        // Calls the model gave up on: their outcome goes as a message instead.
        for (const id of event.ids) openCalls.current.delete(id)
        return
      case 'resumption':
        // While a fresh session sets up after a stall, the retiring connection's handle must not come back.
        if (recapStalled.current) {
          if (event.resumable && event.handle) stalledHandle.current = event.handle
          return
        }
        if (event.resumable && event.handle) resumeHandle.current = event.handle
        return
      case 'goAway':
        // The connection ends soon: the call goes on, on a new one.
        if (!qwen && resumeHandle.current && handoff.current.claim()) startHandoff.current?.(0)
        return
    }
  }

  // Shows speaking while the model's audio plays; sends updates once the conversation is quiet.
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (ended.current || !ready.current) return
      // Qwen ends a session that goes 300 s without activity (issue 4307).
      if (!ending.current && adapter.current?.keepAlive()) trace.current?.step('Settings sent again to keep the quiet call open')
      const speaking = playing() || gate.current.replying
      if (!ending.current) setPhase(current => (current === 'failed' ? current : speaking ? 'speaking' : 'listening'))
      const quiet = !modelTurn.current && !working.current && !speaking && Date.now() - userSpokeAt.current > USER_QUIET_MS
      // Its transcript came after the reply, or no reply came.
      if (quiet && lastWords.current.ends) sayGoodbye()
      if (quiet && !ending.current && !updates.current.length && claim.current.take()) {
        trace.current?.step('The model spoke of work it never handed over: told nothing ran')
        updates.current.push(ASK_THREAD_CLAIM_NOTE)
      }
      if (quiet && !ending.current && updates.current.length) {
        const update = updates.current.shift()!
        if (update !== ASK_THREAD_CLAIM_NOTE) claim.current.told()
        reportSent(update)
        send(textTurn(update))
        leaving.current.modelSpeaks()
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
    let startTimer = 0
    let told = ''
    let model = DEFAULT_MODEL
    let voice: string | null = null
    let recall = false
    let search: Search = qwen ? 'none' : 'google'
    let thinking: Thinking | null = null
    const restartTimer = () => {
      window.clearTimeout(startTimer)
      startTimer = window.setTimeout(() => {
        if (!ready.current) fail(copy.couldNot())
      }, START_TIMEOUT_MS)
    }
    let toldWith: Parameters<typeof instructions>[0] = {}
    // Each connection is told asking first as the call's switch is now, a reconnect included.
    const toldNow = () => (Object.keys(toldWith).length === 0 ? told : instructions({ ...toldWith, search, asksFirst: askFirst.current.on }))
    let startedOpen = false
    // A single-use credential per connection, minted by the host and kept in the main process.
    // `asHandoff`: Gemini's next connection after a GoAway, set up while the current one keeps serving.
    const open = async (asHandoff = false): Promise<boolean> => {
      trace.current?.step(asHandoff ? 'Opening the next connection (GoAway)' : 'Opening the socket')
      const handoffToken = handoff.current.token()
      const opened = await window.conduit.liveOpenMinted(withProfile(qwen ? QWEN_TOKEN_PATH : TOKEN_PATH, profile))
      if (!opened.ok) {
        trace.current?.step(`The socket did not open${opened.code ? ` (${opened.code})` : ''}`)
        if (opened.code !== 404 && attempt.current < RECONNECT_ATTEMPTS && (asHandoff || connection.current > 0)) {
          if (asHandoff) handoffAfter(attempt.current)
          else retryAfter(attempt.current)
          return false
        }
        fail(
          opened.code === 404
            ? t('Install or update the Hermes notifier plugin on your Hermes server.')
            : opened.error === 'Invalid Qwen Live credential.'
              ? t('Invalid Qwen Live credential.')
              : copy.couldNotBecause(opened.error)
        )
        return false
      }
      if (over()) {
        window.conduit.liveClose(opened.id)
        return false
      }
      // Closed instead when the handoff was given up while it opened.
      if (asHandoff) return handoff.current.accept(opened.id, handoffToken)
      model = opened.model ?? (qwen ? QWEN_MODEL : DEFAULT_MODEL)
      // The voice picked here, else the host's.
      voice = qwen ? callVoice(qwenVoice(), opened.voice, opened.tokenPlan === true) : geminiVoice() || opened.voice
      thinking = qwen || !modelThinks(model) || thinkingStalledRecently(model) ? null : geminiThinking()
      thinks.current = thinking !== null
      if (qwen) {
        const id = opened.id
        adapter.current = new QwenAdapter(voice || QWEN_VOICE, event => window.conduit.liveSend(id, JSON.stringify(event)), undefined, undefined, opened.tokenPlan === true)
      }
      socket.current = opened.id
      if (startedOpen) restartTimer()
      startedOpen = true
      return true
    }
    // The connection is replaced: answers owed to the old one's function calls can't go on the new one.
    const replaced = () => {
      connection.current += 1
      openCalls.current.clear()
      // A new connection starts idle.
      working.current = false
      stall.current.reset()
    }
    // Thinking stalled: a fresh session without it takes over while this one serves, and is told what was asked.
    // A resumed one would keep the stalled setup.
    thinkingStalled.current = () => {
      if (qwen || thinking === null || ending.current || over()) return
      trace.current?.step('Thinking stalled without a function call: going on without thinking')
      noteThinkingStall(model)
      thinking = null
      stalledHandle.current = resumeHandle.current
      resumeHandle.current = null
      owesRecap.current = true
      recapStalled.current = true
      // A GoAway handoff under way would resume the stalled session with thinking: a fresh one replaces it.
      if (handoff.current.active) handoff.current.drop()
      if (handoff.current.claim()) startHandoff.current?.(0)
    }
    stallCancelled.current = () => {
      trace.current?.step('A function call came after all: staying on the thinking session')
      handoff.current.drop()
      clearThinkingStall(model)
      thinking = geminiThinking()
      // This session goes on: a drop now resumes it, context and all.
      resumeHandle.current = stalledHandle.current
      stalledHandle.current = null
      owesRecap.current = false
      recapStalled.current = false
    }
    // A new connection after the current one dropped: Gemini resumes the session with its handle; Qwen, with none, starts a new one.
    const reconnect = (next: number) => {
      if (over()) return
      attempt.current = next
      replaced()
      if (ready.current) {
        ready.current = false
        if (qwen || !resumeHandle.current) stopPlayback()
        // The turn that was arriving has no end coming on this connection.
        gate.current.replyEnded()
        setPhase('reconnecting')
        dropped()
        trace.current?.step(resumeHandle.current && !qwen ? 'Connection lost: resuming the session' : 'Connection lost: opening a new session')
      }
      void open()
    }
    const retryAfter = (failed: number) => {
      // The setup timeout restarts with the next attempt, not during the pause.
      window.clearTimeout(startTimer)
      trace.current?.step(`Setup failed: trying again in ${reconnectDelayMs(failed) / 1000} s`)
      window.setTimeout(() => !over() && reconnect(failed + 1), reconnectDelayMs(failed))
    }
    startHandoff.current = next => {
      if (over() || ending.current || !handoff.current.active) return
      attempt.current = next
      void open(true)
    }
    const handoffAfter = (failed: number) => {
      trace.current?.step(`The next connection failed: trying again in ${reconnectDelayMs(failed) / 1000} s`)
      window.setTimeout(() => !over() && startHandoff.current?.(failed + 1), reconnectDelayMs(failed))
    }
    // The handed-off connection is set up: it takes over, and the old one closes.
    const takeOver = () => {
      const old = socket.current
      socket.current = handoff.current.take()
      attempt.current = 0
      replaced()
      thinks.current = thinking !== null
      if (old) window.conduit.liveClose(old)
      trace.current?.step('The next connection took over')
      // Words the user said while it set up go in the recap too.
      if (recapStalled.current && heard.current.trim()) {
        keep('user', heard.current)
        heard.current = ''
      }
      // A fresh session (Google lost the old one) hears what was said so far.
      if (owesRecap.current) {
        owesRecap.current = false
        send(textTurn(rejoinPrompt(record.current.map(turn => ({ role: turn.role === 'user' ? 'user' : 'assistant', text: turn.text })), recapStalled.current ? 'thinkingStalled' : 'broke')))
        recapStalled.current = false
      }
      if (!ready.current) {
        ready.current = true
        setPhase('listening')
        deliverGap()
      }
    }
    const stopListening = window.conduit.onLive(event => {
      if (handoff.current.id && event.id === handoff.current.id) {
        if (event.type === 'open') window.conduit.liveSend(event.id, JSON.stringify(setupMessage(model, toldNow(), voice, recall, search, { handle: resumeHandle.current }, phoneRef.current.tools, thinking)))
        else if (event.type === 'message') {
          for (const decoded of decode(event.data)) {
            if (decoded.type === 'resumption' && decoded.resumable && decoded.handle && !recapStalled.current) resumeHandle.current = decoded.handle
            else if (decoded.type === 'ready') return takeOver()
          }
        } else if (event.type === 'close') {
          handoff.current.closed()
          trace.current?.step(`The next connection closed (${event.code ?? 'no code'})`)
          if (over() || ending.current) return
          if (isRefusalClose(event.code, event.reason)) {
            // Google lost the session the handle named: a fresh one sets up while the current connection serves.
            if (resumeHandle.current && isResumptionLost(event.code, event.reason)) {
              resumeHandle.current = null
              owesRecap.current = true
              return startHandoff.current?.(attempt.current)
            }
            const reason = closeReason(event.code, event.reason)
            return fail(reason ? copy.refused(reason) : copy.couldNot())
          }
          if (attempt.current < RECONNECT_ATTEMPTS) return handoffAfter(attempt.current)
          fail(copy.couldNot())
        }
        return
      }
      if (event.id !== socket.current) return
      if (event.type === 'open') {
        trace.current?.step('Socket open, setup sent')
        send(setupMessage(model, toldNow(), voice, recall, search, qwen ? undefined : { handle: resumeHandle.current }, phoneRef.current.tools, thinking))
      } else if (event.type === 'message') {
        let frame: string | null = event.data
        // Qwen's turn steps, from its own frames before they're made Gemini's.
        if (trace.current && event.data.includes('input_audio_buffer.speech_')) {
          if (event.data.includes('"input_audio_buffer.speech_started"')) trace.current.speechStarted()
          else if (event.data.includes('"input_audio_buffer.speech_stopped"')) trace.current.speechStopped()
        }
        if (adapter.current) {
          try {
            frame = adapter.current.receive(event.data)
          } catch (e) {
            if (e instanceof QwenIdleClose) {
              // Qwen ended a quiet session (issue 4307): the call goes on, on a new one.
              trace.current?.step('Qwen ended the session after 300 s without activity')
              socket.current = null
              window.conduit.liveClose(event.id)
              return reconnect(0)
            }
            return fail(e instanceof QwenLiveError ? t('Qwen Live request failed. Check the model, workspace and quota.') : copy.couldNot())
          }
          if (frame === null) return
        }
        for (const decoded of decode(frame)) {
          handle(decoded)
          if (over()) return
        }
      } else if (event.type === 'close') {
        socket.current = null
        trace.current?.step(`Socket closed (${event.code ?? 'no code'})`)
        if (ending.current) return void (!over() && finish())
        if (!qwen && search === 'google' && quotaExhausted(event.reason)) {
          // As on the phone: most likely Search's own quota, so the call opens again without it.
          search = 'none'
          told = instructions({ ...toldWith, search })
          if (ready.current) dropped()
          ready.current = false
          // A GoAway's next connection would resume with Search: it closes, and this one serves instead.
          handoff.current.drop()
          // A new socket: owed answers and the working state belong to the old one.
          replaced()
          return void open()
        }
        // A GoAway's next connection is setting up: it takes over once ready.
        if (handoff.current.active) {
          if (ready.current) {
            ready.current = false
            setPhase('reconnecting')
            dropped()
          }
          return
        }
        // A live connection that closed, for any reason but a spent quota, opens again at once, as on the phone.
        if (ready.current) return reconnect(0)
        if (connection.current > 0) {
          if (isRefusalClose(event.code, event.reason)) {
            // Google lost the session the handle named: the same attempt starts a fresh one, once, and tells it the call so far.
            if (!qwen && resumeHandle.current && isResumptionLost(event.code, event.reason)) {
              resumeHandle.current = null
              owesRecap.current = true
              return reconnect(attempt.current)
            }
          } else if (attempt.current < RECONNECT_ATTEMPTS) return retryAfter(attempt.current)
        }
        const reason = closeReason(event.code, event.reason)
        if (connection.current > 0) fail(reason ? copy.refused(reason) : copy.couldNot())
        else if (!ready.current) fail(reason ? copy.couldNotBecause(reason) : copy.couldNot())
        else fail(reason ? copy.refused(reason) : copy.couldNot())
      }
    })
    const connect = async () => {
      // Qwen Live keeps a trace; Gemini Live has none, as on the phone.
      if (qwen) trace.current = startCallTrace('Qwen Live')
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
        if (over()) return stream.getTracks().forEach(track => track.stop())
        trace.current?.step(micStep(stream))
        mic.current = stream
        setMicStream(stream)
        const input = new AudioContext({ sampleRate: INPUT_RATE })
        capture.current = input
        speaker.current = new AudioContext({ sampleRate: OUTPUT_RATE })
        const turns = (seed ?? items).flatMap((item): { role: 'user' | 'assistant'; text: string }[] =>
          item.kind === 'user' || item.kind === 'assistant' ? [{ role: item.kind, text: item.text }] : []
        )
        // The persona and memory only when switched on; a host without them starts the call without.
        const sendsPersona = qwen ? qwenSendsPersona() : geminiSendsPersona()
        const sendsMemory = qwen ? qwenSendsMemory() : geminiSendsMemory()
        const [persona, memory, searches, phoneReads, browser] = await Promise.all([
          sendsPersona ? gateway.http('GET', withProfile(PERSONALITY_PATH, profile)).then(personaText, () => '') : '',
          sendsMemory
            ? gateway.http('GET', withProfile(MEMORY_PATH, profile)).then(
                r => ({ text: memoryText(r), recall: canRecall(r) }),
                () => ({ text: '', recall: false })
              )
            : { text: '', recall: false },
          // The host's web search when it has one, as on the phone's automatic search: Qwen's native search can't run
          // beside function tools, and Gemini's Google Search is metered on a quota of its own.
          webSearchAvailable(profile),
          loadPhoneReads(profile, qwen ? 'qwen-live' : 'gemini-live'),
          loadCallBrowser()
        ])
        const asked = (await askedQuestionsForCall(profile)) + (brief ? briefBlock(brief, false) : '')
        if (over()) return
        recall = memory.recall
        browserRef.current = browser
        phoneRef.current = withCallBrowser(phoneReads, browser)
        search = resolvedSearch(searchMode(provider), searches, provider)
        toldWith = {
          language: language(),
          persona,
          memory: memory.text,
          recall,
          asked,
          chat: chatContext(resumed.current?.turns ?? turns, !!resumed.current),
          phoneNow: phoneReads.context,
          phoneTools: phoneReads.tools,
          browser: callBrowserBlock(browser)
        }
        told = instructions({ ...toldWith, search })
        if (!(await open())) return
        // The microphone, as 16 kHz PCM, while the call listens.
        const source = input.createMediaStreamSource(stream)
        const node = input.createScriptProcessor(1024, 1, 1)
        echo.current = echoDelay(speaker.current ?? input, micLatency(stream), node.bufferSize / input.sampleRate)
        trace.current?.step(
          gate.current.talkOver
            ? 'Microphone open while a reply plays (talk over it on the speaker)'
            : `Microphone closed while a reply arrives and plays, and ${Math.round(echo.current * 1000 + ECHO_TAIL_MS)} ms after`
        )
        processor.current = node
        node.onaudioprocess = event => {
          if (!ready.current || over() || ending.current || mutedRef.current) return
          // While the model talks on the speakers, its own voice isn't sent back.
          if (gate.current.holds(speaker.current, playUntil.current, echo.current)) return
          const samples = event.inputBuffer.getChannelData(0)
          trace.current?.audio(samples, INPUT_RATE)
          send(audioMessage(samples))
        }
        source.connect(node)
        node.connect(input.destination)
        restartTimer()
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
      window.clearTimeout(startTimer)
      stopListening()
      gone = true
      ended.current = true
      teardown()
      // Still waiting for the chat: they go once it's free.
      if (queue.current.length) onLeft?.(queue.current.splice(0).map(entry => entry.request))
    }
  }, [])

  // A request's reply: told on its call once its turn ends, then the next request goes.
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
      active.current = null
      chatRequest.current = null
      syncWork()
      deliver(current.call, turnPrompt(lastReply, lastFailure))
      pump()
      return
    }
    // Never started (the chat refused it): let it go, so the call isn't stuck.
    const timer = window.setTimeout(() => {
      if (active.current === current && !current.started) {
        active.current = null
        chatRequest.current = null
        syncWork()
        deliver(current.call, NO_REPLY)
        pump()
      }
    }, SEND_STALL_MS)
    return () => window.clearTimeout(timer)
  }, [running, turnsDone, lastReply, lastFailure])

  // What Hermes waits on in the chat: told once the conversation is quiet, and answered only with the user's words.
  useEffect(() => {
    for (const request of requests) {
      if (told.current.has(request.id)) continue
      told.current.add(request.id)
      const update = requestUpdate(request, requests)
      if (!update) continue
      // The request Hermes stopped on answers its open call now (a call left open holds Qwen's replies);
      // Hermes' reply then comes as an update once the conversation is quiet.
      const call = active.current?.call
      if (call && openCalls.current.delete(call)) send(toolResponse(call, ASK_THREAD, { status: 'waiting_for_user', message: update }, 'WHEN_IDLE'))
      else updates.current.push(update)
    }
  }, [requests])

  // The microphone is closed while the model talks, so this is how the user cuts in. Only what plays here
  // stops: the server keeps no microphone gate of its own, and the rest of this turn isn't played.
  const interrupt = () => {
    if (!gate.current.replying && !playing()) return
    trace.current?.step('Interrupt pressed')
    stopPlayback()
    gate.current.interrupt()
    setPhase(current => (current === 'speaking' ? 'listening' : current))
  }

  const toggleMute = () => {
    const next = !muted
    setMuted(next)
    mutedRef.current = next
    gap.current.setMuted(next)
    // A muted microphone sends nothing: the server ends the user's turn now.
    if (next && ready.current) send(audioStreamEnd())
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
        : phase === 'speaking' || phase === 'ending'
          ? t('Speaking')
          : t('Interrupted')

  // A picture on the call's chat: Gemini and Qwen are sent it as a frame, and hear that Hermes has it too.
  useEffect(() => {
    if (!pictureNote || ended.current) return
    // The Bailian Token Plan's qwen-audio takes voice only: it hears of the picture, unseen.
    const seen = pictureNote.change === 'shown' && !!pictureNote.frame && ready.current && !!socket.current && adapter.current?.tokenPlan !== true
    if (seen) send(imageFrame(pictureNote.frame!))
    updates.current.push(pictureNoteText(pictureNote, seen))
  }, [pictureNote?.id])

  return (
    <>
      <CallCards cards={cards} jobs={jobList} />
      <div
        className={`voice-call live phase-${phase === 'starting' ? 'starting' : phase === 'failed' ? 'failed' : phase === 'speaking' ? 'speaking' : 'listening'}`}
        role="region"
        aria-label={t('Voice call')}
      >
        <div className="voice-call-status">
          <MicLevelBars stream={micStream} phase={phase} muted={muted} />
          <div className="voice-call-words">
            <strong>{status}</strong>
            {problem ? <span className="voice-call-problem">{problem}</span> : modeMenu ? null : <span className="meta">{copy.name()}</span>}
            {modeMenu}
          </div>
        </div>
        <CallLines lines={lines} />
        <div className="voice-call-buttons">
          {pictureControls}
          <AskFirstButton
            on={asking}
            onToggle={() => {
              const on = !askFirst.current.on
              const dropped = askFirst.current.set(on)
              setAsking(on)
              updates.current.push(switchedNote(on, dropped))
            }}
          />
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
