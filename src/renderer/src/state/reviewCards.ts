/**
 * Review cards (plugin 0.147+): the quick picks and design reviews conduit_show shows. A card carries
 * its decisions' labels and ids only; the pages its options open are kept on the host for each round
 * and read from the plugin's GET /boards/reviews when the card is drawn, after the phone's
 * RichReviewCard and RichReviewLoader. One decision is a quick pick in the chat; several open the
 * review sheet (components/ReviewCards.tsx). The marks go as a tap with action "review"
 * (state/cardActions.ts), then the user's message about them, as a card's tap button does.
 */
import { t } from '../../../shared/i18n'
import { gateway, shownHostHttp } from '../gateway'
import type { Card } from './boards'

export const REVIEWS_PATH = '/api/plugins/conduit_push/boards/reviews'
/** The tap a review card sends its marks with (the plugin's card_actions.REVIEW_ACTION). */
export const REVIEW_ACTION = 'review'
/** The plugin's cap on a note (card_actions.MAX_VALUE_CHARS), counted in code points. */
export const MAX_REVIEW_NOTE = 2000

const REVIEW_ID = /^rv-[0-9a-f]{16}$/
const LAYOUTS = new Set(['side', 'switch', 'before_after'])
/** The most page text one option's page may hold, as the phone's HTMLPreviewPage lets it through. */
const MAX_PAGE_BYTES = 4 * 1024 * 1024
/** The most page text a whole round holds (the plugin keeps a round under 6 MB). */
const MAX_ROUND_BYTES = 8 * 1024 * 1024
const KEPT_ROUNDS = 12
const KEPT_ROUND_BYTES = 24 * 1024 * 1024
/** How long a card's row draws the round it read as fresh; the sheet always asks again. */
export const ROW_FRESH_MS = 30_000

export type ReviewLayout = 'side' | 'switch' | 'before_after'
export type MarkKind = 'approve' | 'change' | 'skip'

export interface ReviewOption {
  id: string
  label: string
  kind: 'page' | 'image'
  text?: string
  recommended: boolean
  /** A picture's https link (image options only). */
  url?: string
}

export interface ReviewDecision {
  id: string
  title: string
  text?: string
  layout: ReviewLayout
  options: ReviewOption[]
}

/** A decision an earlier round approved or skipped. */
export interface ReviewSettled {
  title: string
  approved: boolean
  choice?: string
}

export interface Review {
  id: string
  round: number
  /** The workstream the review belongs to, like W3. */
  forRef?: string
  decisions: ReviewDecision[]
  settled: ReviewSettled[]
}

/** The user's mark on one decision. */
export interface ReviewMark {
  kind: MarkKind
  /** The option approved or changed; none for a skip. */
  option?: string
  note: string
}

/** One mark as the plugin's POST /boards/taps body carries it. */
export interface ReviewMarkEntry {
  decision: string
  mark: MarkKind
  option?: string
  note?: string
}

/** The `review` object of a review tap's body. */
export interface ReviewTap {
  round: number
  marks: ReviewMarkEntry[]
  /** What the user's message starts with, in their language. */
  label: string
  note?: string
}

/** A round as GET /boards/reviews answers it, with the pages its options open ("d1/A"). */
export interface ReviewRound {
  round: number
  rounds: number
  decisions: ReviewDecision[]
  pages: Record<string, string>
  /** Marks already sent on this round. */
  marks: Record<string, ReviewMark>
  note?: string
  wasSent: boolean
  pageBytes: number
}

const textOf = (value: unknown): string => (typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '')
const listOf = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.filter((each): each is Record<string, unknown> => !!each && typeof each === 'object') : []
const number = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined)
/** card_schema.plain_message: a message a card may send as the user's, never a command, a reference or a shell line. */
const plainMessage = (words: string): boolean => !(words.startsWith('/') || words.startsWith('!') || /@[\p{L}\p{N}_/.~]/u.test(words) || words.includes('`'))

