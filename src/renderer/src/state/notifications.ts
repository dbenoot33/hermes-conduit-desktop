/**
 * System notifications: a turn that finished, and something that needs the
 * user, in a chat they aren't looking at (or with the window away). A click
 * brings the window back on that chat.
 */
import type { OpenChatRequest, PendingRequest } from '../../../shared/ipc'
import { inputPromptView } from './inputPrompts'
import { approvalView, clarifyQuestions } from './needsYou'
import { silenceShown } from './silence'
import { cleanTitle, plainLine } from './text'
import { t } from '../../../shared/i18n'
import { loadNotificationSound, playNotificationSound, withNotificationSound } from './notificationSound'
import { SystemNotification } from './systemNotification'

export { plainLine }

export interface ChatRef {
  storedId: string | null
  profile?: string
  title?: string
  /** The chat's bot as the window names it: a reply in an untitled chat is titled by it, any other names it last. */
  bot?: string
  /** The bot's own Bot Chat, which opens as Bots opens it. */
  botChat?: boolean
}

/**
 * Keeps the open chat's notification ref by its live id. Just after a pick the
 * pane still holds the last chat's live id for a render, under the new pick's
 * profile, bot and title: that chat's ref isn't rewritten with them, so a reply
 * in Furina's chat, left for Zhongli's, isn't notified as Zhongli's (Eric,
 * 2026-11-26). `liveProfile` is the profile the live session opened in.
 */
/** A pick is the pane's chat only when a real selection matches the stored chat (issue 577). */
export function isPanePick(chatStoredId: string | null | undefined, selectedId: string | null | undefined): boolean {
  return selectedId ? chatStoredId === selectedId : !chatStoredId
}

/** The title written to a chat's ref: a pick's bot name only while the pane really holds that pick. */
export function notificationTitleFor(opts: {
  pick: boolean
  workItem?: unknown
  botChat?: boolean
  title?: string | null
  chatTitle?: string | null
  selectedTitle?: string | null
}): string {
  if (!opts.pick) return cleanTitle(opts.chatTitle || '')
  if (opts.workItem || opts.botChat) return opts.title || ''
  return cleanTitle(opts.chatTitle || opts.selectedTitle || '')
}

export function keepChatRef(
  chats: Map<string, ChatRef>,
  liveId: string | null,
  liveProfile: string | undefined,
  pickedProfile: string | undefined,
  ref: ChatRef
): void {
  if (!liveId) return
  // No profile is the default one, on either side: a default chat's session never takes the next pick's.
  const same = (liveProfile ?? 'default').toLowerCase() === (pickedProfile ?? 'default').toLowerCase()
  if (same) chats.set(liveId, ref)
}

export interface NotificationSpec {
  title: string
  body: string
  /** One notification per chat and kind: a newer one replaces it. */
  tag: string
}

/**
 * Shows a notification and asks for attention with it: while no Conduit window is in front, the Mac's Dock icon
 * bounces and the taskbar button flashes until one comes forward (main/attention.ts; no setting, Eric 2026-12-11).
 * Every notification goes through here but Try a test call's (confirmTestRing in App): the ring the user just answered
 * asks for no attention, and the test ring a call held back skips only that attention request while following
 * Settings › Notifications (desktop issue 2057). `chat` is what a click opens should this page be gone by then.
 */
export function showNotification(title: string, options: NotificationOptions, chat?: OpenChatRequest | null): SystemNotification {
  // The sound picked in Settings › Notifications, which Conduit plays itself (notificationSound.ts).
  const sounded = withNotificationSound(options, loadNotificationSound())
  const n = new SystemNotification(title, sounded.options, chat)
  // A notification the system won't show asks for nothing: it bounces only for one the user can see.
  if (Notification.permission === 'granted') {
    window.conduit.notified()
    if (sounded.plays) playNotificationSound(sounded.plays)
  }
  return n
}

/** A spec's notification, with sound. */
export const showSpec = (spec: NotificationSpec, chat?: OpenChatRequest | null): SystemNotification =>
  showNotification(spec.title, { body: spec.body, tag: spec.tag, silent: false }, chat)

const SETTING_KEY = 'conduit.notifications'

export function notificationsEnabled(): boolean {
  try {
    return localStorage.getItem(SETTING_KEY) !== 'off'
  } catch {
    return true
  }
}

export function setNotificationsEnabled(on: boolean): void {
  try {
    localStorage.setItem(SETTING_KEY, on ? 'on' : 'off')
  } catch {
    // Private storage: the default (on) stands.
  }
}

