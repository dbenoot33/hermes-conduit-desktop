import { useCallback, useEffect, useRef, useState } from 'react'
import { gateway } from '../gateway'
import { uploadRoomAttachments, type StagedAttachment } from './attachments'
import { roomFilesText } from './roomFiles'
import {
  ROOM_POLL_MS,
  approveParams,
  approveResolved,
  driverStatus,
  logPage,
  mergeEvents,
  roomCapabilities,
  roomFromWire,
  roomMembers,
  listAllRooms,
  type DriverStatus,
  type Room,
  type RoomApproval,
  type RoomCapabilities,
  type RoomEvent
} from './groups'
import type { Bot } from './bots'
import { t } from '../../../shared/i18n'
import { everyWhileVisible } from './visibility'
import { keepsFor } from './savedHosts'
import { isMissingMethod } from './missingMethod'
import { STATUS_PATH } from './plugin'

const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
const uuid = () => crypto.randomUUID()

/** Ends a room for good (`groups.disband`, which a host reports as `canDisband`). */
export async function disbandRoom(roomId: string): Promise<void> {
  await gateway.rpc('groups.disband', { room_id: roomId })
}

/** How long the Disband confirmation waits for the host's `room_chats_kept` before it shows with the default warning. */
export const ROOM_CHATS_KEPT_BUDGET_MS = 1_500

/** Whether this host keeps its members' sessions when a room ends (the plugin's `room_chats_kept`); false when it doesn't say, or not within the budget. */
export async function readRoomChatsKept(): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<false>(resolve => {
    timer = setTimeout(() => resolve(false), ROOM_CHATS_KEPT_BUDGET_MS)
  })
  const read = (async () => {
    try {
      const body = await gateway.http('GET', STATUS_PATH, undefined, ROOM_CHATS_KEPT_BUDGET_MS)
      return !!body && typeof body === 'object' && (body as Record<string, unknown>).room_chats_kept === true
    } catch {
      return false
    }
  })()
  try {
    return await Promise.race([read, late])
  } finally {
    clearTimeout(timer)
  }
}

/** Whether Hermes hosts rooms here, and the rooms it hosts. Rooms are gateway-wide: no profile goes with these calls. */
/** Each dashboard's own rooms as last read, for a window a switch opened to draw at once. */
export const keptOwnRooms = new Map<string, { capabilities: RoomCapabilities; rooms: Room[]; at: number }>()

/** `host`: the dashboard this window shows. */
export function useRooms(connected: boolean, host = '') {
  const [capabilities, setCapabilities] = useState<RoomCapabilities | null>(() => keptOwnRooms.get(host)?.capabilities ?? null)
  const [rooms, setRooms] = useState<Room[] | null>(() => keptOwnRooms.get(host)?.rooms ?? null)
  const [error, setError] = useState<string | null>(null)
  /** The dashboard this window shows now, for a call that outlives a switch to another. */
  const shownHost = useRef(host)
  shownHost.current = host
  /** False once this window's view is gone: a host switch remounts it (App keys Shell by the dashboard), so the old instance's calls must not read on. */
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const load = useCallback(async () => {
    try {
      const caps = roomCapabilities(await gateway.rpc('groups.capabilities'))
      setCapabilities(caps)
      if (!caps.supported) {
        setRooms([])
        return
      }
      const listed = await listAllRooms((method, params) => gateway.rpc(method, params))
      if (keepsFor(host)) keptOwnRooms.set(host, { capabilities: caps, rooms: listed, at: Date.now() })
      setRooms(listed)
      setError(null)
    } catch (e) {
      // A gateway without the method has no rooms; anything else is worth saying.
      const text = message(e)
      if (isMissingMethod(e)) {
        setCapabilities({ supported: false, canStop: false, attachments: false })
        setRooms([])
      } else setError(text)
    }
  }, [host])

  useEffect(() => {
    if (!connected) return
    void load()
    // Every 30 s while the window shows, and at once when it shows again.
    return everyWhileVisible(() => void load(), 30_000)
  }, [connected, load])

  /** Make a room of these bots; `roomId` is reused on a retry so Hermes never makes a twin. */
  const create = useCallback(
    async (roomId: string, name: string, bots: Bot[]): Promise<Room> => {
      const members = roomMembers(bots)
      if (!members) throw new Error(t('Two of these agents would have the same @handle. Rename one, then try again.'))
      const result = await gateway.rpc<{ room?: unknown }>('groups.create', { room_id: roomId, name, members })
      const room = roomFromWire(result?.room)
      if (!room) throw new Error(t('Hermes didn’t say what room it made.'))
      setRooms(current => [room, ...(current ?? []).filter(r => r.roomId !== room.roomId)])
      void load()
      return room
    },
    [load]
  )

  /** Disbands a room, then reads the list again so its row goes: not when the window moved to another host meanwhile, whether
   *  that remounted this view (the app's switch) or changed its host, since the read would go to the host shown now. A refusal throws, for the caller to say. */
  const disband = useCallback(
    async (roomId: string) => {
      const startedOn = host
      await disbandRoom(roomId)
      if (!mounted.current || shownHost.current !== startedOn) return
      await load()
    },
    [load, host]
  )

  return { capabilities, rooms, error, refresh: load, create, disband }
}

