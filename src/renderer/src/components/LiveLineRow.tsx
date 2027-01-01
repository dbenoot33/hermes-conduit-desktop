import { locale, t } from '@shared/i18n'
import type { MouseEvent } from 'react'
import type { LiveLine, StepKind } from '../state/liveLine'
import { spanText } from '../state/runs'
import { useElapsed } from './Elapsed'
import { Icon, type IconName } from './icons'
import { StepBar, StepBarText } from './StepBar'

const ICONS: Record<StepKind, IconName> = {
  thinking: 'chats',
  command: 'terminal',
  code: 'code',
  read: 'file',
  edit: 'code',
  search: 'search',
  web: 'globe',
  agent: 'bots',
  other: 'code'
}

/** What a waiting request is, for the words it says. */
export type Waiting = 'approval' | 'question'

/** "Step 3 · 9s": the steps so far and, ticking, the time since the run began. Only the time is a timer, so a screen reader isn't read each second. */
function Count({ count, since }: { count: number; since: number | null }) {
  return (
    <span className="live-line-count">
      {t('Step {count}', { count: String(count) })}
      {since !== null ? <Time since={since} /> : null}
    </span>
  )
}

/** Only drawn with a start time, so no timer runs without one. */
function Time({ since }: { since: number }) {
  const time = spanText(useElapsed(since), locale())
  return time ? (
    <>
      {' · '}
      <span role="timer" aria-live="off">
        {time}
      </span>
    </>
  ) : null
}

/**
 * Settings > Chat > While it works, One line (issue 1160): the running run as one row that changes in place,
 * an icon for the newest step, its title, and "Step N · Ns". Amber while an approval or a question waits;
 * a click then goes to that card, otherwise it opens the run's cards.
 */
export function LiveLineRow({ line, since, waiting, onClick, ...run }: { line: LiveLine; since: number | null; waiting: Waiting | null; onClick: (event: MouseEvent<HTMLButtonElement>) => void; 'data-key': string; 'data-step-keys': string }) {
  const label = waiting ? (waiting === 'approval' ? t('Needs approval') : t('Waiting for your answer')) : line.label
  return (
    <div className={`step-run live-line${waiting ? ' waiting' : ''}${line.notRun ? ' failed' : ''}`} {...run}>
      <button className="step-run-head" aria-expanded={waiting ? undefined : false} title={waiting ? t('Go to the request') : undefined} onClick={onClick}>
        <span className="live-line-icon" aria-hidden>
          <Icon name={waiting ? 'shield' : ICONS[line.kind]} />
        </span>
        {/* A new key per label, so the swap can be drawn; Reduce Motion draws none. */}
        <span className="step-run-title live-line-label" key={label}>
          {label}
          {!waiting && line.detail ? <span className="live-line-detail"> {line.detail}</span> : null}
          {!waiting && line.bar ? <StepBarText bar={line.bar} /> : null}
          {line.notRun ? <span className="live-line-failed"> · {t('Not run on this computer')}</span> : null}
        </span>
        {!waiting && line.bar ? <StepBar bar={line.bar} /> : null}
        <Count count={line.count} since={since} />
        {waiting ? null : <Icon name="chevron" className="step-run-chevron" />}
      </button>
    </div>
  )
}