/** Hermes' title for every bot's Bot Chat, in every language. */
export const BOT_CHAT_TITLE = 'Agent Chat'

/**
 * A chat's title for its notifications: the list's "Untitled chat" label, a
 * window's "Chat" and Hermes' "Bot Chat" (the same for every bot) are no title,
 * so the bot's name stands in. Only notifications read it this way; reopening a
 * chat keeps the label it had.
 */
export function untitledAsNone(title: string | undefined): string | undefined {
  return title && title !== t('Untitled chat') && title !== t('Chat') && title.trim() !== BOT_CHAT_TITLE ? title : undefined
}

/** The most of a title kept before the bot's name, so the name isn't what the system cuts. */
const MAX_BEFORE_BOT = 60

/**
 * A notification's title with the bot it came from at the end, as the phone names it under a push's title
 * (NotificationCopy.profileLine): not twice, and not a main bot nobody named, which is only "Hermes".
 */
export function namedByBot(title: string, bot: string | undefined): string {
  const name = bot?.trim()
  const lower = title.toLowerCase()
  if (!name || name === 'Hermes' || lower === name.toLowerCase() || lower.endsWith(` · ${name.toLowerCase()}`)) return title
  return `${title.length > MAX_BEFORE_BOT ? `${title.slice(0, MAX_BEFORE_BOT - 1).trimEnd()}…` : title} · ${name}`
}

/**
 * A finished turn's notification, or none: a stop needs no telling, and nor
 * does a reply that is only one of Hermes' silence markers ([SILENT],
 * NO_REPLY, ...), as the plugin's push sends none (events.is_silent_response).
 * A Bot Chat's turn ends with no text when Hermes streamed its reply, so the
 * reply streamed last (`streamed`, from TurnReplies) stands in. It's titled by
 * the chat and the bot that answered, or by the bot alone in its Bot Chat and an untitled
 * chat, as the phone's reply push is, never a line that says only that a reply came.
 */
export function turnNotification(sessionId: string, payload: unknown, chat: ChatRef | undefined, streamed = ''): NotificationSpec | null {
  const p = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {}
  if (p.status === 'interrupted') return null
  const title = namedByBot(untitledAsNone(chat?.title) || chat?.bot || 'Hermes', chat?.bot)
  const tag = `turn-${sessionId}`
  if (p.status === 'error') {
    const reason = typeof p.error === 'string' ? p.error : t('The turn failed.')
    return { title, body: plainLine(reason), tag }
  }
  const final = typeof p.text === 'string' ? p.text : typeof p.rendered === 'string' ? p.rendered : ''
  const reply = final.trim() ? final : streamed
  const shown = silenceShown(reply)
  if (reply.trim() && !shown.trim()) return null
  return { title, body: plainLine(shown) || t('Replied.'), tag }
}

/**
 * A finished turn's notification titled with where its chat lives (`place`, read with the plugin's quiet
 * decision: its scheduled job, the work a Bot Chat's answer is about, or its project), as the phone's push says
 * it: "Conduit · Fix the login bug"; the place alone for a chat with no title yet (a scheduled job's run) or a
 * Bot Chat ("W3 · Fix the export"), and the chat's title alone when it already starts with the place. The bot
 * comes last ("W3 · Fix the export · Cortana").
 */
export function placedNotification(spec: NotificationSpec, place: string, chat: ChatRef | undefined): NotificationSpec {
  const where = place.trim()
  if (!where) return spec
  const title = untitledAsNone(chat?.title)
  const bot = chat?.bot || 'Hermes'
  if (!title) return { ...spec, title: namedByBot(where, chat?.bot) }
  if (title.toLowerCase() === bot.toLowerCase()) return { ...spec, title: `${where} · ${bot}` }
  return title.toLowerCase().startsWith(where.toLowerCase()) ? spec : { ...spec, title: namedByBot(`${where} · ${title}`, chat?.bot) }
}

/** What a finished turn's notification reads besides its event: the reply it streamed last, and when it started. */
export interface TurnEnd {
  streamed: string
  /** On this computer's clock; null when this window didn't see it start. */
  startedAt: number | null
}

/**
 * The reply each chat's turn streamed last, for a turn that ends with no text
 * of its own, and when the turn started. A tool, reasoning, a reply sent whole
 * (`message.interim`) or a delta of `null` closes a reply: the next text is a
 * new one, as the chat shows it.
 */
