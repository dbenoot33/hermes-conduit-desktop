/**
 * Check for Updates' state for the bot and dashboard on screen (state/updateCheck.ts).
 * It belongs to the Skills & tools page, so closing the sheet keeps its updates going;
 * another bot or dashboard drops it, and nothing more is sent.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { t } from '../../../shared/i18n'
import { pinnedHttp, pinnedRpc } from '../gateway'
import { scoped } from './capabilities'
import { restartMark } from './hostActions'
import { managePlugins, parseUpdate } from './plugins'
import { waitForAction } from './skillHub'
import {
  HUB_UPDATE_ACTION,
  HUB_UPDATE_PATH,
  HUB_UPDATES_PATH,
  lacksHubCheck,
  lacksPluginCheck,
  parseHubUpdates,
  parsePluginUpdates,
  type HubUpdates,
  type PluginRun,
  type PluginUpdate,
  type PluginUpdates
} from './updateCheck'

export type Checked<T> = { kind: 'idle' | 'checking' } | { kind: 'failed'; reason: string } | { kind: 'found'; found: T }

interface State {
  hub: Checked<HubUpdates>
  hubUpdating: boolean
  /** Why Update All Hub Skills failed. */
  hubProblem: string | null
  /** The run ended well and the hub was asked again: what that check still lists, the update left as it was. */
  hubFinished: boolean
  plugins: Checked<PluginUpdates>
  runs: Record<string, PluginRun>
  /** One plugin update at a time: a batch, or one whose lines were accepted, is on its way. */
  pluginsUpdating: boolean
  /** When an update that waits for the gateway's restart last landed (`restartMark`). */
  restart: number | null
}

