import { useEffect, useRef, useState } from 'react'
import { verticalListSortingStrategy } from '@dnd-kit/sortable'
import { t } from '@shared/i18n'
import type { Bot } from '../state/bots'
import type { MixedTile } from '../state/botOrder'
import type { HostBadge } from '../state/keptHosts'
import { BotAvatar } from './BotsHome'
import { HostBadgeMark } from './CombinedDashboards'
import { SortableButton, SortableList, onlyVertical } from './Sortable'
import { ScrollHints } from './ScrollHints'

/** The column's width, beside the list's own (styles: .profile-column-wrap). */
export const PROFILE_COLUMN_WIDTH = 52

/**
 * The chat list's profiles, in a column beside it (Eric, 2026-11-21: the
 * strip and three rows of chips took half the list): All, then every
 * profile's face, in a combined group every dashboard's in the group's
 * Bots Home order, each with its dashboard's badge, as the phone's strip
 * holds them. It scrolls on its own, so any number of profiles costs the
 * same. A face carries its profile's unread dot and the count waiting on
 * you; a moving picture plays here, never with Reduce Motion (Eric,
 * 2026-11-21). Another dashboard's face shows that profile's chats, read
 * through its kept connection, with no switch. A face drags to another place
 * in the column, the order Bots Home keeps (the group's in a combined group),
 * and its right-click names it and its model, with Edit profile, Move Earlier
 * and Move Later (issue 3524, as the phone's strip's touch and hold).
 */