function optionOf(raw: Record<string, unknown>): ReviewOption | null {
  const id = textOf(raw.id).trim()
  const label = textOf(raw.label).trim()
  const kind = raw.kind === 'image' ? 'image' : raw.kind === 'page' ? 'page' : null
  if (!id || !label || !kind) return null
  const option: ReviewOption = { id, label, kind, recommended: raw.recommended === true }
  const text = textOf(raw.text)
  if (text) option.text = text
  if (kind === 'image') {
    const url = textOf(raw.url).trim()
    if (!/^https:\/\//i.test(url)) return null
    option.url = url
  }
  return option
}

function decisionOf(raw: Record<string, unknown>): ReviewDecision | null {
  const id = textOf(raw.id).trim()
  const title = textOf(raw.title).trim()
  if (!id || !title) return null
  // One option per id: a picker tells them apart by it.
  const options: ReviewOption[] = []
  const seen = new Set<string>()
  for (const each of listOf(raw.options)) {
    const option = optionOf(each)
    if (option && !seen.has(option.id)) {
      seen.add(option.id)
      options.push(option)
    }
  }
  if (options.length < 2) return null
  const decision: ReviewDecision = { id, title, layout: LAYOUTS.has(textOf(raw.layout)) ? (textOf(raw.layout) as ReviewLayout) : 'side', options }
  const text = textOf(raw.text)
  if (text) decision.text = text
  return decision
}

function decisionsOf(value: unknown): ReviewDecision[] {
  const decisions: ReviewDecision[] = []
  const seen = new Set<string>()
  for (const raw of listOf(value)) {
    const decision = decisionOf(raw)
    if (decision && !seen.has(decision.id)) {
      seen.add(decision.id)
      decisions.push(decision)
    }
  }
  return decisions
}

/** The review a card carries; null when the card isn't one this app can draw. */
export function parseReview(card: Card): Review | null {
  const raw = card.review && typeof card.review === 'object' && !Array.isArray(card.review) ? (card.review as Record<string, unknown>) : null
  if (!raw) return null
  const id = textOf(raw.id).trim()
  if (!REVIEW_ID.test(id)) return null
  const decisions = decisionsOf(raw.decisions)
  if (!decisions.length) return null
  const round = Math.floor(number(raw.round) ?? 1)
  const forRef = /^W[0-9]{1,6}$/.test(textOf(raw.for)) ? textOf(raw.for) : undefined
  const settled: ReviewSettled[] = []
  for (const entry of listOf(raw.settled)) {
    const title = textOf(entry.title).trim()
    const mark = textOf(entry.mark)
    if (!title || (mark !== 'approve' && mark !== 'skip')) continue
    const choice = textOf(entry.choice).trim()
    settled.push({ title, approved: mark === 'approve', ...(choice ? { choice } : {}) })
  }
  return { id, round: round >= 1 ? round : 1, ...(forRef ? { forRef } : {}), decisions, settled }
}

/** Whether any option opens a page the host keeps (pictures don't). */
export const reviewHasPages = (review: Review): boolean => review.decisions.some(decision => decision.options.some(option => option.kind === 'page'))

/** One decision is picked in the chat; several open the review sheet. */
export const reviewQuickPick = (review: Review): boolean => review.decisions.length === 1

/** The page an option opens in a round, by decision and option id. */
export function reviewPage(round: ReviewRound | null | undefined, decision: string, option: string): string | undefined {
  return round?.pages[`${decision}/${option}`]
}

/** A note as the plugin keeps it: trimmed, and cut at its 2,000 code points. */
export function capNote(note: string): string {
  return [...note.trim()].slice(0, MAX_REVIEW_NOTE).join('')
}

/** Whether a mark can be sent: an approval names its option. */
export const markComplete = (mark: ReviewMark | undefined): mark is ReviewMark => !!mark && (mark.kind !== 'approve' || !!mark.option)

/** Whether any mark on a round can be sent. */
export const anyMarkComplete = (marks: Record<string, ReviewMark>): boolean => Object.values(marks).some(mark => markComplete(mark))

/** The marks as the tap body carries them, in the review's decision order; incomplete marks are left out. */
export function reviewMarkEntries(review: Review, marks: Record<string, ReviewMark>): ReviewMarkEntry[] {
  const entries: ReviewMarkEntry[] = []
  for (const decision of review.decisions) {
    const mark = marks[decision.id]
    if (!markComplete(mark)) continue
    const entry: ReviewMarkEntry = { decision: decision.id, mark: mark.kind }
    if (mark.kind !== 'skip' && mark.option) entry.option = mark.option
    const note = capNote(mark.note)
    if (note) entry.note = note
    entries.push(entry)
  }
  return entries
}

/** The words the user's message about the marks starts with: a quick pick says what was picked. */
export function reviewLabel(review: Review): string {
  return reviewQuickPick(review) ? t('Picked') : t('Sent review')
}

/** The `review` object of the marks' tap: the round, its marks, its note, and the message's label. */
export function reviewTap(review: Review, marks: Record<string, ReviewMark>, note: string, label = reviewLabel(review)): ReviewTap {
  const tap: ReviewTap = { round: review.round, marks: reviewMarkEntries(review, marks), label: label.trim().slice(0, 40) || reviewLabel(review) }
  const kept = capNote(note)
  if (kept) tap.note = kept
  return tap
}

/** The user's message about the marks: "Picked B · Line" for a quick pick, else "Sent review · Title", kept a plain message. */
export function reviewMessage(review: Review, marks: Record<string, ReviewMark>, label: string, title: string | undefined): string {
  if (reviewQuickPick(review)) {
    const decision = review.decisions[0]!
    const mark = marks[decision.id]
    if (mark?.kind === 'approve' && mark.option) {
      const option = decision.options.find(each => each.id === mark.option)
      if (option) {
        const picked = `${label} ${option.id} · ${option.label}`
        if (plainMessage(picked)) return picked
      }
    }
  }
  if (!title) return label
  const both = `${label} · ${title}`
  return plainMessage(both) ? both : label
}

/** The GET /boards/reviews path for a round, on a profile other than the dashboard's own. */
export function reviewRoundPath(id: string, round: number, profile?: string): string {
  const query = new URLSearchParams([
    ['id', id],
    ['round', String(round)]
  ])
  if (profile) query.set('profile', profile)
  return `${REVIEWS_PATH}?${query.toString()}`
}

function marksOf(value: unknown): { marks: Record<string, ReviewMark>; note?: string } {
  const marks: Record<string, ReviewMark> = {}
  const raw = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
  for (const entry of listOf(raw?.decisions)) {
    const decision = textOf(entry.decision).trim()
    const kind = textOf(entry.mark)
    if (!decision || !(kind === 'approve' || kind === 'change' || kind === 'skip')) continue
    const option = textOf(entry.option).trim()
    const mark: ReviewMark = { kind, note: capNote(textOf(entry.note)) }
    if (kind !== 'skip' && option) mark.option = option
    marks[decision] = mark
  }
  const note = typeof raw?.note === 'string' ? capNote(raw.note) : undefined
  return { marks, ...(note !== undefined ? { note } : {}) }
}

/** A round as GET /boards/reviews answered it; null when the answer isn't a round. */
export function parseReviewRound(value: unknown): ReviewRound | null {
  const raw = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
  if (!raw) return null
  const round = number(raw.round)
  const rounds = number(raw.rounds)
  if (round === undefined || rounds === undefined || round < 1 || rounds < 1) return null
  const decisions = decisionsOf(raw.decisions)
  // Host text, bounded as every other page Conduit previews: a page past the preview's own ceiling
  // isn't drawn, nor pages past the round's budget (the plugin keeps a round under 6 MB).
  const pages: Record<string, string> = {}
  let bytes = 0
  const given = raw.pages && typeof raw.pages === 'object' && !Array.isArray(raw.pages) ? (raw.pages as Record<string, unknown>) : {}
  for (const key of Object.keys(given).sort()) {
    const page = given[key]
    if (typeof page !== 'string') continue
    const size = new TextEncoder().encode(page).length
    if (size > MAX_PAGE_BYTES || bytes + size > MAX_ROUND_BYTES) continue
    bytes += size
    pages[key] = page
  }
  const { marks, note } = marksOf(raw.marks)
  return {
    round: Math.floor(round),
    rounds: Math.floor(rounds),
    decisions,
    pages,
    marks,
    ...(note !== undefined ? { note } : {}),
    wasSent: Object.keys(marks).length > 0 || note !== undefined,
    pageBytes: bytes
  }
}

// --- What the user picked and typed, not sent yet ----------------------------------------

export interface ReviewDraft {
  /** A quick pick's option; a review keeps its marks and the options shown instead. */
  picked: string | null
  note: string
  marks: Record<string, ReviewMark>
  choices: Record<string, string>
}

const drafts = new Map<string, ReviewDraft>()
const KEPT_DRAFTS = 40

/** What a card holds in its chat, by its tap's key (state/cardActions.ts), while the window is open. */
export const keptReviewDraft = (key: string | null): ReviewDraft | undefined => (key ? drafts.get(key) : undefined)

export function keepReviewDraft(key: string | null, draft: ReviewDraft | null): void {
  if (!key) return
  drafts.delete(key)
  if (!draft) return
  drafts.set(key, draft)
  while (drafts.size > KEPT_DRAFTS) drafts.delete(drafts.keys().next().value!)
}

// --- Rounds kept while the window is open ----------------------------------------------

export interface ReviewRoundRef {
  id: string
  round: number
  /** The chat's dashboard, which keeps the review; the shown one when left out. */
  host?: string
  profile?: string
}

interface KeptRound {
  key: string
  round: ReviewRound
  at: number
}

const keptRounds: KeptRound[] = []
const roundKey = (ref: ReviewRoundRef) => [ref.host ?? '', ref.profile ?? '', ref.id, ref.round].join('\u001F')

export function keptReviewRound(ref: ReviewRoundRef): ReviewRound | null {
  return keptRounds.find(entry => entry.key === roundKey(ref))?.round ?? null
}

/** Forgets a round, after the user sent marks on it. */
export function forgetReviewRound(ref: ReviewRoundRef): void {
  const key = roundKey(ref)
  const found = keptRounds.findIndex(entry => entry.key === key)
  if (found >= 0) keptRounds.splice(found, 1)
}

/** A dashboard signed out or removed takes its unsent marks and the pages read from it with it. */
export function forgetReviews(hosts: readonly string[]): void {
  // The shown dashboard's rounds may be kept without its address: those go only by the budget below.
  const gone = (key: string) => {
    const host = key.split('\u001F')[0]!
    return host !== '' && !hosts.includes(host)
  }
  for (const key of [...drafts.keys()]) if (gone(key)) drafts.delete(key)
  for (let at = keptRounds.length - 1; at >= 0; at--) if (gone(keptRounds[at]!.key)) keptRounds.splice(at, 1)
}

function keepRound(key: string, round: ReviewRound, now: number): void {
  const found = keptRounds.findIndex(entry => entry.key === key)
  if (found >= 0) keptRounds.splice(found, 1)
  keptRounds.push({ key, round, at: now })
  // The newest rounds stay, a dozen at most and their pages within the budget; the one just read always does.
  while (keptRounds.length > 1 && (keptRounds.length > KEPT_ROUNDS || keptRounds.reduce((sum, entry) => sum + entry.round.pageBytes, 0) > KEPT_ROUND_BYTES)) keptRounds.shift()
}

/**
 * A round, read from the host unless kept and not `fresh`; `fresh` reads again unless it was read within
 * `freshFor` of `now` (a card's row is drawn again each time it scrolls back). Throws when the host can't
 * read it, with the kept round left for the caller to show if there is one.
 */
export async function loadReviewRound(ref: ReviewRoundRef, options: { fresh?: boolean; freshFor?: number; now?: number } = {}): Promise<ReviewRound> {
  const key = roundKey(ref)
  const kept = keptRounds.find(entry => entry.key === key)
  const now = options.now ?? Date.now()
  if (kept && (!options.fresh || (options.freshFor !== undefined && now - kept.at < options.freshFor))) return kept.round
  const http = ref.host ? shownHostHttp(ref.host) : gateway.http
  const answer = await http<{ review?: unknown }>('GET', reviewRoundPath(ref.id, ref.round, ref.profile))
  const round = parseReviewRound(answer?.review)
  if (!round) throw new Error('not a review round')
  keepRound(key, round, now)
  return round
}