const EMPTY: State = {
  hub: { kind: 'idle' },
  hubUpdating: false,
  hubProblem: null,
  hubFinished: false,
  plugins: { kind: 'idle' },
  runs: {},
  pluginsUpdating: false,
  restart: null
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

export type UpdateCheck = ReturnType<typeof useUpdateCheck>

export function useUpdateCheck({ profile, host, onSkills, onPlugins }: { profile: string; host?: string; onSkills: () => void; onPlugins: () => void }) {
  const [state, setState] = useState<State>(EMPTY)
  // The state as of now, for what's asked between two renders.
  const now = useRef(state)
  const generation = useRef(0)
  const changed = useRef({ onSkills, onPlugins })
  changed.current = { onSkills, onPlugins }

  const put = useCallback((mine: number, patch: Partial<State> | ((state: State) => Partial<State>)) => {
    if (generation.current !== mine) return
    now.current = { ...now.current, ...(typeof patch === 'function' ? patch(now.current) : patch) }
    setState(now.current)
  }, [])

  useEffect(() => {
    now.current = EMPTY
    setState(EMPTY)
    return () => {
      generation.current++
    }
  }, [profile, host])

  const checkHub = useCallback(
    async (mine: number) => {
      put(mine, { hub: { kind: 'checking' }, hubFinished: false })
      try {
        const found = parseHubUpdates(await pinnedHttp(host)('GET', scoped(HUB_UPDATES_PATH, profile), undefined, 120_000))
        put(mine, { hub: { kind: 'found', found } })
      } catch (e) {
        put(mine, { hub: { kind: 'failed', reason: lacksHubCheck(e) ? t('Update Hermes to check hub skills for updates.') : message(e) } })
      }
    },
    [profile, host, put]
  )

  const checkPlugins = useCallback(
    async (mine: number) => {
      put(mine, { plugins: { kind: 'checking' }, runs: {} })
      try {
        const found = parsePluginUpdates(await managePlugins(pinnedRpc(host), profile, 'check', {}))
        put(mine, { plugins: { kind: 'found', found } })
      } catch (e) {
        put(mine, { plugins: { kind: 'failed', reason: lacksPluginCheck(e) ? t('Update Hermes to check plugins for updates.') : message(e) } })
      }
    },
    [profile, host, put]
  )

  /**
   * Both halves, each showing its own answer as it comes. Trying again (`onlyUnanswered`), or asking
   * while something is still on its way, asks only a half with no good answer: the other keeps what
   * it says, how each plugin's update went and any approval it waits for.
   */
  const check = useCallback(async (onlyUnanswered = false) => {
    const mine = generation.current
    const { hub, hubUpdating, plugins, pluginsUpdating } = now.current
    const keeps = onlyUnanswered || hubUpdating || pluginsUpdating || hub.kind === 'checking' || plugins.kind === 'checking'
    const asked = (half: Checked<unknown>, answered: boolean) => half.kind !== 'checking' && !(keeps && answered)
    const asks: Promise<void>[] = []
    if (asked(hub, hub.kind === 'found' && !hub.found.problems.length) && !hubUpdating) {
      put(mine, { hubProblem: null })
      asks.push(checkHub(mine))
    }
    if (asked(plugins, plugins.kind === 'found') && !pluginsUpdating) asks.push(checkPlugins(mine))
    await Promise.all(asks)
  }, [checkHub, checkPlugins, put])

  /**
   * Hermes updates its hub skills in one run, all of them. It ends well even when it leaves one
   * alone (the person's own edits to it), so the hub is asked again and what's left stays listed.
   */
  const updateHub = useCallback(async () => {
    const mine = generation.current
    if (now.current.hubUpdating) return
    put(mine, { hubUpdating: true, hubProblem: null })
    const http = pinnedHttp(host)
    let problem: string | null = null
    try {
      const started = (await http('POST', scoped(HUB_UPDATE_PATH, profile), profile === 'default' ? {} : { profile }, 45_000)) as { name?: unknown } | null
      const action = typeof started?.name === 'string' && started.name ? started.name : HUB_UPDATE_ACTION
      const outcome = await waitForAction(path => http('GET', path), action, { live: () => generation.current === mine })
      if (!outcome.ok) problem = outcome.reason || t("The update didn't finish.")
    } catch (e) {
      problem = message(e)
    }
    if (generation.current !== mine) return
    put(mine, { hubUpdating: false, hubProblem: problem })
    // Even a run that failed may have updated some of them.
    changed.current.onSkills()
    await checkHub(mine)
    put(mine, { hubFinished: problem === null })
  }, [profile, host, put, checkHub])

  const runOne = useCallback(
    async (mine: number, plugin: PluginUpdate, accept: boolean) => {
      const set = (run: PluginRun, more: Partial<State> = {}) => put(mine, s => ({ runs: { ...s.runs, [plugin.folder]: run }, ...more }))
      set({ kind: 'running' })
      try {
        const outcome = parseUpdate(await managePlugins(pinnedRpc(host), profile, 'update', { name: plugin.folder, ...(accept ? { accept_capabilities: true } : {}) }))
        if (outcome.kind === 'consent') set({ kind: 'approval', lines: outcome.lines })
        else if (outcome.kind === 'upToDate') set({ kind: 'upToDate' })
        else {
          set({ kind: 'updated' }, outcome.restart ? { restart: restartMark() } : {})
          if (generation.current === mine) changed.current.onPlugins()
        }
      } catch (e) {
        set({ kind: 'failed', reason: message(e) })
      }
    },
    [profile, host, put]
  )

  const runAll = useCallback(
    async (plugins: PluginUpdate[], accept: boolean) => {
      const mine = generation.current
      if (now.current.pluginsUpdating) return
      put(mine, { pluginsUpdating: true })
      for (const plugin of plugins) {
        if (generation.current !== mine) return
        await runOne(mine, plugin, accept)
      }
      put(mine, { pluginsUpdating: false })
    },
    [put, runOne]
  )

  /** The plugins picked, one after another: one that fails or asks for more never stops the rest. */
  const updatePlugins = useCallback((plugins: PluginUpdate[]) => runAll(plugins, false), [runAll])

  /** Applies an update that asked for more, once its lines were accepted. */
  const approve = useCallback(
    async (plugin: PluginUpdate) => {
      if (now.current.runs[plugin.folder]?.kind === 'approval') await runAll([plugin], true)
    },
    [runAll]
  )

  const { hub, plugins } = state
  const updating = state.hubUpdating || state.pluginsUpdating
  const checking = hub.kind === 'checking' || plugins.kind === 'checking'
  /** A half of the check failed, or the hub couldn't ask one of its catalogs. */
  const checkFailed = hub.kind === 'failed' || plugins.kind === 'failed' || (hub.kind === 'found' && hub.found.problems.length > 0)
  return { ...state, updating, checking, checkFailed, check, updateHub, updatePlugins, approve }
}
