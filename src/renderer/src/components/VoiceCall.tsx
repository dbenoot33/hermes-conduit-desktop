import { useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { t } from '@shared/i18n'
import { useRecorder } from '../state/useRecorder'
import { stopReading } from '../state/readAloud'
import { blobToBase64, heardWords, speak, spokenText, transcribe } from '../state/voice'
import { SummaryHost } from '../state/useStepSummaries'
import { MAX_TURN_S, callStep, type CallPhase } from '../state/call'
import { CallLevelBars } from './CallLevelBars'
import { speechOutput } from '../state/speechOutput'
import { talksOver } from '../state/speakerGate'
import { speakHere } from '../state/speechServerSpeech'
import { hermesSpeech } from '../state/hermesSpeechStream'
import { ReplySpeech, replyParts } from '../state/replySpeech'
import { afterReply, continuousConversation, isClassicEndCommand, pushToTalk, turnPauseMs } from '../state/classicVoice'
import { spokenBrief, type CallBrief } from '../state/callBrief'
import { SelfStartedTurns } from '../state/selfStartedTurns'
import type { TranscriptItem, TurnEnd } from '../state/transcript'
import { Icon } from './icons'

/** A chat whose turns the call follows. */
export interface CallTurns {
  items: readonly TranscriptItem[]
  running: boolean
  /** Counts its finished turns. */
  turnsDone: number
  turnEnd?: TurnEnd
  /** Its history is still opening. */
  loading?: boolean
}

interface Props {
  profile?: string
  /** Sends what was said as the chat's next message. */
  /** Sends the words to the chat; a Classic call's workstream send answers with a line to say instead of a chat reply. */
  onSay: (text: string) => void | string | null | Promise<void | string | null>
  /** A reply is running in the chat. */
  running: boolean
  /** Counts the chat's finished turns: the next one after a send is the answer to speak. */
  turnsDone: number
  /** The chat's newest reply, spoken when its turn ends. */
  lastReply: string | null
  /** The call's chat: a turn there nobody asked for is said at the next quiet moment. */
  home?: CallTurns
  /** The side chat of it the call talks in instead, if any: its own such turns are said too. */
  side?: CallTurns
  /** The turn's error notice even when it left partial text: shown on the call, since a side chat's isn't drawn. */
  lastFailure?: string | null
  /** Stops the running reply. */
  onStop: () => void
  onEnd: () => void
  /** The mode menu under the call's status, which moves the call to another mode. */
  modeMenu?: ReactNode
  /** Show a picture: the button on the call's row, and the waiting picture's chip. */
  pictureControls?: ReactNode
  /** Why Hermes called, for a call answered from its ring: said before the call listens (issue 2040). */
  brief?: CallBrief | null
}

/** Self-started replies kept for a quiet moment, as the phone keeps them (maximumPendingChatContext). */
const MAX_WAITING_REPLIES = 3

/**
 * Calls `onEnd` as each turn Hermes started itself in `chat` ends, with its reply (null when it was stopped, failed or
 * said nothing) and the chat's count of finished turns. Keep it above any effect that takes a turn's end for the
 * answer to a request: effects run in order. Answers which message the running turn is for (SelfStartedTurns.asker).
 */
function useSelfStartedTurns(chat: CallTurns | undefined, onEnd: (reply: string | null, count: number) => void): () => string | null {
  const turns = useRef<SelfStartedTurns | null>(null)
  const counted = useRef(0)
  /** A turn's end shows before it's counted: until then its rows aren't idle ones. */
  const open = useRef(false)
  useEffect(() => {
    if (!chat || chat.loading) {
      turns.current = null
      return
    }
    if (!turns.current) {
      turns.current = new SelfStartedTurns(chat.items, chat.running)
      counted.current = chat.turnsDone
      open.current = chat.running
      return
    }
    if (counted.current !== chat.turnsDone) {
      counted.current = chat.turnsDone
      open.current = chat.running
      const ended = turns.current.end(chat.items, chat.turnEnd)
      if (ended.self) onEnd(ended.reply, chat.turnsDone)
      return
    }
    if (chat.running) open.current = true
    else if (!open.current) turns.current.idle(chat.items)
  }, [chat?.items, chat?.running, chat?.turnsDone, chat?.loading])
  return () => (chat && turns.current ? turns.current.asker(chat.items) : null)
}

/**
 * A Classic voice call in the open chat, as the phone's Classic mode: it
 * listens until you stop talking, sends what Hermes heard as your message,
 * and speaks the reply with Hermes' voice as it's written, then listens again. Every turn is
 * the chat's own, typed or spoken. With push to talk on, a turn is the
 * microphone button held down; with Continuous Conversation off, the call
 * waits after each reply for you to start the next turn (classicVoice.ts).
 */
export function VoiceCall({ profile, onSay, running, turnsDone, lastReply, home, side, lastFailure, onStop, onEnd, modeMenu, pictureControls, brief = null }: Props) {
  const recorder = useRecorder()
  const host = useContext(SummaryHost)
  const [phase, setPhase] = useState<CallPhase>('starting')
  const [muted, setMuted] = useState(false)
  const mutedNow = useRef(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [heard, setHeard] = useState('')
  // A sent turn that never started (Hermes dropped it): after a while, Listen goes on without it.
  const [stalled, setStalled] = useState(false)
  const speechGeneration = useRef(0)
  const audio = useRef<HTMLAudioElement | null>(null)
  /** Stops this computer's voice while it speaks a reply. */
  const stopComputer = useRef<(() => void) | null>(null)
  /** The reply Hermes speaks as it's written, and the message it answers. */
  const live = useRef<{ speech: ReplySpeech; asker: string } | null>(null)
  /** The finished reply, for a Hermes that couldn't stream it. */
  const whole = useRef<() => void>(() => undefined)
  /** Interrupt stopped a turn still running: its end answers nothing said since. */
  const abandoned = useRef(false)
  const ended = useRef(false)
  // All finish paths (mic opening after release, release itself and the
  // length cap) must claim the same recording before awaiting stop().
  const capture = useRef<{ claimed: boolean } | null>(null)
  const waitingFrom = useRef<number | null>(null)
  const voice = useRef({ heard: false, loudAt: 0, quietSince: 0 })
  // Read as the call starts: a change in Settings applies to the next call.
  const [holdToTalk] = useState(pushToTalk)
  const [pauseMs] = useState(turnPauseMs)
  const [continuous] = useState(continuousConversation)
  /** "Talk over it on the speaker": the microphone waits for you while a reply plays. Holding to talk stops replies its own way. */
  const [talkOver] = useState(() => talksOver() && !pushToTalk())
  /** The microphone waits for a voice over the reply. */
  const waiting = useRef(false)
  /** This computer's own voice speaks: the app can't cancel its echo, so the microphone stays off. */
  const [ownVoice, setOwnVoice] = useState(false)
  /** The microphone button is held down (push to talk). */
  const holding = useRef(false)
  /** Why Hermes called is still to be said, before the reply that was running as the call opened. */
  const briefOwed = useRef(false)
  /** Replies of turns Hermes started itself, waiting for a quiet moment. */
  const waitingReplies = useRef<string[]>([])
  const [repliesQueued, setRepliesQueued] = useState(0)
  /** The chat's count of finished turns as one of those ended: it never answers the call's request. */
  const selfStarted = useRef<number | null>(null)
  const sayWaitingNow = useRef<() => void>(() => undefined)

  const stopWaiting = () => {
    if (!waiting.current) return
    waiting.current = false
    recorder.cancel()
  }

  const wordsAsHeard = (turn: { claimed: boolean }) => ({ host, profile, onPartial: (words: string) => {
    if (capture.current === turn && !turn.claimed) setHeard(words)
  } })

  const listen = async () => {
    if (ended.current || (capture.current && !capture.current.claimed)) return
    stopWaiting()
    const turn = { claimed: false }
    capture.current = turn
    voice.current = { heard: false, loudAt: 0, quietSince: performance.now() }
    setPhase('listening')
    // Each turn streams to Hermes as it's said, its words shown as they come; the recording goes up when they don't.
    const opened = await recorder.start({ live: wordsAsHeard(turn) })
    if (capture.current !== turn || turn.claimed) return
    if (!opened) {
      capture.current = null
      return setPhase('failed')
    }
    // Let go before the microphone opened: that's the whole turn.
    if (holdToTalk && !holding.current && !ended.current) void finishTurn()
  }

  /** After a reply, or a turn that heard nothing: listen again, or wait for you. */
  const next = () => {
    if (ended.current) return
    const step = afterReply({ muted: mutedNow.current, pushToTalk: holdToTalk, continuous })
    if (step === 'listen') void listen()
    else setPhase(step)
  }

  // Start listening, and let go of everything on hang-up.
  useEffect(() => {
    // Set again on every mount: StrictMode mounts twice with the same ref.
    ended.current = false
    stopReading()
    // Classic can't start while a reply runs: it waits for the reply, then listens.
    if (running) {
      waitingFrom.current = turnsDone
      setPhase('thinking')
      // Why Hermes called goes first once the reply running now ends (its run writing its report, say).
      briefOwed.current = !!brief
    } else if (brief) sayLine(spokenBrief(brief))
    else if (holdToTalk) setPhase('ready')
    else void listen()
    return () => {
      ended.current = true
      capture.current = null
      recorder.cancel()
      stopSpeech()
    }
  }, [])

  useEffect(() => {
    if (recorder.error === 'denied')
      setProblem(t("CollaborativeIA can't use the microphone. Allow it for CollaborativeIA in your computer's privacy settings, then try again."))
    else if (recorder.error === 'missing') setProblem(t('No microphone found.'))
    else if (recorder.error) setProblem(recorder.error)
  }, [recorder.error])

  // While listening: the end of what was said is a pause after speech. Heard each frame from the
  // microphone, with the level bars reading it each frame, not drawn again through React (desktop#545).
  const micLevel = useRef(0)
  const elapsedNow = useRef(0)
  elapsedNow.current = recorder.elapsed
  const finishNow = useRef(finishTurn)
  finishNow.current = finishTurn
  useEffect(() => {
    if (phase !== 'listening' || !recorder.recording) return
    const turn = capture.current
    if (!turn) return
    const unsubscribe = recorder.onLevel(level => {
      if (capture.current !== turn || turn.claimed) return
      micLevel.current = level
      const step = callStep(voice.current, level, performance.now(), elapsedNow.current, pauseMs)
      voice.current = step.state
      // Held down, a pause never ends the turn; letting go does (or the longest turn).
      if (step.done && (!holdToTalk || elapsedNow.current >= MAX_TURN_S)) {
        void finishNow.current()
      } else if (waitingReplies.current.length) sayWaitingNow.current()
    })
    return () => {
      unsubscribe()
      micLevel.current = 0
    }
  }, [phase, recorder.recording, recorder.onLevel])

  // Talking over a reply stops it, as Interrupt does, and what was said is the next turn, first words included.
  const talkedOver = (forget: () => void) => {
    if (!waiting.current || ended.current || mutedNow.current) return
    // Between a reply's sentences, or over words on the way to more work, there's no answer to stop.
    if (phase !== 'speaking' || live.current?.speech.onTheWay) return forget()
    waiting.current = false
    cutSpeech()
    const turn = { claimed: false }
    capture.current = turn
    const at = performance.now()
    voice.current = { heard: true, loudAt: at, quietSince: 0 }
    if (!recorder.take(wordsAsHeard(turn))) {
      capture.current = null
      void listen()
      return
    }
    setPhase('listening')
  }
  const talkedOverNow = useRef(talkedOver)
  talkedOverNow.current = talkedOver
  // Through the pauses between a streamed reply's sentences too, so the microphone isn't opened again for each.
  const waits = talkOver && !muted && !ownVoice && (phase === 'speaking' || (phase === 'thinking' && !!live.current))
  useEffect(() => {
    if (!waits || ended.current) return
    waiting.current = true
    void recorder.start({ onVoice: forget => talkedOverNow.current(forget) })
    return stopWaiting
  }, [waits])

  async function finishTurn() {
    const turn = capture.current
    if (!turn || turn.claimed || ended.current) return
    turn.claimed = true
    const capped = elapsedNow.current >= MAX_TURN_S
    setPhase('hearing')
    const recording = await recorder.stop()
    if (capture.current !== turn) return
    if (!recording) return next()
    try {
      // A vocabulary correction alone must never authorize a hang-up.
      let askedToEnd = false
      const checkFinal = (raw: string) => { askedToEnd = isClassicEndCommand(raw) }
      const words = await heardWords(recording.live, async () =>
        transcribe(await blobToBase64(recording.blob), recording.mime, profile, undefined, checkFinal), checkFinal)
      if (capture.current !== turn) return
      if (!capped && recording.duration < MAX_TURN_S && askedToEnd && isClassicEndCommand(words)) {
        endCall()
        return
      }
      // Quiet audio, or Hermes heard nothing: listen again, or wait (push to talk, Continuous Conversation off).
      if (!words) return next()
      setHeard(words)
      setProblem(null)
      const from = turnsDone
      const outcome = onSay(words)
      if (outcome && typeof (outcome as Promise<string | null | void>).then === 'function') {
        // A workstream's send may wait on the plugin: thinking shows its Stop controls; no chat reply is awaited
        // until the promise says the send took the ordinary chat path.
        waitingFrom.current = null
        setPhase('thinking')
        void (outcome as Promise<string | null | void>)
          .then(line => {
            if (capture.current !== turn) return
            if (typeof line === 'string' && line) {
              sayLine(line)
              return
            }
            waitingFrom.current = from
            setPhase('thinking')
          })
          .catch(e => {
            if (capture.current !== turn) return
            setProblem(e instanceof Error ? e.message : String(e))
            setPhase('failed')
          })
        return
      }
      if (typeof outcome === 'string' && outcome) {
        sayLine(outcome)
        return
      }
      waitingFrom.current = from
      setPhase('thinking')
    } catch (e) {
      if (capture.current !== turn) return
      setProblem(t("Hermes couldn't transcribe that: {error}", { error: e instanceof Error ? e.message : String(e) }))
      setPhase('failed')
    }
  }

  function stopSpeech() {
    speechGeneration.current++
    audio.current?.pause()
    audio.current = null
    const stop = stopComputer.current
    stopComputer.current = null
    stop?.()
    live.current?.speech.stop()
    live.current = null
  }

  /** Says `words` with the call's voice (a reply, or why Hermes called), then listens again or waits. */
  function sayLine(words: string) {
    stopSpeech()
    const generation = speechGeneration.current
    const stale = () => ended.current || generation !== speechGeneration.current
    setPhase('speaking')
    const output = speechOutput(profile)
    setOwnVoice(output === 'computer')
    if (output !== 'hermes') {
      // A speech server that fails hands its words to this computer's voice.
      const spoken = speakHere(words, output, profile, () => {
        if (!stale()) setOwnVoice(true)
      })
      stopComputer.current = spoken.stop
      spoken.done
        .catch(e => {
          if (stale()) return
          const error = e instanceof Error ? e.message : String(e)
          setProblem(output === 'server' ? t("Your speech server couldn't read this aloud: {error}", { error }) : t("This computer couldn't read this aloud: {error}", { error }))
        })
        .finally(() => {
          // Interrupted, held to talk, hung up or replaced by a newer line: whatever stopped it already
          // moved on, and a newer line's stop stays in stopComputer.
          if (stale()) return
          stopComputer.current = null
          next()
        })
      return
    }
    speak(words, profile)
      .then(url => {
        if (stale()) return
        const player = new Audio(url)
        audio.current = player
        player.onended = () => {
          if (stale()) return
          audio.current = null
          next()
        }
        return player.play()
      })
      .catch(e => {
        if (stale()) return
        setProblem(t("Hermes couldn't read this aloud: {error}", { error: e instanceof Error ? e.message : String(e) }))
        next()
      })
  }

  /** Has Hermes speak the running reply as its words come (hermes-conduit-desktop issue 2527). */
  function speakLive(asker: string) {
    setOwnVoice(false)
    const mine = (then: () => void) => () => {
      if (!ended.current && live.current?.speech === speech) then()
    }
    const speech = new ReplySpeech({
      open: onSpeaking => hermesSpeech({ profile, onSpeaking }),
      speaking: mine(() => setPhase('speaking')),
      waiting: mine(() => setPhase('thinking')),
      failed: error => mine(() => setProblem(t("Hermes couldn't read this aloud: {error}", { error })))(),
      finished: mine(() => {
        live.current = null
        next()
      }),
      unstreamed: mine(() => {
        live.current = null
        whole.current()
      })
    })
    live.current = { speech, asker }
  }

  const keepReply = (reply: string) => {
    waitingReplies.current = [...waitingReplies.current, reply].slice(-MAX_WAITING_REPLIES)
    setRepliesQueued(n => n + 1)
  }
  const homeAsker = useSelfStartedTurns(home, (reply, count) => {
    if (!side) selfStarted.current = count
    if (reply) keepReply(reply)
  })
  const sideAsker = useSelfStartedTurns(side, (reply, count) => {
    selfStarted.current = count
    if (reply) keepReply(reply)
  })

  // A turn Hermes started itself (a background agent finished) is said once nobody talks: never over the user, whose
  // words go first, nor over another reply (hermes-conduit issue 5271). Any sound counts as talking until it has
  // passed, since speech is only told from a noise after a moment.
  const sayWaiting = () => {
    const quiet = phase === 'listening' ? !voice.current.heard && !voice.current.loudAt && !capture.current?.claimed : phase === 'ready'
    if (!quiet || holding.current || ended.current) return
    let words = ''
    while (!words && waitingReplies.current.length) words = spokenText(waitingReplies.current.shift()!)
    if (!words) return
    capture.current = null
    recorder.cancel()
    sayLine(words)
  }
  sayWaitingNow.current = sayWaiting
  useEffect(sayWaiting, [phase, repliesQueued])

  // The chat that answers, which Hermes' voice speaks from while the reply is written.
  const chat = side ?? home
  useEffect(() => {
    if (ended.current || !chat || !running || waitingFrom.current === null || turnsDone !== waitingFrom.current) return
    if (!live.current) {
      if (phase !== 'thinking' || briefOwed.current || abandoned.current || speechOutput(profile) !== 'hermes') return
      const asker = side ? sideAsker() : homeAsker()
      if (asker === null || !replyParts(chat.items, asker).length) return
      speakLive(asker)
    }
    live.current!.speech.feed(replyParts(chat.items, live.current!.asker))
  }, [chat?.items, running, turnsDone, phase])

  // A turn Interrupt stopped has ended: the words said since are answered by a later one.
  useEffect(() => {
    if (!abandoned.current) return
    abandoned.current = false
    selfStarted.current = turnsDone
  }, [turnsDone])

  // The reply's turn ended: speak it (what's left of it, when it was spoken as it came), then listen.
  useEffect(() => {
    if ((phase !== 'thinking' && !live.current) || waitingFrom.current === null || turnsDone === waitingFrom.current || running) return
    // That turn was Hermes' own, its reply (if any) said later: the request's is still to come.
    if (selfStarted.current === turnsDone) {
      waitingFrom.current = turnsDone
      return
    }
    waitingFrom.current = null
    if (chat?.turnEnd === 'cut') {
      // Keep partial text out of both the stream and the whole recording.
      // An incoming call may still owe its own opening, separate from the reply.
      stopSpeech()
      return sayReply(null, lastFailure)
    }
    whole.current = () => sayReply(lastReply, lastFailure)
    const now = live.current
    if (now) {
      now.speech.feed(replyParts(chat?.items ?? [], now.asker), true)
      if (live.current === now) setPhase('speaking')
      return
    }
    whole.current()
  }, [turnsDone, running, phase])

  /** Says a finished reply in one go, why Hermes called first when that's still owed. */
  function sayReply(lastReply: string | null, lastFailure: string | null | undefined) {
    const owed = briefOwed.current && brief ? spokenBrief(brief) : ''
    briefOwed.current = false
    const reply = spokenText(lastReply ?? '')
    const words = owed && reply ? `${owed}\n\n${reply}` : owed || reply
    // The request failed (Hermes refused it, or the provider erred): say why on the call, then listen.
    if (!reply && lastFailure?.trim()) setProblem(lastFailure.trim())
    if (!words) return next()
    sayLine(words)
  }

  useEffect(() => {
    setStalled(false)
    if (phase !== 'thinking' || running) return
    const timer = window.setTimeout(() => setStalled(true), 8000)
    return () => window.clearTimeout(timer)
  }, [phase, running])

  /** Stops what's being said, and the turn still writing it; false when only words on the way to more work were, and that goes on. */
  const cutSpeech = (): boolean => {
    if (live.current && running) {
      if (live.current.speech.onTheWay) {
        live.current.speech.skip()
        return false
      }
      abandoned.current = true
      waitingFrom.current = null
      onStop()
    }
    stopSpeech()
    return true
  }

  const interrupt = () => {
    if (phase === 'speaking') {
      if (!cutSpeech()) return
      // Interrupting means you want to talk: listen now, unless muted or holding to talk.
      if (mutedNow.current) setPhase('muted')
      else if (holdToTalk) setPhase('ready')
      else void listen()
    } else if (phase === 'thinking') {
      onStop()
    }
  }

  const endCall = () => {
    if (ended.current) return
    ended.current = true
    capture.current = null
    onEnd()
  }

  const toggleMute = () => {
    if (muted) {
      setMuted(false)
      mutedNow.current = false
      if (phase === 'muted') next()
      return
    }
    setMuted(true)
    mutedNow.current = true
    if (phase === 'listening' || phase === 'ready') {
      capture.current = null
      recorder.cancel()
      setPhase('muted')
    }
  }

  // Push to talk: press to talk (a press while Hermes speaks stops it), let go to send, slide off to cancel.
  const press = () => {
    if (muted) return
    if (phase === 'speaking') {
      if (!cutSpeech()) return
    } else if (phase !== 'ready' && phase !== 'failed') return
    holding.current = true
    setProblem(null)
    void listen()
  }
  const release = () => {
    if (!holding.current) return
    holding.current = false
    if (phase === 'listening' && recorder.recording) void finishTurn()
  }
  const slideOff = () => {
    if (!holding.current) return
    holding.current = false
    if (phase === 'listening') {
      capture.current = null
      recorder.cancel()
      setPhase('ready')
    }
  }

  const status =
    phase === 'starting'
      ? t('Connecting…')
      : phase === 'listening'
        ? t('Listening')
        : phase === 'hearing' || phase === 'thinking'
          ? t('Thinking…')
          : phase === 'speaking'
            ? t('Speaking')
            : phase === 'muted'
              ? t('Muted')
              : phase === 'ready'
                ? holdToTalk
                  ? t('Hold the microphone to talk')
                  : t('Ready')
                : t('Interrupted')

  return (
    <div className={`voice-call phase-${phase}`} role="region" aria-label={t('Voice call')}>
      <div className="voice-call-status">
        <CallLevelBars phase={phase} level={micLevel} />
        <div className="voice-call-words">
          <strong>{status}</strong>
          {problem ? (
            <span className="voice-call-problem">{problem}</span>
          ) : heard ? (
            <span className="meta">{heard}</span>
          ) : modeMenu ? null : (
            <span className="meta">{t('Classic voice')}</span>
          )}
          {modeMenu}
        </div>
      </div>
      <div className="voice-call-buttons">
        {pictureControls}
        {phase === 'failed' ? (
          <button className="secondary" onClick={() => void listen()}>
            {t('Try again')}
          </button>
        ) : phase === 'ready' && !holdToTalk ? (
          <button className="secondary" onClick={() => void listen()}>
            {t('Listen')}
          </button>
        ) : phase === 'thinking' && !running && stalled ? (
          holdToTalk ? (
            <button className="secondary" onClick={() => setPhase('ready')}>
              {t('Listen')}
            </button>
          ) : (
          <button className="secondary" onClick={() => void listen()}>
            {t('Listen')}
          </button>
          )
        ) : null}
        {phase === 'speaking' || (phase === 'thinking' && running) ? (
          <button className="secondary" onClick={interrupt}>
            {t('Interrupt')}
          </button>
        ) : null}
        {holdToTalk ? (
          <button
            className={`voice-call-round${phase === 'listening' ? ' on' : ''}`}
            aria-label={t('Hold to talk')}
            title={t('Hold to talk')}
            disabled={muted}
            onPointerDown={e => {
              // Only the main button talks: a right-click's menu can swallow its release.
              if (e.button !== 0) return
              e.currentTarget.setPointerCapture?.(e.pointerId)
              press()
            }}
            onPointerUp={e => {
              if (e.button !== 0) return
              // Let go outside the button: that's a slide off, which cancels.
              const box = e.currentTarget.getBoundingClientRect()
              const inside = e.clientX >= box.left && e.clientX <= box.right && e.clientY >= box.top && e.clientY <= box.bottom
              if (inside) release()
              else slideOff()
            }}
            onPointerCancel={slideOff}
            // Focus moved while a key held it: no keyup will come, so that cancels.
            onBlur={slideOff}
            onKeyDown={e => {
              if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) {
                e.preventDefault()
                press()
              }
            }}
            onKeyUp={e => {
              if (e.key === ' ' || e.key === 'Enter') release()
            }}
          >
            <Icon name="mic" />
          </button>
        ) : null}
        <button
          className={`voice-call-round${muted ? ' on' : ''}`}
          aria-label={muted ? t('Unmute microphone') : t('Mute microphone')}
          title={muted ? t('Unmute microphone') : t('Mute microphone')}
          onClick={toggleMute}
        >
          <Icon name={muted ? 'micOff' : 'mic'} />
        </button>
        <button className="voice-call-round end" aria-label={t('End call')} title={t('End call')} onClick={endCall}>
          <Icon name="phoneDown" />
        </button>
      </div>
    </div>
  )
}
