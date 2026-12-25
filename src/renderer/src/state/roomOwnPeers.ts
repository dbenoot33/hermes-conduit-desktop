/**
 * Your other Hermes among a room's Hermes peers (the phone's RoomOwnPeer,
 * notifier#1644): the installations that joined rooms this Hermes hosts
 * through Hermes' own peering (not a Link), each marked as yours or not. A
 * room of only your own Hermes runs here without your room rules. The marks
 * are this Hermes' alone (Eric, 2026-12-17): another Hermes keeps its own.
 */

import { t } from '../../../shared/i18n'
import { ROOMS_PATH, type Http } from './roomLinks'

/** `GET/PUT /rooms/own-peers`. */
export const ROOM_OWN_PEERS_CAPABILITY = 'room-own-peers'

export interface RoomOwnPeer {
  id: string
  /** The handles its bots go by in this Hermes' rooms. */
  handles: string[]
  /** The rooms' names. */
  rooms: string[]
  own: boolean
}

type Row = Record<string, unknown>
const obj = (value: unknown): Row | null => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Row) : null)

export function parseOwnPeers(value: unknown): RoomOwnPeer[] | null {
  const row = obj(value)
  if (row?.ok !== true || !Array.isArray(row.peers)) return null
  return row.peers.flatMap((raw): RoomOwnPeer[] => {
    const peer = obj(raw)
    if (!peer || typeof peer.peer_id !== 'string' || !peer.peer_id || typeof peer.own !== 'boolean') return []
    const handles = (Array.isArray(peer.handles) ? peer.handles : []).flatMap(h => (typeof h === 'string' && h.trim() ? [h.trim()] : []))
    const rooms = (Array.isArray(peer.rooms) ? peer.rooms : []).flatMap(room => {
      const name = typeof obj(room)?.name === 'string' ? (obj(room)!.name as string).trim() : ''
      return name ? [name] : []
    })
    return [{ id: peer.peer_id, handles, rooms, own: peer.own }]
  })
}

/** The bots' handles, or the peer id when no room names it now. */
export function ownPeerName(peer: RoomOwnPeer): string {
  return peer.handles.length ? peer.handles.map(h => `@${h}`).join(', ') : peer.id
}

const unexpected = () => new Error(t('The CollaborativeIA notifier plugin gave an unexpected answer. Update it on your Hermes host and try again.'))

export function ownPeersClient(http: Http) {
  return {
    list: async (): Promise<RoomOwnPeer[]> => {
      const peers = parseOwnPeers(await http('GET', `${ROOMS_PATH}/own-peers`))
      if (!peers) throw unexpected()
      return peers
    },
    /** Marks a peer as your own on this Hermes, or not: the mark as the plugin now keeps it. */
    set: async (peerId: string, own: boolean): Promise<boolean> => {
      const answer = obj(await http('PUT', `${ROOMS_PATH}/own-peers`, { peer_id: peerId, own }))
      const peer = obj(answer?.peer)
      if (answer?.ok !== true || peer?.peer_id !== peerId || typeof peer.own !== 'boolean') throw unexpected()
      return peer.own
    }
  }
}
