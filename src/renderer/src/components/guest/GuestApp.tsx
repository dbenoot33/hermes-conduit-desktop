/**
 * The guest app (Home mockup): a sidebar with one group per owner ("Shared by
 * Eric", the bots, the chosen bot's chats and who started each), and the chat
 * or Settings on the right. The window opens on it when this computer has
 * guest access and no Hermes of its own; with one, Settings > Multiplayer >
 * Shared with you opens it over the app. Conduit on iPhone's twins are
 * GuestRootView, GuestHomeView and GuestSettingsView.
 */
import { useCallback, useEffect, useState } from 'react'
import { t } from '@shared/i18n'
import type { ThemeChoice } from '@shared/ipc'
import type { GuestBotRow, GuestChatEntry, GuestOwner } from '@shared/guestTypes'
import type { GuestReminderCard } from '@shared/guestReminders'
import { GUEST_OPEN_HOME_EVENT, instantTimeText } from '@shared/guestReminders'
import { leaveNote, leaveQuestion, leaveTitle, noBotsSharedAnyNote, noBotsSharedNote, notifyCaption, ownerLabel, requestErrorMessage, startedBy } from '../../state/guestCopy'
import { useGuestTurns } from '../../state/guestApp'
import { isClosed } from '@shared/guestTranscript'
import { dismissGuestReminder, guestReminders, useDayAndZone, useGuestReminderSummary } from '../../state/guestReminders'
import { ask } from '../../state/dialogs'
import { useValue } from '../../plugins/sdk'
import { $themeChoice, chooseThemeMode } from '../../plugins/themes'
import { Icon } from '../icons'
import { GuestBotFaces } from './GuestBotFaces'
import { GuestChat, type GuestCallKind } from './GuestChat'
import { GuestReminders } from './GuestReminders'
import { GUEST_OPEN_CHAT_EVENT, takePendingGuestOpen } from '../../state/guestNotify'
import '../../styles/guest.css'

type Open =
  | { kind: 'chat'; owner: string; bot: string; chat: string | null; shared: boolean | null; key: number; call?: GuestCallKind }
  | { kind: 'reminders'; owner: string }
  | { kind: 'settings' }
  | null

