import { useMemo } from 'react'
import { terminalScope } from './terminalPanes'

/** The shells this window last used, by folder. Only another sign-in starts
 * them over: a reconnect or a renamed dashboard also brings a new status, and
 * must not refuse Insert in a shell that is still open or drop a typed draft. */
export function useWindowChoices(status: { url?: string; username?: string; method?: string }): Map<string, string> {
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => new Map<string, string>(), [status.url, status.username, status.method])
}

/** Device-local pointers to Hermes sessions, never terminal contents, titles,
 * credentials, commands or a replacement for the host's authoritative list. */
export type Sessions = Record<'recent' | 'pinned' | 'closed' | 'hidden', string[]>
export type SessionAction = 'visit' | 'pin' | 'unpin' | 'close' | 'hide' | 'forget'
const storageKey = 'conduit.codeSessions'
const fields = ['recent', 'pinned', 'closed', 'hidden'] as const

function clean(input: Partial<Sessions> | null | undefined): Sessions {
  const result: Sessions = { recent: [], pinned: [], closed: [], hidden: [] }
  for (const field of fields) {
    const values = input?.[field]
    if (Array.isArray(values)) {
      result[field] = [...new Set(values.filter(id => typeof id === 'string' && id))].slice(0, 64)
    }
  }
  return result
}

function saved(): Record<string, Sessions> {
  const raw = JSON.parse(localStorage.getItem(storageKey) || '{}')
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
}

export function readSessions(scope: string | null): Sessions {
  try {
    return clean(scope ? saved()[scope] : null)
  } catch {
    return clean(null)
  }
}

// Apply just this intent to the latest saved workspace. Another Code window
// may have changed unrelated pins or closed tabs since this drawer mounted.
export function saveSessions(scope: string | null, update: (current: Sessions) => Sessions) {
  if (!scope) return
  try {
    const all = saved()
    const current = clean(all[scope])
    const sessions = update(current)
    if (sessions === current) return
    delete all[scope]
    if (fields.some(key => sessions[key].length)) all[scope] = clean(sessions)
    localStorage.setItem(storageKey, JSON.stringify(Object.fromEntries(Object.entries(all).slice(-30))))
  } catch {
    // Storage may be disabled. Keep the in-memory session controls usable.
  }
}

// An empty list after a restart is not a request to delete local history.
export function removeSession(state: Sessions, id: string): Sessions {
  return clean(Object.fromEntries(fields.map(key => [key, state[key].filter(other => other !== id)])))
}

export function recentFolders(host: string, profile?: string, account?: string): string[] {
  try {
    return Object.keys(saved()).reverse().flatMap(key => {
      try {
        const root = JSON.parse(key)[3]
        return singleLine(root, 4096) && root.startsWith('/') && terminalScope(host, profile, root, account) === key ? [root] : []
      } catch { return [] }
    })
  } catch { return [] }
}

export function tmuxAttachCommand(name: string) {
  // tmux also tries client names and tty aliases before rejecting an exact target.
  if (!/^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$/.test(name) || /^(?:tty|pty|client-|console$|ptmx$)/.test(name)) return null
  // -N never starts a server. Quote the exact-match prefix for shells such as zsh.
  return "tmux -N attach-session -t '=" + name + "'"
}

export function tmuxCommand(name: string) {
  return /^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$/.test(name) ? 'tmux new-session -A -s ' + name : null
}

export function updateSession(state: Sessions, id: string, action: SessionAction): Sessions {
  const remove = (ids: string[]) => ids.filter(other => id !== other)
  const first = (ids: string[]) => [id, ...remove(ids)]
  switch (action) {
    case 'visit':
      if (state.recent[0] === id && !state.closed.includes(id) && !state.hidden.includes(id)) return state
      return { ...state, closed: remove(state.closed), hidden: remove(state.hidden), recent: first(state.recent) }
    case 'close':
      return { ...state, closed: first(state.closed), recent: first(state.recent) }
    case 'hide':
      return { ...state, hidden: first(state.hidden), closed: remove(state.closed) }
    case 'pin':
      return { ...state, pinned: first(state.pinned) }
    case 'unpin':
      return { ...state, pinned: remove(state.pinned) }
    case 'forget':
      return { ...state, recent: remove(state.recent), pinned: remove(state.pinned) }
  }
}

export const terminalCommands = ['claude --resume', 'claude --continue', 'tmux ls', 'tmux attach', 'tmux attach -t '] as const

export type Shortcut = { label: string; command: string }
const shortcutsKey = 'conduit.codeShortcuts'

export function singleLine(value: unknown, max = 1024): value is string {
  return typeof value === 'string' && !!value.trim() && value.length <= max &&
    !/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(value)
}

export function validShortcut(value: unknown): value is Shortcut {
  const item = value as Partial<Shortcut> | null
  return singleLine(item?.label, 80) && singleLine(item?.command)
}

function custom(): Record<string, Shortcut[]> {
  const data = JSON.parse(localStorage.getItem(shortcutsKey) || '{}')
  return data && typeof data === 'object' && !Array.isArray(data) ? data : {}
}

function shortcuts(items: Shortcut[] | undefined) {
  return Array.isArray(items) ? items.filter(validShortcut).slice(0, 32) : []
}

export function readShortcuts(scope: string | null) {
  try { return scope ? shortcuts(custom()[scope]) : [] } catch { return [] }
}

// Another Code window can change this workspace while Sessions is open.
// Append to the latest list. Only edit or delete the row the user reviewed.
export function saveShortcut(scope: string | null, shown: Shortcut[], index: number, next?: Shortcut) {
  if (!scope || (next && !validShortcut(next))) return false
  try {
    const data = custom()
    const items = shortcuts(data[scope])
    if (index === shown.length && next) {
      if (items.length >= 32) return 'changed'
      items.push(next)
    } else {
      const before = shown[index]
      const current = items[index]
      if (!before || !current || before.label !== current.label || before.command !== current.command) return 'changed'
      if (next) items[index] = next
      else items.splice(index, 1)
    }
    if (items.length) data[scope] = items.map(({ label, command }) => ({ label, command }))
    else delete data[scope]
    localStorage.setItem(shortcutsKey, JSON.stringify(data))
    return items
  } catch { return false }
}
