/**
 * What the guest screens say, worked out apart from drawing them so the tests
 * read it: the join card, refusals, a reply's state, who started a chat, and
 * which screen the window opens on. Conduit on iPhone's twins are
 * GuestJoinModel, GuestChatModel and GuestRootRoute (the same words and rules).
 */
import { sizeText } from './kanban'
import { t } from '../../../shared/i18n'
import { guestReplyAfter, PAGE_CLOCK_GRACE_S } from '../../../shared/guestTranscript'
import type { LostTool, GuestPrompt, GuestTurnSnapshot, GuestTurnState } from '../../../shared/guestTranscript'
import type { GuestBotRow, GuestChatEntry, GuestMessageRow, GuestOwner, GuestRevokedNotice, GuestTurnRow } from '../../../shared/guestTypes'

/** "Furina is taking a moment…" once a reply has said nothing for this long. */
export const MOMENT_AFTER_MS = 4000
/** A chat others post in is read again this often while it's open. */
export const SHARED_REFRESH_MS = 30_000

/** The owner's name, or "Your host" for an invite that had none. */
export const ownerLabel = (name: string | null | undefined) => name?.trim() || t('Your host')

/** What the window shows: the full app once there's a Hermes, the guest app with guest access only, else sign-in. */
export function guestRoute(hasHost: boolean, hasGuestAccess: boolean, wantsOwnLogin: boolean): 'full' | 'guest' | 'login' {
  if (hasHost) return 'full'
  if (hasGuestAccess && !wantsOwnLogin) return 'guest'
  return 'login'
}

/** "Eric is sharing Furina with you", or "… 2 bots …". */
export function sharingTitle(owner: string | null, bots: readonly GuestBotRow[]): string {
  const shared = bots.length === 1 ? bots[0]!.name : t('{count} agents', { count: bots.length })
  return t('{owner} is sharing {bots} with you', { owner: ownerLabel(owner), bots: shared })
}

/** Before accepting an invite: only join if the person running Hermes is trusted. */
export const joinTrustNote = () => t('Only join if you trust who runs Hermes.')

/** The family trust sentence both guest disclosures open with: one catalog key, so a wording change is edited once. */
export const familyTrustNote = () => t('Guest Access is for family members who trust each other.')

/** Two translated sentences as one line: a space after Latin punctuation, none after a CJK full stop. */
export const joinSentences = (first: string, rest: string) => (/[。！？]$/.test(first) ? first + rest : `${first} ${rest}`)

/** Who can read what a guest sends, before accepting an invite. */
export const privacyNote = () =>
  joinSentences(familyTrustNote(), t("Private keeps your chats out of the host's chat list in CollaborativeIA. The host administrator can still read messages and files their machine processes. If the host uses a hosted AI model, its provider may also process what you send."))

/** A join that didn't go through, in the person's words. */
export function joinErrorMessage(code: string, owner: string | null): string {
  const name = ownerLabel(owner)
  switch (code) {
    case 'expired': return t('This invite has expired. Ask {owner} for a new one.', { owner: name })
    case 'used': return t('This invite was already used. Ask {owner} for a new one.', { owner: name })
    case 'unknown': return t("This invite isn't valid anymore. Ask {owner} for a new one.", { owner: name })
    case 'stale_bot': return t('One of the agents in this invite is no longer available. Ask {owner} to remove or replace it, or send a fresh invite.', { owner: name })
    case 'already_joined': return t("This computer already joined. Open Settings to see who's sharing with you.")
    case 'no_safe_storage': return t("This computer can't keep your guest sign-in safe, so guest access isn't available here.")
    case 'store_unreadable': return t("This computer's saved guest sign-in can't be read. Reset guest access to join again.")
    case 'storage_unavailable': return t("Couldn't save your guest sign-in on this computer. Try again.")
    case 'joining': return t('This join is already on its way. Wait a moment.')
    default: return t("Couldn't reach {owner}'s Hermes. Check your connection and try again.", { owner: name })
  }
}

