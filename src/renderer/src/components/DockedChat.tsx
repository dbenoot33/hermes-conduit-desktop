import { useEffect, type MutableRefObject } from 'react'
import { dockedChatUrl } from '@shared/chatWindows'
import { IPC, type ChatWindowRequest, type DockedCallStart } from '@shared/ipc'
import { dockedChatGone } from '../state/keptHosts'
import { useFrameAt, type TellFrameAt } from '../state/frameAt'
import { WEBVIEW_POPUPS } from '../state/webviewPopups'

/** Another combined dashboard's chat, opened in the main window's chat pane. */
export type DockedChat = ChatWindowRequest & { host: string }

/** What the main window uses of Electron's <webview>: telling its page something. */
export type DockedFrame = HTMLElement & { send(channel: string, ...args: unknown[]): Promise<void> | void }

/** Tells the docked chat's page whether Chats is on screen, so it notifies while it isn't. */
export function tellDockedShown(frame: DockedFrame | null, shown: boolean): void {
  try {
    frame?.send(IPC.dockedShown, shown)
  } catch {
    // Not attached yet: dom-ready tells it.
  }
}

/** Tells the docked chat's page the Live call shortcut points at it: it starts the call in its own chat (or a ring's call). False when the page isn't there. */
export async function tellDockedLiveCall(frame: DockedFrame | null, call?: DockedCallStart): Promise<boolean> {
  if (!frame) return false
  try {
    if (call) await frame.send(IPC.dockedCallStart, call)
    else await frame.send(IPC.menu, 'live-call')
    return true
  } catch {
    // Not attached yet: the page's own key listener can still start it when it has focus.
    return false
  }
}

/** Passes ⌘⇧R to the docked chat's page, whose composer records (state/recordKey.ts). False when the page isn't there. */
export async function tellDockedRecord(frame: DockedFrame | null): Promise<boolean> {
  if (!frame) return false
  try {
    await frame.send(IPC.menu, 'record')
    return true
  } catch {
    return false
  }
}

/** Passes ⌘⇧B to the docked chat's page, whose header toggles its side panel. False when the page isn't there. */
export async function tellDockedSidePanel(frame: DockedFrame | null): Promise<boolean> {
  if (!frame) return false
  try {
    await frame.send(IPC.menu, 'toggle-side-panel')
    return true
  } catch {
    return false
  }
}

/**
 * Another combined dashboard's chat opened in place (the phone's no-switch
 * open, stage 2): a far Chats row, a far bot's Bot Chat or a far wait opens
 * here, in the chat pane, with no switch, so the dashboard on screen, its
 * lists and a call in progress stay as they are. The pane is the chat
 * window's page in a frame of its own, on that dashboard's kept connection
 * (the main process routes its calls, events and requests there), so it is
 * the whole chat a chat window is. Another chat of the same dashboard points
 * the frame at it with no reload; the parent keys the pane by dashboard.
 * The parent holds `frame` and tells it as Chats shows or goes (this pane
 * isn't rendered again while Chats is away); `shown` is read as the page loads
 * and whenever the page asks. A call in the docked chat runs in its page, on
 * its dashboard; the pane passes on its start and end.
 */
export function DockedChatPane({
  chat,
  frame,
  shown,
  onMoved,
  onPalette,
  onCall
}: {
  chat: DockedChat
  frame: MutableRefObject<DockedFrame | null>
  shown: MutableRefObject<boolean>
  /** The chat opened in a window of its own from the pane's header. */
  onMoved: () => void
  /** Ctrl+K pressed in the docked chat: the main window's palette opens. */
  onPalette: () => void
  /** A call started (true) or ended (false) in the docked chat, which runs it on its own dashboard. */
  onCall: (calling: boolean) => void
}) {
  useEffect(() => {
    const el = frame.current
    if (!el) return
    const tell = () => tellDockedShown(el, shown.current)
    const heard = (event: Event) => {
      const { channel, args } = event as Event & { channel?: string; args?: unknown[] }
      if (channel !== IPC.dockedToPane) return
      if (args?.[0] === 'moved') onMoved()
      else if (args?.[0] === 'ask') tell()
      else if (args?.[0] === 'palette') onPalette()
      else if (args?.[0] === 'calling') onCall(true)
      else if (args?.[0] === 'call-ended') onCall(false)
      else if (args?.[0] === 'gone') {
        dockedChatGone(chat)
      }
    }
    el.addEventListener('dom-ready', tell)
    el.addEventListener('ipc-message', heard)
    return () => {
      el.removeEventListener('dom-ready', tell)
      el.removeEventListener('ipc-message', heard)
    }
  }, [frame, shown, onMoved, onPalette, onCall, chat.id, chat.host])
  // The frame goes with its call: the main window hears it ended.
  useEffect(() => () => onCall(false), [onCall])
  useFrameAt(frame, tellMain)
  return (
    <main className="docked-chat" aria-label={chat.title}>
      <webview ref={frame as React.Ref<HTMLElement>} className="docked-chat-frame" {...WEBVIEW_POPUPS} src={dockedChatUrl(window.location.href, chat)} />
    </main>
  )
}

/** The main window says where a docked chat's frame sits (desktop#1088). */
const tellMain: TellFrameAt = (frameId, at) => window.conduit.browser.frameAt(frameId, at)
