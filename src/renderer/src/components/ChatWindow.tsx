import { useWindowChatScale } from '../state/useWindowChatScale'
import { applyScale, glyphs, nextScale, readScale, reservedCombos, shortcutFor } from '../state/shortcuts'
import { pressRecord } from '../state/recordKey'
import { useCallback, useEffect, useRef, useState } from 'react'
import { t } from '@shared/i18n'
import { $contributions } from '../plugins/contributions'
import { comboLabel, pluginCommands } from '../plugins/commands'
import { useValue } from '../plugins/sdk'
import { CommandPalette, sheetInFront } from './CommandPalette'
import type { PaletteItem } from '../state/palette'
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
  const [paletteOpen, setPaletteOpen] = useState(false)
  const closePalette = useCallback(() => setPaletteOpen(false), [])
  const paletteOpenRef = useRef(false)
  paletteOpenRef.current = paletteOpen
  const contributions = useValue($contributions)
  useWindowChatScale()
  // ⌘⇧R records here (issue 1173) and ⌘K opens this window's palette: on a Mac the menu's commands arrive as commands.
  useEffect(() => {
    const mac = window.conduit.platform === 'darwin'
    const onKey = (event: KeyboardEvent) => {
      const action = shortcutFor(event, false)
      if (!action) return
      if (paletteOpenRef.current) {
        if (action === 'palette') {
          event.preventDefault()
          if (!event.repeat) setPaletteOpen(false)
        }
        return
      }
      if (mac) return
      if (action === 'palette') {
        event.preventDefault()
        // Docked, this page is the main window's pane: that window's palette has all of it.
        // That window can't see a sheet open in here, so it's checked here.
        if (event.repeat || sheetInFront()) return
        if (request.docked) window.conduit.dockedToPane('palette')
        else setPaletteOpen(true)
      } else if (action === 'record') {
        event.preventDefault()
        pressRecord()
      }
    }
    window.addEventListener('keydown', onKey)
    const offMenu = window.conduit.onMenu(action => {
      if (action === 'palette') setPaletteOpen(open => !open && !sheetInFront())
      else if (action === 'record') pressRecord()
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
  // This window's palette: what a chat's own window can do, plus plugins' commands.
  const paletteItems = (): PaletteItem[] => {
    const mac = window.conduit.platform === 'darwin'
    const items: PaletteItem[] = [
      { key: 'action:record', group: 'commands', title: t('Record'), glyph: glyphs('record', mac), keywords: 'record voice dictate microphone', run: () => pressRecord() },
      { key: 'action:text-bigger', group: 'commands', title: t('Make Text Bigger'), glyph: glyphs('text-bigger', mac), keywords: 'text size larger zoom', run: () => applyScale(nextScale(readScale(), 1)) },
      { key: 'action:text-smaller', group: 'commands', title: t('Make Text Smaller'), glyph: glyphs('text-smaller', mac), keywords: 'text size smaller zoom', run: () => applyScale(nextScale(readScale(), -1)) },
      { key: 'action:text-normal', group: 'commands', title: t('Make Text Normal Size'), glyph: glyphs('text-normal', mac), keywords: 'text size normal reset', run: () => applyScale(nextScale(readScale(), 0)) }
    ]
    for (const command of pluginCommands(contributions, reservedCombos(mac), mac)) {
      items.push({
        key: `plugin:${command.key}`,
        group: 'plugins',
        title: command.label,
        subtitle: command.category,
        keywords: command.keywords.join(' '),
        glyph: command.combo ? comboLabel(command.combo, mac) : undefined,
        run: command.run
      })
    }
    return items
  }
  if (!status?.url) return <div className="chat-window-page" />
  return (
    <SummaryHost.Provider value={status.url}>
      <ChatScreen chat={request} status={status} />
      {paletteOpen ? <CommandPalette items={paletteItems()} onClose={closePalette} /> : null}
    </SummaryHost.Provider>
  )
}