export function ProfileColumn({
  tiles,
  profile,
  otherProfile = null,
  onProfile,
  onOther,
  badgeFor,
  unread,
  waits,
  onShowInAll,
  onEditProfile,
  onMove
}: {
  tiles: readonly MixedTile[]
  profile: string | null
  /** Another dashboard's profile the list shows, picked by its face. */
  otherProfile?: { host: string; name: string } | null
  onProfile: (profile: string | null) => void
  /** Another dashboard's profile: the list shows its chats, with no switch. */
  onOther?: (tile: MixedTile) => void
  badgeFor?: (tile: MixedTile) => HostBadge | null
  /** Whether a profile has unread chats. */
  unread: (tile: MixedTile) => boolean
  /** How many of a profile's chats wait on the person. */
  waits: (tile: MixedTile) => number
  /** Show in All: from a right-click on All, or a click on All while it's chosen. */
  onShowInAll?: () => void
  /** Edit profile from a face's right-click: this dashboard's opens here, another dashboard's goes there (`host`). */
  onEditProfile?: (bot: Bot, host?: string) => void
  /** A face dropped on another's key (null: past the last one), among every face's key in the column's order. */
  onMove?: (dragged: string, target: string | null, shown: string[]) => void
}) {
  const [menu, setMenu] = useState<{ tile: MixedTile; x: number; y: number } | null>(null)
  const keys = tiles.map(tile => tile.key)
  const canMove = !!onMove && keys.length > 1
  /** Move Earlier (-1) or Move Later (1) from a face's menu, or null at that end. */
  const step = (key: string, by: -1 | 1): (() => void) | null => {
    const at = keys.indexOf(key)
    const next = keys[at + by]
    return canMove && at >= 0 && next !== undefined ? () => onMove!(key, next, keys) : null
  }
  useEffect(() => {
    if (!menu) return
    const close = () => setMenu(null)
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close()
    window.addEventListener('click', close)
    // Another right-click (a chat's, a job's) opens its own menu: this one goes. In the capture phase,
    // ahead of an opener that stops the event (WorkPanel's cards); a face's own right-click reopens it after.
    window.addEventListener('contextmenu', close, true)
    window.addEventListener('keydown', onKey)
    window.addEventListener('blur', close)
    return () => {
      window.removeEventListener('click', close)
      window.removeEventListener('contextmenu', close, true)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('blur', close)
    }
  }, [menu])
  // A face's name, beside it while the pointer or the keyboard is on it (desktop#395): the column
  // scrolls and clips, so the name is placed in the window, level with its face.
  const [named, setNamed] = useState<{ key: string; text: string; top: number; left: number } | null>(null)
  const name = (key: string, text: string) => (e: { currentTarget: HTMLElement }) => {
    const box = e.currentTarget.getBoundingClientRect()
    setNamed({ key, text, top: box.top + box.height / 2, left: box.right + 10 })
  }
  const unname = (key: string) => () => setNamed(current => (current?.key === key ? null : current))
  const same = (a: string | null, b: string) => !!a && a.toLowerCase() === b.toLowerCase()
  // The chosen face scrolls into view, by its own tile (a namesake on another dashboard is never it).
  const column = useRef<HTMLDivElement>(null)
  useEffect(() => {
    column.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [profile, otherProfile])
  const allLabel = t('All')
  return (
    <>
      {/* dnd kit's live region sits beside the tablist, which holds only its tabs. */}
      <SortableList
        ids={keys}
        strategy={verticalListSortingStrategy}
        modifiers={[onlyVertical]}
        onStart={() => {
          setMenu(null)
          setNamed(null)
        }}
        onMove={({ active, over }) => over && onMove?.(String(active.id), String(over.id), keys)}
      >
        <div className="profile-column" role="tablist" aria-orientation="vertical" aria-label={t('Profiles')} ref={column} onScroll={() => setNamed(null)}>
          <button
            role="tab"
            className={allLabel.length > 6 ? 'profile-column-all long longer' : allLabel.length > 3 ? 'profile-column-all long' : 'profile-column-all'}
            aria-selected={profile === null && !otherProfile}
            title={onShowInAll ? t('Right-click to choose which profiles All shows') : t('All')}
            onClick={() => (profile === null && onShowInAll ? onShowInAll() : onProfile(null))}
            onContextMenu={
              onShowInAll
                ? e => {
                    e.preventDefault()
                    onShowInAll()
                  }
                : undefined
            }
          >
            {allLabel}
          </button>
          <span className="profile-column-rule" aria-hidden="true" />
          {tiles.map(tile => {
            const { bot } = tile
            const chosen = tile.own ? same(profile, bot.name) : !!otherProfile && otherProfile.host === tile.host && same(otherProfile.name, bot.name)
            const badge = badgeFor?.(tile) ?? null
            const waiting = waits(tile)
            const fresh = !waiting && unread(tile)
            return (
              <SortableButton
                key={tile.key}
                id={tile.key}
                disabled={!canMove}
                role="tab"
                className="profile-column-face"
                aria-selected={chosen}
                aria-label={badge ? `${bot.title}, ${badge.name}` : bot.title}
                onMouseEnter={name(tile.key, badge ? `${bot.title} · ${badge.name}` : bot.title)}
                onMouseLeave={unname(tile.key)}
                onFocus={name(tile.key, badge ? `${bot.title} · ${badge.name}` : bot.title)}
                onBlur={unname(tile.key)}
                // The chosen face stays chosen: only All picks All (desktop #948, as the
                // phone's strip, where a tap on the chosen profile never leaves it).
                onClick={() => (chosen ? undefined : tile.own ? onProfile(bot.name) : onOther?.(tile))}
                onContextMenu={
                  onEditProfile || canMove
                    ? e => {
                        e.preventDefault()
                        setNamed(null)
                        // A keyboard-made contextmenu event comes at (0, 0): beside the face instead.
                        const box = e.currentTarget.getBoundingClientRect()
                        const fromPointer = e.clientX !== 0 || e.clientY !== 0
                        setMenu({ tile, x: fromPointer ? e.clientX : Math.round(box.right + 6), y: fromPointer ? e.clientY : Math.round(box.top) })
                      }
                    : undefined
                }
              >
                <BotAvatar bot={bot} size={34} moving host={tile.own ? undefined : tile.host} />
                {badge ? (
                  <span className="profile-column-badge">
                    <HostBadgeMark badge={badge} />
                  </span>
                ) : null}
                {waiting ? (
                  <span className="profile-column-waits" role="img" aria-label={t('{count} needs you', { count: waiting })}>
                    {waiting}
                  </span>
                ) : fresh ? (
                  <span className="profile-column-unread" role="img" aria-label={t('Unread')} />
                ) : null}
              </SortableButton>
            )
          })}
        </div>
      </SortableList>
      <ScrollHints scroller={column} />
      {named && !menu ? (
        <span className="profile-column-name" role="tooltip" style={{ top: named.top, left: named.left }}>
          {named.text}
        </span>
      ) : null}
      {menu ? (
        <div
          className="host-menu row-menu"
          role="menu"
          style={{ left: Math.min(menu.x, window.innerWidth - 200), top: Math.max(8, Math.min(menu.y, window.innerHeight - 170)) }}
        >
          <div className="menu-note profile-column-menu-head" role="presentation">
            <strong>{menu.tile.bot.title}</strong>
            {menu.tile.bot.model ? <span>{menu.tile.bot.model}</span> : null}
          </div>
          {onEditProfile ? (
            <button role="menuitem" onClick={() => onEditProfile(menu.tile.bot, menu.tile.own ? undefined : menu.tile.host)}>
              {t('Edit profile')}
            </button>
          ) : null}
          {canMove ? (
            <>
              <button role="menuitem" disabled={!step(menu.tile.key, -1)} onClick={() => step(menu.tile.key, -1)?.()}>
                {t('Move Earlier')}
              </button>
              <button role="menuitem" disabled={!step(menu.tile.key, 1)} onClick={() => step(menu.tile.key, 1)?.()}>
                {t('Move Later')}
              </button>
            </>
          ) : null}
        </div>
      ) : null}
    </>
  )
}
