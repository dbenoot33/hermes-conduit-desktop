import { createContext } from 'react'
import { t } from '@shared/i18n'
import type { useReadAloud } from '../state/readAloud'
import { Icon } from './icons'

/**
 * The profile whose voice reads an Inbox report: the one in use, since a script's report has no bot of its own.
 * Null where none is in use (another dashboard's Pulse in its frame): the profile that keeps the report reads it.
 */
export const ReportVoice = createContext<string | undefined | null>(null)

/** Read Aloud on a report (an Inbox feed's, a scheduled job's card), always shown; playing turns it into Stop. */
export function ReportReadButton({ read, className = 'message-action' }: { read: ReturnType<typeof useReadAloud>; className?: string }) {
  const label = read.reading ? t('Stop reading aloud') : t('Read Aloud')
  return (
    <button className={read.reading ? `${className} active` : className} aria-label={label} title={label} onClick={read.onToggle}>
      <Icon name={read.reading ? 'stop' : 'speaker'} />
    </button>
  )
}

/** Why the last Read Aloud didn't play. */
export function ReadProblem({ problem }: { problem: string | null }) {
  if (!problem) return null
  return (
    <div className="read-problem" role="status">
      {t("Hermes couldn't read this aloud: {error}", { error: problem })}
    </div>
  )
}
