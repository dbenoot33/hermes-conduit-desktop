import { useDashboardProfiles } from '../state/useDashboardProfiles'
import { glyphs, shortcutFor } from '../state/shortcuts'
import { pressRecord } from '../state/recordKey'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ConnectionStatus, QuickAskWords } from '@shared/ipc'
import { forgetReplacedChat, noteReplacedChat } from '../state/newChatReset'
import { useChat } from '../state/useChat'
import { useTranscript } from '../state/transcriptStore'
import { useTurnSurfaceHost } from '../state/useTurnSurfaceHost'
import { setPictureHost } from '../state/gatewayPictures'
import { useRequests } from '../state/useNeedsYou'
import { Composer } from './Composer'
import { Transcript, prefillRequest } from './Transcript'
import { ReviewChatContext } from './ReviewChanges'
import { CardChatContext, useCardChat, useCardTapCapabilities } from '../state/cardActions'
import { t } from '@shared/i18n'
import type { QuoteRequest } from '../state/quote'
import { looksLikeSlashCommand } from '../state/slash'
import { useCommands } from '../state/useCommands'
import { dataUrlBlob } from '../state/callPicture'
import { tell } from '../state/dialogs'
import { CHAT_WINDOW_LIMIT } from '@shared/chatWindows'
import { gateway } from '../gateway'
import { useBots } from '../state/useBots'
import { parseProjects, type Project } from '../state/projects'
import { newChatProjects, projectFor } from '../state/projectFolders'
import { aimedPlace, handedNext, keepQuickAskPlace, keptQuickAskPlace, placeStillThere, type QuickAskPlace } from '../state/quickAskPlace'
import { measurePickerChip } from '../state/quickAskPicker'
import { popOutRequest } from '../state/chatLineage'
import { HeaderMenu, useHeaderMenu, type HeaderMenuItem } from './HeaderMenu'
import { confirmGatewayRestart } from './HostActions'
import { useQuoteDesk } from '../state/quoteDesk'

/**
 * The quick ask window: one field to ask Hermes something from anywhere,
 * the reply streaming under it, and the chat it made a click away in the
 * main window or a window of its own. Before the first message its chip picks
 * the bot and the project (desktop#999), kept for the next Quick Ask. Esc
 * hides it (or stops a running turn first).
 */
/** The quick window's padding above and below the field (.quick). */
const QUICK_PADDING = 16

/**
 * The quick window's Esc (issues 1757, 1789): a modal sheet over the chat, such as a review's file in the
 * Folder's editor, answers Esc itself, so the window stays; so does a running turn and the open bot menu.
 * Answers whether this key hides the window, and looks the sheet up only when Esc arrives, never on every
 * keydown the window sees.
 */
export function quickAskKey(event: KeyboardEvent, state: { running: boolean; pickerOpen: boolean }): boolean {
  if (event.key !== 'Escape' || state.running || state.pickerOpen) return false
  if (document.querySelector('[role="dialog"][aria-modal="true"]')) return false
  event.preventDefault()
  return true
}

/** Voice Control's question on its way to a new chat, past the one shown before it (onNew draws the chat again). */
let handed: QuickAskWords | null = null

export function QuickAsk() {
  const [status, setStatus] = useState<ConnectionStatus | null>(null)
  const [round, setRound] = useState(0)

  useEffect(() => {
    const off = window.conduit.onStatus(setStatus)
    void window.conduit.status().then(s => setStatus(current => current ?? s))
    return off
  }, [])

  if (!status) return <div className="quick" />
  if (status.phase === 'locked') {
    return (
      <div className="quick">
        <div className="quick-empty">{t('Unlock CollaborativeIA in its window first.')}</div>
      </div>
    )
  }
  if (status.phase === 'signed-out' || !status.url) {
    return (
      <div className="quick">
        <div className="quick-empty">{t('Sign in to Hermes in the CollaborativeIA window first.')}</div>
      </div>
    )
  }
  // Every new question shares one draft key, so a /new before it that never sent isn't this one's.
  const onNew = () => {
    forgetReplacedChat(undefined)
    setRound(r => r + 1)
  }
  return <QuickChat key={`${round}-${status.url}`} status={status} onNew={onNew} />
}

