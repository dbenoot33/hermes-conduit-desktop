/**
 * The chats a window's side panel is drawing itself (a workstream in a Bot Chat's Work panel, or the chat kept
 * beside). A chat drawn there notifies from the pane's own screen, as a chat window does from its window; the main
 * window's notifier (App.tsx) asks here so it doesn't show the same question twice (desktop#2175's review).
 *
 * Only mounted panes register: a pane hidden behind another panel tab unregisters and the main window notifies its
 * chat as before.
 */
const drawn = new Set<string>()

/** Registers the ids a side-panel chat is known by; returns its release. */
export function holdPanelChat(ids: (string | null | undefined)[]): () => void {
  const held = ids.filter((id): id is string => !!id)
  for (const id of held) drawn.add(id)
  return () => {
    for (const id of held) drawn.delete(id)
  }
}

/** Whether a request's chat is drawn in a side panel, by the session id or any stored id the window knows it by. */
export function panelChatDrawn(sessionId: string | undefined, storedIds: (string | undefined)[]): boolean {
  if (sessionId && drawn.has(sessionId)) return true
  return storedIds.some(id => !!id && drawn.has(id))
}
