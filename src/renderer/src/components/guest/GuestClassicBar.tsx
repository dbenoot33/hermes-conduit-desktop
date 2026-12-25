import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { language, t } from '@shared/i18n'
import type { GuestTurnRow } from '@shared/guestTypes'
import type { WakeModelChoice } from '@shared/ipc'
import { spokenText } from '../../state/voice'
import { modelLangFor } from '../../state/wakeSettings'

interface Props {
  owner: string
  bot: string
  turns: Map<string, GuestTurnRow>
  send: (text: string, marker: string) => Promise<string | undefined>
  stop: () => Promise<void>
  close: () => void
}

type Phase = 'ready' | 'checking' | 'download' | 'downloading' | 'busy' | 'starting' | 'listening' | 'waiting' | 'speaking' | 'muted' | 'failed'

// Chromium may enumerate system voices asynchronously on first use. Never
// leave the voice unset: its default may be a network service.
async function localVoices() {
  const synth = window.speechSynthesis
  const current = synth.getVoices()
  if (current.some(v => v.localService)) return current.filter(v => v.localService)
  return new Promise<SpeechSynthesisVoice[]>(resolve => {
    const finish = () => {
      clearTimeout(timer)
      synth.removeEventListener?.('voiceschanged', finish)
      resolve(synth.getVoices().filter(v => v.localService))
    }
    const timer = setTimeout(finish, 2000)
    if (synth.addEventListener) synth.addEventListener('voiceschanged', finish)
    else finish()
  })
}

