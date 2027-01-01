/**
 * Introducing a feature where people are, in the chat (Eric, 2026-12-25): a
 * guide shows what it's good for, then where it lives, then only the setup
 * that's missing, and stays with the person to their first success. The
 * phone's DiscoveryGuide.swift has the same rules.
 *
 * A guide offers itself once, in the one-time tips' queue (tips.ts), and is
 * always there again from the chat's menu. It sends nothing, saves nothing on
 * the host by itself and reports nothing anywhere: where someone is in one is
 * kept on this computer.
 */
import type { WorkItem, WorkSnapshot } from './work'
import type { WorkSettings } from './workSettings'

export const GUIDES = ['workstreams'] as const
export type GuideId = (typeof GUIDES)[number]

/** Where someone is in the Workstreams guide. */
export type WorkstreamsStep = 'teaser' | 'where' | 'setup' | 'ask' | 'askAgain' | 'open' | 'done'

export interface GuideProgress {
  step: WorkstreamsStep
  /** The dashboard and the bot it's with. */
  host: string
  bot: string
  /** The bot's work there was before the first try, so only what the try starts counts. */
  known: string[]
  /** What the try has started so far, one since put away too. */
  tried?: string[]
  /** The bot's work wasn't read yet as the try began: the first list to come is what there was before it. */
  unread?: true
  /** It comes up by itself for the next step; not once it was put away. */
  active: boolean
  at: number
}

export const PROGRESS_KEY = 'conduit.discovery'
/** A try left for longer than this doesn't come up by itself again. */
export const PROGRESS_LASTS_MS = 24 * 60 * 60 * 1000
const refs = (list: unknown): string[] => (Array.isArray(list) ? list.filter(ref => typeof ref === 'string') : [])
const STEPS: readonly WorkstreamsStep[] = ['teaser', 'where', 'setup', 'ask', 'askAgain', 'open', 'done']

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
/** What this run knows, for a store that refuses. */
let kept: GuideProgress | null | undefined

export function readProgress(now = Date.now(), store?: Store): GuideProgress | null {
  let read: GuideProgress | null = kept ?? null
  try {
    const raw = JSON.parse((store ?? localStorage).getItem(PROGRESS_KEY) ?? 'null') as { workstreams?: Partial<GuideProgress> } | null
    const one = raw?.workstreams
    read =
      one && STEPS.includes(one.step as WorkstreamsStep) && typeof one.bot === 'string' && typeof one.host === 'string'
        ? { step: one.step!, host: one.host, bot: one.bot, known: refs(one.known), tried: refs(one.tried), ...(one.unread === true ? { unread: true as const } : {}), active: one.active === true, at: Number(one.at) || 0 }
        : null
  } catch {
    // Kept for this run only.
  }
  return read && now - read.at < PROGRESS_LASTS_MS ? read : null
}

export function keepProgress(progress: GuideProgress | null, store?: Store): void {
  kept = progress
  try {
    if (progress) (store ?? localStorage).setItem(PROGRESS_KEY, JSON.stringify({ workstreams: progress }))
    else (store ?? localStorage).removeItem(PROGRESS_KEY)
  } catch {
    // Kept for this run only.
  }
}

/** What the guide has to know of the bot before it offers a step. */
export type WorkReadiness = 'checking' | 'ready' | 'off' | 'plugin' | 'unavailable' | 'unknown'

export const readinessOf = (settings: WorkSettings): WorkReadiness => (settings.unavailable ? 'unavailable' : settings.policy === 'off' ? 'off' : 'ready')

/** Whether the bot has never run a workstream, going by what the host answered; nothing is known before that. */
export const neverUsed = (snapshot: WorkSnapshot | null): boolean =>
  !!snapshot && snapshot.policy !== 'off' && !snapshot.items.length && !snapshot.resolvedCount && !snapshot.sessionIds.length

/** The work a try started: the bot's own workstreams that weren't there before it, in the order they began. */
export function startedSince(items: readonly WorkItem[], known: readonly string[]): WorkItem[] {
  const number = (item: WorkItem) => Number(item.ref.replace(/\D+/g, '')) || 0
  return items.filter(item => item.kind === 'workstream' && !item.fromCall && !known.includes(item.ref)).sort((a, b) => number(a) - number(b))
}

/** A try with the bot's work as just read: what it has started, added to what it had. The same one when nothing's new. */
export function withWork(progress: GuideProgress, items: readonly WorkItem[]): GuideProgress {
  if (progress.unread) return { ...progress, known: items.map(item => item.ref), tried: [], unread: undefined }
  const before = progress.tried ?? []
  const more = startedSince(items, [...progress.known, ...before]).map(item => item.ref)
  return more.length ? { ...progress, tried: [...before, ...more] } : progress
}

/** The step a try is at, by the work it started. Only ever a later one. */
export function stepFor(progress: GuideProgress, items: readonly WorkItem[]): WorkstreamsStep {
  if (progress.step !== 'ask' && progress.step !== 'askAgain') return progress.step
  const started = withWork(progress, items).tried?.length ?? 0
  return started > 1 ? 'open' : started === 1 ? 'askAgain' : progress.step
}

/**
 * Where a try goes on when it's asked for again: by what it has started, one resolved since too, naming none that's
 * gone. One put away goes by what is still there, or begins anew. Without the bot's work (null), nothing can be named
 * yet. The iPhone's DiscoveryGuide.swift has the same rule.
 */
export function resumeStep(progress: GuideProgress, items: readonly WorkItem[] | null): WorkstreamsStep {
  if (progress.step === 'done') return 'teaser'
  if (progress.step === 'setup' || (progress.step === 'ask' && (!progress.active || !items))) return progress.step
  if (!items) return 'askAgain'
  const there = progress.unread ? 0 : startedSince(items, progress.known).length
  const started = progress.active ? (withWork(progress, items).tried?.length ?? 0) : there
  return started > 1 && there > 0 ? 'open' : started > 0 ? 'askAgain' : 'ask'
}

/**
 * One of the bot's workstreams is on screen: going back into one the try started was the last thing to learn, once it
 * has started two. With one there's still the second to ask for.
 */
export function noteWorkOpened(host: string, bot: string, item: Pick<WorkItem, 'ref'>, items: readonly WorkItem[]): void {
  const left = readProgress()
  if (!left?.active || left.host !== host || left.bot !== bot || (left.step !== 'askAgain' && left.step !== 'open')) return
  const tried = withWork(left, items).tried ?? []
  if (tried.includes(item.ref) && (left.step === 'open' || tried.length > 1)) keepProgress({ ...left, tried, step: 'done' })
}

type Listener = (id: GuideId) => void
const asked = new Set<Listener>()

/** Opens a guide in the chat on screen: its line in the chat's menu, or a link beside the feature. */
export function askGuide(id: GuideId): void {
  for (const listener of [...asked]) listener(id)
}

export function onGuideAsked(listener: Listener): () => void {
  asked.add(listener)
  return () => {
    asked.delete(listener)
  }
}

export function resetDiscoveryForTests(): void {
  kept = undefined
  asked.clear()
}
