import { useCallback, useEffect, useRef, useState } from 'react'
import { GatewayError, gateway, keptGateway } from '../gateway'
import { uploadRoomAttachments, type StagedAttachment } from './attachments'
import { roomFilesText } from './roomFiles'
import {
  ROOM_POLL_MS,
  approveParams,
  approveResolved,
  driverStatus,
  eventFromWire,
  logPage,
  mergeEvents,
  roomCapabilities,
  roomFromWire,
  roomMembers,
  listAllRooms,
  userEventId,
  type DriverStatus,
  type Room,
  type RoomApproval,
  type RoomCapabilities,
  type RoomEvent
} from './groups'
import type { Bot } from './bots'
import { parsePeople, type RoomPerson } from './roomChoices'
import { ROOM_PEOPLE_PATH } from './roomCopies'
import { onOpenRoomPeopleRefresh } from './roomPeopleRefresh'
import { dashboardHost } from './dashboardProfile'
import { keepRoomLog, keptRoomLog } from './keptRoomLogs'
import { t } from '../../../shared/i18n'
import { everyWhileVisible } from './visibility'
import { keepsFor } from './savedHosts'
import { isMissingMethod } from './missingMethod'
import { STATUS_PATH } from './plugin'

/** How many later polls a failed roster people read asks again (the phone's roomCopyNameReadLimit). */
export const ROOM_PEOPLE_RETRY_LIMIT = 5

const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
const uuid = () => crypto.randomUUID()

/** Ends a room for good (`groups.disband`, which a host reports as `canDisband`). */
export async function disbandRoom(roomId: string): Promise<void> {
  await disbandOn(gateway, roomId)
}

/** The same on another combined dashboard, through its kept connection. A refusal throws in words for the user. */
export async function disbandOn(on: Pick<typeof gateway, 'rpc'>, roomId: string): Promise<void> {
  try {
    await on.rpc('groups.disband', { room_id: roomId })
  } catch (e) {
    // Hermes ends a member's access on its own machine first; `detail` is the plugin's word on where reaching it stopped.
    if (!(e instanceof GatewayError) || e.reason !== 'peer_unreachable') throw e
    const words = t('A member’s Hermes didn’t confirm it. Try again once it’s online.')
    throw new Error(e.detail ? `${words} ${e.detail}` : words)
  }
}

/** How long the Disband confirmation waits for the host's `room_chats_kept` before it shows with the default warning. */
export const ROOM_CHATS_KEPT_BUDGET_MS = 1_500

/**
 * Whether this host keeps its members' sessions when a room ends (the plugin's `room_chats_kept`); false when it doesn't say, or not within the budget.
 * `host`: another combined dashboard's, read through its kept connection (its rooms' Delete Group Chat).
 */
