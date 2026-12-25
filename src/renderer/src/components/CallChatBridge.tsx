import { useCallback, useEffect, useLayoutEffect } from 'react'
import type { StagedAttachment } from '../state/attachments'
import { useChat } from '../state/useChat'
import { useTranscriptValue, type TranscriptStore } from '../state/transcriptStore'

/** The chat a call belongs to, kept while another chat is on screen. */
export interface CallChatTarget {
  /** The stored chat, or null for a new chat the call may make. */
  id: string | null
  profile?: string
  title?: string
  /** The dashboard the chat is on. */
  host?: string
  botChat?: boolean
  /** A new chat's draft number, so coming back to it keeps its picks. */
  draft?: number
}

/** The call's own view of its chat while it isn't the one on screen. */
export interface CallChatData {
  store: TranscriptStore
  liveId: string | null
  /** The chat's stored id, once a call's first message has made it. */
  storedId: string | null
  running: boolean
  /** The chat's history is still opening. */
  loading: boolean
  send: (text: string, attachments: StagedAttachment[], options: { takeOver?: boolean; spoken?: boolean }) => Promise<boolean | string | void>
  stop: () => void
  noteCorrection: (text: string, redirected?: boolean) => void
}

/**
 * Keeps the call's chat live while another chat is on screen: its own
 * transcript, session and send, so a call that started in one chat keeps
 * hearing that chat's replies and puts what is said there, never in the chat
 * the reader opened meanwhile. It draws nothing; the call draws its view.
 */
export function CallChatBridge({
  target,
  host,
  sessionAuthority,
  connected,
  onData,
  onCreated
}: {
  target: CallChatTarget
  /** The dashboard the window shows, for its kept transcripts. */
  host: string
  sessionAuthority: boolean
  connected: boolean
  onData: (data: CallChatData | null) => void
  /** A call's first message made the chat: its id, so the call keeps it as its own. */
  onCreated?: (id: string) => void
}) {
  const { transcriptStore, chat, send, stop, noteCorrection, loading } = useChat(
    target.id,
    target.profile,
    sessionAuthority,
    connected,
    target.botChat === true,
    undefined,
    target.host ?? host,
    target.id ? undefined : target.draft
  )
  const running = useTranscriptValue(transcriptStore, state => state.running)
  const liveId = chat.liveId
  const storedId = chat.storedId
  const callSend = useCallback(
    async (text: string, attachments: StagedAttachment[], options: { takeOver?: boolean; spoken?: boolean }) => {
      const created = await send(text, attachments, undefined, options)
      if (created === false) return false
      if (typeof created === 'string') {
        onCreated?.(created)
        return created
      }
      return true
    },
    [send, onCreated]
  )
  const callStop = useCallback(() => void stop(), [stop])
  // Before the browser paints: the call's screen never shows the chat that just opened.
  useLayoutEffect(() => {
    onData({ store: transcriptStore, liveId, storedId, running, loading, send: callSend, stop: callStop, noteCorrection })
  }, [onData, transcriptStore, liveId, storedId, running, loading, callSend, callStop, noteCorrection])
  useEffect(() => () => onData(null), [onData])
  return null
}
