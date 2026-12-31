import { useEffect } from 'react'
import { drawChatScale } from './chatScale'
import { applyScale, nextScale, readScale, scaleFromStorage, scaleStep, shortcutFor, wheelSteps } from './shortcuts'

/**
 * The chat's text size in a page beside the main window's own: a chat window, a docked chat or a docked group chat.
 * It's the one setting every window shares: its keys work here too, and a change made in another window shows here
 * (desktop#449).
 */
export function useWindowChatScale(): void {
  useEffect(() => {
    let scale = readScale()
    drawChatScale(scale)
    const step = (by: -1 | 0 | 1 | null) => {
      // Docked in the main window too: keys pressed in the pane never reach that window's page, and the
      // size it writes reaches every window. The View menu's commands come only to a window's own page: the
      // main window takes one, and a docked page follows what it wrote.
      if (by === null) return false
      // From what's saved: the window's command palette steps it too.
      scale = nextScale(readScale(), by)
      applyScale(scale)
      return true
    }
    const mac = window.conduit.platform === 'darwin'
    const onKey = (event: KeyboardEvent) => {
      // On a Mac the View menu's own keys arrive as its commands.
      if (!mac && step(scaleStep(shortcutFor(event, false)))) event.preventDefault()
    }
    const follow = (event: StorageEvent) => {
      const next = scaleFromStorage(event)
      if (next === null) return
      scale = next
      drawChatScale(next)
    }
    const read = wheelSteps()
    const onWheel = (event: WheelEvent) => {
      const by = read(event)
      if (by === null) return
      event.preventDefault()
      if (by) step(by)
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('wheel', onWheel, { passive: false })
    window.addEventListener('storage', follow)
    const offMenu = window.conduit.onMenu(action => void step(scaleStep(action)))
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('wheel', onWheel)
      window.removeEventListener('storage', follow)
      offMenu()
    }
  }, [])
}
