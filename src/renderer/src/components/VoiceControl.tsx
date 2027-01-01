import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ConnectionStatus } from '@shared/ipc'
import { acceleratorLabel, acceleratorWords } from '@shared/accelerator'
import { language, t } from '@shared/i18n'
import { yesWord } from '@shared/voiceCommands'
import { useBots } from '../state/useBots'
import { useRecorder } from '../state/useRecorder'
import { keptQuickAskPlace, placeStillThere, type QuickAskPlace } from '../state/quickAskPlace'
import { createVoiceControl, type VoiceView } from '../state/voiceControl'
import { hermesEar, localEar } from '../state/voiceEars'
import { voiceAnswers, voiceSpeech } from '../state/voiceControlPrefs'
import { hushVoice, sayAloud, voiceTone } from '../state/voiceSay'

/** How long the strip takes to fade out (.voice-strip.leaving). */
const LEAVE_MS = 160

/**
 * Voice Control's window (main/voiceControl.ts): what was heard, over every app, without the keyboard. Nothing in it
 * needs the pointer: the talk key, Escape and the yes key do what its buttons do. A screen reader doesn't read a
 * window that isn't in front, so what matters is said aloud here instead, and never by both.
 */
export function VoiceControl() {
  const { voiceControl: host, wake, platform } = window.conduit
  const [status, setStatus] = useState<ConnectionStatus | null>(null)
  const [view, setView] = useState<VoiceView>({ at: 'idle' })
  const [target, setTarget] = useState<{ place: QuickAskPlace; name: string }>({ place: {}, name: 'Hermes' })
  const [keys, setKeys] = useState<{ yes: string | null; escape: boolean; asking: boolean }>({ yes: null, escape: false, asking: false })
  const [reader, setReader] = useState(false)
  const strip = useRef<HTMLDivElement>(null)
  const recorder = useRecorder()
  const connected = status?.phase === 'open'
  const url = status?.url ?? ''
  const { bots } = useBots(connected, url, { withSessions: false })
  const aloud = voiceAnswers() === 'always' || (voiceAnswers() === 'reader' && reader)

  useEffect(() => {
    const off = window.conduit.onStatus(setStatus)
    void window.conduit.status().then(s => setStatus(current => current ?? s))
    return off
  }, [])

  const now = useRef({ status, bots, calling: false, target, recorder })
  now.current = { ...now.current, status, bots, target, recorder }
  /** The offline model's language, which its words are in whatever Conduit's own is. */
  const spoken = useRef<string | null>(null)

  const [control] = useState(() =>
    createVoiceControl({
      ear: () => (voiceSpeech() === 'local' ? localEar(wake) : hermesEar(now.current.recorder, now.current.status?.url ?? '')),
      languages: () => (voiceSpeech() === 'local' && spoken.current ? [spoken.current, language()] : [language()]),
      refusal: () => {
        const { status, calling } = now.current
        if (calling) return t('Voice Control isn’t available during a call.')
        if (status?.phase === 'locked') return t('Unlock CollaborativeIA in its window first.')
        if (voiceSpeech() === 'local') return null
        if (!status?.url || status.phase === 'signed-out') return t('Sign in to Hermes in the CollaborativeIA window first.')
        return status.phase === 'open' ? null : t('Not connected to Hermes.')
      },
      scroll: text => host!.scroll(text),
      stopScroll: () => host!.stopScroll(),
      send: async text => {
        if (now.current.status?.phase !== 'open') return t('Not connected to Hermes.')
        return (await host!.send({ text, ...now.current.target.place })) ? null : t('Not connected to Hermes.')
      },
      view: next => {
        // Who a question goes to is settled as it's asked, so a bot picked in Quick Ask meanwhile doesn't change it.
        if (next.at === 'ask' && !next.note) {
          const { status, bots } = now.current
          const place = placeStillThere(keptQuickAskPlace(status?.url ?? ''), bots, null)
          const bot = bots?.find(b => (place.profile ? b.name === place.profile : b.isDefault))
          const chosen = { place, name: bot?.title ?? place.profile ?? 'Hermes' }
          now.current.target = chosen
          setTarget(chosen)
        }
        setView(next)
      }
    })
  )

  useEffect(() => {
    if (!host) return
    const offs = [
      host.onPress(pressed => {
        now.current.calling = pressed.calling
        setReader(pressed.reader)
        hushVoice()
        // Read at each press: the speech choice and the model can change in Settings while this window lives.
        if (voiceSpeech() === 'local') void wake.models(true).then(state => (spoken.current = state.installed?.lang ?? null), () => undefined)
        control.press()
      }),
      host.onCancel(() => {
        hushVoice()
        control.cancel()
      }),
      host.onYes(() => {
        hushVoice()
        control.yes()
      })
    ]
    return () => {
      offs.forEach(off => off())
      hushVoice()
      control.dispose()
    }
  }, [control, host, wake])

  // The press that opened this window waits until the connection is known, or it would be told to sign in.
  const known = status !== null
  useEffect(() => {
    if (known) host?.ready()
  }, [known, host])

  // Another Hermes on screen, or a sign-out: a question asked for the one before isn't sent to it.
  const wasUrl = useRef(url)
  useEffect(() => {
    if (wasUrl.current && wasUrl.current !== url) control.cancel()
    wasUrl.current = url
  }, [url, control])

  // The last thing shown stays drawn while the strip fades.
  const [shown, setShown] = useState<VoiceView>({ at: 'idle' })
  useLayoutEffect(() => {
    if (view.at !== 'idle') return setShown(view)
    const timer = setTimeout(() => setShown(view), LEAVE_MS)
    return () => clearTimeout(timer)
  }, [view])
  const leaving = view.at === 'idle' && shown.at !== 'idle'

  const busy = view.at !== 'idle' && view.at !== 'done'
  const asking = view.at === 'ask'
  useLayoutEffect(() => {
    let live = true
    const height = shown.at === 'idle' ? 0 : (strip.current?.offsetHeight ?? 0)
    void host?.needs({ height, busy, asking }).then(held => live && setKeys(was => (was.yes === held.yes && was.escape === held.escape && was.asking === asking ? was : { ...held, asking })))
    return () => {
      live = false
    }
  }, [host, shown, busy, asking, keys])

  // Said once per thing to say; a question waits for its yes key, so it can name it.
  const title = titleOf(shown, target.name)
  const said = useRef('')
  useEffect(() => {
    const mode = voiceAnswers()
    const what =
      view.at === 'ask'
        ? [view.note, t('Send this to {bot}?', { bot: target.name }), view.text + '.', askHow(keys.yes ? acceleratorWords(keys.yes) : null)].filter(Boolean).join(' ')
        : view.at === 'done'
          ? [view.title, view.body].filter(Boolean).join(' ')
          : ''
    const key = view.at === 'ask' ? `ask ${view.note}${view.text}` : view.at === 'done' ? `done ${what}` : view.at
    if (key === said.current || (asking && !keys.asking)) return
    said.current = key
    if (mode !== 'off') {
      if (view.at === 'listening') voiceTone('listening')
      else if (view.at === 'ask') voiceTone('question')
      else if (view.at === 'done') voiceTone(view.bad ? 'refused' : 'done')
    }
    if (what && aloud) void sayAloud(what)
  }, [view, target, keys, asking, aloud])

  if (shown.at === 'idle' || !host) return null
  const label = (key: string) => acceleratorLabel(key, platform)
  const body = shown.at === 'ask' ? shown.text : shown.at === 'done' ? shown.body : shown.at === 'listening' || shown.at === 'opening' ? (shown.asked ?? '') : ''
  return (
    <div ref={strip} className={`voice-window${leaving ? ' leaving' : ''}`}>
      <div className={`voice-strip at-${shown.at}${shown.at === 'done' && shown.bad ? ' bad' : ''}`} role="status" aria-live={aloud ? 'off' : 'polite'}>
        <div className="voice-strip-head">
          <span className="voice-strip-dot" aria-hidden="true" />
          <span className="voice-strip-title">{title}</span>
        </div>
        {body ? <p className="voice-strip-body">{body}</p> : null}
        {shown.at === 'ask' ? <p className="voice-strip-hint">{shown.note ? `${shown.note} ` : ''}{askHow(keys.yes ? label(keys.yes) : null)}</p> : null}
        {busy ? (
          <div className="voice-strip-actions">
            <button className="secondary" onClick={() => control.cancel()}>
              {shown.at === 'scrolling' ? t('Stop') : t('Cancel')}
              {keys.escape ? <kbd>Esc</kbd> : null}
            </button>
            {shown.at === 'listening' ? (
              <button className="primary" onClick={() => control.press()}>
                {t('Done')}
              </button>
            ) : null}
            {shown.at === 'ask' ? (
              <button className="primary" onClick={() => control.yes()}>
                {t('Send')}
                {keys.yes ? <kbd>{label(keys.yes)}</kbd> : null}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  )
}

const askHow = (key: string | null) =>
  key
    ? t('Press {shortcut} to send, or press the talk key and say “{word}”.', { shortcut: key, word: yesWord(language()) })
    : t('Press the talk key and say “{word}” to send.', { word: yesWord(language()) })

function titleOf(view: VoiceView, bot: string): string {
  switch (view.at) {
    case 'opening':
      return t('Starting…')
    case 'listening':
      return view.words || t('Listening')
    case 'thinking':
      return t('One moment…')
    case 'ask':
      return t('Send this to {bot}?', { bot })
    case 'scrolling':
      return t('Scrolling')
    case 'done':
      return view.title
    case 'idle':
      return ''
  }
}
