import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { t } from '@shared/i18n'
import type { ChatWindowRequest, ConnectionStatus, DockedCallStart } from '@shared/ipc'
import { confirmGatewayRestart } from './HostActions'
import { askRestart, onRestartAsked } from '../state/hostActions'
import { showBackgroundOf } from '../state/background'
import type { SendExtras } from '../state/voice'
import { RING_FRESH_MS, usePlanLimits } from '../state/planLimits'
import { setKeptAnswersHost } from '../state/keptAnswers'
import { approvalMark } from '../state/approvalMode'
import { pinDecision } from '../state/chatWindowPin'
import { useChatDisplay } from '../state/display'
import { useBusyMode } from '../state/busyMode'
import { useBots } from '../state/useBots'
import { allBots, currentBotProfile } from '../state/bots'
import { useDashboardProfiles } from '../state/useDashboardProfiles'
import { useChat } from '../state/useChat'
import { useRequests, useWaiting } from '../state/useNeedsYou'
import { askedInChat, rowCards } from '../state/needsYou'
import { useCommands } from '../state/useCommands'
import { useAgents } from '../state/useAgents'
import { useChatTasks } from '../state/useChatTasks'
import { chatsOpened } from '../state/chatOpens'
import type { ChatTask } from '../state/chatTasks'
import { useReplySpeeds } from '../state/useReplySpeeds'
import { useFollowUps, usePredictions } from '../state/usePredictions'
import { chatDraft, draftStoreKey } from '../state/composerDrafts'
import { giveBackQueueWords } from '../state/queueReturn'
import { openElsewhereMessage, owner } from '../state/chatTakeover'
import { mentionCandidates, withMentionNote, withoutMentionNote } from '../state/botMentions'
import { orderedBots, useSavedBotOrder } from '../state/botOrder'
import { clearExpired, useExpiredQuestions } from '../state/expiredQuestions'
import { botChatResetRefused, looksLikeSlashCommand, SEND_REFUSED, sendDidNotGo } from '../state/slash'
import { cleanTitle } from '../state/text'
import { notificationsEnabled, placedNotification, requestNotification, showSpec, turnNotification, TurnReplies, type NotificationSpec } from '../state/notifications'
import { chatReadIds, closeCompletionNotificationsForSessions, reconcileWaitingNotifications, trackNotification, waitingListIds } from '../state/notificationTracking'
import { reportNotificationRead, useNotificationClears } from '../state/notificationClears'
import { normalizeHost, notificationScope, profileKey } from '../state/notificationScope'
import { readMuted } from '../state/chatMute'
import { turnDecision } from '../state/quietTurns'
import { gateway, shownHostHttp } from '../gateway'
import { popOutRequest } from '../state/chatLineage'
import type { StagedAttachment } from '../state/attachments'
import { CHAT_WINDOW_LIMIT, chatWindowTitle } from '@shared/chatWindows'
import { Composer } from './Composer'
import { ModelPicker } from './ModelPicker'
import { ContextPanel } from './ContextPanel'
import { LiveTranscript, prefillRequest, quoteRequest, revealMessage } from './Transcript'
import { useTranscriptValue } from '../state/transcriptStore'
import { useChatOnScreen } from '../state/chatOnScreen'
import type { QuoteRequest } from '../state/quote'
import { PlanDock } from './PlanDock'
import { chatPlan } from '../state/plan'
import { BackgroundWorkDock } from './BackgroundWorkDock'
import { ControlDock } from './ControlDock'
import { DockMotion } from './DockMotion'
import { ChatQueueDock } from './ChatQueueDock'
import { LiveWorkDock } from './LiveWorkDock'
import { ChatCheckLine } from './ChatCheckLine'
import { useLiveWork } from '../state/useLiveWork'
import { ConnectionActionsContext } from './ConnectionCardView'
import { useReplyFace } from './BotsHome'
import { AskedQuestionBar, WorkPanel } from './WorkPanel'
import { usePanelFocus, useWorkWayBack } from '../state/sectionFocus'
import { useKeptBeside } from '../state/useKeptBeside'
import { useChatCall } from './ChatCall'
import { ChatHeader } from './ChatHeader'
import { Icon } from './icons'
import { useWindowChatMenu } from '../state/useWindowChatMenu'
import { chatCategoryNames, useChatCategories } from '../state/chatCategories'
import { ManageCategoriesSheet, promptDeleteChatCategory, promptRenameChatCategory } from './ManageCategoriesSheet'
import { PanelTabs, workCount, type PanelTab } from './PanelTabs'
import { botPanelKey, readBotPanelTab, writeBotPanelTab } from '../state/botPanelTab'
import { ArtifactsPanel } from './ArtifactsPanel'
import { FilesPanel } from './FilesPanel'
import { ColumnDivider } from './ColumnDivider'
import { SharedBrowserPanel } from './SharedBrowser'
import { BrowserElsewhere } from './BrowserElsewhere'
import { browserHeaderButton, useBrowserOpens } from '../state/browserButton'
import { BROWSER_COLUMN, askedDraft, browserBounds, shownBrowserWidth, useAwayBrowsers, useChatBrowser } from '../state/sharedBrowser'
import { FileLinks } from './Markdown'
import { ReviewChatContext } from './ReviewChanges'
import { CardChatContext, useCardChat, useCardTapCapabilities } from '../state/cardActions'
import { LivePagesContext, type LivePagesHere } from './LivePages'
import { WorkLinks, type WorkLinkActions } from './WorkLinkCard'
import { openWorkLink } from '../state/workLinks'
import { readChatAhead } from '../state/readAhead'
import { makeBranch } from '../state/makeBranch'
import { useWork } from '../state/useWork'
import { holdPanelChat } from '../state/panelChat'
import { shownTitle, type WorkItem } from '../state/work'
import { pathForDraft } from '../state/workspace'
import { useLinkOpener } from '../state/linkOpener'
import { useRevealRow } from '../state/revealRow'
import { PANEL_COLUMN, clampWidth, readWidth, shownWindowPanelWidth, writeWidth } from '../state/columnWidths'
import { screenKey } from '@shared/screenWindows'
import { useHostChatState } from '../state/pluginHostState'
import { awaitingResponse } from '../state/transcript'
import { useChatFolder } from './ChatFolder'
import { glyphs, shortcutFor } from '../state/shortcuts'
import { useQuoteDesk } from '../state/quoteDesk'
import { useSeesBotChat } from '../state/botsUnread'
import { isBotChatTitle } from '../state/botChatTitle'
import { showDashboard } from '../state/guestOver'

const pageWatched = () => window.conduit.pageWatched()
const muteHttp = (method: 'GET' | 'PUT', path: string, body?: unknown) => gateway.http(method, path, body)

/** Where no window says (a chat window of its own): the page card asks the host itself, and has no list to go to. */
const NO_LIVE_PAGES: LivePagesHere = { served: null }

/** What the main window's side panel offers a chat it draws (`ChatScreen`'s `place`). */
export interface PanelPlace {
  /** Back to the Work panel's list (a workstream opened in the panel's place, issue 3771). */
  onBack?: () => void
  /** Opens this chat in the main chat column, in its Bot Chat's place (a workstream in the panel). */
  onOpenChat?: () => void
  /** A chat a reply's card, a link or a branch names, opened in the main window (its column, or beside). */
  onOpenLinked?: (sessionId: string, title?: string, options?: { profile?: string; workstream?: boolean; botChat?: boolean }) => void
  /** This chat brought forward in the main window (a notification's click). */
  onShow?: () => void
  /** Moves this chat to a window of its own (the beside pane). */
  onOpenInWindow?: () => void
  /** Swaps this chat with the one in the main column (the beside pane). */
  onSwap?: () => void
  /** Closes the beside pane. */
  onClose?: () => void
  /** A file path a reply names, opened in the main window's Folder (the pane has none of its own). */
  onRevealFile?: (path: string) => void
  /** A chat task opened in the Tasks section. */
  onOpenTask?: (task: ChatTask) => void
  /** The chat's folder moved: the main window's project tree reads again. */
  onMoved?: () => void
  /** What the main window knows of Live Pages on this dashboard. */
  livePages?: LivePagesHere
  /** The work list the pane's checklist comes from (the main window's, so the pane and the list share one read). */
  work?: ReturnType<typeof useWork>
}

/** The chat kept beside the open one, or opened in its Bot Chat's Work panel. */
export interface BesideChat {
  id: string
  profile?: string
  title?: string
}

/** The main window's connection as the panel's chat sees it. */
const panelStatus = (host: string, connected: boolean, sessionAuthority: boolean): ConnectionStatus => ({
  phase: connected ? 'open' : 'signed-out',
  url: host,
  sessionAuthority
})

/**
 * A chat in the main window's side panel: the chat kept beside the one on
 * screen (Open Beside, all-live stage 2) or a workstream in its Bot Chat's
 * Work panel (issue 3771, the phone's mockup A, with Back to the work list
 * and Open Chat in place of Swap and Close). It is no renderer of its own:
 * it draws `ChatScreen`, the chat window's screen — the same components and
 * props as the main chat column (cards, tool steps, approvals and questions,
 * the tasks line above the composer, the docks, the composer) — narrowed by
 * the column's width alone.
 */
