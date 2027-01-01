/**
 * Settings > Skills & tools > Plugins, after the phone's (CapabilitiesStore's
 * plugins, AgentPluginRow, PluginCatalogEntry): the agent plugins Hermes has,
 * from `/api/dashboard/plugins/hub`, and its curated catalog, from
 * `/api/dashboard/plugins/catalog`. Each bot keeps its own plugins (its
 * profile's plugins folder and switches): installs, switches, updates and
 * removals go through the gateway's `plugins.manage` for the profile on
 * screen, since Hermes' dashboard routes act on the dashboard's own profile
 * only (Eric, 2026-12-12: installed on Furina, missing on Nahida).
 */
import { t } from '../../../shared/i18n'

export const HUB_PATH = '/api/dashboard/plugins/hub'
export const CATALOG_PATH = '/api/dashboard/plugins/catalog'
/**
 * The same catalog built once and kept by the Conduit plugin, with only the
 * fields this tab reads (notifier#1166): Hermes rebuilds its own on every read,
 * about 2.2 s on a host with a few catalog installs (2026-11-29).
 */
export const KEPT_CATALOG_PATH = '/api/plugins/conduit_push/plugin-catalog'

type Http = (method: 'GET', path: string, body: undefined, timeoutMs: number) => Promise<unknown>

/** The catalog from the plugin's kept copy, else, on a plugin without it or a Hermes it can't build on, Hermes' own route. */
export async function readCatalog(http: Http): Promise<unknown> {
  try {
    return await http('GET', KEPT_CATALOG_PATH, undefined, 30_000)
  } catch (e) {
    const code = (e as { code?: unknown })?.code
    if (code !== 404 && code !== 405 && code !== 501 && code !== 500) throw e
    return http('GET', CATALOG_PATH, undefined, 30_000)
  }
}

export interface InstalledPlugin {
  name: string
  version?: string
  description: string
  /** bundled, user, git, project or entrypoint. */
  source: string
  /** enabled, disabled or inactive. */
  status: string
  canRemove: boolean
  canUpdate: boolean
  /** The folder name Hermes' update and remove routes look it up by. */
  folder: string
  authCommand?: string
}

export type Tier = 'official' | 'verified' | 'community'

export interface CatalogPlugin {
  name: string
  title: string
  description: string
  tier: Tier
  installed: boolean
  updateAvailable: boolean
  maintainer: string
  category: string
  version: string
  repo?: string
  docs?: string
  image?: string
  screenshots: string[]
  tools: string[]
  hooks: string[]
  middleware: string[]
  requiresEnv: string[]
  knownIssues: string[]
}

