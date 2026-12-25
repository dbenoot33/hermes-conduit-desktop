/**
 * CollaborativeIA Studio beside a bot's chat (Eric, 2026-12-09: the dedicated window,
 * and a compact form beside the chat). The production the bot works on: its
 * Working Cut to watch, who is doing what, what Studio did last, and a note on
 * the frame on screen that goes to the bot at once. Everything else (the
 * Stage, picking ranges, the shelf, approving) is in Studio's own window, one
 * click away.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { t } from '@shared/i18n'
import { STUDIO_FPS, cutFileUrl, onWork, type StudioView } from '@shared/studio'
import { didLine } from '../studio/did'

/** The production a bot works on now, read again whenever Studio says it changed (at most twice a second). */
export function useStudioBeside(host: string | null, profile: string, on: boolean): StudioView | null {
  const [view, setView] = useState<StudioView | null>(null)
  useEffect(() => {
    if (!host || !on) {
      setView(null)
      return
    }
    let alive = true
    let timer: ReturnType<typeof setTimeout> | null = null
    const read = () => {
      timer = null
      void window.conduit.studioBeside?.(host, profile).then(
        v => alive && setView(v),
        () => alive && setView(null)
      )
    }
    read()
    const off = window.conduit.onStudioBesideChanged?.(() => {
      timer ??= setTimeout(read, 500)
    })
    // a bot that joins a production shows its tab without any other change here
    const every = setInterval(read, 15_000)
    return () => {
      alive = false
      off?.()
      clearInterval(every)
      if (timer) clearTimeout(timer)
    }
  }, [host, profile, on])
  return view
}

const STATE_WORDS: Record<string, string> = {}
const stateWord = (state: string) =>
  (STATE_WORDS[state] ??= state === 'working' ? t('working') : state === 'waiting' ? t('has changes waiting') : state === 'gone' ? t('gone') : t('idle'))

export function StudioPanel({ view, host, profile, tabs, onClose }: { view: StudioView; host: string; profile: string; tabs?: ReactNode; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null)
  const [frame, setFrame] = useState(0)
  const [text, setText] = useState('')
  const [said, setSaid] = useState<string | null>(null)
  // another bot's production: nothing said about the last one stays
  useEffect(() => {
    setSaid(null)
    setFrame(0)
    setText('')
  }, [view.id])
  const cut = view.cuts.working
  const src = cutFileUrl(view, cut)
  // a new Working Cut keeps the place on screen
  useEffect(() => {
    const el = video.current
    if (!el || !src || el.dataset.src === src) return
    const at = el.currentTime
    el.dataset.src = src
    el.src = src
    el.addEventListener('loadedmetadata', () => (el.currentTime = Math.min(at, el.duration || at)), { once: true })
  }, [src])
  const item = cut?.items.length ? cut.items[Math.max(0, (cut.starts ?? []).findLastIndex(s => s <= frame))] : undefined
  // drafts the person hasn't sent yet (not pins, parked looks or what went already), as the Studio window counts them
  const unsent = view.changes.filter(c => c.kind === 'change' && c.status !== 'sent').length
  const open = view.notes.filter(n => n.status !== 'done').length
  const send = async () => {
    const words = text.trim()
    if (!words) return
    const r = await window.conduit.studioBesideNote(view.id, { frame, text: words, host, profile }).catch((e: Error) => ({ ok: false, why: e.message }))
    if (r.ok) {
      setText('')
      setSaid(t('Sent with the frame at {time} s.', { time: (frame / (cut?.fps ?? STUDIO_FPS)).toFixed(2) }))
    } else setSaid(r.why ?? t('That didn’t go.'))
  }
  return (
    <aside className="ws-panel studio-beside" aria-label={t('Studio')}>
      {tabs}
      <div className="ws-head">
        <span className="codicon codicon-device-camera-video" aria-hidden="true" />
        <span className="ws-title" title={view.title}>
          {view.title}
        </span>
        <span className="spacer" />
        <button className="link" onClick={() => window.conduit.openStudio(view.id)}>
          {t('Open Studio')}
        </button>
        <button className="staged-remove" aria-label={t('Close')} title={t('Close')} onClick={onClose}>
          ×
        </button>
      </div>
      <div className="studio-beside-body">
        {src ? (
          <video ref={video} className="studio-beside-cut" controls playsInline onTimeUpdate={e => setFrame(Math.floor(e.currentTarget.currentTime * (cut?.fps ?? STUDIO_FPS)))} />
        ) : (
          <div className="studio-beside-empty">{view.problem ?? t('No Working Cut yet: it appears once a scene is rendered.')}</div>
        )}
        {src ? (
          <div className="studio-beside-where">
            {t('Working Cut')} · {(frame / (cut?.fps ?? STUDIO_FPS)).toFixed(2)} s{item ? ` · ${item.id} v${item.version}` : ''}
          </div>
        ) : null}
        {src ? (
          <div className="studio-beside-note">
            <textarea
              rows={2}
              value={text}
              placeholder={t('A change at this frame, for the agent now')}
              onChange={e => setText(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  void send()
                }
              }}
            />
            <button className="primary" disabled={!text.trim()} onClick={() => void send()}>
              {t('Send')}
            </button>
          </div>
        ) : null}
        {said ? <div className="studio-beside-said">{said}</div> : null}
        <div className="studio-beside-head">{t('Agents')}</div>
        {view.agents.length ? (
          view.agents.map(a => (
            <div key={a.id} className={`studio-beside-agent ${a.state}`}>
              <span className="dot" aria-hidden="true" />
              <span className="name">{a.name}</span>
              <span className="state">{a.status && onWork(a) ? a.status : a.state === 'idle' && a.did ? didLine(a.did) : stateWord(a.state)}</span>
            </div>
          ))
        ) : (
          <div className="studio-beside-empty">{t('No agent has joined yet.')}</div>
        )}
        {unsent || open ? (
          <div className="studio-beside-counts">
            {unsent ? <span>{t('{count} of your changes not sent yet', { count: unsent })}</span> : null}
            {open ? <span>{t('{count} changes being worked on', { count: open })}</span> : null}
          </div>
        ) : null}
        {view.log.length ? (
          <>
            <div className="studio-beside-head">{t('Activity')}</div>
            {view.log.slice(0, 6).map((l, i) => (
              <div key={`${l.t}-${i}`} className="studio-beside-log">
                {l.m}
              </div>
            ))}
          </>
        ) : null}
      </div>
    </aside>
  )
}
