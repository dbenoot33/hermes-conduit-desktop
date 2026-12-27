/** What the renderer and the main process pass about guest access (guestService.ts). Never keys or tokens. */
import type { GuestTurnSnapshot } from './guestTranscript'
import type { GuestAvatar, GuestCardsRow, GuestFileRow, GuestUploadRef, GuestVoiceRef } from './guestFiles'
import type { GuestReminderAction, GuestReminderCard, GuestReminderEvent, GuestRemindersData, GuestRingAnswer, GuestRingOver } from './guestReminders'

/** The invite the plugin makes now (guest_handlers.LINK_PREFIX): tappable anywhere, and the invite after `#` never reaches the site. */
export const GUEST_WEB_INVITE_PREFIX = 'https://hermesconduit.app/join#'
/** The older invite form (guest_handlers.URL_PREFIX), which apps before the https link read; it still reads here. */
export const GUEST_INVITE_PREFIX = 'conduit://guest#'

export interface GuestStagedRow { upload: string; name: string; size: number; mime: string; kind: GuestFileRow['kind']
  /** A recording, sent as a voice message however often it's tried. */
  voice?: boolean }
/** Where a picked file waits: a chat (`new`: a new one; `call:…`: a call's until it has its id) with a bot, under one sharing. */
export interface GuestStagePlace { chat: string; bot: string; share?: string; voice?: boolean }
export type GuestFileOutcome = { kind: 'ready'; url: string } | { kind: 'unavailable' } | { kind: 'failed' }

export interface GuestBotRow { id: string; name: string; avatar?: GuestAvatar
  /** It takes Live calls, on its owner's OpenAI key. */
  live?: true
  /** Which sharing of the bot this is: another one starts with empty boxes. */
  share?: string }

/** An owner this computer is a guest of. `ownerName` null: the invite had none ("Your host"). `joined` false: its join is still finishing. */
export interface GuestOwner { inbox: string; ownerName: string | null; guestName: string | null; guestId: string | null; bots: GuestBotRow[]; joined: boolean
  /** What the owner's plugin takes past stage 2 (`files`, `push`): the composer's Attach and mic, and Notifications. */
  features: string[]
  /** This computer notifies for this owner's replies (Settings > Notifications). */
  notify: boolean
  /** Arrived `guest.reminder` cards kept on the saved record, newest last. Absent on older records. */
  reminders?: GuestReminderCard[] }

export interface GuestInvitePreview { ownerName: string | null; bots: GuestBotRow[]; expired: boolean; alreadyJoined: boolean }

export type GuestStartedByRow = { kind: 'owner' } | { kind: 'guest'; id: string; name: string }
export interface GuestChatEntry { id: string; title: string; updatedAt: number; startedBy: GuestStartedByRow; mine: boolean }
export type GuestAuthorRow = { kind: 'owner' } | { kind: 'guest'; id: string | null; name: string }
export interface GuestMessageRow {
  /** Local seconds from the first read of this ID, never supplied by the owner. */
  firstSeenAt?: number; returnedAt?: number
  /** Local turn whose completed exchange already consumed this row. */
  retiredBy?: string
  id: number; role: string; text: string; at: number; author: GuestAuthorRow | null; truncated: boolean
  /** Stage 3 owners: the message's files and cards. */
  files?: GuestFileRow[]; cards?: GuestCardsRow | null
  /** Pictures the owner couldn't offer: one placeholder each. */
  missingPictures?: number
}
export interface GuestPageRows { messages: GuestMessageRow[]; more: boolean }

/**
 * One of this computer's turns, as every window draws it: the words sent, the chat it runs in
 * (`new` until the owner's accept names a new chat), and its reply so far. `gone`: the send was
 * refused, so no window shows it.
 */
export interface GuestTurnMeta {
  chat: string; bot: string; text: string; sentAt: number; retryOf: string | null; gone: boolean; classic?: boolean
  /** The uploads the send named, the same on a resend. */
  files?: GuestUploadRef[]; voice?: GuestVoiceRef | null
}
export interface GuestTurnRow extends GuestTurnMeta { snapshot: GuestTurnSnapshot }
export interface GuestTurnEvent extends GuestTurnRow { owner: string }
/** The owner's Hermes ended a Live call: why, by its code. */
export interface GuestLiveOver { owner: string; call: string; reason: string }
export interface GuestRevokedNotice { owner: string; ownerName: string | null; bots: string[] }
/** A send with files: chunks stored so far of all it names, and the file being sent. */
export interface GuestSendProgress { sendId: string; done: number; total: number; name: string }

/** A guest call's answer: the value, or a refusal's code (guestSession's and guestJoin's codes). */
export type GuestOutcome<T> = { ok: true; value: T } | { ok: false; code: string }

