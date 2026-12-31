/**
 * How the person keeps a film's Room: the agent it opens on, the agents' order and the ones hidden (a trial agent
 * that left, say). The phone's StudioRoomChoices.swift, with the same rules and the same JSON, so a choice made on
 * either is the other's too (`studio.rooms` in the host's synced preferences). It changes only what the Room lists:
 * the film, its agents and their conversations stay as they are.
 */

/** An agent by its id, with its name: one that joins again (a new Claude Code session) comes under another id. */
export interface RoomAgent {
  id: string
  name: string
}

export interface RoomChoices {
  /** The agent the Room opens on; none leaves it to Studio. */
  first?: RoomAgent
  order: RoomAgent[]
  hidden: RoomAgent[]
  /** When it was last changed (seconds), so the newer of two devices' wins. */
  at: number
}

export const NO_CHOICES: RoomChoices = { order: [], hidden: [], at: 0 }

const kept = (a: RoomAgent): RoomAgent => ({ id: a.id, name: Array.from(a.name).slice(0, 60).join('') })

/** Choices as they were written by any device's build, else null. */
export function readChoices(raw: unknown): RoomChoices | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const agent = (x: unknown): RoomAgent | null => {
    const a = x as RoomAgent | null
    return a && typeof a.id === 'string' && typeof a.name === 'string' ? kept(a) : null
  }
  const list = (x: unknown) => (Array.isArray(x) ? x.map(agent).filter((a): a is RoomAgent => !!a) : [])
  const first = agent(r.first)
  return { ...(first ? { first } : {}), order: list(r.order), hidden: list(r.hidden), at: typeof r.at === 'number' && Number.isFinite(r.at) ? Math.floor(r.at) : 0 }
}

/** `agents` in the person's order; ones not in it yet come last, as Studio lists them. */
export function arranged<T extends RoomAgent>(c: RoomChoices, agents: readonly T[]): T[] {
  if (!c.order.length) return [...agents]
  const here = new Set(agents.map(a => a.id))
  const place = (a: T) => {
    const byId = c.order.findIndex(o => o.id === a.id)
    const at = byId >= 0 ? byId : c.order.findIndex(o => o.name === kept(a).name && !here.has(o.id))
    return at < 0 ? c.order.length : at
  }
  return agents.map(a => ({ a, at: place(a) })).sort((x, y) => x.at - y.at).map(x => x.a)
}

export const isHidden = (c: RoomChoices, a: RoomAgent) => c.hidden.some(h => h.id === a.id)

/** The agents the Room lists, in the person's order. */
export const listed = <T extends RoomAgent>(c: RoomChoices, agents: readonly T[]): T[] => arranged(c, agents).filter(a => !isHidden(c, a))

/**
 * The agent the Room opens on, among the ones it lists: the one chosen, or the one of its name that joined in its
 * place. Two of that name are never guessed between, one of them hidden or not.
 */
export function opener<T extends RoomAgent>(c: RoomChoices, agents: readonly T[]): T | undefined {
  const first = c.first
  if (!first) return undefined
  const same = agents.find(a => a.id === first.id)
  const named = same ? [same] : agents.filter(a => kept(a).name === first.name)
  return named.length === 1 && !isHidden(c, named[0]) ? named[0] : undefined
}

export const openOn = (c: RoomChoices, a: RoomAgent | null): RoomChoices => {
  const { first: _was, ...rest } = c
  return a ? { ...rest, first: kept(a) } : rest
}

/** Takes `a` off the Room's list; the Room no longer opens on it. */
export function hide(c: RoomChoices, a: RoomAgent, agents: readonly RoomAgent[]): RoomChoices {
  if (isHidden(c, a)) return c
  const next = opener(c, agents)?.id === a.id ? openOn(c, null) : c
  return { ...next, hidden: [...next.hidden, kept(a)] }
}

export const unhide = (c: RoomChoices, a: RoomAgent): RoomChoices => ({ ...c, hidden: c.hidden.filter(h => h.id !== a.id) })

/** `a` one place earlier (-1) or later (1) among the listed; hidden ones keep their order after them, then ones the film doesn't list now. */
export function step(c: RoomChoices, a: RoomAgent, by: -1 | 1, agents: readonly RoomAgent[]): RoomChoices {
  const shown = listed(c, agents)
  const from = shown.findIndex(x => x.id === a.id)
  const to = from + by
  if (from < 0 || to < 0 || to >= shown.length) return c
  shown.splice(to, 0, ...shown.splice(from, 1))
  const here = [...shown, ...arranged(c, agents).filter(x => isHidden(c, x))].map(kept)
  // one of its name that wasn't in the order yet took its place; one that was is another agent
  const joined = new Set(here.filter(h => !c.order.some(o => o.id === h.id)).map(h => h.name))
  return { ...c, order: [...here, ...c.order.filter(o => !joined.has(o.name) && !here.some(h => h.id === o.id))] }
}