export function GuestApp({ owners, insideFullApp = false, onClose, onConnectOwn, onJoinAnother }: {
  owners: GuestOwner[]
  /** Opened from the full app's Settings: Done closes it, and there's no "connect your own Hermes". */
  insideFullApp?: boolean
  onClose?: () => void
  onConnectOwn?: () => void
  onJoinAnother: () => void
}) {
  const [open, setOpen] = useState<Open>(() => {
    const waiting = takePendingGuestOpen()
    return waiting ? { kind: 'chat', owner: waiting.owner, bot: waiting.bot, chat: waiting.chat === 'new' ? null : waiting.chat, shared: waiting.chat === 'new' ? false : null, key: Date.now() } : null
  })
  // A notification's click: that owner's chat.
  useEffect(() => {
    const onOpen = (event: Event) => {
      const { owner, bot, chat } = (event as CustomEvent<{ owner: string; bot: string; chat: string }>).detail
      takePendingGuestOpen()
      setOpen({ kind: 'chat', owner, bot, chat: chat === 'new' ? null : chat, shared: chat === 'new' ? false : null, key: Date.now() })
    }
    const onHome = () => setOpen(null)
    window.addEventListener(GUEST_OPEN_HOME_EVENT, onHome)
    window.addEventListener(GUEST_OPEN_CHAT_EVENT, onOpen)
    return () => {
      window.removeEventListener(GUEST_OPEN_HOME_EVENT, onHome)
      window.removeEventListener(GUEST_OPEN_CHAT_EVENT, onOpen)
    }
  }, [])
  // Leaving or revoking an owner drops its kept reminders/list (joining again starts clean).
  useEffect(() => { guestReminders.syncOwners(owners) }, [owners])
  const ownerOf = (inbox: string) => owners.find((o) => o.inbox === inbox)
  const shown = open?.kind === 'chat' || open?.kind === 'reminders' ? ownerOf(open.owner) : undefined
  const shownBot = open?.kind === 'chat' ? shown?.bots.find((b) => b.id === open.bot) : undefined

  return (
    <div className="guest-app">
      <aside className="guest-sidebar">
        <div className="guest-sidebar-head">
          {insideFullApp && onClose ? (
            <button className="signin-back" type="button" onClick={onClose}><Icon name="back" />{t('Done')}</button>
          ) : null}
          <h1>{t('Shared agents')}</h1>
        </div>
        <div className="guest-sidebar-list">
          {owners.map((owner) => owner.joined ? (
            <GuestOwnerGroup key={owner.inbox} owner={owner} open={open}
              onReminders={() => setOpen({ kind: 'reminders', owner: owner.inbox })}
              onOpen={(bot, chat, shared, call) => setOpen({ kind: 'chat', owner: owner.inbox, bot: bot.id, chat, shared, call, key: Date.now() })} />
          ) : (
            <div key={owner.inbox} className="guest-owner">
              <h2>{t('Shared by {owner}', { owner: ownerLabel(owner.ownerName) })}</h2>
              <p className="hint">{t('Finishing your join…')}</p>
            </div>
          ))}
        </div>
        <button className={`guest-settings-button${open?.kind === 'settings' ? ' selected' : ''}`} type="button" onClick={() => setOpen({ kind: 'settings' })}>
          <Icon name="settings" />{t('Settings')}
        </button>
      </aside>
      <main className="guest-main">
        {open?.kind === 'settings' ? (
          <GuestSettings owners={owners} insideFullApp={insideFullApp} onConnectOwn={onConnectOwn} onJoinAnother={onJoinAnother} />
        ) : open?.kind === 'reminders' && shown && shown.joined && shown.features?.includes('reminders') ? (
          <GuestReminders owner={shown} />
        ) : open?.kind === 'chat' && shown && shownBot ? (
          <GuestChat key={`${open.owner}:${open.key}:${shownBot.share ?? ''}`} owner={shown} bot={shownBot} chat={open.chat} shared={open.shared} call={open.call}
            onChat={(chat) => setOpen((now) => (now?.kind === 'chat' && now.key === open.key && now.owner === open.owner ? { ...now, chat } : now))}
            onClosed={() => setOpen(now => now?.kind === 'chat' && now.key === open.key && now.owner === open.owner ? null : now)} />
        ) : (
          <div className="guest-empty"><p className="hint">{owners.some((o) => o.joined && o.bots.length)
            ? t('Pick an agent to chat with.')
            : owners.some((o) => o.joined) ? noBotsSharedAnyNote() : t('Finishing your join…')}</p></div>
        )}
      </main>
    </div>
  )
}

