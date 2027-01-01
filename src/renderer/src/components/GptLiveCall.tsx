import { micStep, startCallTrace, type CallTrace } from '../state/callTrace'
import { CallLines } from './CallLines'
import { localControl } from '../state/gptLiveRecall'
import { CallMemory, type MemoryGrant } from '../state/gptLiveMemory'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { CallBacks, callMeMarker, chatWork, jobWork, withSession, type CallWork } from '../state/callbacks'
import { language, t } from '@shared/i18n'
import { GatewayError, gateway } from '../gateway'
import { askedQuestionsForCall } from '../state/askedForCalls'
import { stopReading } from '../state/readAloud'
import { rebaseRequestCount, rebaseSideChatRequest } from '../state/sideChatRequest'
import type { TranscriptItem } from '../state/transcript'
import {
  DATA_CHANNEL,
  DelegatedTurn,
  directedJobChange,
  NOTHING_TO_READ,
  NOTHING_TO_SEND,
  turnPrompt,
  GPT_LIVE_UNCONFIRMED,
  reportGptLiveAdmission,
  RECONNECT_GRACE_MS,
  REJOIN_NOTE,
  rejoinNoteWith,
  SENT_TO_CHAT,
  SESSION_PATH,
  SESSION_TIMEOUT_MS,
  START_TIMEOUT_MS,
  startDeadlineAfterConnect,
  startDeadlinePassed,
  TurnAssembler,
  WAITING_FOR_CHAT,
  appendMessages,
  briefing,
  briefingClosing,
  closeMessage,
  decode,
  billingBadge,
  gptLiveBilling,
  isMetered,
  RELEASE_PATH,
  RELEASE_RETRY_MS,
  history,
  TIME_LIMIT_GOODBYE,
  apiLimitMinutes,
  gptLiveVoice,
  notStartedMessage,
  voiceNote,
  isEndCall,
  isReadBack,
  PERSONALITY_PATH,
  personaText,
  sendsPersona,
  readBack,
  requestWords,
  sessionAnswer,
  withVoiceInstructions,
  teachesPhoneReads,
  rememberGptLiveDialect,
  withProfile,
  type Channel,
  type Dialect,
  type ServerEvent
} from '../state/gptLive'
import { newCallId, saveCall, type CallResume, type CallTurn } from '../state/voiceSave'
import type { PendingRequest } from '@shared/ipc'
import { answerApproval, answerQuestion, answerWords, delegatedAnswer, isApprove, isDeny, requestUpdate, unmarkedAnswer, unmarkedApproval } from '../state/liveRequests'
import { chatFinder, delegatedRead, delegatedSearch, findChatMarker, readChatMarker } from '../state/chatFinder'
import { JOB_STARTED, VoiceJobs, asksForBackground, jobFollowUpMarker, type VoiceJob } from '../state/voiceJobs'
import { reportPrompt, type ChatReport } from '../state/chatReports'
import { GptLiveAnswers, playbackAvailable } from '../state/gptLiveAnswers'
import { asksToEndCall, GOODBYE_HELD, HandedOverWords, LeaveTaking, mayGoOnToHangUp, NOT_ENDED, startsAHangUp, tailEndsCall } from '../state/endCall'
import { KeptWords } from '../state/keptWords'
import { DELEGATION_CLAIM_NOTE, isLookupDelegation, LiveWorkClaim } from '../state/liveWorkClaim'
import type { WorkstreamSendResult } from '../state/workstreamCall'
import { CallCards } from './CallCards'
import { Icon } from './icons'
import { pictureNoteText, type PictureNote } from '../state/callPicture'
import { MicLevelBars } from './MicLevelBars'
import { openingTurn } from '../state/liveGreeting'
import { briefBlock, briefOpeningTurn, type CallBrief } from '../state/callBrief'
import { DelegatedAskFirst, liveAsksFirst, switchedNote, type DelegatedStep } from '../state/askFirst'
import { AskFirstButton } from './AskFirstButton'
import { NO_PHONE_READS, delegatedPhoneReply, gptLivePhoneRules, loadPhoneReads, markedPhoneRead, type PhoneReads } from '../state/phoneReads'
import { CALL_BROWSER, NO_CALL_BROWSER, callToolTyped, delegatedBrowserReply, gptLiveBrowserBlock, loadCallBrowser, withCallBrowser, type CallBrowser } from '../state/callBrowser'
import { dashboardHost } from '../state/dashboardProfile'
import { RECONNECT_ATTEMPTS, reconnectDelayMs } from '@shared/liveReconnect'
import { CallGap, gapNote, playDropCue } from '../state/callGap'
import { applyCorrections } from '../state/dictationVocabulary'

interface Props {
  host?: string
  memoryGrant?: MemoryGrant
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
  /** Sends a request as the chat's next message; `contextLeft` is called when the words went without the context sent with them, or without `lines` of it. */
  onSay: (text: string, contextLeft?: (lines?: string[]) => void) => Promise<boolean>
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
  text: string
  open: boolean
}

/** Saying goodbye: the call closes once the model has finished, or after this at most. */
const END_GRACE_MS = 1500
const END_TIMEOUT_MS = 8000
/** A greeting that hasn't started this long after it was asked for is asked for once more (the phone's openingFallbackDelay). */
const OPENING_FALLBACK_MS = 4000
/** A request Hermes never started on (the chat refused it) is let go after this. */
const SEND_STALL_MS = 20_000
/** How long a queued request waits for the chat to count a finished turn the call didn't start. The chats count
 * every turn that ends, a stopped one too, a render later; this is the backstop for one that never does. */
const UNCOUNTED_TURN_MS = 1_500
/** How long a handoff made on words that sound like a goodbye waits for the rest of them. */
const REST_OF_WORDS_MS = 3000

/**
 * A GPT-Live call in the open chat, after the phone's GPTLiveConversationController:
 * you talk with GPT-Live, and what you ask it to do goes to Hermes as the chat's
 * next message, with Hermes' reply told back to you in the call.
 */
/** The host answered a session request with no: trying again gets the same answer. */
class SessionRefused extends Error {}

/** A gateway status that refuses rather than fails: not a timeout or a rate limit, which a retry can get past. */
const refusedCode = (code?: number) => code !== undefined && code >= 400 && code < 500 && code !== 408 && code !== 429

