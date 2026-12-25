import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { t } from '@shared/i18n'
import { withoutMentionNote } from '../state/botMentions'
import { Icon } from './icons'
import { groupQueue, isAutomated, lostRows, queueCounts, queueRefusal, resendWords, shownQueue, STARTING_GRACE_MS, waitingRows, type QueuedPrompt } from '../state/chatQueue'
import type { BusyMode } from '../state/busyMode'

/** Past one waiting message the dock shows its rows, or only the one-line summary: remembered for every chat. */
const EXPANDED_KEY = 'conduit.queueDock.expanded'
const readExpanded = () => {
  try {
    return localStorage.getItem(EXPANDED_KEY) === '1'
  } catch {
    return false
  }
}

/**
 * The open chat's queue on the Webapp, above the composer, after the
 * phone's AuthorityQueueDock: each message waiting its turn with Send now,
 * Edit and Remove from queue, and a turn a restart cut off with Resend and
 * Discard. `hermes dashboard` keeps no queue: there the rows are the
 * gateway's queue as the plugin reads it (liveWork.ts), without buttons,
 * since the dashboard serves none of the queue's verbs.
 *
 * Past one waiting message it's one line, Queued with how many are the user's and how many the gateway queued, a
 * click away from the rows, which fold a run of automated rows with the same words into one with its count; the
 * choice is remembered. Manage opens the whole queue in a sheet of its own. A cut-off turn always shows in full
 * (Abdullah's report, 2026-12-10, after the phone's).
 */
