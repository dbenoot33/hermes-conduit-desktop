import { useCallback, useRef, useState } from 'react'

/**
 * The workstream open in a Bot Chat's Work panel, kept for that Bot Chat
 * (Eric, 2026-12-05): moving to another bot, another tab or closing the panel
 * keeps it, and coming back finds it open, until Back or Open Chat. Kept by
 * dashboard and chat for this session. The main window and a chat's own
 * window share it, so the two keep the same rule (desktop#1416).
 */
export function useKeptBeside<Chat>(host: string | null | undefined, chatId: string | null | undefined) {
  const [beside, setBeside] = useState<Chat | null>(null)
  const kept = useRef(new Map<string, Chat>())
  const key = host && chatId ? `${host}\n${chatId}` : null
  // Taken up as the chat changes, not in an effect after it: one draw without it, while the bot's work is still being
  // read, had the side panel close and slide back in on every return to the chat.
  const [shownFor, setShownFor] = useState(key)
  if (shownFor !== key) {
    setShownFor(key)
    setBeside(key ? (kept.current.get(key) ?? null) : null)
  }
  const keep = useCallback(
    (next: Chat | null) => {
      setBeside(next)
      if (!key) return
      if (next) kept.current.set(key, next)
      else kept.current.delete(key)
    },
    [key]
  )
  return [beside, keep] as const
}
