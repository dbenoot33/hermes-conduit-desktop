/**
 * The Studio window: the productions the person opened, and one production
 * with its Stage, its Cut and the person's changes beside them.
 */
import { RoomAgentsSheet } from './RoomAgents'
import { NO_CHOICES, listed, opener, type RoomChoices } from '../../../shared/roomChoices'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { STUDIO_FPS, isTechnicalRole, onWork, shownState, type AgentView, type Anchor, type CutState, type StudioView } from '@shared/studio'
import { t } from '@shared/i18n'
import { useOwnFiles } from './own'
import { host } from './api'
import { ApprovalNote, ApproveButton, cutApproval, useApproval } from './approvals'
import { Plan } from './Plan'
import { Cut, type CutFocus } from './Cut'
import { Home } from './Home'
import { codexToml } from './layout'
import { Ic } from './icons'
import { Side } from './Side'
import { didLine, useTick } from './did'
import { AgentFace, LooksContext, useLooks } from './looks'
import { Stage, type StageFocus } from './Stage'
import { Shelf, shelfJump, type ShelfDraft, type ShelfFocus } from './Shelf'
import type { Here } from './Film'
import { reviewCut, type ReviewJump } from './reviewCut'

const LAST = 'conduit.studio.last'
const DETAIL = 'conduit.studio.detail'
const SIDE = 'conduit.studio.side'
const SIDE_W = 'conduit.studio.sideWidth'

/** Under the production's name: how long the Working Cut runs and how many shots it has. */
function summary(v: StudioView): string {
  const n = v.plan.scenes.length
  const frames = v.cuts.working?.frames ?? 0
  const shots = n === 1 ? t('1 shot') : t('{n} shots', { n })
  return frames ? `${clock(frames, v.cuts.working?.fps ?? STUDIO_FPS)} · ${shots}` : shots
}

export function StudioApp() {
  // a chat's side panel opens the window on its production (?p=), else the one shown last
  const [id, setId] = useState<string | null>(() => new URLSearchParams(location.search).get('p') ?? localStorage.getItem(LAST))
  const open = (next: string | null) => {
    if (next) localStorage.setItem(LAST, next)
    else localStorage.removeItem(LAST)
    setId(next)
  }
  useEffect(() => host().onShow?.(next => open(next)), [])
  return id ? <Production key={id} id={id} onHome={() => open(null)} /> : <HomePage onOpen={open} />
}

/** A code box with a Copy button; a second press starts the "Copied" window again. */
export function CopyBlock({ code }: { code: string }) {
  // a count, not a flag: the label reverts 1.5 s after the press that set it, however many came before
  const [copies, setCopies] = useState(0)
  useEffect(() => {
    if (!copies) return
    const timer = setTimeout(() => setCopies(0), 1500)
    return () => clearTimeout(timer)
  }, [copies])
  return (
    <div className="code">
      <pre>{code}</pre>
      <button
        className="on"
        disabled={!code}
        onClick={() => {
          void navigator.clipboard.writeText(code).then(() => setCopies(n => n + 1), () => {})
        }}
      >
        {copies ? t('Copied') : t('Copy')}
      </button>
    </div>
  )
}

/**
 * What happened in the production, newest first: renders, sends, what agents did. Kept to inspect, never in the way:
 * it opens from the More menu, so the side panel stays the conversation.
 */