export class TurnReplies {
  private replies = new Map<string, { text: string; open: boolean; startedAt: number | null }>()

  /** Takes one gateway event; on `message.complete` it hands back that turn's end and forgets it, else null. */
  note(event: { type: string; session_id?: string; payload?: unknown }, now = Date.now()): TurnEnd | null {
    const sid = event.session_id
    if (!sid) return null
    const p = event.payload && typeof event.payload === 'object' ? (event.payload as Record<string, unknown>) : {}
    if (event.type === 'message.complete') {
      const reply = this.replies.get(sid)
      this.replies.delete(sid)
      return { streamed: reply?.text ?? '', startedAt: reply?.startedAt ?? null }
    }
    const reply = this.replies.get(sid)
    if (event.type === 'message.start') {
      this.replies.set(sid, { text: '', open: false, startedAt: now })
    } else if (event.type === 'message.delta') {
      const current = reply ?? { text: '', open: false, startedAt: null }
      if (typeof p.text === 'string' && p.text) this.replies.set(sid, { ...current, text: current.open ? current.text + p.text : p.text, open: true })
      else if (p.text === null) this.replies.set(sid, { ...current, open: false })
    } else if (event.type === 'message.interim') {
      // A reply sent whole between tools: the chat draws it unless its deltas came already.
      const current = reply ?? { text: '', open: false, startedAt: null }
      const whole = typeof p.text === 'string' && p.text.trim() && p.already_streamed !== true
      this.replies.set(sid, { ...current, text: whole ? (p.text as string) : current.text, open: false })
    } else if ((event.type.startsWith('tool.') || event.type === 'reasoning.delta') && reply) {
      this.replies.set(sid, { ...reply, open: false })
    }
    return null
  }
}

export function requestNotification(request: PendingRequest, chat: ChatRef | undefined): NotificationSpec {
  const named = untitledAsNone(chat?.title)
  const where = named ? ` · ${named}` : ''
  const titled = (heading: string) => namedByBot(`${heading}${where}`, chat?.bot)
  if (request.method === 'approval') {
    const view = approvalView(request.params)
    return {
      title: titled(t('Needs your OK')),
      body: plainLine(view.command ? `${view.description}: ${view.command}` : view.description),
      tag: `ask-${request.id}`
    }
  }
  // A password, login or code: its title only, never what's typed.
  const input = inputPromptView(request)
  if (input) return { title: titled(t('Input needed')), body: plainLine(input.title), tag: `ask-${request.id}` }
  const questions = clarifyQuestions(request.params)
  const first = questions[0]?.question ?? t('Hermes has a question.')
  return {
    title: titled(questions.length > 1 ? t('{count} questions', { count: questions.length }) : t('A question')),
    body: plainLine(first),
    tag: `ask-${request.id}`
  }
}

/** Whether the user is looking at this chat right now, so a notification would only repeat the screen. */
export function isWatching(sessionId: string, openLiveId: string | null, onChats: boolean): boolean {
  return onChats && sessionId === openLiveId && !document.hidden && document.hasFocus()
}

/** What a new room invite says, as the plugin's room.invite push does (room_invites.notify_invite). */
export function inviteNotification(invite: { id: string; from: string; name: string }): NotificationSpec {
  return {
    title: invite.from ? t('{name} invited you to {room}', { name: invite.from, room: invite.name }) : t('Someone invited you to {room}', { room: invite.name }),
    body: t('Choose which of your agents join, or decline.'),
    tag: `room-invite-${invite.id}`
  }
}

/** What a new ask Hermes waits on says: who asks, and what. */
export function askNotification(ask: { id: string; title: string }, asker: string): NotificationSpec {
  return { title: asker, body: ask.title, tag: `ask-${ask.id}` }
}

/**
 * The ids not told about yet, kept per host across launches so a relaunch
 * doesn't tell again; the first read of a host only marks what's there.
 */
export function newlyArrived(key: string, ids: readonly string[], storage: Pick<Storage, 'getItem' | 'setItem'> = localStorage): string[] {
  let seen: string[] | null = null
  try {
    const raw = storage.getItem(key)
    seen = raw ? (JSON.parse(raw) as string[]) : null
  } catch {
    seen = null
  }
  const fresh = seen ? ids.filter(id => !seen!.includes(id)) : []
  try {
    // Only what's still listed is kept, so the list never grows past it.
    storage.setItem(key, JSON.stringify([...ids]))
  } catch {
    // Kept for this run only.
  }
  return fresh
}
