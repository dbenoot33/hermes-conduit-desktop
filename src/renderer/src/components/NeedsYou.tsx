import type { PendingRequest } from '@shared/ipc'
import { timeLabel } from '../state/chats'
import type { WaitingRow } from '../state/needsYou'
import type { HostBadge, KeptWaitingRow } from '../state/keptHosts'
import { HostBadgeMark } from './CombinedDashboards'
import { Icon } from './icons'
import { RequestCard } from './RequestCard'
import { t } from '@shared/i18n'
import { useRef } from 'react'
import { useListMotion } from '../state/listMotion'

interface Props {
  /** Requests this window holds: answered right here. */
  requests: PendingRequest[]
  /** Other chats' waits from the plugin's list: each opens its chat. */
  waiting: WaitingRow[]
  listAvailable: boolean
  titleFor: (sessionId: string) => string | undefined
  onOpen: (row: WaitingRow) => void
  /** Combined dashboards: the other hosts' waits, each with its host's badge; one opens by switching there. */
  otherWaiting?: KeptWaitingRow[]
  badgeFor?: (url: string) => HostBadge | null
  onOpenOther?: (row: KeptWaitingRow) => void
  onOpenLive: (sessionId: string) => void
  openLiveId: string | null
}

export function NeedsYou({ requests, waiting, listAvailable, titleFor, onOpen, otherWaiting = [], badgeFor, onOpenOther, onOpenLive, openLiveId }: Props) {
  const empty = requests.length === 0 && waiting.length === 0 && otherWaiting.length === 0
  const rows: (WaitingRow | KeptWaitingRow)[] = [...waiting, ...otherWaiting].sort((a, b) => b.at - a.at)
  // A card eases in as it arrives and out once it's answered, and the rest glide to close the gap.
  const list = useRef<HTMLDivElement>(null)
  useListMotion(list, { enter: true, exit: true })
  return (
    <main aria-label={t('Needs you')} className="needs">
      <div className="needs-inner" ref={list}>
        <h1>{t('Needs you')}</h1>
        <p className="needs-sub">{t('Approvals, questions and workstreams waiting on you, in every chat.')}</p>
        {empty ? (
          <div className="needs-empty">
            <Icon name="check" />
            <span>{t('Nothing is waiting on you.')}</span>
            {!listAvailable ? (
              <span className="meta">
                {t('Chats you haven’t opened here show up once the CollaborativeIA plugin on your host is up to date.')}
              </span>
            ) : null}
          </div>
        ) : null}
        {requests.map(request => (
          <div key={request.id} data-motion-key={`request\n${request.id}`} className="needs-item">
            <RequestCard request={request} chatTitle={titleFor(request.sessionId)} />
            {request.sessionId === openLiveId ? (
              <button className="link" onClick={() => onOpenLive(request.sessionId)}>
                {t('Go to the chat')}
              </button>
            ) : null}
          </div>
        ))}
        {rows.map(row => {
          const badge = 'host' in row ? (badgeFor?.(row.host) ?? null) : null
          return (
          <button
            key={'host' in row ? `${row.host}\n${row.id}` : row.id}
            data-motion-key={'host' in row ? `row\n${row.host}\n${row.id}` : `row\n${row.id}`}
            className="needs-row"
            onClick={() => ('host' in row ? onOpenOther?.(row) : onOpen(row))}
          >
            <span className={`needs-kind ${row.kind}`}>
              <Icon name={row.kind === 'approval' ? 'code' : row.kind === 'workstream' ? 'tasks' : 'chats'} />
              {badge ? <HostBadgeMark badge={badge} /> : null}
            </span>
            <span className="needs-body">
              <span className="needs-top">
                <span className="needs-title">{row.title}</span>
                <span className="meta row-time">{timeLabel(row.at)}</span>
              </span>
              <span className="meta">
                {row.kind === 'workstream'
                  ? workWaitLine(row)
                  : row.kind === 'approval'
                  ? t('Needs your OK: {summary}', { summary: row.summary })
                  : row.questions > 1
                    ? t('{count} questions: {summary}', { count: row.questions, summary: row.summary })
                    : t('Question: {summary}', { summary: row.summary })}
              </span>
            </span>
          </button>
          )
        })}
      </div>
    </main>
  )
}

/** What a workstream waits on when no approval or question in its chat says it: its row's line. */
export function workWaitLine(row: WaitingRow): string {
  if (row.reason === 'screen') return row.summary ? t('Needs you on its screen: {summary}', { summary: row.summary }) : t('Needs you on its screen')
  if (row.reason === 'interrupted') return row.summary ? t('Cut off: {summary}', { summary: row.summary }) : t('Cut off before it finished. Continue it or resolve it.')
  return t('Needs you')
}
