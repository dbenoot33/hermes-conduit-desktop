/**
 * What the last few group chats opened in this window had read of their
 * logs, so a room stays on screen through a dropped connection, and one
 * opened while Hermes can't be reached shows what it had, as chats do
 * (transcriptCache.ts) and as the phone's rooms do. A log only ever grows,
 * so an open draws these at once and reads the log over them.
 */
import type { RoomEvent } from './groups'

export const KEPT_ROOMS = 8
/** The newest events kept of each, as many as the phone keeps in memory. */
export const KEPT_ROOM_EVENTS = 400

const logs = new Map<string, RoomEvent[]>()

/** `kind`: a room this dashboard hosts, or its copy of someone else's. */
const keyOf = (host: string, kind: 'room' | 'copy', id: string) => `${host}\n${kind}\n${id}`

export function keepRoomLog(host: string, kind: 'room' | 'copy', id: string, events: readonly RoomEvent[]): void {
  if (!events.length) return
  const key = keyOf(host, kind, id)
  logs.delete(key)
  logs.set(key, events.slice(-KEPT_ROOM_EVENTS))
  const mine = [...logs.keys()].filter(k => k.startsWith(`${host}\n`))
  for (const old of mine.slice(0, Math.max(0, mine.length - KEPT_ROOMS))) logs.delete(old)
}

export function keptRoomLog(host: string, kind: 'room' | 'copy', id: string): RoomEvent[] {
  return logs.get(keyOf(host, kind, id))?.slice() ?? []
}

/** The rooms kept for dashboards no longer saved go. */
export function forgetRoomLogHosts(hosts: readonly string[]): void {
  for (const key of [...logs.keys()]) if (!hosts.includes(key.slice(0, key.indexOf('\n')))) logs.delete(key)
}