export function ChatQueueDock({
  rows: listed,
  chatKey,
  busyMode,
  onSendNow,
  onSteer,
  onInterrupt,
  onEdit,
  onCancel,
  onDiscard,
  onResend
}: {
  rows: QueuedPrompt[]
  chatKey: string
  /**
   * The profile's busy mode (Settings > Chat's During a response): with Queue, a queued message of the
   * user's offers Steer and Interrupt beside Remove from queue, the setting's alternates for that message.
   */
  busyMode?: BusyMode
  onSendNow: (row: QueuedPrompt) => Promise<void>
  onSteer?: (row: QueuedPrompt) => Promise<void>
  onInterrupt?: (row: QueuedPrompt) => Promise<void>
  onEdit: (row: QueuedPrompt, text: string) => Promise<void>
  onCancel: (row: QueuedPrompt) => Promise<void>
  onDiscard: (row: QueuedPrompt) => Promise<void>
  onResend: (row: QueuedPrompt) => Promise<void>
}) {
  const rows = useSettledRows(listed, chatKey)
  const [working, setWorking] = useState<Set<string>>(new Set())
  const [notice, setNotice] = useState<string | null>(null)
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null)
  const [expanded, setExpanded] = useState(readExpanded)
  const [managing, setManaging] = useState(false)
  // Folded runs opened, by their first row.
  const [opened, setOpened] = useState<Set<string>>(new Set())
  useEffect(() => {
    setWorking(new Set())
    setNotice(null)
    setEditing(null)
    setManaging(false)
    setOpened(new Set())
  }, [chatKey])
  const waitingCount = waitingRows(rows).length
  // Closing the sheet, however it closes, drops an edit begun in it.
  const closeSheet = () => {
    setManaging(false)
    setEditing(null)
  }
  useEffect(() => {
    if (!waitingCount) closeSheet()
  }, [waitingCount])
  useEffect(() => {
    if (!managing) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        closeSheet()
      }
    }
    // Bubbling: an edit's own Escape (stopped at its field) cancels only the edit.
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [managing])
  const toggle = () => {
    const next = !expanded
    setExpanded(next)
    try {
      localStorage.setItem(EXPANDED_KEY, next ? '1' : '0')
    } catch {
      // Not remembered: it still toggles.
    }
  }

  const waiting = waitingRows(rows)
  const lost = lostRows(rows)
  if (!waiting.length && !lost.length) return null

  const act = async (row: QueuedPrompt, action: () => Promise<void>, clearsNotice = true) => {
    if (working.has(row.admissionId)) return
    if (clearsNotice) setNotice(null)
    setWorking(current => new Set(current).add(row.admissionId))
    try {
      await action()
    } catch (e) {
      // Remove all keeps the first refusal's words, as /queue clear does.
      setNotice(current => (clearsNotice || !current ? queueRefusal(e) : current))
    } finally {
      setWorking(current => {
        const next = new Set(current)
        next.delete(row.admissionId)
        return next
      })
    }
  }

  const renderRow = (row: QueuedPrompt, group: QueuedPrompt[] | null, folded: boolean) => {
        const busy = working.has(row.admissionId)
        if (editing?.id === row.admissionId) {
          return (
            <form
              key={row.admissionId}
              className="queue-row editing"
              onSubmit={e => {
                e.preventDefault()
                const text = editing.text
                setEditing(null)
                void act(row, () => onEdit(row, text))
              }}
            >
              <textarea
                className="input-ask-field"
                rows={2}
                autoFocus
                value={editing.text}
                aria-label={t('Edit queued message')}
                onChange={e => setEditing({ id: row.admissionId, text: e.target.value })}
                onKeyDown={e => {
                  if (e.key === 'Escape') {
                    e.preventDefault()
                    e.stopPropagation()
                    setEditing(null)
                  }
                }}
              />
              <p className="meta">{t('It goes to the back of the line. To withdraw it, use Remove from queue.')}</p>
              <div className="queue-actions">
                <button type="submit" className="primary" disabled={!editing.text.trim()}>
                  {t('Save')}
                </button>
                <button type="button" className="secondary" onClick={() => setEditing(null)}>
                  {t('Cancel')}
                </button>
              </div>
            </form>
          )
        }
        return (
          <div key={row.admissionId} className={`queue-row${isAutomated(row) ? ' automated' : ''}`}>
            <div className="queue-row-text">
              <span className="meta">
                {isAutomated(row) ? t('Automated') : t('Queued')}
                {folded && group ? <span className="queue-count">×{group.length}</span> : null}
              </span>
              <span className="queue-text">{withoutMentionNote(row.text)}</span>
            </div>
            {group ? (
              <div className="queue-actions">
                <button
                  className="link"
                  onClick={() =>
                    setOpened(current => {
                      const next = new Set(current)
                      if (folded) next.add(group[0].admissionId)
                      else next.delete(group[0].admissionId)
                      return next
                    })
                  }
                >
                  {folded ? t('Show Each') : t('Fold Together')}
                </button>
                {folded && !row.readOnly ? (
                  <>
                    <button className="link danger" disabled={busy} onClick={() => void removeAll(group.slice(1))}>
                      {t('Keep One, Remove the Rest')}
                    </button>
                    <button className="link danger" disabled={busy} onClick={() => void removeAll(group)}>
                      {t('Remove All')}
                    </button>
                  </>
                ) : null}
              </div>
            ) : null}
            {row.readOnly || folded ? null : (
            <div className="queue-actions">
              {busyMode === 'queue' && !isAutomated(row) && onSteer && onInterrupt && (row.canSendNow || resendWords(row.text)) ? (
                <>
                  <button className="link" disabled={busy} onClick={() => void act(row, () => onSteer(row))}>
                    {t('Steer')}
                  </button>
                  {resendWords(row.text) ? (
                    <button className="link" disabled={busy} onClick={() => void act(row, () => onInterrupt(row))}>
                      {t('Interrupt')}
                    </button>
                  ) : null}
                </>
              ) : row.canSendNow ? (
                <button className="link" disabled={busy} onClick={() => void act(row, () => onSendNow(row))}>
                  {t('Send now')}
                </button>
              ) : null}
              {row.canEdit ? (
                <button className="link" disabled={busy} onClick={() => setEditing({ id: row.admissionId, text: withoutMentionNote(row.text) })}>
                  {t('Edit')}
                </button>
              ) : null}
              <button className="link danger" disabled={busy} onClick={() => void act(row, () => onCancel(row))}>
                {t('Remove from queue')}
              </button>
            </div>
            )}
          </div>
        )
  }

  const removeAll = async (group: QueuedPrompt[]) => {
    // Cleared once: a later row's success or refusal never hides the first refusal.
    setNotice(null)
    for (const row of group) await act(row, () => onCancel(row), false)
  }

  const renderRows = () =>
    groupQueue(waiting).flatMap(group => {
      if (group.length > 1 && !opened.has(group[0].admissionId)) return [renderRow(group[0], group, true)]
      return group.map(row => renderRow(row, group.length > 1 ? group : null, false))
    })

  return (
    <div className="queue-dock" aria-label={t('Queued messages')}>
      {notice ? <p className="queue-notice">{notice}</p> : null}
      {lost.map(row => {
        const busy = working.has(row.admissionId)
        const words = !!resendWords(row.text)
        return (
          <div key={row.admissionId} className="queue-lost" role="group">
            <strong>{t('Hermes restarted before it finished this.')}</strong>
            {row.text ? <p className="queue-text">{withoutMentionNote(row.text)}</p> : null}
            {row.readOnly ? (
              // `hermes dashboard` can't discard it: the gateway's own apps can.
              <p className="meta">{t('Messages after it wait until it’s discarded in the Webapp or Hermes Desktop.')}</p>
            ) : (
              <p className="meta">{t('Messages after it wait until you choose.')}</p>
            )}
            {words && !row.readOnly ? <p className="meta">{t('Resend sends the words only, without any files.')}</p> : null}
            {row.readOnly ? null : (
            <div className="queue-actions">
              {words ? (
                <button
                  className="primary"
                  disabled={busy}
                  title={t('Sends these words again as a new message, without any files it had.')}
                  onClick={() => void act(row, () => onResend(row))}
                >
                  {t('Resend')}
                </button>
              ) : null}
              <button className="secondary" disabled={busy} title={t('Lets the messages waiting behind it go on.')} onClick={() => void act(row, () => onDiscard(row))}>
                {t('Discard')}
              </button>
            </div>
            )}
          </div>
        )
      })}
      {waiting.length === 1 ? (
        // While the sheet is open it alone draws the rows.
        managing ? null : renderRows()
      ) : waiting.length ? (
        <>
          <div className="queue-summary">
            <button className="queue-summary-toggle" aria-expanded={expanded} title={t('Shows or hides the queued messages above the message field.')} onClick={toggle}>
              <strong>{t('Queued')}</strong>
              <span className="meta">{queueCounts(waiting)}</span>
              <span className="spacer" />
              <Icon name={expanded ? 'chevronDown' : 'chevronUp'} />
            </button>
            <button className="link" title={t('Opens the waiting messages.')} onClick={() => setManaging(true)}>
              {t('Manage')}
            </button>
          </div>
          {expanded && !managing ? <div className="queue-rows">{renderRows()}</div> : null}
        </>
      ) : null}
      {managing ? createPortal(
        <div className="shortcuts-backdrop" onClick={closeSheet}>
          <div className="shortcuts-sheet queue-sheet" role="dialog" aria-modal="true" aria-label={t('Queued Messages')} onClick={e => e.stopPropagation()}>
            <header>
              <h2>{t('Queued Messages')}</h2>
              <span className="spacer" />
              <button className="link" autoFocus onClick={closeSheet}>
                {t('Done')}
              </button>
            </header>
            <p className="meta">{queueCounts(waiting)}</p>
            {notice ? <p className="queue-notice">{notice}</p> : null}
            <div className="queue-rows">{renderRows()}</div>
          </div>
        </div>,
        document.body
      ) : null}
    </div>
  )
}

