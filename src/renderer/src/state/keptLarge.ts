import { keptAnswersHost, withoutCredentials } from './keptAnswers'

/**
 * Answers too big for keptAnswers' one localStorage entry per dashboard,
 * kept in IndexedDB by dashboard and route: Hermes' plugin catalog is about
 * 10 MB now (2,700 plugins), so the 200 KB cap there never kept it and the
 * Plugins tab waited on a fresh read every time (Eric, 2026-11-29). Same
 * rules as keptAnswers: credentials left out, one dashboard's answers never
 * shown on another, and a dashboard no longer saved takes its own with it.
 * Reads are async; a page draws what comes back unless Hermes answered first.
 */

/** Nothing longer than this (JSON characters, about as many bytes for a catalog) is kept, so a write stays a moment's work. */
export const KEPT_LARGE_CHARS = 8_000_000

export interface LargeStore {
  get(key: string): Promise<unknown>
  put(key: string, value: unknown): Promise<void>
  keys(): Promise<string[]>
  remove(key: string): Promise<void>
}

const keyOf = (host: string, path: string) => `${host}\n${path}`

let store: LargeStore | null = null
/** The saved dashboards as last told, and those taken out since: a write still out for one taken out is taken back when it lands. */
let savedHosts: readonly string[] = []
let removedHosts = new Set<string>()

/** The store in use: IndexedDB in the app, in memory where there's none (tests). */
export function largeStore(): LargeStore {
  return (store ??= typeof indexedDB === 'undefined' ? memoryLargeStore() : indexedLargeStore())
}

/** For tests: another store, or the default again with null. */
export function setLargeStore(next: LargeStore | null): void {
  store = next
  savedHosts = []
  removedHosts = new Set()
}

export function memoryLargeStore(): LargeStore {
  const values = new Map<string, unknown>()
  return {
    get: async key => values.get(key),
    put: async (key, value) => void values.set(key, value),
    keys: async () => [...values.keys()],
    remove: async key => void values.delete(key)
  }
}

export function indexedLargeStore(name = 'conduit-kept-answers'): LargeStore {
  let opened: Promise<IDBDatabase> | null = null
  const db = () =>
    (opened ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(name, 1)
      request.onupgradeneeded = () => request.result.createObjectStore('answers')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    }))
  const run = async <T>(mode: IDBTransactionMode, act: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
    const answers = (await db()).transaction('answers', mode).objectStore('answers')
    return new Promise<T>((resolve, reject) => {
      const request = act(answers)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
  }
  return {
    get: key => run('readonly', answers => answers.get(key)),
    put: async (key, value) => void (await run('readwrite', answers => answers.put(value, key))),
    keys: async () => (await run('readonly', answers => answers.getAllKeys())).map(String),
    remove: async key => void (await run('readwrite', answers => answers.delete(key)))
  }
}

/** What Hermes answered on `path` last time on this dashboard (or on `host`, another combined one), or undefined. */
export async function keptLarge(path: string, host = keptAnswersHost()): Promise<unknown> {
  if (!host) return undefined
  try {
    return await largeStore().get(keyOf(host, path))
  } catch {
    return undefined
  }
}

/**
 * Keeps what a read on `path` answered, for the dashboard open when the read
 * started: an answer that lands after a switch is kept for none. With `host`
 * the read went to that dashboard by name, whichever one is open.
 */
export function largeKeeper(path: string, host?: string): (value: unknown) => void {
  const asked = host || keptAnswersHost()
  return value => {
    if (!asked || (!host && asked !== keptAnswersHost())) return
    const clean = withoutCredentials(value)
    let size = 0
    try {
      size = JSON.stringify(clean)?.length ?? 0
    } catch {
      return
    }
    if (!size || size > KEPT_LARGE_CHARS) return
    const key = keyOf(asked, path)
    void largeStore()
      .put(key, clean)
      // A dashboard forgotten while the write was out takes it with it.
      .then(() => (removedHosts.has(asked) ? largeStore().remove(key) : undefined))
      .catch(() => undefined)
  }
}

/** Forgets the answers of every dashboard not in `hosts` (signed out or removed). */
export async function forgetKeptLarge(hosts: readonly string[]): Promise<void> {
  for (const host of savedHosts) if (!hosts.includes(host)) removedHosts.add(host)
  for (const host of hosts) removedHosts.delete(host)
  savedHosts = [...hosts]
  try {
    const all = await largeStore().keys()
    for (const key of all) if (!hosts.includes(key.split('\n')[0]!)) await largeStore().remove(key)
  } catch {
    // Tried again on the next change of hosts.
  }
}
