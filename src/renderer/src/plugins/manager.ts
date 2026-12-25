/**
 * Hermes Desktop plugins in Conduit: found on the dashboard on screen, each
 * one off until the user turns it on here, then run in this window as Hermes
 * Desktop runs it.
 *
 * They are listed and read through the Conduit plugin
 * (`/api/plugins/conduit_push/desktop-plugins`, plugin 0.247+), which answers
 * on every kind of host. Without it, Hermes' own routes are tried
 * (`/api/desktop-plugins/*`, its Webapp only, Hermes after 1.0.0).
 *
 * A plugin that is on has this window's access, as it has Hermes Desktop's:
 * that is why none loads by default, whatever its own `defaultEnabled` says.
 * The one thing checked is what it imports (imports.ts).
 */
import { atom } from 'nanostores'
import * as React from 'react'
import * as jsxDevRuntime from 'react/jsx-dev-runtime'
import * as jsxRuntime from 'react/jsx-runtime'
import { GatewayError, shownHostHttp } from '../gateway'
import { namedImports, rewriteImports } from './imports'
import { $contributions } from './contributions'
import { createPluginContext } from './registry'
import * as sdk from './sdk'
import { $pluginSettingsRequest } from './settingsPages'

export { $plugins, type PluginRecord } from './pluginList'
import { $plugins, type PluginRecord } from './pluginList'
/** Whether the dashboard on screen serves desktop plugins at all: null until asked. */
export const $pluginsServed = atom<boolean | null>(null)

/** The shared store of turned-on plugins; a window writes it and every other window hears `storage`. */
export const PLUGINS_ENABLED_KEY = 'conduit.hermesPlugins.v1'
const ENABLED_KEY = PLUGINS_ENABLED_KEY
const IMPORT_TIMEOUT_MS = 10_000
const SOURCE_MAX_BYTES = 16 * 1024 * 1024

const keyOf = (host: string, folder: string) => `${host}\n${folder}`

function readEnabled(): Record<string, true> {
  try {
    const kept = JSON.parse(localStorage.getItem(ENABLED_KEY) ?? '{}') as unknown
    return kept && typeof kept === 'object' && !Array.isArray(kept) ? (kept as Record<string, true>) : {}
  } catch {
    return {}
  }
}

function writeEnabled(host: string, folder: string, on: boolean): void {
  const kept = readEnabled()
  if (on) kept[keyOf(host, folder)] = true
  else delete kept[keyOf(host, folder)]
  try {
    localStorage.setItem(ENABLED_KEY, JSON.stringify(kept))
  } catch {
    // Kept for this run only.
  }
}

function patch(host: string, folder: string, change: Partial<PluginRecord>): void {
  $plugins.set($plugins.get().map(each => (each.host === host && each.folder === folder ? { ...each, ...change } : each)))
}

// --- modules ---------------------------------------------------------------------

const NAMESPACES = '__CONDUIT_PLUGIN_NAMESPACES__'
let shimCount = 0

/**
 * An ESM module at a blob address that re-exports `namespace`'s members by name, as Hermes Desktop's shims do.
 * `release` takes the slot and the address away again once the module that reads them is instantiated.
 */
function shimUrl(namespace: Record<string, unknown>): { url: string; release: () => void } {
  const store = ((globalThis as Record<string, unknown>)[NAMESPACES] ??= {}) as Record<string, unknown>
  const slot = `n${++shimCount}`
  store[slot] = namespace
  const names = Object.keys(namespace).filter(name => name !== 'default' && /^[A-Za-z_$][\w$]*$/.test(name))
  const source =
    `const m = globalThis.${NAMESPACES}.${slot};\n` +
    `export default m.default ?? m;\n` +
    (names.length ? `export const { ${names.join(', ')} } = m;\n` : '')
  const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }))
  return {
    url,
    release: () => {
      delete store[slot]
      URL.revokeObjectURL(url)
    }
  }
}

let reactShims: Record<string, string> | null = null

/** `load`, run once and kept, except a run that failed: the next call tries again. */
export function keptUnlessFailed<T>(load: () => Promise<T>): () => Promise<T> {
  let kept: Promise<T> | null = null
  return () =>
    (kept ??= load().catch(error => {
      kept = null
      throw error
    }))
}