export function ActivitySheet({ log, onClose }: { log: StudioView['log']; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  }, [onClose])
  const day = (ms: number) => new Date(ms).toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' })
  return (
    <div className="sheet-back" onMouseDown={e => e.target === e.currentTarget && onClose()}>
      <div className="sheet activity-sheet" role="dialog" aria-modal="true" aria-label={t('Activity')}>
        <header>
          <b className="grow">{t('Activity')}</b>
          <button className="x" title={t('Close')} onClick={onClose}>
            ×
          </button>
        </header>
        {log.length ? (
          <ol className="log">
            {log.flatMap((l, i) => [
              ...(i === 0 || day(log[i - 1].t) !== day(l.t)
                ? [
                    <li key={`day-${l.t}-${i}`} className="day">
                      {day(l.t)}
                    </li>
                  ]
                : []),
              <li key={`${l.t}-${i}`}>
                <time>{new Date(l.t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</time>
                <span>{l.m}</span>
              </li>
            ])}
          </ol>
        ) : (
          <div className="dim empty">{t('No activity yet.')}</div>
        )}
      </div>
    </div>
  )
}

/**
 * Every way an agent comes in, as peers: the one MCP config for every
 * production (JSON for Claude and other MCP apps, TOML for Codex), Hermes
 * bots through the plugin, and inside a production Codex or Claude Code started by Studio.
 */
function AgentsSheet({ id, onClose }: { id?: string; onClose: () => void }) {
  const [config, setConfig] = useState('')
  useEffect(() => {
    void host()
      .mcpConfig()
      .then(c => setConfig(c ?? ''))
  }, [])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div className="sheet-back" onMouseDown={e => e.target === e.currentTarget && onClose()}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label={t('Bring in an agent')}>
        <header>
          <b className="grow">{t('Bring in an agent')}</b>
          <button className="x" title={t('Close')} onClick={onClose}>
            ×
          </button>
        </header>
        <p>{t('Add CollaborativeIA Studio to an agent once and it’s there for every production. Then ask the agent to join CollaborativeIA Studio: it joins the production you name, the one its folder belongs to, or the one open here.')}</p>
        <section className="way">
          <h4>Claude Code · Claude desktop · {t('other MCP apps')}</h4>
          <p className="dim">{t('Paste into the app’s MCP settings. Claude Code gets your changes the moment you send them.')}</p>
          <CopyBlock code={config} />
          {id ? <StartAgent id={id} which="claude" /> : null}
        </section>
        <section className="way">
          <h4>Codex</h4>
          <p className="dim">{t('Paste into ~/.codex/config.toml, then restart Codex or the ChatGPT app. Codex gets your changes when it next checks.')}</p>
          <CopyBlock code={codexToml(config)} />
          {id ? <StartAgent id={id} which="codex" /> : null}
        </section>
        <section className="way">
          <h4>{t('Hermes agents')}</h4>
          <p className="dim">{t('Agents on your dashboards already have Studio through the CollaborativeIA plugin. Ask one in its chat to join.')}</p>
        </section>
      </div>
    </div>
  )
}

/**
 * Codex or Claude Code, started by Studio in the production's folder: it gets changes at once, and picks up its
 * thread after a restart.
 */
function StartAgent({ id, which }: { id: string; which: 'codex' | 'claude' }) {
  const name = which === 'codex' ? 'Codex' : 'Claude Code'
  const [can, setCan] = useState<{ ok: boolean; version?: string; why?: string } | null>(null)
  const [ask, setAsk] = useState('')
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState<string | null>(null)
  useEffect(() => {
    void host()
      .act(id, { op: which === 'codex' ? 'codex-check' : 'claude-check' })
      .then(r => setCan((r.ok as { ok: boolean; version?: string; why?: string } | undefined) ?? { ok: false, why: r.error }))
  }, [id, which])
  if (!can?.ok) return null
  const start = async () => {
    setBusy(true)
    const r = await host().act(id, { op: which === 'codex' ? 'codex-start' : 'claude-start', text: ask })
    const out = r.ok as { ok: boolean; why?: string } | undefined
    setBusy(false)
    if (out?.ok) {
      setAsk('')
      setSaid(t('{name} is on it. Its work shows on the Stage, and it talks to you in the Room.', { name }))
    } else setSaid(t('{name} didn’t start: {why}', { name, why: out?.why ?? r.error ?? '' }))
  }
  return (
    <details className="codex">
      <summary>{t('Or start {name} {version} here, so your changes reach it right away', { name, version: can.version ?? '' })}</summary>
      <p className="dim">{which === 'codex' ? t('It works only inside this production’s folder.') : t('It runs on your Claude sign-in, edits only inside this production’s folder, and runs no commands.')}</p>
      <textarea rows={2} value={ask} placeholder={t('What should {name} do first? (optional)', { name })} onChange={e => setAsk(e.target.value)} />
      <button className="on" disabled={busy} onClick={() => void start()}>
        {busy ? t('Starting {name}…', { name }) : t('Start {name}', { name })}
      </button>
      {said ? <p className="dim">{said}</p> : null}
    </details>
  )
}

