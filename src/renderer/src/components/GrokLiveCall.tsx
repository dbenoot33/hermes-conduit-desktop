import { useEffect, useRef, useState, type ReactNode } from 'react'
import { CallLines } from './CallLines'
import { micStep, startCallTrace, type CallTrace } from '../state/callTrace'
import { CALL_ME_WHEN_DONE, CallBacks, callbackScope, chatWork, jobWork, withSession, type CallWork } from '../state/callbacks'
import { language, t } from '@shared/i18n'
import { gateway } from '../gateway'
import { askedQuestionsForCall } from '../state/askedForCalls'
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
  QUEUED,
  READ_LAST_REPLY,
  SAMPLE_RATE,
  SENT,
  SOCKET_PATH,
  START_TIMEOUT_MS,
  UNKNOWN_TOOL,
  audioAppend,
  chatContext,
  closeReason,
  decode,
  grokSendsMemory,
  grokSendsPersona,
  instructions,
  pcmSamples,
  readReply,
  responseCreate,
  sessionUpdate,
  textTurn,
  toolOutput,
  type ServerEvent
} from '../state/grokLive'
import { MEMORY_RECALL_PATH, RECALL_MEMORY, SHOW_ON_SCREEN, canRecall, recallAnswer, screenCard, withCard, type ScreenCard } from '../state/liveCall'
import { asksToEndCall, LeaveTaking, NOT_ENDED, withoutGoodbye } from '../state/endCall'
import { ASK_THREAD_CLAIM_NOTE, LiveWorkClaim } from '../state/liveWorkClaim'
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
import { pictureNoteText, type PictureNote } from '../state/callPicture'
import { CANCEL_JOB, INTERRUPT_JOB, LIST_JOBS, START_JOB, VoiceJobs, type VoiceJob } from '../state/voiceJobs'
import { useChatReports, type ChatReport } from '../state/chatReports'
import { workstreamToolResponse, type WorkstreamSendResult } from '../state/workstreamCall'
import { dashboardProfileQuery } from '../state/dashboardProfile'
import { RECONNECT_ATTEMPTS, isRefusalClose, reconnectDelayMs } from '@shared/liveReconnect'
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

type Phase = 'starting' | 'reconnecting' | 'listening' | 'speaking' | 'ending' | 'failed'
interface Line {
  id: number
  who: 'user' | 'assistant'
  /** The input item a user line shows, whose transcript comes whole each time. */
  item?: string | null
  text: string
  open: boolean
}

/** Saying goodbye: the call closes once the model's audio has played out, or after this at most. */
const END_GRACE_MS = 1000
const END_TIMEOUT_MS = 8000
/** Asked to hang up, the model gets this long to start its goodbye. */
const END_REPLY_MS = 1500
/** A request Hermes never started on (the chat refused it) is let go after this. */
const SEND_STALL_MS = 20_000
/** Conduit's own updates wait this long after the user last spoke. */
const USER_QUIET_MS = 2000
/** 0.8 s of silence: longer than the turn detector's window, so a mute ends the user's turn. */
const SILENCE = new Float32Array(Math.round(SAMPLE_RATE * 0.8))

/**
 * A Grok Live call in the open chat, after the phone's Grok Live on the shared
 * live conversation controller: you talk with Grok, and what you ask it to do
 * goes to Hermes as the chat's next message, with Hermes' reply told back to
 * you in the call. Audio goes both ways as 24 kHz PCM over the plugin's relay.
 */
