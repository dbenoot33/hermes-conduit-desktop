/**
 * The bot directory, after the phone's (hermes-conduit's feature map entry
 * Bot directory; plugin 0.219+, capability `bot-directory`): which of the
 * user's bots has, maintains or can get a resource, so a bot asks the right
 * teammate. Metadata only, never contents, and discovery only: finding an
 * entry gives a bot nothing. The bots keep it with `work_directory`; these
 * routes are the user's, who sees each bot's Holds and may widen who finds
 * them, which a bot can only narrow.
 */
import { t } from '../../../shared/i18n'
import { dashboardProfilePath } from './dashboardProfile'

export const BOT_DIRECTORY_CAPABILITY = 'bot-directory'
export const HOLDS = '/api/plugins/conduit_push/directory/holds'
export const POLICY = '/api/plugins/conduit_push/directory/policy'

export type Level = 'private' | 'selected' | 'my_bots'
export type OwnLevel = Level | 'category'
export type Relation = 'has' | 'maintains' | 'can_get'
export const LEVELS: readonly Level[] = ['private', 'selected', 'my_bots']
export const CATEGORIES = ['documents', 'identity', 'health', 'finance', 'access', 'inventories', 'knowledge', 'duties'] as const

export type Standing =
  | { kind: 'confirmed'; at: number }
  | { kind: 'needsConfirmation'; since: number }
  | { kind: 'noLongerHeld' }
  | { kind: 'moved'; to: string | null }

export interface DirectoryBot {
  profile: string
  name: string
}

export interface Hold {
  id: string
  title: string
  summary: string
  relation: Relation
  category: string
  sensitive: boolean
  /** Who finds it now, its own setting or its category's. */
  level: Level
  levelBots: string[]
  /** The entry's own setting. */
  own: OwnLevel
  standing: Standing
  /** The daily existence check of a local file, in ms: lower confidence than a confirmation, and never one. */
  fileCheck: { present: boolean; at: number } | null
}

export interface Holds {
  entries: Hold[]
  limit: number
  bots: DirectoryBot[]
}

export interface CategoryRule {
  category: string
  sensitive: boolean
  level: Level
  bots: string[]
}

export interface Policy {
  categories: CategoryRule[]
  bots: DirectoryBot[]
}

const isLevel = (value: unknown): value is Level => value === 'private' || value === 'selected' || value === 'my_bots'
const ms = (value: unknown): number | null => (typeof value === 'number' && value > 0 ? value * 1000 : null)
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((s): s is string => typeof s === 'string') : [])

function parseBots(value: unknown): DirectoryBot[] {
  if (!Array.isArray(value)) return []
  return value.flatMap(row => {
    const r = row as Record<string, unknown>
    if (typeof r?.profile !== 'string' || !r.profile) return []
    return [{ profile: r.profile, name: typeof r.name === 'string' && r.name ? r.name : r.profile }]
  })
}

export function parseHold(row: unknown): Hold | null {
  const r = row as Record<string, unknown>
  const visibility = r?.visibility as Record<string, unknown> | undefined
  if (typeof r?.id !== 'string' || !r.id || typeof r.title !== 'string' || typeof r.category !== 'string' || !visibility) return null
  const level = isLevel(visibility.level) ? visibility.level : 'private'
  const own = visibility.own === 'category' || isLevel(visibility.own) ? (visibility.own as OwnLevel) : 'category'
  const confirmed = ms(r.confirmed_at) ?? 0
  const standing: Standing =
    r.flag === 'no_longer_held'
      ? { kind: 'noLongerHeld' }
      : r.flag === 'moved'
        ? { kind: 'moved', to: typeof r.flag_detail === 'string' && r.flag_detail ? r.flag_detail : null }
        : r.needs_confirmation === true
          ? { kind: 'needsConfirmation', since: confirmed }
          : { kind: 'confirmed', at: confirmed }
  const checked = ms(r.checked_at)
  return {
    id: r.id,
    title: r.title,
    summary: typeof r.summary === 'string' ? r.summary : '',
    relation: r.relation === 'maintains' || r.relation === 'can_get' ? r.relation : 'has',
    category: r.category,
    sensitive: r.sensitive === true,
    level,
    levelBots: level === 'selected' ? strings(visibility.bots) : [],
    own,
    standing,
    fileCheck: checked ? { present: r.check_ok === true, at: checked } : null
  }
}

