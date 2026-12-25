import { useEffect, useRef } from 'react'

/**
 * Closes this window's popped-out pet windows when its shell goes (signed out, locked, failed).
 *
 * A dashboard switch remounts the keyed `Shell` in App.tsx but keeps the shell shown, so the windows are kept: the
 * next list names the new dashboard (`host` in PetOut), which is how a reused window hears the switch. Only an
 * observed true→false transition sends the empty list: `inShell` is false on every window's first render (status
 * starts null), and the list is global in main, so a freshly mounted dashboard window must not clear pets another
 * window popped out.
 */
export function usePetsOutWhileShellGone(inShell: boolean): void {
  const was = useRef(false)
  useEffect(() => {
    const wasShown = was.current
    was.current = inShell
    if (wasShown && !inShell) window.conduit.setPetsOut?.([])
  }, [inShell])
}
