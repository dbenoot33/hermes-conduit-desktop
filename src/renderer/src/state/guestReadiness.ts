import { useLayoutEffect, useRef, useState } from 'react'
import { t } from '../../../shared/i18n'
import { guestsClient, type GuestsClient, type GuestsHttp } from './guests'
import { STATUS_PATH, pluginStatus } from './plugin'
import type { Http } from './roomLinks'
import { ROOM_DASHBOARD_PROFILES_CAPABILITY, roomSetupClient } from './roomSetup'

type Setup = ReturnType<typeof roomSetupClient>
export type OwnerClient = GuestsClient & { host: string; setup: Setup }

/** One host-pinned transport for both setup and sharing. A kept dashboard has
 * its own capability list; never borrow the shown dashboard's profile routing. */
export function ownerClient(host: string, http: GuestsHttp & Http, capabilities?: readonly string[]): OwnerClient {
  const build = (caps: readonly string[]) => roomSetupClient(http, caps.includes(ROOM_DASHBOARD_PROFILES_CAPABILITY), true)
  let client = capabilities && build(capabilities)
  let loading: Promise<Setup> | undefined
  async function read() {
    const status = pluginStatus(await http('GET', STATUS_PATH))
    if (status.state !== 'reported') throw new Error(t('Could not check sharing'))
    return build(status.capabilities)
  }
  return {
    ...guestsClient(http), host,
    setup: {
      async state(profile) {
        client ??= await (loading ??= read().finally(() => { loading = undefined }))
        return client.state(profile)
      },
      async setUp(...args) {
        if (!client) throw new Error(t('Could not check sharing'))
        return client.setUp(...args)
      },
    },
  }
}

type Status = 'checking' | 'ready' | 'blocked' | 'unknown'
interface Readiness { status: Status; blocker: string | null }
/** A check's answer, with each bot's fresh blocker message; callers mustn't read `blocker()` before the re-render. */
export interface GuestReadinessCheck { status: 'ready' | 'blocked' | 'unknown'; blockers: Map<string, string | null> }

/** Checks are advisory until submit. A later check for the same bot, a new
 * selection/roster or leaving the sheet invalidates even a successful read. */
export function useGuestReadiness(client: OwnerClient, profiles: string[], roster: string[]) {
  const scope = JSON.stringify([client.host, profiles, roster])
  const [rows, setRows] = useState(new Map<string, Readiness>())
  const active = useRef(new Map<string, symbol>())
  const live = useRef('')
  const known = (id: string) => !!client.host && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(id) && roster.includes(id)
  const status = (id: string): Status => known(id) ? rows.get(id)?.status ?? 'checking' : 'unknown'
  /** The first non-blank blockers[].message from the blocked setup read, for the owner's row. */
  const blocker = (id: string): string | null => known(id) ? rows.get(id)?.blocker ?? null : null

  async function check(ids: string[]): Promise<GuestReadinessCheck> {
    if (!ids.length || live.current !== scope) return { status: 'unknown', blockers: new Map() }
    const token = Symbol()
    const unique = [...new Set(ids)]
    const current = (id: string) => active.current.get(id) === token
    const mark = (id: string, value: Readiness) => setRows(before => new Map(before).set(id, value))
    const results = await Promise.all(unique.map(async id => {
      active.current.set(id, token)
      if (!known(id)) return { id, value: 'unknown' as const, detail: null }
      mark(id, { status: 'checking', blocker: null })
      let value: Status
      let detail: string | null = null
      try {
        const state = await client.setup.state(id)
        value = state.ready ? 'ready' : 'blocked'
        if (!state.ready) detail = state.blockers.map((b) => b.message.trim()).find((message) => !!message) ?? null
      } catch {
        value = 'unknown'
      }
      if (current(id)) mark(id, { status: value, blocker: detail })
      return { id, value, detail }
    }))
    const blockers = new Map(results.map(r => [r.id, r.detail]))
    if (!unique.every(current) || results.some(r => r.value === 'unknown')) return { status: 'unknown', blockers }
    return { status: results.some(r => r.value === 'blocked') ? 'blocked' : 'ready', blockers }
  }

  useLayoutEffect(() => {
    live.current = scope
    setRows(new Map())
    void check(profiles)
    return () => {
      live.current = ''
      active.current.clear()
    }
    // The caller rebuilds arrays on render. Scope contains their values.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope])
  return { check, status, blocker, known, ready: profiles.length > 0 && profiles.every(id => status(id) === 'ready') }
}