type Row = Record<string, unknown>
const str = (v: unknown) => (typeof v === 'string' ? v : '')
const strings = (v: unknown) => (Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string' && !!s) : [])

/** Hermes Desktop's filter: bundled plugins stay out but the two a person turns on, and provider plumbing stays out. */
const LISTED_BUNDLED = new Set(['disk-cleanup', 'security-guidance'])
const HIDDEN_PREFIXES = ['dashboard_auth/', 'model-providers/', 'platforms/']

export function parseInstalled(response: unknown): InstalledPlugin[] {
  const list = ((response ?? {}) as Row).plugins
  if (!Array.isArray(list)) throw new Error('plugins')
  return list
    .flatMap((raw): InstalledPlugin[] => {
      const r = (raw ?? {}) as Row
      const name = str(r.name)
      if (!name) return []
      const source = str(r.source)
      if (HIDDEN_PREFIXES.some(p => name.startsWith(p)) || (source === 'bundled' && !LISTED_BUNDLED.has(name))) return []
      const canRemove = r.can_remove === true
      const path = str(r.path)
      return [
        {
          name,
          version: str(r.version) || undefined,
          description: str(r.description),
          source,
          status: str(r.runtime_status) || 'inactive',
          canRemove,
          canUpdate: canRemove || r.can_update_git === true,
          // A Windows host's path has backslashes.
          folder: path.split(/[\\/]/).filter(Boolean).pop() ?? name,
          authCommand: r.auth_required === true ? str(r.auth_command) || undefined : undefined
        }
      ]
    })
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
}

function web(text: string): string | undefined {
  try {
    const url = new URL(text.trim())
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : undefined
  } catch {
    return undefined
  }
}

/** A picture on GitHub's hosts over https, as Hermes' catalog check allows; else none. */
export function catalogImage(text: string): string | undefined {
  try {
    const url = new URL(text.trim())
    const host = url.hostname.toLowerCase()
    if (url.protocol !== 'https:') return undefined
    return host === 'raw.githubusercontent.com' || host === 'github.com' || host.endsWith('.githubusercontent.com') ? url.toString() : undefined
  } catch {
    return undefined
  }
}

export const tierOf = (tier: unknown): Tier => (tier === 'official' || tier === 'bundled' ? 'official' : tier === 'verified' ? 'verified' : 'community')

/**
 * The catalog with only what parseCatalog reads, for keeping: Hermes' answer
 * is about 10 MB, 40% of it capability summaries the tab never shows (2026-11-29).
 */
/** What parseCatalog reads of an entry and of its capabilities: catalogToKeep keeps these and no more. */
export const CATALOG_ENTRY_KEYS = ['name', 'title', 'description', 'tier', 'installed', 'update_available', 'maintainer', 'category', 'version', 'repo', 'docs_url', 'image', 'screenshots', 'known_issues'] as const
export const CATALOG_CAPABILITY_KEYS = ['provides_tools', 'provides_hooks', 'provides_middleware', 'requires_env'] as const

export function catalogToKeep(response: unknown): { entries: Row[] } {
  const list = ((response ?? {}) as Row).entries
  if (!Array.isArray(list)) throw new Error('catalog')
  const keys = CATALOG_ENTRY_KEYS
  const capabilityKeys = CATALOG_CAPABILITY_KEYS
  return {
    entries: list.map(raw => {
      const r = (raw ?? {}) as Row
      const kept: Row = {}
      for (const key of keys) if (r[key] !== undefined && r[key] !== null) kept[key] = r[key]
      const caps = (r.capabilities ?? {}) as Row
      const keptCaps: Row = {}
      for (const key of capabilityKeys) if (Array.isArray(caps[key]) && (caps[key] as unknown[]).length) keptCaps[key] = caps[key]
      if (Object.keys(keptCaps).length) kept.capabilities = keptCaps
      return kept
    })
  }
}

export function parseCatalog(response: unknown): CatalogPlugin[] {
  const list = ((response ?? {}) as Row).entries
  if (!Array.isArray(list)) throw new Error('catalog')
  return list.flatMap((raw): CatalogPlugin[] => {
    const r = (raw ?? {}) as Row
    const name = str(r.name)
    if (!name) return []
    const caps = (r.capabilities ?? {}) as Row
    return [
      {
        name,
        title: str(r.title).trim() || name,
        description: str(r.description),
        tier: tierOf(r.tier),
        installed: r.installed === true,
        updateAvailable: r.update_available === true,
        maintainer: str(r.maintainer),
        category: str(r.category),
        version: str(r.version),
        repo: web(str(r.repo)),
        docs: web(str(r.docs_url)),
        image: catalogImage(str(r.image)),
        screenshots: strings(r.screenshots).flatMap(s => catalogImage(s) ?? []),
        tools: strings(caps.provides_tools),
        hooks: strings(caps.provides_hooks),
        middleware: strings(caps.provides_middleware),
        requiresEnv: strings(caps.requires_env),
        knownIssues: strings(r.known_issues)
      }
    ]
  })
}

const has = (query: string, ...values: string[]) => {
  const q = query.trim().toLowerCase()
  return !q || values.some(v => v.toLowerCase().includes(q))
}

export const filterInstalled = (plugins: InstalledPlugin[], query: string) => plugins.filter(p => has(query, p.name, p.description))

const RANK: Record<Tier, number> = { official: 0, verified: 1, community: 2 }

const byTrust = (a: CatalogPlugin, b: CatalogPlugin) => RANK[a.tier] - RANK[b.tier] || a.title.localeCompare(b.title, undefined, { sensitivity: 'base' })

/**
 * What the profile on screen has from the catalog. Hermes' catalog marks what the dashboard's own
 * profile has, so for each bot it's read from its own plugins: `plugins.manage list`'s rows name the
 * catalog entry each came from (`catalog_name`, from its install record) and whether that entry has
 * moved on (`update_available`); a plugin without a record counts by its name and folder, as Hermes
 * matches. Before that list answers, the catalog's marks stand in on the default profile only.
 */
export interface ProfileCatalog {
  /** Catalog names this profile has installed. */
  have: Set<string> | null
  /** Catalog names whose pin moved past this profile's install. */
  updates: Set<string> | null
  /** An installed plugin's catalog name, by its name or folder. */
  source: Map<string, string>
}

export function profileCatalog(installed: InstalledPlugin[] | null, manage: unknown, profile: string): ProfileCatalog {
  const rows = ((manage ?? {}) as Row).plugins
  const list = Array.isArray(rows) ? rows.filter((r): r is Row => !!r && typeof r === 'object') : null
  const source = new Map<string, string>()
  if (!list) {
    if (profile === 'default') return { have: null, updates: null, source }
    return { have: new Set((installed ?? []).flatMap(p => [p.name, p.folder])), updates: new Set(), source }
  }
  const have = new Set<string>()
  const updates = new Set<string>()
  for (const r of list) {
    const catalogName = str(r.catalog_name)
    const folder = str(r.install_dir).split(/[\\/]/).filter(Boolean).pop() ?? ''
    const names = [str(r.name), str(r.key), folder].filter(Boolean)
    for (const n of names) have.add(n)
    if (!catalogName) continue
    have.add(catalogName)
    if (r.update_available === true) updates.add(catalogName)
    for (const n of names) source.set(n, catalogName)
  }
  for (const p of installed ?? []) have.add(p.name).add(p.folder)
  return { have, updates, source }
}

const installedIn = (entry: CatalogPlugin, mine?: ProfileCatalog) => (mine?.have ? mine.have.has(entry.name) : entry.installed)

/** Not installed on this profile yet, official first, then verified, then A-Z. */
export const filterCatalog = (catalog: CatalogPlugin[], query: string, mine?: ProfileCatalog) =>
  catalog.filter(p => !installedIn(p, mine) && has(query, p.title, p.name, p.description)).sort(byTrust)

/** The catalog entry an installed plugin came from: its install record's name, else its name or folder. */
export function sourceEntry(plugin: InstalledPlugin, catalog: CatalogPlugin[], mine?: ProfileCatalog) {
  const recorded = mine?.source.get(plugin.name) ?? mine?.source.get(plugin.folder)
  if (recorded) return catalog.find(e => e.name === recorded)
  return catalog.find(e => (mine?.have ? true : e.installed) && (e.name === plugin.name || e.name === plugin.folder))
}

/** Whether this profile's copy of a catalog plugin is behind the catalog. */
export const updateAvailable = (entry: CatalogPlugin, mine?: ProfileCatalog) => (mine?.updates ? mine.updates.has(entry.name) : entry.updateAvailable)

/**
 * Desktop's curated picks (catalog-curation.json, as the phone's
 * CapabilityPluginFilter.curatedFeatured has them), then official plugins with a picture: the
 * shelf the catalog opens on, so the tab never draws its three thousand entries at once.
 */
export const CURATED_FEATURED = ['claude-subscription-directsdk', 'hermes-memory-wiki', 'blender', 'touchdesigner', 'hermes-telegram-business']
export const SHELF_SIZE = 8
/** Browse All and a search draw this many at a time, with Show More for the next. */
export const CATALOG_PAGE = 40

export function featured(available: CatalogPlugin[], limit = SHELF_SIZE): CatalogPlugin[] {
  const picks = CURATED_FEATURED.flatMap(name => available.find(e => e.name === name) ?? [])
  for (const entry of available) {
    if (picks.length >= limit) break
    if (entry.tier === 'official' && entry.image && !picks.includes(entry)) picks.push(entry)
  }
  // A small catalog fills the shelf in trust order.
  for (const entry of available) {
    if (picks.length >= limit) break
    if (!picks.includes(entry)) picks.push(entry)
  }
  return picks.slice(0, limit)
}

/** The tiers present, in trust order, and the categories, A-Z: Browse All's two filters. */
export const catalogTiers = (catalog: CatalogPlugin[]) => (['official', 'verified', 'community'] as Tier[]).filter(t => catalog.some(e => e.tier === t))
export const catalogCategories = (catalog: CatalogPlugin[]) =>
  [...new Set(catalog.map(e => e.category).filter(Boolean))].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))