export function parseHolds(answer: unknown): Holds {
  const a = answer as Record<string, unknown>
  if (a?.ok !== true || !Array.isArray(a.entries)) throw new Error('malformed')
  return {
    entries: a.entries.map(parseHold).filter((h): h is Hold => h !== null),
    limit: typeof a.limit === 'number' ? a.limit : 60,
    bots: parseBots(a.bots)
  }
}

export function parseRule(row: unknown): CategoryRule | null {
  const r = row as Record<string, unknown>
  if (typeof r?.category !== 'string' || !r.category || !isLevel(r.level)) return null
  return { category: r.category, sensitive: r.sensitive === true, level: r.level, bots: r.level === 'selected' ? strings(r.bots) : [] }
}

export function parsePolicy(answer: unknown): Policy {
  const a = answer as Record<string, unknown>
  if (a?.ok !== true || !Array.isArray(a.categories)) throw new Error('malformed')
  return { categories: a.categories.map(parseRule).filter((c): c is CategoryRule => c !== null), bots: parseBots(a.bots) }
}

type Http = (method: string, path: string, body?: unknown) => Promise<unknown>

export const holdsPath = (profile: string, tail = '') => dashboardProfilePath(`${HOLDS}${tail}`, profile)

export async function readHolds(http: Http, profile: string): Promise<Holds> {
  return parseHolds(await http('GET', holdsPath(profile)))
}

export async function removeHold(http: Http, profile: string, id: string): Promise<void> {
  const answer = (await http('POST', holdsPath(profile, '/remove'), { id })) as Record<string, unknown>
  if (answer?.ok !== true) throw new Error('malformed')
}

/** The user's setting for one entry: any level, widening included; 'category' follows the category's. */
export async function setHoldVisibility(http: Http, profile: string, id: string, own: OwnLevel, bots: string[] = []): Promise<Hold> {
  const answer = (await http('POST', holdsPath(profile, '/visibility'), { id, visibility: own, bots: own === 'selected' ? bots : [] })) as Record<
    string,
    unknown
  >
  const hold = answer?.ok === true ? parseHold(answer.entry) : null
  if (!hold) throw new Error('malformed')
  return hold
}

export async function readPolicy(http: Http, profile?: string): Promise<Policy> {
  return parsePolicy(await http('GET', dashboardProfilePath(POLICY, profile)))
}

export async function savePolicy(http: Http, category: string, level: Level, bots: string[], profile?: string): Promise<CategoryRule> {
  const answer = (await http('POST', dashboardProfilePath(POLICY, profile), { category, level, bots: level === 'selected' ? bots : [] })) as Record<
    string,
    unknown
  >
  const rule = answer?.ok === true ? parseRule(answer.category) : null
  if (!rule) throw new Error('malformed')
  return rule
}

export function levelTitle(level: Level): string {
  return level === 'private' ? t('Private') : level === 'selected' ? t('Selected agents') : t('My agents')
}

export function levelCaption(level: Level): string {
  return level === 'private'
    ? t('Only the agent that registered it, and you.')
    : level === 'selected'
      ? t('The agents you pick.')
      : t('All your agents on this Hermes.')
}

export function categoryTitle(category: string): string {
  switch (category) {
    case 'documents':
      return t('Documents')
    case 'identity':
      return t('Identity documents')
    case 'health':
      return t('Health')
    case 'finance':
      return t('Finance')
    case 'access':
      return t('Accounts and access')
    case 'inventories':
      return t('Inventories')
    case 'knowledge':
      return t('Knowledge')
    case 'duties':
      return t('Duties')
    default:
      return category
  }
}

export function relationTitle(relation: Relation): string {
  return relation === 'maintains' ? t('Keeps it up to date') : relation === 'can_get' ? t('Can get it') : t('Has it')
}

/** The bots a Selected bots setting names, by the names they show. */
export function botNames(profiles: string[], bots: DirectoryBot[]): string {
  return profiles.map(p => bots.find(b => b.profile === p)?.name ?? p).join(', ')
}
