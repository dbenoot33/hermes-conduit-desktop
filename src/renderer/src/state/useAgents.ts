import { useCallback, useEffect, useRef, useState } from 'react'
import { gateway } from '../gateway'
import { agentFromEvent, isActive, isBareHandlerError, merged, parseRoster, storedTranscriptTail, toolResultsPath, wantsToolResults, withRoster, withToolResults, type AgentTail, type DelegateAgent } from './agents'
import { toolAnswers } from './transcript'
import { isRunningProcess, killFailure, parseProcesses, seenRunningProcesses, type BackgroundProcess } from './processes'

/**
 * The delegate agents of the open chat: built from its `subagent.*` events,
 * and from `subagent.list` as it opens, reconnects, ends a turn, and every
 * 15 s while a turn or one of them is still running, so a missed start frame
 * can't hide an agent and a missed end frame can't leave a card running. Another chat starts with none. The background processes the
 * chat started (`process.list`) are read at the same times.
 */
export function useAgents(liveId: string | null, connected: boolean, running: boolean, profile?: string | null) {
  const [agents, setAgents] = useState<DelegateAgent[]>([])
  const [processes, setProcesses] = useState<BackgroundProcess[]>([])
  const current = useRef(liveId)
  current.current = liveId
  // A retry waiting out its 3 s doesn't read for a hook that's gone.
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  // Process ids are session-scoped: another chat starts with an empty set.
  const seenRunning = useRef({ liveId, ids: new Set<string>() })

  const readRoster = useCallback(async (retry = false) => {
    const sid = current.current
    if (!sid) return
    try {
      const roster = parseRoster(await gateway.rpc('subagent.list', { session_id: sid }))
      if (roster && current.current === sid) setAgents(cards => withRoster(cards, roster))
    } catch (e) {
      // A Hermes without the roster leaves the cards as they are. As the
      // chat opens, a bare handler error (Hermes' -32000 or -32603, no
      // structured reason) is tried once more after 3 s, as the phone does
      // (issue 4363).
      if (retry && isBareHandlerError(e)) {
        await new Promise(resolve => setTimeout(resolve, 3_000))
        if (mounted.current && current.current === sid) return readRoster(false)
        return
      }
    }
    try {
      const listed = parseProcesses(await gateway.rpc('process.list', { session_id: sid }))
      if (listed && current.current === sid) {
        if (seenRunning.current.liveId !== sid) seenRunning.current = { liveId: sid, ids: new Set() }
        setProcesses(seenRunningProcesses(seenRunning.current.ids, listed))
      }
    } catch {
      // A Hermes without process.list shows none.
    }
  }, [])

  useEffect(() => {
    setAgents([])
    setProcesses([])
    if (liveId && connected) void readRoster(true)
  }, [liveId, connected, readRoster])

  useEffect(
    () =>
      window.conduit.onEvent(event => {
        if (!event.type.startsWith('subagent.') || !event.session_id || event.session_id !== current.current) return
        const card = agentFromEvent(event.type, event.payload, event.session_id)
        if (!card) return
        setAgents(cards => {
          const i = cards.findIndex(c => c.id === card.id)
          if (i < 0) return [...cards, card]
          const next = [...cards]
          next[i] = merged(cards[i], card)
          return next
        })
      }),
    []
  )

  // A turn that ended: the agents it started are Hermes' to report now.
  const wasRunning = useRef(running)
  useEffect(() => {
    if (wasRunning.current && !running) void readRoster()
    wasRunning.current = running
  }, [running, readRoster])

  // While a turn runs too: it may start an agent whose start frame this
  // chat never hears, and the roster gives it a card (issue 4363).
  const anyActive = running || agents.some(isActive) || processes.some(isRunningProcess)
  useEffect(() => {
    if (!anyActive || !connected) return
    const timer = setInterval(() => void readRoster(), 15_000)
    return () => clearInterval(timer)
  }, [anyActive, connected, readRoster])

  /** Queues words into a running agent, handed over at its next tool step. False when Hermes turned it down. */
  const steer = useCallback(async (id: string, text: string): Promise<boolean> => {
    const sid = current.current
    if (!sid) return false
    const answer = (await gateway.rpc('subagent.steer', { session_id: sid, subagent_id: id, text })) as { status?: unknown }
    return answer?.status === 'queued'
  }, [])

  const stop = useCallback(
    async (id: string) => {
      const sid = current.current
      if (!sid) return
      await gateway.rpc('subagent.interrupt', { session_id: sid, subagent_id: id })
      await readRoster()
    },
    [readRoster]
  )

  /**
   * The end of one agent's live transcript, null when Hermes has none.
   * Hermes answers `subagent.tail` only for the exact session that spawned
   * the agent, while `subagent.list` also names agents the chat reached
   * through a resume, a compression or a reconnect, so when the tail has
   * nothing the agent's own stored transcript is read by the roster's rule
   * (issue 4360). That transcript names each tool call but not what it
   * returned, so its results are read from the agent's stored messages;
   * without them the rows stand as they are. Throws when neither read got an answer (a dropped
   * connection), so the card says that rather than that Hermes had none.
   */
  const tail = useCallback(async (id: string): Promise<AgentTail | null> => {
    const sid = current.current
    if (!sid) return null
    let answered = false
    try {
      const answer = (await gateway.rpc('subagent.tail', { session_id: sid, subagent_id: id })) as { available?: unknown; text?: unknown; truncated?: unknown }
      answered = true
      if (answer?.available === true && typeof answer.text === 'string' && answer.text) return { text: answer.text, truncated: answer.truncated === true }
    } catch {
      // The stored transcript below may still have it.
    }
    if (current.current !== sid) return null
    let stored: AgentTail | null
    try {
      stored = storedTranscriptTail(
        await gateway.rpc('session.transcript', { session_id: sid, subagent_id: id, order: 'latest', limit: 40 })
      )
    } catch (e) {
      // Null says Hermes has none; a read that never got an answer says why instead.
      if (answered) return null
      throw e
    }
    if (current.current !== sid || !wantsToolResults(stored)) return stored
    try {
      return withToolResults(stored, toolAnswers(await gateway.http('GET', toolResultsPath(stored.childSession, profile))))
    } catch {
      return stored
    }
  }, [profile])

  /** Ends one background process. Null when it went, else why it couldn't. */
  const kill = useCallback(
    async (id: string): Promise<string | null> => {
      const sid = current.current
      if (!sid) return null
      const failure = killFailure(await gateway.rpc('process.kill', { session_id: sid, process_id: id }))
      await readRoster()
      return failure
    },
    [readRoster]
  )

  return { agents, processes, steer, stop, tail, kill, refresh: readRoster }
}