/** The words for an owner's refusal, or null for one that has none of its own. */
export function refusal(code: string, bot: string): string | null {
  switch (code) {
    case 'cap_reached': return t("You've reached today's limit for {bot}. Try again tomorrow.", { bot })
    case 'busy': return t('{bot} is still answering. Wait for that reply, then send again.', { bot })
    case 'slash_refused': return t("Commands aren't available to guests.")
    case 'too_large': return t('This message is too long to send.')
    case 'already_retried': return t('This reply was already retried.')
    case 'call_ended': return t("The call ended before this could be sent, so it didn't run.")
    case 'not_sent': return t("This message didn't reach the agent. Retry to send it again.")
    case 'upload_budget': return t("You've sent a lot of files today. Try again tomorrow.")
    case 'bad_upload': return t("A file didn't arrive whole. Try sending it again.")
    case 'upload_incomplete': return t('A file is still on its way. Try again in a moment.')
    case 'upload_missing': return t('This file is no longer on this computer. Add the file again.')
    case 'cancelled': return t('Sending was cancelled.')
    // The owner's Hermes answered: the bot just has no API server key, not a connection problem.
    case 'api_server_off': case 'api_key_refused':
      return t("{bot} isn't set up for sharing yet. Ask whoever shared it to open Settings > Multiplayer, pick {bot} and click Set up.", { bot })
    case 'stale_bot':
      return t('{bot} is no longer available. Ask whoever shared it to remove or replace it, or send you a fresh invite.', { bot })
    default: return null
  }
}

/** Why a file couldn't be added to a message. */
export const stageErrorMessage = (code: string, bot: string, owner: string | null) =>
  code === 'too_large' ? t('This file is over 16 MB.') : code === 'too_many_files' ? tooManyFilesMessage() : requestErrorMessage(code, bot, owner)

/** At most this many files go with one message (guest_protocol.MAX_FILES_PER_SEND). */
export const tooManyFilesMessage = () => t('You can send up to 10 files at a time.')

/** A paste or drop too long for a message, where this owner takes no files. */
export const pasteLeftOutMessage = () =>
  t("This text is too long for the message box and can't be attached as a file right now, so it wasn't added.")

/** Settings > Notifications' caption for one owner's bots. */
export const notifyCaption = (bots: readonly string[]) =>
  t('Get a notification for replies and questions from {bots}.', { bots: new Intl.ListFormat(undefined, { style: 'long', type: 'conjunction' }).format(bots) })

/** A file's size as its row shows it (as Finder and Explorer say it). */
export const guestFileSize = (bytes: number) => sizeText(bytes)

/** A refusal's words, or "Couldn't reach Eric's Hermes…" for the rest. */
export const requestErrorMessage = (code: string, bot: string, owner: string | null) =>
  refusal(code, bot) ?? t("Couldn't reach {owner}'s Hermes. Check your connection and try again.", { owner: ownerLabel(owner) })

/** When an owner has no current bots to show: truthful repair or fresh-invite advice, never setup or network. */
export const noBotsSharedNote = (owner: string | null) =>
  t('Ask {owner} to remove or replace an agent, or send you a fresh invite.', { owner: ownerLabel(owner) })
export const noBotsSharedAnyNote = () =>
  t('Ask the owner to remove or replace an agent, or send you a fresh invite.')

/** What each tool did in a reply that stopped short. */
export const toolLines = (tools: readonly LostTool[], bot: string) => tools.map((tool) =>
  tool.state === 'done' ? t('{bot} {tool}.', { bot, tool: tool.name })
    : tool.state === 'failed' ? t("{bot} tried {tool}, and it didn't work.", { bot, tool: tool.name })
      : t("{bot} started {tool}. We don't know if it went through.", { bot, tool: tool.name }))

