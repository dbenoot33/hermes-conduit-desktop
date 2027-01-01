/**
 * The new way of working, turned on for each Hermes this app connects to,
 * as the phone does (hermes-conduit: AppState+ManagedWork.swift). The host
 * keeps a choice it already has, and a bot's own switch (Edit Bot > Work)
 * always wins, so asking again changes nothing.
 */
import { useEffect } from 'react'
import { keptGateway, shownHostHttp } from '../gateway'
import { WORK } from './work'

export const MANAGED_WORK_CAPABILITY = 'managed-work'

type Post = (path: string, body: unknown) => Promise<unknown>

/** The Hermes already asked. Outside the hook, since a switch to another dashboard mounts the window's state afresh. */
const told = new Set<string>()

/** Asks one Hermes; false when it has to be asked again (it failed, or its answer doesn't say what it runs now). */
export async function askManagedWork(post: Post): Promise<boolean> {
  try {
    const answer = (await post(`${WORK}/settings`, { managed_work_host: 'on' })) as { managed_work_host?: unknown } | null
    return answer?.managed_work_host === 'on' || answer?.managed_work_host === 'off'
  } catch {
    return false
  }
}

/** Once per Hermes while Conduit runs: this dashboard's (`host`) and the other combined ones whose plugins have it (main lets just this change through to them: keptManagedWorkWritable). One that failed is asked again when it next connects. */
export function useManagedWork(connected: boolean, host: string | undefined, served: { own: boolean | null; far: readonly string[] }) {
  const { own, far } = served
  useEffect(() => {
    const ask = (url: string, post: Post) => {
      if (told.has(url)) return
      told.add(url)
      void askManagedWork(post).then(done => {
        if (!done) told.delete(url)
      })
    }
    if (connected && host && own) ask(host, (path, body) => shownHostHttp(host)('POST', path, body))
    for (const url of far) ask(url, (path, body) => keptGateway(url).http('POST', path, body))
  }, [connected, host, own, far])
}