export function GptLiveCall({
  host = dashboardHost(),
  memoryGrant,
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
  // The microphone, for the orb's level.
  const [micStream, setMicStream] = useState<MediaStream | null>(null)
  const [lines, setLines] = useState<Line[]>([])
  const [billing] = useState(gptLiveBilling)
  const [voice] = useState(() => gptLiveVoice(gptLiveBilling()))
  const [note, setNote] = useState<string | null>(null)

  const pc = useRef<RTCPeerConnection | null>(null)
  // The steps Diagnostics shows for the last call: GPT-Live's startup, never words.
  const trace = useRef<CallTrace | null>(null)
  const channel = useRef<RTCDataChannel | null>(null)
  const mic = useRef<MediaStream | null>(null)
  const speaker = useRef<HTMLAudioElement | null>(null)
  const dialect = useRef<Dialect>('frameless')
  const turns = useRef(new TurnAssembler(mayGoOnToHangUp))
  // The turn the last delegation was made on, while its late words still come in (issue 2040).
  const delegatedTurn = useRef(new DelegatedTurn())
  const handedOver = useRef(new HandedOverWords())
  /** The record entry the delegation closed, which a GA tail joins while nothing came after it. */
  const delegatedRecord = useRef<CallTurn | null>(null)
  const quiet = useRef<number | null>(null)
  const ended = useRef(false)
  const finder = useRef(chatFinder(profile))
  // What the user's phone lets this call read, loaded as the call starts.
  const phoneRef = useRef<PhoneReads>(NO_PHONE_READS)
  // The browser beside the chat, as the call started: its marker is taught and answered with the phone's reads.
  const browserRef = useRef<CallBrowser>(NO_CALL_BROWSER)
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
  const answers = useRef(new GptLiveAnswers(stage => trace.current?.step(stage)))
  const jobDelegations = useRef(new Map<string, string>())
  // The call's background jobs: each result goes on the delegation that started it.
  useEffect(() => {
    // StrictMode's second setup restores untold outcomes again.
    ended.current = false
    const asked = new CallBacks(profile, note => {
      if (!ended.current) append(note, 'speakable', null)
    })
    callbacks.current = asked
    const kept = new VoiceJobs(
      profile,
      list => (setJobList(list), syncWork()),
      (notice, job) => {
        if (!ended.current && jobs.current === kept) {
          answers.current.add(
            notice,
            job.reply || job.error || 'finished',
            jobDelegations.current.get(job.id) ?? null,
            () => kept.confirmTold(job.id)
          )
        }
        return false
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
  const ending = useRef(false)
  const lineId = useRef(0)
  // The user's words since the last delegation: finished turns, and the one still being said.
  const words = useRef({ done: '', open: '' })
  // And what the next request brings from the conversation: what Hermes hasn't got.
  const kept = useRef(new KeptWords())
  // Requests for Hermes, one at a time in the chat.
  const queue = useRef<{ id: string; request: string; refused: () => void; leftBehind: (lines?: string[]) => void }[]>([])
  const active = useRef<{ id: string; from: number; at: number; started: boolean } | null>(null)
  /** The finished-turn count while a turn the call didn't start was running: until the count moves past it, that turn's end is still to be counted. */
  const uncounted = useRef<number | null>(null)
  /** The watchdog of the request last sent. */
  const stall = useRef<number | null>(null)
  // The latest props, for the data channel's handlers.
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
  // The greeting, once per call (never on a reconnect), and whether either side has spoken since.
  const opened = useRef(false)
  const heard = useRef(false)
  const openingTimer = useRef(0)
  // Asking first: the call's held request and its switch, starting as Settings say.
  const askFirst = useRef(new DelegatedAskFirst(liveAsksFirst()))
  const [asking, setAsking] = useState(askFirst.current.on)
  // What the user said is saved with their corrections made (issue 4858).
  // Keep the last raw user line out of the archive. A longer correction can span a GA tail.
  const lastHeard = useRef<{ turn: CallTurn; raw: string } | null>(null)
  // The user's request the model talks about but never hands over (hermes-conduit issue 5324).
  const claim = useRef(new LiveWorkClaim())
  const keep = (role: CallTurn['role'], text: string) => {
    const raw = text.trim()
    if (!raw) return
    const turn = { role, text: role === 'user' ? applyCorrections(raw) : raw, at: Date.now() / 1000 }
    lastHeard.current = role === 'user' ? { turn, raw } : null
    record.current.push(turn)
  }
  /**
   * The delegated turn's end, its words already handed over (issue 2040): kept in the saved call once. The earlier
   * events' whole-turn transcript is the turn itself; a GA tail joins the turn it ends, kept as the delegation closed it, with its corrections made.
   */
  const keepDelegated = (text: string) => {
    const words = text.trim()
    if (!words) return
    const closed = delegatedRecord.current
    delegatedRecord.current = null
    const heard = lastHeard.current
    if (dialect.current === 'ga' && closed && record.current.at(-1) === closed && heard?.turn === closed) {
      heard.raw += ` ${words}`
      closed.text = applyCorrections(heard.raw)
    } else keep('user', words)
  }
  const save = () => {
    if (saved.current) return
    saved.current = true
    void saveCall(profile, callId.current, 'gpt-live', record.current, live.current.chatId, resumed.current?.from ?? 0, ringId, live.current.sideChatId)
  }

  // A drop opens a new session for the call (issue 3874): whether one of its sessions has started, whether the
  // one opening is a reconnect, whether the current one has, and the delegations made on it.
  const startedOnce = useRef(false)
  const rejoining = useRef(false)
  const sessionUp = useRef(false)
  const memory = useRef<CallMemory | null>(null)
  // The peer belongs to its original scope. Never rebind its audio to another bot.
  useLayoutEffect(() => () => memory.current?.stop(), [host, profile])
  const delegations = useRef(new Set<string>())
  // What the user says while the call is down, given to the model once it's back.
  const gap = useRef(new CallGap(profile))
  // Where the drop happened: the saved turns, and how much of the next request's words were there. Words said during
  // the drop came before anything the new session heard, so they're placed there when Hermes gives them back late.
  const gapAt = useRef<{ turns: number; done: number } | null>(null)

  // What the call had for the model while it reconnected (a reply from Hermes, a job's news): it goes after the
  // rejoin note, so nothing that came in during the drop is lost.
  const held = useRef<[string, Channel, string | null][]>([])
  // Why the latest reconnect attempt failed, told when they run out.
  const lastError = useRef<string | null>(null)

  const append = (text: string, channelName: Channel, delegationId: string | null) => {
    const dc = channel.current
    if (!dc || dc.readyState !== 'open') {
      if (!rejoining.current || ended.current) return false
      held.current.push([text, channelName, delegationId])
      return true
    }
    // A reply to a delegation an earlier session made goes without its id: this session never had it.
    const id = delegationId !== null && delegations.current.has(delegationId) ? delegationId : null
    for (const message of appendMessages(text, channelName, id, dialect.current)) dc.send(JSON.stringify(message))
    // The quiet ones only say where the work is; the answer is spoken.
    if (delegationId !== null && channelName === 'speakable') leaving.current.told(delegationId)
    return true
  }
  // Reports stay with ChatCall through mode switches until the answer is spoken.
  const queuedReports = useRef(new Set<string>())
  useEffect(() => {
    for (const report of reports) {
      if (queuedReports.current.has(report.id)) continue
      queuedReports.current.add(report.id)
      answers.current.add(reportPrompt(report), report.text, null, () => onReportSpoken?.(report.id))
    }
  }, [reports, onReportSpoken])

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (ended.current || ending.current || !sessionUp.current || rejoining.current || gapAt.current || channel.current?.readyState !== 'open') return
      answers.current.flush((text, id) => {
        try {
          const sent = append(text, 'speakable', id)
          if (sent) claim.current.told()
          return sent
        } catch {
          // The peer closed mid-append. Keep the answer for the rejoin.
          return false
        }
      })
      if (answers.current.quiet() && claim.current.take()) {
        trace.current?.step('The model spoke of work it never delegated: told nothing ran')
        let sent = false
        try {
          sent = append(DELEGATION_CLAIM_NOTE, 'speakable', null)
        } catch {
          // The peer closed: it's due again on the next session.
        }
        if (sent) leaving.current.modelSpeaks()
        else claim.current.notSent()
      }
    }, 250)
    return () => window.clearInterval(timer)
  }, [])

  // The Nous-credits session the host may have open, by the name its request gave it: billed until it's told to close
  // it. Told whether or not the host's answer came, once per session. Best effort: the gateway settles a missed one.
  const nousStart = useRef<string | null>(null)
  const releaseNous = () => {
    const id = nousStart.current
    if (!id) return
    nousStart.current = null
    const send = (waits: number[]): void =>
      void gateway.http('POST', withProfile(RELEASE_PATH, profile), { release_id: id }, 10_000, undefined, host || undefined).catch(() => {
        const [next, ...rest] = waits
        if (next !== undefined) window.setTimeout(() => send(rest), next)
      })
    send(RELEASE_RETRY_MS)
  }

  const teardown = () => {
    memory.current?.stop()
    gap.current.cancel()
    leaving.current.cancel()
    clearEarly()
    clearHeld()
    held.current = []
    answers.current = new GptLiveAnswers(stage => trace.current?.step(stage))
    queuedReports.current.clear()
    save()
    if (quiet.current) window.clearTimeout(quiet.current)
    if (stall.current) window.clearTimeout(stall.current)
    stall.current = null
    try {
      if (channel.current?.readyState === 'open') channel.current.send(JSON.stringify(closeMessage()))
    } catch {
      // Closing anyway.
    }
    releaseNous()
    channel.current?.close()
    pc.current?.close()
    mic.current?.getTracks().forEach(track => track.stop())
    speaker.current?.pause()
    channel.current = null
    pc.current = null
    mic.current = null
    setMicStream(null)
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

  const endSoon = (delay: number) => window.setTimeout(() => !ended.current && finish(), delay)

  // The user, or the model for them, asked to end the call: the microphone closes now and the call once a goodbye is
  // over, or soon when none comes. Nothing said or handed over from here reaches Hermes.
  const modelTurn = useRef(false)
  const endCall = () => {
    if (ended.current || ending.current) return
    trace.current?.step('Asked to end the call')
    memory.current?.stop()
    ending.current = true
    leaving.current.cancel()
    setPhase('ending')
    mic.current?.getAudioTracks().forEach(track => (track.enabled = false))
    clearEarly()
    clearHeld()
    window.setTimeout(() => !modelTurn.current && !ended.current && finish(), END_GRACE_MS)
    endSoon(END_TIMEOUT_MS)
  }

  // Handoffs made while the user's words so far would end the call: only the whole utterance says whether they do
  // ("Hang up… the laundry"), and GPT-Live hands over before the last words are written.
  const heldHandoffs = useRef<{ id: string; text: string }[]>([])
  /** They said goodbye after a request made in a drop: the call ends once the model is done with the request. */
  const leaving = useRef(new LeaveTaking(() => !ended.current && endCall(), () => claim.current.isWaiting))
  const heldTimer = useRef(0)
  const clearHeld = () => {
    window.clearTimeout(heldTimer.current)
    heldHandoffs.current = []
  }
  const passHeld = () => {
    const waiting = heldHandoffs.current
    clearHeld()
    for (const { id, text } of waiting) delegate(id, text, true, undefined, true)
  }
  /** Said goodbye: at once, or once the model is done with what they asked for in a drop (hermes-conduit#5552). */
  const sayGoodbye = () => {
    if (!leaving.current.goodbye()) endCall()
  }
  const holdEnd = (id: string) => {
    append((leaving.current.isWriting ? NOT_ENDED : GOODBYE_HELD).message, 'commentary', id)
    leaving.current.told(id)
  }
  const holdForWords = (id: string, text: string) => {
    // Another handoff in the same turn joins the wait, never extends it.
    if (heldHandoffs.current.push({ id, text }) > 1) return
    heldTimer.current = window.setTimeout(() => {
      if (ended.current || ending.current) return
      const said = words.current.open.trim()
      if (!asksToEndCall(said)) return passHeld()
      keep('user', said)
      words.current.open = ''
      sayGoodbye()
      passHeld()
    }, REST_OF_WORDS_MS)
  }

  const addLine = (who: Line['who'], text: string) =>
    setLines(current => {
      const last = current.at(-1)
      if (last && last.open && last.who === who) return [...current.slice(0, -1), { ...last, text: last.text + text }]
      const closed = current.map(line => (line.open ? { ...line, open: false } : line))
      return [...closed, { id: ++lineId.current, who, text, open: true }].slice(-8)
    })

  const closeLine = (who: Line['who'], transcript: string) =>
    setLines(current => {
      const index = current.findLastIndex(line => line.open && line.who === who)
      if (index < 0) return transcript.trim() ? [...current, { id: ++lineId.current, who, text: transcript.trim(), open: false }].slice(-8) : current
      const next = [...current]
      next[index] = { ...next[index]!, text: transcript.trim() || next[index]!.text, open: false }
      return next
    })

  // The next request goes once the chat is free.
  const pump = () => {
    if (active.current || live.current.running || ending.current) return
    // A turn the call didn't start has ended but isn't counted yet (the chat counts it a render after `running`
    // falls): a request sent now would take that count for its own turn's end, and be told the other turn's reply.
    if (uncounted.current !== null && live.current.turnsDone === uncounted.current) return
    const next = queue.current.shift()
    if (!next) return
    const request = { id: next.id, from: live.current.turnsDone, at: Date.now(), started: false }
    active.current = request
    chatRequest.current = chatWork(live.current.requestChatId, next.request, request.at)
    syncWork()
    const current = () => active.current === request && !ended.current && !ending.current
    const unconfirmed = () => {
      active.current = null
      chatRequest.current = null
      syncWork()
      append(GPT_LIVE_UNCONFIRMED, 'speakable', next.id)
      pump()
    }
    // Start the watchdog at dispatch, even if no chat state changes at all.
    if (stall.current) window.clearTimeout(stall.current)
    stall.current = window.setTimeout(() => {
      stall.current = null
      if (current() && !request.started) unconfirmed()
    }, SEND_STALL_MS)
    void reportGptLiveAdmission(
      async () => {
        const sent = await live.current.onSay(next.request, next.leftBehind)
        // The chat didn't take it, however late it says so: if they ask again, their words go too.
        if (sent === false) next.refused()
        return sent
      },
      current,
      () => append(SENT_TO_CHAT, 'commentary', next.id), unconfirmed
    )
  }

  // An API-key or Nous-credits call is billed by its length: at the limit set, it says goodbye and ends.
  const limitTimer = useRef(0)
  const startLimit = () => {
    const minutes = isMetered(billing) ? apiLimitMinutes() : 0
    if (!minutes || limitTimer.current) return
    limitTimer.current = window.setTimeout(() => {
      if (ended.current || ending.current) return
      setNote(billing === 'nous' ? t('This call reached its time limit on Nous credits.') : t('This call reached its time limit on the API key.'))
      append(TIME_LIMIT_GOODBYE, 'speakable', null)
      memory.current?.stop()
      ending.current = true
      setPhase('ending')
      mic.current?.getAudioTracks().forEach(track => (track.enabled = false))
      endSoon(END_TIMEOUT_MS)
    }, minutes * 60_000)
  }

  // A model waiting for a final must get a quiet answer even when the final
  // never arrives or belongs to another utterance. Never send work from a timer.
  const earlyTimers = useRef(new Map<string, number>())
  const finishEarly = (id: string) => {
    window.clearTimeout(earlyTimers.current.get(id))
    earlyTimers.current.delete(id)
  }
  const clearEarly = () => { for (const id of earlyTimers.current.keys()) finishEarly(id) }

  // `answers` false: work inside "Call me:", which never answers the chat's question.
  // `whole`: the user's words are all in.
  const delegate = (id: string, text: string, answers = true, reserved?: string, whole = false) => {
    // The call is closing, or the model closes it: neither is a request, whatever the user's words were taken by.
    if (ending.current) return
    if (isEndCall(text)) return leaving.current.modelEnds(id, words.current.open) ? holdEnd(id) : endCall()
    // The goodbye itself, handed over while the call stays for what they asked for in a drop.
    if (leaving.current.stays && asksToEndCall(text)) return holdEnd(id)
    const open = words.current.open.trim()
    // The GA events close the user's turn before a handoff, so its words are all in.
    const unfinished = !whole && !reserved && open && dialect.current !== 'ga'
    if (unfinished && (heldHandoffs.current.length || asksToEndCall(open) || startsAHangUp(open) || asksToEndCall(text))) return holdForWords(id, text)
    // A lookup isn't the work the user asked for.
    if (!isLookupDelegation(text) && !markedPhoneRead(text, phoneRef.current.tools)) claim.current.acted()
    const said = reserved ?? delegatedTurn.current.take(words.current, dialect.current)
    if (dialect.current === 'ga' && said) handedOver.current.took(said)
    if (!said) {
      const number = readChatMarker(text)
      if (number !== null && delegatedTurn.current.takeChat(number)) {
        void finder.current.read(number).then(result => !ended.current && append(delegatedRead(result), 'speakable', id))
        return
      }
      if (!askFirst.current.draft && number === null && delegatedTurn.current.waitForWords(id, text)) {
        earlyTimers.current.set(id, window.setTimeout(() => {
          earlyTimers.current.delete(id)
          delegatedTurn.current.expire(id)
          if (!ended.current && !ending.current && delegations.current.has(id))
            append('[No matching user input. Nothing new sent. Do not repeat the request.]', 'commentary', id)
        }, 5000))
        return
      }
      // A pending consent turn may precede the user's transcript. It may
      // wait, but the model's restatement must never replace the draft.
      if (askFirst.current.draft && (!text.trim() || /^\s*send\s*:/i.test(text))) {
        carryOut(askFirst.current.delegation(id, text, '', '', false))
      } else {
        trace.current?.step('Delegation ignored: no fresh input')
        append('[No new user input. Do not repeat the request.]', 'commentary', id)
      }
      return
    }
    const last = record.current.at(-1)
    delegatedRecord.current = last?.role === 'user' ? last : null
    // The user's spoken answer to what Hermes waits on in the chat.
    // A bare "Answer:" takes the user's own words.
    const reply = delegatedAnswer(text, said, live.current.requests, false)
    if (isApprove(text) || isDeny(text) || answerWords(text) !== null) {
      const answering = reply !== null ? answerQuestion(live.current.requests, reply) : answerApproval(live.current.requests, isApprove(text) ? 'once' : 'deny')
      void answering.then(result => !ended.current && append(result.next_question ?? result.message ?? result.error ?? '', 'speakable', id))
      return
    }
    // Conduit answers these itself, so Hermes never gets what the user said with them: the next request brings it.
    const keepSaid = () => kept.current.keep(said)
    // "Mode: ask first" / "Mode: send directly": asking first for this call.
    const mode = askFirst.current.mode(id, text)
    if (mode) {
      keepSaid()
      setAsking(askFirst.current.on)
      return carryOut(mode)
    }
    // "Call me:": Hermes calls once the call's newest request is done (the job named, or all of them).
    let callMe = callMeMarker(text)
    if (callMe) {
      // "Call me: call me: …" asks once.
      for (let again = callMeMarker(callMe.rest); again; again = callMeMarker(callMe.rest))
        callMe = { scope: callMe.scope.kind === 'newest' ? again.scope : callMe.scope, rest: again.rest }
      const { scope, rest } = callMe
      if (rest) {
        // The work goes first, as this delegation; the call is asked for the request that takes it.
        const since = Date.now()
        delegate(id, rest, false, said)
        void callbacks.current
          ?.request(scope.kind === 'newest' ? { kind: 'next', since } : scope)
          .then(result => !ended.current && append(`[${result.message}]`, 'commentary', id))
        return
      }
      keepSaid()
      void callbacks.current?.request(scope).then(result => !ended.current && append(result.message, 'speakable', id))
      return
    }
    // Finding and reading the user's earlier chats, answered here.
    const lookFor = findChatMarker(text)
    if (lookFor !== null) {
      keepSaid()
      const turn = delegatedTurn.current.generation
      void finder.current.find(lookFor).then(result => {
        if (ended.current) return
        if (result.chats) delegatedTurn.current.foundChats(finder.current.matchCount, turn)
        append(delegatedSearch(result), 'speakable', id)
      })
      return
    }
    const number = readChatMarker(text)
    if (number !== null) {
      keepSaid()
      void finder.current.read(number).then(result => !ended.current && append(delegatedRead(result), 'speakable', id))
      return
    }
    // Words for a running background job.
    const followUp = jobFollowUpMarker(text)
    if (followUp) {
      const addition = /^\s*add\s+to\s+/i.test(text) || directedJobChange(said, followUp.jobId, true)
      if (!directedJobChange(said, followUp.jobId, addition)) {
        trace.current?.step('Job change withheld: no directed request')
        keepSaid()
        append('[No change sent. Ask which job the user wants to change.]', 'commentary', id)
        return
      }
      void jobs.current?.followUp(followUp.jobId, said, addition).then(result => {
        if (result.status === 'error' || result.status === 'not_sent') keepSaid()
        // Taken in: quiet, as the started notes, since GPT-Live acknowledged before delegating (issue 2041).
        if (!ended.current) append(`[${result.message ?? result.error ?? ''}]`, result.status === 'sent' ? 'commentary' : 'speakable', id)
      })
      return
    }
    // "Health: {...}", "Browser: {...}": what the user's phone lets this call read and the browser beside the chat, answered here, never a Hermes job.
    const marked = markedPhoneRead(text, phoneRef.current.tools)
    if (marked) {
      keepSaid()
      const reply = marked.tool.name === CALL_BROWSER ? delegatedBrowserReply : delegatedPhoneReply
      void callToolTyped(profile, 'gpt-live', marked.tool, marked.args, browserRef.current).then(result => !ended.current && append(reply(result), 'commentary', id))
      return
    }
    if (isReadBack(text)) {
      keepSaid()
      const read = readBack(live.current.lastReply)
      if (!read) append(NOTHING_TO_READ, 'speakable', id)
      else {
        append(read.quiet, 'commentary', id)
        append(read.cue, 'speakable', id)
      }
      return
    }
    // Marked nothing answered here: while the chat waits on a question, the user's answer to it. A request
    // held for the user's OK settles first: their yes, or "Send:", is about it, not the question. The work in
    // "Call me:" and work the model sends to the background stay requests.
    const delegation = { text, said, held: !!askFirst.current.draft, answers, background: asksForBackground(text) }
    const unmarked = unmarkedAnswer(delegation, live.current.requests)
    if (unmarked !== null) {
      void answerQuestion(live.current.requests, unmarked, { unmarked: true }).then(result => !ended.current && append(result.next_question ?? result.message ?? result.error ?? '', 'speakable', id))
      return
    }
    // GA delegations carry no text (the request is in the transcript), so the "Approve:" / "Deny:" markers never
    // arrive: the user's own plain yes or no answers the approval Hermes waits on (#2057).
    const approval = unmarkedApproval(delegation, live.current.requests)
    if (approval) {
      void answerApproval(live.current.requests, approval).then(result => !ended.current && append(result.message ?? result.error ?? '', 'speakable', id))
      return
    }
    const request = requestWords(text, said)
    // Work the user wants kept apart from the chat runs as a background job.
    const background = asksForBackground(text) || asksForBackground(said)
    // "Hang", and nothing after it: the start of a hang-up is no request, and not enough to end the call on.
    if (!askFirst.current.draft && startsAHangUp(said)) {
      append(NOTHING_TO_SEND, 'commentary', id)
      return
    }
    // Asking first: a new request waits for the user's OK, and the next delegation carries their answer.
    const step = askFirst.current.delegation(id, text, said, request, background)
    if (step.kind !== 'pass') return carryOut(step)
    if (!request) {
      append(NOTHING_TO_SEND, 'commentary', id)
      return
    }
    askFirst.current.sent()
    go(id, request, background)
  }

  // A request that goes to Hermes now: a background job's result, or the chat's reply, comes on its delegation.
  const go = (id: string, request: string, background: boolean) => {
    const { text, refused, leftBehind } = kept.current.take(request, record.current.filter(turn => turn.role !== 'user' || !asksToEndCall(turn.text)))
    const run = () => {
      trace.current?.step(background ? 'Background job admitted' : 'Chat request queued')
      if (background) {
        void jobs.current?.start(text).then(result => {
          if (ended.current) return
          if (result.status === 'error' && result.delivery !== 'unknown') refused()
          if (result.status === 'started' && result.job_id) {
            jobDelegations.current.set(result.job_id, id)
            append(JOB_STARTED, 'commentary', id)
          } else append(`[${result.error ?? result.message ?? 'The job could not start.'}]`, 'speakable', id)
        })
        return
      }
      queue.current.push({ id, request: text, refused, leftBehind })
      if (active.current || live.current.running) append(WAITING_FOR_CHAT, 'commentary', id)
      pump()
    }
    const send = live.current.sendToCallWorkstream
    if (!send) return run()
    // A workstream's chat: its session takes the request, never a chat turn or job queued behind its question.
    void send(text).then(routed => {
      if (ended.current) return
      if (routed) {
        // Not passed on (busy, unreachable): the user's retry isn't "already sent".
        if (!routed.passedOn) {
          askFirst.current.unsent()
          refused()
        } else if (routed.leftContext) leftBehind()
        else if (routed.leftLines) leftBehind(routed.leftLines)
        append(routed.message, 'speakable', id)
        return
      }
      run()
    })
  }

  const carryOut = (step: DelegatedStep) => {
    if (step.kind === 'reply') append(step.text, step.channel, step.delegationId)
    else if (step.kind === 'send') go(step.delegationId, step.request, step.background)
  }

  // The greeting as Conduit's own turn: gpt-live-1-codex doesn't speak first from its instructions, so it's asked
  // for once the conversation starts, and once more if neither side has spoken 4 seconds later, as on the phone.
  const sendOpening = () => {
    const opening = brief ? briefOpeningTurn(brief) : openingTurn()
    if (opened.current || !opening) return
    opened.current = append(opening, 'speakable', null)
    trace.current?.step(opened.current ? 'Opening asked for as a turn' : 'Opening not sent')
    if (!opened.current) return
    openingTimer.current = window.setTimeout(() => {
      if (ended.current || ending.current || heard.current) return
      trace.current?.step(append(opening, 'speakable', null) ? "Opening asked for again: the model hadn't spoken" : 'Opening not sent again')
    }, OPENING_FALLBACK_MS)
  }

  // The user's finished turn, heard live or said during a reconnect: it's what the next delegation asks for.
  // `open`: what's being said now, kept when the turn that finished came from a reconnect's recording.
  // `at`: where the drop happened, for words Hermes gives back after the new session already heard a turn: they're
  // placed there in the saved turns and in the next request, so the order stays the one the user spoke in.
  const userFinished = (text: string, open = '', at: { turns: number; done: number } | null = null, before: string | null = null) => {
    const was = words.current
    if (at) {
      const said = text.trim()
      const done = words.current.done
      const cut = Math.min(at.done, done.length)
      words.current = { done: [done.slice(0, cut).trimEnd(), said, done.slice(cut).trimStart()].filter(Boolean).join(' '), open }
      if (said) {
        const turn: CallTurn = { role: 'user', text: applyCorrections(said), at: Date.now() / 1000 }
        record.current.splice(Math.min(at.turns, record.current.length), 0, turn)
        if (record.current.at(-1) === turn) lastHeard.current = { turn, raw: said }
      }
    } else {
      words.current = { done: [words.current.done, text].filter(Boolean).join(' '), open }
      keep('user', text)
    }
    if (ending.current) return
    // Ahead of everything the words could answer or ask for.
    if (before !== null ? tailEndsCall(text, before) : asksToEndCall(text)) {
      if (at) {
        if (!leaving.current.goodbyeInDrop()) endCall()
      } else sayGoodbye()
      // What they asked for before it is still to be handed over; the goodbye never is.
      words.current = ending.current ? { done: '', open: '' } : { done: was.done, open: at ? was.open : '' }
      return
    }
    claim.current.heard(text, { answering: live.current.requests.length > 0 })
    // With a request held, these words may be the answer: then they're spent on it.
    const answered = askFirst.current.userFinished(text)
    if (answered) {
      if (!at) memory.current?.recall.skip()
      words.current = { done: '', open: '' }
      claim.current.settled()
      carryOut(answered)
    }
  }

  const handle = (event: ServerEvent) => {
    switch (event.type) {
      case 'started':
        trace.current?.step('Conversation started')
        sessionUp.current = true
        startedOnce.current = true
        if (rejoining.current) {
          // A new session after a drop: told it's back, with what the user said meanwhile, never greeted again.
          rejoining.current = false
          if (!ending.current) setPhase('listening')
          const session = pc.current
          const rejoin = (said: string | null, last: string | null = said) => {
            if (ended.current) return
            // Dropped again while Hermes transcribed: the words go with the next rejoin.
            if (pc.current !== session) {
              leaving.current.dropped()
              return void (said && gap.current.carry(said))
            }
            const goodbye = asksToEndCall(said ?? '')
            // The words said meanwhile are the user's finished turn: a request, a goodbye or an answer, as if heard live.
            if (said) {
              closeLine('user', said)
              userFinished(said, words.current.open, gapAt.current)
              if (!goodbye) leaving.current.came(last, asksToEndCall(last ?? ''))
            } else leaving.current.nothing()
            gapAt.current = null
            // They asked to hang up while it was down: no word that the call is back.
            if (ending.current) return
            const told = append(said && !goodbye ? rejoinNoteWith(gapNote(said)) : REJOIN_NOTE, 'speakable', null)
            if (told && said && !goodbye) leaving.current.gave()
            // The model was cut off over an earlier request, and this session has yet to say anything.
            else if (goodbye) leaving.current.modelSpeaks()
            trace.current?.step(told ? `Reconnected: rejoin note sent${said ? ' with the words said meanwhile' : ''}` : 'Reconnected: rejoin note not sent')
            for (const [text, channelName, delegationId] of held.current.splice(0)) append(text, channelName, delegationId)
          }
          leaving.current.written()
          // Nothing was recorded: the note goes now, without waiting on a transcription.
          if (gap.current.pending) void gap.current.finish().then(said => rejoin(said, gap.current.last))
          else rejoin(null)
          return
        }
        sendOpening()
        setPhase(current => {
          if (current === 'starting') startLimit()
          return current === 'starting' ? 'listening' : current
        })
        return
      case 'speechStarted':
        memory.current?.recall.speechStarted()
        answers.current.input(false)
        delegatedTurn.current.speechStarted()
        return
      case 'input':
        heard.current = true
        if (event.text.trim()) leaving.current.heard(event.text)
        handedOver.current.heard()
        // The delegated turn's late words went with it: shown and saved, never the next request's.
        if (!delegatedTurn.current.input(dialect.current)) {
          words.current.open += event.text
          memory.current?.recall.input(event.text, dialect.current === 'ga')
        }
        addLine('user', event.text)
        return
      case 'output':
        answers.current.outputDelta(event.text)
        heard.current = true
        delegatedTurn.current.output(dialect.current)
        modelTurn.current = true
        leaving.current.modelSpeaks()
        if (!ending.current) setPhase('speaking')
        addLine('assistant', event.text)
        return
      case 'turnDone':
        trace.current?.step(`Turn done: ${event.role}`)
        if (event.role === 'user') {
          answers.current.input(true)
          closeLine('user', event.transcript)
          const final = event.transcript.trim() || words.current.open.trim()
          // A turn can come whole, with no pieces before it.
          if (final) leaving.current.finished(final)
          const retry = delegatedTurn.current.retry(final)
          const before = handedOver.current.finish()
          if (delegatedTurn.current.userDone()) {
            keepDelegated(event.transcript)
            // The handoff took only the start of a goodbye, or the user said one right after it.
            if (before !== null ? tailEndsCall(event.transcript, before) : asksToEndCall(lastHeard.current?.raw ?? '')) {
              sayGoodbye()
              passHeld()
            }
          } else {
            userFinished(final, '', null, before)
            passHeld()
            if (retry && !ending.current && !askFirst.current.draft && words.current.done.trim()) {
              finishEarly(retry.id)
              delegate(retry.id, retry.text)
            }
          }
        } else if (event.role === 'assistant') {
          modelTurn.current = false
          answers.current.finished(event.transcript, Date.now(), playbackAvailable(speaker.current))
          closeLine('assistant', event.transcript)
          keep('assistant', event.transcript)
          claim.current.said(event.transcript)
          askFirst.current.modelFinishedTurn()
          leaving.current.modelFinished()
          if (ending.current) endSoon(END_GRACE_MS)
          else setPhase('listening')
        }
        return
      case 'delegation':
        trace.current?.step('Model delegation received')
        delegations.current.add(event.id)
        leaving.current.handedOver(event.id)
        delegate(event.id, event.text)
        return
      case 'error':
        trace.current?.step(`Server error${event.code ? ` (${event.code})` : ''}`)
        // A late append after a close is expected noise.
        if (event.code === 'context_injection_incomplete') return
        // A reconnect's session refused: the attempts go on, and the last refusal is what the call fails with.
        if (rejoining.current && event.message) lastError.current = t('GPT-Live refused the conversation: {message}', { message: event.message })
        setPhase(current => {
          if (current === 'starting') {
            window.setTimeout(() =>
              fail(
                event.message
                  ? t('GPT-Live refused the conversation: {message}', { message: event.message })
                  : t("GPT-Live didn't start the conversation. Try again.")
              )
            )
          }
          return current
        })
        return
      case 'closed':
        trace.current?.step('Conversation closed by the server')
        if (ending.current) {
          if (!ended.current) finish()
        } else fail(t('GPT-Live ended the conversation.'))
    }
  }

  const received = (text: string) => {
    const event = decode(text)
    if (!event || ended.current) return
    if (event.type === 'delegation' && !delegatedTurn.current.receiveDelegation(event.id)) {
      trace.current?.step('Delegation ignored: replay')
      return
    }
    // Only provider finals, never GA's synthetic display breaks. The separate
    // user clock also keeps the recall transcript out of dispatch and archival.
    const observer = memory.current?.recall
    if (event.type === 'turnDone' && event.role === 'user') observer?.finish(event.transcript, !!askFirst.current.draft || !!live.current.requests.length)
    const observe = (handoff: ServerEvent) => {
      if (handoff.type !== 'delegation') return
      if (askFirst.current.draft || live.current.requests.length || localControl(handoff.text) || markedPhoneRead(handoff.text, phoneRef.current.tools)) observer?.skip()
      else if (dialect.current === 'ga') observer?.delegated()
    }
    // GA closes the assistant turn before emitting the interrupting input.
    if (event.type === 'input') answers.current.input(false)
    if (dialect.current !== 'ga') {
      observe(event)
      return handle(event)
    }
    const passOn = (events: ServerEvent[]) => {
      events.forEach(observe)
      for (const each of events) {
        handle(each)
        if (ended.current) return
      }
    }
    passOn(turns.current.receive(event, delegatedTurn.current.hasDelegatedTail))
    if (ended.current) return
    // The GA events have no turn.done: a quiet moment ends the open turn.
    const endWhenQuiet = () => {
      if (quiet.current) window.clearTimeout(quiet.current)
      quiet.current = null
      if (turns.current.open)
        quiet.current = window.setTimeout(() => {
          quiet.current = null
          passOn(turns.current.close())
          // What the model said over the user's words is a turn of its own.
          if (!ended.current) endWhenQuiet()
        }, turns.current.quietMs)
    }
    // The model talking doesn't put off the end of words a handoff waits for.
    if (event.type === 'input' || !turns.current.holding || !quiet.current) endWhenQuiet()
  }

  // Connect once; hang up on leaving.
  useEffect(() => {
    stopReading()
    // StrictMode mounts twice in a dev build with the same refs: the second run starts the call afresh, and the
    // first run's work still on its way stops at its next check instead of leaving it on Connecting… (desktop#669).
    ended.current = false
    ending.current = false
    // The first run's teardown saved its empty call: the real call saves again when it ends.
    saved.current = false
    startedOnce.current = false
    rejoining.current = false
    let gone = false
    const over = () => gone || ended.current
    const sharing = new CallMemory(host, profile, memoryGrant,
      text => append(text, 'commentary', null),
      () => !over() && !ending.current && sessionUp.current && !rejoining.current && !askFirst.current.draft && !live.current.requests.length && channel.current?.readyState === 'open'
    )
    memory.current = sharing
    let startTimer = 0
    let dropTimer = 0
    let retryTimer = 0
    // The reconnect attempt under way.
    let attempting = 0
    // Read once per call: a reconnect's session gets the same briefing.
    let setup: { seeded: { role: 'user' | 'assistant'; text: string }[]; briefed: (rules: boolean) => string; closing: () => string; phone: PhoneReads } | null = null

    // Closes the session's peer and channel, keeping the microphone for the next one.
    const closePeer = () => {
      sharing.disconnect()
      window.clearTimeout(startTimer)
      // The greeting is once per call: its fallback ended with the first session.
      window.clearTimeout(openingTimer.current)
      window.clearTimeout(dropTimer)
      if (quiet.current) window.clearTimeout(quiet.current)
      quiet.current = null
      if (speaker.current) speaker.current.srcObject = null
      clearEarly()
      clearHeld()
      modelTurn.current = false
      answers.current.reconnect()
      turns.current = new TurnAssembler(mayGoOnToHangUp)
      handedOver.current = new HandedOverWords()
      delegatedTurn.current.reset()
      delegatedRecord.current = null
      releaseNous()
      channel.current?.close()
      pc.current?.close()
      channel.current = null
      pc.current = null
    }

    // The connection was lost (issue 3874): GPT-Live takes no new offer on an answered call, so a new session
    // opens for the same call, given the conversation so far, as the phone's does. One that never started fails.
    const dropped = () => {
      if (over()) return
      if (!startedOnce.current) return fail(t('The GPT-Live connection was lost.'))
      if (ending.current) return finish()
      // A reconnect's own session whose connection failed before it started is one more failed attempt.
      if (rejoining.current && !sessionUp.current) return retry(attempting, t('The GPT-Live connection was lost.'))
      closePeer()
      leaving.current.pause()
      // The microphone stays open: what's said until the call is back is kept, and a cue says it dropped.
      if (gap.current.begin(mic.current)) {
        playDropCue()
        // Spoken order: the words that follow belong before anything the reconnected session hears.
        gapAt.current ??= { turns: record.current.length, done: words.current.done.length }
      }
      reconnect(0)
    }

    const reconnect = (attempt: number) => {
      attempting = attempt
      rejoining.current = true
      if (!attempt) lastError.current = null
      delegations.current.clear()
      setPhase('reconnecting')
      trace.current?.step(attempt ? `Reconnect attempt ${attempt + 1}` : 'Reconnecting as a new GPT-Live session')
      // The first new session goes at once; retries wait 1, 2 and 4 seconds.
      retryTimer = window.setTimeout(() => {
        if (over()) return
        void openSession(attempt).catch(e => {
          const message = e instanceof Error ? e.message : String(e)
          // A host that answered no (the wrong billing, a refusal) says the same next time: the call fails now.
          if (e instanceof SessionRefused || (e instanceof GatewayError && refusedCode(e.code))) {
            trace.current?.step('Reconnect refused')
            return over() || fail(message)
          }
          retry(attempt, message)
        })
      }, attempt ? reconnectDelayMs(attempt - 1) : 0)
    }

    const retry = (attempt: number, message: string) => {
      if (over()) return
      closePeer()
      if (attempt < RECONNECT_ATTEMPTS) reconnect(attempt + 1)
      else {
        trace.current?.step('Reconnect gave up')
        fail(lastError.current ?? message)
      }
    }

    // One session of the call: `attempt` is a reconnect's (null for the call's first).
    const openSession = async (attempt: number | null) => {
      const stream = mic.current
      if (!stream) return
      sessionUp.current = false
      const peer = new RTCPeerConnection()
      pc.current = peer
      // The start watchdog: fails the session at `deadline` unless session.started comes first (issue 4487).
      let connected = false
      let extended = false
      let deadline = 0
      const armStart = (at: number) => {
        deadline = at
        window.clearTimeout(startTimer)
        startTimer = window.setTimeout(() => {
          if (over() || pc.current !== peer || sessionUp.current) return
          const next = startDeadlinePassed(connected, extended)
          if (next === 'wait longer') {
            extended = true
            trace.current?.step('WebRTC still connecting, waiting longer')
            return armStart(Date.now() + START_TIMEOUT_MS)
          }
          trace.current?.step(next === 'not started' ? 'No session.started in time' : 'No WebRTC connection in time')
          if (attempt !== null) retry(attempt, notStartedMessage(voice, billing))
          else fail(notStartedMessage(voice, billing))
        }, Math.max(0, at - Date.now()))
      }
      stream.getAudioTracks().forEach(track => peer.addTrack(track, stream))
      peer.ontrack = event => {
        if (over() || pc.current !== peer) return
        const audio = speaker.current ?? new Audio()
        speaker.current = audio
        audio.autoplay = true
        audio.srcObject = event.streams[0] ?? new MediaStream([event.track])
        void audio.play().catch(() => {
          if (!over() && pc.current === peer) trace.current?.step('Speaker playback failed')
        })
      }
      peer.onconnectionstatechange = () => {
        if (pc.current !== peer) return
        trace.current?.step(`Connection ${peer.connectionState}`)
        window.clearTimeout(dropTimer)
        if (peer.connectionState === 'connected' && !connected) {
          connected = true
          // A connection that came up late still gets its time to start. It can only connect once the answer is
          // applied, when the watchdog is armed, so `deadline` is set: the check is belt and braces.
          if (deadline && !sessionUp.current) armStart(startDeadlineAfterConnect(deadline, Date.now()))
        }
        if (peer.connectionState === 'failed') dropped()
        // WebRTC's temporary state: a blip comes back by itself, a changed network never does.
        else if (peer.connectionState === 'disconnected') dropTimer = window.setTimeout(() => pc.current === peer && dropped(), RECONNECT_GRACE_MS)
      }
      const dc = peer.createDataChannel(DATA_CHANNEL)
      channel.current = dc
      dc.onmessage = event => pc.current === peer && typeof event.data === 'string' && received(event.data)
      dc.addEventListener('open', () => trace.current?.step('Data channel open'), { once: true })
      await peer.setLocalDescription(await peer.createOffer())
      // The whole offer, candidates included: the host sends it on in one request.
      await new Promise<void>(resolve => {
        if (peer.iceGatheringState === 'complete') return resolve()
        const done = () => peer.iceGatheringState === 'complete' && resolve()
        peer.addEventListener('icegatheringstatechange', done)
        window.setTimeout(resolve, 3000)
      })
      if (over() || pc.current !== peer) return
      if (!setup) {
        // A resumed call is seeded with the saved call's turns, a fresh one with the chat's.
        const seeded =
          resumed.current?.turns ??
          (seed ?? items).flatMap((item): { role: 'user' | 'assistant'; text: string }[] =>
            item.kind === 'user' || item.kind === 'assistant' ? [{ role: item.kind, text: item.text }] : []
          )
        // The persona and memory only when switched on; a host without them starts the call without.
        // Where the user is and their phone's state, when their phone lets GPT-Live read it, and the phone's read
        // tools, which GPT-Live reaches with a marked delegation answered here.
        const [persona, phoneOnly, browser] = await Promise.all([
          sendsPersona() ? gateway.http('GET', withProfile(PERSONALITY_PATH, profile)).then(personaText, () => '') : '',
          loadPhoneReads(profile, 'gpt-live'),
          loadCallBrowser(),
          sharing.configure(true)
        ])
        const asked = (await askedQuestionsForCall(profile)) + (brief ? briefBlock(brief, true) : '')
        if (over()) return
        // The browser beside the chat is one more marker, taught and answered where the phone's are.
        const phone = withCallBrowser(phoneOnly, browser)
        browserRef.current = browser
        // The phone's read rules only where a delegation carries its text: GA's carries none (the request is in the
        // transcript), so a marker could never match there and the model would be taught a read it can't make.
        const briefed = (rules: boolean) =>
          briefing(language(), persona, sharing.snapshot(), asked, undefined, undefined, phone.context, rules ? gptLivePhoneRules(phone.tools) + gptLiveBrowserBlock(browser) : '')
        // After the persona, phone context and memory: safe without memory.
        const closing = () => briefingClosing(language(), asked)
        setup = { seeded, briefed, closing, phone }
      } else void sharing.configure(false)
      const { briefed, closing, phone } = setup
      const briefedText = briefed(teachesPhoneReads(billing))
      const includesMemory = !!sharing.snapshot()
      phoneRef.current = phone
      // A reconnect's session gets the call so far after the turns it was seeded with.
      const said = attempt === null ? setup.seeded : [...setup.seeded, ...record.current.map(turn => ({ role: turn.role, text: turn.text }))]
      const seeded = history(said)
      const body: Record<string, unknown> = { sdp: peer.localDescription?.sdp ?? '', billing, briefing: briefedText }
      if (seeded.length) body.history = seeded
      if (voice) body.voice = voice
      if (billing === 'nous') body.start_id = nousStart.current = crypto.randomUUID()
      trace.current?.step(`Session requested (${String(billing)}, ${peer.iceGatheringState} ICE, ${seeded.length} history items)`)
      // Credentials and retries can hold the offer in main. Don't give it
      // private text until the actual send, and rebuild after a withdrawal.
      const offer = () => {
        if (over() || pc.current !== peer) return null
        return sharing.snapshot() ? body : { ...body, briefing: briefed(teachesPhoneReads(billing)) }
      }
      const response = await gateway.http('POST', withProfile(SESSION_PATH, profile), includesMemory ? offer : body, SESSION_TIMEOUT_MS, undefined, host || undefined)
      let answer: ReturnType<typeof sessionAnswer>
      try {
        answer = sessionAnswer(response, billing)
      } catch (e) {
        throw new SessionRefused(e instanceof Error ? e.message : String(e))
      }
      trace.current?.step(
        `Session answered (${answer.dialect} events, briefing ${answer.briefingApplied ? (answer.briefingRest ? `applied in part, ${Array.from(answer.briefingRest).length} characters after start` : 'applied') : 'sent after start'})`
      )
      if (over() || pc.current !== peer) return
      dialect.current = answer.dialect
      // What Conduit sends shows the read rules as this host's next call would get them (desktop#363).
      rememberGptLiveDialect(dashboardHost(), billing, answer.dialect)
      if (!teachesPhoneReads(billing, answer.dialect)) phoneRef.current = { ...phone, tools: [] }
      setNote(voiceNote(voice, answer.voice))
      await peer.setRemoteDescription({ type: 'answer', sdp: answer.sdp })
      // Given with the session where the host takes it; otherwise once it starts.
      // Or only what the session couldn't take (issues 4342, 4445).
      // With the profile's voice instructions the session didn't take (hermes-conduit issue 4846).
      if (!answer.briefingApplied || answer.briefingRest) {
        const sendBriefing = () => {
          if (pc.current !== peer || over()) return
          // The offer or the channel opening can outlive consent.
          const rebuild = includesMemory && !sharing.snapshot()
          const phoneRules = teachesPhoneReads(billing, answer.dialect)
          let late: string
          if (rebuild && answer.briefingRest) {
            // Prove the remainder against today's memory-free inputs, never
            // against the old offer. The notifier normally seeds Language
            // with the prefix and trims the body left for us (_split_to_fit).
            // Other hosts may leave Language at the end of the remainder.
            // Outer whitespace either host adds or trims doesn't matter.
            const rebuilt = briefed(teachesPhoneReads(billing)).trimEnd()
            const languageAt = rebuilt.lastIndexOf('\nLanguage: ')
            const rest = answer.briefingRest.trim()
            const safe = rest !== '' && (rebuilt.endsWith(rest) ||
              (languageAt > 0 && rebuilt.slice(0, languageAt).trimEnd().endsWith(rest)))
            late = withVoiceInstructions(safe ? rest : closing(), answer.voiceInstructions)
          } else if (!rebuild && answer.briefingRest) {
            late = answer.briefingRest
          } else {
            late = withVoiceInstructions(!rebuild && phoneRules ? briefedText : briefed(phoneRules), answer.voiceInstructions)
          }
          append(late, 'instructions', null)
        }
        if (dc.readyState === 'open') sendBriefing()
        else dc.addEventListener('open', sendBriefing, { once: true })
      }
      armStart(Date.now() + START_TIMEOUT_MS)
    }

    const connect = async () => {
      trace.current = startCallTrace('GPT-Live')
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
        if (over()) return stream.getTracks().forEach(track => track.stop())
        trace.current.step(micStep(stream))
        mic.current = stream
        setMicStream(stream)
        await openSession(null)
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
      window.clearTimeout(dropTimer)
      window.clearTimeout(retryTimer)
      window.clearTimeout(limitTimer.current)
      window.clearTimeout(openingTimer.current)
      gone = true
      ended.current = true
      teardown()
      // Still waiting for the chat: they go once it's free.
      if (queue.current.length) onLeft?.(queue.current.splice(0).map(entry => entry.request))
    }
  }, [])

  // A request's reply: told on its delegation once its turn ends, then the next request goes.
  useEffect(() => {
    if (ended.current) return
    const current = active.current
    if (!current) {
      // A turn started outside this call can leave a request queued without an active delegation: it goes once
      // that turn's end is counted, or shortly after if the chat never counts it.
      if (running) {
        uncounted.current = turnsDone
        return
      }
      if (uncounted.current !== null && turnsDone !== uncounted.current) uncounted.current = null
      pump()
      if (uncounted.current === null) return
      const timer = window.setTimeout(() => {
        uncounted.current = null
        pump()
      }, UNCOUNTED_TURN_MS)
      return () => window.clearTimeout(timer)
    }
    if (running) {
      current.started = true
      return
    }
    // The side chat was decided in this commit while its id is still to come: its own count is the request's to keep.
    // No early return: the count now matches the baseline, so the check below leaves the request waiting.
    rebaseRequestCount(current, turnsDone)
    if (turnsDone !== current.from) {
      active.current = null
      chatRequest.current = null
      syncWork()
      answers.current.add(turnPrompt(lastReply, lastFailure), lastReply?.trim() || lastFailure?.trim() || 'no written reply', current.id)
      pump()
      return
    }
    // Never started (the chat refused it): let it go, so the call isn't stuck.
  }, [running, turnsDone, lastReply, lastFailure])

  const toggleMute = () => {
    const next = !muted
    setMuted(next)
    gap.current.setMuted(next)
    mic.current?.getAudioTracks().forEach(track => (track.enabled = !next && !ending.current))
  }

  // What Hermes waits on in the chat, told to the model: it asks the user and answers only with their words.
  useEffect(() => {
    for (const request of requests) {
      if (told.current.has(request.id)) continue
      const update = requestUpdate(request, requests)
      if (update && append(update, 'speakable', null)) told.current.add(request.id)
    }
  }, [requests])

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
          : phase === 'ending'
            ? t('Speaking')
            : t('Interrupted')
  const badge = billingBadge(billing)

  // A picture on the call's chat: GPT-Live sees none, so it hears that Hermes has it.
  useEffect(() => {
    if (pictureNote && !ended.current) append(pictureNoteText(pictureNote, false), 'commentary', null)
  }, [pictureNote?.id])

  return (
    <>
      <CallCards cards={[]} jobs={jobList} />
      <div
        className={`voice-call live phase-${phase === 'starting' || phase === 'reconnecting' ? 'starting' : phase === 'failed' ? 'failed' : phase === 'speaking' ? 'speaking' : 'listening'}`}
        role="region"
        aria-label={t('Voice call')}
      >
        <div className="voice-call-status">
          <MicLevelBars stream={micStream} phase={phase} muted={muted} />
          <div className="voice-call-words">
            <strong>{status}</strong>
            {problem ? (
              <span className="voice-call-problem">{problem}</span>
            ) : (
              <span className="meta">{note ? `${t('GPT-Live')} · ${badge} · ${note}` : `${t('GPT-Live')} · ${badge}`}</span>
            )}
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
              append(switchedNote(on, dropped), 'commentary', null)
            }}
          />
          {phase === 'failed' ? (
            <button className="secondary" onClick={onClassic}>
              {t('Classic voice')}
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
