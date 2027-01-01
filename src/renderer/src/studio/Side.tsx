/**
 * Beside the Stage and the Cut: the person's changes, collected anywhere in
 * the production and sent together (or kept as pins agents preserve, or
 * parked as "just looking"), and below them the notes sent and agents'
 * suggestions, each a thread; and the Room: the agents in the production and,
 * for a Hermes bot, its chat for this film, as Conduit's own chat (Eric,
 * 2026-12-12: one real chat per film; a real composer too). What happened
 * (the log) is kept behind More > Activity, not here.
 */
import { NO_CHOICES, isHidden, listed } from '../../../shared/roomChoices'
import { stateWord } from './RoomAgents'
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { STUDIO_FPS, clipFrame, lastSaid, roomTalk, type AgentView, onWork, passAfter, passBefore, shelfState, shownState, stepCount, studioFileUrl, type Anchor, type Change, type Note, type ShelfItem, type ShelfMark, type StudioView } from '@shared/studio'
import { t } from '@shared/i18n'
import { IPC } from '@shared/ipc'
import { host } from './api'
import { ApprovalNote, ApproveButton, canApprove, shelfApproval, useApproval } from './approvals'
import { Ic } from './icons'
import { kindWord } from './KindSwitch'
import { timecode } from './Timecode'
import type { Here } from './Film'
import { ClipStill, stateWord as shelfWord } from './Shelf'
import { Shape, toolWord } from './Held'
import { ago, DidLine } from './did'
import { AgentFace, useLookOf } from './looks'
import { WEBVIEW_POPUPS } from '../state/webviewPopups'
import { useFrameAt, type TellFrameAt } from '../state/frameAt'

const AUDIO = /^(mp3|wav|m4a|aac|ogg|flac)$/
const PICTURE = /^(png|jpe?g|webp|gif)$/
const VIDEO = /^(mp4|mov|webm|m4v)$/

/** A shot as the person knows it: its number in the Working Cut (the scene's id when it isn't in it). */
const shotOf = (v: StudioView, scene: string | undefined): string => {
  const i = scene ? (v.cuts.working?.items.findIndex(x => x.id === scene) ?? -1) : -1
  return i >= 0 ? t('Shot {n}', { n: i + 1 }) : (scene ?? '')
}
const tc = (f: number, fps: number) => {
  const x = timecode(f, fps)
  return `${x.clock}:${x.frames}`
}
const markWord = (k: string) => (k === 'point' ? t('point') : k === 'circle' ? t('circle') : k === 'draw' ? t('drawing') : t('region'))

/** Whether a change is on the frame the film is held at: made there, or on the same frame of the same shot. */
export function onFrame(ch: Anchor, here: Here): boolean {
  if (ch.film || !ch.cutFrames) return false
  if (ch.cutKey === here.cutKey) return ch.cutFrames[0] <= here.frame && here.frame <= ch.cutFrames[1]
  return !!ch.sceneParts?.some(p => p.scene === here.scene && p.from_frame <= here.sceneFrame && here.sceneFrame <= p.to_frame)
}

function where(v: StudioView, ch: Anchor): string {
  if (ch.film) return t('The whole film')
  if (ch.beat) return `${ch.beat.title} · ${t('Board@@studio')}`
  if (ch.source) {
    const s = ch.source
    const span = s.to_s > s.from_s ? `${s.from_s.toFixed(2)}–${s.to_s.toFixed(2)} s` : `${s.from_s.toFixed(2)} s`
    return `${s.name} · ${span} · ${t('Source')}`
  }
  if (ch.asset) return t('{title} v{v} · shelf', { title: ch.asset.title, v: ch.asset.version })
  if (ch.cutFrames) {
    const [a, b] = ch.cutFrames
    const fps = ch.fps ?? STUDIO_FPS
    const pass = ch.cut && ch.cut !== 'working' ? ` · ${(ch.seenIn ?? '').replace(/^the /, '')}` : ''
    if (ch.join) return `${t('Join {a} into {b}', { a: shotOf(v, ch.join[0]), b: shotOf(v, ch.join[1]) })} · ${tc(a, fps)}${pass}`
    const parts = ch.sceneParts ?? []
    const shots = [...new Set(parts.map(p => shotOf(v, p.scene)))]
    const shot = shots.length > 2 ? `${shots[0]} → ${shots[shots.length - 1]}` : shots.join(', ')
    const span = a === b ? tc(a, fps) : `${tc(a, fps)}–${tc(b + 1, fps)}`
    return `${ch.track === 'music' ? t('Music') + ' · ' : ch.track === 'sound' ? t('Sound') + ' · ' : ''}${shot} · ${span}${ch.mark ? ' · ' + markWord(ch.mark.tool) : ''}${pass}`
  }
  return `${ch.object || (ch.box ? t('region') : t('frame'))} · ${(ch.t ?? 0).toFixed(2)} s · ${ch.scene ?? ''} v${ch.sceneVersion ?? ''} · ${t('Stage@@studio')}`
}

/** The change stays tied to what the person saw; say so when the work has moved on. */
function moved(v: StudioView, ch: Anchor): string | null {
  const parts = ch.sceneParts?.map(p => ({ scene: p.scene, version: p.version })) ?? (ch.scene ? [{ scene: ch.scene, version: ch.sceneVersion }] : [])
  const m = parts.filter(p => v.scenes[p.scene] && v.scenes[p.scene].version !== p.version)
  return m.length ? t('Seen on {then} · now {now}. The picture is what you saw.', { then: m.map(p => `${p.scene} v${p.version}`).join(', '), now: m.map(p => `v${v.scenes[p.scene].version}`).join(', ') }) : null
}

const TAB = 'conduit.studio.sideTab'

