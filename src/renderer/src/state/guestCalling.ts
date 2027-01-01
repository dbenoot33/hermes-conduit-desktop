import { useEffect } from 'react'

let calls = 0

/** Tells the main process while a guest call here has the microphone, so Voice Control doesn't open it too. */
export function useGuestCalling(calling: boolean): void {
  useEffect(() => {
    if (!calling) return
    if (++calls === 1) window.conduit.setGuestCalling?.(true)
    return () => {
      if (--calls === 0) window.conduit.setGuestCalling?.(false)
    }
  }, [calling])
}