export interface GuestApi {
  available(): Promise<boolean>
  owners(): Promise<GuestOwner[]>
  readInvite(text: string): Promise<GuestInvitePreview | null>
  join(text: string): Promise<GuestOutcome<GuestOwner>>
  /** Clears an unreadable saved guest sign-in (only while unreadable); false when the clear failed. */
  resetUnreadable(): Promise<boolean>
  turns(owner: string): Promise<GuestTurnRow[]>
  classicGrant(owner: string, bot: string): Promise<GuestOutcome<string>>
  classicSend(owner: string, chat: string, bot: string, text: string, marker: string): Promise<GuestOutcome<{ turn: string; chat: string }>>
  /** A Live call: the owner's Hermes makes it with OpenAI and answers this computer's offer. No key comes back. */
  liveStart(owner: string, call: string, bot: string, marker: string, offer: string): Promise<GuestOutcome<string>>
  /** This computer is still on the call; refused `call_ended` once it isn't. */
  liveOn(owner: string, call: string): Promise<GuestOutcome<void>>
  liveEnd(owner: string, call: string): Promise<GuestOutcome<void>>
  /** What the voice handed over (`delegation`), as this guest's own turn. */
  liveSend(owner: string, chat: string, bot: string, text: string, marker: string, call: string, delegation: string): Promise<GuestOutcome<{ turn: string; chat: string }>>
  onLiveOver(listener: (over: GuestLiveOver) => void): () => void
  bots(owner: string): Promise<GuestOutcome<GuestBotRow[]>>
  chats(owner: string, bot: string): Promise<GuestOutcome<GuestChatEntry[]>>
  page(owner: string, chat: string, before?: number): Promise<GuestOutcome<GuestPageRows>>
  /** `uploads`: staged files (stage()), stored with the owner before the send; `voice`: a staged recording and its words. */
  send(owner: string, chat: string, bot: string | null, text: string, retryOf?: string | null, uploads?: string[],
    voice?: { upload: string; words?: string } | null, sendId?: string | null): Promise<GuestOutcome<{ turn: string; chat: string }>>
  /** Stops the files one send is still storing; it answers `cancelled` and keeps them staged. */
  cancelSend(owner: string, sendId: string): Promise<void>
  /** Keeps a picked, pasted, dropped or recorded file for a send (at most 16 MB). */
  stage(owner: string, name: string, mime: string, base64: string, to?: GuestStagePlace): Promise<GuestOutcome<GuestStagedRow>>
  /** The files waiting on a chat's draft, left there by a chat closed or a quit; a send's own aren't. */
  staged(owner: string, chat: string, bot: string): Promise<GuestStagedRow[]>
  /** A new chat got its id: the files picked for it follow it. */
  moveStaged(owner: string, uploads: string[], chat: string, bot: string): Promise<void>
  unstage(owner: string, upload: string): Promise<void>
  /** A file the guest is shown, fetched and checked: its address for the page, or why not. */
  file(owner: string, file: GuestFileRow): Promise<GuestFileOutcome>
  /** A bot's picture's address, once fetched; null for the starter face. */
  avatar(owner: string, bot: string): Promise<string | null>
  /** Saves a fetched file where the person picks; a bot's file is never opened by the system, so it can't run. */
  saveFile(owner: string, file: GuestFileRow): Promise<'saved' | 'cancelled' | 'failed'>
  setNotify(owner: string, on: boolean): Promise<void>
  /** Lists, pauses, resumes or deletes a reminder; always answers with the whole list as it is now. */
  reminders(owner: string, action?: GuestReminderAction, id?: string): Promise<GuestOutcome<GuestRemindersData>>
  /** Dismisses an arrived reminder card on the guest's saved record. */
  dismissReminder(owner: string, id: string): Promise<void>
  /** A `guest.reminder` envelope arrived for an owner. */
  onReminder(listener: (event: GuestReminderEvent) => void): () => void
  /** Answers or declines a reminder that calls, for this computer. */
  settleRing(owner: string, id: string, did: 'answer' | 'decline'): Promise<GuestOutcome<GuestRingAnswer>>
  onRingOver(listener: (over: GuestRingOver) => void): () => void
  /** Whether a call on this computer has the sound, the owner's own or a guest's. */
  callOn(): Promise<boolean>
  stop(owner: string, turn: string): Promise<GuestOutcome<void>>
  answer(owner: string, turn: string, prompt: string, choice: string): Promise<GuestOutcome<void>>
  sync(owner: string, turn: string, after: number): Promise<GuestOutcome<void>>
  leave(owner: string): Promise<GuestOutcome<void>>
  onTurn(listener: (event: GuestTurnEvent) => void): () => void
  onRevoked(listener: (notice: GuestRevokedNotice) => void): () => void
  onOwners(listener: () => void): () => void
  onInvite(listener: (text: string) => void): () => void
  /** The files waiting on an owner's drafts changed, here or in another window. */
  onStaged(listener: (owner: string) => void): () => void
  /** How much of a send's files has been stored with the owner. */
  onSendProgress(listener: (progress: GuestSendProgress & { owner: string }) => void): () => void
}
