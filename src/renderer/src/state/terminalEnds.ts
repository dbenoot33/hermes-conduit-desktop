import { t } from '../../../shared/i18n'

/**
 * A confirmed End terminal outlives the drawer that asked for it, as the iOS
 * CodeEndGate does: while the host answers the DELETE, any drawer showing that
 * shell leaves it out (so it cannot be reattached live), and a refusal is kept
 * until the next drawer that shows the shell can say so. Keys name a shell on
 * its dashboard and profile: another dashboard or profile is another host's shell.
 */
type Entry = { pending: boolean; refused: string | null }
export type TerminalEndResult = { ok: true } | { ok: false; error: string }
export type TerminalEndChange = { key: string; state: 'ending' | 'ended' | 'refused' }

const entries = new Map<string, Entry>()
const listeners = new Set<(change?: TerminalEndChange) => void>()

export const terminalEndKey = (host: string | null | undefined, profile: string | null | undefined, id: string) =>
  `${host ?? ''}|${profile ?? 'default'}|${id}`

function emit(change?: TerminalEndChange): void {
  for (const listener of [...listeners]) listener(change)
}

export function isTerminalEnding(key: string): boolean {
  return entries.get(key)?.pending === true
}

/** Takes a refusal once it has been shown. The caller already re-rendered on the gate's change. */
export function takeTerminalEndRefusal(key: string): string | null {
  const entry = entries.get(key)
  if (!entry?.refused) return null
  const refusal = entry.refused
  entry.refused = null
  if (!entry.pending) entries.delete(key)
  return refusal
}

export function subscribeTerminalEnds(listener: (change?: TerminalEndChange) => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** Sends the DELETE once. An already-gone 404 counts as done; a refusal stays for the next page showing the shell. */
export async function endTerminal(key: string, send: () => Promise<void>): Promise<TerminalEndResult> {
  if (entries.get(key)?.pending) return { ok: false, error: t('That terminal is already ending.') }
  const entry: Entry = { pending: true, refused: null }
  entries.set(key, entry)
  emit({ key, state: 'ending' })
  try {
    await send()
    if (entries.get(key) === entry) entries.delete(key)
    emit({ key, state: 'ended' })
    return { ok: true }
  } catch (error) {
    if ((error as { code?: unknown }).code === 404) {
      if (entries.get(key) === entry) entries.delete(key)
      emit({ key, state: 'ended' })
      return { ok: true }
    }
    const refusal = error instanceof Error ? error.message : String(error)
    entry.pending = false
    entry.refused = refusal
    emit({ key, state: 'refused' })
    return { ok: false, error: refusal }
  }
}

/** Tests only: forget pending Ends and refusals. */
export function resetTerminalEnds(): void {
  entries.clear()
  emit()
}
