import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { t } from '@shared/i18n'
import type { Bot } from '../state/bots'
import { CREATABLE, DONE_WINDOW_DAYS, MOVABLE, PRIORITIES, ageText, blockGroupOf, blockGroupTitle, blockGroups, blockedWait, blockersFinished, foldLanes, recentDone, columnTitle, eventPayloadText, kanbanWord, matchesTask, priorityTitle, sizeText, type KanbanAttachment, type KanbanBoardRow, type KanbanRun, type KanbanTask, type KanbanTaskDetail } from '../state/kanban'
import { useKanban } from '../state/useKanban'
import { timeLabel } from '../state/chats'
import { Markdown } from './Markdown'
import { Icon } from './icons'
import { ask } from '../state/dialogs'
import { Select, SelectGroup } from './Select'
import type { MixedTile } from '../state/botOrder'
import type { HostBadge } from '../state/keptHosts'
import { HostBadgeMark } from './CombinedDashboards'
import { useBoardScroll } from '../state/useBoardScroll'
import { useFittedMenu } from '../state/menuFit'
import { useListMotion } from '../state/listMotion'
import { DragOverlay, pointerWithin, useDraggable, useDroppable } from '@dnd-kit/core'
import { DragArea } from './Sortable'

interface Props {
  connected: boolean
  bots: Bot[] | null
  /** Every combined dashboard's profiles: their dashboards' boards join the picker, and a far board's assignees are its own. */
  tiles?: readonly MixedTile[]
  /** A dashboard's badge, by its URL (this one's included). */
  hostBadge?: (host: string | null) => HostBadge | null
  /** The Board | Scheduled switch, for the header. */
  segment: ReactNode
  /** A task to open, on this dashboard's board by its slug: a chat's Kanban task, from its line. */
  focus?: TaskFocus | null
  /** The focus was opened: the ask is spent, so a later visit to Board doesn't open it again. */
  onFocused?: () => void
}

/** A board in the picker: its tasks, and how many of them wait in Blocked. */
const boardTitle = (row: KanbanBoardRow) => `${row.name} (${row.total})${row.blocked ? ` · ${t('{count} blocked', { count: row.blocked })}` : ''}`

/** A task to open on Board; `n` counts the asks, so asking for the same task again opens it again. Spent once opened (`onFocused`). */
export interface TaskFocus {
  slug: string
  id: string
  n: number
}

/** The picker's value for a board: its dashboard (none for this one), then its slug. */
const boardValue = (host: string | null, slug: string) => `${host ?? ''}\n${slug}`

/** Assigned to's choices that aren't a person: everyone's tasks, and the unassigned ones. */
const ANYONE = '\u0000anyone'
const NOBODY = '\u0000nobody'

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

/**
 * Tasks > Board, after the phone's Kanban: the board's lanes side by side,
 * each card its title, who has it and how it's going. A card opens its task
 * on the right: details, the latest summary, comments, and moving,
 * assigning, reprioritizing or deleting it. Drag a card to a lane to move it,
 * or right-click it for the phone's card menu.
 *
 * The lanes run wider than the window, so the chips above them bring a lane
 * into view (the phone's jump bar), the wheel and a grab on empty board space
 * move it sideways, and a card dragged to the edge rolls the board on.
 */