/**
 * The listed rows less a `starting` one (a send Hermes is starting in an idle chat) until it has stood
 * `STARTING_GRACE_MS` since it was first listed: it has started by then, so the dock never flashes above the composer
 * on a send. One still waiting past that (a restart's queue) shows. Each row keeps its own clock, so a later send
 * doesn't lengthen an earlier one's wait. Rows are timed with `performance.now()`, which a wall clock step can't move,
 * a timer that fires a hair early is armed again, and the hold state clears with the dock's other per-chat state.
 */
function useSettledRows(rows: QueuedPrompt[], chatKey: string): QueuedPrompt[] {
  const [settled, setSettled] = useState<ReadonlySet<string>>(new Set())
  const firstListed = useRef(new Map<string, number>())
  const now = performance.now()
  const waiting = rows.filter(row => row.starting && !settled.has(row.admissionId))
  for (const row of waiting) if (!firstListed.current.has(row.admissionId)) firstListed.current.set(row.admissionId, now)
  const due = waiting.length ? Math.min(...waiting.map(row => firstListed.current.get(row.admissionId)! + STARTING_GRACE_MS)) : null
  // Another chat starts with nothing held back, together with the dock's other per-chat state.
  useEffect(() => {
    setSettled(new Set())
    firstListed.current.clear()
  }, [chatKey])
  // A row the queue no longer lists forgets its settled id and its clock: the structures don't grow with every send.
  const listedIds = rows.map(row => row.admissionId).join('\n')
  useEffect(() => {
    const listed = new Set(rows.map(row => row.admissionId))
    for (const id of [...firstListed.current.keys()]) if (!listed.has(id)) firstListed.current.delete(id)
    setSettled(current => {
      if (!current.size) return current
      const next = new Set<string>()
      for (const id of current) if (listed.has(id)) next.add(id)
      return next.size === current.size ? current : next
    })
    // The ids are all that matters: a snapshot listing the same rows again changes nothing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listedIds])
  useEffect(() => {
    if (due === null) return
    let timer: ReturnType<typeof setTimeout>
    const arm = (at: number) => {
      timer = setTimeout(() => {
        const firedAt = performance.now()
        const ready: string[] = []
        let soonest = Infinity
        for (const [id, listed] of firstListed.current) {
          const dueAt = listed + STARTING_GRACE_MS
          if (dueAt <= firedAt) ready.push(id)
          else soonest = Math.min(soonest, dueAt)
        }
        if (ready.length) {
          setSettled(current => {
            const next = new Set(current)
            for (const id of ready) next.add(id)
            return next
          })
        } else if (soonest !== Infinity) {
          // Fired before the row's own clock reached its moment: arm again for what is left instead of leaving it hidden.
          arm(soonest)
        }
      }, Math.max(0, at - performance.now()))
    }
    arm(due)
    return () => clearTimeout(timer)
  }, [due, chatKey])
  return shownQueue(rows, settled)
}