/** Browse All's list: a tier and a category narrow it. */
export const browseCatalog = (available: CatalogPlugin[], tier: Tier | '', category: string) =>
  available.filter(e => (!tier || e.tier === tier) && (!category || e.category === category))

export type ManageRpc = (method: string, params: Record<string, unknown>) => Promise<unknown>

/** One of the gateway's plugin actions, for the profile on screen (its own plugins folder and switches). */
export const managePlugins = (rpc: ManageRpc, profile: string, action: 'install' | 'toggle' | 'update' | 'remove' | 'check', params: Record<string, unknown>) =>
  rpc('plugins.manage', { ...params, action, profile })

export const installParams = (entry: CatalogPlugin) => ({ catalog_name: entry.name, enable: true })

/**
 * The dashboard keeps its plugin list for 5 s (`_PLUGINS_HUB_CACHE_TTL_SECONDS`) and only its own
 * routes clear it, so after a `plugins.manage` change the list is read again once that has passed.
 */
export const HUB_CACHE_MS = 5_500

export interface InstallOutcome {
  name: string
  missingEnv: string[]
  restart: boolean
}

export function parseInstall(response: unknown, entry: CatalogPlugin): InstallOutcome {
  const r = (response ?? {}) as Row
  const missing = Array.isArray(r.missing_env) ? r.missing_env.flatMap(v => (typeof v === 'string' ? v : str((v as Row | null)?.name)) || []) : []
  return { name: str(r.plugin_name) || entry.title, missingEnv: missing, restart: r.restart_required === true }
}

export type UpdateOutcome = { kind: 'consent'; lines: string[] } | { kind: 'upToDate' } | { kind: 'updated'; restart: boolean }

/** Throws Hermes' reason for a refusal it answers with, such as an update its security scan blocked: nothing changed. */
export function parseUpdate(response: unknown): UpdateOutcome {
  const r = (response ?? {}) as Row
  if (r.consent_required === true) {
    const lines = strings(r.delta_lines)
    return { kind: 'consent', lines: lines.length ? lines : strings([r.error]) }
  }
  if (r.ok === false) throw new Error(str(r.error) || t("Hermes didn't make the change."))
  if (r.unchanged === true) return { kind: 'upToDate' }
  return { kind: 'updated', restart: r.restart_required !== false }
}
