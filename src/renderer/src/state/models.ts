/**
 * The Model panel's lists: Hermes' `model.options` providers and their
 * models, narrowed by what's typed in the search, and the reasoning levels
 * the phone offers.
 */
import { t } from '../../../shared/i18n'

export interface ModelProviderRow {
  slug: string
  name: string
  models?: string[]
  /** Names to show for some of `models`, by id, when Hermes sends them; the id stays what is picked and saved. */
  model_displays?: Record<string, string> | null
  is_current?: boolean | null
  unavailable_models?: string[] | null
  /** False for a provider listed with a sign-in that no longer works. */
  authenticated?: boolean | null
  aliases?: string[] | null
  /** What Hermes says of each model, by id. */
  capabilities?: Record<string, ModelCapabilities | null> | null
}

/** What narrows a model's reasoning levels; Hermes leaves both out for one that takes the full ladder. */
export interface ModelCapabilities {
  /** The levels the model declares it takes, by config.yaml or Hermes' own list of local models, "none" for Off among them. */
  reasoning_efforts?: string[] | null
  /** False on a route that refuses Off. */
  can_disable_reasoning?: boolean | null
}

/** Lowest first; Hermes turns reasoning off with "none". */
export const REASONING_LEVELS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const

/**
 * A saved level as Conduit names it: a config written by hand can say
 * "High" or "off" (Hermes takes off, false and disabled for none, as
 * profileReasoning reads them). Empty stays empty.
 */
export function reasoningWord(value: string): string {
  const text = value.trim().toLowerCase()
  return text === 'off' || text === 'false' || text === 'disabled' ? 'none' : text
}

/**
 * A setting's levels with its saved one kept, in its place among them (Off
 * before Min, not after Ultra) so the step's place line reads true; one
 * Conduit doesn't know goes last.
 */
export function shownLevels(levels: readonly string[], value: string): readonly string[] {
  if (!value || levels.includes(value)) return levels
  const known = REASONING_LEVELS as readonly string[]
  if (!known.includes(value)) return [...levels, value]
  return known.filter(level => level === value || levels.includes(level)).concat(levels.filter(level => !known.includes(level)))
}

/**
 * The levels of `levels` a model takes on its provider's route, in their
 * order: the ones it declares, less Off where the route refuses it. Where it
 * declares none, or none that a setting offers, the rest of them, never an Off
 * the route refuses (the phone's ProviderInfo.reasoningLevels).
 */
export function offeredLevels(levels: readonly string[], row: ModelProviderRow | undefined, model: string | null | undefined): readonly string[] {
  const id = model?.trim() ?? ''
  const all = row?.capabilities ?? {}
  const caps = all[id] ?? Object.entries(all).find(([name]) => name.toLowerCase() === id.toLowerCase())?.[1]
  const efforts = (caps?.reasoning_efforts ?? []).map(effort => effort.toLowerCase())
  const allowed = caps?.can_disable_reasoning === false ? levels.filter(level => level !== 'none') : levels
  const declared = allowed.filter(level => efforts.includes(level))
  return declared.length ? declared : allowed
}

/**
 * Where one step up or down from `value` lands among `levels`, by index and
 * unclamped: from a level that isn't offered, the nearest offered one on that
 * side.
 */
export function steppedIndex(levels: readonly string[], value: string, by: 1 | -1): number {
  const index = levels.indexOf(value)
  if (index >= 0) return index + by
  const known = REASONING_LEVELS as readonly string[]
  const under = levels.filter(level => known.indexOf(level) < known.indexOf(value)).length
  return by > 0 ? under : under - 1
}

export function reasoningTitle(level: string): string {
  switch (level) {
    case 'none':
      return t('Off')
    case 'minimal':
      return t('Minimal')
    case 'low':
      return t('Low')
    case 'medium':
      return t('Medium')
    case 'high':
      return t('High')
    case 'xhigh':
      return t('Extra High')
    case 'max':
      return t('Max')
    case 'ultra':
      return t('Ultra')
    default:
      return level.replace(/[-_]/g, ' ').replace(/^\w/, c => c.toUpperCase())
  }
}

/**
 * A saved level as a label reads it ("Off", "High"), and nothing set reads as
 * empty; a hand-written level reads as Conduit names it, so every surface that
 * shows the level (a row's detail, the composer's chip, the steps' head) says
 * the same thing.
 */
export function reasoningLabel(value: string | null | undefined): string {
  return value ? reasoningTitle(reasoningWord(value)) : ''
}

/** A level's short name, for the reasoning's row of steps where the full names don't fit. */
export function reasoningShortTitle(level: string): string {
  switch (level) {
    case 'minimal':
      return t('Min')
    case 'medium':
      return t('Med')
    case 'xhigh':
      return t('XHigh')
    default:
      return reasoningTitle(level)
  }
}

