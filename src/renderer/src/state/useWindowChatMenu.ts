/**
 * The menu in the header of a chat in a window of its own (issue 448, desktop issue 1244): the chat list row's lines, in
 * its order, from the same builder (`chatMenuItems`). The window has no list, so it reads what a line needs itself:
 * the host's chat categories, the chat's Done and mute marks, its projects.
 *
 * Left out, each for a reason of this window:
 * - Open Beside, Open in New Tab and Open in New Window put a chat in the main window's column, its tab strip or a window
 *   of its own; this chat is in a window of its own, and Open in Main Window is its header's button.
 * - Archive and Pin: the window has no list row, so it can't tell a pinned chat from an unpinned one (Pin switches), and
 *   Archive's busy checks are the list's. Filing a chat reads its pin from Hermes when it is filed, to unpin it (issue 1238).
 * - Star and Mark as unread are marks the main window keeps on this computer and writes whole; a mark written here would be
 *   lost the next time it saves.
 */
import { useEffect, useMemo, useState } from 'react'
import { t } from '@shared/i18n'
import type { HeaderMenuItem } from '../components/HeaderMenu'
import { gateway, shownHostHttp } from '../gateway'
import { categoryStep, chatMenuItems, filingUnpin } from './chatMenu'
import { forgetChatCategory, useChatCategories, type ChatCategoriesControl } from './chatCategories'
import { isDone, useChatDone } from './chatDone'
import { muteOf, useChatMute } from './chatMute'
import { exportChat } from './chatExport'
import { mutateSession, readPinned } from './chatActions'
import { ask, askText, tell } from './dialogs'
import { loadPins, savePins, withoutChat } from './pinnedReplies'
import { dropFromSavedOrder } from './pinnedOrder'
import { moveTargetsFor, tellChatMoved } from './projects'
import { forgetSavedTranscript } from './savedTranscripts'
import { copyToClipboard } from './sessionRef'
import type { ChatRow } from './chats'

const doneHttp = (method: 'GET' | 'POST', path: string, body?: unknown) => gateway.http(method, path, body)
const muteHttp = (method: 'GET' | 'PUT', path: string, body?: unknown) => gateway.http(method, path, body)
const muteFailed = (reason: string) => void tell(t('Couldn’t change this chat’s notifications: {reason}', { reason }))

export interface WindowChatMenuChat {
  /** The chat's stored id; the window offers a menu once it has one. */
  id: string | null | undefined
  profile?: string
  title: string
  lineageRoot?: string
  host: string
  connected: boolean
  /** Moves the chat to a folder and updates what the window draws (`useChat`'s setFolder); throws Hermes' refusal. */
  setFolder: (cwd: string) => Promise<void>
  /** The folder the chat works in, when known: its project is marked in Move to Project. */
  cwd?: string
  /** The chat is one a menu can act on: not docked, not a Bot Chat, not a workstream. */
  on: boolean
  /** Renamed from this menu: the window shows the new name. */
  onRenamed: (name: string) => void
  /** Shared chat categories control from ChatWindow so the header menu and Manage Categories sheet never diverge. */
  categories?: ChatCategoriesControl
  /** Opens Manage Categories from Category › (desktop#1287). */
  onManageCategories?: () => void
}

export function useWindowChatMenu({ id, profile, title, lineageRoot, host, connected, setFolder, cwd, on, onRenamed, categories: sharedCategories, onManageCategories }: WindowChatMenuChat): HeaderMenuItem[] | undefined {
  const active = on && !!id && connected
  const categoriesHttp = useMemo(() => shownHostHttp(host), [host])
  const ownCategories = useChatCategories(sharedCategories ? '' : host, sharedCategories ? false : active, categoriesHttp)
  const categories = sharedCategories ?? ownCategories
  const profiles = useMemo(() => [profile ?? 'default'], [profile])
  // The marks are read once at open; another window or device may change them after. Each time this window gets focus
  // (as before a click on its menu) they are read again, within the hooks' own read interval.
  const [version, setVersion] = useState(0)
  useEffect(() => {
    if (!active) return
    const again = () => setVersion(n => n + 1)
    window.addEventListener('focus', again)
    return () => window.removeEventListener('focus', again)
  }, [active])
  const chatDone = useChatDone(doneHttp, active, profiles, String(version), host)
  const chatMute = useChatMute(muteHttp, active, profiles, String(version), host, muteFailed)
  if (!active || !id) return undefined
  const row: ChatRow = { id, title, profile, lineageRoot, pinned: false }
  const failed = (e: unknown) => void tell(t('Couldn’t change “{title}”: {reason}', { title, reason: e instanceof Error ? e.message : String(e) }))
  // The list is the main window's, so this row's pin isn't known: a filing reads Hermes' and unpins a pinned chat (issue 1238).
  const filing = filingUnpin(
    { id, title, profile, lineageRoot } as Pick<ChatRow, 'id' | 'title' | 'profile' | 'lineageRoot'> & { pinned?: boolean },
    false,
    () => readPinned(gateway.http, id, profile),
    async () => {
      try {
        await mutateSession(gateway.http, id, profile, { pinned: false })
      } catch (e) {
        failed(e)
        return false
      }
      dropFromSavedOrder(host, row, gateway.http)
      return true
    }
  )
  return chatMenuItems(row, {
    done: chatDone.available ? { on: isDone(chatDone.marks, row), toggle: () => chatDone.toggle(row) } : undefined,
    mute: chatMute.available ? { now: muteOf(chatMute.mutes, row), set: seconds => chatMute.setMute(row, seconds) } : undefined,
    category: categoryStep(categories, filing.row, () => askText(t('New Category'), '', { confirm: t('Create'), maxLength: 40 }), onManageCategories, filing.unpin),
    rename: async () => {
      const name = (await askText(t('Rename'), title))?.trim()
      if (!name || name === title) return
      try {
        await mutateSession(gateway.http, id, profile, { title: name })
        onRenamed(name)
      } catch (e) {
        failed(e)
      }
    },
    move: {
      targets: () => moveTargetsFor(gateway.rpc, profile),
      folder: cwd,
      // Through the window's own setFolder, so its folder chip and cwd follow the move.
      to: target =>
        setFolder(target.path).then(
          () => (tellChatMoved(), true),
          e => {
            void tell(t('Couldn’t move “{title}” to {project}: {reason}', { title, project: target.title, reason: e instanceof Error ? e.message : String(e) }))
            return false
          }
        )
    },
    copy: copyToClipboard,
    exportChat: () => void exportChat(id, profile, title, tell),
    remove: async () => {
      if (!(await ask(`${t('Delete conversation?')}\n\n${t('This permanently deletes the conversation and cannot be undone.')}`, { confirm: t('Delete'), destructive: true }))) return
      try {
        await mutateSession(gateway.http, id, profile, null)
        // A deleted chat's pinned replies go with it, as from its row; the main window reads them again when this one closes.
        savePins(host, withoutChat(loadPins(host), profile, id))
        // Its category too (issue 3658); the main window hears the change.
        forgetChatCategory(host, row, gateway.http)
        // And the copy kept on this computer.
        await forgetSavedTranscript(id, profile, host)
        // And its saved Pinned place, here and in the combined order; nothing when it held none (desktop#1438).
        dropFromSavedOrder(host, row, gateway.http)
        window.close()
      } catch (e) {
        failed(e)
      }
    }
  })
}