/** What one of this computer's replies shows under its message. */
export type GuestReplyView =
  | { kind: 'moment' }
  | { kind: 'arriving'; text: string }
  | { kind: 'checking'; text: string }
  | { kind: 'done'; text: string }
  /** It stopped short: "This reply didn't finish." (or `notice`), its tool lines, with Retry. */
  | { kind: 'didnt-finish'; text: string; tools: string[]; notice?: string }
  /** The owner refused it before it ran. */
  | { kind: 'refused'; words: string }

export function replyView(snapshot: GuestTurnSnapshot | undefined, sentAt: number, now: number, bot: string): GuestReplyView {
  if (!snapshot) return now - sentAt >= MOMENT_AFTER_MS ? { kind: 'moment' } : { kind: 'arriving', text: '' }
  const { text, state } = snapshot
  switch (state.kind) {
    case 'done': return { kind: 'done', text }
    case 'failed': {
      if (state.code === 'already_retried') return { kind: 'refused', words: t('This reply was already retried.') }
      // A message that never reached the bot keeps its own words and Retry, as those words say.
      if (state.code === 'not_sent') return { kind: 'didnt-finish', text, tools: [], notice: refusal('not_sent', bot) ?? undefined }
      const words = refusal(state.code, bot)
      if (words && !(state.tools ?? []).length && !text) return { kind: 'refused', words }
      return { kind: 'didnt-finish', text, tools: toolLines(state.tools ?? [], bot) }
    }
    case 'lost': return { kind: 'didnt-finish', text, tools: toolLines(state.tools, bot) }
    case 'checking': return { kind: 'checking', text }
  }
  if (!text && !snapshot.tools.length && now - sentAt >= MOMENT_AFTER_MS) return { kind: 'moment' }
  return { kind: 'arriving', text }
}

/** A reply the owner refused as not this guest's (any more): its chat closes, as an immediate refusal does. */
export const refusedTurn = (state: GuestTurnState) => state.kind === 'failed' && (state.code === 'not_yours' || state.code === 'revoked')

/** The tool lines Retry asks about first ("Try again anyway?"), none when nothing ran. */
export function retryToolLines(snapshot: GuestTurnSnapshot | undefined, bot: string): string[] {
  const state = snapshot?.state
  if (state?.kind === 'failed') return toolLines(state.tools ?? [], bot)
  if (state?.kind === 'lost') return toolLines(state.tools, bot)
  return []
}

export const offersAlways = (prompt: GuestPrompt) => prompt.choices.includes('always')

/** "Eric started this", "You started this" or "Mei started this". */
export function startedBy(row: GuestChatEntry, owner: string | null): string {
  if (row.mine) return t('You started this')
  return t('{name} started this', { name: row.startedBy.kind === 'owner' ? ownerLabel(owner) : row.startedBy.name })
}

/** A message's author line: the owner, "You", or another guest's name. */
export function authorName(message: GuestMessageRow, owner: GuestOwner): string | null {
  const author = message.author
  if (!author) return null
  if (author.kind === 'owner') return ownerLabel(owner.ownerName)
  return author.id !== null && author.id === owner.guestId ? t('You') : author.name
}

export function revokedTitle(notice: GuestRevokedNotice): string {
  const owner = ownerLabel(notice.ownerName)
  if (notice.bots.length === 1) return t('{owner} stopped sharing {bot}', { owner, bot: notice.bots[0]! })
  return t('{owner} stopped sharing their agents with you', { owner })
}

export const leaveTitle = (owner: string | null) => t("Leave {owner}'s agents", { owner: ownerLabel(owner) })
export const leaveQuestion = (owner: string | null) => t("Leave {owner}'s agents?", { owner: ownerLabel(owner) })
export const leaveNote = (owner: string | null) =>
  t("Leaving signs you out of {owner}'s agents on this computer; your chats stay with {owner}.", { owner: ownerLabel(owner) })

