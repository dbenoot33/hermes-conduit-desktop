/** The target can be a different dashboard. Pin the dashboard that opened the sheet
 * so a handoff cannot paint a stale roster before the close effect runs. */
export interface GuestShareTarget {
  host: string
  openedOn: string
}

export function liveGuestShare<T extends GuestShareTarget>(share: T | null, statusUrl: string): T | null {
  return share?.openedOn === statusUrl ? share : null
}
