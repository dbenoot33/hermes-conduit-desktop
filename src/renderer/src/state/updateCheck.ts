/**
 * Settings > Skills & tools > Check for Updates, after the phone's
 * (PluginUpdateCheck, CapabilityUpdateSheet): the hub skills and the plugins
 * with a newer version, asked for together. Hermes updates its hub skills in
 * one run (`/api/skills/hub/update`), so they are one group; plugins are
 * picked one by one (`plugins.manage` `check`, then `update` for each).
 */
import { t } from '../../../shared/i18n'
import { GatewayError } from '../gateway'

export const HUB_UPDATES_PATH = '/api/skills/hub/updates'
export const HUB_UPDATE_PATH = '/api/skills/hub/update'
/** The fixed action name Hermes' update route spawns. */
export const HUB_UPDATE_ACTION = 'skills-update'

type Row = Record<string, unknown>
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
const rows = (v: unknown): Row[] => (Array.isArray(v) ? v.filter((r): r is Row => !!r && typeof r === 'object') : [])
/** Git's errors run over several lines; the first says what happened. */
const firstLine = (v: unknown) =>
  str(v)
    .split('\n')
    .map(line => line.trim())
    .find(Boolean) ?? ''

export interface HubUpdates {
  /** What Update All Hub Skills updates. */
  names: string[]
  /** From a catalog a plugin brings: Hermes' run leaves these out and asks for a review of its own. */
  review: string[]
  /** Catalogs the check couldn't ask, each with Hermes' reason. */
  problems: string[]
}

export function parseHubUpdates(raw: unknown): HubUpdates {
  const answer = (raw ?? {}) as Row
  if (!Array.isArray(answer.updates)) throw new Error(t('Hermes gave an answer CollaborativeIA didn’t expect. Update Hermes and try again.'))
  const updates = rows(answer.updates).flatMap(r => (str(r.name) ? [{ name: str(r.name), review: /^plugin\..*:/.test(str(r.identifier)) }] : []))
  return {
    names: updates.filter(u => !u.review).map(u => u.name),
    review: updates.filter(u => u.review).map(u => u.name),
    problems: rows(answer.provider_errors).flatMap(r => str(r.message) || str(r.code) || str(r.source) || [])
  }
}

export interface PluginUpdate {
  /** Its folder: what Hermes checks and updates a plugin by. */
  folder: string
  name: string
}

export interface PluginUpdates {
  updates: PluginUpdate[]
  /** The ones Hermes couldn't check, with its reason. */
  problems: { folder: string; name: string; reason: string }[]
}

/** Conduit's own plugin, under its manifest name or the folder it was cloned into: it keeps its own page and check. */
const CONDUIT_PLUGIN = new Set(['conduit_push', 'hermes-conduit-notifier'])

/** A check row is named by the plugin's folder, while Hermes lists the plugin under its manifest's name. */
export function parsePluginUpdates(raw: unknown): PluginUpdates {
  const answer = (raw ?? {}) as Row
  if (!Array.isArray(answer.check_results)) throw new Error(t('Hermes gave an answer CollaborativeIA didn’t expect. Update Hermes and try again.'))
  const names = new Map<string, string>()
  for (const r of rows(answer.plugins)) {
    // A Windows host's path has backslashes.
    const folder = str(r.install_dir).split(/[\\/]/).filter(Boolean).pop()
    if (folder && str(r.name)) names.set(folder, str(r.name))
  }
  const found: PluginUpdates = { updates: [], problems: [] }
  for (const r of rows(answer.check_results)) {
    const folder = str(r.name)
    const name = names.get(folder) ?? folder
    if (!folder || CONDUIT_PLUGIN.has(folder) || CONDUIT_PLUGIN.has(name)) continue
    const fixing = firstLine(r.needs_fixing)
    if (r.update_available === true && !fixing) found.updates.push({ folder, name })
    // One made or cloned by hand has no source to ask: nothing failed.
    else if (fixing || (typeof r.update_available !== 'boolean' && r.class !== 'manual' && r.class !== 'self-cloned'))
      found.problems.push({ folder, name, reason: fixing || firstLine(r.reason) || t('Unknown') })
  }
  return found
}

/** JSON-RPC's unknown method, and `plugins.manage`'s unknown action: a Hermes that predates the check. */
export const lacksPluginCheck = (e: unknown) => e instanceof GatewayError && (e.code === 4017 || e.code === -32601)
export const lacksHubCheck = (e: unknown) => e instanceof GatewayError && (e.code === 404 || e.code === 405)

/** How one plugin's update went. Each keeps its own, so one that fails or asks for more hides nothing about the others. */
export type PluginRun = { kind: 'running' | 'updated' | 'upToDate' } | { kind: 'approval'; lines: string[] } | { kind: 'failed'; reason: string }

/** Whether Update Selected can run it (again). */
export const canRun = (run: PluginRun | undefined) => !run || run.kind === 'failed'