/** Approve on what an agent put up, as the Shelf's own does it: one press counts in both. A shorter word than there: the card is narrow. */
function RoomApprove({ v, e }: { v: StudioView; e: ShelfItem }) {
  return <ApproveButton a={useApproval(v, shelfApproval(v, e), 'room')} disabled={!canApprove(v, e)} tight label={shelfState(e) === 'said' ? t('Confirm') : t('Approve')} />
}

function RoomApprovalNote({ v, e }: { v: StudioView; e: ShelfItem }) {
  return <ApprovalNote a={useApproval(v, shelfApproval(v, e), 'room')} />
}

export function Side({
  v,
  to,
  here,
  onTo,
  onJump,
  onAgents,
  onArrange,
  onCompare,
  onShelf,
  onWidth,
  shownKey,
  away = false
}: {
  v: StudioView
  to: string | undefined
  here: Here | null
  /** the Working Cut on screen (a newer one may wait behind it): a whole-film note was seen on it. */
  shownKey?: string
  onTo: (id: string) => void
  onJump: (ch: Anchor) => void
  onAgents: () => void
  /** Opens Agents in Room. */
  onArrange: () => void
  onCompare: (before: string, after: string, frames: [number, number]) => void
  onShelf: (id: string, t?: number, note?: string) => void
  /** The panel's width as the person drags its edge (null: back to the usual width). */
  onWidth?: (w: number | null) => void
  /** Folded away: kept, so the Room's chat is there when the panel opens again, but not drawn. */
  away?: boolean
}) {
  const lookOf = useLookOf(v.agents)
  const act = (a: Parameters<ReturnType<typeof host>['act']>[1]) => void host().act(v.id, a)
  const open = v.changes.filter(c => c.status !== 'sent')
  const drafts = open.filter(c => c.kind === 'change')
  const kept = open.filter(c => c.kind === 'keep')
  const looks = open.filter(c => c.kind === 'look')
  const ready = drafts.filter(c => c.text.trim()).length
  const keeps = v.room ?? NO_CHOICES
  const present = v.agents.filter(a => a.state !== 'gone')
  // the Room lists the agents in the person's order, without the ones they hid; a hidden one's threads still answer
  const live = listed(keeps, present)
  const gone = v.agents.filter(a => a.state === 'gone' && !isHidden(keeps, a))
  const allHidden = !live.length && !!present.length
  const [error, setError] = useState('')
  // the person's pick stays; until they pick, open changes come first
  const [picked, setPicked] = useState<'changes' | 'room' | null>(() => (localStorage.getItem(TAB) as 'changes' | 'room' | null) ?? null)
  const tab = picked ?? (open.length ? 'changes' : 'room')
  const pick = (next: 'changes' | 'room') => {
    localStorage.setItem(TAB, next)
    setPicked(next)
  }
  const target = live.find(a => a.id === to)
  // a Hermes bot is talked to in its chat for this film, shown whole in the Room
  const chatWith = target?.kind === 'hermes' ? target : undefined
  // an agent Studio runs (Claude Code, Codex): its conversation, shown whole in the Room
  const streamWith = target && roomTalk(target) === 'stream' ? target : undefined
  // the Room's conversation stays open while Your changes shows, so coming back to the Room doesn't load the chat
  // page again: kept for the agent the Room last showed, let go when another agent is picked, even back again
  const roomWith = chatWith ?? streamWith
  const [keptRoom, setKeptRoom] = useState<string | null>(null)
  const keepRoom = tab === 'room' ? (roomWith?.id ?? null) : roomWith?.id === keptRoom ? keptRoom : null
  if (keepRoom !== keptRoom) setKeptRoom(keepRoom)
  const roomAway = tab !== 'room'
  const roomKept = !!roomWith && (!roomAway || roomWith.id === keptRoom)
  const [filmNote, setFilmNote] = useState<string | null>(null)
  const addFilmNote = async () => {
    if (!filmNote?.trim()) return setFilmNote(null)
    const r = await host().act(v.id, { op: 'change', where: 'film', kind: 'change', text: filmNote, cutKey: shownKey })
    if (r.error) return setError(r.error)
    setFilmNote(null)
  }
  const nameOf = (id: string | null) => v.agents.find(a => a.id === id)?.name ?? t('An agent')
  // what's about the whole film is said in a bot's chat for the film; an agent with none (until it has one) keeps
  // those threads in the Room. Notes pinned to a place, and suggestions, are threads under Your changes.
  const inRoom = (n: Note) => {
    const a = v.agents.find(x => x.id === (n.by ?? n.to))
    return !!n.film && !n.suggest && !(a && roomTalk(a))
  }
  const threads = v.notes
    .filter(n => !inRoom(n))
    .sort((x, y) => lastSaid(y) - lastSaid(x))
    .slice(0, 40)
  // threads waiting on the person: a suggestion to decide, or an agent's answer on an open note
  const waiting = threads.filter(n => (n.suggest ? n.suggest.state === 'open' || n.suggest.state === 'trying' : n.status !== 'done' && !!n.thread?.length && n.thread[n.thread.length - 1].by !== 'you')).length
  // the Room for an agent with no film chat: its whole-film threads and what agents put on the shelf
  const feed: ({ key: string; t: number } & ({ kind: 'note'; n: Note } | { kind: 'shelf'; e: ShelfItem }))[] = [
    ...v.notes.filter(inRoom).map(n => ({ key: 's' + n.id, t: lastSaid(n), kind: 'note' as const, n })),
    ...v.shelf.map(e => ({ key: 'e' + e.id, t: e.created, kind: 'shelf' as const, e }))
  ]
    .sort((x, y) => x.t - y.t)
    .slice(-60)
  const feedItem = (x: (typeof feed)[number]) =>
    x.kind === 'shelf' ? (
      <div className={'said' + (x.e.mine ? ' mine' : '')} key={x.key}>
        {x.e.mine ? (
          <span className="face you">{Array.from(t('You'))[0]?.toUpperCase()}</span>
        ) : (
          <AgentFace name={x.e.by} look={lookOf(v.agents.some(a => a.id === x.e.agent) ? x.e.agent : x.e.by)} />
        )}
        <div className="grow">
          <div className="who">
            <b>{x.e.mine ? t('You') : x.e.by}</b> <span className="dim">{ago(x.e.created)}</span>
          </div>
          {x.e.note ? <div className="text">{x.e.note}</div> : null}
          <div className="card shelf row">
            {PICTURE.test(x.e.kind) ? <img src={studioFileUrl(v, x.e.file) ?? ''} alt="" /> : VIDEO.test(x.e.kind) ? <ClipStill v={v} e={x.e} className="clip-still" /> : <span className="chip">{x.e.kind}</span>}
            <div className="grow">
              <button className="link" title={t('Review it on the shelf')} onClick={() => onShelf(x.e.id)}>
                <b>{x.e.title}</b>
              </button>{' '}
              <span className="dim">v{x.e.version}</span>
              <div className="dim">{t('Shelf · {state}', { state: shelfWord(x.e) })}</div>
            </div>
            <div className="col">
              {x.e.approved ? null : <RoomApprove v={v} e={x.e} />}
              <button title={t('Add a change that uses this')} onClick={() => act({ op: 'change', where: 'shelf', asset: x.e.id, text: AUDIO.test(x.e.kind) ? t('Use this as the music instead') : t('Use this') })}>
                {t('Use it…')}
              </button>
            </div>
          </div>
          <RoomApprovalNote v={v} e={x.e} />
        </div>
      </div>
    ) : (
      <Thread key={x.key} v={v} n={x.n} live={present} nameOf={nameOf} onJump={onJump} onCompare={onCompare} onMark={x.n.asset ? m => onShelf(x.n.asset!.id, m.t, x.n.id) : undefined} />
    )
  // beside a bot's film chat: what the shelf got, and other agents' whole-film threads (the bot's own are in its chat)
  const beside = chatWith || streamWith ? feed.filter(x => x.kind === 'shelf' || (x.n.by ?? x.n.to) !== (chatWith ?? streamWith)!.id).slice(-60) : []
  // the Room follows the conversation: a new line scrolls it into view, unless the person scrolled up to read
  const room = useRef<HTMLDivElement>(null)
  const latest = feed.length ? `${feed.length}:${feed[feed.length - 1].key}:${feed[feed.length - 1].t}` : ''
  const atEnd = useRef(true)
  useEffect(() => {
    const el = room.current
    if (el && atEnd.current) el.scrollTop = el.scrollHeight
  }, [latest, tab])
  const [talk, setTalk] = useState('')
  const sendTalk = async () => {
    if (!talk.trim() || !to) return
    const r = await host().act(v.id, { op: 'change', where: 'film', kind: 'change', text: talk, now: true, to, cutKey: shownKey })
    if (r.error) return setError(r.error)
    setTalk('')
  }
  // an agent Studio can't wake (a chat over plain MCP) sees what's sent only when it next checks
  const unreachable = target && !target.live ? t('{name} only sees this when it next checks Studio.', { name: target.name }) : null
  // while the film is held, what's on that frame comes first
  const onHere = here ? open.filter(c => onFrame(c, here)) : []
  const rest = (list: Change[]) => list.filter(c => !onHere.includes(c))

  const card = (ch: Change) => (
    <div className={`card ch k-${ch.kind}`} key={ch.id}>
      <div className="row top">
        {ch.frame ? (
          <button className="crop" title={t('Go there')} onClick={() => onJump(ch)}>
            <img src={studioFileUrl(v, ch.frame) ?? ''} alt="" />
          </button>
        ) : null}
        <div className="grow where" title={where(v, ch)}>
          {where(v, ch)}
        </div>
        <button className="x" title={t('Remove')} aria-label={t('Remove')} onClick={() => act({ op: 'change-remove', id: ch.id })}>
          <Ic n="x" s={14} />
        </button>
      </div>
      <div className="kind" role="group" aria-label={t('What it is')}>
        {(['change', 'keep', 'look'] as const).map(k => (
          <button key={k} className={`k-${k}${ch.kind === k ? ' on' : ''}`} aria-pressed={ch.kind === k} onClick={() => act({ op: 'change-edit', id: ch.id, kind: k })}>
            {kindWord(k)}
          </button>
        ))}
      </div>
      <textarea
        defaultValue={ch.text}
        rows={2}
        placeholder={ch.kind === 'change' ? t('What should change?') : ch.kind === 'keep' ? t('Why keep it (optional)') : t('A note to yourself (not sent)')}
        onBlur={e => e.target.value !== ch.text && act({ op: 'change-edit', id: ch.id, text: e.target.value })}
      />
      {moved(v, ch) ? <div className="stale">{moved(v, ch)}</div> : null}
    </div>
  )

  const agentLine = (a: StudioView['agents'][number]) =>
    `${a.kind === 'claude-code' ? 'Claude Code' + (a.version ? ' ' + a.version : '') : a.kind === 'hermes' ? t('Hermes agent') : a.kind === 'codex' ? 'Codex' : t('MCP client')} · ${a.live ? t('changes reach it at once') : a.why}`

  const agentCard = (a: AgentView) => (
    <div
      className={`agent ${shownState(a)}${live.length > 1 ? ' pick' : ''}${live.length > 1 && a.id === to ? ' on' : ''}`}
      key={a.id}
      {...(live.length > 1 ? { role: 'button', tabIndex: 0, 'aria-pressed': a.id === to, title: t('Talk to {name}', { name: a.name }), onClick: () => onTo(a.id), onKeyDown: (e: KeyboardEvent) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onTo(a.id)) } : {})}
    >
      <AgentFace name={a.name} look={lookOf(a.id)} className={shownState(a)} />
      <div className="grow">
        <div className="row">
          <b className="grow">{a.status && onWork(a) ? a.status : a.name}</b>
          {a.steps?.length && onWork(a) ? (
            <span className="state blue">{t('{n} of {m}', stepCount(a.steps))}</span>
          ) : (
            <span className={shownState(a) === 'working' ? 'state blue' : 'state'}>{stateWord(shownState(a))}</span>
          )}
        </div>
        {/* what it said it's doing is shown only while it works; idle, the last thing it did, with its time */}
        {a.status && onWork(a) ? <div className="dim small">{a.name}</div> : a.did ? <div className="status"><DidLine did={a.did} /></div> : null}
        {a.steps?.length && onWork(a) ? (
          <ol className="steps">
            {a.steps.map((x, i) => (
              <li key={i} className={x.state}>
                <span className="step-mark" aria-hidden="true">
                  {x.state === 'done' ? <Ic n="check" s={12} /> : null}
                </span>
                <span className="grow">
                  {x.text}
                  {x.state === 'now' && x.progress != null ? (
                    <span className="bar-line" role="progressbar" aria-label={x.text} aria-valuenow={Math.round(x.progress * 100)} aria-valuemin={0} aria-valuemax={100}>
                      <i style={{ width: `${x.progress * 100}%` }} />
                    </span>
                  ) : null}
                </span>
              </li>
            ))}
          </ol>
        ) : null}
        <div className="dim small">
          {a.since && onWork(a) ? `${t('Started {ago}', { ago: ago(a.since) })} · ` : ''}
          {agentLine(a)}
        </div>
      </div>
    </div>
  )

  const arrange =
    v.agents.length > 1 || v.agents.some(a => isHidden(keeps, a)) ? (
      <button className="ghost room-arrange" onClick={onArrange}>
        <Ic n="people" s={13} />
        {t('Agents in Room')}
      </button>
    ) : null

  return (
    <aside className={'side' + (away ? ' away' : '')} aria-label={t('Your changes and the room')} inert={away || undefined}>
      {onWidth ? <SideGrip onWidth={onWidth} /> : null}
      <div className="side-tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'changes'} className={tab === 'changes' ? 'on' : ''} onClick={() => pick('changes')}>
          {t('Your changes')}
          {open.length ? <span className={'count' + (ready ? ' on' : '')}>{open.length}</span> : null}
          {waiting ? <span className="live-dot answer-dot" title={t('An agent answered or suggested something')} /> : null}
        </button>
        <button role="tab" aria-selected={tab === 'room'} className={tab === 'room' ? 'on' : ''} onClick={() => pick('room')}>
          {t('Room')}
          {live.some(a => shownState(a) === 'working') ? <span className="live-dot" title={t('An agent is working')} /> : null}
        </button>
      </div>
      <div className="side-panes">
        {tab === 'changes' ? (
          <div className="side-scroll" role="tabpanel">
            {open.length ? null : <div className="dim empty">{t('Nothing waiting. Hold a frame on the Stage, select a range on the Cut or the music, or use something on the shelf, and choose Add.')}</div>}
            {onHere.length ? <div className="group">{t('On this frame')}</div> : null}
            {onHere.map(card)}
            {onHere.length && rest(drafts).length ? <div className="group">{t('Elsewhere')}</div> : null}
            {rest(drafts).map(card)}
            {ready < drafts.length ? <div className="dim">{t('{n} still need a line on what to do.', { n: drafts.length - ready })}</div> : null}
            {rest(kept).length ? (
              <div className="group">
                <Ic n="lock" s={12} />
                {t('Pinned · agents keep these')}
              </div>
            ) : null}
            {rest(kept).map(card)}
            {rest(looks).length ? <div className="group">{t('Just looking · not sent')}</div> : null}
            {rest(looks).map(card)}
            {v.cuts.working?.file ? (
              filmNote === null ? (
                <button className="ghost film-note" onClick={() => setFilmNote('')}>
                  <Ic n="plus" s={13} />
                  {t('Add a note for the whole film')}
                </button>
              ) : (
                <div className="card ch k-change">
                  <div className="where">{t('The whole film')}</div>
                  <textarea
                    autoFocus
                    rows={2}
                    value={filmNote}
                    placeholder={t('What should change across the film? Enter adds it')}
                    onChange={e => setFilmNote(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === 'Enter' && !e.shiftKey) (e.preventDefault(), void addFilmNote())
                      if (e.key === 'Escape') setFilmNote(null)
                    }}
                    onBlur={() => void addFilmNote()}
                  />
                </div>
              )
            ) : null}
            {threads.length ? <div className="group">{t('Sent and suggested')}</div> : null}
            {threads.map(n => (
              <Thread key={n.id} v={v} n={n} live={present} nameOf={nameOf} onJump={onJump} onCompare={onCompare} onMark={n.asset ? m => onShelf(n.asset!.id, m.t, n.id) : undefined} />
            ))}
          </div>
        ) : null}
        {roomKept ? (
          <div className={'side-room' + (roomAway ? ' away' : '')} role="tabpanel" inert={roomAway || undefined}>
            <div className="room-agents">
              {arrange}
              {live.map(agentCard)}
            </div>
            {chatWith ? <FilmChat key={chatWith.id} v={v} agent={chatWith} shown={!roomAway && !away} /> : <AgentChat key={streamWith!.id} v={v} agent={streamWith!} />}
            {beside.length ? (
              <details className="room-also">
                <summary>{t('Also in this film · {n}', { n: beside.length })}</summary>
                <div className="feed">{beside.map(feedItem)}</div>
              </details>
            ) : null}
          </div>
        ) : tab === 'room' ? (
          <div className="side-scroll" role="tabpanel" ref={room} onScroll={e => (atEnd.current = e.currentTarget.scrollHeight - e.currentTarget.scrollTop - e.currentTarget.clientHeight < 40)}>
            {arrange}
            {live.length ? (
              live.map(agentCard)
            ) : allHidden ? (
              <div className="dim empty">{t('Every agent is hidden.')}</div>
            ) : (
              <div className="agent none">
                <div className="grow dim">{t('No agent is in this production yet.')}</div>
                <button onClick={onAgents}>{t('Bring in an agent')}</button>
              </div>
            )}
            {gone.length ? (
              <div className="ended">
                <span className="dim small">{t('Ended:')}</span>
                {gone.map(a => (
                  <span key={a.id} className="chip" title={a.name}>
                    <span className="name">{a.name}</span>
                    {v.home ? null : (
                      <button className="x" title={t('forget')} aria-label={`${t('forget')} ${a.name}`} onClick={() => act({ op: 'forget-agent', agent: a.id })}>
                        ×
                      </button>
                    )}
                  </span>
                ))}
              </div>
            ) : null}

            {v.rendering || v.queue.length ? (
              <div className="agent studio-work working">
                <span className="face working" style={{ ['--face' as string]: 'var(--blue)' }}>
                  <Ic n="film" s={13} />
                </span>
                <div className="grow">
                  <div className="row">
                    <b className="grow">{v.rendering ? t('Rendering {shot}', { shot: shotOf(v, v.rendering.id) || v.rendering.id }) : t('{n} waiting to render', { n: v.queue.length })}</b>
                    {v.rendering ? <span className="state blue">{Math.round(v.rendering.progress * 100)}%</span> : null}
                  </div>
                  {v.rendering ? (
                    <span className="bar-line" role="progressbar" aria-label={t('Rendering {shot}', { shot: shotOf(v, v.rendering.id) || v.rendering.id })} aria-valuenow={Math.round(v.rendering.progress * 100)} aria-valuemin={0} aria-valuemax={100}>
                      <i style={{ width: `${v.rendering.progress * 100}%` }} />
                    </span>
                  ) : null}
                  <div className="dim small">{v.rendering && v.queue.length ? t('Studio · {n} more after it', { n: v.queue.length }) : t('Studio')}</div>
                </div>
              </div>
            ) : null}

            <div className="feed" aria-label={t('What was said')}>
              {feed.length ? null : <div className="dim empty">{t('Nothing sent yet.')}</div>}
              {feed.map(feedItem)}
            </div>
          </div>
        ) : null}
      </div>
      {tab === 'room' && live.length && !chatWith && !streamWith ? (
        <div className="send talk">
          {!drafts.length && error ? <div className="stale">{error}</div> : null}
          <textarea
            rows={2}
            value={talk}
            aria-label={t('Message {name}', { name: target?.name ?? '' })}
            placeholder={t('Message {name} about the whole film. Enter sends', { name: target?.name ?? '' })}
            onChange={e => setTalk(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.shiftKey) (e.preventDefault(), void sendTalk())
            }}
          />
          {!drafts.length && unreachable ? <div className="dim small">{unreachable}</div> : null}
        </div>
      ) : null}
      {drafts.length ? (
        <div className="send">
          {error ? <div className="stale">{error}</div> : null}
          {live.length > 1 ? (
            <label className="row to">
              <span className="dim">{t('To')}</span>
              <select value={to ?? ''} title={t('Who gets them')} onChange={e => onTo(e.target.value)}>
                {live.map(a => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {live.length ? (
            <button
              className="on send-all"
              disabled={!ready || !to}
              onClick={async () => {
                const r = await host().act(v.id, { op: 'submit', ids: null, to: to ?? null })
                setError(r.error ?? '')
              }}
            >
              {ready === 1 ? t('Send 1 change to {name}', { name: target?.name ?? '' }) : t('Send {n} changes to {name}', { n: ready, name: target?.name ?? '' })}
            </button>
          ) : (
            <button className="on send-all" onClick={onAgents}>
              {t('Bring in an agent')}
            </button>
          )}
          {unreachable ? <div className="dim small">{unreachable}</div> : null}
        </div>
      ) : null}
    </aside>
  )
}

/** A note as a thread: the first line (yours, or the agent's that started it), what was said after, and a box to answer in. */
/** Where an agent's suggestion stands, in a word. */
function suggestWord(state: NonNullable<Note['suggest']>['state']): string {
  return state === 'open' ? t('suggests') : state === 'trying' ? t('trying it') : state === 'kept' ? t('kept') : t('dismissed')
}

export function Thread({
  v,
  n,
  live,
  nameOf,
  onJump,
  onCompare,
  onMark
}: {
  v: StudioView
  n: Note
  live: StudioView['agents']
  nameOf: (id: string | null) => string
  /** a note's numbered marks on a shelf clip: the review shows the frame each was drawn on. */
  onMark?: (m: ShelfMark) => void
  /** where a note points and its before and after; the shelf's review leaves them out (it is already there). */
  onJump?: (ch: Anchor) => void
  onCompare?: (before: string, after: string, frames: [number, number]) => void
}) {
  const lookOf = useLookOf(v.agents)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [unfolded, setUnfolded] = useState(false)
  const agent = v.agents.find(a => a.id === n.to)
  const send = async () => {
    if (!text.trim() || busy) return
    setBusy(true)
    const r = await host().act(v.id, { op: 'answer', note: n.id, text }).finally(() => setBusy(false))
    if (r.error) return setError(r.error)
    setError('')
    setText('')
  }
  const face = (by: string) =>
    by === 'you' ? (
      <span className="face you">{Array.from(t('You'))[0]?.toUpperCase()}</span>
    ) : (
      <AgentFace name={nameOf(by)} look={lookOf(by)} />
    )
  const open = n.status !== 'done'
  const sg = n.suggest
  const deciding = sg && (sg.state === 'open' || sg.state === 'trying')
  const decide = async (op: 'try-suggestion' | 'keep-suggestion' | 'dismiss-suggestion') => {
    if (busy) return
    setBusy(true)
    const r = await host()
      .act(v.id, op === 'dismiss-suggestion' ? { op, note: n.id, why: text } : { op, note: n.id })
      .finally(() => setBusy(false))
    if (r.error) return setError(r.error)
    setError('')
    if (op === 'dismiss-suggestion') setText('')
  }
  const frame = sg ? studioFileUrl(v, n.frame) : null
  const sgBefore = sg?.state === 'trying' ? passBefore(v.passes, n.id) : undefined
  // a note can move to another agent while it's open, or whenever the one it went to can't be reached
  const others = live.filter(a => a.id !== n.to)
  const movable = open && others.length > 0
  // the cuts Studio kept around this note's batch: what it was sent on, and what came back
  const before = n.batch ? passBefore(v.passes, n.batch) : undefined
  const after = n.batch ? passAfter(v.passes, n.batch) : undefined
  // a closed thread folds to one line, so a long list stays readable; opened, it can fold again
  const closed = !open && !deciding
  const last = n.thread?.at(-1)
  if (closed && !unfolded)
    return (
      <button
        className={'thread folded' + (n.by ? ' theirs' : '') + (sg ? ' suggestion' : '')}
        aria-expanded={false}
        title={last ? `${last.by === 'you' ? t('You') : nameOf(last.by)}: ${last.text}` : n.text}
        onClick={() => setUnfolded(true)}
      >
        {face(n.by ?? 'you')}
        <span className="text grow">{n.text}</span>
        {sg ? <span className={`st sg-${sg.state}`}>{suggestWord(sg.state)}</span> : <span className="st done">{t('done')}</span>}
      </button>
    )
  return (
    <div className={'thread' + (n.by ? ' theirs' : '') + (sg ? ' suggestion' : '')}>
      <div className={'said' + (n.by ? '' : ' mine')}>
        {face(n.by ?? 'you')}
        <div className="grow">
          <div className="who">
            <b>{n.by ? nameOf(n.by) : t('You')}</b> <span className="dim">{ago(n.created)}</span>
            {n.by ? null : <span className={`st ${n.status}`}>{n.status === 'done' ? t('done') : n.status === 'opened' ? t('agent is on it') : t('sent')}</span>}
            {sg ? <span className={`st sg-${sg.state}`}>{suggestWord(sg.state)}</span> : null}
            {closed ? (
              <button className="ghost fold" aria-expanded={true} onClick={() => setUnfolded(false)}>
                {t('Show less')}
              </button>
            ) : null}
          </div>
          <div className="text">{n.text}</div>
          {frame ? (
            <button className="sg-frame" title={t('Go there')} disabled={!onJump} onClick={() => onJump?.(n)}>
              <img src={frame} alt="" loading="lazy" />
              {n.mark ? (
                <svg viewBox={`0 0 ${n.mark.w} ${n.mark.h}`} preserveAspectRatio="none" aria-hidden="true">
                  <Shape m={n.mark} />
                </svg>
              ) : null}
            </button>
          ) : null}
          {n.film || !onJump ? (
            // the whole film is nowhere to go
            <span className="anchor flat">
              <Ic n="pin" s={11} />
              {where(v, n)}
            </span>
          ) : (
            <button className="anchor" title={t('Go there')} onClick={() => onJump(n)}>
              <Ic n="pin" s={11} />
              {where(v, n)}
            </button>
          )}
          {n.marks && n.marks.length > 1 ? (
            <ol className="mark-list" aria-label={t('Marks')}>
              {n.marks.map(m => {
                const f = typeof m.t === 'number' && n.fps ? clipFrame(m.t, n.fps) : undefined
                return (
                  <li key={m.n}>
                    <button className="anchor" disabled={!onMark} title={!onMark ? undefined : m.t !== undefined ? t('Show this frame') : t('Review it on the shelf')} onClick={() => onMark?.(m)}>
                      <span className="mark-num">{m.n}</span>
                      {toolWord(m.mark.tool)}
                      {f !== undefined ? <span className="dim">{t('frame {f}', { f })}</span> : typeof m.t === 'number' ? <span className="dim">{`${m.t.toFixed(2)} s`}</span> : null}
                    </button>
                  </li>
                )
              })}
            </ol>
          ) : null}
        </div>
      </div>
      {(n.thread ?? []).map((x, i) => (
        <div className={'said' + (x.by === 'you' ? ' mine' : '')} key={i}>
          {face(x.by)}
          <div className="grow">
            <div className="who">
              <b>{x.by === 'you' ? t('You') : nameOf(x.by)}</b> <span className="dim">{ago(x.t)}</span>
              {x.done ? <span className="st done">{t('closed it')}</span> : null}
            </div>
            <div className="text">{x.text}</div>
          </div>
        </div>
      ))}
      {before && after && onCompare ? (
        <button className="ghost compare-ba" onClick={() => onCompare(before.id, after.id, (n.cutFrames as [number, number] | undefined) ?? [0, 0])}>
          <Ic n="compare" s={13} />
          {t('Compare before and after')}
        </button>
      ) : null}
      {sg?.state === 'trying' ? (
        <div className="dim small sg-note">
          {sg.stale ? t('The plan changed after you tried it, so dismissing it leaves the plan as it is.') : t('Trying it in the Working Cut. Keep it, or Undo puts the plan back.')}
        </div>
      ) : null}
      {sg?.state === 'dismissed' && sg.stayed ? <div className="dim small sg-note">{t('The plan changed after you tried it, so its change stays in the plan.')}</div> : null}
      {deciding ? (
        <div className="row sg-actions">
          {sg.state === 'trying' && sgBefore && onCompare ? (
            <button className="ghost" onClick={() => onCompare(sgBefore.id, 'working', (n.cutFrames as [number, number] | undefined) ?? [0, 0])}>
              <Ic n="compare" s={13} />
              {t('Compare before and after')}
            </button>
          ) : sg.state === 'open' && sg.plan && !v.home ? (
            <button className="ghost blue" disabled={busy} onClick={() => void decide('try-suggestion')}>
              {t('Try it')}
            </button>
          ) : null}
          <span className="grow" />
          <button className="ghost" disabled={busy} title={text.trim() ? t('Dismiss it and send what you wrote') : undefined} onClick={() => void decide('dismiss-suggestion')}>
            {sg.state === 'trying' && !sg.stale ? t('Undo') : t('Dismiss')}
          </button>
          {sg.plan ? (
            <button className="on blue" disabled={busy} onClick={() => void decide('keep-suggestion')}>
              {t('Keep it')}
            </button>
          ) : null}
        </div>
      ) : null}
      {open && !n.by && n.status === 'sent' ? (
        <div className="dim small deliver">
          {n.delivery ?? ''}
          {agent && !agent.live ? ` ${t('{name} only sees this when it next checks Studio.', { name: agent.name })}` : ''}
        </div>
      ) : null}
      {movable && !v.home ? (
        <label className="row move dim small">
          <span>{t('Move to')}</span>
          <select
            value=""
            onChange={e => {
              const to = e.target.value
              if (to) void host().act(v.id, { op: 'reassign', note: n.id, to }).then(r => setError(r.error ?? ''))
            }}
          >
            <option value="" disabled>
              {agent?.name ?? t('pick an agent')}
            </option>
            {others.map(a => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {n.to ? (
        <div className="answer">
          <textarea
            rows={1}
            value={text}
            disabled={busy}
            aria-label={t('Answer {name}', { name: agent?.name ?? nameOf(n.to) })}
            placeholder={closed ? t('Answer to open it again') : t('Answer {name}', { name: agent?.name ?? nameOf(n.to) })}
            onChange={e => setText(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.shiftKey) (e.preventDefault(), void send())
            }}
          />
          {error ? <div className="stale">{error}</div> : null}
        </div>
      ) : null}
    </div>
  )
}

/** The edge of the side panel: dragged, the panel takes that width (a full chat needs more room); a double click puts it back. */
function SideGrip({ onWidth }: { onWidth: (w: number | null) => void }) {
  // a drag under way ends with the panel too (the production closed, the panel hidden): no cursor or lock left behind
  const ending = useRef<(() => void) | null>(null)
  useEffect(() => () => ending.current?.(), [])
  const drag = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    const el = e.currentTarget
    el.setPointerCapture(e.pointerId)
    document.body.classList.add('sizing-side')
    const move = (m: PointerEvent) => onWidth(sideWidth(window.innerWidth - m.clientX, window.innerWidth))
    const up = () => {
      ending.current = null
      document.body.classList.remove('sizing-side')
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
      el.removeEventListener('pointercancel', up)
    }
    ending.current = up
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)
  }
  return (
    <div
      className="side-grip"
      role="separator"
      aria-orientation="vertical"
      aria-label={t('Resize the side panel')}
      title={t('Drag to resize. Double-click for the usual width.')}
      onPointerDown={drag}
      onDoubleClick={() => onWidth(null)}
    />
  )
}

/** The side panel's width within what the window leaves the Stage: 300 px up to 60% of the window, at most 960. */
export function sideWidth(w: number, windowWidth: number): number {
  return Math.round(Math.max(300, Math.min(w, Math.min(960, windowWidth * 0.6))))
}

/**
 * The Room's conversation with an agent Studio runs (Claude Code, Codex): what the person said, what the agent said
 * in its own words, and a line for what Studio sent it; the box sends the person's words as its next turn.
 */
function AgentChat({ v, agent }: { v: StudioView; agent: AgentView }) {
  const lookOf = useLookOf(v.agents)
  const lines = v.chats?.[agent.id] ?? []
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  const box = useRef<HTMLDivElement>(null)
  const atEnd = useRef(true)
  const last = lines[lines.length - 1]
  useEffect(() => {
    const el = box.current
    if (el && atEnd.current) el.scrollTop = el.scrollHeight
  }, [lines.length, last?.t, agent.state])
  const send = async () => {
    const words = text.trim()
    if (!words) return
    setText('')
    atEnd.current = true
    const r = await host().act(v.id, { op: 'chat-say', agent: agent.id, text: words })
    const failed = r.error ?? (r.ok && (r.ok as { ok?: boolean; why?: string }).ok === false ? ((r.ok as { why?: string }).why ?? t('It wasn’t sent.')) : '')
    if (failed) (setError(failed), setText(current => current || words))
    else setError('')
  }
  return (
    <div className="agent-chat">
      <div className="chat-lines feed" ref={box} aria-label={t('Your conversation with {name}', { name: agent.name })} onScroll={e => (atEnd.current = e.currentTarget.scrollHeight - e.currentTarget.scrollTop - e.currentTarget.clientHeight < 40)}>
        {lines.length ? null : <div className="dim empty">{t('Tell {name} what you want. It answers here.', { name: agent.name })}</div>}
        {lines.map((l, i) =>
          l.by === 'studio' ? (
            <div key={i} className="chat-line said-by-studio dim small">
              {l.text}
            </div>
          ) : (
            <div key={i} className={'said' + (l.by === 'you' ? ' mine' : '')}>
              {l.by === 'you' ? (
                <span className="face you">{Array.from(t('You'))[0]?.toUpperCase()}</span>
              ) : (
                <AgentFace name={agent.name} look={lookOf(agent.id)} />
              )}
              <div className="grow">
                <div className="who">
                  <b>{l.by === 'you' ? t('You') : agent.name}</b> <span className="dim">{ago(l.t)}</span>
                </div>
                <div className="text">{l.text}</div>
              </div>
            </div>
          )
        )}
        {agent.state === 'working' ? <div className="chat-line working dim small">{agent.status || t('{name} is working…', { name: agent.name })}</div> : null}
      </div>
      <div className="send talk">
        {error ? <div className="stale">{error}</div> : null}
        <textarea
          rows={2}
          value={text}
          aria-label={t('Message {name}', { name: agent.name })}
          placeholder={t('Message {name}. Enter sends', { name: agent.name })}
          onChange={e => setText(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.shiftKey) (e.preventDefault(), void send())
          }}
        />
      </div>
    </div>
  )
}

/** The Studio window says where a film chat's frame sits, as the main window does for a docked chat. */
const tellStudio: TellFrameAt = (frameId, at) => host().frameAt?.(frameId, at)

/**
 * Tells the film chat's page whether the Room is on screen, so it notifies, and counts nothing read, while it isn't.
 * The main window's tellDockedShown, here because components/DockedChat.tsx brings the main window's kept hosts with it.
 */
function tellShown(frame: HTMLElement | null, shown: boolean): void {
  const page = frame as (HTMLElement & { send(channel: string, ...args: unknown[]): unknown }) | null
  try {
    page?.send(IPC.dockedShown, shown)
  } catch {
    // Not attached yet: dom-ready tells it.
  }
}

/**
 * A Hermes bot's chat for this film, as Conduit's own chat page docked here: the same messages and composer as
 * Conduit's chats (attachments, voice, slash commands, the model, Stop, approvals). Studio makes the chat the first
 * time, with the handoff from the chat the bot worked from before.
 */
function FilmChat({ v, agent, shown }: { v: StudioView; agent: AgentView; shown: boolean }) {
  const [url, setUrl] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [tries, setTries] = useState(0)
  useEffect(() => {
    let gone = false
    setError('')
    void host()
      .act(v.id, { op: 'chat-open', agent: agent.id })
      .then(r => {
        if (gone) return
        if (r.error) (setUrl(null), setError(r.error))
        else if (r.ok && typeof (r.ok as { url?: unknown }).url === 'string') setUrl((r.ok as { url: string }).url)
      })
    return () => {
      gone = true
    }
  }, [v.id, agent.id, agent.chat, agent.live, tries])
  // a page that can't load (Conduit left that dashboard meanwhile) says so, with Try again
  const view = useRef<HTMLElement | null>(null)
  useEffect(() => {
    const el = view.current
    if (!el || !url) return
    const failed = (e: Event) => {
      const f = e as Event & { errorCode?: number; isMainFrame?: boolean }
      if (f.isMainFrame === false || f.errorCode === -3) return
      setUrl(null)
      setError(t('{name}’s chat didn’t open.', { name: agent.name }))
    }
    el.addEventListener('did-fail-load', failed)
    return () => el.removeEventListener('did-fail-load', failed)
  }, [url, agent.name])
  // the chat's Browser panel lays its page beside the chat here, so the bot's tab draws and its hands reach it
  useFrameAt(view, tellStudio)
  // kept while Your changes shows or the panel is folded, the page hears so: as it loads, when it asks, and as the
  // Room shows or goes (the main window tells its docked chat the same)
  const shownNow = useRef(shown)
  shownNow.current = shown
  useEffect(() => {
    const el = view.current
    if (!el || !url) return
    const tell = () => tellShown(el, shownNow.current)
    const heard = (e: Event) => {
      const { channel, args } = e as Event & { channel?: string; args?: unknown[] }
      if (channel === IPC.dockedToPane && args?.[0] === 'ask') tell()
    }
    el.addEventListener('dom-ready', tell)
    el.addEventListener('ipc-message', heard)
    return () => {
      el.removeEventListener('dom-ready', tell)
      el.removeEventListener('ipc-message', heard)
    }
  }, [url])
  useEffect(() => {
    if (url) tellShown(view.current, shown)
  }, [url, shown])
  // a chat that failed while kept away opens again as the Room comes back, as it did when the frame went with the tab
  const failedAway = useRef(false)
  useEffect(() => {
    if (!shown) failedAway.current ||= !!error
    else if (failedAway.current) {
      failedAway.current = false
      if (error) setTries(n => n + 1)
    }
  }, [shown, error])
  if (url) return <webview ref={view} className="film-chat" {...WEBVIEW_POPUPS} src={url} />
  return (
    <div className="film-chat waiting">
      {error ? (
        <>
          <div className="stale">{error}</div>
          <button onClick={() => setTries(n => n + 1)}>{t('Try again')}</button>
        </>
      ) : (
        <div className="dim">{t('Opening {name}’s chat for this film…', { name: agent.name })}</div>
      )}
    </div>
  )
}