export function KanbanBoard({ connected, bots: ownBots, tiles = [], hostBadge, segment, focus, onFocused }: Props) {
  const farHosts = useMemo(() => [...new Set(tiles.filter(tile => !tile.own).map(tile => tile.host))], [tiles])
  const kanban = useKanban(connected, true, farHosts)
  const shownList = kanban.lists.find(list => list.host === kanban.host)
  const shownBoard = shownList?.boards.find(row => (kanban.slug ? row.slug === kanban.slug : row.current))
  const shownBadge = kanban.lists.length > 1 ? (hostBadge?.(kanban.host) ?? null) : null
  // Tasks in Blocked on this dashboard's boards other than the one shown.
  const blockedElsewhere = (kanban.lists[0]?.boards ?? []).reduce((sum, row) => sum + (kanban.host || row !== shownBoard ? (row.blocked ?? 0) : 0), 0)
  // A far board's people are its own dashboard's profiles.
  const bots = useMemo(
    () => (kanban.host ? tiles.filter(tile => !tile.own && tile.host === kanban.host).map(tile => tile.bot) : ownBots),
    [kanban.host, tiles, ownBots]
  )
  const [query, setQuery] = useState('')
  const [openId, setOpenId] = useState<string | null>(null)
  const [composing, setComposing] = useState(false)
  const [note, setNote] = useState<{ text: string; tone: 'error' | 'info' } | null>(null)
  // The card being dragged: it follows the pointer and the lanes it can go to light up under it.
  const [lifted, setLifted] = useState<KanbanTask | null>(null)
  const [menu, setMenu] = useState<{ task: KanbanTask; x: number; y: number } | null>(null)
  const menuFit = useFittedMenu(menu)
  const lanesRef = useRef<HTMLDivElement | null>(null)

  /**
   * The confirmation this page has up, if any. `DialogHost` sits outside the Shell that remounts this page
   * on a dashboard switch, so an open dialog would outlive the page that asked it; answering it later
   * would run the delete on neither board and swallow its failure on the unmounted page (issue 1458,
   * the same shape as Settings in #1359). So the dialog dies with the page, as `dialogs.ts` asks of
   * every question (#1241, #1295, #1322).
   */
  const asking = useRef<AbortController | null>(null)
  useEffect(() => () => asking.current?.abort(), [])
  /** `ask` with this page's signal: the promise answers false if the page went away first. */
  const confirm = async (text: string, options: { confirm?: string; destructive?: boolean } = {}) => {
    asking.current?.abort()
    const mine = new AbortController()
    asking.current = mine
    try {
      return await ask(text, { ...options, signal: mine.signal })
    } finally {
      if (asking.current === mine) asking.current = null
    }
  }

  // Assigned to: anyone, one person, or nobody.
  const [who, setWho] = useState(ANYONE)
  // Empty lanes opened from the strip or the Lanes menu; the rest stay folded until a card lands in them. An open
  // empty lane's fold button puts it back, and leaving the board (this view goes) folds them all, as on the phone.
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set())
  // Done shows the last week until Show all.
  const [allDone, setAllDone] = useState(false)
  const [lanesOpen, setLanesOpen] = useState(false)
  const lanesMenuRef = useRef<HTMLDivElement | null>(null)
  // A lane to bring to the leading edge once it's on the board (one just opened from the strip is drawn first).
  const [jump, setJump] = useState<{ name: string; n: number } | null>(null)

  const botTitle = (name?: string) => (name ? bots?.find(b => b.name === name)?.title ?? name : t('Unassigned'))
  const searching = query.trim() !== ''
  // Search or the Assigned to filter: a lane they empty says so, not that the board has nothing.
  const filtering = searching || who !== ANYONE
  const columns = useMemo(
    () =>
      (kanban.board?.columns ?? []).map(column => ({
        ...column,
        tasks: column.tasks.filter(task => matchesTask(task, query) && (who === ANYONE || (who === NOBODY ? !task.assignee : task.assignee === who)))
      })),
    [kanban.board, query, who]
  )
  const { shown, folded } = useMemo(() => foldLanes(columns, opened), [columns, opened])
  // The lanes container goes away while the board is unavailable, so its key changes then too.
  const laneKey = kanban.unavailable ? '' : shown.map(column => column.name).join(' ')
  const scroll = useBoardScroll(lanesRef, laneKey)
  const { jumpTo } = scroll
  useEffect(() => {
    if (!jump) return
    const index = shown.findIndex(column => column.name === jump.name)
    if (index >= 0) jumpTo(index)
    setJump(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jump, laneKey, jumpTo])
  // The Lanes menu closes on a click outside it or Escape.
  useEffect(() => {
    if (!lanesOpen) return
    const onDown = (e: MouseEvent) => {
      if (!lanesMenuRef.current?.contains(e.target as Node)) setLanesOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopImmediatePropagation()
      setLanesOpen(false)
    }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [lanesOpen])
  // A card that changes column glides there (docs/design/animation-libraries.md).
  useListMotion(lanesRef)
  const openTask = kanban.board?.columns.flatMap(c => c.tasks).find(task => task.id === openId) ?? null
  const assignees = useMemo(() => {
    const names = new Set([...(kanban.board?.assignees ?? []), ...(bots ?? []).map(b => b.name)])
    return [...names].sort((a, b) => botTitle(a).localeCompare(botTitle(b)))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kanban.board, bots])

  async function move(task: KanbanTask, status: string) {
    if (task.status === status) return
    setNote(null)
    try {
      await kanban.patch(task, { status })
    } catch (e) {
      // Hermes won't close a task without word of what was done.
      const needsSummary = status === 'done' && /summary/i.test(message(e))
      setNote({
        text: needsSummary
          ? t('Hermes needs a note on what was done before {title} can be marked done. Open the task, write it, and choose Mark done.', { title: task.title })
          : t('Couldn’t move {title}: {reason}', { title: task.title, reason: message(e) }),
        tone: 'error'
      })
    }
  }

  useEffect(() => {
    if (!menu) return
    const close = () => setMenu(null)
    // Escape closes the menu only, not the task panel open beside it: this runs first and keeps it.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopImmediatePropagation()
      close()
    }
    window.addEventListener('click', close)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('blur', close)
    return () => {
      window.removeEventListener('click', close)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('blur', close)
    }
  }, [menu])

  // A menu, an open task or a new task begun on one board never acts on another (another dashboard's included).
  useEffect(() => setMenu(null), [kanban.slug, kanban.host, kanban.unavailable])
  // A task belongs to its board: picking another closes its panel, so nothing in it (an attachment's Save) acts on the wrong board.
  const openedOn = useRef(`${kanban.host ?? ''}\n${kanban.slug ?? ''}`)
  useEffect(() => {
    const key = `${kanban.host ?? ''}\n${kanban.slug ?? ''}`
    if (openedOn.current === key) return
    openedOn.current = key
    setOpenId(null)
    setComposing(false)
  }, [kanban.slug, kanban.host])
  // Another board starts folded and filtered afresh: its people and its empty lanes are its own. With no board
  // picked that includes another client changing which board Hermes calls current.
  const viewOf = `${kanban.host ?? ''}\n${kanban.slug ?? shownBoard?.slug ?? ''}`
  const viewOn = useRef(viewOf)
  useEffect(() => {
    if (viewOn.current === viewOf) return
    viewOn.current = viewOf
    setOpened(new Set())
    setAllDone(false)
    setWho(ANYONE)
  }, [viewOf])
  // A chat's task: its board, then the task, after the effect above has closed whatever the last board had open.
  const focused = useRef(0)
  const { pickBoard } = kanban
  useEffect(() => {
    if (!focus || focused.current === focus.n) return
    if (kanban.host !== null || kanban.slug !== focus.slug) {
      pickBoard(focus.slug, null)
      return
    }
    focused.current = focus.n
    setComposing(false)
    setOpenId(focus.id)
    onFocused?.()
  }, [focus, kanban.host, kanban.slug, pickBoard, onFocused])
  // With no board picked, the board is whatever Hermes calls current, which another client can change:
  // a menu whose task left the board read closes rather than act on the new one.
  useEffect(() => {
    if (menu && !kanban.board?.columns.some(column => column.tasks.some(task => task.id === menu.task.id))) setMenu(null)
  }, [kanban.board, menu])

  function copy(text: string, done: string) {
    navigator.clipboard.writeText(text).then(
      () => setNote({ text: done, tone: 'info' }),
      e => setNote({ text: message(e), tone: 'error' })
    )
  }

  async function archive(task: KanbanTask) {
    setNote(null)
    try {
      await kanban.patch(task, { status: 'archived' })
    } catch (e) {
      setNote({ text: message(e), tone: 'error' })
    }
  }

  async function remove(task: KanbanTask) {
    if (!(await confirm(`${t('Delete task?')}\n\n${t('This removes {title} from the board for good.', { title: task.title })}`, { confirm: t('Delete'), destructive: true }))) return
    setNote(null)
    try {
      await kanban.remove(task)
      setOpenId(id => (id === task.id ? null : id))
    } catch (e) {
      setNote({ text: message(e), tone: 'error' })
    }
  }

  function endDrag() {
    setLifted(null)
    scroll.stopEdge()
  }

  /** Brings a lane to the board's leading edge, opening it first when it's folded into the strip. */
  function showLane(name: string) {
    setLanesOpen(false)
    if (!shown.some(column => column.name === name)) setOpened(was => new Set(was).add(name))
    setJump({ name, n: Date.now() })
  }

  /** Folds an empty lane opened from the strip or the Lanes menu back into the strip. */
  function foldLane(name: string) {
    setOpened(was => {
      const next = new Set(was)
      next.delete(name)
      return next
    })
  }

  const cardBody = (task: KanbanTask, lane: string) => {
    const about = (lane !== 'todo' ? task.latestSummary : undefined) ?? task.body
    const since = lane === 'running' ? task.startedAt : task.createdAt
    return (
      <>
        <span className="card-title">{task.title}</span>
        {about ? <span className="card-summary">{about}</span> : null}
        <span className="card-meta">
          <span className="card-who">
            <span className="card-avatar" aria-hidden="true">
              {botTitle(task.assignee).charAt(0).toUpperCase()}
            </span>
            {botTitle(task.assignee)}
          </span>
          <span className="spacer" />
          {task.priority > 0 ? <span className={`card-priority p${Math.min(task.priority, 3)}`}>{priorityTitle(task.priority)}</span> : null}
          {task.progress ? (
            <span className="card-count">
              <Icon name="check" />
              {`${task.progress.done}/${task.progress.total}`}
            </span>
          ) : null}
          {task.commentCount ? (
            <span className="card-count">
              <Icon name="chats" />
              {task.commentCount}
            </span>
          ) : null}
          {task.warnings ? <span className="card-warning">⚠ {task.warnings}</span> : null}
          {since ? <span className="card-age">{ageText(since)}</span> : null}
        </span>
      </>
    )
  }

  // Done is history: one line a card, a tick and the title.
  const doneBody = (task: KanbanTask) => (
    <span className="card-done">
      <Icon name="check" />
      <span>{task.title}</span>
    </span>
  )

  const card = (task: KanbanTask, lane: string) => (
    <BoardCard
      key={task.id}
      task={task}
      lane={lane}
      open={task.id === openId}
      lifted={lifted?.id === task.id}
      onMenu={(x, y) => setMenu({ task, x, y })}
      onOpen={() => {
        setComposing(false)
        setOpenId(task.id)
      }}
    >
      {lane === 'done' ? doneBody(task) : cardBody(task, lane)}
    </BoardCard>
  )

  function laneCards(column: { name: string; tasks: KanbanTask[] }) {
    if (!column.tasks.length) return <div className="lane-empty meta">{filtering ? '—' : t('No tasks')}</div>
    if (column.name === 'blocked') {
      const groups = blockGroups(column.tasks)
      if (!groups) return column.tasks.map(task => card(task, column.name))
      return groups.map(row => (
        <Fragment key={row.group}>
          <div className="lane-group">
            <span>{blockGroupTitle(row.group)}</span>
            <span className="meta">{row.tasks.length}</span>
          </div>
          {row.tasks.map(task => card(task, column.name))}
        </Fragment>
      ))
    }
    if (column.name === 'done' && !searching) {
      const recent = allDone ? column.tasks : recentDone(column.tasks)
      const more = column.tasks.length - recent.length
      return (
        <>
          <div className="lane-group">
            <span>{allDone ? t('All done') : t('Last {count} days', { count: DONE_WINDOW_DAYS })}</span>
          </div>
          {recent.map(task => card(task, column.name))}
          {!recent.length ? <div className="lane-empty meta">{t('Nothing finished in the last {count} days.', { count: DONE_WINDOW_DAYS })}</div> : null}
          {more > 0 ? (
            <button className="link lane-more" onClick={() => setAllDone(true)}>
              {t('Show all {count}', { count: column.tasks.length })}
            </button>
          ) : allDone && recentDone(column.tasks).length < column.tasks.length ? (
            <button className="link lane-more" onClick={() => setAllDone(false)}>
              {t('Show the last {count} days', { count: DONE_WINDOW_DAYS })}
            </button>
          ) : null}
        </>
      )
    }
    return column.tasks.map(task => card(task, column.name))
  }

  const count = (name: string) => columns.find(column => column.name === name)?.tasks.length ?? 0

  return (
    <main aria-label={t('Board')} className="board">
      <div className="board-main">
      <div className="board-head">
        {segment}
        {kanban.lists.reduce((n, list) => n + list.boards.length, 0) > 1 ? (
          <Select
            className="board-picker"
            aria-label={blockedElsewhere ? `${t('Board')}, ${t('{count} blocked', { count: blockedElsewhere })}` : t('Board')}
            value={boardValue(kanban.host, kanban.slug ?? shownBoard?.slug ?? '')}
            // With more than one dashboard's boards, the field names the board's dashboard by its badge.
            // A blocked task on another board puts a dot on it, so the rail's dot leads there.
            shownLabel={shownBadge || blockedElsewhere ? (
              <span className="board-picker-name">
                {shownBadge ? <HostBadgeMark badge={shownBadge} /> : null}
                {shownBoard ? `${shownBoard.name} (${shownBoard.total})` : null}
                {blockedElsewhere ? <span className="wait-dot" aria-hidden="true" /> : null}
              </span>
            ) : undefined}
            onChange={picked => {
              const at = picked.indexOf('\n')
              kanban.pickBoard(picked.slice(at + 1) || null, picked.slice(0, at) || null)
            }}
          >
            {kanban.lists.length > 1
              ? kanban.lists.map(list => {
                  const badge = hostBadge?.(list.host) ?? null
                  return (
                    <SelectGroup
                      key={list.host ?? ''}
                      id={list.host ?? ''}
                      label={
                        <>
                          {badge ? <HostBadgeMark badge={badge} /> : null}
                          {badge?.name ?? ''}
                        </>
                      }
                    >
                      {list.boards.map(row => (
                        <option key={row.slug} value={boardValue(list.host, row.slug)}>
                          {boardTitle(row)}
                        </option>
                      ))}
                    </SelectGroup>
                  )
                })
              : kanban.lists[0].boards.map(row => (
                  <option key={row.slug} value={boardValue(null, row.slug)}>
                    {boardTitle(row)}
                  </option>
                ))}
          </Select>
        ) : null}
        <label className="chatlist-search board-search">
          <Icon name="search" />
          <span className="sr-only">{t('Search tasks')}</span>
          <input value={query} onChange={e => setQuery(e.target.value)} placeholder={t('Search tasks')} />
        </label>
        {kanban.board ? (
          <Select
            className="board-picker board-who"
            aria-label={t('Assigned to')}
            value={who}
            shownLabel={
              <span className="board-picker-name">
                <span className="meta">{t('Assigned to')}</span>
                {who === ANYONE ? t('Anyone') : who === NOBODY ? t('Unassigned') : botTitle(who)}
              </span>
            }
            onChange={setWho}
          >
            <option value={ANYONE}>{t('Anyone')}</option>
            {assignees.map(name => (
              <option key={name} value={name}>
                {botTitle(name)}
              </option>
            ))}
            <option value={NOBODY}>{t('Unassigned')}</option>
          </Select>
        ) : null}
        {kanban.board ? (
          <div className="board-lanes-menu" ref={lanesMenuRef}>
            <button className="board-picker board-lanes-button" aria-haspopup="menu" aria-expanded={lanesOpen} onClick={() => setLanesOpen(open => !open)}>
              <span className="meta">{t('Lanes')}</span>
              {t('{shown} of {total}', { shown: shown.length, total: columns.length })}
              <Icon name="chevronDown" />
            </button>
            {lanesOpen ? (
              <div className="host-menu board-lanes-list" role="menu" aria-label={t('Lanes')}>
                {columns.map(column => {
                  const index = shown.findIndex(row => row.name === column.name)
                  return (
                    <button
                      key={column.name}
                      role="menuitem"
                      aria-label={`${columnTitle(column.name)}, ${t('{count} tasks', { count: column.tasks.length })}`}
                      aria-current={index >= 0 && scroll.inView[index] ? 'location' : undefined}
                      onClick={() => showLane(column.name)}
                    >
                      <span className={`lane-dot ${column.name}`} />
                      <span className="lane-title">{columnTitle(column.name)}</span>
                      {!MOVABLE.includes(column.name) ? <Icon name="lock" /> : null}
                      <span className="meta">{column.tasks.length}</span>
                    </button>
                  )
                })}
              </div>
            ) : null}
          </div>
        ) : null}
        <span className="spacer" />
        {kanban.board ? (
          <span className="board-totals">
            {['blocked', 'running', 'done'].map(name => (
              <button key={name} className="board-total" aria-label={`${columnTitle(name)}, ${t('{count} tasks', { count: count(name) })}`} onClick={() => showLane(name)}>
                <span className={`lane-dot ${name}`} />
                <span className="board-total-name">{columnTitle(name)}</span>
                <span className="meta">{count(name).toLocaleString()}</span>
              </button>
            ))}
          </span>
        ) : null}
        <button className="primary board-new" disabled={!connected || kanban.unavailable} onClick={() => setComposing(true)}>
          <Icon name="plus" />
          {t('New task')}
        </button>
      </div>
      {note ? (
        <div className={`model-note board-note${note.tone === 'error' ? ' error' : ''}`} role="status">
          {note.text}
          <button className="staged-remove" aria-label={t('Close')} onClick={() => setNote(null)}>
            <Icon name="close" />
          </button>
        </div>
      ) : null}
      {kanban.unavailable ? (
        <div className="needs-empty">
          <Icon name="tasks" />
          <span>{t('This Hermes has no task board.')}</span>
          <span className="meta">{t('The board comes with Hermes’ Kanban plugin. Turn it on in the Hermes dashboard to see tasks here.')}</span>
        </div>
      ) : !kanban.board ? (
        <div className="needs-empty">
          <span>{kanban.error ? t('Couldn’t load the board: {reason}', { reason: kanban.error }) : t('Loading…')}</span>
        </div>
      ) : (
        <DragArea
          collisionDetection={pointerWithin}
          // The board rolls on at its edges by its own rule (useBoardScroll), not dnd kit's.
          autoScroll={false}
          onDragStart={event => {
            setMenu(null)
            setLifted((event.active.data.current as { task?: KanbanTask } | undefined)?.task ?? null)
          }}
          onDragMove={event => {
            const start = event.activatorEvent as PointerEvent
            scroll.dragAt(start.clientX + event.delta.x)
          }}
          onDragEnd={event => {
            const task = lifted
            endDrag()
            const lane = event.over?.id as string | undefined
            if (task && lane && lane !== task.status && MOVABLE.includes(lane)) void move(task, lane)
          }}
          onDragCancel={endDrag}
        >
        <div className="board-body">
          {folded.length ? (
            <div className="board-rail" role="group" aria-label={t('Empty lanes')}>
              <span className="board-rail-title">{t('Empty')}</span>
              {folded.map(column => {
                const droppable = MOVABLE.includes(column.name)
                return (
                  <FoldedLane
                    key={column.name}
                    name={column.name}
                    label={columnTitle(column.name)}
                    droppable={droppable}
                    target={!!lifted && droppable && lifted.status !== column.name}
                    onOpen={() => showLane(column.name)}
                  />
                )
              })}
            </div>
          ) : null}
          <div className="board-lanes" ref={lanesRef}>
            {shown.map(column => {
              const droppable = MOVABLE.includes(column.name)
              return (
                <BoardLane
                  key={column.name}
                  name={column.name}
                  label={columnTitle(column.name)}
                  droppable={droppable}
                  target={!!lifted && droppable && lifted.status !== column.name}
                >
                  <div className="lane-head">
                    <span className={`lane-dot ${column.name}`} />
                    <span className="lane-title">{columnTitle(column.name)}</span>
                    {!droppable ? (
                      <span className="lane-lock" role="img" title={t('Locked')} aria-label={t('Locked')}>
                        <Icon name="lock" />
                      </span>
                    ) : null}
                    <span className="meta">{column.tasks.length.toLocaleString()}</span>
                    {!column.tasks.length ? (
                      <button className="lane-fold" aria-label={`${t('Fold into Empty')}, ${columnTitle(column.name)}`} title={t('Fold into Empty')} onClick={() => foldLane(column.name)}>
                        <Icon name="collapse" />
                      </button>
                    ) : null}
                  </div>
                  <div className="lane-cards">{laneCards(column)}</div>
                </BoardLane>
              )
            })}
            {!shown.length ? <div className="board-empty meta">{filtering ? t('No tasks match.') : t('No tasks on this board yet.')}</div> : null}
          </div>
        </div>
        <DragOverlay dropAnimation={null}>
          {lifted ? <div className={`card lifted edge-${lifted.status}${lifted.status === 'done' ? ' card-compact' : ''}`}>{lifted.status === 'done' ? doneBody(lifted) : cardBody(lifted, lifted.status)}</div> : null}
        </DragOverlay>
        </DragArea>
      )}
      </div>
      {menu ? (
        <div ref={menuFit.ref} className="host-menu row-menu card-menu" role="menu" style={menuFit.style}>
          <button
            role="menuitem"
            onClick={() => {
              setComposing(false)
              setOpenId(menu.task.id)
            }}
          >
            {t('Open')}
          </button>
          {MOVABLE.filter(status => status !== menu.task.status).map(status => (
            <button key={status} role="menuitem" disabled={!connected} onClick={() => void move(menu.task, status)}>
              {t('Move to {lane}', { lane: columnTitle(status) })}
            </button>
          ))}
          <button role="menuitem" onClick={() => copy(menu.task.id, t('Task ID copied'))}>
            {t('Copy Task ID')}
          </button>
          <button role="menuitem" onClick={() => copy(menu.task.title, t('Title copied'))}>
            {t('Copy Task Title')}
          </button>
          {menu.task.status !== 'archived' ? (
            <button role="menuitem" disabled={!connected} onClick={() => void archive(menu.task)}>
              {t('Archive')}
            </button>
          ) : null}
          <button role="menuitem" className="danger" disabled={!connected} onClick={() => void remove(menu.task)}>
            {t('Delete…')}
          </button>
        </div>
      ) : null}
      {composing ? (
        <TaskComposer
          assignees={assignees}
          defaultAssignee={kanban.defaultAssignee}
          botTitle={botTitle}
          onCancel={() => setComposing(false)}
          onCreate={async body => {
            const made = await kanban.create(body)
            setComposing(false)
            if (made.task) setOpenId(made.task.id)
            if (made.warning) setNote({ text: made.warning, tone: 'info' })
          }}
        />
      ) : openTask || openId ? (
        <TaskPanel
          key={openId!}
          id={openId!}
          task={openTask}
          assignees={assignees}
          botTitle={botTitle}
          load={kanban.detail}
          board={kanban.slug}
          touched={kanban.touched}
          onClose={() => setOpenId(null)}
          onPatch={async fields => {
            if (!openTask) return
            await kanban.patch(openTask, fields)
          }}
          onComment={async body => {
            if (openTask) await kanban.comment(openTask, body)
          }}
          onDelete={async () => {
            if (!openTask) return
            await kanban.remove(openTask)
            setOpenId(null)
          }}
        />
      ) : null}
    </main>
  )
}

