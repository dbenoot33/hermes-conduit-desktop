import { drawChatScale } from '../state/chatScale'
import { applyScale, nextScale, readScale, scaleFromStorage, scaleStep, shortcutFor, wheelSteps } from '../state/shortcuts'
import { pressRecord } from '../state/recordKey'
import { useEffect, useState } from 'react'
import type { ChatWindowRequest, ConnectionStatus } from '@shared/ipc'
import { SummaryHost } from '../state/useStepSummaries'
import { ChatScreen } from './ChatScreen'
import { useTurnSurfaceHost } from '../state/useTurnSurfaceHost'
import { useWindowPlugins } from '../state/windowPlugins'

/**
 * A chat in a window of its own (Eric, 2026-11-21): the whole chat, live,
 * for its own bot, beside the main window and any other chat windows. Its
 * rows with their cards, approvals and questions, the composer with
 * attachments, slash commands, the model and context panels, Stop, the
 * queue, the agents and the plan. A window's chat has no call: calls stay in
 * the main window, which owns the microphone, except in the Live call
 * shortcut's window (`call`, Eric, 2026-11-27): small and over other apps, a
 * new chat for the bot open in the main window, whose call starts as it
 * opens and ends when it closes; the main window hears it start and end, and
 * a call started there ends it. Open in Main Window opens the chat there and closes this
 * window. The window's title follows the chat's and the bot's names as they
 * change. Its chat can be on another combined dashboard, which its calls go
 * to (the main process routes them), and a switch between combined
 * dashboards keeps it open. A sign-out, a lock or a dashboard that's no
 * longer combined closes it.
 *
 * Docked, the same page is another combined dashboard's chat opened in the
 * main window's chat pane, with no switch (the phone's no-switch open,
 * stage 2): Open in New Window moves it to a window of its own, and the main
 * window closes it when its dashboard goes. Being in the main window, it
 * offers Call too: the call runs in this page, so it reads and sends through
 * the chat's own dashboard (Eric, 2026-11-22), and the main window hears it
 * start and end, to ask before a switch and to keep wake phrases quiet. Like
 * the main window's, it ends when another chat opens here or Chats goes.
 *
 * Either way its header is the main window's (ChatHeader, Eric, 2026-11-22):
 * a workstream's status and its way back to its bot, the bot's screen, and
 * the side panel with the bot's Work, In This Chat and the chat's Files, all
 * read from the chat's own dashboard; a reply's work cards and file paths
 * open there too. The chat itself is `ChatScreen`, the screen the main
 * window's side panel draws too (a workstream in the Work panel, the chat
 * kept beside): one screen, no second renderer.
 */
export function ChatWindow({ chat: request }: { chat: ChatWindowRequest }) {
  const [status, setStatus] = useState<ConnectionStatus | null>(null)
  // The chat's text size, the one setting every window shares: its keys work here too, and a change made
  // in another window shows here (desktop#449).
  useEffect(() => {
    let scale = readScale()
    drawChatScale(scale)
    const step = (by: -1 | 0 | 1 | null) => {
      // Docked in the main window too: keys pressed in the pane never reach that window's page, and the
      // size it writes reaches every window.
      if (by === null) return false
      scale = nextScale(scale, by)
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
  }, [request.docked])
  // ⌘⇧R, Ctrl+Shift+R off a Mac, records in this chat's composer (issue 1173): docked, the main window passes it on.
  useEffect(() => {
    const mac = window.conduit.platform === 'darwin'
    const onKey = (event: KeyboardEvent) => {
      // On a Mac the Chat menu's Record arrives as its command.
      if (mac || shortcutFor(event, false) !== 'record') return
      event.preventDefault()
      pressRecord()
    }
    window.addEventListener('keydown', onKey)
    const offMenu = window.conduit.onMenu(action => {
      if (action === 'record') pressRecord()
    })
    return () => {
      window.removeEventListener('keydown', onKey)
      offMenu()
    }
  }, [])
  useEffect(() => {
    const off = window.conduit.onStatus(setStatus)
    void window.conduit.status().then(s => setStatus(current => current ?? s))
    return off
  }, [])
  useEffect(() => {
    if (!request.docked && status && (status.phase === 'locked' || status.phase === 'signed-out' || !status.url)) window.close()
  }, [status, request.docked])
  // A chat in a window of its own reports its sends, and asks whether its plugin takes marks, on its dashboard (turnSurface.ts).
  useTurnSurfaceHost(status?.phase, status?.url)
  // Its replies draw a plugin's transcript directives (GenUI's ::blocks layout), so this window loads the dashboard's plugins too (issue 2076).
  useWindowPlugins(status?.phase, status?.url)
  if (!status?.url) return <div className="chat-window-page" />
  return (
    <SummaryHost.Provider value={status.url}>
      <ChatScreen chat={request} status={status} />
    </SummaryHost.Provider>
  )
}
