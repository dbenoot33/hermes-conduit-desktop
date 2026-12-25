/**
 * A change another surface made that decides who's who in an open room over
 * Links (a mark in Settings > Multiplayer's Your other Hermes, issue 4795):
 * every room screen on that host reading `/rooms/people` reads it again, as
 * the phone's `refreshActiveRoomPeople` does. A room opened later reads it
 * fresh anyway; one on another host keeps its own people (desktop#2259).
 */
const listeners = new Map<string, Set<() => void>>()

/** Ask open room screens on `host` to read the room's people again. */
export function refreshOpenRoomPeople(host: string): void {
  for (const listener of [...(listeners.get(host) ?? [])]) listener()
}

/** Hear those asks for `host` while a room screen on it reads its room's people; returns the unsubscribe. */
export function onOpenRoomPeopleRefresh(host: string, listener: () => void): () => void {
  let onHost = listeners.get(host)
  if (!onHost) {
    onHost = new Set()
    listeners.set(host, onHost)
  }
  onHost.add(listener)
  return () => {
    onHost.delete(listener)
    if (!onHost.size) listeners.delete(host)
  }
}