export function TaskPanel({
  id,
  task,
  assignees,
  botTitle,
  load,
  board,
  touched,
  onClose,
  onPatch,
  onComment,
  onDelete,
  extra,
  pinned = false,
  closeOnOutsidePress = false
}: {
  id: string
  task: KanbanTask | null
  assignees: string[]
  botTitle: (name?: string) => string
  load: (id: string) => Promise<KanbanTaskDetail | null>
  /** The board the task is on, for its attachments' download link. */
  board: string | null
  /** The live stream's last batch: the task reads again when it touched this task or a linked task (a child's result, a blocker finishing). */
  touched: { revision: number; ids: ReadonlySet<string> }
  onClose: () => void
  onPatch: (fields: Record<string, unknown>) => Promise<void>
  onComment: (body: string) => Promise<void>
  onDelete: () => Promise<void>
  /** More in the header, beside Close: a chat's task (desktop#593) offers Open in Tasks there. */
  extra?: ReactNode
  /** `board` names the task's own board, never "whichever is current" (a chat's task, desktop#593): its attachments save without the task on a board shown. */
  pinned?: boolean
  /**
   * A primary press outside the panel closes it: the chat's panel lies over the chat (desktop#1316). Off on the
   * board, where pressing a card or a lane opens another task instead.
   */
  closeOnOutsidePress?: boolean
}) {
  const [detail, setDetail] = useState<KanbanTaskDetail | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const [reply, setReply] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [editing, setEditing] = useState<{ title: string; body: string } | null>(null)
  const [saving, setSaving] = useState<string | null>(null)
  const [attachmentError, setAttachmentError] = useState<string | null>(null)
  // The panel's tabs: Details first; Comments, Runs and Activity each a tab of their own.
  const [tab, setTab] = useState<'details' | 'comments' | 'runs' | 'activity'>('details')
  const [moreOpen, setMoreOpen] = useState(false)
  /**
   * The confirmation this panel has up, if any. It outlives the board it asks about on a dashboard
   * switch (the `DialogHost` sits outside the keyed `Shell`), so a late answer would delete on the
   * dashboard now shown and its failure would land on the unmounted board (issue 1458). So the
   * dialog dies with the panel, as `dialogs.ts` asks of every question (#1241, #1295, #1322).
   */
  const asking = useRef<AbortController | null>(null)
  useEffect(() => () => asking.current?.abort(), [])
  /** `ask` with this panel's signal: the promise answers false if the panel went away first. */
  const confirm = async (text: string, options: { confirm?: string; destructive?: boolean } = {}) => {
    asking.current?.abort()
    const mine = new AbortController()
    asking.current = mine
    try {
      return await ask(text, { ...options, signal: mine.signal })
    } finally {
      if (asking.current === mine) asking.current = null
    }
  }
  const shown = task ?? detail?.task ?? null
  // The last live batch that touched this task or a linked task (a child or a parent); an unrelated batch keeps it, so it reads nothing again.
  const lastTouched = useRef(0)
  // Tasks a batch touched before the first read came back, when the linked tasks weren't known yet.
  const touchedBeforeRead = useRef(new Set<string>())
  const touchedSeen = useRef(0)
  const missedReads = useRef(0)
  if (touched.revision !== touchedSeen.current) {
    touchedSeen.current = touched.revision
    if (!detail) touched.ids.forEach(touchedId => touchedBeforeRead.current.add(touchedId))
  }
  if (detail && touchedBeforeRead.current.size) {
    const missed = [...detail.children, ...detail.parents].some(link => touchedBeforeRead.current.has(link.id))
    touchedBeforeRead.current.clear()
    // A linked task changed while the first read was out: read once more.
    if (missed) missedReads.current += 1
  }
  if (touched.revision !== lastTouched.current && (touched.ids.has(id) || Boolean(detail && [...detail.children, ...detail.parents].some(link => touched.ids.has(link.id))))) {
    lastTouched.current = touched.revision
  }
  const touchedHere = `${lastTouched.current}:${missedReads.current}`

  async function saveAttachment(attachment: KanbanAttachment) {
    if (saving) return
    setSaving(attachment.id)
    setAttachmentError(null)
    try {
      const outcome = await window.conduit.saveKanbanAttachment(attachment.id, board, attachment.filename)
      if (outcome !== 'saved' && outcome !== 'cancelled') setAttachmentError(outcome)
    } catch (e) {
      setAttachmentError(message(e))
    } finally {
      setSaving(null)
    }
  }

  const refresh = () =>
    load(id)
      .then(next => {
        setDetail(next)
        setFailure(null)
      })
      .catch(e => setFailure(message(e)))

  // Read again when the board says the task moved on, or the live stream says something happened to it.
  useEffect(() => {
    void refresh()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, task?.status, task?.assignee, task?.commentCount, task?.latestSummary, touchedHere])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !editing) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, editing])

  // A primary press outside the panel closes it (desktop#1316): the chat's panel lies over the chat, and the chat
  // behind it is where the user goes back to. As with Escape, a draft in the edit form keeps it open, and so does a
  // typed reply: its text is the only copy until the send lands, so the same guard covers a comment in flight. Its
  // own presses, the row that opened it (`.chat-task-open`, whose click keeps the same task or opens another), a
  // select it opens (a portal that keeps its presses) and a dialog's backdrop (which stops the press before this).
  useEffect(() => {
    if (!closeOnOutsidePress) return
    const away = (e: MouseEvent) => {
      if (e.button !== 0 || editing || reply.trim()) return
      if ((e.target as Element | null)?.closest?.('.task-panel, .chat-task-open')) return
      onClose()
    }
    window.addEventListener('mousedown', away)
    return () => window.removeEventListener('mousedown', away)
  }, [closeOnOutsidePress, editing, reply, onClose])

  // The ⋯ menu closes on a click anywhere else, or on Escape, which then leaves the panel open.
  useEffect(() => {
    if (!moreOpen) return
    const close = (e: MouseEvent) => {
      if (!(e.target as Element | null)?.closest?.('.task-more')) setMoreOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopImmediatePropagation()
      setMoreOpen(false)
    }
    window.addEventListener('mousedown', close)
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('mousedown', close)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [moreOpen])

  async function run(work: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await work()
      await refresh()
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }

  if (!shown) {
    return (
      <aside className="task-panel" aria-label={t('Task')}>
        <div className="task-panel-head">
          <span className="meta">{failure ? t('Couldn’t load this task: {reason}', { reason: failure }) : t('Loading…')}</span>
          <span className="spacer" />
          {extra}
          <button className="staged-remove" aria-label={t('Close')} onClick={onClose}>
            <Icon name="close" />
          </button>
        </div>
      </aside>
    )
  }

  const blocked = shown.status === 'blocked'
  const movable = MOVABLE.includes(shown.status) || ['running', 'review', 'scheduled'].includes(shown.status)
  const group = blocked ? blockGroupOf(shown) : null
  const wait = blocked && detail ? blockedWait(detail) : null
  const question = wait && typeof wait === 'object' ? wait.question : null
  // A dependency block waits on its unfinished parents (done or archived ones are finished, as blockersFinished counts them).
  const waitingOn = detail?.parents.filter(parent => parent.status !== 'done' && parent.status !== 'archived') ?? []
  const summary = detail?.task.latestSummary ?? shown.latestSummary
  const latestSummary = summary && summary !== question ? summary : undefined
  const pill = blocked && group !== 'other' ? `${columnTitle(shown.status)} · ${blockGroupTitle(group!)}` : columnTitle(shown.status)
  const tabs: { id: typeof tab; label: string; count?: number }[] = [
    { id: 'details', label: t('Details') },
    { id: 'comments', label: t('Comments'), count: detail?.comments.length ?? shown.commentCount },
    { id: 'runs', label: t('Runs'), count: detail?.runs.length },
    { id: 'activity', label: t('Activity'), count: detail?.events.length }
  ]
  return (
    <aside className="task-panel" aria-label={shown.title}>
      <div className="task-panel-head">
        <span className={`task-pill ${shown.status}`}>
          <span className={`lane-dot ${shown.status}`} />
          {pill}
        </span>
        <span className="spacer" />
        {extra}
        <div className="task-more">
          <button className="staged-remove" aria-label={t('More')} aria-haspopup="menu" aria-expanded={moreOpen} onClick={() => setMoreOpen(open => !open)}>
            <Icon name="more" />
          </button>
          {moreOpen ? (
            <div className="host-menu task-more-menu" role="menu" onClick={() => setMoreOpen(false)}>
              <button role="menuitem" disabled={busy} onClick={() => setEditing({ title: shown.title, body: shown.body ?? '' })}>
                {t('Edit')}
              </button>
              <button role="menuitem" onClick={() => void navigator.clipboard.writeText(shown.id).catch(() => {})}>
                {t('Copy Task ID')}
              </button>
              {shown.status !== 'archived' ? (
                <button role="menuitem" disabled={busy} onClick={() => void run(() => onPatch({ status: 'archived' }))}>
                  {t('Archive')}
                </button>
              ) : null}
              <button
                role="menuitem"
                className="danger"
                disabled={busy}
                onClick={async () => {
                  if (await confirm(`${t('Delete task?')}\n\n${t('This removes {title} from the board for good.', { title: shown.title })}`, { confirm: t('Delete'), destructive: true })) void run(onDelete)
                }}
              >
                {t('Delete…')}
              </button>
            </div>
          ) : null}
        </div>
        <button className="staged-remove" aria-label={t('Close')} onClick={onClose}>
          <Icon name="close" />
        </button>
      </div>
      <div className="task-panel-scroll">
        {editing ? (
          <form
            className="task-edit"
            onSubmit={e => {
              e.preventDefault()
              const fields: Record<string, unknown> = {}
              if (editing.title.trim() && editing.title.trim() !== shown.title) fields.title = editing.title.trim()
              if (editing.body !== (shown.body ?? '')) fields.body = editing.body
              void run(async () => {
                if (Object.keys(fields).length) await onPatch(fields)
                setEditing(null)
              })
            }}
          >
            <input aria-label={t('Title')} value={editing.title} onChange={e => setEditing({ ...editing, title: e.target.value })} autoFocus />
            <textarea aria-label={t('Description')} rows={6} value={editing.body} onChange={e => setEditing({ ...editing, body: e.target.value })} />
            <div className="job-actions">
              <button type="submit" className="primary" disabled={busy || !editing.title.trim()}>
                {t('Save')}
              </button>
              <button type="button" className="secondary" onClick={() => setEditing(null)}>
                {t('Cancel')}
              </button>
            </div>
          </form>
        ) : (
          <h2 className="task-title">{shown.title}</h2>
        )}
        <dl className="task-facts">
          <dt>{t('Status')}</dt>
          <dd>
            <Select aria-label={t('Status')} value={shown.status} disabled={busy || !movable} onChange={picked => void run(() => onPatch({ status: picked }))}>
              {[...new Set([shown.status, ...MOVABLE])].map(status => (
                <option key={status} value={status} disabled={status !== shown.status && !MOVABLE.includes(status)}>
                  {columnTitle(status)}
                </option>
              ))}
            </Select>
          </dd>
          <dt>{t('Assigned to')}</dt>
          <dd>
            <Select aria-label={t('Assigned to')} value={shown.assignee ?? ''} disabled={busy} onChange={picked => void run(() => onPatch({ assignee: picked }))}>
              <option value="">{t("Parked (won't run)")}</option>
              {[...new Set([...(shown.assignee ? [shown.assignee] : []), ...assignees])].map(name => (
                <option key={name} value={name}>
                  {botTitle(name)}
                </option>
              ))}
            </Select>
          </dd>
          <dt>{t('Priority')}</dt>
          <dd>
            <Select aria-label={t('Priority')} value={shown.priority} disabled={busy} onChange={picked => void run(() => onPatch({ priority: Number(picked) }))}>
              {[...new Set([shown.priority, ...PRIORITIES])].sort().map(priority => (
                <option key={priority} value={priority}>
                  {priorityTitle(priority)}
                </option>
              ))}
            </Select>
          </dd>
          {detail?.parents.length ? (
            <>
              <dt>{t('Blocked by')}</dt>
              <dd>
                {detail.parents.map(parent => (
                  <span key={parent.id} className="task-link">
                    <span className={`lane-dot ${parent.status}`} />
                    {parent.title}
                  </span>
                ))}
              </dd>
            </>
          ) : null}
          {detail?.children.length ? (
            <>
              <dt>{t('Blocks')}</dt>
              <dd>
                {detail.children.map(child => (
                  <span key={child.id} className="task-link">
                    <span className={`lane-dot ${child.status}`} />
                    {child.title}
                  </span>
                ))}
              </dd>
            </>
          ) : null}
          {shown.createdAt ? (
            <>
              <dt>{t('Created')}</dt>
              <dd>{timeLabel(shown.createdAt)}</dd>
            </>
          ) : null}
          <dt>{t('Task ID')}</dt>
          <dd className="meta">{shown.id}</dd>
        </dl>
        <div className="task-tabs" role="tablist" aria-label={t('Task')}>
          {tabs.map(row => (
            <button key={row.id} role="tab" aria-selected={tab === row.id} className={tab === row.id ? 'on' : undefined} onClick={() => setTab(row.id)}>
              {row.label}
              {row.count ? <span className="meta">{row.count}</span> : null}
            </button>
          ))}
        </div>
        {error ? <div className="error-text">{error}</div> : null}
        {/* A read again that failed keeps what was read last on screen, and says so. */}
        {failure ? <div className="error-text">{t('Couldn’t load this task: {reason}', { reason: failure })}</div> : null}
        {tab === 'details' ? (
          <>
            {question ? (
              <section className="task-asks">
                <h3>{t('The worker asks')}</h3>
                <div className="task-body">
                  <Markdown text={question} />
                </div>
              </section>
            ) : blocked && group === 'dependency' && waitingOn.length ? (
              <section className="task-asks quiet">
                <h3>{t('Waiting on')}</h3>
                {waitingOn.map(parent => (
                  <span key={parent.id} className="task-link">
                    <span className={`lane-dot ${parent.status}`} />
                    {parent.title}
                  </span>
                ))}
              </section>
            ) : wait === 'createdBlocked' || wait === 'noReason' ? (
              <section className="task-asks quiet">
                <p>
                  {wait === 'createdBlocked'
                    ? t('This task was created Blocked. Nobody asked anything: Unblock moves it to Ready.')
                    : t('Nobody asked anything. Unblock moves it to Ready.')}
                </p>
              </section>
            ) : null}
            {blocked && detail && blockersFinished(detail) ? (
              <section className="task-asks quiet">
                <p>{t('Everything it was blocked by is done, but Hermes doesn’t lift a block an agent or a person set. Unblock moves it on.')}</p>
              </section>
            ) : null}
            {shown.lastFailureError ? (
              <section className="job-section">
                <h3>{t('Last error')}</h3>
                <p className="error-text">{shown.lastFailureError}</p>
              </section>
            ) : null}
            {shown.body && !editing ? (
              <section className="job-section">
                <h3>{t('Description')}</h3>
                <div className="task-body">
                  <Markdown text={shown.body} />
                </div>
              </section>
            ) : null}
            {latestSummary ? (
              <section className="job-section">
                <h3>{t('Latest summary')}</h3>
                <div className="task-body">
                  <Markdown text={latestSummary} />
                </div>
              </section>
            ) : null}
            {shown.result ? (
              <section className="job-section">
                <h3>{t('Result')}</h3>
                <div className="task-body">
                  <Markdown text={shown.result} />
                </div>
              </section>
            ) : null}
            {detail?.children.some(child => child.summary) ? (
              <section className="job-section">
                <h3>{t('Blocks')}</h3>
                {detail.children
                  .filter(child => child.summary)
                  .map(child => (
                    <Fragment key={child.id}>
                      <span className="task-link">
                        <span className={`lane-dot ${child.status}`} />
                        {child.title}
                      </span>
                      {/* What the child handed back (child_results), whole, as the phone's Blocks row previews it. */}
                      <div className="task-body child-result">
                        <Markdown text={child.summary!} />
                      </div>
                    </Fragment>
                  ))}
              </section>
            ) : null}
            {detail?.attachments.length ? (
              <section className="job-section">
                <h3>{t('Attachments')}</h3>
                {detail.attachments.map(attachment => (
                  <div key={attachment.id} className="task-attachment">
                    <span className="task-attachment-name">{attachment.filename}</span>
                    <span className="meta">
                      {[attachment.size !== undefined ? sizeText(attachment.size) : null, attachment.uploadedBy, attachment.createdAt ? timeLabel(attachment.createdAt) : null]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                    {/* Like the panel's other actions, Save needs the task on the board read: with no board picked, another
                        client can change Hermes' current board, and the old board's attachment would be asked of the new one. */}
                    <button
                      type="button"
                      className="secondary"
                      disabled={saving !== null || (!task && !pinned)}
                      title={task || pinned ? undefined : t('This task is no longer on the board shown.')}
                      onClick={() => void saveAttachment(attachment)}
                    >
                      {saving === attachment.id ? t('Saving…') : t('Save')}
                    </button>
                  </div>
                ))}
                {attachmentError ? <div className="error-text">{attachmentError}</div> : null}
              </section>
            ) : null}
          </>
        ) : tab === 'comments' ? (
          <section className="job-section">
            {detail?.comments.length ? (
              detail.comments.map(comment => (
                <div key={comment.id} className="task-comment">
                  <span className="meta">
                    {comment.author || '—'} · {timeLabel(comment.createdAt)}
                  </span>
                  <Markdown text={comment.body} />
                </div>
              ))
            ) : (
              <p className="meta">{detail ? t('No comments yet.') : t('Loading…')}</p>
            )}
          </section>
        ) : tab === 'runs' ? (
          <section className="job-section">
            {detail?.runs.length ? detail.runs.map(entry => <TaskRun key={entry.id} run={entry} />) : <p className="meta">{detail ? t('No runs yet.') : t('Loading…')}</p>}
          </section>
        ) : (
          <section className="job-section task-activity">
            {detail?.events.length ? (
              detail.events.map(event => {
                const payload = eventPayloadText(event.payload)
                return (
                  <div key={event.id} className="task-event">
                    <span className="meta">
                      <strong>{kanbanWord(event.kind)}</strong>
                      {event.createdAt ? ` · ${timeLabel(event.createdAt)}` : ''}
                    </span>
                    {payload ? <pre className="task-payload">{payload}</pre> : null}
                  </div>
                )
              })
            ) : (
              <p className="meta">{detail ? t('No activity yet.') : t('Loading…')}</p>
            )}
          </section>
        )}
      </div>
      <form
        className="task-reply"
        onSubmit={e => {
          e.preventDefault()
          const body = reply.trim()
          if (!body) return
          void run(async () => {
            await onComment(body)
            setReply('')
          })
        }}
      >
        <textarea
          rows={2}
          value={reply}
          aria-label={t('Reply')}
          placeholder={question ? t('Answer the question, then unblock') : t('Add a comment, or a note on what was done')}
          onChange={e => setReply(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) e.currentTarget.form?.requestSubmit()
          }}
        />
        <div className="job-actions">
          <button type="submit" className="secondary" disabled={busy || !reply.trim()}>
            {t('Add comment')}
          </button>
          {shown.status !== 'done' && shown.status !== 'archived' ? (
            <button
              type="button"
              className="secondary"
              disabled={busy}
              title={t('Closes the task, with the note as its summary of what was done.')}
              onClick={() =>
                void run(async () => {
                  const summary = reply.trim()
                  await onPatch(summary ? { status: 'done', summary } : { status: 'done' })
                  setReply('')
                })
              }
            >
              {t('Mark done')}
            </button>
          ) : null}
          <span className="spacer" />
          {blocked ? (
            <button
              type="button"
              className="primary"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  const body = reply.trim()
                  if (body) {
                    await onComment(body)
                    setReply('')
                  }
                  try {
                    await onPatch({ status: 'ready' })
                  } catch (e) {
                    throw new Error(body ? t('The reply was posted, but the task could not be unblocked. ({detail})', { detail: message(e) }) : message(e))
                  }
                })
              }
            >
              {reply.trim() ? t('Reply and unblock') : t('Unblock')}
            </button>
          ) : null}
        </div>
      </form>
    </aside>
  )
}

