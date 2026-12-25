import type { PetOut, PetSaid } from '../../../shared/petWindows'
import { petOutKey } from '../../../shared/petWindows'

interface Inputs {
  /** The bots whose pets are popped out ($petsOut). */
  out: readonly string[]
  /** The dashboard on screen (its URL), so a pet's window forgets its pets when another one is shown. */
  host: string
  /** The bots of the dashboard on screen, for their names. */
  bots: readonly { name: string; title: string }[]
  /** Every bot answering in some chat, with the step it's on (useAnsweringBots). */
  answering: ReadonlyMap<string, string | null>
  /** The waiting list (Needs you's rows), each with its bot. */
  waiting: readonly { profile?: string }[]
  /** The chat on screen: its bot's turn, step, ending and requests come from it live. A workstream's turn on screen
   * doesn't hold its pet, as one off screen doesn't (`workstream`). */
  shown: { profile: string; running: boolean; doing: string | null; failed: boolean; requests: number; workstream?: boolean }
  /** The pets out whose bots are answering now in a chat that isn't a workstream, by their own read (usePetReplies'
   * `working`, by petOutKey). It alone says a pet's bot is at work off screen: a pet walks on while only its
   * bot's workstreams run (Eric, 2026-12-19). */
  working: ReadonlySet<string>
  /** What each bot is saying through its pet now, by petOutKey (usePetSaid). */
  said?: ReadonlyMap<string, PetSaid>
  /** Whether this computer lets pets wander (state/petRoam.ts): off, a pet out stands where it was dropped. */
  roams: boolean
}

/** The pets out whose bots are on the dashboard on screen (`bots`): $petsOut is kept per computer, not per dashboard. */
export function petsOutOn(out: readonly string[], bots: readonly { name?: string }[] | null | undefined): string[] {
  if (!bots) return []
  // In the roster's spelling, so the plugin is asked for the profile as Hermes names it.
  const names = new Map(bots.map(bot => [petOutKey(bot.name ?? ''), bot.name || 'default']))
  return out.flatMap(profile => names.get(petOutKey(profile)) ?? [])
}

/**
 * What the main window tells each popped-out pet's window: its bot's name, whether it's at work and on what step (the
 * chat on screen's live, any other chat's from the plugin), whether it failed (the chat on screen's turn alone), and
 * how much of its waits on you. A bot no longer on the dashboard has no pet out.
 */
export function petsOutList({ out, host, bots, answering, waiting, shown, working, said, roams }: Inputs): PetOut[] {
  const same = (a: string | undefined, b: string) => petOutKey(a || 'default') === petOutKey(b)
  return out.flatMap(profile => {
    const bot = bots.find(b => same(b.name, profile))
    if (!bot) return []
    const onScreen = same(shown.profile, bot.name)
    const answeringName = [...answering.keys()].find(name => same(name, bot.name))
    const liveHere = onScreen && shown.running && !shown.workstream
    const running = liveHere || working.has(petOutKey(bot.name))
    const doing = liveHere ? shown.doing : running && answeringName !== undefined ? (answering.get(answeringName) ?? null) : null
    const needs = waiting.filter(row => same(row.profile, bot.name)).length
    const line = said?.get(petOutKey(bot.name))
    return [{
      profile: bot.name,
      botTitle: bot.title,
      host,
      activity: { running, doing, needsYou: needs > 0 || (onScreen && shown.requests > 0), failed: onScreen && shown.failed },
      needs: Math.max(needs, onScreen ? shown.requests : 0),
      roams,
      ...(line ? { said: line } : {})
    }]
  })
}
