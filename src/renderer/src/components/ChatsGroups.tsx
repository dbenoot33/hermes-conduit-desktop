import { t } from '@shared/i18n'
import type { Bot } from '../state/bots'
import { drawnGroups, type ListedGroup } from '../state/chatsGroups'
import { timeLabel } from '../state/chats'
import type { HostBadge, OtherBot } from '../state/keptHosts'
import { copyLine } from '../state/roomCopies'
import type { RoomLooks } from '../state/roomLooks'
import { RoomFaces } from './BotsHome'
import { HostBadgeMark } from './CombinedDashboards'
import { Icon } from './icons'

/** The group chats the chat list heads with. */
export interface ChatsGroupsSource extends ChatsGroupsRows {
  groups: readonly ListedGroup[]
}

/** What the rows are drawn from, and how one opens beside the list. */
export interface ChatsGroupsRows {
  /** The one on screen. */
  openKey: string | null
  otherBots?: readonly OtherBot[]
  looks?: Readonly<Record<string, RoomLooks>>
  onOpen: (group: ListedGroup) => void
}

function line(group: ListedGroup): string | null {
  if (group.waiting) return t('Approval needed')
  const { from } = group
  if (from.kind === 'copy') return copyLine(from.copy)
  if (from.kind === 'other' && from.other.kind === 'copy') return copyLine(from.other.copy)
  return group.room.updatedAt ? timeLabel(group.room.updatedAt) : null
}

/** Group chats at the top of the chat list (desktop#2649): the Bots list's rows, a few until Show more, under a heading that folds. */
export function ChatsGroups({
  source,
  groups,
  bots,
  badgeFor,
  closed,
  onToggle,
  showsAll,
  onShowAll
}: {
  source: ChatsGroupsRows
  /** The ones the list as it stands shows (state/chatsGroups groupsInView). */
  groups: readonly ListedGroup[]
  bots: Bot[]
  badgeFor?: (url: string) => HostBadge | null
  closed: boolean
  onToggle: () => void
  showsAll: boolean
  /** Shows them all, or the first few again; none where every one is listed anyway (a search, a filter). */
  onShowAll?: (all: boolean) => void
}) {
  const { openKey } = source
  const { rows, hidden, extra } = drawnGroups(groups, showsAll || !onShowAll, openKey)
  // A folded heading never hides an unread room or one waiting on the person, as a category's doesn't.
  const waiting = closed ? groups.filter(group => group.waiting).length : 0
  const unread = closed && groups.some(group => group.unread && group.key !== openKey)
  return (
    <div role="group" aria-label={t('Group chats')} className="chatlist-groups">
      <div className="sect-head">
        <button className="sect sect-profile" aria-expanded={!closed} onClick={onToggle}>
          <Icon name="chevronDown" className={closed ? 'closed' : undefined} />
          <span className="sect-title">{t('Group chats')}</span>
          {unread ? <span className="unread-dot sect-unread" role="img" aria-label={t('Unread')} /> : null}
          {waiting ? <span className="running waiting sect-waiting">{waiting === 1 ? t('1 to approve') : t('{count} to approve', { count: waiting })}</span> : null}
        </button>
      </div>
      {closed
        ? null
        : rows.map(group => {
            const far = group.from.kind === 'other'
            const badge = far ? (badgeFor?.(group.host) ?? null) : null
            const words = line(group)
            return (
              <button
                key={group.key}
                data-motion-key={group.key}
                className="row bot-side-bot bot-side-room"
                aria-current={group.key === openKey ? 'true' : undefined}
                onClick={() => source.onOpen(group)}
              >
                <span className="bot-side-face">
                  <RoomFaces
                    room={group.room}
                    bots={far ? (source.otherBots ?? []).filter(other => other.host === group.host).map(other => other.bot) : bots}
                    size={22}
                    // Another host's room looks aren't read, as in the Bots list.
                    looks={!far && (group.from.kind === 'copy' || group.room.linked) ? source.looks?.[group.room.roomId] : undefined}
                    host={far ? group.host : undefined}
                  />
                  {badge ? (
                    <span className="bot-tile-badge">
                      <HostBadgeMark badge={badge} />
                    </span>
                  ) : null}
                  {group.unread && group.key !== openKey ? <span className="unread-dot bot-unread-dot" role="img" aria-label={t('Unread')} /> : null}
                </span>
                <span className="bot-side-text">
                  <span className="row-title">{group.room.name}</span>
                  {words ? <span className={`meta${group.waiting ? ' bot-side-pill needs' : ''}`}>{words}</span> : null}
                </span>
              </button>
            )
          })}
      {!closed && onShowAll && (hidden || extra) ? (
        <button className="row show-more" onClick={() => onShowAll(!!hidden)}>
          {hidden ? t('Show {count} more', { count: hidden }) : t('Show fewer')}
        </button>
      ) : null}
    </div>
  )
}
