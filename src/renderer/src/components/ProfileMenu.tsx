import { t } from '@shared/i18n'
import type { MixedTile } from '../state/botOrder'
import type { HostBadge } from '../state/keptHosts'
import { applyProfileSwitch, useProfileSwitch, type ProfileSwitch } from '../state/profileColumn'
import { BotAvatar } from './BotsHome'
import { HostBadgeMark } from './CombinedDashboards'
import { Select } from './Select'

/** The menu's rows that aren't a profile; a tile's key is never empty nor starts with a space. */
const ALL = ''
const SHOW_IN_ALL = ' show-in-all'
/** The list still shows a profile its dashboard no longer has. */
const GONE = ' gone'

/**
 * The profile column's faces as one field above the list, for a person who
 * wants the column's width for their chats (Settings › Appearance › Profiles
 * in Chats, desktop#2341). It holds what the column does: All, every profile
 * in the same order with its dashboard's badge, its unread dot and the count
 * waiting on you, and Show in All. Closed, it still says when a profile the
 * list isn't showing waits on you or has something new.
 */
export function ProfileMenu({
  tiles,
  profile,
  otherProfile = null,
  onProfile,
  onOther,
  badgeFor,
  unread,
  waits,
  leftOut = [],
  onShowInAll
}: {
  tiles: readonly MixedTile[]
  profile: string | null
  /** Another dashboard's profile the list shows. */
  otherProfile?: { host: string; name: string } | null
  onProfile: (profile: string | null) => void
  onOther?: (tile: MixedTile) => void
  badgeFor?: (tile: MixedTile) => HostBadge | null
  unread?: (tile: MixedTile) => boolean
  waits?: (tile: MixedTile) => number
  /** The profiles Show in All leaves out of All. */
  leftOut?: readonly string[]
  onShowInAll?: () => void
}) {
  const same = (a: string | null, b: string) => !!a && a.toLowerCase() === b.toLowerCase()
  const chosen = otherProfile
    ? tiles.find(tile => !tile.own && tile.host === otherProfile.host && same(otherProfile.name, tile.bot.name))
    : tiles.find(tile => tile.own && same(profile, tile.bot.name))
  const gone = chosen ? null : (otherProfile?.name ?? profile)
  const mark = (waiting: number, fresh: boolean) =>
    waiting ? (
      <span className="profile-menu-waits" role="img" aria-label={t('{count} needs you', { count: waiting })}>
        {waiting}
      </span>
    ) : fresh ? (
      <span className="profile-menu-unread" role="img" aria-label={t('Unread')} />
    ) : null
  const label = (tile: MixedTile, marked: boolean) => {
    const badge = badgeFor?.(tile) ?? null
    return (
      <span className="settings-profile-option">
        <BotAvatar bot={tile.bot} size={22} host={tile.own ? undefined : tile.host} />
        <span className="settings-profile-name">{tile.bot.title}</span>
        {badge ? <HostBadgeMark badge={badge} /> : null}
        {marked ? mark(waits?.(tile) ?? 0, unread?.(tile) ?? false) : null}
      </span>
    )
  }
  // All lists its profiles' chats, marks and all; the marks of the ones it leaves out, or of the others beside one
  // profile, would go unseen.
  const others =
    profile === null && !otherProfile
      ? tiles.filter(tile => tile.own && leftOut.some(name => same(name, tile.bot.name)))
      : tiles.filter(tile => tile !== chosen)
  return (
    <div className="profile-menu">
      <Select
        className="profile-menu-select"
        value={chosen?.key ?? (gone ? GONE : ALL)}
        aria-label={t('Profile')}
        shownLabel={chosen ? label(chosen, false) : (gone ?? t('All'))}
        onChange={key => {
          if (key === ALL) return onProfile(null)
          if (key === SHOW_IN_ALL) return onShowInAll?.()
          const tile = tiles.find(each => each.key === key)
          if (tile) tile.own ? onProfile(tile.bot.name) : onOther?.(tile)
        }}
      >
        <option value={ALL}>{t('All')}</option>
        {tiles.map(tile => (
          <option key={tile.key} value={tile.key}>
            {label(tile, true)}
          </option>
        ))}
        {gone ? <option value={GONE}>{gone}</option> : null}
        {onShowInAll ? <option value={SHOW_IN_ALL}>{t('Show in All')}…</option> : null}
      </Select>
      {mark(
        others.reduce((sum, tile) => sum + (waits?.(tile) ?? 0), 0),
        others.some(tile => unread?.(tile))
      )}
    </div>
  )
}

/** Settings › Appearance › Profiles in Chats. Kept on this computer. */
export function ProfileSwitchSetting() {
  const shown = useProfileSwitch()
  return (
    <section className="pset-section">
      <h2 data-setting="appearance.profileSwitch">{t('Profiles in Chats')}</h2>
      <p className="meta">{t('With more than one profile, Chats and Scheduled show them in a column beside the list, or in one menu above it, which leaves the list more room.')}</p>
      <Select segments value={shown} onChange={picked => applyProfileSwitch(picked as ProfileSwitch)} aria-label={t('Profiles in Chats')}>
        <option value="column">{t('Column')}</option>
        <option value="menu">{t('Menu')}</option>
      </Select>
    </section>
  )
}
