/**
 * Which plugin versions each dashboard's Hermes installs (Settings > Conduit plugin > Plugin updates), after the
 * phone's NotifierPluginNoticeChannel and NotifierPluginHostChannel: Stable versions only (the default) keeps a
 * Hermes, its own nightly update included, on the plugin version that came with this Conduit; Every new version
 * follows main. The plugin keeps the choice for its Hermes (0.340+), so another device's stands here too, until one
 * is made on this computer (issue 5289, Eric 2026-12-23).
 */
import { useEffect, useState } from 'react'
import { keptGateway, shownHostHttp } from '../gateway'
import { CHANNEL_PATH, isOlder, pluginChannel, type PluginChannel, type PluginStatus } from './plugin'
import { readStatus } from './pluginUpdate'
import { useKeptHosts } from './keptHosts'

/** The Conduit plugin's version on notifier main when a release was built (.github/workflows/release.yml); '' in any other build. */
declare const __PLUGIN_VERSION__: string

export type ChannelChoice = 'stable' | 'latest'

const KEY = 'conduit.plugin.channel'

/** The last choice made on this computer: `pick` numbers it, and `told` says which one each dashboard last heard. */
interface Kept {
  choice: ChannelChoice
  pick: number
  told: Record<string, number>
}

function read(): Kept {
  try {
    const kept = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<Kept> | null
    return {
      choice: kept?.choice === 'latest' ? 'latest' : 'stable',
      pick: typeof kept?.pick === 'number' ? kept.pick : 0,
      told: kept?.told && typeof kept.told === 'object' ? kept.told : {}
    }
  } catch {
    return { choice: 'stable', pick: 0, told: {} }
  }
}

function write(kept: Kept): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(kept))
  } catch {
    // The default next time.
  }
}

export const pickedChannel = (): ChannelChoice => read().choice

/** Keeps a choice made here, for every dashboard: each one hears it as it's next reached (`syncPluginChannel`). */
export function pickChannel(choice: ChannelChoice): void {
  write({ choice, pick: read().pick + 1, told: {} })
}

/** The choice Settings shows for a dashboard: its own where its plugin keeps one. */
export const shownChannel = (status: PluginStatus): ChannelChoice =>
  (status.state === 'reported' ? status.channel?.channel : null) ?? pickedChannel()

/**
 * The stable version: the plugin this Conduit was built with, or channels.yaml's `stable` when that's newer. Null on
 * a build that doesn't know its plugin (a development one), which holds nobody.
 */
export function stableVersion(raised: string | null, built: string | null = __PLUGIN_VERSION__ || null): string | null {
  if (!built) return null
  return raised && !isOlder(raised, built) ? raised : built
}

/** What to tell a dashboard that installs what `host` says, or null when it already does what it should. */
export function channelChange(host: PluginChannel, choice: ChannelChoice, untold: boolean, stable: string | null): { channel: ChannelChoice; version?: string } | null {
  if (choice === 'latest' && (host.channel === null || untold)) return host.channel === 'latest' ? null : { channel: 'latest' }
  if (!stable) return null
  if (host.channel === 'latest' && !untold) return null
  if (host.channel === 'stable' && !isOlder(host.version, stable)) return null
  return { channel: 'stable', version: stable }
}

type ChannelHttp = (method: 'GET' | 'POST', path: string, body?: unknown) => Promise<unknown>

/** Tells `host`'s plugin which versions to install when it should do something else. What it keeps after, or null when nothing changed. */
export async function syncPluginChannel(host: string, status: PluginStatus, http: ChannelHttp, stable: string | null): Promise<PluginChannel | null> {
  if (status.state !== 'reported' || !status.channel || status.managedBy !== null) return null
  const { choice, pick, told } = read()
  const untold = pick > 0 && told[host] !== pick
  const change = channelChange(status.channel, choice, untold, stable)
  // Picked something else meanwhile: that one is still to be told.
  const heard = () => {
    const now = read()
    if (untold && now.pick === pick) write({ ...now, told: { ...now.told, [host]: pick } })
  }
  if (!change) {
    // A build that names no stable version can't tell it Stable.
    if (choice === 'latest' || stable) heard()
    return null
  }
  try {
    const kept = pluginChannel(((await http('POST', CHANNEL_PATH, change)) as { update_channel?: unknown } | null)?.update_channel)
    if (kept) heard()
    return kept
  } catch {
    // Its next read asks again.
    return null
  }
}

const toldListeners = new Set<(host: string) => void>()

/** Hears which dashboard was told, so a page showing its status reads it again. */
export function onChannelTold(listener: (host: string) => void): () => void {
  toldListeners.add(listener)
  return () => {
    toldListeners.delete(listener)
  }
}

/** Reads `host`'s plugin and tells it which versions to install; `own` is the dashboard on screen. False when it couldn't be asked or told. */
export async function checkPluginChannel(host: string, own: string): Promise<boolean> {
  const http: ChannelHttp = host === own ? shownHostHttp(host) : keptGateway(host).http
  const status = await readStatus(http)
  if (status.state !== 'reported' || !status.channel) return status.state !== 'unknown'
  const release = await window.conduit.pluginRelease().catch(() => null)
  let taken = true
  const tell: ChannelHttp = (method, path, body) =>
    http(method, path, body).catch((error: unknown) => {
      taken = false
      throw error
    })
  if (await syncPluginChannel(host, status, tell, stableVersion(release?.stable ?? null))) for (const told of [...toldListeners]) told(host)
  return taken
}

/** The waits before a dashboard that couldn't be asked or told is tried again while it stays connected. */
export const RETRY_WAITS_MS = [30_000, 120_000, 600_000]

/** Runs `check` until it says it got through, or the waits run out. Returns what stops it. */
export function untilThrough(check: () => Promise<boolean>, waits: readonly number[] = RETRY_WAITS_MS): () => void {
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const run = async (tried: number) => {
    const through = await check().catch(() => false)
    if (stopped || through || tried >= waits.length) return
    timer = setTimeout(() => void run(tried + 1), waits[tried])
  }
  void run(0)
  return () => {
    stopped = true
    clearTimeout(timer)
  }
}

/** Every dashboard this window is connected to, told as it connects and after a choice made in any window. */
export function usePluginChannelSync(phase: string | undefined, url: string | null | undefined): void {
  const own = url ?? ''
  const live = useKeptHosts(own)
    .filter(h => h.state === 'live' && h.url !== own)
    .map(h => h.url)
    .join('\n')
  const [pick, setPick] = useState(() => read().pick)
  useEffect(() => {
    const follow = (event: StorageEvent) => {
      if (event.key === KEY) setPick(read().pick)
    }
    const here = () => setPick(read().pick)
    window.addEventListener('storage', follow)
    window.addEventListener(PICKED, here)
    return () => {
      window.removeEventListener('storage', follow)
      window.removeEventListener(PICKED, here)
    }
  }, [])
  useEffect(() => {
    if (phase === 'open' && own) return untilThrough(() => checkPluginChannel(own, own))
    return undefined
  }, [phase, own, pick])
  useEffect(() => {
    const stops = (live ? live.split('\n') : []).map(host => untilThrough(() => checkPluginChannel(host, own)))
    return () => stops.forEach(stop => stop())
  }, [live, own, pick])
}

const PICKED = 'conduit:plugin-channel-picked'
/** A choice made on this page: kept, and told to every dashboard this window is connected to. */
export function pickChannelHere(choice: ChannelChoice): void {
  pickChannel(choice)
  window.dispatchEvent(new Event(PICKED))
}