export function BesideChatPane({
  chat,
  host,
  sessionAuthority,
  connected,
  onBack,
  onOpenChat,
  onSwap,
  onClose,
  onOpenInWindow,
  onOpenLinked,
  onRevealFile,
  onOpenTask,
  onMoved,
  livePages,
  work
}: {
  chat: BesideChat
  /** The dashboard it's on. */
  host: string
  sessionAuthority: boolean
  connected: boolean
  onSwap?: () => void
  onClose?: () => void
  onOpenInWindow?: () => void
  /** A workstream in its Bot Chat's Work panel (issue 3771): Back to the work list and Open Chat stand for Swap and Close. */
  onBack?: () => void
  onOpenChat?: () => void
  /** A chat a card, a link or a branch names, opened in the main window. */
  onOpenLinked?: PanelPlace['onOpenLinked']
  /** A file path a reply names, opened in the main window's Folder. */
  onRevealFile?: PanelPlace['onRevealFile']
  onOpenTask?: (task: ChatTask) => void
  /** A move landed: the main window's project tree reads again. */
  onMoved?: () => void
  livePages?: LivePagesHere
  /** The main window's work list, so the pane's checklist reads with the Work panel's (and polls once, not twice). */
  work?: ReturnType<typeof useWork>
}) {
  // A workstream in the Work panel stands in the list's place (Back and Open Chat); the beside pane keeps Swap and Close.
  const place: PanelPlace = onBack
    ? { onBack, onOpenChat, onOpenLinked, onRevealFile, onOpenTask, onMoved, livePages, work, onShow: onOpenChat }
    : { onSwap, onClose, onOpenInWindow, onOpenLinked, onRevealFile, onOpenTask, onMoved, livePages, work, onShow: onSwap ?? onClose }
  return (
    <aside className="ws-panel beside-chat" aria-label={chat.title || (onBack ? t('Chat') : t('Beside chat'))}>
      <ChatScreen chat={{ id: chat.id, profile: chat.profile, title: chat.title, host }} status={panelStatus(host, connected, sessionAuthority)} place={place} />
    </aside>
  )
}
/**
 * A chat's screen: its header, transcript (cards, tool steps, approvals and
 * questions), docks, plan and composer — the same screen wherever a chat is
 * drawn: in a chat window of its own (ChatWindow), another combined
 * dashboard's chat docked in the main window, or a chat in the main window's
 * side panel (`place`: a workstream in its Bot Chat's Work panel, or the chat
 * kept beside, issue 3771). The panel makes no second, smaller screen: same
 * components, same props, adapted only by the column's width (the chat
 * container queries) and by having no side panel of its own.
 */
