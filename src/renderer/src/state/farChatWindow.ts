import type { ChatWindowRequest } from '../../../shared/ipc'

/**
 * Another dashboard's chat, as its docked pane or its own window opens it. It
 * carries the chat's lineage root when that differs from its id, which its
 * window keys the chat's saved Pinned place and category by, so a delete there
 * drops them (desktop#1467 and #1476 reviews). The same shape as DockedChat,
 * spelled out since the node typecheck, which reads the tests, takes no .tsx.
 */
export function farChatWindow(row: { host: string; id: string; profile?: string; title?: string; lineageRoot?: string; botChat?: boolean }): ChatWindowRequest & { host: string } {
  return {
    id: row.id,
    profile: row.profile,
    title: row.title,
    host: row.host,
    ...(row.botChat ? { botChat: true } : {}),
    ...(row.lineageRoot && row.lineageRoot !== row.id ? { lineageRoot: row.lineageRoot } : {})
  }
}