/** Hermes Desktop's own controls (plugins/controls.ts), fetched with the first plugin and kept. */
export const loadControls = keptUnlessFailed<Record<string, unknown>>(() => import('./controls').then(module => ({ ...module })))

/**
 * The kit a plugin gets: Conduit's, Hermes Desktop's own controls over it
 * (`more`), and a stand-in for each name it imports that neither has.
 */
export function kitFor(source: string, more: Record<string, unknown> = {}): { kit: Record<string, unknown>; missing: string[] } {
  const kit: Record<string, unknown> = { ...sdk, ...more }
  const missing = namedImports(source, '@hermes/plugin-sdk').filter(name => !(name in kit))
  for (const name of missing) kit[name] = sdk.stubFor(name)
  return { kit, missing }
}

async function importPlugin(source: string): Promise<{ plugin: unknown; missing: string[]; release: () => void }> {
  // React's three shims are made once and kept with the window: every plugin imports their addresses, and a
  // module this window already holds is not evaluated again, so their slots stay bounded (three, not one per load).
  reactShims ??= {
    react: shimUrl(React as unknown as Record<string, unknown>).url,
    'react/jsx-runtime': shimUrl(jsxRuntime as unknown as Record<string, unknown>).url,
    'react/jsx-dev-runtime': shimUrl(jsxDevRuntime as unknown as Record<string, unknown>).url
  }
  const { kit, missing } = kitFor(source, await loadControls())
  const kitShim = shimUrl(kit)
  const url = URL.createObjectURL(new Blob([rewriteImports(source, { ...reactShims, '@hermes/plugin-sdk': kitShim.url })], { type: 'text/javascript' }))
  // The kit's address and slot stay for as long as the plugin may import them again (a lazy `import('@hermes/plugin-sdk')`
  // is rewritten to it too), so the release belongs to the plugin's unload, not to this call.
  const release = () => {
    URL.revokeObjectURL(url)
    kitShim.release()
  }
  let timer = 0
  try {
    const module = (await Promise.race([
      import(/* @vite-ignore */ url),
      new Promise<never>((_, reject) => {
        timer = window.setTimeout(() => reject(new Error('import timed out')), IMPORT_TIMEOUT_MS)
      })
    ])) as { default?: unknown }
    return { plugin: module.default, missing, release }
  } catch (error) {
    release()
    throw error
  } finally {
    window.clearTimeout(timer)
  }
}

// --- loading ---------------------------------------------------------------------

const loaded = new Map<string, () => void>()
/** Each running plugin's shim address and slot, given back when it unloads. */
const shims = new Map<string, () => void>()
/** The newest load of each plugin: an older one still on its way gives up, so two never register (and only one could be disposed). */
const loadCount = new Map<string, number>()

function unload(host: string, folder: string): void {
  const key = keyOf(host, folder)
  loadCount.set(key, (loadCount.get(key) ?? 0) + 1)
  const dispose = loaded.get(key)
  loaded.delete(key)
  dispose?.()
  shims.get(key)?.()
  shims.delete(key)
  if (dispose && !loaded.size) void import('./tailwind').then(styles => loaded.size || styles.stopPluginStyles())
}

interface ReadAnswer {
  text?: string
  truncated?: boolean
}

const CONDUIT_ROUTE = '/api/plugins/conduit_push/desktop-plugins'
const HERMES_ROUTE = '/api/desktop-plugins'

async function readSource(record: PluginRecord): Promise<string> {
  const path =
    record.file.via === 'conduit'
      ? `${CONDUIT_ROUTE}/source?${new URLSearchParams({ name: record.folder })}`
      : `${HERMES_ROUTE}/read?${new URLSearchParams({ path: record.file.path })}`
  const answer = await shownHostHttp(record.host)<ReadAnswer>('GET', path)
  if (typeof answer.text !== 'string' || answer.truncated) throw new Error('The plugin’s file could not be read whole')
  if (answer.text.length > SOURCE_MAX_BYTES) throw new Error('The plugin’s file is larger than 16 MB')
  return answer.text
}