export function ChatScreen({ chat: request, status, place }: { chat: ChatWindowRequest; status: ConnectionStatus; place?: PanelPlace }) {
  const embedded = !!place
  const connected = status.phase === 'open'
  const host = status.url ?? ''
  // Answers kept on this computer are per dashboard, as in the main window: the plan limits read (and keep) this one's.
  setKeptAnswersHost(host)
  // Only this chat's bot is drawn here: its name and face, not every bot's chats (desktop#292).
  // Read before the profile so a chat opened with a bot's title, or with the
  // key it had before a Hermes profile rename, sends the roster's current key.
  const roster = useBots(connected, host, { withSessions: false })
  const rosterAll = useMemo(() => allBots(roster), [roster.bots, roster.hidden])
  const profile = currentBotProfile(request.profile, rosterAll)
  const docked = request.docked === true
  useDashboardProfiles(status.phase, status.url)
  // A chat in a window of its own shows its bot's own background, if it has one (desktop#1265); a docked one is the main window's pane.
  useEffect(() => {
    if (!docked && !embedded) showBackgroundOf(host, profile ?? 'default')
  }, [docked, host, profile])
  const display = useChatDisplay(profile, connected, true)
  const busyMode = useBusyMode(profile, connected, true)
  const [goalActive, setGoalActive] = useState(false)
  const savedOrder = useSavedBotOrder(host)
  const bot = roster.bots?.find(b => b.name === (profile ?? 'default'))
  const face = useReplyFace(bot)
  const botTitle = bot?.title ?? request.author ?? 'Hermes'
  const {
    transcriptStore,
    chat,
    loading,
    chatOpening,
    switching,
    error,
    chatGone,
    send,
    stop,
    command,
    notice,
    setModel,
    setReasoning,
    setSpeed,
    setYolo,
    setApprovalMode,
    takeover,
    takeOver,
    respondConnection,
    reissueConnection,
    wakeConnection,
    queue,
    cancelQueued,
    editQueued,
    sendQueuedNow,
    steerQueued,
    interruptQueued,
    discardLost,
    resendLost,
    applyLiveWork,
    loadOlder,
    loadingOlder,
    olderRows,
    seekRow,
    react,
    liveSession,
    shownSession,
    noteCorrection,
    removeNote,
    setFolder,
    compressing,
    check,
    checkAgain
  } = useChat(request.fresh ? null : request.id, profile, status.sessionAuthority === true, connected, request.botChat === true, undefined, host, undefined, undefined, undefined, request.profile)
  // Hermes titles every Bot Chat "Bot Chat": a compacted one opened by an older id is still the bot's own (desktop#2586
  // leftovers). By the title Hermes gives as it opens, never the request's, which can be the chat's first message.
  const botChat = request.botChat === true || isBotChatTitle(chat.title)
  // A chat drawn in a window's side panel notifies from its own screen; the main window's notifier asks
  // state/panelChat.ts and stays quiet for it, so the same question isn't shown twice.
  useEffect(() => {
    if (!embedded) return
    return holdPanelChat([chat.liveId, chat.storedId, request.id])
  }, [embedded, chat.liveId, chat.storedId, request.id])
  // A turn of the chat running in the gateway, on hermes dashboard, and the gateway's queue (liveWork.ts).
  const liveWork = useLiveWork(chat.storedId ?? null, profile, connected && status.sessionAuthority !== true, useTranscriptValue(transcriptStore, state => state.running), queue.some(row => row.readOnly), applyLiveWork)
  // The transcript is drawn by LiveTranscript, so a streaming reply runs that, not this window, once a frame (desktop#212).
  const running = useTranscriptValue(transcriptStore, state => state.running)
  // Hermes Desktop's `awaitingResponse`: true from a send until the turn's first reply payload.
  const awaitingFirstReply = useTranscriptValue(transcriptStore, awaitingResponse)
  // The ring's dot: the chat's provider's plan limits (hermes-conduit issue 3847).
  const planLimits = usePlanLimits(profile, chat.provider, running, RING_FRESH_MS, connected, chatOpening)
  const plan = useTranscriptValue(transcriptStore, state => state.plan)
  // A reply in this window's chat sends the phone no push while a turn runs in it here (chatOnScreen.ts).
  // Docked in the main window, only while its pane is shown (dockedShown, below).
  const [dockedShown, setDockedShown] = useState(true)
  // A beside pane's /restart: a chat window has no Settings, so it asks here, as its own /restart does. In the
  // main window's side panel the main window hears the ask and opens Connection, as for its own chat.
  useEffect(() => {
    if (embedded) return
    return onRestartAsked(asked => void confirmGatewayRestart(asked))
  }, [embedded])
  useChatOnScreen(profile, [chat.liveId, chat.storedId], running, !embedded && (!docked || dockedShown), connected, host, docked ? pageWatched : undefined)

  // A Bot Chat goes by its bot's name: Hermes titles every one "Bot Chat".
  // A name given from this window's menu shows at once: Hermes sends no title for a rename.
  const [renamed, setRenamed] = useState<string | null>(null)
  const title = botChat ? botTitle : cleanTitle(renamed ?? (chat.title || request.title || '')) || t('Chat')
  useEffect(() => {
    if (!embedded && !docked) document.title = chatWindowTitle(title, botChat ? undefined : botTitle)
  }, [title, botTitle, botChat, docked, embedded])

  // A window Conduit reopened at launch (issue 931) whose chat didn't open (deleted since, or no longer there)
  // closes, and the main window says which and why. Once its chat has opened, a later error stays in the window.
  // A docked page's chat that isn't there tells the main window's pane, whose Needs you list drops its approval; a chat
  // in a window of its own tells the main process, which passes it to the main window for the same drop (issue 1300).
  useEffect(() => {
    if (embedded || !chatGone) return
    if (docked) window.conduit.dockedToPane('gone')
    else window.conduit.chatWindowGone(request.id, host)
  }, [docked, chatGone, request.id, host])
  const reopenSettled = useRef(!request.reopened)
  if (chat.liveId) reopenSettled.current = true
  useEffect(() => {
    if (embedded || reopenSettled.current || !error || loading) return
    reopenSettled.current = true
    window.conduit.chatWindowNotReopened(title, error)
    window.close()
  }, [error, loading, title])

  const requests = useRequests()
  // A question the bot asked here that waits past its turn, as in the main window.
  const waitingProfiles = useMemo(() => [profile ?? ''], [profile])
  const waiting = useWaiting(connected, waitingProfiles)
  // The chat's requests, and the questions the plugin relays drawn from their rows, as in the main window.
  const openRequests = useMemo(
    () => [
      ...requests.filter(r => r.sessionId && r.sessionId === chat.liveId),
      ...rowCards(waiting.rows, requests, profile, [chat.liveId, chat.storedId, request.id])
    ],
    [requests, chat.liveId, waiting.rows, profile, chat.storedId, request.id]
  )
  const askedHere = useMemo(
    () => askedInChat(waiting.rows, profile, [chat.storedId, request.id, chat.liveId]),
    [waiting.rows, profile, chat.storedId, request.id, chat.liveId]
  )
  const commands = useCommands(profile, connected, chatOpening)
  const delegates = useAgents(chat.liveId, connected, running, profile)
  const chatTasks = useChatTasks(chat.storedId ?? chat.liveId, profile, connected, running)
  const replySpeeds = useReplySpeeds(chat.storedId ?? chat.liveId, profile, connected, running)
  const mentionBots = useMemo(() => mentionCandidates(orderedBots(roster.bots ?? [], savedOrder), '', profile ?? 'default'), [roster.bots, savedOrder, profile])
  const connectionActions = useMemo(
    () => ({ respond: respondConnection, reissue: reissueConnection, wake: wakeConnection }),
    [respondConnection, reissueConnection, wakeConnection]
  )
  // A docked Pulse card's Do it leaves its words in the message box.
  const [quote, setQuote] = useState<QuoteRequest | null>(() => (request.draft ? quoteRequest({ draft: request.draft }) : null))
  const quoteDesk = useQuoteDesk()
  // Another card's Do it on the same docked chat points the page here again with new words, so they replace the box's.
  const firstRequest = useRef(request)
  useEffect(() => {
    if (request === firstRequest.current || !request.draft) return
    setQuote(quoteRequest({ draft: request.draft }))
  }, [request])
  const [sendNow, setSendNow] = useState(0)
  const [modelOpen, setModelOpen] = useState(false)
  const [contextOpen, setContextOpen] = useState(false)
  const pane = useRef<HTMLElement>(null)
  // Each finished turn and each output, so the control dock reads again as the main window's does.
  const [turnsDone, setTurnsDone] = useState(0)
  const wasRunning = useRef(false)
  useEffect(() => {
    if (wasRunning.current && !running) setTurnsDone(n => n + 1)
    wasRunning.current = running
  }, [running])
  const outputs = useTranscriptValue(transcriptStore, state => state.items.filter(item => item.kind === 'output').length)
  // A Bot Chat read here is read in the bots list's dots too (hermes-conduit issue 4349): up to now, as each reply
  // lands and when the window goes, so closing it before the main window's next roster read lights nothing.
  // Docked too, while it shows: the lists' activity times come from polls that can land after it's left.
  const shownItems = useTranscriptValue(transcriptStore, state => state.items.length)
  const seesBotChat = botChat && !!host && (!docked || dockedShown)
  useSeesBotChat(seesBotChat ? host : undefined, seesBotChat ? (profile ?? 'default') : undefined, !!shownSession, [shownItems, running], docked ? pageWatched : undefined)

  // The chat's id on its dashboard: a new chat's once Hermes has stored it.
  const chatId = request.fresh ? (chat.storedId ?? null) : (chat.storedId ?? request.id)
  // What Hermes Desktop plugins read of the chat on screen (plugins/sdk's host.state): this window's chat, as the main window writes its own.
  useHostChatState({
    profile: profile ?? 'default',
    focusedProfile: profile ?? 'default',
    connectionId: host,
    liveId: chat.liveId ?? null,
    storedId: chatId,
    cwd: chat.cwd ?? null,
    model: chat.model ?? null,
    running,
    awaitingFirstReply,
    usage: chat.usage ?? null
  }, !embedded)
  // The side panel, as the main window's (Eric, 2026-11-20, option C, softer): the bot's Work, In This Chat and the
  // chat's Files, where the chat has them, one open at a time.
  // It opens on the tab its bot was left on, here or in the main window, and a pick here is the bot's (Eric, 2026-12-05);
  // the Live Call shortcut's small call window opens with the panel closed.
  const panelBot = botPanelKey(host, profile)
  const [panelOpen, setPanelOpen] = useState<PanelTab | null>(() => (request.call === true ? null : (readBotPanelTab(panelBot) ?? null)))
  const lastTab = useRef<PanelTab>(panelOpen ?? 'work')
  const panelBotSeen = useRef(panelBot)
  useLayoutEffect(() => {
    if (!panelBot || panelBotSeen.current === panelBot) return
    panelBotSeen.current = panelBot
    const kept = readBotPanelTab(panelBot)
    if (kept === undefined) return
    if (kept) lastTab.current = kept
    setPanelOpen(kept)
  }, [panelBot])
  // The bot's work: a Bot Chat offers it, and a workstream's chat shows its status and its way back to the bot.
  // A workstream's chat reads it every few seconds too, so its Tasks line follows its checklist (desktop issue 1457).
  const [workstreamChat, setWorkstreamChat] = useState(false)
  // Open Beside can follow a session link to a different bot on this dashboard.
  const sharedWork = place?.work?.bot === (profile ?? 'default') ? place.work : undefined
  const ownWork = useWork(profile, connected, botChat || embedded || panelOpen === 'work' || workstreamChat, !sharedWork)
  const work = sharedWork ?? ownWork
  const openWorkItem = chatId ? work.snapshot?.items.find(item => item.kind === 'workstream' && item.sessionId === chatId) : undefined
  useEffect(() => setWorkstreamChat(!!openWorkItem), [openWorkItem])
  const workItem: WorkItem | undefined = openWorkItem ?? (chatId ? work.resolved?.find(item => item.kind === 'workstream' && item.sessionId === chatId) : undefined)
  const readResolvedWork = work.readResolved
  // A Bot Chat names resolved work too, and a workstream's chat may be resolved: the Resolved page has them.
  useEffect(() => {
    if (botChat || (chatId && work.snapshot && !openWorkItem)) readResolvedWork()
  }, [botChat, chatId, work.snapshot, openWorkItem, readResolvedWork])
  const workHere = botChat || !!workItem
  // The header's title: a workstream's own title, as in the main window's chat column.
  const headerTitle = workItem ? shownTitle(workItem) : title
  // A workstream opened from its Bot Chat's Work panel or a reply's link shows live in the panel's place,
  // keeping the Bot Chat open beside it with Back to the list (kept per chat for this session, as in App.tsx).
  const [workBeside, keepWorkBeside] = useKeptBeside<BesideChat>(host, chatId)
  const workWay = useWorkWayBack()
  // The bot's browser (Eric, 2026-11-29): its own tabs and sign-ins, per dashboard and profile, the same in every chat with it.
  const browserBot = useMemo(() => (host ? { host, profile: profile ?? 'default', botName: botTitle } : null), [host, profile, botTitle])
  // A chat window's own side panel; in the main window's side panel the pane IS the panel.
  const panelTabs: PanelTab[] = embedded
    ? []
    : [
        ...(workHere && (work.snapshot || work.error || workBeside) ? (['work'] as const) : []),
        ...(chatId ? (['chat'] as const) : []),
        ...(chat.cwd ? (['files'] as const) : []),
        ...(browserBot ? (['browser'] as const) : [])
      ]
  const shownTab = panelOpen && panelTabs.includes(panelOpen) ? panelOpen : null
  usePanelFocus(!!shownTab)
  // The header's Browser button, beside the chat or in its own window (desktop issue 1155).
  const browserOpens = useBrowserOpens()
  // A docked chat's browser opens beside it too: the main window says where the frame sits (desktop#1088).
  const openTab = useCallback((tab: PanelTab | null) => {
    if (tab) lastTab.current = tab
    setPanelOpen(tab)
    writeBotPanelTab(panelBot, tab)
  }, [panelBot])
  const togglePanel = () => openTab(shownTab ? null : panelTabs.includes(lastTab.current) ? lastTab.current : panelTabs[0]!)
  const togglePanelRef = useRef(togglePanel)
  togglePanelRef.current = togglePanel
  // The main window's Bots list opens a docked chat on its bot's Work list, whatever workstream was open in its place, and
  // asks again by the same page's new address, so a page still loading has it too.
  useLayoutEffect(() => {
    if (!request.work) return
    keepWorkBeside(null)
    openTab('work')
  }, [request.work])
  // ⌘⇧B (Ctrl+Shift+B) toggles a chat window's side panel, as the main window's; a pane without one ignores it.
  useEffect(() => {
    if (embedded) return
    const mac = window.conduit.platform === 'darwin'
    const onKey = (event: KeyboardEvent) => {
      if (mac || shortcutFor(event, false) !== 'toggle-side-panel') return
      event.preventDefault()
      togglePanelRef.current()
    }
    window.addEventListener('keydown', onKey)
    const offMenu = window.conduit.onMenu(action => {
      if (action === 'toggle-side-panel') togglePanelRef.current()
    })
    return () => {
      window.removeEventListener('keydown', onKey)
      offMenu()
    }
  }, [embedded])
  const sendRef = useRef<((text: string) => Promise<unknown>) | null>(null)
  // A bot whose browser task goes on in this window while its chat is off screen.
  const awayBrowsers = useAwayBrowsers()
  const chatBrowser = useChatBrowser({
    bot: browserBot,
    sessionId: shownSession,
    liveSession,
    open: chat.storedId ? { storedId: chat.storedId, ...(headerTitle ? { title: headerTitle } : {}), ...(botChat ? { botChat: true } : {}) } : undefined,
    panelShown: shownTab === 'browser',
    onReveal: () => openTab('browser'),
    onAsk: ask => {
      const draft = askedDraft(ask)
      if (draft) setQuote(quoteRequest(draft))
      window.focus()
      requestAnimationFrame(() => pane.current?.querySelector<HTMLTextAreaElement>('textarea')?.focus())
    },
    // An "allow" given after the bot stopped waiting goes to it as the user's message, the way they'd have typed it.
    onGoAhead: text => void sendRef.current?.(text)
  })
  const [browserStored, setBrowserStored] = useState(() => readWidth(BROWSER_COLUMN))
  const [browserLive, setBrowserLive] = useState<number | null>(null)
  const workDot = workHere ? workCount(work.snapshot) : null
  const panelTabBar = shownTab && panelTabs.length > 1 ? <PanelTabs tabs={panelTabs} shown={shownTab} onPick={openTab} work={work.snapshot} /> : null
  // The panel's width, dragged by the line beside it and kept on this device, as the main window's.
  const [panelStored, setPanelStored] = useState(() => readWidth(PANEL_COLUMN))
  const [panelLive, setPanelLive] = useState<number | null>(null)
  const [windowWidth, setWindowWidth] = useState(() => window.innerWidth)
  useEffect(() => {
    const resized = () => setWindowWidth(window.innerWidth)
    window.addEventListener('resize', resized)
    return () => window.removeEventListener('resize', resized)
  }, [])
  const panelWidth = shownWindowPanelWidth(panelLive ?? panelStored, windowWidth)
  const browserWidth = shownBrowserWidth(browserLive ?? browserStored, windowWidth)
  // A file path in a reply opens in the Files tab.
  const [reveal, setReveal] = useState<{ path: string; id: number } | null>(null)
  const cwd = chat.cwd
  // A file path this screen opens: in the main window's side panel it hands it to the main window (no Files tab of
  // its own); a window opens its own Files tab, as does the workstream pane in the window's Work tab.
  const revealOwnFile = useCallback(
    (path: string) => {
      if (embedded) return place?.onRevealFile?.(path)
      setReveal(current => ({ path, id: (current?.id ?? 0) + 1 }))
      openTab('files')
    },
    [embedded, place, openTab]
  )
  // Looked up for the chat first, as the phone does: a name the host doesn't have says so (desktop issue 686).
  const fileLinks = useLinkOpener({
    cwd,
    dashboard: host,
    profile,
    sessionIds: [chatId, chat.storedId],
    reveal: revealOwnFile,
    notice: text => notice(text, 'info')
  })
  const openPath = fileLinks?.open ?? null
  const reviewChatIds = [chatId, chat.storedId, chat.liveId].filter((id): id is string => !!id)
  const reviewChatKey = reviewChatIds.join('\n')
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const reviewChat = useMemo(() => ({ profile: profile ?? 'default', sessionIds: reviewChatIds }), [profile, reviewChatKey])
  // An artifact's Show in Chat: its message, here.
  const showInChat = useRevealRow(transcriptStore, chatId, chat.storedId, key => requestAnimationFrame(() => revealMessage(pane.current, key)), seekRow)
  // Docked, the chat's call (components/ChatCall.tsx), running here on the chat's own dashboard.
  // Calls run docked, and in the Live call shortcut's small window (Eric, 2026-11-27); any other chat window leaves
  // them to the main window.
  const callWindow = !docked && request.call === true
  const calls = docked || callWindow
  const endCallRef = useRef<() => void>(() => undefined)
  const chatCall = useChatCall({
    profile,
    chatId,
    liveId: chat.liveId,
    connected,
    showVoiceModePicker: calls,
    store: transcriptStore,
    running,
    turnsDone,
    onStop: () => void stop(),
    onCorrected: noteCorrection,
    tell: message => notice(message, 'error'),
    context: chat.context,
    host,
    sessionAuthority: status.sessionAuthority === true,
    title,
    botChat,
    workSnapshot: work.snapshot,
    chatLoading: loading
  })
  const calling = calls && chatCall.calling
  const endCall = chatCall.end
  endCallRef.current = endCall
  // The call window starts its call as it first connects, and again when its shortcut is pressed with none running.
  // A docked chat starts its own when the main window's shortcut points at it. The main window starting a call of
  // its own ends this one, as the microphone is the newest call's.
  const startCall = useRef(chatCall.start)
  startCall.current = chatCall.start
  const callAsked = useRef(callWindow)
  const [callAskedTick, setCallAskedTick] = useState(0)
  const callingNow = useRef(calling)
  callingNow.current = calling
  const askCall = useRef(() => undefined)
  askCall.current = () => {
    if (callingNow.current) return
    // A new call in the Live Call window, kept from the last one, starts with the panel closed, as a new window does.
    if (callWindow) setPanelOpen(null)
    callAsked.current = true
    setCallAskedTick(n => n + 1)
  }
  useEffect(() => {
    if (!docked && !callWindow) return
    return window.conduit.onMenu(action => {
      if (action === 'live-call') askCall.current()
      else if (action === 'end-call') endCallRef.current()
    })
  }, [docked, callWindow])
  // A ring answered on this docked chat's dashboard starts here, on this chat's own host and profile, with the ring's opening.
  const startingCall = useRef(false)
  const incomingCall = useRef<DockedCallStart | null>(null)
  const [callRequested, setCallRequested] = useState(0)
  useEffect(() => {
    if (!docked && !callWindow) return
    return (
      window.conduit.onDockedCallStart?.(call => {
        if (!connected || callingNow.current || startingCall.current) return
        // A retry repeats the same start: never extend or replace a pending start's deadline.
        if (incomingCall.current) return
        if (call.expiresAt <= Date.now()) return
        incomingCall.current = call
        setCallRequested(n => n + 1)
      }) ?? undefined
    )
  }, [connected, docked, callWindow])
  useEffect(() => {
    if (!connected || !callRequested) return
    const call = incomingCall.current
    if (!call || callingNow.current || startingCall.current) return
    incomingCall.current = null
    if (call.expiresAt <= Date.now()) return
    startingCall.current = true
    startCall.current(call.ringId, call.scheduled === true, call.brief ?? null)
  }, [connected, callRequested])
  useEffect(() => {
    if (!connected) {
      incomingCall.current = null
      return
    }
    const call = incomingCall.current
    if (!call) return
    const remaining = call.expiresAt - Date.now()
    if (remaining <= 0) {
      incomingCall.current = null
      return
    }
    const timer = window.setTimeout(() => {
      if (incomingCall.current === call) incomingCall.current = null
    }, remaining)
    return () => window.clearTimeout(timer)
  }, [connected, callRequested])
  useEffect(() => {
    if (calling) startingCall.current = true
    else if (!incomingCall.current) startingCall.current = false
  }, [calling])
  useEffect(() => {
    if (!callAsked.current || !connected) return
    callAsked.current = false
    startCall.current()
  }, [connected, callAskedTick])
  // Once the call's first request makes the chat, the window is that chat's: its row brings it forward, a delete closes it.
  useEffect(() => {
    if (callWindow && chat.storedId) window.conduit.noteCallWindowChat(chat.storedId)
  }, [callWindow, chat.storedId])
  // Each opening is a new chat: an unsent draft from the last one isn't brought back. The key stays the same once
  // the call makes the chat, so words typed meanwhile stay in the box.
  const [openedAt] = useState(() => Date.now())
  useEffect(() => {
    if (!callWindow || !calling) return
    window.conduit.noteWindowCall(true)
    return () => window.conduit.noteWindowCall(false)
  }, [callWindow, calling])
  // Replies predicted for the box wait while a call speaks.
  const predictions = usePredictions(transcriptStore, connected && !calling ? (chat.liveId ?? undefined) : undefined)
  // The composer's draft state: a card's send and tap buttons go only while the box holds no words (set below).
  const [drafting, setDrafting] = useState(false)
  // A reply Hermes answered a turn of its own with, as in the main window's chat column.
  const followedUp = useFollowUps(transcriptStore, connected && !calling ? (chat.liveId ?? undefined) : undefined, profile, !drafting)
  // The bots' names on a message from or to a teammate, as in the main window's chat column.
  const teammates = useMemo(() => allBots(roster), [roster.bots, roster.hidden])
  // Questions Hermes stopped waiting for in this chat, kept to answer in a message.
  const expiredQuestions = useExpiredQuestions(chat.liveId)
  /** Another chat on the chat's dashboard: the main window docks it (or shows it, on the dashboard on screen). */
  const openOther = useCallback(
    (sessionId: string, title?: string, other?: { botChat?: boolean; profile?: string; workstream?: boolean }) => {
      // In the main window's side panel, another chat opens in the main window itself (its column, or beside).
      if (embedded) return place?.onOpenLinked?.(sessionId, title, { profile: other?.profile ?? profile, workstream: other?.workstream, botChat: other?.botChat })
      window.conduit.openChat({
        storedId: sessionId,
        profile: other?.profile ?? profile,
        title,
        ...(other?.botChat ? { botChat: true } : {}),
        ...(other?.workstream ? { workstream: true } : {}),
        ...(host ? { host } : {})
      })
    },
    [profile, host, embedded, place]
  )
  // Branch, from one reply (the phone's): the same branch the main window's chat column makes.
  const branching = useRef(false)
  const branchFrom = useCallback(
    async (key: string) => {
      if (branching.current) return
      branching.current = true
      try {
        const made = await makeBranch({
          items: transcriptStore.get().items,
          key,
          liveId: chat.liveId ?? undefined,
          storedId: chat.storedId ?? undefined,
          cwd: chat.cwd ?? undefined,
          profile,
          sessionAuthority: status.sessionAuthority === true,
          title,
          notice
        })
        if (!made) return
        if (embedded) place?.onOpenLinked?.(made.id, made.title, { profile })
        else openOther(made.id, made.title)
      } finally {
        branching.current = false
      }
    },
    [transcriptStore, chat.liveId, chat.storedId, chat.cwd, profile, status.sessionAuthority, title, notice, embedded, place, openOther]
  )
  // The main window hears the call start and end.
  useEffect(() => {
    if (!docked || !calling) return
    window.conduit.dockedToPane('calling')
    return () => window.conduit.dockedToPane('call-ended')
  }, [docked, calling])
  // Another chat pointed here ends the call, as another chat opened in the main window does.
  const callChatKey = `${profile ?? ''}\u001f${request.fresh ? '' : request.id}`
  const callChat = useRef(callChatKey)
  useEffect(() => {
    if (callChat.current !== callChatKey) endCall()
    callChat.current = callChatKey
  }, [callChatKey, endCall])
  useEffect(() => {
    setModelOpen(false)
    setContextOpen(false)
  }, [callChatKey])
  const canPickModel = connected && (!!chat.liveId || !chat.storedId)
  const defaultModel = !chat.storedId ? bot?.model : undefined
  // The bot's screen, offered where its dashboard can have one, in a window of its own.
  const screenProfile = profile ?? 'default'
  const [screenSupported, setScreenSupported] = useState(false)
  useEffect(() => {
    setScreenSupported(false)
    if (!connected || embedded) return
    let live = true
    gateway
      .rpc<{ supported?: unknown }>('display.status', { profile: screenProfile })
      .then(answer => live && setScreenSupported(answer?.supported === true))
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [connected, screenProfile])
  const [screenWindows, setScreenWindows] = useState<string[]>([])
  useEffect(() => {
    if (embedded) return
    const off = window.conduit.onScreenWindows(setScreenWindows)
    void window.conduit.screenWindows().then(setScreenWindows)
    return off
  }, [embedded])
  const screenOpen = screenWindows.includes(screenKey(host || undefined, screenProfile))
  // A reply's links to its work and to other chats: a card or a link opens the chat, as in the main window.
  const workSnapshot = work.snapshot
  const workResolved = work.resolved
  const reloadWork = work.reload
  // The chat this window shows, for a work link's read that lands after it changed.
  const shownChatRef = useRef('')
  shownChatRef.current = `${host ?? ''}\n${chatId ?? ''}\n${profile ?? ''}`
  const workLinkActions = useMemo<WorkLinkActions>(() => {
    // The open list first, then the Resolved page, as the phone's cards read them.
    const known = [...(workSnapshot?.items ?? []), ...(workResolved ?? [])]
    const workstream = (ref: string) => known.find(item => item.kind === 'workstream' && item.ref === ref && !!item.sessionId)
    const ofSession = (sessionId: string) => known.find(i => i.sessionId === sessionId)
    return {
      open: (sessionId, linkProfile, options) => {
        const item = ofSession(sessionId)
        const targetProfile = linkProfile ?? profile
        const isWorkstream = options?.workstream === true || item?.kind === 'workstream' || !!workSnapshot?.sessionIds.includes(sessionId)
        const title = item ? shownTitle(item) : options?.title
        if (embedded) return place?.onOpenLinked?.(sessionId, title, { profile: targetProfile, workstream: isWorkstream })
        const clickedIn = shownChatRef.current
        openWorkLink({
          inBotChat: botChat,
          isWorkstream,
          sessionId,
          currentSessionId: chatId,
          targetProfile,
          currentProfile: profile,
          reload: reloadWork,
          stillShown: () => shownChatRef.current === clickedIn,
          inPanel: () => {
            workWay.opened()
            keepWorkBeside({ id: sessionId, profile, title })
            openTab('work')
          },
          // A workstream says so: the main window's own read of every bot's work can trail one just started.
          elsewhere: workstream => openOther(sessionId, title, { profile: targetProfile, workstream })
        })
      },
      item: workstream,
      missing: readResolvedWork,
      chatOf: botChat
        ? ref => {
            const item = workstream(ref)
            return item ? { sessionId: item.sessionId, profile } : undefined
          }
        : undefined,
      titleOf: sessionId => {
        const item = ofSession(sessionId)
        return item ? shownTitle(item) : undefined
      },
      readAhead: (sessionId, linkProfile) => readChatAhead(sessionId, linkProfile ?? profile, host)
    }
  }, [workSnapshot, workResolved, readResolvedWork, reloadWork, botChat, chatId, profile, host, keepWorkBeside, openTab, openOther, embedded, place])

  /**
   * This window's own notifications: a reply finished or a question waiting
   * while it isn't in front. The main window leaves a chat with a window to
   * it, so a chat on another combined dashboard notifies too; a click brings
   * this window back.
   */
  const paneShown = useRef(true)
  useEffect(() => {
    if (!docked) return
    const off = window.conduit.onDockedShown(shown => {
      paneShown.current = shown
      setDockedShown(shown)
      // Chats going away keeps the call: this pane stays mounted and hidden, and returning shows the call again.
    })
    // A tell sent before this listened is asked for again.
    window.conduit.dockedToPane('ask')
    return off
  }, [docked])
  // The chat's title as stored (kept for reopening); the notification builders read "Chat" and
  // "Untitled chat" as no title, so the bot's name stands in.
  const chatTitle = botChat ? botTitle : cleanTitle(chat.title || request.title || '') || undefined
  const chatRef = useRef({ liveId: chat.liveId, storedId: chat.storedId, profile, title: chatTitle, bot: botTitle })
  chatRef.current = { liveId: chat.liveId, storedId: chat.storedId, profile, title: chatTitle, bot: botTitle }
  const waitingRowsRef = useRef(waiting.rows)
  waitingRowsRef.current = waiting.rows
  const notify = useCallback(
    async (spec: NotificationSpec, meta: { kind: 'completion' | 'waiting'; requestId?: string } = { kind: 'completion' }) => {
      if (!notificationsEnabled() || typeof Notification === 'undefined') return
      // Docked, the chat is watched while its pane is on screen and the main window is in front, wherever its focus is.
      if (docked ? paneShown.current && (await window.conduit.pageWatched()) : document.hasFocus() && !document.hidden) return
      const ref = chatRef.current
      /** The chat for the main window to open: this one docked, or a window of its own closed since. */
      const opens = () => {
        const storedId = chatRef.current.storedId ?? (request.fresh ? '' : request.id)
        return { storedId, profile, title: chatRef.current.title, host, ...(botChat ? { botChat: true } : {}), ...(storedId ? {} : { fresh: true }) }
      }
      const n = showSpec(spec, opens())
      trackNotification(n, {
        tag: spec.tag,
        kind: meta.kind,
        sessionIds: chatReadIds([ref.liveId, ref.storedId, request.id], waitingRowsRef.current),
        ...(meta.requestId ? { requestId: meta.requestId } : {}),
        host,
        profile,
        shownAt: Date.now()
      })
      n.onclick = () => {
        // In the main window's side panel: the chat comes forward in the main window, as its pane's button does.
        if (embedded) {
          showDashboard()
          place?.onShow?.()
          return
        }
        // Docked: the main window comes back with this chat docked again, wherever it was since.
        if (docked) window.conduit.openChat(opens())
        // Its own window, found by its session or, while that's still opening, by the chat it was opened for.
        else void window.conduit.chatWindowOf(chatRef.current.liveId ?? request.id, true, [chatRef.current.storedId, request.id].filter((id): id is string => !!id))
      }
    },
    [docked, request.id, request.fresh, profile, host, botChat, embedded, place]
  )
  const turnReplies = useRef(new TurnReplies())
  useEffect(() => void (connected || turnReplies.current.disconnected()), [connected])
  useEffect(
    () =>
      window.conduit.onEvent(event => {
        const { liveId, ...ref } = chatRef.current
        if (!event.session_id || event.session_id !== liveId) return
        const end = turnReplies.current.note(event)
        if (!end) return
        const spec = turnNotification(event.session_id, event.payload, ref, end.streamed)
        // A silent reply, a muted chat's finished turn and a reply the plugin sent the phone no push for stay
        // quiet, as the plugin's push does (state/chatMute, state/quietTurns).
        if (!spec) return
        if (!ref.storedId) void notify(spec, { kind: 'completion' })
        else
          void Promise.all([
            readMuted(muteHttp, { id: ref.storedId, title: ref.title ?? '', pinned: false, profile: ref.profile ?? undefined }),
            turnDecision(muteHttp, [ref.storedId], [ref.profile ?? undefined], end.startedAt)
          ]).then(([muted, decision]) => muted || decision.quiet || void notify(placedNotification(spec, decision.place, ref), { kind: 'completion' }))
      }),
    [notify]
  )
  const notified = useRef(new Set<string>())
  useEffect(() => {
    for (const request of openRequests) {
      if (notified.current.has(request.id)) continue
      notified.current.add(request.id)
      const { liveId: _live, ...ref } = chatRef.current
      void notify(requestNotification(request, ref), { kind: 'waiting', requestId: request.id })
    }
  }, [openRequests, notify])

  // Reading this chat when its page is actually in front closes its finished-turn notifications and tells the
  // host plugin, once per chat-open; a failed report is retried on a later read action/focus.
  const reportedRead = useRef('')
  const reportingRead = useRef('')
  const readChat = useCallback(async () => {
    if (document.visibilityState !== 'visible') return
    let visible = false
    if (embedded) visible = document.hasFocus()
    else if (docked) {
      if (!paneShown.current || !dockedShown) return
      try {
        visible = await window.conduit.pageWatched()
      } catch {
        visible = false
      }
    } else visible = document.hasFocus()
    if (!visible) return
    const idsNow = () => [chatRef.current.liveId, chatRef.current.storedId, request.id].filter((id): id is string => !!id)
    if (!idsNow().length) return
    closeCompletionNotificationsForSessions(chatReadIds(idsNow(), waitingRowsRef.current), notificationScope(host, profile))
    if (!connected) return
    // Told once the chat is open, under the ids it settles on, rather than at each id its open learns.
    await chatsOpened()
    const base = idsNow()
    const list = chatReadIds(base, waitingRowsRef.current)
    const key = `${normalizeHost(host)}\u0000${profileKey(profile)}\u0000${base.slice().sort().join('\u0000')}`
    if (reportedRead.current === key || reportingRead.current === key) return
    reportingRead.current = key
    const ok = await reportNotificationRead(profile, list, host)
    if (reportingRead.current === key) {
      reportingRead.current = ''
      if (ok) reportedRead.current = key
    }
  }, [connected, docked, dockedShown, embedded, host, profile, request.id])
  const readChatRef = useRef(readChat)
  readChatRef.current = readChat
  // A new chat-open reports again; a late answer from an earlier open can't suppress or overwrite it.
  useEffect(() => {
    reportedRead.current = ''
    reportingRead.current = ''
  }, [chat.liveId, chat.storedId, request.id, host, profile])
  useEffect(() => {
    void readChatRef.current()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- read only on an explicit chat/visibility/reconnect change, not a recompute
  }, [chat.liveId, chat.storedId, request.id, host, profile, docked, dockedShown, embedded, connected])
  useEffect(() => {
    const onFocus = () => void readChatRef.current()
    const onVisible = () => {
      if (document.visibilityState === 'visible') void readChatRef.current()
    }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [])
  // Docked pages don't receive the main window's focus event: ask whether the main window is in front while shown.
  useEffect(() => {
    if (!docked || embedded) return
    const timer = window.setInterval(() => void readChatRef.current(), 5_000)
    return () => window.clearInterval(timer)
  }, [docked, embedded])

  // Waiting notifications this chat's own host/profile lists no longer hold are closed (the main window owns an
  // embedded pane's shared notification registry).
  const reconcileWaiting = useCallback(() => {
    if (embedded || !connected) return
    const ids = waitingListIds({ requests, waitingRows: waiting.available ? waiting.rows : undefined })
    reconcileWaitingNotifications(ids, { loaded: true, scope: notificationScope(host, profile) })
  }, [embedded, connected, requests, waiting.available, waiting.rows, host, profile])
  const reconcileWaitingRef = useRef(reconcileWaiting)
  reconcileWaitingRef.current = reconcileWaiting
  useEffect(() => {
    reconcileWaiting()
  }, [reconcileWaiting])
  useEffect(() => {
    const onFocus = () => reconcileWaitingRef.current()
    const onVisible = () => {
      if (!document.hidden) reconcileWaitingRef.current()
    }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [])
  // Remote clears for this page's own host/profile close only matching notifications.
  useNotificationClears(connected && !embedded, host, {
    profiles: [profile ?? ''],
    onWaitingClear: () => reconcileWaitingRef.current()
  })

  // Docked: the chat moves to a window of its own, and the main window, seeing it there, closes this pane.
  // A new chat has a window of its own once Hermes has stored it.
  const windowId = chatId
  const openInWindow = useCallback(async () => {
    if (!windowId) return
    // Opened from Artifacts, a Tasks run or a waiting row off the list's page, the pane has no lineage root: its
    // host's list has it, so the window can still unfile a compacted chat deleted there (issue 1483).
    const opened = await window.conduit.openChatWindow(
      await popOutRequest(gateway.http, { id: windowId, profile, title, author: botTitle, host, ...(botChat ? { botChat: true } : {}), ...(request.lineageRoot ? { lineageRoot: request.lineageRoot } : {}) })
    )
    // The window may go by an id the pane wasn't opened with (a new chat's stored id), so the pane is told.
    if (opened && docked) window.conduit.dockedToPane('moved')
    if (opened) return
    const open = await window.conduit.chatWindows()
    notice(
      open.length >= CHAT_WINDOW_LIMIT
        ? t('Up to {count} chats can have windows of their own. Close one to open another.', { count: CHAT_WINDOW_LIMIT })
        : t('The chat didn’t open. Try again.'),
      'error'
    )
  }, [windowId, profile, title, botTitle, host, botChat, notice, docked, request.lineageRoot])
  // A window's pin keeps it in front of every other window, other apps' too, remembered for its chat (issue 608).
  // Null until the window says, so a click before then (a window that opened kept on top) can't ask for what it already is.
  const [onTop, setOnTop] = useState<boolean | null>(null)
  useEffect(() => {
    if (embedded || docked) return
    let live = true
    void window.conduit.chatWindowOnTop().then(on => live && setOnTop(on === true))
    return () => {
      live = false
    }
  }, [docked, embedded])
  const pin = pinDecision(onTop)
  const toggleOnTop = useCallback(() => {
    if (pin.next === null) return
    void window.conduit.setChatWindowOnTop(pin.next).then(on => {
      if (on !== null) setOnTop(on)
    })
  }, [pin.next])
  const openInMain = useCallback(() => {
    window.conduit.openChat({ storedId: chat.storedId ?? request.id, profile, title, fromWindow: true, ...(botChat ? { botChat: true } : {}), ...(host ? { host } : {}) })
    window.close()
  }, [chat.storedId, request.id, title, profile, botChat, host])

  const onSend = useCallback(
    async (text: string, attachments: StagedAttachment[] = [], options: { takeOver?: boolean; spoken?: boolean } & SendExtras = {}) => {
      // A bot's one chat never resets: /new compacts it, and a compaction carries no attachments.
      if (botChatResetRefused(botChat, attachments, text)) {
        notice(t('This agent chat never resets. Remove the attachments to compact it instead.'), 'error')
        return SEND_REFUSED
      }
      if (looksLikeSlashCommand(text) && !attachments.length) {
        const outcome = await command(text, commands, { botChat, mentionNote: words => withMentionNote(words, roster.bots, profile ?? 'default') })
        if (outcome.kind === 'unsent') return false
        // A new chat starts in the main window; this one keeps its chat.
        if (outcome.kind === 'new') {
          notice(
            docked || embedded
              ? t('Start a new chat from the chat list. This chat stays open.')
              : t('Start a new chat in the main window. This window keeps its chat.'),
            'info'
          )
          return true
        }
        if (outcome.kind === 'model') setModelOpen(true)
        // A chat window has no Settings: Restart Gateway asks here, and the window reconnects once it's back
        // (hermes-conduit issue 4292). In the main window's side panel the main window opens Connection for it.
        if (outcome.kind === 'restart') {
          if (embedded) askRestart(host)
          else void confirmGatewayRestart(host)
        }
        if (outcome.kind === 'prefill') setQuote(prefillRequest(withoutMentionNote(outcome.text), botTitle))
        return true
      }
      const sent = await send(withMentionNote(text, roster.bots, profile ?? 'default'), attachments, undefined, options)
      if (sent === false) return false
      // The message answers the questions Hermes stopped waiting for here.
      clearExpired(chat.liveId)
      // A fresh docked chat the call's own send made names itself here (issue 550).
      return sent || true
    },
    [botChat, docked, embedded, command, commands, notice, send, roster.bots, profile, botTitle, chat.liveId, host]
  )
  sendRef.current = onSend
  // A card's send and tap buttons (hermes-conduit issue 1946): from this chat, while Hermes is free and the composer empty.
  const cardTaps = useCardTapCapabilities(connected, status.url)
  const cardSend = useCallback(async (text: string) => !sendDidNotGo(await onSend(text)), [onSend])
  const cardChat = useCardChat(
    reviewChatIds.length
      ? { host: status.url ?? '', profile: profile ?? 'default', sessionIds: [...new Set(reviewChatIds)], canSend: connected && !running && !drafting, ...cardTaps, send: cardSend }
      : null
  )
  // A new bot's hello in the Bot Chat New Bot opened for it on another dashboard (its one Bot Chat, or a fresh one): sent once, as the phone's is.
  const askedOnOpen = useRef(false)
  useEffect(() => {
    if (askedOnOpen.current || !request.ask || !connected || loading || chatOpening || roster.bots == null) return
    askedOnOpen.current = true
    void onSend(request.ask)
  }, [request.ask, connected, loading, chatOpening, roster.bots, onSend])

  // A window's chat has no list row beside it, so its header's menu (issue 448, desktop issue 1244) has the row's lines
  // here (state/useWindowChatMenu). A bot's one chat and a workstream keep their names and aren't deleted from a list
  // either; a docked chat is its dashboard's.
  const [managingCategories, setManagingCategories] = useState(false)
  const storedId = chat.storedId ?? (request.fresh ? null : request.id)
  const menuActive = !embedded && !docked && !botChat && !workItem && !!storedId && connected
  const categoriesHttp = useMemo(() => shownHostHttp(host), [host])
  // One shared control for both the pop-out's header Category › menu and its Manage Categories sheet.
  const chatCategories = useChatCategories(host, menuActive, categoriesHttp)
  const headerMenu = useWindowChatMenu({
    id: storedId,
    profile,
    title,
    lineageRoot: request.lineageRoot,
    host,
    connected,
    setFolder,
    cwd: chat.cwd,
    on: !embedded && !docked && !botChat && !workItem,
    onRenamed: setRenamed,
    categories: chatCategories,
    onManageCategories: () => setManagingCategories(true)
  })
  // The composer's folder chip moves the chat to another folder (ChatFolder.tsx).
  const folderChip = useChatFolder({ on: !!chat.storedId, connected, host, profile, cwd: chat.cwd, title: chat.title, setFolder, onMoved: embedded ? place?.onMoved : undefined })
  // The folder menu closes the Model and Context panels it would open over, as the chips do to each other.
  const chip = folderChip.chip
  const projectChip = chip
    ? {
        ...chip,
        onPick: (rect: DOMRect) => {
          setModelOpen(false)
          setContextOpen(false)
          chip.onPick(rect)
        }
      }
    : undefined
  // The composer's draft key, for the queue dock's unsent words to come back to this chat's own draft (queueReturn.ts).
  const composerDraft = chatDraft(profile, callWindow ? `${request.id}-${openedAt}` : request.id)
  const composerDraftKey = draftStoreKey(host, composerDraft)

  return (
    <div className={embedded ? 'chat-panel' : 'chat-window-page'} style={embedded ? undefined : ({ ...(panelWidth !== null ? { '--panel-width': `${panelWidth}px` } : {}), '--browser-width': `${browserWidth}px` } as CSSProperties)}>
      {folderChip.menus}
      {managingCategories ? (
        <ManageCategoriesSheet
          names={chatCategoryNames(chatCategories.categories)}
          onRename={name => promptRenameChatCategory(chatCategories, name)}
          onDelete={name => promptDeleteChatCategory(chatCategories, name)}
          onClose={() => setManagingCategories(false)}
        />
      ) : null}
      <main className="chat chat-window-chat" ref={pane} aria-label={headerTitle}>
        {/* in CollaborativeIA Studio's Room the Room names the bot and the film: no header (Eric, 2026-12-13) */}
        {request.studio ? null : embedded ? (
          // In the main window's side panel: the same header, with the pane's own buttons (a workstream's Back to
          // the work list and Open Chat; the beside pane's Open in New Window, Swap and Close) in place of the
          // window's toolbar. The main column's Call, browser, screen, workbench, panel toggle and window pin are
          // the main column's and a window's own.
          <ChatHeader
            title={headerTitle}
            working={running}
            workItem={workItem}
            back={
              place?.onBack
                ? { label: t('Back'), title: `${t('Back')}: ${t('Goes back to the work list.')}`, onClick: place.onBack }
                : undefined
            }
            subtitle={
              workItem
                ? { text: t('{bot}’s work · {ref}', { bot: botTitle, ref: workItem.ref }) }
                : botChat
                  ? undefined
                  : { text: botTitle }
            }
            trailing={
              <>
                {place?.onOpenInWindow ? (
                  <button
                    className="staged-remove"
                    onClick={place.onOpenInWindow}
                    aria-label={t('Open in New Window')}
                    title={`${t('Open in New Window')}: ${t('Moves this chat to a window of its own, and closes the pane.')}`}
                  >
                    <Icon name="window" />
                  </button>
                ) : null}
                {place?.onOpenChat ? (
                  <button className="link" onClick={place.onOpenChat} aria-label={t('Open Chat')} title={t('Open Chat')}>
                    {t('Open Chat')}
                  </button>
                ) : null}
                {place?.onSwap ? (
                  <button className="link" onClick={place.onSwap} aria-label={t('Swap Chats')} title={t('Swap Chats')}>
                    {t('Swap')}
                  </button>
                ) : null}
                {place?.onClose ? (
                  <button className="staged-remove" aria-label={t('Close Chat Beside')} title={t('Close Chat Beside')} onClick={place.onClose}>
                    <Icon name="close" />
                  </button>
                ) : null}
              </>
            }
          />
        ) : (
        <ChatHeader
          title={headerTitle}
          working={running}
          workItem={workItem}
          subtitle={
            workItem
              ? {
                  text: t('{bot}’s work · {ref}', { bot: botTitle, ref: workItem.ref }),
                  title: t('Back to {bot}', { bot: botTitle }),
                  back: !!bot?.botChatId,
                  onClick: () => {
                    if (bot?.botChatId) openOther(bot.botChatId, botTitle, { botChat: true })
                  }
                }
              : botChat
                ? undefined
                : { text: botTitle }
          }
          call={calls ? chatCall.header : undefined}
          newWindow={
            docked && windowId
              ? {
                  label: t('Open in New Window'),
                  title: calling ? t('End the call to move this chat to a window of its own') : `${t('Open in New Window')}: ${t('Moves this chat to a window of its own.')}`,
                  disabled: calling,
                  onClick: () => void openInWindow()
                }
              : undefined
          }
          browser={browserBot ? browserHeaderButton(browserOpens, browserBot, { shown: shownTab === 'browser', show: open => openTab(open ? 'browser' : null) }) : undefined}
          screen={
            screenSupported
              ? { label: t("Agent's Screen"), on: screenOpen, onClick: () => window.conduit.openScreenWindow({ profile: screenProfile, botName: botTitle, ...(host ? { host } : {}) }) }
              : undefined
          }
          panel={
            panelTabs.length
              ? {
                  label: shownTab ? t('Hide side panel') : t('Show side panel'),
                  title: `${shownTab ? t('Hide side panel') : t('Show side panel')} (${glyphs('toggle-side-panel', window.conduit.platform === 'darwin')})`,
                  on: !!shownTab,
                  onClick: togglePanel,
                  dot: workDot && shownTab !== 'work' ? workDot : null
                }
              : undefined
          }
          pin={
            docked
              ? undefined
              : {
                  label: t('Keep on Top'),
                  title: pin.on ? t('This window stays in front of other windows. Click to stop.') : `${t('Keep on Top')}: ${t('Keeps this window in front of other windows, other apps’ too.')}`,
                  on: pin.on,
                  disabled: pin.disabled,
                  onClick: toggleOnTop
                }
          }
          menu={headerMenu}
          trailing={
            docked ? null : (
              // A narrow window shows its icon instead, so the title keeps its room (app.css, .open-main).
              <button
                className="link open-main"
                onClick={openInMain}
                // The call window's chat is made by its call's first request: until then there's no chat to open.
                disabled={calling || (callWindow && !chat.storedId)}
                aria-label={t('Open in Main Window')}
                title={calling ? t('End the call to open this chat in the main window') : t('Opens this chat in the main window and closes this one.')}
              >
                <span className="open-main-label">{t('Open in Main Window')}</span>
                <Icon name="mainWindow" />
              </button>
            )
          }
        />
        )}
        <DockMotion chatKey={request.id}>
          <AskedQuestionBar rows={askedHere} onChanged={() => void waiting.refresh()} liveId={chat.liveId} />
        </DockMotion>
        <FileLinks.Provider value={fileLinks}>
          <ReviewChatContext.Provider value={reviewChat}>
          <CardChatContext.Provider value={cardChat}>
          <LivePagesContext.Provider value={place?.livePages ?? NO_LIVE_PAGES}>
          <WorkLinks.Provider value={workLinkActions}>
            <ConnectionActionsContext.Provider value={connectionActions}>
              <LiveTranscript
                coordinatorRows={workItem?.coordinatorRows}
                store={transcriptStore}
                check={check}
                chatId={request.id || undefined}
                switching={switching}
                loading={loading}
                error={error}
                requests={openRequests}
                expired={expiredQuestions}
                profile={profile}
                author={botTitle}
                face={face}
                onQuote={setQuote}
                quoteDesk={quoteDesk}
                inCall={calling}
                onCommand={text => void onSend(text)}
                teammates={teammates}
                display={display}
                sessionId={chat.liveId ?? undefined}
                followedUp={followedUp}
                onReact={chat.liveId ? react : undefined}
                onBranch={chat.liveId && !running ? branchFrom : undefined}
                onRemoveNote={removeNote}
                replySpeeds={replySpeeds.rows}
                onLoadOlder={loadOlder}
                onSeekRow={seekRow}
                loadingOlder={loadingOlder}
                olderRows={olderRows}
              />
            </ConnectionActionsContext.Provider>
          </WorkLinks.Provider>
          </LivePagesContext.Provider>
          </CardChatContext.Provider>
          </ReviewChatContext.Provider>
        </FileLinks.Provider>
        {contextOpen ? (
          <ContextPanel
            chat={chat}
            profile={profile}
            running={running}
            onClose={() => setContextOpen(false)}
            onCompress={() => void onSend('/compress')}
            compressing={compressing}
          />
        ) : null}
        {modelOpen && canPickModel ? (
          <ModelPicker
            chat={chat}
            profile={profile}
            defaultModel={defaultModel}
            onClose={() => setModelOpen(false)}
            setModel={setModel}
            setReasoning={setReasoning}
            setSpeed={setSpeed}
            setYolo={setYolo}
            setApprovalMode={setApprovalMode}
          />
        ) : null}
        {calls ? chatCall.view({ requests: openRequests, everyRequest: requests, onSend }) : null}
        <DockMotion chatKey={request.id}>
          {embedded ? null : <BrowserElsewhere tasks={awayBrowsers} here={shownTab === 'browser' ? chatBrowser.key : null} />}
          <ControlDock liveId={chat.liveId} profile={profile} connected={connected} pulse={turnsDone + outputs} onGoalActive={setGoalActive} />
          <BackgroundWorkDock
            agents={delegates.agents}
            running={running}
            chatKey={request.id}
            steer={delegates.steer}
            stop={delegates.stop}
            tail={delegates.tail}
            processes={delegates.processes}
            kill={delegates.kill}
            tasks={chatTasks.tasks}
            bots={roster.bots}
            onTasksChanged={() => void chatTasks.refresh()}
            onOpenTask={place?.onOpenTask}
          />
          <PlanDock plan={chatPlan(openWorkItem, plan)} running={running} chatKey={request.id} />
          {takeover ? (
            <div className="takeover-offer" role="status">
              <span>{openElsewhereMessage(owner(takeover.surface))}</span>
              <button
                className="primary"
                disabled={takeover.busy || !connected}
                onClick={() => void takeOver().then(ready => ready && setSendNow(n => n + 1))}
              >
                {t('Take over this chat')}
              </button>
            </div>
          ) : null}
          {takeover ? null : <ChatCheckLine check={check} store={transcriptStore} connected={connected} elsewhere={liveWork?.running === true} onRetry={checkAgain} />}
          {/* A turn running in the gateway, on hermes dashboard, with its subagents' own steps (liveWork.ts). */}
          <LiveWorkDock work={liveWork} running={running} />
          <ChatQueueDock
            rows={queue}
            chatKey={request.id}
            busyMode={running ? busyMode : undefined}
            onSendNow={sendQueuedNow}
            onSteer={row => giveBackQueueWords(composerDraftKey, () => steerQueued(row), botTitle)}
            onInterrupt={row => giveBackQueueWords(composerDraftKey, () => interruptQueued(row), botTitle)}
            onEdit={(row, text) => editQueued(row, withMentionNote(text, roster.bots, profile ?? 'default'))}
            onCancel={cancelQueued}
            onDiscard={discardLost}
            onResend={row => giveBackQueueWords(composerDraftKey, () => resendLost(row), botTitle)}
          />
        </DockMotion>
        <Composer
          pluginSessions={[chat.liveId ?? '', storedId ?? '']}
          pluginPrimary={!embedded}
          chooseBusyMode
          filesInterrupt={status.sessionAuthority === true}
          busyMode={busyMode}
          goalActive={goalActive}
          fieldId={embedded ? 'beside-composer-input' : undefined}
          compressing={compressing}
          browserPage={chatBrowser.viewing}
          sendNow={sendNow}
          placeholder={t('Message {name}…', { name: botTitle })}
          quote={quote}
          quoteDesk={quoteDesk}
          commands={commands}
          onModel={
            canPickModel
              ? () => {
                  setContextOpen(false)
                  setModelOpen(open => !open)
                }
              : undefined
          }
          approval={approvalMark(chat)}
          context={chat.context}
          planAlert={planLimits.alert}
          speed={replySpeeds.composer}
          promptCache={chat.cacheWarmUntil}
          onContext={() => {
            setModelOpen(false)
            setContextOpen(open => !open)
          }}
          running={running}
          disabled={!connected}
          model={chat.model ?? defaultModel}
          reasoning={chat.reasoning}
          cwd={chat.cwd}
          project={projectChip}
          onSend={onSend}
          replies={predictions.replies}
          onDraftPause={predictions.askDraft}
          onSuggestion={text => void onSend(text, [])}
          onDrafting={setDrafting}
          onStop={() => void stop()}
          focusKey={embedded ? `beside-${request.id}` : request.id}
          draftKey={composerDraft}
          canAttach
          canReferenceWorkspace
          dropZone={pane}
          voice={calling ? undefined : { profile }}
          mentionBots={mentionBots}
        />
      </main>
      {shownTab === 'browser' ? (
        <ColumnDivider
          label={t('Browser width')}
          bounds={browserBounds(windowWidth)}
          sign={-1}
          width={browserWidth}
          onLive={setBrowserLive}
          onCommit={width => {
            setBrowserLive(null)
            // Kept as it's written, so a width from a small room's lowered least doesn't stay under the least.
            setBrowserStored(width === null ? null : clampWidth(width, BROWSER_COLUMN))
            writeWidth(BROWSER_COLUMN, width)
          }}
        />
      ) : shownTab ? (
        <ColumnDivider
          label={t('Side panel width')}
          bounds={PANEL_COLUMN}
          sign={-1}
          width={panelWidth}
          onLive={setPanelLive}
          onCommit={width => {
            setPanelLive(null)
            setPanelStored(width)
            writeWidth(PANEL_COLUMN, width)
          }}
        />
      ) : null}
      {shownTab === 'chat' && chatId ? (
        <ArtifactsPanel
          profile={profile}
          sessionIds={[chatId]}
          refreshKey={turnsDone}
          folder={chat.cwd}
          onShowInFolder={path => openPath?.(path)}
          onOpenChat={item => (item.sessionId === chatId ? showInChat(item.sessionId, item.messageId) : openOther(item.sessionId))}
          onClose={() => openTab(null)}
          tabs={panelTabBar}
        />
      ) : shownTab === 'work' ? (
        // Keyed: the list keeps its place while a workstream is open in front of it.
        [
          workBeside ? (
            <BesideChatPane
              key={`work:${workBeside.id}`}
              chat={workBeside}
              host={host}
              sessionAuthority={status.sessionAuthority === true}
              connected={connected}
              work={work}
              livePages={place?.livePages}
              onBack={() => {
                keepWorkBeside(null)
                workWay.back()
              }}
              onOpenChat={() => {
                keepWorkBeside(null)
                openOther(workBeside.id, workBeside.title, { profile: workBeside.profile, workstream: true })
              }}
              // Its cards and links do what this window's own chat does: a linked chat opens in the main window, a
              // file path in this window's Files tab, a task where the window's own dock opens one.
              onOpenLinked={(sessionId, title, options) => {
                keepWorkBeside(null)
                openOther(sessionId, title, options)
              }}
              onRevealFile={revealOwnFile}
              onOpenTask={place?.onOpenTask}
            />
          ) : null,
          <WorkPanel
            key={`list:${profile ?? 'default'}`}
            hidden={!!workBeside}
            profile={profile}
            botName={botTitle}
            snapshot={work.snapshot}
            error={work.error}
            onReload={() => void work.reload()}
            onAnswered={() => void waiting.refresh()}
            openChat={{ storedId: chat.storedId, liveId: chat.liveId, botChat }}
            onReadAhead={item => readChatAhead(item.sessionId, profile, host)}
            onOpenChat={item => {
              if (botChat) {
                workWay.opened()
                keepWorkBeside({ id: item.sessionId, profile, title: shownTitle(item) })
                return
              }
              openOther(item.sessionId, shownTitle(item), { workstream: item.kind === 'workstream' })
            }}
            onClose={() => openTab(null)}
            tabs={panelTabBar}
          />
        ]
      ) : shownTab === 'files' && chat.cwd ? (
        <FilesPanel
          root={chat.cwd}
          profile={profile}
          refreshKey={turnsDone}
          reveal={reveal}
          onInsertPath={path => setQuote(quoteRequest({ insert: pathForDraft(path) }))}
          onClose={() => openTab(null)}
          tabs={panelTabBar}
        />
      ) : shownTab === 'browser' && browserBot ? (
        <SharedBrowserPanel bot={browserBot} tabs={panelTabBar} onClose={() => openTab(null)} />
      ) : null}
    </div>
  )
}
