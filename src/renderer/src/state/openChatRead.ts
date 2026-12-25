/**
 * The open chat's read state. The chat on screen reads as read as it goes,
 * new activity included, unless it was marked unread while open: that mark
 * stays, through new activity and Hermes' flag coming back, until another
 * chat is opened, the way the phone keeps an explicit mark on the chat on
 * screen until it's opened again (AppState+ChatList's noteActiveChatSeen,
 * respectingMarks).
 */
import { useCallback, useEffect, useRef } from 'react'
import type { ChatRow } from './chats'
import { isUnread, markKey, markRead, markUnread, type ChatMarks } from './chatMarks'

/**
 * The row to use for the open chat's read state. App's `list.rows` leaves out voice
 * rows that `listedRows` adds (state/voiceList's `withVoice`), so passing the former
 * leaves an open voice chat's seen time unadvanced (issue 527).
 */
export function openRowIn(rows: readonly ChatRow[] | null | undefined, openId: string | null | undefined): ChatRow | undefined {
  return openId ? rows?.find(row => row.id === openId) : undefined
}

/**
 * The listed row first (it carries voice rows), then the plain chat list: `listedRows`
 * also filters workstream and Pulse-home chats out, and those are still selectable
 * and must keep marking themselves read (issue 531 review).
 */
export function readRowFor(listed: readonly ChatRow[] | null | undefined, all: readonly ChatRow[] | null | undefined, openId: string | null | undefined): ChatRow | undefined {
  return openRowIn(listed, openId) ?? openRowIn(all, openId)
}

/**
 * Whether reading the row should write Hermes' read flag: Hermes flags it, or it was never
 * tracked (no watermark), which Hermes reports as read and no other device can follow
 * (issue 3492). The phone's ChatReadState.readNeedsSharing.
 */
export const readNeedsSharing = (row: ChatRow): boolean => !!row.unread || row.readAt === undefined

/** The open chat marked unread: the selection it was marked under, and its row's key. */
interface KeptUnread {
  openId: string
  key: string
}

export function useOpenChatRead(
  /** The selection open on screen, by its stored id when it has one. */
  openId: string | null | undefined,
  /** That chat's row in the list, when the list has it. */
  openRow: ChatRow | undefined,
  marks: ChatMarks,
  updateMarks: (change: (current: ChatMarks) => ChatMarks) => void,
  /** Hermes' shared read flag; resolves whether Hermes took it, when it says. */
  writeUnread: (row: ChatRow, unread: boolean) => void | Promise<boolean>,
  /** A generation that changes when the gateway comes back; retries a refused share (issue 801). */
  revive?: number | boolean,
  /** Whether the row draws as unread, when that differs from the marks (a running turn's held dot). */
  drawsUnread?: (row: ChatRow) => boolean
): (row: ChatRow) => void {
  const kept = useRef<KeptUnread | null>(null)
  /** Row key → the activity an untracked chat's read was written through, so it's written once. */
  const shared = useRef(new Map<string, number | undefined>())
  const openKey = openRow ? markKey(openRow) : undefined
  useEffect(() => {
    // Another chat opened, or none: the mark is the list's again. A list read
    // that briefly lacks the open chat's row leaves it, the selection unchanged.
    if (kept.current && kept.current.openId !== openId) kept.current = null
    if (!openRow) return
    if (kept.current?.key === openKey) return
    updateMarks(current => markRead(current, openRow))
    if (openRow.unread) writeUnread(openRow, false)
    else if (openKey && readNeedsSharing(openRow)) {
      const written = shared.current
      const activeAt = openRow.activeAt
      if (!written.has(openKey) || written.get(openKey) !== activeAt) {
        written.set(openKey, activeAt)
        // A refused write may go again for the same activity.
        void writeUnread(openRow, false)?.then(ok => {
          if (!ok && written.get(openKey) === activeAt) written.delete(openKey)
        })
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the row's key, activity and flag read it again; a new row object alone doesn't
  }, [openId, openKey, openRow?.activeAt, openRow?.unread, updateMarks, writeUnread, revive])
  return useCallback(
    (row: ChatRow) => {
      const unread = drawsUnread ? drawsUnread(row) : isUnread(marks, row)
      if (openId && openKey === markKey(row)) kept.current = unread ? null : { openId, key: openKey }
      updateMarks(current => (unread ? markRead(current, row) : markUnread(current, row)))
      // A row Hermes flags for activity alone can draw read (a running turn's held dot): the mark still goes out.
      if (unread ? readNeedsSharing(row) : !row.unread || row.readAt !== 0) writeUnread(row, !unread)
    },
    [marks, openId, openKey, updateMarks, writeUnread, drawsUnread]
  )
}
