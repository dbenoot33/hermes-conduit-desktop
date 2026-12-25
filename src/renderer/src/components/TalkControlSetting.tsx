import { useEffect, useRef, useState } from 'react'
import { t } from '@shared/i18n'
import { canRunTalkPreview } from '../state/talkPreview'
import { createTalkCapture } from '../state/talkCapture'
import { useRecorder } from '../state/useRecorder'
import { blobToBase64, heardWords, transcribe } from '../state/voice'

/** Freefall-inspired hold/release, built on Conduit's own dictation and driver.
 * Speech is a draft only: even a perfect transcript is never an approval. */
export function TalkControlSetting({ host }: { host: string }) {
  const { start, stop, cancel } = useRecorder()
  const [phase, setPhase] = useState<'idle' | 'opening' | 'listening' | 'transcribing'>('idle')
  const [command, setCommand] = useState('')
  const [app, setApp] = useState('')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState('')
  const [preview, setPreview] = useState<{ command: string; app: string } | null>(null)
  const active = useRef<symbol | null>(null)
  const [capture] = useState(() => createTalkCapture({
    // The hold streams to Hermes as it's said (stephenlthorn, desktop#2065); the recording goes up when its words don't come.
    start: () => start({ live: { host } }),
    stop, cancel,
    async transcribe(clip, signal) {
      return heardWords(clip.live, async () => {
        const data = await blobToBase64(clip.blob)
        if (signal.aborted) return ''
        return transcribe(data, clip.mime, undefined, signal)
      })
    },
    onPhase: setPhase,
    onWords(words) {
      setCommand(words.slice(0, 2100))
      if (!words) setResult(t("Hermes didn't hear any words."))
    },
    onError() { setResult(t('Voice command unavailable. Check microphone access and Hermes dictation.')) }
  }))
  useEffect(() => {
    function cancelCapture() { capture.cancel() }
    function cancelAll() {
      active.current = null
      setBusy(false)
      setPreview(null)
      cancelCapture()
    }
    window.addEventListener('blur', cancelCapture)
    const unsubscribe = window.conduit.pcControl.onStopped(cancelAll)
    return () => {
      active.current = null
      window.removeEventListener('blur', cancelCapture)
      unsubscribe()
      cancelCapture()
    }
  }, [capture])

  function begin() {
    if (!host || busy || phase !== 'idle') return
    setResult('')
    setPreview(null)
    setCommand('')
    void capture.press()
  }
  async function invoke(mode: 'dry-run' | 'live') {
    const input = { command: command.trim(), app: app.trim() }
    if (!input.command || !input.app || active.current || phase !== 'idle') return
    if (mode === 'live' && (preview?.command !== input.command || preview?.app !== input.app)) return
    const ticket = Symbol()
    active.current = ticket
    setBusy(true)
    setPreview(null)
    setResult('')
    try {
      const response = await window.conduit.pcControl.talk({ text: input.command, app: input.app, mode })
      if (active.current !== ticket) return
      if (response.route === 'hermes') {
        setResult(t('Not an instant command. Paste it into Hermes chat to continue.'))
      } else {
        setResult(typeof response.message === 'string' ? response.message : t('Voice command unavailable. Check microphone access and Hermes dictation.'))
        if (mode === 'dry-run' && canRunTalkPreview(response)) setPreview(input)
      }
    } catch {
      if (active.current === ticket) setResult(t('Voice command unavailable. Check microphone access and Hermes dictation.'))
    } finally {
      if (active.current === ticket) { active.current = null; setBusy(false) }
    }
  }
  return (
    <>
      <dt data-setting="browser.pcTalk">{t('Talk, it clicks')}</dt>
      <dd>
        <p className="meta">{t('Hold to record. Audio goes to Hermes dictation. Review the words and preview before running.')}</p>
        <label>
          {t('Target app')}
          <input type="text" maxLength={120} value={app} disabled={busy} placeholder="Safari"
            onChange={event => { setApp(event.target.value); setPreview(null) }} />
        </label>
        <button className="secondary" type="button" aria-pressed={phase === 'opening' || phase === 'listening'}
          aria-disabled={!host || busy || phase === 'transcribing'}
          onPointerDown={event => {
            if (event.button !== 0 || !event.isPrimary) return
            event.currentTarget.setPointerCapture(event.pointerId)
            begin()
          }}
          onPointerUp={() => void capture.release()}
          onPointerCancel={capture.cancel}
          onLostPointerCapture={capture.cancelHold}
          onKeyDown={event => {
            if (event.key === 'Escape') { event.preventDefault(); capture.cancel(); return }
            if (event.key !== ' ' && event.key !== 'Enter') return
            event.preventDefault()
            if (!event.repeat) begin()
          }}
          onKeyUp={event => {
            if (event.key !== ' ' && event.key !== 'Enter') return
            event.preventDefault()
            void capture.release()
          }}
          onBlur={capture.cancelHold}>
          {phase === 'opening' || phase === 'listening' ? t('Release to transcribe') : phase === 'transcribing' ? t('Transcribing') : t('Hold to talk')}
        </button>
        {phase !== 'idle' && <button className="secondary" type="button" onClick={capture.cancel}>{t('Cancel')}</button>}
        <label>
          {t('Command')}
          <textarea maxLength={2100} value={command} disabled={busy || phase !== 'idle'}
            onChange={event => { setCommand(event.target.value); setPreview(null) }} />
        </label>
        <button className="secondary" type="button" disabled={!app.trim() || !command.trim() || busy || phase !== 'idle'} onClick={() => void invoke('dry-run')}>{t('Preview')}</button>
        <button className="primary" type="button" disabled={!preview || busy || phase !== 'idle'} onClick={() => void invoke('live')}>{t('Run')}</button>
        {busy && <button className="secondary" type="button" onClick={() => window.conduit.pcControl.stop()}>{t('Stop')}</button>}
        <p className="meta" role="status">{result}</p>
      </dd>
    </>
  )
}
