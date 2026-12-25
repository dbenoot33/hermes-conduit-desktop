/**
 * A timed read that runs only while the window shows, as the phone's
 * timed reads stop in the background: ticks while it's hidden are skipped,
 * and showing it again reads at once, so what changed meanwhile is there on
 * return. Returns the cleanup.
 */
export function everyWhileVisible(read: () => void, ms: number, doc: Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'> = document): () => void {
  const timer = setInterval(() => {
    if (doc.visibilityState === 'visible') read()
  }, ms)
  let wasVisible = doc.visibilityState === 'visible'
  const onChange = () => {
    const visible = doc.visibilityState === 'visible'
    if (visible && !wasVisible) read()
    wasVisible = visible
  }
  doc.addEventListener('visibilitychange', onChange)
  return () => {
    clearInterval(timer)
    doc.removeEventListener('visibilitychange', onChange)
  }
}

/** The shortest gap between two change-driven reads while the window has focus. */
export const CHANGE_READ_GAP_MS = 3000
/** The same while it doesn't: hidden, minimised, or behind another app's window. */
export const AWAY_READ_GAP_MS = 30_000

type FocusDocument = Pick<Document, 'visibilityState' | 'hasFocus' | 'addEventListener' | 'removeEventListener'>
type FocusWindow = Pick<Window, 'addEventListener' | 'removeEventListener'>

/**
 * Reads asked for by change events (a turn ending, the sessions changing),
 * coalesced (desktop issue 2102): the first change reads after `delay`, and
 * the changes after it make one more read at most every `CHANGE_READ_GAP_MS`
 * while the window has focus, and every `AWAY_READ_GAP_MS` while it doesn't,
 * so a burst of events never keeps a read waiting past the gap, nor makes one
 * read each. A change left unread when the window comes back to the front is
 * read at once, unless focus leaves again before that read runs, when it waits
 * out the away gap like any other read while away. `stop` cancels what's
 * waiting, and later changes read nothing.
 */
export function readOnChanges(
  read: () => void,
  delay: number,
  doc: FocusDocument = document,
  win: FocusWindow = window,
  now: () => number = () => performance.now()
): { changed: () => void; stop: () => void } {
  let timer: ReturnType<typeof setTimeout> | null = null
  let pending = false
  let last = -Infinity
  let stopped = false
  const away = () => doc.visibilityState !== 'visible' || !doc.hasFocus()
  /** When the next read may run, by a clock that never steps back. */
  const due = () => last + (away() ? AWAY_READ_GAP_MS : CHANGE_READ_GAP_MS)
  const fire = () => {
    timer = null
    if (now() < due()) {
      timer = setTimeout(fire, due() - now())
      return
    }
    pending = false
    last = now()
    read()
  }
  const schedule = (wait: number) => {
    if (timer) return
    timer = setTimeout(fire, Math.max(wait, due() - now()))
  }
  // Back in front, a change left unread reads now, whenever the last read was.
  const onFront = () => {
    if (!pending || away()) return
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      // Focus can leave again before this runs; then the change waits like any other while away.
      if (away()) {
        schedule(delay)
        return
      }
      pending = false
      last = now()
      read()
    }, 0)
  }
  doc.addEventListener('visibilitychange', onFront)
  win.addEventListener('focus', onFront)
  return {
    changed: () => {
      if (stopped) return
      pending = true
      schedule(delay)
    },
    stop: () => {
      stopped = true
      if (timer) clearTimeout(timer)
      timer = null
      pending = false
      doc.removeEventListener('visibilitychange', onFront)
      win.removeEventListener('focus', onFront)
    }
  }
}