const TIP_KEY = 'conduit.studio.offTipSeen'

/** Studio is on by default (Eric, 2026-12-10): the home says once how to turn it off, so nothing of it runs. */
function OffTip() {
  const [seen, setSeen] = useState(() => localStorage.getItem(TIP_KEY) === '1')
  if (seen) return null
  const dismiss = () => {
    localStorage.setItem(TIP_KEY, '1')
    setSeen(true)
  }
  return (
    <div className="card row tip">
      <div className="grow dim">{t('Not making videos? Turn Studio off in {place}, and none of it runs.', { place: `${t('Settings')} > ${t('Browser & this computer')}` })}</div>
      <button onClick={() => host().openSettings()}>{t('Open Settings')}</button>
      <button className="x" title={t('Hide this tip')} onClick={dismiss}>
        ×
      </button>
    </div>
  )
}

function HomePage({ onOpen }: { onOpen: (id: string) => void }) {
  const [agents, setAgents] = useState(false)
  return (
    <>
      <Home onOpen={onOpen} onAgents={() => setAgents(true)} tip={<OffTip />} />
      {agents ? <AgentsSheet onClose={() => setAgents(false)} /> : null}
    </>
  )
}

function Production({ id, onHome }: { id: string; onHome: () => void }) {
  const [v, setV] = useState<StudioView | null>(null)
  const [missing, setMissing] = useState(false)
  const [tab, setTab] = useState<'plan' | 'stage' | 'cut' | 'shelf' | null>(null)
  const [shelfFocus, setShelfFocus] = useState<ShelfFocus | null>(null)
  // notes on shelf versions not sent yet: kept while the person goes to another place and back
  const shelfDrafts = useRef(new Map<string, ShelfDraft>())
  // a mark in the Room opens its clip on the shelf at the moment it was drawn, with that note's marks drawn there
  const openShelf = (id: string, t?: number, note?: string) => (setTab('shelf'), setShelfFocus({ seq: Date.now(), id, ...(t !== undefined ? { t } : {}), ...(note ? { note } : {}) }))
  // files made elsewhere, dropped anywhere or pasted: on the shelf as the person's, shown there
  const own = useOwnFiles(id, ids => openShelf(ids[0]))
  const [to, setTo] = useState<string | undefined>()
  const [agents, setAgents] = useState(false)
  const [activity, setActivity] = useState(false)
  const [arranging, setArranging] = useState(false)
  const [setup, setSetup] = useState(false)
  const [more, setMore] = useState(false)
  // the side panel folds away so the footage gets the width; the choice stays
  const [sideOpen, setSideOpen] = useState(() => localStorage.getItem(SIDE) !== '0')
  // once shown, the panel stays mounted while folded, so the Room's chat is there, not loaded again, when it opens
  const [sideSeen, setSideSeen] = useState(sideOpen)
  if (sideOpen && !sideSeen) setSideSeen(true)
  // the width the person dragged the side panel to (a full chat needs room); none: the usual width
  const [sideW, setSideW] = useState<number | null>(() => Number(localStorage.getItem(SIDE_W)) || null)
  const widen = (w: number | null) => {
    if (w) localStorage.setItem(SIDE_W, String(w))
    else localStorage.removeItem(SIDE_W)
    setSideW(w)
  }
  const showSide = (on: boolean) => {
    localStorage.setItem(SIDE, on ? '1' : '0')
    setSideOpen(on)
  }
  // Overview: the film; Detail: the film with the sources behind it, what it uses and what it leaves out
  const [detail, setDetail] = useState(() => localStorage.getItem(DETAIL) === '1')
  const showDetail = (on: boolean) => {
    localStorage.setItem(DETAIL, on ? '1' : '0')
    setDetail(on)
  }
  const [stageFocus, setStageFocus] = useState<StageFocus | null>(null)
  // a beat a note points at: the Plan opens on the shot list there
  const [planFocus, setPlanFocus] = useState<{ seq: number; beat: string } | null>(null)
  const [cutFocus, setCutFocus] = useState<CutFocus | null>(null)
  /** Why an answer to a render command's ask didn't take (its answers file couldn't be written), for the person. */
  const [askFailed, setAskFailed] = useState<string | null>(null)
  /** A move of the film between this computer and the Hermes host under way, or why the last one didn't happen. */
  const [moving, setMoving] = useState<{ to: 'host' | 'here'; error?: string } | null>(null)
  const move = (to: 'host' | 'here') => {
    setMoving({ to })
    void host()
      .act(id, { op: to === 'host' ? 'move-to-host' : 'move-here' })
      .then(r => setMoving(r.error ? { to, error: r.error } : null))
  }
  // the Working Cut the Stage or the Cut shows (one a newer cut may wait behind): what Approve cut approves
  const [shownCut, setShownCut] = useState<CutState | undefined>(undefined)
  const [here, setHere] = useState<Here | null>(null)

  useEffect(() => {
    let frame = 0
    // reads answer in completion order, not the order they were asked: a slow read that answers after a newer one
    // (the host moved the film while it was out) must not draw the superseded film over it and leave it there
    let asked = 0
    let drawn = 0
    const load = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const mine = ++asked
        void host()
          .view(id)
          .then(next => {
            if (mine < drawn) return
            drawn = mine
            if (next) setV(next)
            else setMissing(true)
          })
      })
    }
    load()
    const off = host().onChanged(changed => changed === id && load())
    return () => (off(), cancelAnimationFrame(frame))
  }, [id])

  const live = v?.agents.filter(a => a.state !== 'gone') ?? []
  /** Answers a render command's ask, and says so when the answer couldn't be kept (its file couldn't be written). */
  const answerCommand = (key: string, allow: boolean) => {
    void host()
      .act(id, { op: 'command', key, allow })
      .then(r => setAskFailed(r.error ?? null))
  }
  // until the person picks, changes go to an agent Studio can wake (a bot, Claude Code, a Codex it started), not a chat that only checks when told
  const [picked, setPicked] = useState(false)
  // never one the person hid; the one they have the Room open on comes before any other
  const keeps = v?.room ?? NO_CHOICES
  const offered = listed(keeps, live)
  // chosen among all of them, so one that ended is never swapped for another of its name
  const chosen = opener(keeps, v?.agents ?? [])
  const first = offered.find(a => a.id === chosen?.id)
  const reachable = first ?? offered.find(a => a.live) ?? offered[0]
  useEffect(() => {
    if (!to || !offered.some(a => a.id === to) || (!picked && reachable && reachable.id !== to && (first || !offered.find(a => a.id === to)?.live))) setTo(reachable?.id)
  }, [offered, to, picked, reachable, first])
  // changing how the Room is kept never moves the person off the conversation they're in
  const keepRoom = async (room: RoomChoices) => {
    setPicked(true)
    return (await host().act(id, { op: 'room', room })).error
  }
  const pickTo = (id: string) => (setPicked(true), setTo(id))
  const looks = useLooks(v)

  if (missing)
    return (
      <div className="home">
        <main>
          <div className="dim empty">{t('That production is no longer open.')}</div>
          <button onClick={onHome}>{t('All productions')}</button>
        </main>
      </div>
    )
  if (!v) return <div className="home" />
  // the Plan is where a production with beats or pages and nothing made yet starts; otherwise the Stage
  const shown = tab ?? ((v.board.length || v.pages.length) && !v.plan.scenes.length ? 'plan' : 'stage')

  const jump = (ch: Anchor & { id?: string }) => {
    if (ch.beat) {
      setTab('plan')
      setPlanFocus({ seq: Date.now(), beat: ch.beat.id })
      return
    }
    // a note made on the shelf goes back to its version there, at its moment, its marks drawn
    const shelf = shelfJump(ch)
    if (shelf) return openShelf(shelf.id, shelf.t, shelf.note)
    if (ch.cutKey && ch.cutFrames) {
      const exact = reviewCut(v, ch, shownCut, shown)
      if (!exact) return
      const review: ReviewJump = {
        key: ch.cutKey, frames: ch.cutFrames, track: ch.track ?? 'picture',
        complete: () => {
          if (exact.place === 'stage') setStageFocus(f => f?.review === review ? null : f)
          else setCutFocus(f => f?.review === review ? null : f)
        }
      }
      setTab(exact.place)
      if (exact.place === 'stage') {
        setCutFocus(null)
        setStageFocus({ seq: Date.now(), review })
      } else {
        setStageFocus(null)
        setCutFocus({ seq: Date.now(), cut: exact.cut, frames: review.frames, track: review.track, review })
      }
      return
    }
    // the Working Cut's changes open on the Stage's film; a pass or the Approved Cut needs the Cut
    if (ch.cutFrames && ch.cut === 'working' && v.cuts.working?.file) {
      setTab('stage')
      setStageFocus({ seq: Date.now(), change: ch })
    } else if (ch.cutFrames && ch.cut) {
      setTab('cut')
      setCutFocus({ seq: Date.now(), cut: ch.cut, frames: ch.cutFrames as [number, number], track: ch.track ?? 'picture' })
    } else if (ch.scene) {
      setTab('stage')
      if (v.stageScene !== ch.scene) void host().act(v.id, { op: 'stage', scene: ch.scene })
      setStageFocus({ seq: Date.now(), t: ch.t ?? 0, live: !v.cuts.working?.items.some(x => x.id === ch.scene) || ch.seenIn === 'the live Stage' })
    }
  }
  // a batch's two passes side by side in the Cut, at the frame the note was made on
  const compareBatch = (before: string, after: string, frames: [number, number]) => {
    setTab('cut')
    setCutFocus({ seq: Date.now(), cut: before, frames, track: 'picture', compare: after })
  }
  const empty = !v.plan.scenes.length && !v.stageScene
  // shelf versions nobody has decided on yet, the newest of each slot
  // review requests waiting on the person; technical inputs (sources, overlays, sounds) aren't requests to review
  const waiting = new Set(v.shelf.filter(e => !isTechnicalRole(e.role) && !e.approved && !e.declined && !v.shelf.some(x => x.slot === e.slot && (x.approved || x.version > e.version))).map(e => e.slot)).size

  const lookOf = (id: string) => looks[id]
  return (
    <LooksContext.Provider value={looks}>
    <div className="studio">
      <header>
        <button className="x back" title={t('All productions')} aria-label={t('All productions')} onClick={onHome}>
          <Ic n="chevl" s={18} />
        </button>
        <div className="title">
          <b title={v.title}>{v.title}</b>
          <span className="sub">
            {summary(v)}
            {v.encoding ? ` · ${t('Video: {encoder}', { encoder: v.encoding.encoder })}` : ''}
          </span>
        </div>
        <nav className="places" role="tablist" aria-label={t('Places in the production')}>
          {(['plan', 'shelf', 'stage', 'cut'] as const).map(k => (
            <button key={k} role="tab" aria-selected={shown === k} className={shown === k ? 'on' : ''} onClick={() => { setStageFocus(f => f?.review ? null : f); setCutFocus(f => f?.review ? null : f); setTab(k) }}>
              {k === 'plan' ? t('Plan@@studio') : k === 'stage' ? t('Stage@@studio') : k === 'cut' ? t('Cut@@studio') : t('Shelf@@studio')}
              {k === 'shelf' && waiting ? <span className="n" title={t('{n} waiting for you', { n: waiting })}>{waiting}</span> : null}
            </button>
          ))}
        </nav>
        <span className="grow" />
        <button className="faces" title={t('Bring in an agent')} onClick={() => setAgents(true)}>
          {live.length ? (
            live.map(a => <HeaderFace key={a.id} a={a} look={lookOf(a.id)} />)
          ) : (
            <span className="none">{t('Bring in an agent')}</span>
          )}
          <Ic n="plus" s={14} className="plus" />
        </button>
        <ApproveCut v={v} shown={shownCut} />
        <div className="menu-anchor">
          <button className="ghost round" title={t('More')} aria-label={t('More')} aria-expanded={more} onClick={() => setMore(!more)}>
            <Ic n="dots" s={16} />
          </button>
          {more ? (
            <>
              <div className="menu-back" onMouseDown={() => setMore(false)} />
              <div className="menu" role="menu" style={{ right: 0, top: 38 }}>
                {/* a film on the Hermes host has no scene page or folder on this computer */}
                {v.home ? null : (
                  <>
                    <button role="menuitem" onClick={() => (setMore(false), setSetup(!setup))}>
                      {setup ? t('Hide scene setup') : t('Scenes…')}
                    </button>
                    <button role="menuitem" title={v.folder} onClick={() => (setMore(false), void host().act(v.id, { op: 'reveal' }))}>
                      {t('Show folder')}
                    </button>
                  </>
                )}
                <button role="menuitem" onClick={() => (setMore(false), setAgents(true))}>
                  {t('Bring in an agent')}
                </button>
                <button role="menuitem" disabled={!!moving && !moving.error} onClick={() => (setMore(false), move(v.home ? 'here' : 'host'))}>
                  {v.home ? t('Move to this computer…') : t('Move to your Hermes host…')}
                </button>
                <button role="menuitem" onClick={() => (setMore(false), setActivity(true))}>
                  {t('Activity')}
                </button>
              </div>
            </>
          ) : null}
        </div>
        <button className={'ghost round' + (sideOpen ? ' pressed' : '')} title={sideOpen ? t('Hide the side panel') : t('Show the side panel')} aria-label={sideOpen ? t('Hide the side panel') : t('Show the side panel')} aria-pressed={sideOpen} onClick={() => showSide(!sideOpen)}>
          <Ic n="panel" s={16} />
        </button>
      </header>
      <CutApprovalNote v={v} shown={shownCut} />
      {moving ? (
        <div className={moving.error ? 'problem' : 'film-home'} role="status">
          {moving.error ?? (moving.to === 'host' ? t('Moving the film to your Hermes host…') : t('Moving the film to this computer…'))}
          {moving.error ? (
            <button className="x" title={t('Hide')} aria-label={t('Hide')} onClick={() => setMoving(null)}>
              ×
            </button>
          ) : null}
        </div>
      ) : null}
      {v.home ? <div className="film-home">{t('This film lives on your Hermes host, where its cuts are made. You direct it here as you do on your phone; to save passes, approve versions, or use exports, Sources, Codex and Claude Code, move it to this computer.')}</div> : null}
      {v.problem ? <div className="problem">{v.problem}</div> : null}
      {v.encoding?.reason ? <div className="film-home">{t('Falling back to CPU encoding: {reason}', { reason: v.encoding.reason })}</div> : null}
      {askFailed ? <div className="problem">{askFailed}</div> : null}
      {v.commands
        .filter(c => c.allowed === null)
        .map(c => (
          <div key={c.key} className="problem ask-command" role="alert">
            <div>
              {t('{scenes} renders with a command on this computer. Run it?', { scenes: c.scenes.join(', ') })}
              <code>{c.line}</code>
            </div>
            <button onClick={() => answerCommand(c.key, true)}>{t('Run it')}</button>
            <button className="ghost" onClick={() => answerCommand(c.key, false)}>
              {t('Don’t run')}
            </button>
          </div>
        ))}
      {v.commands
        .filter(c => c.allowed === false)
        .map(c => (
          <div key={c.key} className="problem ask-command declined">
            <div>
              {t('{scenes} isn’t rendering: you said not to run its command.', { scenes: c.scenes.join(', ') })}
              <code>{c.line}</code>
            </div>
            <button className="ghost" onClick={() => answerCommand(c.key, true)}>
              {t('Run it after all')}
            </button>
          </div>
        ))}
      {/* a film on the Hermes host is set up by the bot making it there */}
      {!v.home && (setup || (empty && shown !== 'plan')) ? <SceneSetup v={v} /> : null}
      <main className={sideOpen ? '' : 'side-shut'} style={sideOpen && sideW ? { ['--side-w' as string]: `min(${sideW}px, 60vw, 960px)` } : undefined}>
        {shown === 'plan' ? (
          <Plan
            v={v}
            to={to}
            focus={planFocus}
            onFocused={() => setPlanFocus(null)}
            onScene={scene => {
              const inFilm = !!v.cuts.working?.file && v.cuts.working.items.some(x => x.id === scene)
              if (!inFilm && v.stageScene !== scene) void host().act(v.id, { op: 'stage', scene })
              setTab('stage')
              setStageFocus({ seq: Date.now(), scene, t: 0, live: !inFilm })
            }}
          />
        ) : shown === 'stage' ? (
          <Stage v={v} to={to} focus={stageFocus} onHere={setHere} onShown={setShownCut} />
        ) : shown === 'shelf' ? (
          <Shelf
            v={v}
            focus={shelfFocus}
            drafts={shelfDrafts}
            onStage={scene => {
              setTab('stage')
              setStageFocus({ seq: Date.now(), scene, t: 0, live: false })
            }}
          />
        ) : (
          <Cut
            v={v}
            to={to}
            detail={detail}
            onDetail={showDetail}
            focus={cutFocus}
            onShown={setShownCut}
            onStage={(scene, at) => {
              const inFilm = !!v.cuts.working?.file && v.cuts.working.items.some(x => x.id === scene)
              if (!inFilm && v.stageScene !== scene) void host().act(v.id, { op: 'stage', scene })
              setTab('stage')
              setStageFocus({ seq: Date.now(), scene, t: at, live: !inFilm })
            }}
          />
        )}
        {sideSeen ? <Side v={v} to={to} here={shown === 'stage' ? here : null} onTo={pickTo} onJump={jump} onAgents={() => setAgents(true)} onArrange={() => setArranging(true)} onCompare={compareBatch} onShelf={openShelf} onWidth={widen} shownKey={shownCut?.key} away={!sideOpen} /> : <span />}
      </main>
      {agents ? <AgentsSheet id={v.id} onClose={() => setAgents(false)} /> : null}
      {arranging ? <RoomAgentsSheet v={v} onRoom={keepRoom} onClose={() => setArranging(false)} /> : null}
      {activity ? <ActivitySheet log={v.log} onClose={() => setActivity(false)} /> : null}
      {own.dragging ? (
        <div className="drop-over" aria-hidden="true">
          <div>
            <Ic n="shelf" s={28} />
            <b>{t('Drop to put it on the shelf')}</b>
            <span className="dim">{t('Stills, clips and sounds you made elsewhere. They stay yours, approved.')}</span>
          </div>
        </div>
      ) : null}
      {own.said ? (
        <div className="drop-said" role="status">
          {own.said}
        </div>
      ) : null}
    </div>
    </LooksContext.Provider>
  )
}