/** One owner's bots and the chosen bot's chats, read again when the bot changes or a chat opens. */
function GuestOwnerGroup({ owner, open, onOpen, onReminders }: {
  owner: GuestOwner
  open: Open
  onOpen: (bot: GuestBotRow, chat: string | null, shared: boolean, call?: GuestCallKind) => void
  onReminders: () => void
}) {
  const [picked, setPicked] = useState<string | null>(null)
  const bot = owner.bots.find((b) => b.id === picked) ?? owner.bots[0]
  const [chats, setChats] = useState<GuestChatEntry[]>([])
  const [failed, setFailed] = useState<string | null>(null)
  const [dismissed, setDismissed] = useState<Set<string>>(() => new Set())
  const turns = useGuestTurns(owner.inbox)
  useDayAndZone()
  // Read again after a reply (the bot may have set one), one that came round, and on leaving the list.
  const closed = [...turns.values()].filter((row) => isClosed(row.snapshot.state)).length
  const reminderSummary = useGuestReminderSummary(owner, `${closed}:${owner.reminders?.at(-1)?.id ?? ''}:${open?.kind === 'reminders'}`)
  const openChat = open?.kind === 'chat' && open.owner === owner.inbox ? open.chat : undefined
  const cards = (owner.reminders ?? []).filter((card) => !dismissed.has(card.id)).slice().reverse()
  async function dismiss(card: GuestReminderCard) {
    setDismissed((now) => new Set(now).add(card.id))
    await dismissGuestReminder(owner.inbox, card.id)
  }

  // The owner's bots now, so one they add or take back shows without another invite (main tells every window).
  useEffect(() => { void window.conduit.guest.bots(owner.inbox) }, [owner.inbox])

  const botId = bot?.id
  const botName = bot?.name ?? ''
  useEffect(() => {
    // Another bot: the last one's chats go at once, and a list still on its way for it is dropped.
    setChats([])
    setFailed(null)
  }, [botId])
  const load = useCallback(async (current: { stale: boolean }) => {
    if (!botId) return
    const outcome = await window.conduit.guest.chats(owner.inbox, botId)
    if (current.stale) return
    if (outcome.ok) {
      setChats(outcome.value)
      setFailed(null)
    } else setFailed(requestErrorMessage(outcome.code, botName, owner.ownerName))
  }, [owner.inbox, owner.ownerName, botId, botName])
  useEffect(() => {
    const current = { stale: false }
    void load(current)
    return () => { current.stale = true }
  }, [load, openChat])

  return (
    <div className="guest-owner">
      <h2>{t('Shared by {owner}', { owner: ownerLabel(owner.ownerName) })}</h2>
      <GuestBotFaces bots={owner.bots} owner={owner.joined ? owner.inbox : undefined} selected={bot?.id} onPick={(b) => setPicked(b.id)} />
      {bot && owner.features?.includes('reminders') ? (
        <button className={`guest-row${open?.kind === 'reminders' && open.owner === owner.inbox ? ' selected' : ''}`} type="button" onClick={onReminders}>
          <span className="guest-row-title">{t('Reminders')}</span>
          <span className="guest-row-meta guest-reminders-summary">{reminderSummary}</span>
        </button>
      ) : null}
      {cards.map((card) => {
        const cardBot = owner.bots.find((b) => b.id === card.bot) ?? { id: card.bot, name: card.bot }
        const meta = `${cardBot.name} · ${instantTimeText(card.due)}`
        const openCard = card.chat ? () => onOpen(cardBot, card.chat!, false) : undefined
        return (
          <div key={card.id} className="guest-reminder-card">
            {openCard ? (
              <button type="button" className="guest-reminder-card-open" onClick={openCard}>
                <span className="guest-reminder-card-words">{card.text}</span>
                <span className="guest-reminder-card-meta">{meta}</span>
              </button>
            ) : (
              <div className="guest-reminder-card-body">
                <span className="guest-reminder-card-words">{card.text}</span>
                <span className="guest-reminder-card-meta">{meta}</span>
              </div>
            )}
            <button type="button" className="secondary guest-reminder-done" onClick={() => void dismiss(card)}>{t('Done')}</button>
          </div>
        )
      })}
      {bot ? (
        <>
          <div className="guest-chats-title">{t('Chats with {bot}', { bot: bot.name })}</div>
          <button className="guest-row" type="button" onClick={() => onOpen(bot, null, false)}>
            <Icon name="plus" />{t('New chat')}
          </button>
          <button className="guest-row" type="button" onClick={() => onOpen(bot, null, false, 'classic')}>
            <Icon name="phone" />{t('Call {bot}', { bot: bot.name })}
          </button>
          {bot.live ? <button className="guest-row" type="button" onClick={() => onOpen(bot, null, false, 'live')}>
            <Icon name="phone" />{t('Live call with {bot}', { bot: bot.name })}
          </button> : null}
          {chats.map((row) => (
            <button key={row.id} type="button" className={`guest-row${openChat === row.id ? ' selected' : ''}`} onClick={() => onOpen(bot, row.id, !row.mine)}>
              <span className="guest-row-title">{row.title || t('New chat')}</span>
              <span className="guest-row-meta">
                {startedBy(row, owner.ownerName)}
                {!row.mine ? <span className="guest-chip">{t('Shared with {owner}', { owner: ownerLabel(owner.ownerName) })}</span> : null}
              </span>
            </button>
          ))}
          {failed ? <p className="hint">{failed}</p> : null}
        </>
      ) : <p className="hint">{noBotsSharedNote(owner.ownerName)}</p>}
    </div>
  )
}

