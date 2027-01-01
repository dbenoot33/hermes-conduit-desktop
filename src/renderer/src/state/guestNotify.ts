/**
 * Guest access stage 3: a notification when one of this computer's guest replies finishes, or
 * stops to ask, in a chat the guest isn't looking at. It comes from the turns the main process
 * already reads off the owner's lane (no relay pairing: the relay sends only to iPhones), only
 * for owners whose plugin takes notifications (`push`) and with the guest's switch on. Conduit on
 * iPhone gets the same moments as pushes (GuestNotifications.swift).
 */
import { useEffect, useRef } from 'react'
import { t } from '../../../shared/i18n'
import { isClosed } from '../../../shared/guestTranscript'
import type { GuestOwner, GuestTurnEvent, GuestTurnRow } from '../../../shared/guestTypes'
import { notificationsEnabled, plainLine, showSpec, type NotificationSpec } from './notifications'
import { guestState } from './guestApp'
import { replyLine } from './replyLine'

/** Opens the guest app at a chat: `{ owner, bot, chat }` in the event's detail (GuestApp.tsx listens). */
export const GUEST_OPEN_CHAT_EVENT = 'conduit:guest-open-chat'

/** A notification's chat waiting for the guest app to open (it takes it as it mounts, or hears the event). */
let pendingOpen: { owner: string; bot: string; chat: string } | null = null
export function takePendingGuestOpen() {
  const taken = pendingOpen
  pendingOpen = null
  return taken
}
export function openGuestChat(target: { owner: string; bot: string; chat: string }) {
  pendingOpen = target
  window.dispatchEvent(new CustomEvent(GUEST_OPEN_CHAT_EVENT, { detail: target }))
}

/** The guest chat on screen in this window, set by GuestChat while it's drawn (`chat` null: a new chat;
 * `turn`: the turn started from that new chat, whose accept may name its chat before the screen switches). */
export const guestOnScreen: { owner: string | null; bot: string | null; chat: string | null; turn: string | null } =
  { owner: null, bot: null, chat: null, turn: null }

/**
 * Whether a turn's chat is the one in front of the guest: the window has focus and draws that chat.
 * A new chat on screen is null, while its turns say 'new' until the owner's accept lands, so a new
 * chat matches a 'new' turn of the same bot, or the turn it started once the accept names that chat.
 */
export function isWatching(onScreen: { owner: string | null; bot: string | null; chat: string | null; turn?: string | null },
  event: { owner: string; bot: string; chat: string; turn?: string }, focused: boolean): boolean {
  if (!focused || onScreen.owner !== event.owner) return false
  if (onScreen.chat === null) {
    return onScreen.bot === event.bot && (event.chat === 'new' || (onScreen.turn != null && onScreen.turn === event.turn))
  }
  return onScreen.chat === event.chat
}

/** What a turn's change notifies, or null: its close, or a question or approval newly waiting. */
export function guestNotification(prev: GuestTurnRow | undefined, next: GuestTurnEvent, owner: GuestOwner | undefined,
  watching: boolean): NotificationSpec | null {
  // A turn first seen closed (a window opened late, a relaunch) was never waited on here.
  if (!prev || !owner || !owner.features?.includes('push') || owner.notify === false || next.gone || watching) return null
  const bot = owner.bots.find((b) => b.id === next.bot)?.name ?? next.bot
  const tag = `guest:${owner.inbox}:${next.chat}`
  const prompt = next.snapshot.openPrompt
  if (prompt && !prompt.answered && prev?.snapshot.openPrompt?.id !== prompt.id) {
    return { title: bot, body: prompt.kind === 'approval' ? t('{bot} needs your approval: {text}', { bot, text: plainLine(prompt.text) }) : plainLine(prompt.text), tag }
  }
  if (!isClosed(next.snapshot.state) || isClosed(prev.snapshot.state)) return null
  if (next.snapshot.state.kind === 'done') return { title: bot, body: replyLine(next.snapshot.text) || t('{bot} replied.', { bot }), tag }
  return { title: bot, body: t("This reply didn't finish."), tag }
}

/**
 * In the main window: notifies for guest turns as they change. A click brings the window up on that
 * chat (`open`). A turn seen only once (a window opened late, a relaunch) never notifies.
 */
export function useGuestNotifications(enabled: boolean, open: (owner: string, bot: string, chat: string) => void): void {
  const seen = useRef(new Map<string, GuestTurnRow>())
  const opener = useRef(open)
  opener.current = open
  useEffect(() => {
    const guest = window.conduit?.guest
    if (!enabled || !guest) return
    return guest.onTurn((event) => {
      const key = `${event.owner}/${event.snapshot.turn}`
      const prev = seen.current.get(key)
      seen.current.set(key, event)
      if (seen.current.size > 500) seen.current.delete(seen.current.keys().next().value!)
      if (!notificationsEnabled() || typeof Notification === 'undefined') return
      const owner = guestState.owners?.find((o) => o.inbox === event.owner)
      const watching = isWatching(guestOnScreen, { ...event, turn: event.snapshot.turn }, document.hasFocus())
      const spec = guestNotification(prev, event, owner, watching)
      if (!spec) return
      const n = showSpec(spec)
      n.onclick = () => {
        window.conduit.window.show()
        opener.current(event.owner, event.bot, event.chat)
      }
    })
  }, [enabled])
}