async function load(record: PluginRecord): Promise<void> {
  const { host, folder } = record
  const key = keyOf(host, folder)
  unload(host, folder)
  const mine = loadCount.get(key)
  const current = () => loadCount.get(key) === mine && $plugins.get().some(each => each.host === host && each.folder === folder && each.enabled)
  patch(host, folder, { state: 'loading', error: undefined })
  let release: (() => void) | null = null
  try {
    const imported = await importPlugin(await readSource(record))
    release = imported.release
    const { plugin, missing } = imported
    const shape = plugin as { id?: unknown; name?: unknown; register?: unknown } | null
    if (!shape || typeof shape.id !== 'string' || typeof shape.register !== 'function') {
      throw new Error('The file’s default export is not a plugin ({ id, register })')
    }
    // Turned off, loaded again, or its dashboard left, while it was read.
    if (!current()) return
    const taken = $plugins.get().find(each => each.state === 'on' && each.id === shape.id && !(each.host === host && each.folder === folder))
    if (taken) throw new Error(`Another plugin that is on already has the id "${shape.id}"`)
    const { ctx, dispose } = createPluginContext({ id: shape.id, name: typeof shape.name === 'string' ? shape.name : undefined, host })
    loaded.set(key, dispose)
    try {
      ;(shape.register as (ctx: unknown) => void)(ctx)
    } catch (error) {
      loaded.delete(key)
      dispose()
      throw error
    }
    shims.set(key, release)
    release = null
    const notShown = [...new Set($contributions.get().filter(each => each.pluginId === shape.id && !sdk.DRAWN_AREAS.has(each.area)).map(each => each.area))]
    patch(host, folder, { state: 'on', id: shape.id, name: typeof shape.name === 'string' ? shape.name : shape.id, missing, notShown })
    void import('./tailwind').then(styles => styles.startPluginStyles())
  } catch (error) {
    if (loadCount.get(key) !== mine) return
    console.error(`[plugin ${folder}] failed to load`, error)
    patch(host, folder, { state: 'failed', error: error instanceof Error ? error.message : String(error) })
  } finally {
    // A load that ends without registering its plugin (superseded, refused, or failed) gives its shim back here.
    release?.()
  }
}

interface Found {
  folder: string
  file: PluginRecord['file']
  packageName?: string
}

/** A route this host doesn't have (an older plugin, a Hermes without the routes), as opposed to one that failed this once. */
const notServed = (error: unknown) => error instanceof GatewayError && (error.code === 404 || error.code === 405 || error.code === 501)

async function listThroughConduit(host: string): Promise<Found[]> {
  const answer = await shownHostHttp(host)<{ plugins?: { name?: unknown; package?: unknown }[] }>('GET', CONDUIT_ROUTE)
  return (answer.plugins ?? []).flatMap(each =>
    typeof each.name === 'string' && each.name ? [{ folder: each.name, file: { via: 'conduit' as const }, packageName: typeof each.package === 'string' ? each.package : undefined }] : []
  )
}

interface ListAnswer {
  entries?: { name?: string; path?: string; isDirectory?: boolean }[]
}

async function listThroughHermes(host: string): Promise<Found[]> {
  const http = shownHostHttp(host)
  const { root } = await http<{ root: string }>('GET', `${HERMES_ROUTE}/root`)
  const list = await http<ListAnswer>('GET', `${HERMES_ROUTE}/list?${new URLSearchParams({ path: root })}`)
  const separator = root.includes('\\') && !root.includes('/') ? '\\' : '/'
  const found: Found[] = []
  for (const entry of list.entries ?? []) {
    // The Conduit plugin's own half draws boards in Hermes Desktop; Conduit draws them itself.
    if (!entry.isDirectory || !entry.name || !entry.path || entry.name.startsWith('.') || entry.name === 'conduit_push') continue
    const inside = await http<ListAnswer>('GET', `${HERMES_ROUTE}/list?${new URLSearchParams({ path: entry.path })}`)
    if (!inside.entries?.some(file => file.name === 'plugin.js' && !file.isDirectory)) continue
    found.push({
      folder: entry.name,
      file: { via: 'hermes', path: `${entry.path}${separator}plugin.js` },
      packageName: inside.entries.some(file => file.name === '.hermes-package.json') ? entry.name : undefined
    })
  }
  return found
}

