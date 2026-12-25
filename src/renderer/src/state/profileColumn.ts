/**
 * How Chats and Scheduled offer their profiles (Settings › Appearance › Profiles in Chats,
 * desktop#2341): Column, the faces beside the list, or Menu, one field above the list, which then has
 * the column's width. Kept on this computer like Chat list rows, for every window.
 */
import { useSyncExternalStore } from 'react'

export type ProfileSwitch = 'column' | 'menu'

/** The choice nobody made yet: kept as no key. */
export const DEFAULT_PROFILE_SWITCH: ProfileSwitch = 'column'

const KEY = 'conduit.profileSwitch'
/** Tells this window's list and setting; `storage` events only reach the other windows. */
const CHANGED = 'conduit:profile-switch'

export function readProfileSwitch(): ProfileSwitch {
  try {
    return localStorage.getItem(KEY) === 'menu' ? 'menu' : DEFAULT_PROFILE_SWITCH
  } catch {
    return DEFAULT_PROFILE_SWITCH
  }
}

export function applyProfileSwitch(value: ProfileSwitch): void {
  try {
    if (value === DEFAULT_PROFILE_SWITCH) localStorage.removeItem(KEY)
    else localStorage.setItem(KEY, value)
  } catch {
    // The column next time.
  }
  window.dispatchEvent(new Event(CHANGED))
}

function subscribe(onChange: () => void): () => void {
  const follow = (event: StorageEvent) => {
    // A null key is localStorage.clear() in another window.
    if (event.key === null || event.key === KEY) onChange()
  }
  window.addEventListener('storage', follow)
  window.addEventListener(CHANGED, onChange)
  return () => {
    window.removeEventListener('storage', follow)
    window.removeEventListener(CHANGED, onChange)
  }
}

/** The kept choice, read again when this window or another changes it. */
export function useProfileSwitch(): ProfileSwitch {
  return useSyncExternalStore(subscribe, readProfileSwitch, () => DEFAULT_PROFILE_SWITCH)
}
