import { useState } from 'react'
import { t } from '@shared/i18n'
import { elapsed, isActive, statusTitle, tailRows, type AgentTail, type DelegateAgent, type TailEntry } from '../state/agents'
import { toolTitle } from '../state/liveDoing'
import { isRunningProcess, type BackgroundProcess } from '../state/processes'
import { ask } from '../state/dialogs'

export interface Props {
  agents: DelegateAgent[]
  /** The chat's own turn is still running. */
  running: boolean
  chatKey: string
  steer: (id: string, text: string) => Promise<boolean>
  stop: (id: string) => Promise<void>
  tail: (id: string) => Promise<AgentTail | null>
  processes: BackgroundProcess[]
  kill: (id: string) => Promise<string | null>
}

export function AgentCard({ agent, now, steer, stop, tail }: { agent: DelegateAgent; now: number } & Pick<Props, 'steer' | 'stop' | 'tail'>) {
  const [words, setWords] = useState('')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const [output, setOutput] = useState<string | null>(null)
  const [rows, setRows] = useState<{ entries: TailEntry[]; older: boolean } | null>(null)
  const active = isActive(agent)
  const time = active && agent.startedAt ? (now - agent.startedAt) / 1000 : agent.durationS

  const run = async (work: () => Promise<void>) => {
    setBusy(true)
    setNote(null)
    try {
      await work()
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <li className={`agent-card status-${agent.status}`}>
      <div className="agent-head">
        <strong>{agent.goal || t('Delegate agent')}</strong>
        <span className="spacer" />
        <span className="meta">
          {statusTitle(agent.status)}
          {time !== undefined ? ` · ${elapsed(time)}` : ''}
        </span>
      </div>
      {agent.model || (active && agent.tool) ? (
        <div className="meta">{[agent.model, active && agent.tool ? t('Using {tool}', { tool: agent.tool }) : null].filter(Boolean).join(' · ')}</div>
      ) : null}
      {agent.summary || agent.line ? <div className="agent-line">{agent.summary ?? agent.line}</div> : null}
      {rows ? <TailRows entries={rows.entries} older={rows.older} /> : output ? <pre className="agent-output">{output}</pre> : null}
      {active ? (
        <form
          className="agent-steer"
          onSubmit={e => {
            e.preventDefault()
            const text = words.trim()
            if (!text) return
            void run(async () => {
              const taken = await steer(agent.id, text)
              if (taken) setWords('')
              setNote(taken ? t('Sent. The agent reads it at its next step.') : t('This agent has already finished.'))
            })
          }}
        >
          <input
            value={words}
            onChange={e => setWords(e.target.value)}
            placeholder={t('Steer this agent…')}
            aria-label={t('Steer this agent…')}
            disabled={busy}
          />
          <button type="submit" className="secondary" disabled={busy || !words.trim()}>
            {t('Steer')}
          </button>
          <button type="button" className="secondary" disabled={busy} onClick={() => void run(() => stop(agent.id))}>
            {t('Stop agent')}
          </button>
          <button
            type="button"
            className="link"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const answer = await tail(agent.id)
                setOutput(answer ? (answer.truncated ? `…${answer.text}` : answer.text) : '')
                const entries = tailRows(answer)
                setRows(entries ? { entries, older: answer?.truncated === true } : null)
                // Never an empty box beside a card that shows activity (issue 4360).
                if (!answer) setNote(t("Hermes didn't send this agent's output."))
              })
            }
          >
            {t('Live output')}
          </button>
        </form>
      ) : null}
      {note ? <div className="meta">{note}</div> : null}
    </li>
  )
}

/**
 * A row's React key: its id, and for a row Hermes kept without one (`index-`), or whose id another row has too
 * (`shared`), what it shows as well, so an opened row's state never passes to the neighbour that takes its index
 * when the window shifts (#4739's review).
 */
export function tailRowKey(entry: TailEntry, shared = false): string {
  if (!shared && !entry.key.startsWith('index-')) return entry.key
  const shown = entry.kind === 'said' ? entry.text : `${entry.name}\n${entry.preview ?? ''}`
  return `${entry.key}:${Array.from(shown).slice(0, 80).join('')}`
}

/** Each row's key, no two the same: rows alike in id and words (a provider can repeat a call's id) are counted apart. */
function tailRowKeys(entries: TailEntry[]): string[] {
  const rows = new Map<string, number>()
  for (const { key } of entries) rows.set(key, (rows.get(key) ?? 0) + 1)
  const given = new Map<string, number>()
  return entries.map(entry => {
    const key = tailRowKey(entry, rows.get(entry.key)! > 1)
    const before = given.get(key) ?? 0
    given.set(key, before + 1)
    return before ? `${key}#${before}` : key
  })
}

/**
 * An agent's stored output with each tool call as a compact row, as the chat draws its own steps: the tool's
 * done title and what it was given, opening to the tool's name, that in full and what it returned (issue 4544).
 */
export function TailRows({ entries, older }: { entries: TailEntry[]; older: boolean }) {
  const keys = tailRowKeys(entries)
  return (
    <div className="agent-output agent-output-rows">
      {older ? <div className="meta">…</div> : null}
      {entries.map((entry, index) => {
        if (entry.kind === 'said') return <p key={keys[index]} className="agent-said">{entry.text}</p>
        const title = toolTitle(entry.name, true)
        if (!entry.preview && !entry.result) {
          return (
            <div key={keys[index]} className="agent-tool">
              <span className="agent-tool-title">{title}</span>
            </div>
          )
        }
        return (
          <details key={keys[index]} className="agent-tool">
            <summary>
              <span className="agent-tool-title">{title}</span>
              {entry.preview ? <span className="agent-tool-about">{entry.preview.trim().split('\n')[0]}</span> : null}
            </summary>
            <div className="agent-tool-name">{entry.name}</div>
            {entry.preview ? <pre className={entry.result ? 'agent-tool-result agent-tool-given' : 'agent-tool-result'}>{entry.preview}</pre> : null}
            {entry.result ? <pre className="agent-tool-result">{entry.result}</pre> : null}
          </details>
        )
      })}
    </div>
  )
}

export function ProcessCard({ process, kill }: { process: BackgroundProcess; kill: Props['kill'] }) {
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const running = isRunningProcess(process)
  const subtitle = [
    process.uptimeS !== undefined ? elapsed(process.uptimeS) : null,
    process.pid !== undefined ? `PID ${process.pid}` : null,
    running ? null : t('Exited'),
    process.cwd || null
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <li className={`agent-card process-card${running ? ' status-running' : ' status-completed'}`}>
      <div className="agent-head">
        <code className="process-command">{process.command || process.id}</code>
        <span className="spacer" />
        {running ? (
          <button
            className="link danger"
            disabled={busy}
            onClick={async () => {
              if (!(await ask(`${t('Stop this process?')}\n\n${t('Hermes ends it on your host. Anything it was serving or watching stops with it.')}`)))
                return
              setBusy(true)
              setNote(null)
              kill(process.id)
                .then(failure => setNote(failure))
                .catch(e => setNote(e instanceof Error ? e.message : String(e)))
                .finally(() => setBusy(false))
            }}
          >
            {t('Stop process')}
          </button>
        ) : null}
      </div>
      {subtitle ? <div className="meta process-subtitle">{subtitle}</div> : null}
      {process.output ? <pre className="agent-output">{process.output}</pre> : null}
      {note ? <div className="meta">{note}</div> : null}
    </li>
  )
}