export function GrokLiveCall({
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
  const [phase, setPhase] = useState<Phase>('starting')
  const [problem, setProblem] = useState<string | null>(null)
  const [muted, setMuted] = useState(false)
  // Asking first: the call's held request and its switch, starting as Settings say.
  // What the user's phone lets Grok Live read (phoneReads), asked as the call starts.
  const phoneRef = useRef<PhoneReads>(NO_PHONE_READS)
  // The browser beside the chat, as the call started: its tool is declared and answered with the phone's reads.
  const browserRef = useRef<CallBrowser>(NO_CALL_BROWSER)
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
  // The steps Diagnostics shows for the last call: kinds and levels, never words.
  const trace = useRef<CallTrace | null>(null)
  const context = useRef<AudioContext | null>(null)
  const mic = useRef<MediaStream | null>(null)
  const processor = useRef<ScriptProcessorNode | null>(null)
  const sources = useRef(new Set<AudioBufferSourceNode>())
  const playUntil = useRef(0)
  // The microphone on the speakers: closed while the model's reply arrives and plays.
  const gate = useRef<SpeakerGate>(null!)
  gate.current ??= new SpeakerGate(talksOver())
  const echo = useRef(0)
  const ended = useRef(false)
  const ending = useRef(false)
  const ready = useRef(false)
  // The greeting goes once per call, at the first ready, never on a reconnect.
  const opened = useRef(false)
  const mutedRef = useRef(false)
  const lineId = useRef(0)
  // The conversation's state, for when Conduit may speak up.
  const responding = useRef(false)
  const wantsResponse = useRef(false)
  const userSpeaking = useRef(false)
  const userSpokeAt = useRef(0)
  const answered = useRef(new Set<string>())
  // xAI has no session resumption: a dropped connection opens a new session, and a call from the old one can't be answered on it.
  const connection = useRef(0)
  const attempt = useRef(0)
  const callConnection = useRef(new Map<string, number>())
  const spoken = useRef('')
  // Updates for the model (Hermes' replies), sent once the conversation is quiet.
  const updates = useRef<string[]>([])
  // Coordinator reports from the Bot Chat, relayed once the conversation is quiet.
  const reportSent = useChatReports(reports, onReportSpoken, prompt => { updates.current.push(prompt); return true }, !ended.current, updates.current)
  // Requests for Hermes, one at a time in the chat.
  // The user's request the model talks about but never hands over (hermes-conduit issue 5324).
  const claim = useRef(new LiveWorkClaim())
  const userStoppedAt = useRef(0)
  const queue = useRef<string[]>([])
  const active = useRef<{ from: number; at: number; started: boolean } | null>(null)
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
    void saveCall(profile, callId.current, 'grok-live', record.current, live.current.chatId, resumed.current?.from ?? 0, ringId, live.current.sideChatId)
  }

  const send = (message: Record<string, unknown>) => {
    if (socket.current) window.conduit.liveSend(socket.current, JSON.stringify(message))
  }

  // A response waits while one is running: it goes once that one is done.
  const respond = () => {
    if (responding.current) wantsResponse.current = true
    else {
      responding.current = true
      send(responseCreate())
    }
  }

  // What the user says while the call reconnects reaches the model once it's back, as on the phone (issue 3874).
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

  const teardown = () => {
    save()
    gap.current.cancel()
    leaving.current.cancel()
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

  // Hangs up, also after a failure (whose screen stays until it's closed).
  const finish = () => {
    if (!ended.current) {
      ended.current = true
      trace.current?.end(ending.current ? 'the call ended' : 'hung up')
      teardown()
    }
    onEnd()
  }

  // Closes once the goodbye has played out, or at the timeout. `reply`: how long the model has to start one.
  const endCall = (reply = 250) => {
    if (ending.current) return
    ending.current = true
    leaving.current.cancel()
    setPhase('ending')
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

  // The next request goes once the chat is free.
  const pump = () => {
    if (active.current || live.current.running || ending.current) return
    const next = queue.current.shift()
    if (!next) return
    active.current = { from: live.current.turnsDone, at: Date.now(), started: false }
    live.current.onSay(next)
    chatRequest.current = chatWork(live.current.requestChatId, next, active.current.at)
    syncWork()
  }

  const answer = (id: string, result: Record<string, string>, speaks = true) => {
    if ((callConnection.current.get(id) ?? connection.current) !== connection.current) return void trace.current?.step('Tool answer dropped: its connection was replaced')
    trace.current?.step(`Tool answered: ${result.status ?? 'ok'}`)
    send(toolOutput(id, result))
    leaving.current.told(id)
    if (speaks) respond()
  }

  // A request for the chat: it goes once the chat is free.
  const toChat = (request: string) => {
    const waits = !!active.current || live.current.running
    queue.current.push(request)
    pump()
    return waits ? QUEUED : SENT
  }

  const toolCall = (event: Extract<ServerEvent, { type: 'toolCall' }>) => {
    // The arguments event and the finished item carry the same call: run it once.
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
      answer(event.id, workstreamToolResponse(routed))
      return true
    }
    if (event.args.invalid_arguments) return answer(event.id, BAD_ARGUMENTS)
    switch (event.name) {
      case ASK_THREAD: {
        const request = (event.args.request ?? '').trim()
        if (!request) return answer(event.id, NO_REQUEST)
        void askFirst.current.ask(ASK_THREAD, request).then(async asked => {
          if (ended.current) return
          if ('held' in asked) return answer(event.id, asked.held)
          if (await routeWorkstream(asked.request, asked.said)) return
          answer(event.id, toChat(asked.request))
        })
        return
      }
      case SEND_REQUEST:
        void askFirst.current.release().then(async release => {
          if (ended.current) return
          if (!release.send) return answer(event.id, release.result)
          if (await routeWorkstream(release.request, release.said)) return
          if (release.tool === ASK_THREAD) return answer(event.id, toChat(release.request))
          void jobs.current?.start(release.request).then(result => !ended.current && answer(event.id, askFirst.current.settle(release.said, result)))
        })
        return
      case SET_ASK_FIRST: {
        const result = askFirst.current.setMode(event.args.mode)
        setAsking(askFirst.current.on)
        return answer(event.id, result)
      }
      case CALL_ME_WHEN_DONE:
        void (callbacks.current?.request(callbackScope(event.args)) ?? Promise.resolve({ status: 'unavailable', message: 'Not in a call.' })).then(
          result => !ended.current && answer(event.id, result)
        )
        return
      case START_JOB: {
        void askFirst.current.ask(START_JOB, (event.args.instructions ?? '').trim()).then(async asked => {
          if (ended.current) return
          if ('held' in asked) return answer(event.id, asked.held)
          if (await routeWorkstream(asked.request, asked.said)) return
          void jobs.current?.start(asked.request).then(result => !ended.current && answer(event.id, askFirst.current.settle(asked.said, result)))
        })
        return
      }
      case LIST_JOBS: {
        const result = jobs.current?.list() ?? { summary: 'No background jobs are running.' }
        return answer(event.id, result)
      }
      case CANCEL_JOB:
        void jobs.current?.cancel(event.args.job_id).then(result => !ended.current && answer(event.id, result))
        return
      case INTERRUPT_JOB:
        void askFirst.current
          .withWords(event.args.message ?? '')
          .then(message => jobs.current?.followUp(event.args.job_id ?? '', message) ?? { status: 'error', error: 'No jobs.' })
          .then(result => !ended.current && answer(event.id, result))
        return
      case FIND_CHAT:
        // Grok holds its turn on every call: one search, not three.
        void finder.current.find(event.args.query ?? '', false).then(result => !ended.current && answer(event.id, result))
        return
      case READ_CHAT:
        void finder.current.read(event.args.number ?? '').then(result => !ended.current && answer(event.id, result))
        return
      case SHOW_ON_SCREEN: {
        const { card, result } = screenCard(event.args, ++cardId.current)
        if (card) setCards(current => withCard(current, card))
        return answer(event.id, result)
      }
      case READ_LAST_REPLY: {
        const reply = live.current.lastReply?.trim()
        return answer(event.id, reply ? readReply(reply) : NOTHING_TO_READ)
      }
      case ANSWER_APPROVAL:
        void answerApproval(live.current.requests, event.args.choice ?? '').then(result => !ended.current && answer(event.id, result))
        return
      case ANSWER_QUESTION:
        void answerQuestion(live.current.requests, event.args.answer ?? '').then(result => !ended.current && answer(event.id, result))
        return
      case RECALL_MEMORY: {
        // Grok holds its turn on every call, as on the phone.
        const query = (event.args.query ?? '').trim()
        if (!query) return answer(event.id, { status: 'error', error: 'No query was given.' })
        void gateway
          .http('POST', withProfile(MEMORY_RECALL_PATH, profile), { query }, 15_000)
          .then(recallAnswer, (e: unknown) => ({ status: 'error', error: e instanceof Error ? e.message : String(e) }))
          .then(result => !ended.current && answer(event.id, result))
        return
      }
      case END_CONVERSATION:
        // Left unanswered: the call closes once the goodbye has played. Not before the words of a drop.
        if (leaving.current.modelEnds(event.id)) return answer(event.id, NOT_ENDED)
        return endCall()
      default: {
        // One of the phone's reads the user lets Grok Live make.
        const tool = phoneTool(phoneRef.current, event.name)
        if (!tool) return answer(event.id, UNKNOWN_TOOL)
        void callTool(profile, 'grok-live', tool, event.args, browserRef.current).then(result => !ended.current && answer(event.id, result))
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
    respond()
  }

  const handle = (event: ServerEvent) => {
    switch (event.type) {
      case 'ready':
        attempt.current = 0
        if (!ready.current) {
          ready.current = true
          trace.current?.step('Session ready (server VAD, 700 ms silence, 300 ms padding)')
          setPhase('listening')
          deliverGap()
        }
        sendOpening()
        return
      case 'responseStarted':
        responding.current = true
        leaving.current.modelSpeaks()
        gate.current.replyStarted()
        return
      case 'responseDone':
        responding.current = false
        gate.current.replyEnded()
        // A response cut off before its whole transcript keeps what was said of it.
        keep('assistant', spoken.current)
        claim.current.said(spoken.current)
        spoken.current = ''
        if (wantsResponse.current) {
          wantsResponse.current = false
          respond()
        } else leaving.current.modelFinished()
        setLines(current => current.map(line => (line.open && line.who === 'assistant' ? { ...line, open: false } : line)))
        return
      case 'speechStarted':
        // The user cut in: the server drops its response, and playback stops now.
        userSpeaking.current = true
        userSpokeAt.current = Date.now()
        trace.current?.speechStarted()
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
        if (ended.current || !gate.current.audio(responding.current)) return
        play(event.pcm)
        return
      case 'output':
        askFirst.current.modelSpoke()
        if (!gate.current.words(responding.current)) return
        spoken.current += event.text
        assistantLine(event.text)
        return
      case 'outputDone':
        // Interrupted: the response's end keeps what was heard of it.
        if (gate.current.dropped) return
        spoken.current = ''
        keep('assistant', event.text)
        claim.current.said(event.text)
        assistantLine(event.text, true)
        return
      case 'toolCall':
        toolCall(event)
        return
      case 'error':
        trace.current?.step(ready.current ? 'Server error' : 'Server refused the setup')
        if (!ready.current)
          fail(event.message ? t('Grok Live refused the connection: {reason}', { reason: event.message }) : t('Grok Live refused the connection.'))
    }
  }

  // Shows speaking while the model's audio plays; sends Hermes' replies once the conversation is quiet.
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (ended.current || !ready.current) return
      const speaking = playing() || gate.current.replying
      if (!ending.current) setPhase(current => (current === 'failed' ? current : speaking ? 'speaking' : 'listening'))
      const quiet = !responding.current && !speaking && !userSpeaking.current && Date.now() - userSpokeAt.current > USER_QUIET_MS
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
    let startTimer = 0
    let toldWith: Parameters<typeof instructions>[0] | null = null
    let recall = false
    const stopListening = window.conduit.onLive(event => {
      if (event.id !== socket.current) return
      // The relay passes frames on once xAI's socket is up.
      if (event.type === 'open') {
        trace.current?.step('Socket open, setup sent')
        // Told asking first as the call's switch is now, a reconnect included.
        send(sessionUpdate(toldWith ? instructions({ ...toldWith, asksFirst: askFirst.current.on }) : '', undefined, recall, phoneRef.current.tools))
      } else if (event.type === 'message') {
        const decoded = decode(event.data)
        if (decoded) handle(decoded)
      } else if (event.type === 'close') {
        socket.current = null
        trace.current?.step(`Socket closed (${event.code ?? 'no code'})`)
        if (ending.current) return void (!over() && finish())
        if (!isRefusalClose(event.code, event.reason)) {
          // A live call that dropped opens a new session at once; a setup that failed is tried again after a pause.
          if (ready.current) return void reopen(0)
          if (attempt.current < RECONNECT_ATTEMPTS && connection.current > 0) return void retryAfter(attempt.current)
        }
        const reason = closeReason(event.code, event.reason)
        if (!ready.current) fail(reason ? t("Couldn't connect to Grok Live: {reason}", { reason }) : t("Couldn't connect to Grok Live."))
        else fail(reason ? t('Grok Live refused the connection: {reason}', { reason }) : t('The connection to Hermes dropped.'))
      }
    })
    const openSocket = async (): Promise<boolean> => {
      trace.current?.step('Opening the socket')
      const opened = await window.conduit.liveOpen(SOCKET_PATH, dashboardProfileQuery(profile))
      if (!opened.ok) {
        trace.current?.step('The socket did not open')
        if (attempt.current < RECONNECT_ATTEMPTS && connection.current > 0) return retryAfter(attempt.current), false
        fail(t("Couldn't connect to Grok Live: {reason}", { reason: opened.error }))
        return false
      }
      if (over()) {
        window.conduit.liveClose(opened.id)
        return false
      }
      socket.current = opened.id
      window.clearTimeout(startTimer)
      startTimer = window.setTimeout(() => {
        if (!ready.current) fail(t("Couldn't connect to Grok Live."))
      }, START_TIMEOUT_MS)
      return true
    }
    // A new connection, and so a new xAI session: what the old one was saying stops.
    const reopen = (next: number) => {
      if (over()) return
      attempt.current = next
      connection.current += 1
      if (ready.current) {
        ready.current = false
        responding.current = false
        stopPlayback()
        gate.current.replyEnded()
        setPhase('reconnecting')
        leaving.current.pause()
        askFirst.current.dropped()
        if (gap.current.begin(mic.current)) playDropCue()
        trace.current?.step('Connection lost: opening a new session')
      }
      void openSocket()
    }
    const retryAfter = (failed: number) => {
      window.clearTimeout(startTimer)
      trace.current?.step(`Setup failed: trying again in ${reconnectDelayMs(failed) / 1000} s`)
      window.setTimeout(() => !over() && reopen(failed + 1), reconnectDelayMs(failed))
    }
    const connect = async () => {
      trace.current = startCallTrace('Grok Live')
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
        if (over()) return stream.getTracks().forEach(track => track.stop())
        trace.current.step(micStep(stream))
        mic.current = stream
        setMicStream(stream)
        const ctx = new AudioContext({ sampleRate: SAMPLE_RATE })
        context.current = ctx
        const turns = (seed ?? items).flatMap((item): { role: 'user' | 'assistant'; text: string }[] =>
          item.kind === 'user' || item.kind === 'assistant' ? [{ role: item.kind, text: item.text }] : []
        )
        // The persona and memory only when switched on; a host without them starts the call without.
        const [persona, memory, phoneReads, browser] = await Promise.all([
          grokSendsPersona() ? gateway.http('GET', withProfile(PERSONALITY_PATH, profile)).then(personaText, () => '') : '',
          grokSendsMemory()
            ? gateway.http('GET', withProfile(MEMORY_PATH, profile)).then(
                r => ({ text: memoryText(r), recall: canRecall(r) }),
                () => ({ text: '', recall: false })
              )
            : { text: '', recall: false },
          loadPhoneReads(profile, 'grok-live'),
          loadCallBrowser()
        ])
        const asked = (await askedQuestionsForCall(profile)) + (brief ? briefBlock(brief, false) : '')
        if (over()) return
        recall = memory.recall
        browserRef.current = browser
        phoneRef.current = withCallBrowser(phoneReads, browser)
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
        if (!(await openSocket())) return
        // The microphone, as 24 kHz PCM, while the call listens.
        const source = ctx.createMediaStreamSource(stream)
        const node = ctx.createScriptProcessor(2048, 1, 1)
        echo.current = echoDelay(ctx, micLatency(stream), node.bufferSize / ctx.sampleRate)
        trace.current?.step(
          gate.current.talkOver
            ? 'Microphone open while a reply plays (talk over it on the speaker)'
            : `Microphone closed while a reply arrives and plays, and ${Math.round(echo.current * 1000 + ECHO_TAIL_MS)} ms after`
        )
        processor.current = node
        node.onaudioprocess = event => {
          if (!ready.current || over() || ending.current || mutedRef.current) return
          // While the model talks on the speakers, its own voice isn't sent back.
          if (gate.current.holds(ctx, playUntil.current, echo.current)) return
          const samples = event.inputBuffer.getChannelData(0)
          trace.current?.audio(samples, SAMPLE_RATE)
          send(audioAppend(samples))
        }
        source.connect(node)
        node.connect(ctx.destination)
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
      if (queue.current.length) onLeft?.(queue.current.splice(0))
    }
  }, [])

  // A request's reply: told once its turn ends, then the next request goes.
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
      updates.current.push(turnPrompt(lastReply, lastFailure))
      pump()
      return
    }
    // Never started (the chat refused it): let it go, so the call isn't stuck.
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

  // What Hermes waits on in the chat: told once the conversation is quiet, and answered only with the user's words.
  useEffect(() => {
    for (const request of requests) {
      if (told.current.has(request.id)) continue
      told.current.add(request.id)
      const update = requestUpdate(request, requests)
      if (update) updates.current.push(update)
    }
  }, [requests])

  // The microphone is closed while the model talks, so this is how the user cuts in. Only what plays here
  // stops: xAI keeps no microphone gate of its own, and the rest of this response isn't played.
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
        : phase === 'speaking' || phase === 'ending'
          ? t('Speaking')
          : t('Interrupted')

  // A picture on the call's chat: Grok Live sees none, so it hears that Hermes has it.
  useEffect(() => {
    if (pictureNote && !ended.current) updates.current.push(pictureNoteText(pictureNote, false))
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
            {problem ? <span className="voice-call-problem">{problem}</span> : modeMenu ? null : <span className="meta">{t('Grok Live')}</span>}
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