export interface PendingSend {
  eventId: string
  text: string
  attachments: StagedAttachment[]
  failed?: string
}

export type RoomApprovalAnswer = { state: 'sending' } | { state: 'sent' } | { state: 'failed'; message: string }

/**
 * One open room: its log, read in pages and then every few seconds, its
 * driver's status, and sending. In a room with other people's agents,
 * files go through the plugin (`pluginFiles`) as `@file:` lines above the
 * words: Hermes' peer route carries no attachments.
 */
export function useRoom(room: Room | null, connected: boolean, pluginFiles = false) {
  const roomId = room?.roomId ?? null
  const viaPlugin = pluginFiles && room?.linked === true
  const [events, setEvents] = useState<RoomEvent[]>([])
  const [status, setStatus] = useState<DriverStatus>({ working: false, busy: [], disbanded: false, approvals: [] })
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState<PendingSend[]>([])
  const cursor = useRef(0)
  const ticket = useRef(0)
  /** Each approval's answer: on its way, sent, or failed with why; kept by the approval's id. */
  const [answers, setAnswers] = useState<Record<string, RoomApprovalAnswer>>({})

  const readLog = useCallback(async (id: string, mine: number) => {
    let more = true
    let fresh: RoomEvent[] = []
    while (more && mine === ticket.current) {
      const page = logPage(await gateway.rpc('groups.log', { room_id: id, since_seq: cursor.current, limit: 200 }))
      if (!page || mine !== ticket.current) return
      fresh = fresh.concat(page.events)
      if (page.events.length) cursor.current = Math.max(cursor.current, page.cursor)
      more = page.hasMore && page.events.length > 0
    }
    if (fresh.length && mine === ticket.current) {
      setEvents(current => mergeEvents(current, fresh))
      // A send the log now holds is no longer pending.
      const seen = new Set(fresh.filter(e => e.kind === 'message.user').map(e => String(e.payload.thread_id ?? '')))
      setPending(current => current.filter(p => !seen.has(p.eventId)))
    }
  }, [])

  const readState = useCallback(async (id: string, mine: number) => {
    const next = driverStatus(await gateway.rpc('groups.state', { room_id: id, include_disbanded: true }))
    if (mine !== ticket.current) return
    setStatus(current => (JSON.stringify(current) === JSON.stringify(next) ? current : next))
    // A failure whose approval the gateway no longer lists goes; sent answers and ones on their way stay.
    const listed = new Set((next.pendingApprovals ?? []).map(a => a.id))
    setAnswers(current => {
      const kept = Object.fromEntries(Object.entries(current).filter(([id, answer]) => answer.state !== 'failed' || listed.has(id)))
      return Object.keys(kept).length === Object.keys(current).length ? current : kept
    })
  }, [])

  useEffect(() => {
    const mine = ++ticket.current
    cursor.current = 0
    setEvents([])
    setPending([])
    setError(null)
    setAnswers({})
    setStatus({ working: false, busy: [], disbanded: false, approvals: [] })
    if (!roomId || !connected) return
    setLoading(true)
    void Promise.all([readLog(roomId, mine), readState(roomId, mine)])
      .catch(e => {
        if (mine === ticket.current) setError(message(e))
      })
      .finally(() => {
        if (mine === ticket.current) setLoading(false)
      })
    // Only while the window shows; showing it again reads at once.
    return everyWhileVisible(() => void Promise.all([readLog(roomId, mine), readState(roomId, mine)]).catch(() => undefined), ROOM_POLL_MS)
  }, [roomId, connected, readLog, readState])

  const send = useCallback(
    async (text: string, attachments: StagedAttachment[] = [], retryId?: string) => {
      const trimmed = text.trim()
      if (!roomId || (!trimmed && !attachments.length)) return
      // The event id is the retry key: the same id never posts twice.
      const eventId = retryId ?? uuid()
      setPending(current => [...current.filter(p => p.eventId !== eventId), { eventId, text: trimmed, attachments }])
      try {
        const payload: Record<string, unknown> = { text: trimmed, thread_id: eventId }
        if (attachments.length && viaPlugin)
          payload.text = await roomFilesText((path, body, timeoutMs) => gateway.http('POST', path, body, timeoutMs), trimmed, attachments)
        else if (attachments.length) payload.attachments = await uploadRoomAttachments((method, params) => gateway.rpc(method, params), roomId, attachments)
        await gateway.rpc('groups.send', { room_id: roomId, event_id: eventId, payload })
        setStatus(current => ({ ...current, working: true }))
        await readLog(roomId, ticket.current)
      } catch (e) {
        setPending(current => current.map(p => (p.eventId === eventId ? { ...p, failed: message(e) } : p)))
      }
    },
    [roomId, readLog, viaPlugin]
  )

  const stop = useCallback(async () => {
    if (!roomId) return
    try {
      await gateway.rpc('groups.stop', { room_id: roomId })
      await readState(roomId, ticket.current)
    } catch (e) {
      setError(message(e))
    }
  }, [roomId, readState])

  /** Saves the room's settings; the event id stays while the save is unchanged, so a retry returns the first save. */
  const saveKey = useRef<{ body: string; eventId: string } | null>(null)
  const saveContext = useCallback(
    async (save: Record<string, unknown>) => {
      if (!roomId) return
      const body = JSON.stringify(save)
      if (saveKey.current?.body !== body) saveKey.current = { body, eventId: uuid() }
      await gateway.rpc('groups.context', { room_id: roomId, event_id: saveKey.current.eventId, ...save })
      saveKey.current = null
      await Promise.all([readState(roomId, ticket.current), readLog(roomId, ticket.current)])
    },
    [roomId, readState, readLog]
  )

  /** Grants a discussion paused at its turn limit one more budget. */
  const continueDiscussion = useCallback(
    async (discussionEventId: string) => {
      if (!roomId) return
      await gateway.rpc('groups.continue', { room_id: roomId, discussion_event_id: discussionEventId })
      setStatus(current => ({ ...current, working: true }))
      await Promise.all([readState(roomId, ticket.current), readLog(roomId, ticket.current)])
    },
    [roomId, readState, readLog]
  )

  /** Run or Reject on a member's held tool call, once: the card shows the answer on its way, then the next status drops it. */
  const answering = useRef(new Set<string>())
  const approve = useCallback(
    async (approval: RoomApproval, choice: 'once' | 'deny') => {
      if (!roomId || !approval.choices.includes(choice) || answering.current.has(approval.id)) return
      const mine = ticket.current
      answering.current.add(approval.id)
      setAnswers(current => ({ ...current, [approval.id]: { state: 'sending' } }))
      try {
        const resolved = approveResolved(await gateway.rpc('groups.approve', approveParams(roomId, approval, choice)))
        if (mine !== ticket.current) return
        setAnswers(current => ({
          ...current,
          [approval.id]: resolved ? { state: 'sent' } : { state: 'failed', message: t('This approval is no longer active.') }
        }))
      } catch (e) {
        // A request the gateway no longer holds (answered elsewhere, timed out, the turn stopped) drops off with the next status.
        if (mine === ticket.current) setAnswers(current => ({ ...current, [approval.id]: { state: 'failed', message: message(e) } }))
      } finally {
        answering.current.delete(approval.id)
      }
      if (mine === ticket.current) await readState(roomId, mine).catch(() => undefined)
    },
    [roomId, readState]
  )

  return { events, status, loading, error, pending, send, stop, saveContext, continueDiscussion, approvals: status.pendingApprovals ?? [], answers, approve }
}