/** The control on the join screen when the saved guest sign-in can't be read. */
export const resetGuestLabel = () => t('Reset guest access')
export const resetGuestTitle = () => t('Reset guest access?')
export const resetGuestNote = () =>
  t("This removes the saved guest sign-in on this computer. You'll need a new invite to join again.")
export const resetGuestFailed = () => t("Couldn't reset guest access. Try again.")

/** Times are local except `at`, supplied by the owner. A read can span a send;
 * rereading the same row is not evidence that it belongs to that send. */
export interface GuestUserText {
  id?: number; text: string; at: number; firstSeenAt?: number; returnedAt?: number
}

export const ownUserTexts = (messages: readonly GuestMessageRow[], guestId: string | null): GuestUserText[] =>
  messages.flatMap(({ role, author, id, text, at, firstSeenAt, returnedAt }) => role === 'user' && (author == null
    || (author.kind === 'guest' && guestId !== null && author.id === guestId))
    ? [{ id, text, at, firstSeenAt, returnedAt }] : [])

interface ChatHistory {
  messages: readonly GuestMessageRow[]
  readAt: number
  claims: Map<number, string>
  earlier: ReadonlySet<number>
  /** Page rows whose head a kept turn's complete reply already shows. */
  hidden?: Set<number>
}

/** Project each live turn exactly once. The caller supplies a private copy of
 * the last committed claims, so an established row stays with its turn even
 * when it moves off the newest page. No wire turn IDs exist on cold load. */
export type ChatTurnRow = GuestTurnRow & { wordsOnPage: boolean }

