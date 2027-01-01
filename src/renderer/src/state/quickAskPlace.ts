/**
 * Where Quick Ask's next question starts (desktop#999): the bot and the
 * project last picked there, kept on this computer per dashboard, so the
 * next Quick Ask opens on them. A bot or project that's gone falls back to
 * the main bot with no project.
 */
export interface QuickAskPlace {
  /** The bot's profile; none for the main bot. */
  profile?: string
  /** The project's folder; none for no project. */
  folder?: string
}

const key = (host: string) => `conduit.quickAsk.place\n${host}`

export function keptQuickAskPlace(host: string): QuickAskPlace {
  try {
    const raw = JSON.parse(localStorage.getItem(key(host)) ?? 'null') as unknown
    if (!raw || typeof raw !== 'object') return {}
    const { profile, folder } = raw as Record<string, unknown>
    return {
      ...(typeof profile === 'string' && profile ? { profile } : {}),
      ...(typeof folder === 'string' && folder ? { folder } : {})
    }
  } catch {
    return {}
  }
}

export function keepQuickAskPlace(host: string, place: QuickAskPlace): void {
  try {
    if (!place.profile && !place.folder) localStorage.removeItem(key(host))
    else localStorage.setItem(key(host), JSON.stringify(place))
  } catch {
    // Not kept: the next Quick Ask opens on the main bot.
  }
}

/**
 * The place as it stands once the bots and the profile's projects are read:
 * a bot no longer listed goes back to the main one (and its project with it),
 * a project no longer listed goes back to none. Lists not read yet keep it.
 */
export function placeStillThere(
  place: QuickAskPlace,
  bots: readonly { name: string; isDefault: boolean }[] | null,
  folders: readonly string[] | null
): QuickAskPlace {
  if (place.profile && bots && !bots.some(bot => bot.name === place.profile && !bot.isDefault)) return {}
  const norm = (path: string) => path.trim().replace(/[\\/]+$/, '').toLowerCase()
  if (place.folder && folders && !folders.some(folder => norm(folder) === norm(place.folder!))) return { ...(place.profile ? { profile: place.profile } : {}) }
  return place
}

/**
 * What Quick Ask does with a question said to Voice Control: `pick` its bot and project once, `send` it when they're the
 * ones picked, else `keep` it in the field, so a bot gone meanwhile never sends it to another one.
 */
export function handedNext(words: QuickAskPlace, place: QuickAskPlace, aimed: boolean): 'pick' | 'send' | 'keep' {
  if ((words.profile ?? '') === (place.profile ?? '') && (words.folder ?? '') === (place.folder ?? '')) return 'send'
  return aimed ? 'keep' : 'pick'
}

/**
 * Quick Ask opened from a popped-out pet (pets stage 2): the place that asks its bot, with no project, or null when the
 * place already does. The main bot (Hermes' `default`, or the bot listed as the main one) is the place with no profile.
 */
export function aimedPlace(place: QuickAskPlace, profile: string, bots: readonly { name: string; isDefault: boolean }[] | null): QuickAskPlace | null {
  const wanted = profile.toLowerCase()
  const bot = bots?.find(b => b.name.toLowerCase() === wanted)
  const main = wanted === 'default' || bot?.isDefault === true
  const next: QuickAskPlace = main ? {} : { profile: bot?.name ?? profile }
  const current = (place.profile ?? '').toLowerCase()
  if (main ? !place.profile : current === wanted) return null
  return next
}
