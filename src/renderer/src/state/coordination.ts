/**
 * What a Bot Chat did to keep its workstreams in step over the last day, as
 * the plugin lists it, after the phone's BotWorkCoordination: what was
 * noticed, what the bot sent on its own, what one workstream passed on to
 * another, and what the bot asked the user.
 */
import { t } from '../../../shared/i18n'

type Row = Record<string, unknown>
const str = (v: unknown) => (typeof v === 'string' ? v : '')
const list = (v: unknown) => (Array.isArray(v) ? v : [])
const strings = (v: unknown) => list(v).filter((x): x is string => typeof x === 'string' && !!x)

const KINDS = ['flag', 'sent', 'passed', 'proposal'] as const

/** The plugin's times are in seconds, and the app's in milliseconds; one already in those is kept, as for the panel's questions. */
const millis = (at: number) => (at > 0 && at < 1e11 ? at * 1000 : at)

export interface CoordinationLine {
  ref: string
  kind: string
  text: string
  at: number
}

export interface CoordinationItem {
  id: string
  kind: (typeof KINDS)[number]
  ref: string
  /** Every workstream a question is about. */
  refs: string[]
  title: string
  text: string
  at: number
  /** The other workstreams something noticed may affect. */
  with: string[]
  /** False when it was only kept on the board. */
  woke: boolean
  /** delivered, waiting or not_arrived; empty when nothing is known yet. */
  state: string
  /** Who passed a finding on, and whether the decision model chose to. */
  from: string
  byModel: boolean
  /** A question's: open, approved, declined, answered or dismissed. */
  status: string
  answer: string
  choices: string[]
  recommended: string
  goingAhead: boolean
  why: CoordinationLine[]
}

function parseItem(row: Row): CoordinationItem | null {
  const kind = KINDS.find(k => k === row.kind)
  const id = str(row.id)
  if (!kind || !id || typeof row.at !== 'number') return null
  const refs = [...new Set(strings(row.refs))]
  return {
    id,
    kind,
    ref: str(row.ref),
    refs: refs.length ? refs : strings([row.ref]),
    title: str(row.title),
    text: str(row.text),
    at: millis(row.at),
    with: strings(row.with),
    woke: row.woke !== false,
    state: str(row.state),
    from: str(row.from),
    byModel: row.by === 'model',
    status: str(row.status),
    answer: str(row.answer),
    choices: strings(row.choices),
    recommended: str(row.recommended),
    goingAhead: row.going_ahead === true,
    why: list(row.why).flatMap(line =>
      line && typeof line === 'object' && str((line as Row).text) && typeof (line as Row).at === 'number'
        ? [{ ref: str((line as Row).ref), kind: str((line as Row).kind), text: str((line as Row).text), at: millis((line as Row).at as number) }]
        : []
    )
  }
}

export function parseCoordination(raw: unknown): CoordinationItem[] {
  const seen = new Set<string>()
  return list(raw).flatMap(row => {
    const item = row && typeof row === 'object' ? parseItem(row as Row) : null
    if (!item || seen.has(item.id)) return []
    seen.add(item.id)
    return [item]
  })
}

/** What happened, in a line. */
export function coordinationHeadline(item: CoordinationItem): string {
  if (item.kind === 'flag' && !item.with.length) return t('Noticed about {ref}', { ref: item.ref })
  if (item.kind === 'flag') return t('{ref} may affect {others}', { ref: item.ref, others: item.with.join(', ') })
  if (item.kind === 'sent') return t('Sent to {ref}', { ref: item.ref })
  if (item.kind === 'passed' && !item.from) return t('Sent to {ref}', { ref: item.ref })
  if (item.kind === 'passed') return t('Passed from {from} to {ref}', { from: item.from, ref: item.ref })
  return item.refs.length ? t('Asked you about {refs}', { refs: item.refs.join(', ') }) : t('Asked you')
}

/** How far it got, or null when there's nothing to add. */
export function coordinationState(item: CoordinationItem): string | null {
  if (item.kind === 'flag') return item.woke ? null : t('Kept on the board')
  if (item.kind === 'sent' || item.kind === 'passed') {
    if (item.kind === 'passed' && !item.state) return null
    if (item.state === 'delivered') return t('In its chat')
    return item.state === 'not_arrived' ? t('Didn’t arrive') : t('Not in its chat yet')
  }
  if (item.status === 'approved') return t('You approved')
  if (item.status === 'declined') return t('You declined')
  if (item.status === 'dismissed') return t('You dismissed it')
  if (item.status === 'answered')
    return item.choices.includes(item.answer) ? t('You picked “{answer}”', { answer: item.answer }) : t('You answered “{answer}”', { answer: item.answer })
  if (!item.goingAhead) return t('No answer yet')
  return item.recommended && item.choices.includes(item.recommended)
    ? t('Going ahead with “{choice}” unless you pick another', { choice: item.recommended })
    : t('Going ahead unless you say no')
}

/** What's said over the lines behind it, or in their place. */
export function coordinationCaption(item: CoordinationItem, botName: string): string | null {
  if (item.kind === 'passed' && !item.byModel && !item.from) return null
  if (item.kind === 'passed') return item.byModel ? t('The decision model chose to pass this on.') : t('{from} passed this on itself.', { from: item.from })
  if (!item.why.length) return null
  if (item.kind === 'flag') return t('What a helper model read while the work ran.')
  return item.kind === 'sent' ? t('What was on {bot}’s board in the half hour before.', { bot: botName }) : null
}

/** Who said a line behind it. */
export function coordinationSaidBy(line: CoordinationLine): string {
  const ref = line.ref
  if (line.kind === 'found') return t('{ref} found', { ref })
  if (line.kind === 'assumes') return t('{ref} relies on', { ref })
  if (line.kind === 'changed') return t('{ref} changed', { ref })
  if (line.kind === 'user') return t('You told {ref}', { ref })
  if (line.kind === 'ended') return t('{ref} reported', { ref })
  return t('Noticed about {ref}', { ref })
}