export function chatTurns(turns: Map<string, GuestTurnRow>, chat: string | null, bot: string, pageUserTexts: readonly GuestUserText[],
  pageNewestAt = 0, newTurn: string | null = null, retainedUserTexts: readonly GuestUserText[] = [], history?: ChatHistory): ChatTurnRow[] {
  const rows = [...turns.values()]
    .filter((row) => !row.gone && (chat && chat !== 'new' ? row.chat === chat
      : (row.chat === 'new' && row.bot === bot && !refusedTurn(row.snapshot.state)) || (newTurn !== null && row.snapshot.turn === newTurn)))
    .sort((a, b) => a.sentAt - b.sentAt)
  const copies = new Map<string, GuestUserText[]>()
  for (const copy of [...retainedUserTexts, ...pageUserTexts]) {
    const group = copies.get(copy.text) ?? []
    group.push(copy)
    copies.set(copy.text, group)
  }
  const nextByText = new Map<string, number>()
  const nextSend = new Map<GuestTurnRow, number>()
  for (const row of [...rows].reverse()) {
    const next = nextByText.get(row.text)
    if (next !== undefined) nextSend.set(row, next)
    nextByText.set(row.text, row.sentAt)
  }
  const eligible = (copy: GuestUserText, sent: number) => Math.abs(copy.at - sent) <= PAGE_CLOCK_GRACE_S
    && (copy.firstSeenAt === undefined || copy.firstSeenAt >= sent)
  const usedReplies = new Set<number>()
  const previous = new Map<string, number>()
  return rows.flatMap((row) => {
    const { text, sentAt, snapshot } = row
    const done = snapshot.state.kind === 'done'
    const next = nextSend.get(row)
    const prior = previous.get(text)
    previous.set(text, sentAt)
    const group = copies.get(text) ?? []
    const owner = (copy: GuestUserText) => copy.id === undefined ? undefined : history?.claims.get(copy.id)
    const established = group.find(copy => owner(copy) === snapshot.turn)
    const later = (copy: GuestUserText) => next !== undefined && eligible(copy, next)
    const reserved = (copy: GuestUserText) => later(copy) && copy.firstSeenAt !== undefined && eligible(copy, sentAt)
    const spansSend = (copy: GuestUserText) => Math.abs(copy.at - sentAt) <= PAGE_CLOCK_GRACE_S
      && (copy.firstSeenAt ?? Infinity) < sentAt && (copy.returnedAt ?? 0) >= sentAt
    const available = group.filter(copy => !owner(copy) && eligible(copy, sentAt))
    // Leave a sole fresh copy to the later identical send, including retained
    // rows with a trailing owner clock. Prefer exclusive rows, then proximity.
    const superseded = done && !established && group.some(reserved)
    const between = (copy: GuestUserText) => prior !== undefined && copy.at > prior && copy.at < sentAt
    const candidates = available.filter(copy => !done || copy.firstSeenAt !== undefined || sentAt >= pageNewestAt || copy.at <= sentAt)
    candidates.sort((a, b) => Number(later(a)) - Number(later(b)) || Number(between(a)) - Number(between(b))
      || Math.abs(a.at - sentAt) - Math.abs(b.at - sentAt))
    const best = candidates[0]
    const ownAnswer = best?.id !== undefined && best.at <= sentAt && history && snapshot.text
      && guestReplyAfter(history.messages, best.id, snapshot.text, usedReplies, history.earlier, undefined, snapshot.turn) !== undefined
    const yieldCopy = superseded && best && reserved(best) && candidates.length === 1 && !ownAnswer
    // A first read spanning the send might contain an older identical row,
    // even with a matching timestamp. Only a fresh, uninterrupted copy of
    // this turn's completed answer can disambiguate that original row.
    const confirmed = !best && !established && done && history && history.readAt >= sentAt && snapshot.text
      ? group.find(copy => !owner(copy) && copy.id !== undefined && spansSend(copy)
        && guestReplyAfter(history.messages, copy.id, snapshot.text, usedReplies, history.earlier, sentAt, snapshot.turn) !== undefined)
      : undefined
    const match = established ?? confirmed ?? (yieldCopy ? undefined : best)
    if (match) {
      group.splice(group.indexOf(match), 1)
      if (history && match.id !== undefined) history.claims.set(match.id, snapshot.turn)
    }
    const wordsOnPage = !!match || superseded
    if (!done) return [{ ...row, wordsOnPage }]
    if (history && (snapshot.text || snapshot.files?.length || snapshot.cards)) {
      // The user's words alone cannot retire the locally completed answer.
      // An unclaimed superseding row is evidence only for that same answer.
      const anchor = match ?? group.find(copy => reserved(copy) && !owner(copy) && copy.at > sentAt)
      if (anchor?.id !== undefined) {
        const reply = guestReplyAfter(history.messages, anchor.id, snapshot.text, usedReplies, history.earlier, undefined, snapshot.turn, snapshot.files)
        if (reply !== undefined) {
          usedReplies.add(reply)
          return []
        }
      }
      // A later unrelated row doesn't resolve a read spanning this send.
      if (!wordsOnPage && !group.some(spansSend) && sentAt + PAGE_CLOCK_GRACE_S < pageNewestAt) return []
      // A shortened page row carries only the head of a long reply. Never
      // retire the kept turn on a prefix (that would discard the complete
      // answer); while its full reply is drawn, hide that shortened row so
      // the answer shows once and whole.
      if (anchor?.id !== undefined) {
        const anchorId = anchor.id
        // Only the row directly after the anchored question can be its reply:
        // another guest's exchange in between means the shortened row is not
        // ours, and a gap cursor there means the real reply may be unloaded.
        const at = history.messages.findIndex(message => message.id === anchorId)
        const nextReply = at >= 0 ? history.messages[at + 1] : undefined
        if (nextReply?.role === 'assistant' && !history.earlier.has(nextReply.id)
          && nextReply.truncated && nextReply.text.length > 0 && snapshot.text.startsWith(nextReply.text)
          && (!history.claims.has(nextReply.id) || history.claims.get(nextReply.id) === snapshot.turn)) {
          history.hidden?.add(nextReply.id)
        }
      }
      return [{ ...row, wordsOnPage }]
    }
    return wordsOnPage || sentAt < pageNewestAt ? [] : [{ ...row, wordsOnPage: false }]
  })
}