/**
 * Each provider with the models that match `query`: every word must be in
 * the provider's name or the model's id. A provider whose name matches
 * keeps all its models. Models Hermes says can't run are left out.
 */
/**
 * The search text as a model id Hermes doesn't list (hermes-conduit issue
 * 2841): a model a provider serves but doesn't list, or a snapshot id. One
 * word only, as a model id never has a space; null otherwise.
 */
export function typedModelId(query: string): string | null {
  const id = query.trim()
  return id && !/\s/.test(id) ? id : null
}

/** The providers a typed id can be put on: each that doesn't list it already, the chat's provider first. */
export function typedModelProviders(providers: ModelProviderRow[], id: string, preferred?: string | null): ModelProviderRow[] {
  const wanted = id.toLowerCase()
  const offered = providers.filter(provider => !(provider.models ?? []).some(model => model.toLowerCase() === wanted))
  const first = preferred ? offered.find(provider => provider.slug === preferred) : undefined
  return first ? [first, ...offered.filter(provider => provider !== first)] : offered
}

/**
 * `model.options` lists a provider only when Hermes can detect its
 * credentials, so a chat can run on one it leaves out (an external-process
 * plugin) and the model it runs on has no row to check (hermes-conduit issue
 * 3595, desktop#1392). The chat's model is folded in: a provider missing from
 * the list gets a one-model row, first, and an empty one is seeded with it,
 * keeping what Hermes said about it. A populated row that lacks the model is
 * left alone, since Hermes filtered it deliberately. A bare `custom` is
 * skipped: its endpoint isn't part of a picker row, so a same-named row can't
 * be told from another endpoint's.
 */
export function providersIncludingCurrent(
  providers: ModelProviderRow[],
  model: string | null | undefined,
  provider: string | null | undefined
): ModelProviderRow[] {
  const slug = provider?.trim() ?? ''
  const id = model?.trim() ?? ''
  if (!slug || !id || slug.toLowerCase() === 'custom') return providers
  const row = listedProviderRow(providers, slug)
  if (!row) return [{ slug, name: slug, models: [id], is_current: true }, ...providers]
  if (row.models?.length) return providers
  return providers.map(other => (other === row ? { ...row, models: [id] } : other))
}

/**
 * The listed row for a provider the session names by its slug, display name
 * or an alias, in any case: the one with that slug before one it's an alias
 * of (the phone's row(named:)). Rows are keyed by slug, so a session's
 * provider is read through this before it is compared with one.
 */
export function listedProviderRow(providers: ModelProviderRow[], provider: string | null | undefined): ModelProviderRow | undefined {
  const wanted = provider?.trim().toLowerCase()
  if (!wanted) return undefined
  return (
    providers.find(row => row.slug.toLowerCase() === wanted) ??
    providers.find(row => [row.name, ...(row.aliases ?? [])].some(name => name.toLowerCase() === wanted))
  )
}

/** A provider's models less the ones Hermes lists as unavailable: the only ones any list shows. */
export function runnableModels(provider: ModelProviderRow): string[] {
  const unavailable = new Set(provider.unavailable_models ?? [])
  return (provider.models ?? []).filter(model => !unavailable.has(model))
}

/** The name Hermes sent for a model of its provider's row, or ''. */
export function sentModelName(provider: ModelProviderRow | undefined, model: string): string {
  const label = provider?.model_displays?.[model]
  return typeof label === 'string' ? label.trim() : ''
}

/** What a model is shown as on its provider's row: the name Hermes sent, or its id where there is none or it is also the name or id of another model the lists show. A model `hidden` with Edit shows as its id, so its name takes none from one that's shown, but its id does. */
export function modelName(provider: ModelProviderRow | undefined, model: string, hidden: (model: string) => boolean = () => false): string {
  const name = sentModelName(provider, model)
  const shared = !!name && !!provider && runnableModels(provider).some(other => other !== model && (other === name || (sentModelName(provider, other) === name && (!hidden(other) || hidden(model)))))
  return name && !shared ? name : model
}

export function groupModels(providers: ModelProviderRow[], query: string): { slug: string; name: string; models: string[] }[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const groups: { slug: string; name: string; models: string[] }[] = []
  for (const provider of providers) {
    const models = runnableModels(provider)
    const label = `${provider.name} ${provider.slug}`.toLowerCase()
    const matches = words.length ? models.filter(m => words.every(w => label.includes(w) || m.toLowerCase().includes(w) || sentModelName(provider, m).toLowerCase().includes(w))) : models
    if (matches.length) groups.push({ slug: provider.slug, name: provider.name || provider.slug, models: matches })
  }
  return groups
}