/** A length as people read it: 0:33, 5:12, 1:02:07. */
export function clock(frames: number, fps: number): string {
  const all = Math.round(frames / fps)
  const h = Math.floor(all / 3600)
  const m = Math.floor((all % 3600) / 60)
  const sec = String(all % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`
}

/** The cut Approve cut approves: the Working Cut as the window shows it (`shown`, which may be one a newer cut waits behind). */
const cutOnScreen = (v: StudioView, shown: CutState | undefined) => (shown?.key ? shown : v.cuts.working)

/** Approves the Working Cut as it plays; once every shot in it is approved, says so instead. */
function ApproveCut({ v, shown }: { v: StudioView; shown: CutState | undefined }) {
  const it = cutApproval(v, cutOnScreen(v, shown))
  const a = useApproval(v, it)
  const box = useRef<HTMLSpanElement>(null)
  // the button had the keyboard's place: its word takes it over, or Tab would start from the top again
  const had = useRef(false)
  useLayoutEffect(() => {
    if (a.approved && had.current) box.current?.querySelector<HTMLElement>('.approved-chip')?.focus()
    had.current = !a.approved && !!box.current?.contains(document.activeElement)
  })
  if (!it) return null
  return (
    <span className="approve-cut" ref={box} role="status">
      {a.approved ? (
        <span className="chip approved-chip" tabIndex={-1} title={t('Every shot in the Working Cut is approved')}>
          <Ic n="check" s={13} />
          {t('Approved')}
        </span>
      ) : (
        <ApproveButton a={a} icon className="outline" label={t('Approve cut')} title={t('Approve every shot as the Working Cut plays it now')} />
      )}
    </span>
  )
}

/** Under the header: why the cut wasn't approved, or that a Hermes host still has it. */
function CutApprovalNote({ v, shown }: { v: StudioView; shown: CutState | undefined }) {
  return <ApprovalNote a={useApproval(v, cutApproval(v, cutOnScreen(v, shown)))} className="strip-note" />
}

export function SceneSetup({ v }: { v: StudioView }) {
  const [url, setUrl] = useState(v.page)
  // the address an agent sets while this is open shows here too, unless the person is typing one of their own
  const synced = useRef(v.page)
  useEffect(() => {
    // a field the person cleared counts as untouched: an address an agent sets then still shows here
    setUrl(u => (u === synced.current || !u.trim() ? v.page : u))
    synced.current = v.page
  }, [v.page])
  const music = v.plan.music
  // the page is only for scenes made in code: a production of clips has no use for it
  const inCode = !v.plan.scenes.length || v.plan.scenes.some(s => !s.file && !s.render)
  // a blank address or the text null is no page: Studio keeps the one it has
  const saveable = !!url.trim() && url.trim() !== 'null' && url.trim() !== v.page.trim()
  const save = () => saveable && void host().act(v.id, { op: 'configure', sceneUrl: url.trim() })
  return (
    <div className="setup">
      <p>{t('A scene is a page your agent serves (a dev server such as Vite), or a video clip: footage or a generated shot. Ask your agent to join CollaborativeIA Studio and it sets up the scenes, or add clips yourself.')}</p>
      {!inCode ? <p className="dim">{t('Every shot here is a clip or made by a render command, so no scene page is needed.')}</p> : null}
      {inCode ? (
        <div className="row">
          <span className="dim">{t('Scene page address')}</span>
          <input className="grow" aria-label={t('Scene page address')} value={url} onChange={e => setUrl(e.target.value)} onKeyDown={e => e.key === 'Enter' && save()} />
          <button className="on" disabled={!saveable} onClick={save}>
            {t('Save')}
          </button>
        </div>
      ) : null}
      <div className="row">
        <button onClick={() => void host().act(v.id, { op: 'add-clips' })}>{t('Add clips…')}</button>
        <button onClick={() => void host().act(v.id, { op: 'music' })}>{music ? t('Music: {name}', { name: music.split(/[\\/]/).pop() ?? music }) : t('Music…')}</button>
        {music && (
          <button className="x" title={t('Take the music out of the Cut')} onClick={() => void host().act(v.id, { op: 'no-music' })}>
            ×
          </button>
        )}
      </div>
    </div>
  )
}

/** An agent's face in the header; its tooltip says what it's doing, or what it last did and how long ago, kept current. */
function HeaderFace({ a, look }: { a: AgentView; look: Parameters<typeof AgentFace>[0]['look'] }) {
  useTick()
  return <AgentFace name={a.name} look={look} className={shownState(a)} title={`${a.name}${a.status && onWork(a) ? ' · ' + a.status : a.did ? ' · ' + didLine(a.did) : ''}`} />
}