/** A new guest chat. No dashboard, owner speech settings, cloud voice or provider fallback. */
export function GuestClassicBar({ owner, bot, turns, send, stop, close }: Props) {
  const { guest, wake } = window.conduit
  const [phase, setPhase] = useState<Phase>('ready')
  const [choices, setChoices] = useState<WakeModelChoice[]>([])
  const [lang, setLang] = useState('')
  const [turn, setTurn] = useState<string>()
  const [id] = useState(() => crypto.randomUUID())
  const marker = useRef<string | null>(null)
  const live = useRef(true)
  const started = useRef(false)
  // Only a download this bar started is ours to cancel when the bar goes away.
  const downloading = useRef(false)
  const voice = useRef<SpeechSynthesisVoice | null>(null)
  const speaking = useRef<SpeechSynthesisUtterance | null>(null)
  const next = useRef(send)
  useLayoutEffect(() => { next.current = send }, [send])

  const silence = useCallback(() => {
    if (!speaking.current) return
    speaking.current = null
    window.speechSynthesis.cancel()
  }, [])

  const end = useCallback(() => {
    if (!live.current) return
    live.current = false
    if (downloading.current) wake.cancelDownload(id)
    silence()
    wake.guestListen(id, 'end')
  }, [id, silence, wake])
  const fail = useCallback(() => {
    if (!live.current) return
    end()
    setPhase('failed')
  }, [end])
  // The host refused the turn, or its reply failed: the chat already says why.
  const [failedInChat, setFailedInChat] = useState(false)
  const failInChat = useCallback(() => {
    if (!live.current) return
    setFailedInChat(true)
    fail()
  }, [fail])

  useLayoutEffect(() => {
    live.current = true
    const hide = () => { if (document.hidden && started.current) fail() }
    document.addEventListener('visibilitychange', hide)
    return () => {
      document.removeEventListener('visibilitychange', hide)
      end()
    }
  }, [end, fail])

  const verify = useCallback(async () => {
    const outcome = await guest.classicGrant(owner, bot)
    if (!live.current) return false
    if (!outcome.ok || !outcome.value || (marker.current && outcome.value !== marker.current)) {
      fail()
      return false
    }
    marker.current = outcome.value
    return true
  }, [owner, bot, guest, fail])

  const listen = useCallback(async () => {
    if (!live.current) return
    setPhase('checking')
    if (!await verify()) return
    if (document.hidden) return fail()
    started.current = true
    setPhase('starting')
    wake.guestListen(id, 'listen')
  }, [verify, id, wake])

  const begin = async (download: boolean) => {
    setPhase('checking')
    if (!await verify()) return
    if (download) {
      setPhase('downloading')
      downloading.current = true
      let result: Awaited<ReturnType<typeof wake.download>>
      try {
        result = await wake.download(lang, id)
      } finally {
        downloading.current = false
      }
      if (!live.current) return
      if (result === 'busy') return setPhase('busy')
      if (result !== 'installed') return fail()
    }
    const installed = await wake.modelCopy()
    if (!live.current) return
    if (!installed) {
      const options = (await wake.models()).choices
      if (!live.current) return
      if (!options?.length || download) return fail()
      setChoices(options)
      setLang(modelLangFor(language(), options) ?? options[0].lang)
      setPhase('download')
      return
    }
    const voices = await localVoices()
    if (!live.current) return
    voice.current = voices.find(v => v.lang.split('-')[0] === language().split('-')[0]) ?? voices[0] ?? null
    if (!voice.current) return fail()
    await listen()
  }

  // The sealed lane rechecks each queued turn. Also stop an idle mic or long
  // playback if access is withdrawn while there are no new turns to check.
  const active = !['ready', 'failed', 'download', 'downloading', 'busy'].includes(phase)
  useEffect(() => {
    if (!active) return
    let checking = false
    const timer = setInterval(() => {
      if (!checking && marker.current) {
        checking = true
        void verify().catch(fail).finally(() => { checking = false })
      }
    }, 10000)
    return () => clearInterval(timer)
  }, [active, verify, fail])

  useEffect(() => {
    if (phase !== 'starting') return
    const timer = setTimeout(fail, 30000)
    return () => clearTimeout(timer)
  }, [phase, fail])

  const muted = useRef(false)
  useEffect(() => wake.onGuestHeard(event => {
    if (!live.current || event.id !== id || muted.current) return
    if (event.ready) return setPhase('listening')
    if (!event.text || !marker.current) return fail()
    setPhase('waiting')
    void next.current(event.text, marker.current).then(sent => {
      if (!live.current) return
      if (sent) setTurn(sent)
      else failInChat()
    }).catch(fail)
  }), [id, fail, failInChat, wake])

  const reply = turn ? turns.get(turn)?.snapshot : undefined
  useEffect(() => {
    if (!reply || phase !== 'waiting' || !live.current) return
    if (reply.state.kind === 'failed' && reply.state.code === 'stopped') {
      setTurn(undefined)
      void listen().catch(fail)
      return
    }
    if (reply.state.kind === 'failed' || reply.state.kind === 'lost') return failInChat()
    if (reply.state.kind !== 'done') return
    setTurn(undefined)
    setPhase('checking')
    void verify().then(ok => {
      if (!ok || !live.current) return
      const text = spokenText(reply.text)
      if (!text.trim()) return listen()
      const speech = new SpeechSynthesisUtterance(text)
      if (!voice.current?.localService) return fail()
      speech.voice = voice.current
      speech.lang = voice.current.lang
      speaking.current = speech
      speech.onend = () => {
        if (speaking.current !== speech) return
        speaking.current = null
        void listen().catch(fail)
      }
      speech.onerror = () => { if (speaking.current === speech) fail() }
      setPhase('speaking')
      window.speechSynthesis.speak(speech)
    }).catch(fail)
  }, [reply, phase, verify, listen, fail, failInChat])

  return <div className="guest-classic">
    <div role="status" className="hint">
      {phase === 'ready' ? t('Classic call: speech stays on this device. Text goes to the shared agent like a chat.')
        : phase === 'downloading' ? t('Downloading speech model…')
        : phase === 'busy' ? t('Speech model busy. Try again shortly.')
        : phase === 'failed' && failedInChat ? t('Call stopped. The reason is in the chat.')
        : phase === 'failed' ? t('Call stopped. Check agent access, host version, microphone and offline speech.')
        : phase === 'listening' ? t('Listening') : phase === 'muted' ? t('Muted') : phase === 'speaking' ? t('Speaking')
        : phase === 'waiting' ? t('Thinking…') : phase === 'download' ? t('Download the speech model') : t('Connecting…')}
    </div>
    {active && voice.current && <small>{t('Voice')}: {voice.current.name} ({voice.current.lang})</small>}
    {phase === 'download' && <select aria-label={t('Download the speech model')} value={lang} onChange={e => setLang(e.target.value)}>
      {choices.map(c => <option key={c.lang} value={c.lang}>{c.label}</option>)}
    </select>}
    {phase === 'busy' && <button className="secondary" type="button" onClick={() => void begin(true).catch(fail)}>{t('Retry')}</button>}
    {phase === 'ready' && <button className="primary" type="button" onClick={() => void begin(false).catch(fail)}>{t('Call')}</button>}
    {phase === 'download' && <button className="primary" type="button" onClick={() => void begin(true).catch(fail)}>{t('Download')}</button>}
    {phase === 'listening' && <button className="secondary" type="button" onClick={() => { muted.current = true; wake.guestListen(id, 'mute'); setPhase('muted') }}>{t('Mute microphone')}</button>}
    {phase === 'muted' && <button className="secondary" type="button" onClick={() => { muted.current = false; void listen().catch(fail) }}>{t('Unmute microphone')}</button>}
    {phase === 'speaking' && <button className="secondary" type="button" onClick={() => { silence(); void listen().catch(fail) }}>{t('Interrupt')}</button>}
    {phase === 'waiting' && turn && <button className="secondary" type="button" onClick={() => void stop()}>{t('Stop')}</button>}
    <button className="secondary danger" type="button" onClick={() => {
      end(); close()
    }}>{['ready', 'checking', 'download', 'downloading', 'busy'].includes(phase) ? t('Cancel') : t('End call')}</button>
  </div>
}