function QuickChat({ status, onNew }: { status: ConnectionStatus; onNew: () => void }) {
  const connected = status.phase === 'open'
  // This window's sends report where they came from on the dashboard it shows.
  useTurnSurfaceHost(status.phase, status.url)
  // Pictures are kept per dashboard here too: this window outlives a switch (desktop#222).
  setPictureHost(status.url ?? '')
  useDashboardProfiles(status.phase, status.url)
  const host = status.url ?? ''
  // The bot and project the question starts in, as last picked here.
  const [place, setPlace] = useState<QuickAskPlace>(() => keptQuickAskPlace(host))
  const pick = (next: QuickAskPlace) => {
    setPlace(next)
    keepQuickAskPlace(host, next)
  }
  const { bots } = useBots(connected, host, { withSessions: false })
  const [projects, setProjects] = useState<{ profile?: string; list: Project[] } | null>(null)
  const { transcriptStore, chat, loading, error, send, stop, command } = useChat(null, place.profile, status.sessionAuthority === true, connected, false, place.folder, host)
  const transcript = useTranscript(transcriptStore)
  const requests = useRequests()
  const openRequests = requests.filter(r => r.sessionId && r.sessionId === chat.liveId)
  // A review card here lists what its review changed (issue 1757); kept while the chat's ids stand.
  const reviewChatIds = [chat.storedId, chat.liveId].filter((id): id is string => !!id)
  const reviewChatKey = reviewChatIds.join('\n')
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const reviewChat = useMemo(() => ({ profile: place.profile || 'default', sessionIds: reviewChatIds }), [place.profile, reviewChatKey])
  // A card's send and tap buttons (hermes-conduit issue 1946): from this question, while Hermes is free and the field empty.
  const [drafting, setDrafting] = useState(false)
  const cardTaps = useCardTapCapabilities(connected, host)
  const cardSend = useCallback(async (text: string) => (await send(text, [])) !== false, [send])
  const cardChat = useCardChat(
    reviewChatIds.length
      ? { host, profile: place.profile || 'default', sessionIds: [...new Set(reviewChatIds)], canSend: connected && !transcript.running && !drafting, ...cardTaps, send: cardSend }
      : null
  )
  const [shown, setShown] = useState(0)
  const running = useRef(false)
  /** The bot and project menu is open: Esc closes it alone, not the window. */
  const pickerOpen = useRef(false)
  const pane = useRef<HTMLDivElement>(null)
  running.current = transcript.running

  const [quote, setQuote] = useState<QuoteRequest | null>(null)
  // A question said to Voice Control, sent once its bot and project are the ones picked here. When it can't be sent to
  // them, it's left in the field instead of going to another bot.
  const [asked, setAsked] = useState<{ words: QuickAskWords; aimed: boolean } | null>(null)
  useEffect(() => {
    if (!handed) return
    const words = handed
    handed = null
    setAsked({ words, aimed: false })
  }, [])
  useEffect(() => {
    if (!asked || !connected) return
    const { text, profile, folder } = asked.words
    const next = handedNext(asked.words, place, asked.aimed)
    if (next === 'pick') {
      setAsked({ ...asked, aimed: true })
      pick({ ...(profile ? { profile } : {}), ...(folder ? { folder } : {}) })
      return
    }
    setAsked(null)
    const keep = () => setQuote(prefillRequest(text, 'Hermes'))
    if (next === 'keep') return keep()
    void send(text, []).then(went => went === false && keep(), keep)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- pick keeps what it sets
  }, [asked, connected, place, send])

  // Opened from a popped-out pet: it asks that pet's bot, a new question if this one already started with another.
  const aimRef = useRef({ place, bots, started: false })
  // The aim is taken from the main process, as it shows and as this page first mounts (a window just made).
  useEffect(() => {
    const takeAim = () =>
      void window.conduit.quickAskAim?.().then(profile => {
        if (!profile) return
        const now = aimRef.current
        const next = aimedPlace(now.place, profile, now.bots)
        if (!next) return
        if (!now.started) return pick(next)
        keepQuickAskPlace(host, next)
        onNew()
      })
    const takeWords = () =>
      void window.conduit.quickAskWords?.().then(words => {
        if (!words) return
        handed = words
        // Always a chat of its own: the one shown may be another bot's, or still answering.
        onNew()
      })
    takeAim()
    takeWords()
    return window.conduit.onQuickAskShown(() => {
      setShown(n => n + 1)
      takeAim()
      takeWords()
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reads the latest through aimRef
  }, [])

  useEffect(() => {
    const mac = window.conduit.platform === 'darwin'
    const onKey = (event: KeyboardEvent) => {
      if (quickAskKey(event, { running: running.current, pickerOpen: pickerOpen.current })) {
        window.conduit.hideQuickAsk()
      } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'n') {
        event.preventDefault()
        onNew()
      } else if (!mac && shortcutFor(event, false) === 'record') {
        // Ctrl+Shift+R records in Quick Ask's composer, as in a chat window (issue 1173).
        event.preventDefault()
        pressRecord()
      }
    }
    window.addEventListener('keydown', onKey)
    // On a Mac the Chat menu's Record arrives as its command, sent here while Quick Ask is in front.
    const offMenu = window.conduit.onMenu(action => {
      if (action === 'record') pressRecord()
    })
    return () => {
      window.removeEventListener('keydown', onKey)
      offMenu()
    }
  }, [onNew])

  const started = transcript.items.length > 0
  aimRef.current = { place, bots, started }
  // The profile's projects, read before the first message.
  useEffect(() => {
    if (started || !connected) return
    let live = true
    gateway
      .rpc('projects.tree', place.profile ? { preview_limit: 0, profile: place.profile } : { preview_limit: 0 })
      .then(response => live && setProjects({ profile: place.profile, list: newChatProjects(parseProjects(response, place.profile)) }))
      .catch(() => {})
    return () => {
      live = false
    }
  }, [started, connected, place.profile])
  const projectList = projects && projects.profile === place.profile ? projects.list : null
  // A bot or project gone since it was picked: back to the main bot, or no project.
  useEffect(() => {
    if (started) return
    const still = placeStillThere(place, bots, projectList?.map(p => p.path ?? '') ?? null)
    if (still !== place) pick(still)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- pick keeps what it sets
  }, [started, bots, projectList])
  const choices = (bots ?? []).filter(bot => !bot.hidden)
  const shownBot = choices.find(bot => (place.profile ? bot.name === place.profile : bot.isDefault))
  const shownProject = projectFor(place.folder, projectList)
  const projectLabel = shownProject?.title ?? (place.folder ? place.folder.split(/[\\/]/).filter(Boolean).pop() ?? place.folder : t('No project'))
  // The chip's menu opens in a window grown to hold it, then the window goes back to the field.
  const menu = useHeaderMenu()
  pickerOpen.current = !!menu.open
  const [picking, setPicking] = useState(false)
  const pendingPick = useRef<(() => void) | null>(null)
  useEffect(() => () => pendingPick.current?.(), [])
  const wasOpen = useRef(false)
  useEffect(() => {
    if (menu.open) wasOpen.current = true
    else if (wasOpen.current) {
      wasOpen.current = false
      setPicking(false)
    }
  }, [menu.open])
  const openPicker = () => {
    if (menu.open) return menu.setOpen(null)
    const at = () => {
      const chip = pane.current?.querySelector('.project-chip')?.getBoundingClientRect()
      if (chip) menu.setOpen({ x: chip.left, y: chip.top - 6, above: true })
    }
    setPicking(true)
    // Once the window has grown to the menu's height, where the chip now is; a hide or a new question first drops it.
    pendingPick.current?.()
    const cancel = measurePickerChip(window, {
      ready: () => document.visibilityState === 'visible' && document.hasFocus(),
      measure: at,
      drop: () => setPicking(false)
    })
    pendingPick.current = () => {
      cancel()
      pendingPick.current = null
    }
  }
  const pickItems: HeaderMenuItem[] = [
    ...(choices.length > 1
      ? [
          {
            key: 'bot',
            label: `${t('Agent')}: ${shownBot?.title ?? t('Hermes')}`,
            items: () =>
              choices.map(bot => ({
                key: bot.name,
                label: `${bot === shownBot ? '✓ ' : ''}${bot.title}`,
                onClick: () => pick(bot.isDefault ? {} : { profile: bot.name })
              }))
          }
        ]
      : []),
    { key: 'none', label: `${place.folder ? '' : '✓ '}${t('No project')}`, onClick: () => pick({ ...place, folder: undefined }) },
    ...(projectList ?? []).map(project => ({
      key: project.id,
      label: `${shownProject?.id === project.id ? '✓ ' : ''}${project.title}`,
      title: project.path,
      onClick: () => pick({ ...place, folder: project.path })
    }))
  ]
  const chipLabel = choices.length > 1 ? `${shownBot?.title ?? t('Hermes')} · ${projectLabel}` : projectLabel
  /** Its window is being opened, the chat list read first: the button waits for it. */
  const [popping, setPopping] = useState(false)
  /** The chat continues in a window of its own; Quick Ask starts fresh for the next question. */
  const popOut = async () => {
    if (!chat.storedId || popping) return
    setPopping(true)
    try {
      // A chat compacted while it lived here is filed under its lineage root: its window needs that
      // id, so a delete there unfiles the chat's category (issue 3658).
      const opened = await window.conduit.openChatWindow(
        await popOutRequest(gateway.http, { id: chat.storedId, profile: place.profile, title: chat.title, author: shownBot?.title })
      )
      if (!opened) {
        // Most likely every chat window is taken; the chat stays here meanwhile.
        void tell(t('Up to {count} chats can have windows of their own. Close one to open another.', { count: CHAT_WINDOW_LIMIT }))
        return
      }
      onNew()
      window.conduit.hideQuickAsk()
    } finally {
      setPopping(false)
    }
  }
  // Staged files need the taller window too.
  const [staged, setStaged] = useState(false)
  const quoteDesk = useQuoteDesk()
  const commands = useCommands(undefined, connected)
  // Before a reply, staged files grow the window only as far as the field
  // needs, so no empty space sits above them.
  const [fieldHeight, setFieldHeight] = useState(0)
  useEffect(() => {
    const field = pane.current?.querySelector('.composer-wrap')
    if (started || !staged || !field) return
    const measure = () => setFieldHeight(field.getBoundingClientRect().height + QUICK_PADDING)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(field)
    return () => observer.disconnect()
  }, [started, staged])
  useEffect(() => {
    window.conduit.setQuickAskExpanded(started || picking ? true : staged && fieldHeight ? fieldHeight : false)
  }, [started, picking, staged, fieldHeight])
  // Ask Hermes About Screen, as the phone's shortcut does: the screen under Quick ask, staged with the question.
  const [shot, setShot] = useState<{ id: number; files: File[] } | null>(null)
  const [capturing, setCapturing] = useState(false)
  const screenshot = async () => {
    setCapturing(true)
    const url = await window.conduit.screenshot().catch(() => null)
    setCapturing(false)
    if (!url) {
      void tell(t('CollaborativeIA couldn’t capture the screen. On a Mac, allow Screen Recording for CollaborativeIA in System Settings, then try again.'))
      return
    }
    const blob = dataUrlBlob(url)
    setShot(current => ({ id: (current?.id ?? 0) + 1, files: [new File([blob], 'Screenshot.png', { type: blob.type || 'image/png' })] }))
  }
  return (
    <div className={`quick${started ? ' started' : ''}`} ref={pane}>
      <div className="quick-head">
        <span className="quick-title">{chat.title || t('Ask Hermes')}</span>
        {started ? (
          <>
            <button className="link" onClick={onNew} title={t('New question')} data-tip-keys={glyphs('new-chat', window.conduit.platform === 'darwin')}>
              {t('New')}
            </button>
            {chat.storedId ? (
              <>
                <button className="link" onClick={() => void popOut()} disabled={popping}>
                  {t('Open in Its Own Window')}
                </button>
                <button className="link" onClick={() => window.conduit.openChat({ storedId: chat.storedId!, profile: place.profile, title: chat.title })}>
                  {t('Open in CollaborativeIA')}
                </button>
              </>
            ) : null}
          </>
        ) : null}
      </div>
      {started ? (
        <ReviewChatContext.Provider value={reviewChat}>
          <CardChatContext.Provider value={cardChat}>
            <Transcript state={transcript} loading={loading} error={error} requests={openRequests} onQuote={setQuote} quoteDesk={quoteDesk} />
          </CardChatContext.Provider>
        </ReviewChatContext.Provider>
      ) : null}
      <Composer
        placeholder={t('Ask Hermes anything…')}
        onDrafting={setDrafting}
        running={transcript.running}
        disabled={!connected}
        model={chat.model}
        project={started ? undefined : { label: chipLabel, open: !!menu.open, onPick: openPicker }}
        onSend={(text, attachments, extras) => {
          if (!looksLikeSlashCommand(text) || attachments.length) return send(text, attachments, undefined, extras).then(went => went !== false)
          // A command that never ran gives its words back to the field.
          return command(text, commands).then(outcome => {
            if (outcome.kind === 'new') {
              onNew()
              noteReplacedChat(undefined, chat.liveId) // After onNew, which forgets the last one.
            }
            else if (outcome.kind === 'prefill') setQuote(prefillRequest(outcome.text, 'Hermes'))
            // Quick Ask has no Settings: it asks in place, as a chat window does.
            else if (outcome.kind === 'restart') void confirmGatewayRestart(status.url ?? '')
            return outcome.kind !== 'unsent'
          })
        }}
        commands={commands}
        onStop={() => void stop()}
        focusKey={`quick-${shown}`}
        draftKey="quick"
        canAttach
        voice={{}}
        dropZone={pane}
        onStagedChange={setStaged}
        quote={quote}
        quoteDesk={quoteDesk}
        stageFiles={shot}
        screenshot={{ take: () => void screenshot(), capturing }}
      />
      {started ? null : <HeaderMenu menu={menu} items={pickItems} />}
    </div>
  )
}