export async function readRoomChatsKept(host?: string): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<false>(resolve => {
    timer = setTimeout(() => resolve(false), ROOM_CHATS_KEPT_BUDGET_MS)
  })
  const read = (async () => {
    try {
      const body = await (host ? keptGateway(host) : gateway).http('GET', STATUS_PATH, undefined, ROOM_CHATS_KEPT_BUDGET_MS)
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
  /** A room reply's thread, kept for its retry; absent for a message that opens its own. */
  threadId?: string
  failed?: string
}

export type RoomApprovalAnswer = { state: 'sending' } | { state: 'sent' } | { state: 'failed'; message: string }

/**
 * One open room: its log, read in pages and then every few seconds, its
 * driver's status, and sending. In a room with other people's agents,
 * files go through the plugin (`pluginFiles`) as `@file:` lines above the
 * words: Hermes' peer route carries no attachments.
 */
/** What a refused change to a room's members says, in the words Hermes' reasons mean. */
export function membersRefusal(e: unknown): string {
  const reason = e instanceof GatewayError ? e.reason : undefined
  if (reason === 'room_membership_busy') return t('The room is busy. Members can change once nobody in it is answering.')
  if (reason === 'runtime_coordination_required') return t('Hermes’ group chat worker isn’t running. Restart the Hermes gateway and try again.')
  // A change raced with one made elsewhere (the room's revision moved): the room is read again, so a retry works.
  if (reason && (reason.includes('revision') || reason.includes('conflict'))) return t("The room's members changed somewhere else just now. Try again.")
  return t('Could not change the members: {reason}', { reason: message(e) })
}

interface RoomPeopleControl {
  roomId: string | null
  reading: boolean
  scheduled: boolean
  /** A trigger arrived while a read was out: one more read covers it after this one. */
  wanted: boolean
  /** The last people read for this room failed. */
  failed: boolean
  /** Later polls a failed roster-triggered read still asks again. */
  retriesLeft: number
  /** The newest roster-change event seq already handled for this room. */
  rosterSeen: number
  /** This room was linked at the last render (false opens its first read when it becomes linked). */
  wasLinked: boolean
}

const peopleControl = (roomId: string | null): RoomPeopleControl => ({
  roomId,
  reading: false,
  scheduled: false,
  wanted: false,
  failed: false,
  retriesLeft: 0,
  rosterSeen: 0,
  wasLinked: false
})

export function useRoom(room: Room | null, connected: boolean, pluginFiles = false, readPeople = true) {
  const roomId = room?.roomId ?? null
  const linked = room?.linked === true
  const viaPlugin = pluginFiles && linked
  // What it had read shows from the first frame.
  const [events, setEvents] = useState<RoomEvent[]>(() => (roomId ? keptRoomLog(dashboardHost(), 'room', roomId) : []))
  const [status, setStatus] = useState<DriverStatus>({ working: false, busy: [], disbanded: false, approvals: [] })
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState<PendingSend[]>([])
  const [whosWho, setWhosWho] = useState<{ roomId: string; people: Map<string, RoomPerson> } | null>(null)
  const cursor = useRef(0)
  /** The room `events` is drawn for, by its dashboard. */
  const drawn = useRef<{ host: string; roomId: string | null } | null>(null)
  drawn.current ??= { host: dashboardHost(), roomId }
  const ticket = useRef(0)
  /** Each approval's answer: on its way, sent, or failed with why; kept by the approval's id. */
  const [answers, setAnswers] = useState<Record<string, RoomApprovalAnswer>>({})
  /** What Hermes named each message sent from here, by the id it was sent under: the log draws it under that name. */
  const landed = useRef(new Map<string, string>())
  const landedAs = useCallback((eventId: string) => landed.current.get(eventId), [])
  const noteLanded = useCallback((eventId: string, as: string) => {
    landed.current.set(eventId, as)
    // Only a send still settling on screen asks.
    if (landed.current.size > 20) landed.current.delete(landed.current.keys().next().value!)
  }, [])
  const pendingRef = useRef(pending)
  pendingRef.current = pending
  const linkedRef = useRef(linked)
  linkedRef.current = linked
  const readPeopleRef = useRef(readPeople)
  readPeopleRef.current = readPeople
  const alive = useRef(true)
  const people = useRef<RoomPeopleControl>(peopleControl(roomId))
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  /** Reads who's who in the open room; triggers that arrive while it is out coalesce into one more read after it. */
  const drainPeople = useCallback(async () => {
    const control = people.current
    if (control.reading || !control.roomId) return
    control.reading = true
    try {
      for (;;) {
        control.wanted = false
        const id: string = control.roomId
        try {
          const answer = await gateway.http('GET', `${ROOM_PEOPLE_PATH}?room_id=${encodeURIComponent(id)}`)
          if (!alive.current || people.current !== control) return
          control.failed = false
          if (!control.wanted) control.retriesLeft = 0
          setWhosWho({ roomId: id, people: parsePeople(answer) })
        } catch {
          if (!alive.current || people.current !== control) return
          // Keep the last people on hand; a roster-triggered read asks again on later polls.
          control.failed = true
        }
        if (!control.wanted) break
      }
    } finally {
      if (people.current === control) control.reading = false
    }
  }, [])

  /**
   * Asks for a people read, coalescing triggers that land together. A roster trigger
   * (`roster` true: a `room.members_changed` or the room turning linked) also lets a
   * failed read retry on later polls, up to ROOM_PEOPLE_RETRY_LIMIT.
   */
  const schedulePeople = useCallback(
    (roster: boolean) => {
      const control = people.current
      if (!control.roomId) return
      if (roster) control.retriesLeft = ROOM_PEOPLE_RETRY_LIMIT
      if (control.reading) {
        control.wanted = true
        return
      }
      if (control.scheduled) return
      control.scheduled = true
      queueMicrotask(() => {
        control.scheduled = false
        if (!alive.current || people.current !== control) return
        if (control.reading) {
          control.wanted = true
          return
        }
        void drainPeople()
      })
    },
    [drainPeople]
  )

  /** Reads `/rooms/people` again now (Group Info's change, a peer mark saved while the room is open). */
  const refreshPeople = useCallback(() => {
    const control = people.current
    if (control.roomId && linkedRef.current && readPeopleRef.current) schedulePeople(false)
  }, [schedulePeople])

  /** A failed roster people read is asked again on later polls, even ones that bring no events. */
  const retryPeopleOnPoll = useCallback(() => {
    const control = people.current
    if (!control.roomId || !linkedRef.current || !readPeopleRef.current) return
    if (!control.failed || control.retriesLeft <= 0 || control.reading || control.scheduled) return
    control.retriesLeft -= 1
    schedulePeople(false)
  }, [schedulePeople])

  useEffect(
    () =>
      // Only a mark saved on the dashboard this window shows is this room's news (desktop#2259).
      onOpenRoomPeopleRefresh(dashboardHost(), () => {
        const control = people.current
        if (control.roomId && linkedRef.current && readPeopleRef.current) schedulePeople(false)
      }),
    [schedulePeople]
  )

  const readLog = useCallback(
    async (id: string, mine: number, initial = false) => {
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
        // A roster change in any fresh page (a poll, a send's own read) reads who's in the room again;
        // the opening tail's events are already what the opening people read sees.
        const rosterSeq = fresh.reduce((max, e) => (e.kind === 'room.members_changed' ? Math.max(max, e.seq) : max), 0)
        const control = people.current
        if (rosterSeq > control.rosterSeen) {
          control.rosterSeen = rosterSeq
          if (!initial && linkedRef.current && readPeopleRef.current) schedulePeople(true)
        }
        // A send the log now holds is no longer pending (by the thread of a new message or the gateway's id for a reply).
        const userEvents = fresh.filter(e => e.kind === 'message.user')
        const accepted = new Set(userEvents.map(e => String(e.payload.thread_id ?? '')))
        const eventIds = new Set(userEvents.map(e => e.eventId))
        if (pendingRef.current.length) {
          for (const p of pendingRef.current) {
            const opened = userEvents.find(e => e.payload.thread_id === p.eventId)
            if (opened) {
              noteLanded(p.eventId, opened.eventId)
              continue
            }
            const filed = await userEventId(p.eventId)
            if (eventIds.has(filed)) {
              noteLanded(p.eventId, filed)
              accepted.add(p.eventId)
            }
            if (mine !== ticket.current) return
          }
        }
        setPending(current => current.filter(p => !accepted.has(p.eventId)))
      }
    },
    [schedulePeople, noteLanded]
  )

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

  // Kept as they come, under the room they were read for. Before the open below: events that land in the same
  // render as another room are still the last one's.
  useEffect(() => {
    if (drawn.current?.roomId) keepRoomLog(drawn.current.host, 'room', drawn.current.roomId, events)
  }, [events])

  useEffect(() => {
    const mine = ++ticket.current
    cursor.current = 0
    // What the room had read shows at once and the log is read over it. The room already drawn keeps all
    // it has through a drop, which can be more than what's kept of a room that was left.
    const host = dashboardHost()
    if (drawn.current?.host !== host || drawn.current.roomId !== roomId) setEvents(roomId ? keptRoomLog(host, 'room', roomId) : [])
    drawn.current = { host, roomId }
    setPending([])
    landed.current.clear()
    setError(null)
    setAnswers({})
    setStatus({ working: false, busy: [], disbanded: false, approvals: [] })
    setWhosWho(null)
    people.current = peopleControl(roomId)
    if (!roomId || !connected) {
      // A read the drop cut off is no longer loading.
      setLoading(false)
      return
    }
    setLoading(true)
    void Promise.all([readLog(roomId, mine, true), readState(roomId, mine)])
      .catch(e => {
        if (mine === ticket.current) setError(message(e))
      })
      .finally(() => {
        if (mine === ticket.current) setLoading(false)
      })
    // Only while the window shows; showing it again reads at once.
    return everyWhileVisible(() => {
      // A roster people read that failed on an earlier poll is asked again now, before this poll's reads.
      if (mine === ticket.current) retryPeopleOnPoll()
      void Promise.all([readLog(roomId, mine), readState(roomId, mine)]).catch(() => undefined)
    }, ROOM_POLL_MS)
  }, [roomId, connected, readLog, readState, retryPeopleOnPoll])

  // Reading an already-linked room on open, or a room that becomes linked on a poll, reads who's who.
  // Events already on hand are covered by that first read, so a roster trigger at the same time coalesces with it.
  useEffect(() => {
    if (!roomId || !connected || !readPeople) return
    const control = people.current
    if (control.roomId !== roomId) return
    if (!linked) {
      control.wasLinked = false
      return
    }
    if (control.wasLinked) return
    control.wasLinked = true
    const seen = events.reduce((max, e) => (e.kind === 'room.members_changed' ? Math.max(max, e.seq) : max), 0)
    control.rosterSeen = Math.max(control.rosterSeen, seen)
    schedulePeople(true)
  }, [linked, roomId, connected, readPeople, events, schedulePeople])

  const send = useCallback(
    async (text: string, attachments: StagedAttachment[] = [], retryId?: string, threadId?: string) => {
      const trimmed = text.trim()
      if (!roomId || (!trimmed && !attachments.length)) return
      // The event id is the retry key: the same id never posts twice.
      const eventId = retryId ?? uuid()
      const mine = ticket.current
      setPending(current => [...current.filter(p => p.eventId !== eventId), { eventId, text: trimmed, attachments, ...(threadId ? { threadId } : {}) }])
      try {
        const payload: Record<string, unknown> = { text: trimmed, thread_id: threadId ?? eventId }
        if (attachments.length && viaPlugin)
          payload.text = await roomFilesText((path, body, timeoutMs) => gateway.http('POST', path, body, timeoutMs), trimmed, attachments)
        else if (attachments.length) payload.attachments = await uploadRoomAttachments((method, params) => gateway.rpc(method, params), roomId, attachments)
        const result = await gateway.rpc<{ event?: unknown }>('groups.send', { room_id: roomId, event_id: eventId, payload })
        if (mine === ticket.current) {
          const sent = eventFromWire(result?.event)
          if (sent) {
            noteLanded(eventId, sent.eventId)
            setEvents(current => mergeEvents(current, [sent]))
            setPending(current => current.filter(p => p.eventId !== eventId))
          }
          setStatus(current => ({ ...current, working: true }))
        }
        await readLog(roomId, mine)
      } catch (e) {
        if (mine === ticket.current) setPending(current => current.map(p => (p.eventId === eventId ? { ...p, failed: message(e) } : p)))
      }
    },
    [roomId, readLog, viaPlugin, noteLanded]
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

  /**
   * Adds a bot to the room or takes one out (`groups.members.update`, hermes-conduit#4704): the whole roster after the
   * change, with the room's revision, so a change made elsewhere meanwhile is refused. The event id stays while the
   * change is the same one, so a retry isn't applied twice. Throws what to show.
   */
  const memberKey = useRef<{ body: string; eventId: string } | null>(null)
  const changeMembers = useCallback(
    async (members: Record<string, unknown>[], revision: number | undefined) => {
      if (!roomId) return
      const body = JSON.stringify(members)
      if (memberKey.current?.body !== body) memberKey.current = { body, eventId: uuid() }
      try {
        await gateway.rpc('groups.members.update', { room_id: roomId, event_id: memberKey.current.eventId, expected_revision: revision ?? 0, members })
      } catch (e) {
        throw new Error(membersRefusal(e))
      }
      memberKey.current = null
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

  return {
    events,
    status,
    loading,
    error,
    pending,
    send,
    stop,
    saveContext,
    changeMembers,
    continueDiscussion,
    approvals: status.pendingApprovals ?? [],
    answers,
    approve,
    whosWho,
    refreshPeople,
    landedAs
  }
}
