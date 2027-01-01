/**
 * Settings > Appearance > Group chats (hermes-conduit issue 5660): whether the
 * chat list shows the group chats at all. Synced with the dashboard as the
 * phone's `app.group_chats_in_chats`, and kept on this computer per dashboard
 * so the list opens as it was. Shown until someone hides them.
 */
import { useSyncExternalStore } from 'react'
import { DEVICE_NAME, installationId, PREFS_PATH } from './pinnedOrder'

export const GROUP_CHATS_SYNC_KEY = 'app.group_chats_in_chats'
const KEY = 'conduit.groupChatsShown.v1'
const CHANGED = 'conduit:group-chats-shown'

type Http = (method: 'GET' | 'PUT', path: string, body?: unknown) => Promise<unknown>

export function readGroupChatsShown(host: string): boolean {
  try {
    return localStorage.getItem(`${KEY}.${host}`) !== 'off'
  } catch {
    return true
  }
}

function keep(host: string, shown: boolean): void {
  try {
    if (shown) localStorage.removeItem(`${KEY}.${host}`)
    else localStorage.setItem(`${KEY}.${host}`, 'off')
  } catch {
    // Not kept; the next connection reads the dashboard's again.
  }
  window.dispatchEvent(new Event(CHANGED))
}

/** Picks made in this window, so a read that began before one doesn't undo it. */
let picks = 0

/** Shows or hides them here at once and tells the dashboard; rejects when it didn't take it. */
export async function setGroupChatsShown(host: string, shown: boolean, http: Http): Promise<void> {
  picks++
  keep(host, shown)
  await http('PUT', PREFS_PATH, { installation_id: installationId(), device: DEVICE_NAME, changes: { [GROUP_CHATS_SYNC_KEY]: shown } })
}

/** Takes the dashboard's choice from a prefs answer; begun before the read is sent. */
export function groupChatsShownReader(host: string): (response: unknown) => void {
  const before = picks
  // Another window's pick shows here only as what's kept.
  const kept = readGroupChatsShown(host)
  return response => {
    const value = (response as { values?: Record<string, { value?: unknown }> } | null)?.values?.[GROUP_CHATS_SYNC_KEY]?.value
    if (typeof value === 'boolean' && picks === before && readGroupChatsShown(host) === kept) keep(host, value)
  }
}

function follow(notify: () => void): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key.startsWith(KEY)) notify()
  }
  window.addEventListener(CHANGED, notify)
  window.addEventListener('storage', onStorage)
  return () => {
    window.removeEventListener(CHANGED, notify)
    window.removeEventListener('storage', onStorage)
  }
}

export const useGroupChatsShown = (host: string): boolean => useSyncExternalStore(follow, () => readGroupChatsShown(host), () => true)