/** A worker run, whole: its outcome, who ran it and for how long, its error, its summary, then its metadata. */
function TaskRun({ run }: { run: KanbanRun }) {
  const failed = Boolean(run.error) || /fail|crash|error|timed_out|killed/i.test(run.outcome ?? run.status)
  const meta = [run.profile, run.stepKey, run.startedAt && run.endedAt ? ageText(run.startedAt, run.endedAt) : null, run.endedAt ?? run.startedAt ? timeLabel(run.endedAt ?? run.startedAt) : null]
    .filter(Boolean)
    .join(' · ')
  return (
    <div className="task-run">
      <span className={failed ? 'task-run-title error-text' : 'task-run-title'}>{kanbanWord(run.outcome ?? run.status) || '—'}</span>
      {meta ? <span className="meta">{meta}</span> : null}
      {run.error ? <pre className="task-payload error-text">{run.error}</pre> : null}
      {run.summary ? (
        <div className="task-body">
          <Markdown text={run.summary} />
        </div>
      ) : null}
      {run.metadata !== undefined ? (
        <details>
          <summary className="meta">{t('Details')}</summary>
          <pre className="task-payload">{JSON.stringify(run.metadata, null, 2)}</pre>
        </details>
      ) : null}
    </div>
  )
}

function TaskComposer({
  assignees,
  defaultAssignee,
  botTitle,
  onCancel,
  onCreate
}: {
  assignees: string[]
  defaultAssignee: string
  botTitle: (name?: string) => string
  onCancel: () => void
  onCreate: (body: Record<string, unknown>) => Promise<void>
}) {
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [assignee, setAssignee] = useState<string>(defaultAssignee)
  const [priority, setPriority] = useState(0)
  const [status, setStatus] = useState('ready')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function create() {
    if (busy || !title.trim()) return
    setBusy(true)
    setError(null)
    try {
      const request: Record<string, unknown> = { title: title.trim(), priority, triage: status === 'triage' }
      if (body.trim()) request.body = body.trim()
      if (assignee) request.assignee = assignee
      await onCreate(request)
    } catch (e) {
      setError(message(e))
      setBusy(false)
    }
  }

  return (
    <aside className="task-panel" aria-label={t('New task')}>
      <div className="task-panel-head">
        <strong>{t('New task')}</strong>
        <span className="spacer" />
        <button className="staged-remove" aria-label={t('Close')} onClick={onCancel}>
          <Icon name="close" />
        </button>
      </div>
      <form
        className="task-panel-scroll task-edit"
        onSubmit={e => {
          e.preventDefault()
          void create()
        }}
      >
        <input aria-label={t('Title')} placeholder={t('Title')} value={title} onChange={e => setTitle(e.target.value)} autoFocus />
        <textarea aria-label={t('Description')} placeholder={t('Description')} rows={6} value={body} onChange={e => setBody(e.target.value)} />
        <div className="task-controls">
          <label>
            {t('Assigned to')}
            <Select value={assignee} onChange={picked => setAssignee(picked)}>
              {[...new Set([defaultAssignee, ...assignees])].map(name => (
                <option key={name} value={name}>
                  {name === defaultAssignee ? t('Default ({name})', { name: botTitle(name) }) : botTitle(name)}
                </option>
              ))}
              <option value="">{t("Parked (won't run)")}</option>
            </Select>
          </label>
          <label>
            {t('Priority')}
            <Select value={priority} onChange={picked => setPriority(Number(picked))}>
              {PRIORITIES.map(value => (
                <option key={value} value={value}>
                  {priorityTitle(value)}
                </option>
              ))}
            </Select>
          </label>
          <label>
            {t('Starts in')}
            <Select value={status} onChange={picked => setStatus(picked)}>
              {CREATABLE.filter(name => name === 'triage' || name === 'ready').map(name => (
                <option key={name} value={name}>
                  {columnTitle(name)}
                </option>
              ))}
            </Select>
          </label>
        </div>
        <span className="meta">
          {status === 'triage'
            ? t('Triage waits for an orchestrator to specify the task before anyone works on it.')
            : assignee
              ? t('A worker picks it up as soon as it’s ready.')
              : t('Parked leaves the task unassigned so no worker claims it.')}
        </span>
        {error ? <div className="error-text">{error}</div> : null}
        <div className="job-actions">
          <button type="submit" className="primary" disabled={busy || !title.trim()}>
            {busy ? t('Working…') : t('Create')}
          </button>
          <button type="button" className="secondary" onClick={onCancel}>
            {t('Cancel')}
          </button>
        </div>
      </form>
    </aside>
  )
}