const THEMES: ThemeChoice[] = ['dark', 'light', 'system']
const themeTitle = (theme: ThemeChoice) => (theme === 'dark' ? t('Dark') : theme === 'light' ? t('Light') : t('System'))

export function GuestSettings({ owners, insideFullApp, onConnectOwn, onJoinAnother }: {
  owners: GuestOwner[]
  insideFullApp: boolean
  onConnectOwn?: () => void
  onJoinAnother: () => void
}) {
  const theme = useValue($themeChoice)
  const [leaveFailed, setLeaveFailed] = useState<string | null>(null)
  async function leave(owner: GuestOwner) {
    if (!(await ask(leaveQuestion(owner.ownerName), { confirm: t('Leave'), destructive: true }))) return
    setLeaveFailed(null)
    // This computer couldn't forget the record (its file is locked, say): the row stays, and says so.
    const outcome = await window.conduit.guest.leave(owner.inbox).catch(() => ({ ok: false as const, code: 'unavailable' }))
    if (!outcome.ok) setLeaveFailed(owner.inbox)
  }
  return (
    <div className="guest-settings">
      <h1>{t('Settings')}</h1>
      {!insideFullApp ? (
        <section className="pset-section">
          <h2>{t('Appearance')}</h2>
          <div className="segmented" role="group" aria-label={t('Theme')}>
            {THEMES.map((choice) => (
              <button key={choice} type="button" aria-pressed={theme === choice} onClick={() => chooseThemeMode(choice)}>{themeTitle(choice)}</button>
            ))}
          </div>
        </section>
      ) : null}
      <section className="pset-section">
        <h2>{t('Shared with you')}</h2>
        {owners.map((owner) => (
          <div key={owner.inbox} className="guest-settings-owner">
            <div>
              <div>{ownerLabel(owner.ownerName)}</div>
              <div className="hint">{owner.bots.length ? owner.bots.map((b) => b.name).join(', ') : noBotsSharedNote(owner.ownerName)}</div>
            </div>
            <button className="secondary danger" type="button" onClick={() => void leave(owner)}>{leaveTitle(owner.ownerName)}</button>
            <p className="hint">{leaveNote(owner.ownerName)}</p>
            {owner.joined && owner.bots.length && owner.features?.includes('push') ? (
              <label className="guest-settings-notify">
                <input type="checkbox" checked={owner.notify !== false} onChange={(event) => void window.conduit.guest.setNotify(owner.inbox, event.target.checked)} />
                <span>
                  {t('Notifications')}
                  <span className="hint"> {notifyCaption(owner.bots.map((b) => b.name))}</span>
                </span>
              </label>
            ) : null}
            {leaveFailed === owner.inbox ? <p className="error-text">{t('Couldn’t save that change. Try again.')}</p> : null}
          </div>
        ))}
      </section>
      <section className="pset-section">
        <button className="secondary" type="button" onClick={onJoinAnother}>{t('Join another invite')}</button>
        {!insideFullApp && onConnectOwn ? (
          <button className="link-button" type="button" onClick={onConnectOwn}>{t('Have your own Hermes? You can connect it too.')}</button>
        ) : null}
      </section>
    </div>
  )
}