let refreshCount = 0

/**
 * Reads the dashboard's desktop plugins and loads the ones turned on.
 * Everything from another dashboard is unloaded first. A read that fails
 * (a timeout, a drop) leaves what is running as it is: only a host that
 * has neither route counts as serving none.
 * `fresh` starts a new read even while one for this dashboard is still out:
 * after the shared enabled store changed, a read that already sampled the old
 * set must not answer this ask.
 */
export function refreshPlugins(host: string, fresh = false): Promise<void> {
  // A read of this dashboard that is still out answers this ask too: a second
  // one would only replace it, and a slow host would never be heard.
  if (!fresh && reading?.host === host) return reading.read
  const read = readPlugins(host).finally(() => {
    if (reading?.read === read) reading = null
  })
  reading = { host, read }
  return read
}

let reading: { host: string; read: Promise<void> } | null = null
/** The dashboard `$pluginsServed` answers for: a read of another dashboard starts from "not read yet". */
let servedHost: string | null = null

async function readPlugins(host: string): Promise<void> {
  const mine = ++refreshCount
  // Another dashboard's answer (or a dashboard named nothing, after a sign-out) says nothing about this one.
  if (servedHost !== host) {
    servedHost = host
    $pluginsServed.set(null)
  }
  for (const each of $plugins.get()) if (each.host !== host) unload(each.host, each.folder)
  if ($plugins.get().some(each => each.host !== host)) {
    $plugins.set($plugins.get().filter(each => each.host === host))
  }
  if (!host) return
  let listed: Found[]
  try {
    listed = await listThroughConduit(host).catch(error => {
      if (!notServed(error)) throw error
      return listThroughHermes(host)
    })
  } catch (error) {
    if (mine !== refreshCount) return
    if (notServed(error)) {
      for (const each of $plugins.get()) unload(each.host, each.folder)
      $plugins.set([])
      $pluginsServed.set(false)
    }
    return
  }
  if (mine !== refreshCount) return
  const enabled = readEnabled()
  const before = $plugins.get()
  const found: PluginRecord[] = listed.map(each => {
    const kept = before.find(old => old.host === host && old.folder === each.folder)
    return { ...(kept ?? { missing: [], notShown: [], state: 'off' as const }), host, ...each, enabled: enabled[keyOf(host, each.folder)] === true }
  })
  for (const each of before) if (!found.some(now => now.folder === each.folder)) unload(each.host, each.folder)
  // Turned off in another window (its shared store read again): unload the copy running here, as a local off does.
  for (const each of found) {
    const kept = before.find(old => old.host === each.host && old.folder === each.folder)
    if (kept?.enabled && !each.enabled) {
      unload(each.host, each.folder)
      each.state = 'off'
      each.error = undefined
      each.missing = []
      each.notShown = []
    }
  }
  $plugins.set(found)
  $pluginsServed.set(true)
  // One already on, or on its way, is left alone: a second refresh never loads it twice.
  await Promise.all(found.filter(each => each.enabled && (each.state === 'off' || each.state === 'failed')).map(load))
}

export async function setPluginEnabled(host: string, folder: string, on: boolean): Promise<void> {
  writeEnabled(host, folder, on)
  const record = $plugins.get().find(each => each.host === host && each.folder === folder)
  if (!record) return
  if (!on) {
    unload(host, folder)
    patch(host, folder, { enabled: false, state: 'off', error: undefined, missing: [], notShown: [] })
    return
  }
  patch(host, folder, { enabled: true })
  await load({ ...record, enabled: true })
}

/** Unloads everything: the window signed out or its dashboard changed. */
export function unloadAllPlugins(): void {
  // A list read still out must not bring them back. Forget it, so the next
  // refresh on this dashboard (a re-keyed chat pane, a remounted page) starts
  // a fresh read instead of joining the one this unload already doomed.
  refreshCount++
  reading = null
  for (const each of $plugins.get()) unload(each.host, each.folder)
  $plugins.set([])
  $pluginsServed.set(null)
  servedHost = null
  // An ask for a plugin's settings page that nothing answered was for this dashboard's plugins.
  $pluginSettingsRequest.set(null)
}