/** A lane cards can be dragged to: it lights up while a card that can go there is over it. */
function BoardLane({ name, label, droppable, target, children }: { name: string; label: string; droppable: boolean; target: boolean; children: ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id: name, disabled: !droppable })
  return (
    <section ref={setNodeRef} className={`lane${target && isOver ? ' drop' : ''}`} aria-label={label}>
      {children}
    </section>
  )
}

/** An empty lane folded into the strip: its color, name and 0. A press opens it on the board; a card can still be dropped on it. */
function FoldedLane({ name, label, droppable, target, onOpen }: { name: string; label: string; droppable: boolean; target: boolean; onOpen: () => void }) {
  const { setNodeRef, isOver } = useDroppable({ id: name, disabled: !droppable })
  return (
    <section ref={setNodeRef} className={`lane-folded${target && isOver ? ' drop' : ''}`} aria-label={label}>
      <button onClick={onOpen} title={t('Show {lane}', { lane: label })}>
        <span className={`lane-dot ${name}`} />
        <span className="lane-folded-name">{label}</span>
        <span className="meta">0</span>
        {!droppable ? <Icon name="lock" /> : null}
      </button>
    </section>
  )
}

/** A card on the board: a press opens it, a drag lifts a copy that follows the pointer (DragOverlay) and dims this one. */
function BoardCard({
  task,
  lane,
  open,
  lifted,
  onMenu,
  onOpen,
  children
}: {
  task: KanbanTask
  /** The lane it's in, for its colored edge. */
  lane: string
  open: boolean
  lifted: boolean
  onMenu: (x: number, y: number) => void
  onOpen: () => void
  children: ReactNode
}) {
  const { setNodeRef, listeners } = useDraggable({ id: task.id, data: { task } })
  return (
    <button
      ref={setNodeRef}
      data-motion-key={task.id}
      className={`card edge-${lane}${lane === 'done' ? ' card-compact' : ''}${lifted ? ' picked' : ''}`}
      aria-current={open ? 'true' : undefined}
      {...listeners}
      onContextMenu={e => {
        e.preventDefault()
        onMenu(e.clientX, e.clientY)
      }}
      onClick={onOpen}
    >
      {children}
    </button>
  )
}
