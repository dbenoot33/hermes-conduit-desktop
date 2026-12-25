/**
 * Host/profile scoping for local notifications and read/clear traffic: the
 * same profile may exist on another dashboard, so clears and reads follow the
 * host and profile that showed or read the chat.
 */

export interface NotificationScope {
  /** Normalized host; undefined means any host (only where the caller polls one host's lists). */
  host?: string
  /** Normalized profile key; undefined means any profile. */
  profile?: string
}

export const normalizeProfile = (profile?: string): string => {
  const name = (profile ?? '').trim()
  return !name || name.toLowerCase() === 'default' ? '' : name
}

export const profileKey = (profile?: string): string => normalizeProfile(profile).toLowerCase()

export const normalizeHost = (host?: string): string => (host ?? '').trim().replace(/\/+$/, '')

export const notificationScope = (host?: string, profile?: string): NotificationScope => ({
  host: normalizeHost(host),
  profile: profileKey(profile)
})

export function scopeMatches(entry: { host?: string; profile?: string }, scope?: NotificationScope): boolean {
  if (!scope) return true
  if (scope.host !== undefined && normalizeHost(entry.host) !== normalizeHost(scope.host)) return false
  if (scope.profile !== undefined) {
    // A notification whose chat wasn't in any list when it arrived has no profile (or the default one)
    // and must still close when its chat is read or cleared on any one profile.
    const entryProfile = normalizeProfile(entry.profile)
    if (entryProfile && profileKey(entryProfile) !== profileKey(scope.profile)) return false
  }
  return true
}
