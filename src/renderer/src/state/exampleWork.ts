import { useSyncExternalStore } from 'react'

/**
 * The Workstreams guide's two examples, under the bot in the Bots list, where
 * its own workstreams will be. Drawn only, never work: nothing is asked of the
 * host for them, and a bot with work of its own keeps its own rows.
 */
export interface ExampleWork {
  /** The bot they're under. */
  bot: string
  /** The one open over the chat, to look inside; null for none. */
  open: number | null
}

let example: ExampleWork | null = null
const listeners = new Set<() => void>()

export const exampleWork = (): ExampleWork | null => example

export function setExampleWork(next: ExampleWork | null): void {
  if (next?.bot === example?.bot && next?.open === example?.open) return
  example = next
  for (const listener of [...listeners]) listener()
}

/** Opens one of the two, or goes back to the bot's chat. */
export function openExample(open: number | null): void {
  if (example) setExampleWork({ ...example, open })
}

export function useExampleWork(): ExampleWork | null {
  return useSyncExternalStore(
    listener => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    exampleWork,
    () => null
  )
}
