import { useEffect, useState } from 'react'
import { t } from '@shared/i18n'
import { isActive, type AgentTail, type DelegateAgent } from '../state/agents'
import { isRunningProcess, type BackgroundProcess } from '../state/processes'
import type { Bot } from '../state/bots'
import { isBlockedTask, isOpenTask, type ChatTask } from '../state/chatTasks'
import { columnTitle } from '../state/kanban'
import { backgroundWorkLine } from '../state/backgroundWork'
import { AgentCard, ProcessCard } from './BackgroundWorkCards'
import { ChatTaskPanel } from './ChatTaskPanel'
import { Icon } from './icons'
import { Unfold } from './Unfold'
import { Orb } from './Orb'

interface Props {
  agents: DelegateAgent[]
  /** The chat's own turn is still running. */
  running: boolean
  chatKey: string
  steer: (id: string, text: string) => Promise<boolean>
  stop: (id: string) => Promise<void>
  tail: (id: string) => Promise<AgentTail | null>
  processes: BackgroundProcess[]
  kill: (id: string) => Promise<string | null>
  tasks: ChatTask[]
  /** Opens a task in Tasks > Board; left out where the window has no Tasks (a chat in a window of its own). */
  onOpenTask?: (task: ChatTask) => void
  /** The dashboard's profiles, for a task's Assigned to and its names. */
  bots?: Bot[] | null
  /** A task changed or went from its panel: the chat reads its tasks again. */
  onTasksChanged?: () => void
}

/**
 * Everything a chat has running in the background, on one line above the
 * composer (desktop issue 779, Eric 2026-11-29): "Working in the background ·
 * Kanban · 1 of 3 running · Processes: 1", spinning while any of it runs, so a
 * chat whose turn has ended never looks idle while work goes on. Its delegate
 * agents, once its turn has ended, make it "Waiting for 2 background agents",
 * since the chat resumes when they finish. Red while a Kanban task is
 * blocked; "Background work finished" once nothing is open, until the chat
 * changes or the × hides it. No line when the chat has none of it.
 *
 * It opens into a section per kind: the agents' cards (Steer, Stop, live
 * output), the background processes (Stop) and the Kanban tasks, each row
 * opening its task in a panel over the chat (desktop#553, desktop#593).
 */
export function BackgroundWorkDock({ agents, running, chatKey, steer, stop, tail, processes: listed, kill, tasks, onOpenTask, bots, onTasksChanged }: Props) {
  const [open, setOpen] = useState(false)
  const [hidden, setHidden] = useState(false)
  const [shownKey, setShownKey] = useState<string | null>(null)
  const [now, setNow] = useState(Date.now())
  const active = agents.filter(isActive).length
  const line = backgroundWorkLine({ agents: active, turnRunning: running, processes: listed.filter(isRunningProcess).length, tasks })

  useEffect(() => {
    setOpen(false)
    setHidden(false)
    setShownKey(null)
  }, [chatKey])
  // New work shows the line again.
  useEffect(() => {
    if (!line.settled) setHidden(false)
  }, [line.settled])
  useEffect(() => {
    if (!active) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [active])

  const keyOf = (task: ChatTask) => `${task.board}\n${task.id}`
  const shownTask = shownKey ? (tasks.find(task => keyOf(task) === shownKey) ?? null) : null
  // A task the chat no longer lists (another chat, or deleted) closes its panel.
  useEffect(() => {
    if (shownKey && !shownTask) setShownKey(null)
  }, [shownKey, shownTask])

  if ((!agents.length && !listed.length && !tasks.length) || hidden) return null
  const boards = new Set(tasks.map(task => task.board))

  return (
    <div className={`plan-dock agents-dock background-work-dock${open ? ' open' : ''}${line.blocked ? ' blocked' : ''}`}>
      <Unfold open={open}>
        <ul className="plan-items agent-cards" aria-label={t('Background work')}>
          {agents.length ? (
            <>
              <li className="agent-section">{t('Delegate agents')}</li>
              <li className="meta agent-caption">{t('Started by Hermes for this chat. They keep running until they finish or you stop them.')}</li>
            </>
          ) : null}
          {agents.map(agent => (
            <AgentCard key={agent.id} agent={agent} now={now} steer={steer} stop={stop} tail={tail} />
          ))}
          {listed.length ? <li className="agent-section">{t('Background processes')}</li> : null}
          {listed.map(process => (
            <ProcessCard key={process.id} process={process} kill={kill} />
          ))}
          {tasks.length ? (
            <>
              <li className="agent-section">{t('Kanban tasks')}</li>
              <li className="meta agent-caption">{t('Cards this chat put on the Kanban board. Hermes’ workers run them in the background.')}</li>
            </>
          ) : null}
          {tasks.map(task => (
            <li key={keyOf(task)} className={`agent-card chat-task status-${isOpenTask(task) ? (isBlockedTask(task) ? 'failed' : 'running') : 'completed'}`}>
              <button className={`chat-task-open${shownKey === keyOf(task) ? ' active' : ''}`} aria-haspopup="dialog" onClick={() => setShownKey(keyOf(task))}>
                <div className="agent-head">
                  <span className={`lane-dot ${task.status}`} aria-hidden="true" />
                  <strong>{task.title}</strong>
                  <span className="meta chat-task-status">{columnTitle(task.status)}</span>
                  <Icon name="chevron" />
                </div>
                <div className="meta">
                  {[task.assignee ?? t('Unassigned'), boards.size > 1 || task.board !== 'default' ? task.boardName : null].filter(Boolean).join(' · ')}
                </div>
                {task.error ? <div className="agent-line chat-task-error">{task.error}</div> : null}
              </button>
            </li>
          ))}
        </ul>
      </Unfold>
      <div className="plan-line">
        <button className="plan-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
          {line.working ? <Orb state="working" /> : null}
          {!line.working && line.blocked ? <Icon name="tasks" /> : null}
          <strong>{line.headline}</strong>
          {line.details.length ? <span className="plan-now background-work-details">{line.details.join(' · ')}</span> : null}
          <span className="spacer" />
          <Icon name="chevron" />
        </button>
        {line.settled ? (
          <button className="staged-remove" aria-label={t('Hide')} title={t('Hide')} onClick={() => {
              // It comes back collapsed, with no task panel, when new work starts.
              setHidden(true)
              setOpen(false)
              setShownKey(null)
            }}>
            <Icon name="close" />
          </button>
        ) : null}
      </div>
      {shownTask ? (
        <ChatTaskPanel
          key={shownKey!}
          task={shownTask}
          bots={bots ?? null}
          onClose={() => setShownKey(null)}
          onChanged={onTasksChanged}
          onOpen={
            onOpenTask
              ? () => {
                  setShownKey(null)
                  onOpenTask(shownTask)
                }
              : undefined
          }
        />
      ) : null}
    </div>
  )
}
