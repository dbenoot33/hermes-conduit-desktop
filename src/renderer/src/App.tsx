import { ROOM_RULES_CAPABILITY } from './state/roomChoices'
import type { SendExtras } from './state/voice'
import { approvalMark } from './state/approvalMode'
import { profileFollowingOpenChat } from './state/openChatProfile'
import { ROOM_LEAVE_CAPABILITY } from './state/roomCopies'
import { isPanePick, notificationTitleFor } from './state/notifications'
import { ROOM_FILES_CAPABILITY, ROOM_FILES_LINKED_CAPABILITY, ROOM_FILE_PICTURES_CAPABILITY, ROOM_FILE_READS_CAPABILITY } from './state/roomFiles'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type ComponentProps, type RefObject } from 'react'
import { gateway, keptGateway, shownHostHttp } from './gateway'
import { liveCallTarget } from './state/liveCallTarget'
import { draftAgents, type OwnHermesBot } from './state/roomDrafts'
import { arrange, farBotFor, mixedTiles, orderedBots, useBotOrder, useMixedBotOrder, useSyncedOrder, type MixedTile } from './state/botOrder'
import { STATUS_PATH as PLUGIN_STATUS_PATH, pluginStatus } from './state/plugin'
import { hostName, rememberHostNames } from './state/hostNames'
import { brandAlert, useAway } from './state/connectionAlert'
import { HOST_NAME_MAX } from '@shared/hostNames'
import type { ConnectionStatus, DockedCallStart, HostSummary, LanguageChoice, MenuAction, OpenChatRequest } from '@shared/ipc'
import { DOCKED_CALL_TTL_MS } from '@shared/ipc'
import { BotAvatar, BotsHome, useReplyFace, type BotAction, type BotsDraft } from './components/BotsHome'
import { ProjectsPane } from './components/ProjectsPane'
import { ArchivedChats } from './components/ArchivedChats'
import type { ChatsGroupsSource } from './components/ChatsGroups'
import { groupKey, listedGroups, type ListedGroup } from './state/chatsGroups'
import { ChatList, type MoveTarget } from './components/ChatList'
import { IPhoneAppCard, IPhoneAppPanel, SignInYourIphone } from './components/IPhoneApp'
import { useOfferIphone } from './state/useOfferIphone'
import { PROFILE_COLUMN_WIDTH } from './components/ProfileColumn'
import { ProfileSwitchSetting } from './components/ProfileMenu'
import { GroupChatsSetting } from './components/GroupChatsSetting'
import { groupChatsShownReader } from './state/groupChatsShown'
import { useProfileSwitch } from './state/profileColumn'
import { SettingsProfilePicker, settingsProfileTile } from './components/SettingsProfile'
import { forgetBotBackground, showBackgroundOf } from './state/background'
import { SettingsBack, SettingsBackShown } from './components/SettingsBack'
import { SettingsNav } from './components/SettingsNav'
import { SettingsSearchField, SettingsSearchResults } from './components/SettingsSearch'
import { PageScope, ScopeNote, SettingsProfileName } from './components/SettingsScope'
import { scopeLabel, settingScope, speaksWithScope } from './state/settingsScope'
import { isShared } from './state/dictationVocabulary'
import { SETTINGS_PAGES, searchSettings, settingAvailable, settingsIndex, type IndexedSetting, type SettingsPage } from './state/settingsIndex'
import { revealSetting } from './state/revealSetting'
import { Composer } from './components/Composer'
import { ModelPicker } from './components/ModelPicker'
import { ContextPanel } from './components/ContextPanel'
import { RoomView } from './components/RoomView'
import { Tasks } from './components/Tasks'
import { Inbox } from './components/Inbox'
import { LivePages, LivePagesContext, useLivePagesServed, usePluginServed } from './components/LivePages'
import { useFeeds } from './components/Feeds'
import { FEEDS_CAPABILITY, type FeedStore } from './state/feeds'
import { ownStores } from './state/livePages'
import { PulseHostChips, PulsePage } from './components/PulsePage'
import { PulseSettings } from './components/PulseSettings'
import { FilesPanel } from './components/FilesPanel'
import { ColumnDivider } from './components/ColumnDivider'
import { LastCallTrace } from './components/LastCallTrace'
import { CrashReportBanner, DeviceReportsSetting } from './components/DeviceReports'
import { UpdatesNotice, UpdatesSetting, useAppUpdate } from './components/UpdatesSetting'
import { GlowContext, useGlowColors } from './components/GlowColors'
import { useVoiceList, withVoice } from './state/voiceList'
import { setCatalogHost } from './state/modelCatalog'
import { useTurnSurfaceHost } from './state/useTurnSurfaceHost'
import { useDashboardProfiles } from './state/useDashboardProfiles'
import { usePluginChannelSync } from './state/pluginChannel'
import { setDesktopCardsHost } from './state/desktopCards'
import { useBlockedTasks } from './state/blockedTasks'
import { setKanbanHost } from './state/useKanban'
import { setPictureHost } from './state/gatewayPictures'
import { LIST_COLUMN, PANEL_COLUMN, RAIL_WIDTH, besideChatFits, clampWidth, readListHidden, readWidth, shownListWidth, shownPanelWidth, writeListHidden, writeWidth } from './state/columnWidths'
import { BesideChatPane, type BesideChat } from './components/ChatScreen'
import { WorkspaceTabStrip, type TabLabel } from './components/WorkspaceTabStrip'
import {
  NO_WORKSPACE_TABS,
  closeWorkspaceTab,
  dropChatTabs,
  followChat,
  openInNewTab,
  showsTabStrip,
  stepTab,
  tabTarget,
  claimSentSelectionKeepingDraft,
  petChatKey,
  draftTakesBot,
  type WorkspaceTab,
  type WorkspaceTabs
} from './state/workspaceTabs'
import { CHAT_WINDOW_LIMIT, LIVE_CALL_WINDOW_ID, mainWindowTitle } from '@shared/chatWindows'
import { useWindowChoices } from './state/terminalSessions'
import { baseName, pathForDraft } from './state/workspace'
import { useLinkOpener } from './state/linkOpener'
import { terminalMenuRoute } from './state/terminalMenu'
import { HeaderMenu, useHeaderMenu, type HeaderMenuItem } from './components/HeaderMenu'
import { Workbench } from './components/Workbench'
import { CodeBotPicker } from './components/CodeBotPicker'
import { CodeTerminalResume } from './components/CodeTerminalResume'
import { codeBotOver, otherCodeBot, type CodeBotChoice } from './state/codeBot'
import { BENCH_COLUMN, benchHold, benchPlace, chatBelongs, codeFolder, readBenchOpen, shownBenchWidth, writeBenchOpen } from './state/workbench'
import { botPanelKey, readBotPanelTab, writeBotPanelTab } from './state/botPanelTab'
import { BROWSER_COLUMN, askedDraft, browserBounds, readBrowserOpen, shownBrowserWidth, awayLine, useAwayBrowsers, useChatBrowser, writeBrowserOpen } from './state/sharedBrowser'
import { SharedBrowserPanel } from './components/SharedBrowser'
import { BrowserElsewhere } from './components/BrowserElsewhere'
import { browserHeaderButton, useBrowserOpens } from './state/browserButton'
import { FileLinks } from './components/Markdown'
import { ReviewChatContext } from './components/ReviewChanges'
import { CardChatContext, forgetCardState, useCardChat, useCardTapCapabilities } from './state/cardActions'
import { forgetChecklists } from './state/checklists'
import { WorkLinks, type WorkLinkActions } from './components/WorkLinkCard'
import { readChatAhead } from './state/readAhead'
import { usePulse } from './state/usePulse'
import { Icon } from './components/icons'
import { MANAGED_WORK_CAPABILITY, useManagedWork } from './state/managedWork'
import { useMouseBack } from './state/mouseBack'
import { NeedsYou } from './components/NeedsYou'
import { SignIn } from './components/SignIn'
import { Brand, NEW_WINDOW_EVENT, TitleBar } from './components/TitleBar'
import { RailFaces } from './components/RailFaces'
import { setRunningCall, switchEndingCall } from './state/callSwitch'
import { LiveTranscript, prefillRequest, quoteRequest, revealLatest, revealMessage } from './components/Transcript'
import { TranscriptStore, useTranscriptValue } from './state/transcriptStore'
import { useChatOnScreen } from './state/chatOnScreen'
import { useComputerInUse } from './state/computerInUse'
import { awaitingResponse, emptyTranscript } from './state/transcript'
import { liveDoing, stepTitle } from './state/liveDoing'
import { FloatingPet } from './components/FloatingPet'
import { $petsOut, $petsShown, dockPet, takeDropPoint, usePetHosts, useStore as usePetStore } from './state/pets'
import { $petsRoam } from './state/petRoam'
import { petsOutList, petsOutOn } from './state/petsOutList'
import { usePetsOutWhileShellGone } from './state/petsOutShell'
import { usePetSaid } from './state/petSaid'
import { $petReplies, petLines, usePetReplies } from './state/petReplies'
import { petOutKey } from '@shared/petWindows'
import { settledReplyOf } from './state/transcriptReads'
import { useRevealRow } from './state/revealRow'
import { revealChatKey, revealInChat } from './state/revealInChat'
import { panelChatDrawn } from './state/panelChat'
import { forgetSummaries } from './state/stepSummaries'
import { pruneWakeModelCopies } from './state/wakeModelCopies'
import { WAKE_EVENT, wakeBindings, wakeChat, wakeProfiles, type WakeBinding } from './state/wakeSettings'
import { forgetChatLists } from './state/savedChatList'
import { forgetKeptAnswers, setKeptAnswersHost } from './state/keptAnswers'
import { forgetKeptLarge } from './state/keptLarge'
import { forgetSavedTranscript } from './state/savedTranscripts'
import { Spinner } from './components/Spinner'
import { forgetHostCaches } from './state/hostCaches'
import { keepTabs, launchPage, syncedTabs, type LaunchPage } from './state/launchTab'
import { dropFromSavedOrder, PREFS_PATH } from './state/pinnedOrder'
import { useKeptBeside } from './state/useKeptBeside'
import { useFollowUps, usePredictions } from './state/usePredictions'
import { SummaryHost } from './state/useStepSummaries'
import { PRESENTATION_PROMPT } from '@shared/livePresentation'
import { chatDraft, claimedDraftKey, composerDrafts, draftStoreKey } from './state/composerDrafts'
import { giveBackQueueWords } from './state/queueReturn'
import { dropHost } from './state/composerHistory'
import { openElsewhereMessage, owner } from './state/chatTakeover'
import { allBots, currentBotProfile, dropTabsForRenamedProfile, rosterFromProfiles, withoutPinsForRenamedProfile, type Bot } from './state/bots'
import type { ChatRow } from './state/chats'
import { isBotChatTitle } from './state/botChatTitle'
import { dmAuthorBot } from './state/inboundDMAuthor'
import { forgetAvatars, forgetBotAvatar, setAvatarHost, useBots } from './state/useBots'
import { mentionCandidates, withMentionNote, withoutMentionNote } from './state/botMentions'
import { disbandWarning, followRoom, type Room } from './state/groups'
import { disbandOn, readRoomChatsKept, useRooms } from './state/useGroups'
import { sessionCreate, useChat } from './state/useChat'
import { useChatList } from './state/useChatList'
import { askedInChat, chatIdsOf, opensWork, profileWaits, rowCards, unmatchedWaiting, waitingProfileNames, type WaitingRow } from './state/needsYou'
import { useRequests, useWaiting } from './state/useNeedsYou'
import { clearExpired, useExpiredQuestions } from './state/expiredQuestions'
import {
  askNotification,
  inviteNotification,
  isWatching,
  keepChatRef,
  newlyArrived,
  notificationsEnabled,
  requestNotification,
  setNotificationsEnabled,
  showNotification,
  showSpec,
  placedNotification,
  turnNotification,
  TurnReplies,
  turnTells,
  type ChatRef,
  type NotificationSpec
} from './state/notifications'
import { notifiedOpen, notifiedRef, storedIdOf, whoseChat, type ListedChats } from './state/notificationChat'
import { cleanTitle } from './state/text'
import { chatReadIds, closeCompletionNotificationsForSessions, reconcileWaitingNotifications, trackNotification, waitingListIds } from './state/notificationTracking'
import { reportNotificationRead, useNotificationClears } from './state/notificationClears'
import { normalizeHost, notificationScope, profileKey } from './state/notificationScope'
import { turnDecision } from './state/quietTurns'
import { askerLine } from './state/presented'
import type { StagedAttachment } from './state/attachments'
import type { QuoteRequest } from './state/quote'
import { botChatResetRefused, looksLikeSlashCommand, offScreenCallRefusal, SEND_REFUSED, sendDidNotGo } from './state/slash'
import { UsagePage } from './components/UsagePage'
import { ModelsPage } from './components/ModelsPage'
import { HostActions, confirmGatewayRestart } from './components/HostActions'
import { hostReachable, onRestartAsked, askRestart, updateBanner, useHostActions } from './state/hostActions'
import { ArtifactsPanel, type OtherStore } from './components/ArtifactsPanel'
import { includedInAll, onLeftOutChange, readLeftOut, soleBotInAll } from './state/profileGroups'
import { CapabilitiesPage } from './components/CapabilitiesPage'
import { onAppsDirectory, type AppsRequest } from './state/appsDirectory'
import { onModelsSettings, type ModelsRequest } from './state/modelsLink'
import { onUsageSettings, openUsageSettings, RING_FRESH_MS, usePlanLimits } from './state/planLimits'
import { MemoryPage } from './components/MemoryPage'
import { PlanDock } from './components/PlanDock'
import { BackgroundWorkDock } from './components/BackgroundWorkDock'
import { useChatTasks } from './state/useChatTasks'
import { useInbox } from './state/useInbox'
import { inboxProfileLabel, inboxProfilesFor } from './state/inbox'
import { useReplySpeeds } from './state/useReplySpeeds'
import type { TaskFocus } from './components/KanbanBoard'
import { ControlDock } from './components/ControlDock'
import { DockMotion } from './components/DockMotion'
import { useAgents } from './state/useAgents'
import { chatPlan } from './state/plan'
import { BotEditor } from './components/BotEditor'
import { TakeoverSettings } from './components/TakeoverSettings'
import { ConnectionActionsContext } from './components/ConnectionCardView'
import { NewBot, type NewBotDashboard } from './components/NewBot'
import { toolCardsOpen, useChatDisplay } from './state/display'
import { useBusyMode } from './state/busyMode'
import { ConfigPage } from './components/ConfigPage'
import { ConduitPluginPage } from './components/ConduitPluginPage'
import { WorkstreamsGuide } from './components/WorkstreamsGuide'
import { ExampleThread } from './components/ExampleWork'
import { guideTitle } from './components/Discovery'
import { askGuide, noteWorkOpened } from './state/discovery'
import { usePanelFocus, useSectionFocus, useWorkWayBack } from './state/sectionFocus'
import { VaultPage } from './components/VaultPage'
import { AppearancePage } from './components/AppearancePage'
import { InterfaceSizeHint } from './components/InterfaceSizeSetting'
import { SpeaksWithSettings, useSpeaksWithTitle } from './components/SpeaksWithSettings'
import { VoiceCallsSettings } from './components/VoiceCallsSettings'
import { HermesSpeechSettings } from './components/HermesSpeechSettings'
import { MultiplayerPage } from './components/MultiplayerPage'
import { BotDirectoryPage } from './components/BotDirectoryPage'
import { RoomInviteCard } from './components/RoomInviteCard'
import { useRoomInvites } from './state/useRoomInvites'
import { useRoomCopies } from './state/useRoomCopies'
import { useRoomDrafts } from './state/useRoomDrafts'
import { NewGroupChat } from './components/NewGroupChat'
import { RoomDraftCard } from './components/RoomDraftCard'
import { canLeave as canLeaveCopy, copyApprovals, copyRoom, isOver } from './state/roomCopies'
import { LOOKS_READ_MS } from './state/roomLooks'
import { useRoomLooks, type PersonPicture } from './state/useRoomLooks'
import { usePresented } from './state/usePresented'
import { ConfirmPanel } from './components/ConfirmPanel'
import { everyWhileVisible } from './state/visibility'
import { ROOM_LINKS_CAPABILITY } from './state/roomLinks'
import { BOT_DIRECTORY_CAPABILITY } from './state/botDirectory'
import { ChatQueueDock } from './components/ChatQueueDock'
import { LiveWorkDock } from './components/LiveWorkDock'
import { ChatCheckLine } from './components/ChatCheckLine'
import { useLiveWork } from './state/useLiveWork'
import { AppLockSetting, LockedScreen } from './components/AppLock'
import { AskDashboardSetting, DashboardChoice } from './components/AskDashboard'
import { CombineDashboardsSetting, HostBadgeMark } from './components/CombinedDashboards'
import {
  BotsAutoOpenHold,
  hostBadge,
  keptHiddenBots,
  keptStateLabel,
  showProfileAfterSwitch,
  editProfileAfterSwitch,
  forgetAfterSwitch,
  type HostBadge,
  openRoomAfterSwitch,
  otherHostsChats,
  otherHostsWaiting,
  patchKeptChat,
  refreshKeptHostChats,
  takeBotAfterSwitch,
  takeProfileAfterSwitch,
  takeEditProfileAfterSwitch,
  keptWorkKey,
  takeRoomAfterSwitch,
  newChatAfterSwitch,
  takeNewChatAfterSwitch,
  openChatAfterSwitch,
  takeChatAfterSwitch,
  useKeptBots,
  useKeptWork,
  useListedOthers,
  useKeptRooms,
  useKeptCanDisband,
  useKeptGuestHosts,
  dropKeptRoom,
  keptChatsRead,
  dropKeptCopy,
  combinedRooms,
  type OtherRoom,
  useKeptChats,
  useKeptPulse,
  pulseChips,
  useKeptHosts,
  useKeptWaiting,
  writeLastHost,
  type KeptWaitingRow,
  type OtherBot,
  type OtherChatRow,
  KEPT_BOTS_CHANGED
} from './state/keptHosts'
import { categoryFiler, categoryPatch, refilingRooms, useCategoryOrder, useRoomCategories } from './state/botCategories'
import { chatCategoryNames, forgetChatCategory, useChatCategories, useListedChatCategories } from './state/chatCategories'
import { ManageCategoriesSheet, promptDeleteChatCategory, promptRenameChatCategory } from './components/ManageCategoriesSheet'
import { StepSummarySettings } from './components/StepSummarySettings'
import { LiveActivitySetting } from './components/LiveActivitySetting'
import { ReplySpeedSetting } from './components/ReplySpeedSetting'
import { CronReportSetting } from './components/CronReportSetting'
import { ReportVoice } from './components/ReportReadButton'
import { PromptCacheSetting } from './components/PromptCacheSetting'
import { PredictiveSettings } from './components/PredictiveSettings'
import { advancedSections, chatSections, workspaceSections } from './state/profileConfig'
import { canDelete, duplicateBot, writeMeta } from './state/botActions'
import { AskedQuestionBar, WorkPanel } from './components/WorkPanel'
import { PanelTabs, workCount, type PanelTab } from './components/PanelTabs'
import { ChatHeader } from './components/ChatHeader'
import { categoryStep, chatMenuItems, filingUnpin, projectChatRow, type ChatMenuSteps } from './state/chatMenu'
import { copyToClipboard } from './state/sessionRef'
import { exportChat } from './state/chatExport'
import { useChatCall } from './components/ChatCall'
import { CallChatBridge, type CallChatData, type CallChatTarget } from './components/CallChatBridge'
import { screenKey } from '@shared/screenWindows'
import { useWork, useWorkSessions, type BotWork } from './state/useWork'
import { shownTitle, type WorkItem, type WorkSnapshot } from './state/work'
import { workChat, workOnScreen, type WorkBot, type WorkMatch } from './state/workSide'
import { landsWithBots, openWorkLink } from './state/workLinks'
import { HermesCallSettings } from './components/HermesCallSettings'
import { DictationWordsSettings } from './components/DictationWordsSettings'
import { WakePhraseSettings } from './components/WakePhraseSettings'
import { IncomingCall } from './components/IncomingCall'
import { ringMissedWhileBusy, declineOnHost, useRings, type Ring, type RingHost } from './state/rings'
import { ringChatTarget, sameProfile } from './state/ringAnswer'
import { ringBrief } from './state/callBrief'
import { heldTestRingLine, isTestRing, testCallSpokenLine } from './state/callSettings'
import { computerCanSpeak, speakOnComputer } from './state/speechOutput'
import { VoiceLink, VoiceModeSettings } from './components/VoiceModeSettings'
import { readAloud, readsRepliesAloud, setReadsRepliesAloud } from './state/readAloud'
import { READ_ALOUD_SPEEDS, readAloudSpeed, setReadAloudSpeed, speedLabel } from './state/classicVoice'
import { useCommands } from './state/useCommands'
import { authorityMutation, busyOnGateway, moveChat, mutateSession, readPinned } from './state/chatActions'
import { branchPlan } from './state/branch'
import { ROOM_CHATS_CAPABILITY, sameAsk, wrapUpPrompt, type PendingAsk, type RoomChatAgent } from './state/roomChats'
import { openRoomChatHere } from './state/roomChatOpen'
import { DockedRoomFrame } from './components/DockedRoom'
import type { DockedRoomRequest } from '@shared/chatWindows'
import { moveTargetsFor, parseProjects, type Project, type ProjectChat } from './state/projects'
import { folderStart, newChatProjects, projectFor } from './state/projectFolders'
import { ProjectForm } from './components/NewProjectForm'
import { useChatFolder } from './components/ChatFolder'
import { CHAT_MOVED_KEY } from './state/projects'
import { useAnsweringBots, useKeptLiveStatus, useLiveStatus, type KeptLiveTarget } from './state/liveStatus'
import { loadPins, newPin, pinsOfChat, savePins, type PinnedReply } from './state/pinnedReplies'
import { PinnedRepliesSheet, type PinControls } from './components/PinnedReplies'
import { BOTS_READ_CAPABILITY, noteRoomRead, useBotsReadSync, useReadOnceWatched } from './state/botsReadSync'
import { botSeenKey, botUnread as isBotUnread, roomSeenKey, roomUnread as isRoomUnread, seeBot, seeRoom, seedRooms, useBotsSeen, useSeesBotChat, useShownBot } from './state/botsUnread'
import { loadMarks, saveMarksSoon, toggleStar, isStarred, isUnread as isRowUnread, showsUnread, projectChatUnread as projectChatUnreadIn, type ChatMarks } from './state/chatMarks'
import { chatsOpened } from './state/chatOpens'
import { CHAT_SYNC_CAPABILITY, useChatSync } from './state/chatSync'
import { BADGE_MODE_EVENT, badgeCount, badgeImage, badgeWaitingIds, loadBadgeMode, pulseDueCount, type BadgeMode } from './state/appBadge'
import { LIST_HIDING_EVENT, LIST_HIDING_KEYS, unreadListedIds, wantsProjectTree } from './state/listedChats'
import { hiddenNow, projectIndex, readHiddenProjects } from './state/hiddenProjects'
import { hiddenSourcesReader } from './state/hiddenSources'
import { AppBadgeSetting } from './components/AppBadgeSetting'
import { NotificationSoundSetting } from './components/NotificationSoundSetting'
import { loadNotificationSound, playNotificationSound, withNotificationSound } from './state/notificationSound'
import { readRowFor, useOpenChatRead } from './state/openChatRead'
import { isDone, useChatDone } from './state/chatDone'
import { holdRunningTurns, useHiddenRowReads } from './state/hiddenRows'
import { noteReplacedChat } from './state/newChatReset'
import { botsWithLatestPreviews, previewAsks, useLatestPreviews, withLatestPreviews } from './state/latestPreviews'
import { muteOf, muteOfTarget, muteProfilesToAsk, turnNotifies, useChatMute, type MuteTarget } from './state/chatMute'
import { SCALES, applyScale, glyphs, nextScale, readScale, reservedCombos, scaleFromStorage, sectionTitle, shortcutFor, wheelSteps } from './state/shortcuts'
import type { PaletteItem } from './state/palette'
import { pressRecord, recordsHere } from './state/recordKey'
import { CommandPalette, sheetInFront } from './components/CommandPalette'
import { ShortcutsSheet } from './components/ShortcutsSheet'
import { HotkeySetting } from './components/HotkeySetting'
import { LoginItemSetting } from './components/LoginItemSetting'
import { ReopenChatWindowsSetting } from './components/ReopenChatWindowsSetting'
import { PcControlSetting } from './components/PcControlSetting'
import { VoiceControlSettings } from './components/VoiceControlSettings'
import { ThisComputerSetting } from './components/ThisComputerSetting'
import { StudioSetting } from './components/StudioSetting'
import { WorkbenchSetting } from './components/WorkbenchSetting'
import { SharedBrowserSetting } from './components/SharedBrowserSetting'
import { FarPcControl, farPcBots, usePcControl, usePcControlState } from './state/pcControl'
import { MenuBarSettings } from './components/MenuBarSettings'
import { GraphicsSetting } from './components/GraphicsSetting'
import { AttachmentLimitSetting } from './components/AttachmentLimitSetting'
import { TerminalSettings } from './components/TerminalSettings'
import { SectionRail } from './components/SectionRail'
import { HermesPluginPage } from './components/HermesPluginPage'
import { $contributions, pluginNavItems, routeFor } from './plugins/contributions'
import { $chatsOnScreen, paneOfTab, paneTab, pluginPanes } from './plugins/panes'
import { PluginPanePanel } from './components/PluginPanePanel'
import { StudioPanel, useStudioBeside } from './components/StudioPanel'
import { setActionRunner, setNavigator, useValue } from './plugins/sdk'
import { useWindowPlugins } from './state/windowPlugins'
import { useHostChatState } from './state/pluginHostState'
import { acceleratorComboName, comboLabel, commandFor, pluginCommands } from './plugins/commands'
import { refreshKeptTheme } from './plugins/themes'
import { $pluginSettingsRequest, openPluginSettings, pluginSettingsPages, pluginSettingsTarget, takePluginSettingsRequest } from './plugins/settingsPages'
import { PluginSettingsPage } from './components/PluginSettingsPage'
import { fallbackAfterUnpin, launchInstead, pinnedSections, readRailLayout, resolveInitialSection, setSectionPinned, visibleRailSections, writeRailLayout, type RailLayout, type RailSection } from './state/railSections'
import { CallTranscriptSheet } from './components/CallTranscriptSheet'
import { loadChatCalls, type CallTranscript, type ChatCall } from './state/voiceCalls'
import { LANGUAGES, LANGUAGE_NAMES, t } from '@shared/i18n'
import { ask, askText, tell, useDialogsEndWithPage } from './state/dialogs'
import { useGuestOwners } from './state/guestApp'
import { showDashboard, useGuestOver } from './state/guestOver'
import { guestRoute, revokedTitle } from './state/guestCopy'
import { GuestApp } from './components/guest/GuestApp'
import { GuestReminderCall } from './components/guest/GuestReminderCall'
import { openGuestChat, useGuestNotifications } from './state/guestNotify'
import { useGuestReminderNotifications } from './state/guestReminders'
import { GUEST_OPEN_HOME_EVENT } from '@shared/guestReminders'
import { GuestJoin } from './components/guest/GuestJoin'
import { ShareWithGuestSheet, type OwnBot } from './components/OwnerGuests'
import { ownerClient, type OwnerClient } from './state/guestReadiness'
import { liveGuestShare } from './state/guestShare'
import { GUESTS_CAPABILITY, isGuestPrivate, refreshGuestChats, useGuestChats, withGuestStarter, type GuestsHttp } from './state/guests'
import { readLinkName } from './state/roomLinks'
import { isNewChatUrl, newChatLink, NEW_CHAT_PREVIEW_MAX, type NewChatLink } from '@shared/linkUrls'
import { Select } from './components/Select'
import { ChatWidthSetting } from './components/ChatWidthSetting'
import { ChatRowsSetting } from './components/ChatRowsSetting'
import { EnterSendsSetting } from './components/EnterSendsSetting'
import { KeptPane } from './components/KeptPane'
import { PanelPresence } from './components/PanelMotion'
import { usePanelPresence } from './state/panelMotion'
import { farChatWindow } from './state/farChatWindow'
import { DockedChatPane, tellDockedLiveCall, tellDockedRecord, tellDockedShown, tellDockedSidePanel, type DockedChat, type DockedFrame } from './components/DockedChat'
import { DockedPulseFrame } from './components/DockedPulse'
import { keepsBotChatPlace } from './state/chatPlaces'
import { botSideScroll, ScrollPane, useBackScroll, useShownAgain } from './state/keptScroll'
import { dashboardWindowHost } from '@shared/dashboardWindows'
import { updateWaits } from '@shared/updates'
import { useQuoteDesk } from './state/quoteDesk'

/** A dashboard window's Hermes (the whole app on it, beside the main window); null in the main window. */
const DASHBOARD_WINDOW = dashboardWindowHost(window.location.hash)

/** The guests routes on the dashboard on screen. */
const guestsHttp: GuestsHttp = (method, path, body, timeoutMs) => gateway.http(method, path, body, timeoutMs)
/** A call's transcript while no call reads it. */

/** The host's synced preferences, for the bots' order. */
const prefsHttp = (method: 'GET' | 'PUT', path: string, body?: unknown) => gateway.http(method, path, body)
const otherCategoriesHttp = (host: string, method: 'GET' | 'PUT', path: string, body?: unknown) => keptGateway(host).http(method, path, body)
/** A call's screen for the instant before its off-screen chat's bridge has drawn. */
const EMPTY_CALL_STORE = new TranscriptStore(emptyTranscript)

export function App() {
  const [status, setStatus] = useState<ConnectionStatus | null>(null)

  useEffect(() => {
    const off = window.conduit.onStatus(s => {
      rememberHostNames(s.hosts)
      setStatus(s)
    })
    void window.conduit.status().then(s => {
      rememberHostNames(s.hosts)
      setStatus(current => current ?? s)
    })
    return off
  }, [])

  const [adding, setAdding] = useState(false)
  // Guest access (the main window only): Join as guest's text ('' for a blank card), the guest app over the full app
  // (Settings > Multiplayer > Shared with you), and the guest app's "Have your own Hermes?".
  const guestOwners = useGuestOwners()
  const [guestJoin, setGuestJoin] = useState<string | null>(null)
  const [wantsOwnLogin, setWantsOwnLogin] = useState(false)
  const signedOut = !!status && (status.phase === 'signed-out' || (status.phase === 'failed' && !status.url))
  const [guestOver, setGuestOver] = useGuestOver(!DASHBOARD_WINDOW, signedOut)
  useEffect(() => {
    if (DASHBOARD_WINDOW) return
    const guest = window.conduit?.guest
    if (!guest) return
    const stopInvites = guest.onInvite(text => setGuestJoin(text))
    const stopNotices = guest.onRevoked(notice => void tell(revokedTitle(notice)))
    return () => {
      stopInvites()
      stopNotices()
    }
  }, [])
  // A guest reply finished, or asks, in a chat not on screen: a notification whose click opens that chat.
  useGuestNotifications(!DASHBOARD_WINDOW, (owner, bot, chat) => {
    setGuestOver(true)
    openGuestChat({ owner, bot, chat })
  })
  // A reminder came round: a notification whose click opens its chat, or the guest home.
  useGuestReminderNotifications(!DASHBOARD_WINDOW, {
    chat: (owner, bot, chat) => {
      setGuestOver(true)
      openGuestChat({ owner, bot, chat })
    },
    home: () => {
      setGuestOver(true)
      window.dispatchEvent(new Event(GUEST_OPEN_HOME_EVENT))
    },
  })
  // Edit Connection: the open host's address and sign-in, on the sign-in card.
  const [editing, setEditing] = useState<HostSummary | null>(null)
  // Repair Connection: a host that can't connect, changed in its place. It
  // stays up through its own sign-in's connecting until the host opens.
  const [repairing, setRepairing] = useState<HostSummary | null>(null)
  // A new host signed in (or the sign-in screen otherwise left): back to the app.
  const url = status?.url
  useEffect(() => setAdding(false), [url])
  // The launch list's combined row opens the member used last.
  useEffect(() => {
    if (url && !DASHBOARD_WINDOW) writeLastHost(url)
  }, [url])
  // A dashboard window is named for its Hermes, in the taskbar and the window list.
  useEffect(() => {
    if (DASHBOARD_WINDOW) document.title = `${hostName(DASHBOARD_WINDOW)} – Conduit`
  }, [status?.hosts])
  // Model pickers open on the catalog kept from this host's last answer, never another host's.
  setCatalogHost(url ?? '')
  setKeptAnswersHost(url ?? '')
  setDesktopCardsHost(url ?? '')
  setKanbanHost(url ?? '')
  setPictureHost(url ?? '')
  const phase = status?.phase
  // Sends are reported on this dashboard, and what its plugin takes is read again when it comes back from a restart.
  useTurnSurfaceHost(phase, url)
  // A host Hermes signed out opens on Repair; one that opens needs none.
  useEffect(() => {
    if (phase === 'open') setRepairing(null)
    else if (phase === 'failed' && url) setRepairing(current => (current?.url === url ? current : savedHost(status?.hosts, url)))
  }, [phase, url]) // eslint-disable-line react-hooks/exhaustive-deps
  // Whether this dashboard's plugin reads ?conduit_profile= for another profile's routes, or an older one keeps ?profile=.
  useDashboardProfiles(phase, url)
  // Which plugin versions this dashboard and the ones beside it install (Settings > Conduit plugin).
  usePluginChannelSync(phase, url)
  // A host signed out or removed takes the summaries of its runs of steps, and its saved chat list, with it.
  const hostList = status?.hosts?.map(h => h.url).join('\n')
  useEffect(() => {
    if (hostList === undefined) return
    forgetSummaries(hostList ? hostList.split('\n') : [])
    forgetChatLists(hostList ? hostList.split('\n') : [])
    forgetKeptAnswers(hostList ? hostList.split('\n') : [])
    void forgetKeptLarge(hostList ? hostList.split('\n') : [])
    forgetHostCaches(hostList ? hostList.split('\n') : [])
    forgetCardState(hostList ? hostList.split('\n') : [])
    forgetChecklists(hostList ? hostList.split('\n') : [])
  }, [hostList])
  // Another dashboard shown: the pets on screen are its bots', not the last one's.
  usePetHosts(url, hostList)

  // Connection shows only when something's wrong, on the dashboard button (Eric, 2026-11-26), worked out here so
  // the title bar's brand, which stands in for the rail's while a banner is up, shows it too (desktop#594).
  const away = useAway(phase ?? 'signed-out', url ?? '')
  const keptForAlert = useKeptHosts(url ?? '')
  const updateAway = updateBanner(useHostActions(url ?? '').update)

  // A Live call shortcut or the tray's Start Live Call with no dashboard open (locked, signed out, picking or
  // adding one): the window comes forward, as the shell that would start the call isn't there to hear it.
  const shellShown = useRef(false)
  useEffect(
    () =>
      window.conduit.onMenu(action => {
        if ((action === 'live-call' || action === 'live-call-here') && !shellShown.current) window.conduit.window.show()
      }),
    []
  )
  // The open window: everything but the lock, sign-in and dashboard pick, which keep the brand in the title bar.
  const inShell =
    !!status &&
    status.phase !== 'locked' &&
    !editing &&
    !adding &&
    !(repairing && status.phase !== 'open') &&
    !(status.phase === 'signed-out' && status.choosing && status.hosts?.length) &&
    !(signedOut || status.phase === 'failed')
  // Signed out, locked or failed, the shell goes and its pets' windows with it; a dashboard switch remounts the
  // keyed Shell but keeps the windows, which follow the new dashboard through the host in their state. Called
  // before the early return below so every render runs the same hooks (status starts null on a launch).
  usePetsOutWhileShellGone(inShell)
  if (!status) return <div className="app" />
  const switchTo = async (url: string) => {
    if (!(await switchEndingCall(hostName(url)))) return
    setRepairing(null)
    void window.conduit.switchHost(url)
  }
  // Open in New Window on another saved Hermes: the main window's host list only (a dashboard window stays on its own).
  const openWindow =
    DASHBOARD_WINDOW || !window.conduit.openDashboardWindow
      ? undefined
      : (url: string) =>
          void window.conduit.openDashboardWindow?.(url).then(
            opened => {
              // Past the computer's cap of live dashboards, it says so rather than doing nothing.
              if (!opened) void tell(t('Close another Hermes window first: CollaborativeIA keeps up to twelve Hermes connected at once.'))
            },
            () => undefined
          )
  const onRepair = () => status.url && setRepairing(savedHost(status.hosts, status.url))
  const brand = {
    subtitle: signedOut ? undefined : status.hostLabel,
    // A dashboard window lists only its own Hermes: it neither switches nor opens others.
    hosts: DASHBOARD_WINDOW ? status.hosts?.filter(h => h.url === DASHBOARD_WINDOW) : status.hosts,
    currentUrl: status.url,
    onSwitch: DASHBOARD_WINDOW ? undefined : switchTo,
    onOpenWindow: openWindow,
    alert: inShell
      ? brandAlert({
          phase: status.phase,
          error: status.error,
          retryInSeconds: status.retryInSeconds,
          away,
          currentUrl: status.url,
          hosts: status.hosts,
          kept: keptForAlert,
          name: hostName,
          onRetry: () => void window.conduit.reconnect(),
          onRepair,
          onSignIn: url => void switchTo(url),
          updating: !!updateAway
        })
      : null
  }
  shellShown.current = inShell
  return (
    <div className="app">
      <TitleBar {...brand} bare={inShell} />
      {DASHBOARD_WINDOW && !inShell ? (
        <DashboardWindowAway url={DASHBOARD_WINDOW} />
      ) : status.phase === 'locked' ? (
        <LockedScreen />
      ) : editing ? (
        <SignIn editing={editing} onCancel={() => setEditing(null)} onDone={() => setEditing(null)} />
      ) : adding ? (
        <SignIn onCancel={() => setAdding(false)} />
      ) : repairing && status.phase !== 'open' ? (
        <SignIn
          key={repairing.url}
          editing={repairing}
          repairing
          notice={status.phase === 'failed' ? status.error : undefined}
          onCancel={status.phase === 'reconnecting' ? () => setRepairing(null) : undefined}
          onDone={() => setRepairing(null)}
        />
      ) : status.phase === 'signed-out' && status.choosing && status.hosts?.length ? (
        <DashboardChoice hosts={status.hosts} onAdd={() => setAdding(true)} />
      ) : signedOut && !DASHBOARD_WINDOW && guestRoute(false, !!guestOwners?.length, wantsOwnLogin) === 'guest' ? (
        <GuestApp owners={guestOwners ?? []} onConnectOwn={() => setWantsOwnLogin(true)} onJoinAnother={() => setGuestJoin('')} />
      ) : signedOut || status.phase === 'failed' ? (
        <SignIn
          notice={status.error}
          onCancel={signedOut && guestOwners?.length ? () => setWantsOwnLogin(false) : undefined}
          onJoinAsGuest={DASHBOARD_WINDOW ? undefined : () => setGuestJoin('')}
        />
      ) : (
        // Each host gets a fresh window state: its chats, bots and rooms are its own.
        <SummaryHost.Provider value={status.url ?? ''}>
          <Shell
            key={status.url}
            status={status}
            onAddHost={() => void switchEndingCall(null).then(ok => ok && setAdding(true))}
            onEditHost={host => void switchEndingCall(null).then(ok => ok && setEditing(host))}
            onRepair={onRepair}
            brand={brand}
          />
        </SummaryHost.Provider>
      )}
      {/* Over whatever is on screen: a guest link opened beside a signed-in owner leaves the dashboard as it was. */}
      {guestJoin !== null ? (
        <div className="guest-overlay">
          <GuestJoin
            initialText={guestJoin}
            onCancel={() => setGuestJoin(null)}
            onJoined={() => {
              setGuestJoin(null)
              setWantsOwnLogin(false)
            }}
          />
        </div>
      ) : guestOver && inShell ? (
        <div className="guest-overlay">
          <GuestApp owners={guestOwners ?? []} insideFullApp onClose={() => setGuestOver(false)} onJoinAnother={() => setGuestJoin('')} />
        </div>
      ) : null}
      {DASHBOARD_WINDOW ? null : <GuestReminderCall />}
    </div>
  )
}

type Section = 'bots' | 'room' | 'chats' | 'tasks' | 'pulse' | 'artifacts' | 'inbox' | 'pages' | 'needs' | 'code' | 'settings' | 'plugin'

const REOPEN_SECTION = 'conduit.reopen-section'

/** Switches with something carried over (state/keptHosts' …AfterSwitch); a switch that didn't happen drops it. */
function switchCarrying(url: string): void {
  void window.conduit.switchHost(url).then(switched => switched || forgetAfterSwitch(url), () => forgetAfterSwitch(url))
}

/** Comes back to Settings once a page that takes the whole window (Connection Setup, Add another Hermes) closes. */
function reopenSettings(): void {
  try {
    sessionStorage.setItem(REOPEN_SECTION, 'settings')
  } catch {
    // Opens on the first tab instead.
  }
}

/**
 * Settings after a language change reloads the window; else the first tab the phone's layout shows.
 */
function reopenedSection(host: string): Section {
  try {
    const saved = sessionStorage.getItem(REOPEN_SECTION)
    sessionStorage.removeItem(REOPEN_SECTION)
    if (saved === 'settings') return 'settings'
  } catch {
    // A launch.
  }
  return launchPage(host)
}

/** The saved host at `url`, or its address alone when the list doesn't have it yet. */
function savedHost(hosts: HostSummary[] | undefined, url: string): HostSummary {
  return hosts?.find(host => host.url === url) ?? { url, method: 'password' }
}

/** The connection banner's words while an update started here has Hermes away (state/hostActions' updateBanner). */
function updateAwayText(away: NonNullable<ReturnType<typeof updateBanner>>): string {
  if (away === 'updating') return `${t('Updating Hermes…')} ${t("CollaborativeIA reconnects when it's back.")}`
  if (away === 'restarting') return `${t('Hermes is restarting on the new version…')} ${t("CollaborativeIA reconnects when it's back.")}`
  if (away === 'notBack') return `${t("Hermes hasn't come back after its update.")} ${t('The update may have stopped. If Hermes stays away, start it on the host.')}`
  return `${t("Couldn't update Hermes")}. ${t('The update may have stopped. If Hermes stays away, start it on the host.')}`
}

function Shell({
  status,
  onAddHost,
  onEditHost,
  onRepair,
  brand
}: {
  status: ConnectionStatus
  onAddHost: () => void
  onEditHost: (host: HostSummary) => void
  onRepair: () => void
  /** The brand and Hermes switcher, at the top of the rail's island (Brand with `inRail`). */
  brand: ComponentProps<typeof Brand>
}) {
  // Before any picture is read for this host: its pictures are kept under it.
  useState(() => setAvatarHost(status.url ?? ''))
  const connected = status.phase === 'open'
  const windowChoices = useWindowChoices(status)
  const [railLayout, setRailLayout] = useState<RailLayout>(() => readRailLayout())
  /** Files dropped on the floating pet, for the chat's composer to attach (FloatingPet's onFiles). */
  const [petFiles, setPetFiles] = useState<{ id: number; files: File[] } | null>(null)
  const [section, setSection] = useState<Section>(() => {
    const first = resolveInitialSection(reopenedSection(status.url ?? ''), railLayout)
    // Studio opens a window, never a section of this one
    return first === 'studio' ? 'chats' : first
  })
  useSectionFocus(section)
  // A chat's Kanban task opened from its line: Tasks > Board opens it on its board.
  const [taskFocus, setTaskFocus] = useState<TaskFocus | null>(null)
  const clearTaskFocus = useCallback(() => setTaskFocus(null), [])
  const pinnedRail = useMemo(() => pinnedSections(railLayout), [railLayout])
  const pinnedRailRef = useRef(pinnedRail)
  // A Hermes Desktop plugin's page (plugins/manager.ts): which one is on screen while `section` is 'plugin'.
  const [pluginPath, setPluginPath] = useState('')
  const pluginContributions = useValue($contributions)
  const pluginPages = useMemo(() => pluginNavItems(pluginContributions), [pluginContributions])
  useEffect(() => {
    // `host.navigate`: a plugin's own route opens its page; any other path is Hermes Desktop's and goes nowhere here yet.
    setNavigator(path => {
      // Hermes Desktop's link to a plugin's settings page opens it in Conduit's Settings.
      const settings = pluginSettingsTarget(path)
      if (settings) {
        openPluginSettings(settings)
        setSection('settings')
        return
      }
      if (!routeFor($contributions.get(), path)) return
      setPluginPath(path)
      setSection('plugin')
    })
    return () => setNavigator(() => {})
  }, [])
  useWindowPlugins(status.phase, status.url)
  // A question still up when this page goes (a dashboard switch, sign-out, lock) goes with it (issue 1646).
  useDialogsEndWithPage()
  const selectRailSection = useCallback((target: RailSection) => {
    // Studio is a window of its own, beside the chats
    if (target === 'studio') return window.conduit.openStudio()
    if (target === 'chats') setBotsSide(false)
    setSection(target)
  }, [])
  // A bot opened from Bots home keeps the bots, and its workstreams, in the sidebar (as the iPad's Bots column
  // stays beside an open Bot Chat) until Chats in the rail asks for the sessions list.
  const [botsSide, setBotsSide] = useState(false)
  /** Chats has been open: from then on its pane stays mounted, only hidden. */
  const [chatsSeen, setChatsSeen] = useState(section === 'chats')
  if (section === 'chats' && !chatsSeen) setChatsSeen(true)
  const chatsShown = chatsSeen || section === 'chats'
  /**
   * A group chat opened from the chat list's Group chats (desktop#2649) keeps that list beside it, over the chat it
   * was opened over, as another dashboard's chat docks there; one opened anywhere else has the bots beside it.
   */
  const [groupFromChats, setGroupFromChats] = useState(false)
  const groupInChats = section === 'room' && groupFromChats
  const groupInChatsRef = useRef(groupInChats)
  groupInChatsRef.current = groupInChats
  const onChats = section === 'chats' || groupInChats
  useEffect(() => {
    if (section !== 'room') setGroupFromChats(false)
  }, [section])
  /** Where the window goes when the group chat on screen is gone: the list it was opened from. */
  const leaveGroup = useCallback(() => setSection(current => (current === 'room' ? (groupInChatsRef.current ? 'chats' : 'bots') : current)), [])
  // `folder`: a new chat started in a project works there.
  /** The dashboard on screen, for a chat coming back from a window of its own. */
  const statusUrlRef = useRef(status.url)
  statusUrlRef.current = status.url
  // Every New Chat is numbered, the first one too, so its picks come back with its tab (desktop#661).
  const draftCount = useRef(0)
  /** A New Chat's draft key, kept by the id Hermes named for it, so the floating pet sees one chat across the claim. */
  const claimedDrafts = useRef(new Map<string, string>())
  const [selected, setSelected] = useState<{ id: string | null; profile?: string; title?: string; botChat?: boolean; folder?: string; draft?: number }>(() => ({ id: null, draft: ++draftCount.current }))
  /**
   * The chat a send from a New Chat just made: its draft and its sends still out move to the chat's own key, and the
   * tab's New Chat draft stays empty for the next one (desktop#1130). It is passed to the composer for the one render
   * the id lands in, then dropped.
   */
  const [draftClaim, setDraftClaim] = useState<{ id: string } | null>(null)
  const draftClaimedKey = claimedDraftKey(draftClaim, selected)
  const draftClaimKey = draftClaimedKey ? { key: draftClaimedKey } : null
  useEffect(() => {
    if (draftClaim) setDraftClaim(null)
  }, [draftClaim])
  /**
   * Another combined dashboard's chat opened in place, in the chat pane (the
   * phone's no-switch open, stage 2). It shows over the chat it was opened
   * over: anything that opens a chat here (a row, a bot, New Chat, a call)
   * sets `selected` again, which closes it.
   */
  const roster = useBots(connected, status.url ?? '')
  const rosterAll = useMemo(() => allBots(roster), [roster.bots, roster.hidden])
  const selectedProfile = useMemo(
    () => currentBotProfile(selected.profile, rosterAll),
    [selected.profile, rosterAll]
  )
  // Same profile treating a renamed bot's previous key (or display title) as
  // its roster's current key, so a rewritten selection still matches rows and
  // pane titles that carry the old key.
  const sameBotProfile = useCallback(
    (a?: string, b?: string) =>
      (currentBotProfile(a, rosterAll) ?? 'default').toLowerCase() ===
      (currentBotProfile(b, rosterAll) ?? 'default').toLowerCase(),
    [rosterAll]
  )
  // `bots`: the bots list stays beside it, as beside a chat here that is a bot's (its Bot Chat, or a workstream picked under the bot).
  const [docked, setDocked] = useState<{ chat: DockedChat; over: typeof selected; fromWindow?: boolean; bots?: boolean } | null>(null)
  const dockedChat = docked && docked.over === selected ? docked.chat : null
  const dockedRef = useRef(dockedChat)
  dockedRef.current = dockedChat
  // The docked chat's frame, told from here when Chats shows or goes: the pane sits in Chats' KeptPane, which
  // doesn't render it again while another section shows, so it couldn't tell the frame itself.
  const dockedFrame = useRef<DockedFrame | null>(null)
  const dockedShown = useRef(true)
  // A call in the docked chat, which runs it in its page on its own dashboard (Eric, 2026-11-22).
  const [dockedCalling, setDockedCalling] = useState(false)
  // A ring answered on a kept dashboard's chat: its docked page starts the call once it is on that chat.
  const [dockedRingCall, setDockedRingCall] = useState<{ host: string; id: string; profile?: string; title?: string; start: DockedCallStart } | null>(null)
  const closeDocked = useCallback(() => {
    setDocked(null)
    setDockedRingCall(null)
  }, [])
  dockedShown.current = section === 'chats'
  const dockedHost = dockedChat?.host
  useEffect(() => {
    if (dockedHost) tellDockedShown(dockedFrame.current, section === 'chats')
  }, [section, dockedHost])
  const [projectsOpen, setProjectsOpen] = useState(false)
  const [archivedOpen, setArchivedOpen] = useState(false)
  useEffect(() => {
    if (!onChats || !connected) setArchivedOpen(false)
  }, [section, connected])
  const list = useChatList(connected, status.url ?? '')
  const offerIphone = useOfferIphone(connected, status.url ?? '')
  // Whether a New Chat's tab is still in the strip: past the kept drafts' limit, closed ones lose their picks first.
  const draftTabOpen = useCallback((draft: number) => tabsRef.current.tabs.some(tab => tab.chat.id === null && tab.chat.draft === draft), [])
  const {
    transcriptStore,
    chat,
    loading,
    chatOpening,
    switching,
    error,
    check,
    checkAgain,
    send,
    stop,
    command,
    notice,
    setModel,
    setReasoning,
    setSpeed,
    setYolo,
    setApprovalMode,
    setFolder,
    noteCorrection,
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
    liveSession,
    shownSession,
    removeNote,
    compressing,
    react: reactTo
  } = useChat(selected.id, selectedProfile, status.sessionAuthority === true, connected, selected.botChat === true, selected.id ? undefined : selected.folder, status.url ?? '', selected.draft, selected.id ? undefined : selected.title, draftTabOpen, selected.profile)
  // A turn of the chat running in the gateway, on hermes dashboard, and the gateway's queue (liveWork.ts).
  const liveWork = useLiveWork(chat.storedId ?? null, selectedProfile, connected && status.sessionAuthority !== true, useTranscriptValue(transcriptStore, state => state.running), queue.some(row => row.readOnly), applyLiveWork)
  // What this window shows of the transcript; the transcript itself is drawn by LiveTranscript, so a streaming
  // reply runs that, not App, once a frame (desktop#212).
  const running = useTranscriptValue(transcriptStore, state => state.running)
  // Hermes Desktop's `awaitingResponse`: true from a send until the turn's first reply payload.
  const awaitingFirstReply = useTranscriptValue(transcriptStore, awaitingResponse)
  // The ring's dot: the chat's provider's plan limits, read again as a reply starts and ends (hermes-conduit issue 3847).
  const planLimits = usePlanLimits(selectedProfile, chat.provider, running, RING_FRESH_MS, connected, chatOpening)
  const runningStatus = useTranscriptValue(transcriptStore, state => state.status)
  // The open reply's current step, for its bot's line in the Bots list.
  const liveDoingNow = useTranscriptValue(transcriptStore, state => (state.running ? liveDoing(state.items, state.status) : null))
  // Whether the chat's last turn ended in an error, for its pet's beat as it ends.
  const lastTurnFailed = useTranscriptValue(transcriptStore, state => {
    const last = state.items[state.items.length - 1]
    return last?.kind === 'notice' && last.tone === 'error'
  })
  const transcriptPlan = useTranscriptValue(transcriptStore, state => state.plan)

  // The chat list's profile: a new chat starts in it.
  const [chatProfile, setChatProfile] = useState<string | null>(null)
  const chatProfileRef = useRef(chatProfile)
  const chatPane = useRef<HTMLElement>(null)
  chatProfileRef.current = chatProfile
  // The bots shown, once read (below): a New Chat that asked for no bot takes All's one bot (issue 1041).
  const rosterBots = useRef<Bot[] | null>(null)
  const newChatBot = () => chatProfileRef.current ?? soleBotInAll(rosterBots.current, readLeftOut()) ?? undefined
  // A draft opened before the roster was read, the launch's own, a New Chat's or a new chat link's: it takes All's one
  // bot once it is, while nothing was sent from it.
  const draftAwaitingRoster = useRef<number | null>(selected.draft ?? null)
  const draftSent = useRef(false)
  draftSent.current = !!(chat.liveId || chat.storedId)
  // `profile`: the one New Chat under All was asked for; else the profile chosen in the column.
  const newChat = useCallback((profile?: string) => {
    setArchivedOpen(false)
    setSection('chats')
    // Each New Chat is a draft of its own: the picks of the one before don't carry into it (only the Project chip keeps them).
    const draft = ++draftCount.current
    const bot = profile ?? newChatBot()
    draftAwaitingRoster.current = !bot && rosterBots.current === null ? draft : null
    setSelected({ id: null, profile: bot, draft })
  }, [])

  // The Mac's menu bar sends its shortcuts; elsewhere the window reads Ctrl and the same key.
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const closeShortcuts = useCallback(() => setShortcutsOpen(false), [])
  const [paletteOpen, setPaletteOpen] = useState(false)
  const paletteOpenRef = useRef(false)
  paletteOpenRef.current = paletteOpen
  // At once, not on the next draw: the row picked runs right after, and a command waits out an open palette.
  const closePalette = useCallback(() => {
    paletteOpenRef.current = false
    setPaletteOpen(false)
  }, [])
  const openPalette = useCallback(() => runShortcut.current('palette'), [])
  const [chatScale, setChatScale] = useState(readScale)
  useEffect(() => applyScale(chatScale), [chatScale])
  // A chat in its own window changed the size: this window follows it.
  useEffect(() => {
    const follow = (event: StorageEvent) => {
      const scale = scaleFromStorage(event)
      if (scale !== null) setChatScale(scale)
    }
    window.addEventListener('storage', follow)
    return () => window.removeEventListener('storage', follow)
  }, [])
  // A chat's apps card opens Settings > Skills & tools > Browse Apps.
  const [appsRequest, setAppsRequest] = useState<AppsRequest | null>(null)
  // The rail brand's Your Picture: Settings opens on Appearance, where it's chosen.
  const [appearanceRequest, setAppearanceRequest] = useState<number | null>(null)
  // CollaborativeIA Studio's mode (on unless turned off), and an ask to show its switch in Settings (Studio asked for while off)
  // starts on, as the setting does, so the rail doesn't drop Studio while the answer comes
  const [studioOn, setStudioOn] = useState(true)
  /** Settings asked for on an opt-in's switch (Studio's, the Workbench's) while it is off: the switch's settings id. */
  const [switchRequest, setSwitchRequest] = useState<{ id: string; n: number } | null>(null)
  /** A setting the command palette picked: Settings opens on its page and lands on the row. */
  const [settingRequest, setSettingRequest] = useState<{ id: string; n: number } | null>(null)
  useEffect(() => {
    void window.conduit.studioOn?.().then(setStudioOn, () => undefined)
  }, [])
  // The coding Workbench, with the rail's Code (Eric 2026-12-15: like Studio, something people can turn off); starts on,
  // as the setting does.
  const [workbenchOn, setWorkbenchOn] = useState(true)
  useEffect(() => {
    void window.conduit.workbenchOn?.().then(setWorkbenchOn, () => undefined)
    // Turned in another window's Settings: this window's rail and Workbench follow at once.
    return window.conduit.onWorkbenchChanged?.(setWorkbenchOn)
  }, [])
  // The Context panel's All usage: Settings opens on Usage.
  const [usageRequest, setUsageRequest] = useState<number | null>(null)
  // `/restart` in a chat of this window: Settings opens on Connection, where Restart Gateway asks first and then shows how
  // the restart goes, as the phone's Gateway sheet does (hermes-conduit issue 4292).
  const [connectionRequest, setConnectionRequest] = useState<number | null>(null)
  // The Workstreams guide's Open Conduit Plugin: Settings opens on it, where installing asks first.
  const [conduitPluginRequest, setConduitPluginRequest] = useState<number | null>(null)
  useEffect(
    () =>
      onRestartAsked(host => {
        if (host !== status.url) return
        setConnectionRequest(n => (n ?? 0) + 1)
        setSection('settings')
        void confirmGatewayRestart(host)
      }),
    [status.url]
  )
  useEffect(
    () =>
      onUsageSettings(() => {
        setUsageRequest(n => (n ?? 0) + 1)
        setSection('settings')
      }),
    []
  )
  useEffect(
    () =>
      onAppsDirectory(request => {
        setAppsRequest(request)
        setSection('settings')
      }),
    []
  )
  // Group Settings' router model opens Settings > Models & providers for the default profile.
  const [modelsRequest, setModelsRequest] = useState<ModelsRequest | null>(null)
  useEffect(
    () =>
      onModelsSettings(request => {
        setModelsRequest(request)
        setSection('settings')
      }),
    []
  )
  // A new chat link (`conduit://new`, hermes-conduit issue 3389): a new chat with the link's title, its text in the composer.
  // One that sends asks first, showing the text, since any app or web page can open a link (Eric, 2026-11-27); Cancel leaves
  // the text in the composer, unsent.
  const [linkSend, setLinkSend] = useState<{ draft: number; text: string; sends: boolean } | null>(null)
  // The selection as it is now, for a link's send that settles later.
  const linkSelection = useRef(selected)
  linkSelection.current = selected
  const openNewChatLink = useCallback(async (request: NewChatLink) => {
    const draft = ++draftCount.current
    setArchivedOpen(false)
    setSection('chats')
    setSelected({ id: null, profile: request.profile ?? newChatBot(), ...(request.title ? { title: request.title } : {}), draft })
    draftAwaitingRoster.current = !request.profile && !chatProfileRef.current && rosterBots.current === null ? draft : null
    if (!request.text) return
    // Asked only about text the dialog shows whole; longer text waits in the composer, where it can all be read.
    const asks = request.sends && request.text.trim().length <= NEW_CHAT_PREVIEW_MAX
    const sends = asks && (await ask(`${t('Send this to Hermes?')}\n\n${request.text.trim()}`, { confirm: t('Send') }))
    setLinkSend({ draft, text: request.text, sends })
  }, [])
  useEffect(() => {
    if (!linkSend) return
    setLinkSend(null)
    // Another chat opened while the dialog was up: nothing goes into it.
    if (selected.id || selected.draft !== linkSend.draft) return
    if (!linkSend.sends) return setQuote(quoteRequest({ draft: linkSend.text }))
    // A link's text is literal: "/…" never runs a command. The chat it makes becomes the selected one, as a send from the composer's does.
    void send(linkSend.text).then(created => {
      // A refused send's text goes back only while its new chat is still the one open: never over another chat's draft.
      const now = linkSelection.current
      if (created === false) {
        if (!now.id && now.draft === linkSend.draft) setQuote(quoteRequest({ draft: linkSend.text }))
      } else if (created) {
        setSelected(s => claimSentSelectionKeepingDraft(s, linkSend.draft, created, claimedDrafts.current))
        // The New Chat's draft and its sends still out belong to the chat Hermes just named (desktop#1130).
        setDraftClaim({ id: created })
        void list.refresh()
      }
    })
  }, [linkSend, selected.id, selected.draft, send, list])
  // A Link invite opened from another app opens in Settings > Multiplayer, as on the phone.
  const [linkRequest, setLinkRequest] = useState<{ url: string; at: number } | null>(null)
  useEffect(() => {
    if (DASHBOARD_WINDOW) return
    const open = (url: string) => {
      // A new chat link opens a chat; one refused (an odd profile) opens nothing, never the invite page.
      if (isNewChatUrl(url)) {
        const newChat = newChatLink(url)
        if (newChat) void openNewChatLink(newChat)
        return
      }
      setLinkRequest({ url, at: Date.now() })
      setSection('settings')
    }
    return window.conduit.onLinkUrl(status.url ?? '', open)
  }, [openNewChatLink, status.url])
  const runShortcut = useRef<(action: MenuAction) => void>(() => {})
  runShortcut.current = action => {
    // The palette keeps the keys while it is open; only its own shortcut closes it.
    if (paletteOpenRef.current && action !== 'palette') return
    // The Mac menu consumes these keys before the renderer sees keydown.
    const { target, consumed } = terminalMenuRoute(document.activeElement, action)
    if (target && !target.dispatchEvent(new CustomEvent('terminal-menu', { detail: action, cancelable: true }))) return
    if (consumed) return
    if (action === 'new-chat') newChat()
    else if (action === 'new-window') {
      // The main window's list of saved Hermes, each with its window button; a dashboard window asks the main window.
      if (DASHBOARD_WINDOW) window.conduit.toMainWindow?.('new-window')
      else if (window.dispatchEvent(new Event(NEW_WINDOW_EVENT, { cancelable: true })))
        void tell(t('To open a Hermes in a new window, add another one in Settings > Connection.'))
    } else if (action === 'needs-you') setSection('needs')
    else if (action === 'settings') setSection('settings')
    else if (action === 'studio-settings') {
      setSection('settings')
      setSwitchRequest({ id: 'browser.studio', n: Date.now() })
    }
    else if (action === 'shortcuts') setShortcutsOpen(open => !open)
    else if (action === 'palette') {
      if (paletteOpenRef.current) return closePalette()
      // In the shortcut sheet's place; over any other sheet it stays shut, so nothing acts behind that one.
      if (shortcutsOpen) setShortcutsOpen(false)
      else if (sheetInFront()) return
      setPaletteOpen(true)
    }
    else if (action === 'record') {
      // The chat on screen records: a docked chat's in its own page, else this page's composer (issue 1173).
      // A recording still running in this page, under the docked chat, is ended first.
      if (section === 'chats' && dockedRef.current && !recordsHere()) void tellDockedRecord(dockedFrame.current)
      else pressRecord()
    }
    else if (action === 'text-bigger') setChatScale(s => nextScale(s, 1))
    else if (action === 'text-smaller') setChatScale(s => nextScale(s, -1))
    else if (action === 'text-normal') setChatScale(1)
    else if (action === 'stop') {
      if (section === 'chats' && running && !dockedRef.current) void stop()
    } else if (action === 'toggle-sidebar') {
      if (section === 'chats' || section === 'room' || section === 'bots') hideList(!listHidden)
      else {
        setSection('chats')
        hideList(false)
      }
    } else if (action === 'toggle-workbench') {
      if (workbenchOn && section === 'chats' && (chatFolder || benchShown) && !dockedRef.current) showBench(!benchShown)
    } else if (action === 'toggle-side-panel') {
      if (section !== 'chats') return
      if (dockedRef.current) void tellDockedSidePanel(dockedFrame.current)
      else if (panelTabs.length) togglePanel()
    } else if (action === 'search') {
      // On Settings, Search finds a setting: Settings' own field, from any of its pages.
      if (section === 'settings') {
        window.dispatchEvent(new Event(SETTINGS_SEARCH_EVENT))
        return
      }
      setArchivedOpen(false)
      setSection('chats')
      hideList(false)
      // The list mounts with Chats.
      setTimeout(() => document.querySelector<HTMLInputElement>('.chatlist-search input')?.focus(), 0)
    } else if (action.startsWith('go-')) {
      const target = pinnedRailRef.current[Number(action.slice(3)) - 1]
      if (target) selectRailSection(target)
    } else if (action === 'live-call') startWindowCall()
    else if (action === 'live-call-here') startLiveCall()
  }
  /** Opens a chat another window or a notification asks for. */
  const openAskedChat = useRef<(ref: OpenChatRequest) => void>(() => undefined)
  openAskedChat.current = ref => {
    setArchivedOpen(false)
    // A notification's chat on a dashboard switched away from since, and not kept beside this one: this window goes back to it.
    if (ref.host && ref.host !== statusUrlRef.current && !DASHBOARD_WINDOW && !keptHosts.some(h => h.url === ref.host)) {
      const host = ref.host
      void switchEndingCall(hostName(host)).then(goes => {
        if (!goes) return
        openChatAfterSwitch(host, ref)
        switchCarrying(host)
      })
      return
    }
    // Another combined dashboard's chat (back from its window, a docked chat's notification, a docked Pulse card) docks here.
    if (ref.host && ref.host !== statusUrlRef.current) {
      const fresh = ref.fresh === true || !ref.storedId
      openDockedRef.current({
        host: ref.host,
        id: fresh ? `new-${Date.now()}` : ref.storedId,
        profile: ref.profile,
        title: ref.title,
        ...(ref.botChat ? { botChat: true } : {}),
        ...(ref.draft ? { draft: ref.draft } : {}),
        ...(fresh ? { fresh: true } : {})
      }, ref.fromWindow === true)
      return
    }
    // A workstream's chat opened from a chat window's card lives with its bot: the bots sidebar shows beside it.
    // The window read it from the bot's own work and says so, since the cross-bot read here can trail a
    // workstream just started (#428).
    // So does a Bot Chat, as Bots opens it.
    if (ref.botChat || landsWithBots(ref, workSessionsRef.current)) setBotsSide(true)
    setSelected({ id: ref.storedId, profile: ref.profile, title: ref.title, ...(ref.botChat ? { botChat: true } : {}) })
    setSection('chats')
  }
  useEffect(() => {
    if (!connected || !roster.bots) return
    const chat = takeChatAfterSwitch(statusUrlRef.current ?? '')
    if (chat) openAskedChat.current(chat)
  }, [connected, status.url, roster.bots])
  useEffect(() => {
    const offMenu = window.conduit.onMenu(action => runShortcut.current(action))
    const offOpen = window.conduit.onOpenChat(ref => openAskedChat.current(ref))
    if (window.conduit.platform === 'darwin') {
      return () => {
        offMenu()
        offOpen()
      }
    }
    const onKey = (event: KeyboardEvent) => {
      // Keep readline and tmux Ctrl chords inside Code. Its shortcuts use Cmd or Ctrl+Shift.
      if (event.ctrlKey && !event.metaKey && !event.shiftKey && event.target instanceof Element && event.target.closest('.bench-code .bench-terminal, .code-resume-terminal .bench-terminal')) return
      const action = shortcutFor(event, false)
      if (!action) return
      if (paletteOpenRef.current && action !== 'palette') return
      // A terminal keeps Ctrl+B (readline, tmux's prefix) and Ctrl+K (readline's kill to the end): the key goes to the shell there.
      if ((action === 'toggle-workbench' || action === 'palette') && event.target instanceof Element && event.target.closest('.bench-terminal')) return
      event.preventDefault()
      // Held down, ⌘K would open and close the palette over and over.
      if (action === 'palette' && event.repeat) return
      runShortcut.current(action)
    }
    window.addEventListener('keydown', onKey)
    return () => {
      offMenu()
      offOpen()
      window.removeEventListener('keydown', onKey)
    }
  }, [])
  // A Hermes Desktop plugin's shortcuts, and the app actions it may run (plugins/commands.ts, the kit's runAction).
  useEffect(() => {
    setActionRunner(action => runShortcut.current(action))
    const forgetThemes = $contributions.subscribe(all => refreshKeptTheme(all))
    const mac = window.conduit.platform === 'darwin'
    // The user's own global shortcuts (Quick Ask, the Live call keys) keep their keys from a plugin's too: one press, one action.
    const reserved = reservedCombos(mac)
    let live = true
    if (typeof window.conduit.hotkey === 'function') {
      void Promise.all([window.conduit.hotkey('quickAsk'), window.conduit.hotkey('liveCall'), window.conduit.hotkey('liveCallHere'), window.conduit.hotkey('voiceControl')]).then(states => {
        if (!live) return
        for (const { accelerator, registered } of states) {
          const name = accelerator && registered ? acceleratorComboName(accelerator, mac) : null
          if (name) reserved.add(name)
        }
      }).catch(() => undefined)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat) return
      if (paletteOpenRef.current) return
      // A terminal keeps its keys, as it keeps Ctrl+B and Ctrl+K.
      if (event.target instanceof Element && event.target.closest('.bench-terminal')) return
      const run = commandFor(event, $contributions.get(), reserved, mac)
      if (!run) return
      event.preventDefault()
      try {
        run()
      } catch (error) {
        console.error('[plugin] a shortcut threw', error)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      live = false
      setActionRunner(null)
      forgetThemes()
      window.removeEventListener('keydown', onKey)
    }
  }, [])
  // Ctrl with the scroll wheel changes the chat's text size, on a Mac too (a trackpad's pinch).
  useEffect(() => {
    const read = wheelSteps()
    const onWheel = (event: WheelEvent) => {
      const by = read(event)
      if (by === null) return
      event.preventDefault()
      if (by) setChatScale(s => nextScale(s, by))
    }
    window.addEventListener('wheel', onWheel, { passive: false })
    return () => window.removeEventListener('wheel', onWheel)
  }, [])

  rosterBots.current = roster.bots
  useEffect(() => {
    const draft = draftAwaitingRoster.current
    if (draft === null || roster.bots === null) return
    draftAwaitingRoster.current = null
    const bot = chatProfileRef.current ? null : soleBotInAll(roster.bots, readLeftOut())
    if (bot) setSelected(s => draftTakesBot(s, draft, bot, draftSent.current))
  }, [roster.bots])
  // The phone's tab layout, kept for this dashboard's next launch (not this one: the page is already open), and
  // whether Chats lists the group chats.
  useEffect(() => {
    if (!connected || !status.url) return
    const host = status.url
    const keepGroupChats = groupChatsShownReader(host)
    prefsHttp('GET', PREFS_PATH).then(
      response => {
        keepTabs(host, syncedTabs(response))
        keepGroupChats(response)
      },
      () => undefined
    )
  }, [connected, status.url])
  // The bots in the person's order (synced as bots.order), which every list of bots follows.
  const botOrder = useBotOrder(status.url ?? '', connected, prefsHttp)
  // Bot categories' order, synced as bots.categories (state/botCategories.ts).
  const categoryOrder = useCategoryOrder(status.url ?? '', connected, prefsHttp)
  const roomCategories = useRoomCategories(status.url ?? '', connected, prefsHttp)
  // Chat categories (issue 3658), synced as chats.categories (state/chatCategories.ts). Their sends are queued per
  // host, so each is pinned to its own: a queued one is refused after a switch rather than landing on the next (issue 1024).
  const categoriesHttp = useMemo(() => shownHostHttp(status.url ?? ''), [status.url])
  const chatCategories = useChatCategories(status.url ?? '', connected, categoriesHttp)
  const [managingChatCategories, setManagingChatCategories] = useState(false)
  const roomOrder = useSyncedOrder(status.url ?? '', connected, prefsHttp, 'rooms')
  const orderedRoster = useMemo(() => (roster.bots ? orderedBots(roster.bots, botOrder.order) : null), [roster.bots, botOrder.order])
  const glowBots = useMemo(() => allBots(roster), [roster.bots, roster.hidden])
  // Thinking and Tool cards as the profile's settings say; read again after a visit to Settings.
  const chatDisplay = useChatDisplay(selectedProfile, connected, section === 'chats')
  const busyMode = useBusyMode(selectedProfile, connected, section === 'chats')
  const [goalActive, setGoalActive] = useState(false)
  const chatBot = roster.bots?.find(b => b.name === (selectedProfile ?? 'default'))
  const botTitle = chatBot?.title ?? 'Hermes'
  const chatFace = useReplyFace(chatBot)
  const [quote, setQuote] = useState<QuoteRequest | null>(null)
  const quoteDesk = useQuoteDesk()
  // A quote lands in the composer it was made for, not again on the way back to Chats.
  useEffect(() => {
    if (section !== 'chats') setQuote(null)
  }, [section])
  // What the app icon's number counts (state/appBadge).
  const [badgeMode, setBadgeMode] = useState<BadgeMode>(loadBadgeMode)
  useEffect(() => {
    const follow = (event: Event) => setBadgeMode((event as CustomEvent<BadgeMode>).detail)
    window.addEventListener(BADGE_MODE_EVENT, follow)
    return () => window.removeEventListener(BADGE_MODE_EVENT, follow)
  }, [])
  // Under Urgent and due only the number needs Pulse's feed with the window hidden too.
  const pulse = usePulse(connected, section === 'pulse', badgeMode === 'urgent')
  // The Inbox's scheduled jobs read the Chats list's profile, or every profile All lists, as its feeds do (hermes-conduit issue 4615).
  // Show in All changing here or in another window reads the left-out list again.
  const [leftOutSeen, setLeftOutSeen] = useState(0)
  useEffect(() => onLeftOutChange(() => setLeftOutSeen(n => n + 1)), [])
  const inboxProfiles = useMemo(
    () => inboxProfilesFor(chatProfile, roster.bots ?? [], readLeftOut()),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [chatProfile, roster.bots, leftOutSeen]
  )
  const inbox = useInbox(connected, status.url, inboxProfiles)
  // Combined dashboards: the other hosts kept connected beside this one.
  const keptHosts = useKeptHosts(status.url ?? '')
  // The docked far chat's dashboard is connected (its kept connection live).
  const dockedLive = !!dockedHost && keptHosts.some(h => h.url === dockedHost && h.state === 'live')
  // Live Pages (hermes-conduit: Pages): in the rail once this dashboard's plugin, or a combined one's, keeps pages.
  const livePages = useLivePagesServed(connected, status.url, keptHosts)
  const pagesAvailable = livePages.own === true || livePages.far.length > 0
  const pageStores = useMemo(
    () => ownStores(chatProfile, includedInAll((roster.bots ?? []).map(bot => bot.name), readLeftOut()), roster.bots ?? []),
    [chatProfile, roster.bots]
  )
  const pageSearch = useMemo(() => ({ connected, stores: pageStores, served: livePages.own, farHosts: livePages.far }), [connected, pageStores, livePages.own, livePages.far])
  const livePagesHere = useMemo(() => ({ served: livePages.own, onAll: () => setSection('pages') }), [livePages.own])
  // Inbox feeds (hermes-conduit: Inbox feeds): the same stores as Live Pages, on every dashboard whose plugin keeps feeds.
  const feedsServed = usePluginServed(connected, status.url, keptHosts, FEEDS_CAPABILITY)
  const feeds = useFeeds(connected, pageStores, feedsServed.own, feedsServed.far)
  const chatSyncServed = usePluginServed(connected, status.url, [], CHAT_SYNC_CAPABILITY).own === true
  const linksServed = usePluginServed(connected, status.url, [], ROOM_LINKS_CAPABILITY).own === true
  const directoryServed = usePluginServed(connected, status.url, [], BOT_DIRECTORY_CAPABILITY).own === true
  useManagedWork(connected, status.url, usePluginServed(connected, status.url, keptHosts, MANAGED_WORK_CAPABILITY))
  const inboxOffered = inbox.available || feeds.offered
  const visiblePinnedRail = useMemo(
    () => visibleRailSections(pinnedRail, { inbox: inboxOffered, pages: pagesAvailable, studio: studioOn, workbench: workbenchOn }),
    [pinnedRail, inboxOffered, pagesAvailable, studioOn, workbenchOn]
  )
  pinnedRailRef.current = visiblePinnedRail
  useEffect(() => {
    window.conduit.setRailSections?.(visiblePinnedRail)
  }, [visiblePinnedRail])
  // The Folder beside the chat: open until closed, for whichever chat has a folder.
  const [filesOpen, setFilesOpen] = useState(() => {
    try {
      return localStorage.getItem('conduit.filesOpen') === '1'
    } catch {
      return false
    }
  })
  const showFiles = useCallback((open: boolean) => {
    setFilesOpen(open)
    try {
      localStorage.setItem('conduit.filesOpen', open ? '1' : '0')
    } catch {
      // Kept for this window only.
    }
  }, [])
  // The shared browser beside the chat (Eric, 2026-11-29): open until closed, for whichever bot the chat is with.
  const [browserOpen, setBrowserOpen] = useState(readBrowserOpen)
  const showBrowser = useCallback((open: boolean) => {
    setBrowserOpen(open)
    writeBrowserOpen(open)
  }, [])
  // The workbench beside a chat with a folder (Eric, 2026-11-26, "B · Project mode"): ⌘B or Ctrl+B, or the header's button.
  // Open, it takes the side panel's place and tucks the chat list to its faces, until the list is shown again.
  const [benchOpen, setBenchOpen] = useState(readBenchOpen)
  const [benchKeepsList, setBenchKeepsList] = useState(false)
  // A chat's folder as last read, so a chat opened again has its workbench at once, before its resume says.
  const knownFolders = useRef(new Map<string, string>())
  const folderKeyFor = (id: string | null) => (id ? `${status.url ?? ''}\n${id}` : null)
  // Kept for the chat whose resume answered, which may carry another stored id than the selection; while the
  // selected chat is opening, its chat state is still the previous chat's and lends it no folder. Offline a
  // mismatch is always the previous chat's (or a draft's), so only a matched or connected state may write.
  const openFolderKey = chatBelongs(selected.id, chat.storedId, chatOpening, connected) ? folderKeyFor(chat.storedId ?? selected.id) : null
  if (openFolderKey && chat.cwd) {
    knownFolders.current.set(openFolderKey, chat.cwd)
    // A resume that landed another stored id than the selection records the folder under the selection's own
    // key too, so re-opening the chat finds it while its resume is still out.
    const selectedKey = folderKeyFor(selected.id)
    if (selectedKey && selectedKey !== openFolderKey) knownFolders.current.set(selectedKey, chat.cwd)
  }
  const chatFolder = codeFolder(selected.id, chat, chatOpening, id => {
    const key = folderKeyFor(id)
    return key ? knownFolders.current.get(key) : undefined
  }, connected)
  // While another chat or bot opens, its folder isn't known until its resume answers: the workbench keeps its place
  // meanwhile, its contents faded, rather than closing and bringing the chat list back for a moment (Eric, 2026-11-26).
  const lastBenchRoot = useRef<string | null>(null)
  const { root: benchRoot, waiting: benchWaiting } = benchPlace(chatFolder, loading, lastBenchRoot.current)
  const benchShown = workbenchOn && section === 'chats' && !!benchRoot && benchOpen && !dockedChat
  // Code shares the drawer, but never the faded placeholder from a previous chat or a docked host: it shows the
  // chat's own folder, or the one kept from its last open, at once while the resume is still out.
  const [resumeCode, setResumeCode] = useState(false)
  // Another bot picked in Code: its running terminals show there, and the open chat stays as it is.
  const [codeBotChoice, setCodeBotChoice] = useState<CodeBotChoice | null>(null)
  const codeOver = codeBotOver(status.url, status.username, status.method, selected.profile)
  const codeBot = otherCodeBot(codeBotChoice, codeOver, selected.profile, rosterAll)
  const codeOwnBot = selectedProfile ?? 'default'
  const codeBotPicked = useRef(false)
  // The picker a pick draws takes the focus; one drawn by coming to Code later doesn't.
  useEffect(() => { codeBotPicked.current = false }, [codeBot, section])
  const codeBotPicker = section === 'code' && (codeBot || (roster.bots?.length ?? 0) > 1) ? (
    <CodeBotPicker
      bots={roster.bots ?? []}
      hidden={roster.hidden}
      profile={codeBot ?? codeOwnBot}
      own={codeOwnBot}
      focused={codeBotPicked.current}
      onPick={profile => {
        codeBotPicked.current = true
        setResumeCode(false)
        setCodeBotChoice(profile === codeOwnBot ? null : { over: codeOver, profile })
      }}
    />
  ) : undefined
  // The plugin's terminal socket can outlive a temporary gateway reconnect.
  const resumeHost = !dockedChat && (connected || status.phase === 'connecting' || status.phase === 'reconnecting') ? status.url : null
  useEffect(() => { setResumeCode(false) }, [section, status.url, status.username, selected.profile, dockedChat])
  const codeRoot = workbenchOn && section === 'code' && !dockedChat && !resumeCode && !codeBot ? (chatFolder ?? null) : null
  // Turned off with Code open (or reopened on it), the window goes to Chats rather than an empty Code.
  useEffect(() => {
    if (!workbenchOn && section === 'code') setSection('chats')
  }, [workbenchOn, section])
  // Leaving Code for Chats with the bench closed lets workspaceRoot go null, so the Workbench unmounts and its
  // terminals' sockets close; coming back mounts a fresh Workbench whose terminals open again and replay from the
  // start. With the bench open they stay mounted. test/terminalDrawer.test.ts pins that round trip.
  const workspaceRoot = codeRoot || (benchShown ? benchRoot : null)
  // Held through the open, even off the Chats screen, so coming back mid-open still finds the bench's place (benchHold).
  lastBenchRoot.current = benchHold(benchRoot, benchShown, loading, lastBenchRoot.current)
  const showBench = useCallback((open: boolean) => {
    setBenchOpen(open)
    writeBenchOpen(open)
    setBenchKeepsList(false)
  }, [])
  const benchShownRef = useRef(benchShown)
  benchShownRef.current = benchShown
  // A file path in a reply opens in the Folder, or in the workbench's Files while it's open.
  // It belongs to the chat that named it: another chat's panel keeps its own tree (desktop issue 1261).
  const revealChat = { id: chat.storedId ?? selected.id, draft: selected.draft, profile: selected.profile }
  const [reveal, setReveal] = useState<{ path: string; id: number; chat: string } | null>(null)
  const shownReveal = revealInChat(reveal, revealChat)
  const cwd = chat.cwd
  // What Hermes Desktop plugins read of the chat on screen (plugins/sdk's host.state).
  const pluginProfile = selected.profile ?? chatProfile ?? 'default'
  const pluginStoredId = chat.storedId ?? selected.id
  useHostChatState({
    profile: chatProfile ?? 'default',
    focusedProfile: pluginProfile,
    connectionId: status.url ?? '',
    liveId: chat.liveId ?? null,
    storedId: pluginStoredId ?? null,
    cwd: cwd ?? null,
    model: chat.model ?? null,
    running,
    awaitingFirstReply,
    usage: chat.usage ?? null
  })
  // Looked up for the chat first, as the phone does: a name the host doesn't have says so (desktop issue 686).
  const fileLinks = useLinkOpener({
    cwd,
    dashboard: status.url,
    profile: selected.profile,
    sessionIds: [selected.id, chat.storedId],
    reveal: path => {
      setReveal(current => ({ path, id: (current?.id ?? 0) + 1, chat: revealChatKey(revealChat) }))
      if (benchShownRef.current) return
      lastTab.current = 'files'
      setArtifactsOpen(false)
      setWorkOpen(false)
      showBrowser(false)
      showFiles(true)
    },
    notice: text => notice(text, 'info')
  })
  const openPath = fileLinks?.open ?? null
  const reviewChatIds = [selected.id, chat.storedId, chat.liveId].filter((id): id is string => !!id)
  const reviewChatKey = reviewChatIds.join('\n')
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const reviewChat = useMemo(() => ({ profile: selected.profile ?? 'default', sessionIds: reviewChatIds }), [selected.profile, reviewChatKey])
  // A file path a reply names in the side panel's chat: the pane has no Folder of its own, so the main window's opens
  // it, as its File link does for the chat on screen (which the Folder is the chat's of).
  const revealPanelFile = useCallback(
    (path: string) => {
      setReveal(current => ({ path, id: (current?.id ?? 0) + 1, chat: revealChatKey(revealChat) }))
      if (benchShownRef.current) return
      lastTab.current = 'files'
      setArtifactsOpen(false)
      setWorkOpen(false)
      showBrowser(false)
      showFiles(true)
    },
    [showBrowser, showFiles, revealChat]
  )
  // Each reply's end reads the open folders again: the agent may have changed files.
  const [turnsDone, setTurnsDone] = useState(0)
  // Pulse's own chat stays behind its screen, as on the phone.
  // Workstreams' chats stay with their bots, as on the phone.
  const botNames = useMemo(() => (roster.bots ?? []).map(bot => bot.name), [roster.bots])
  const { sessions: workSessions, byBot: workByBot } = useWorkSessions(botNames, connected)
  // The cross-bot work read, fresh for handlers registered once (the window's open-chat route; the empty-deps
  // effect below would otherwise close over the first render's empty set): a workstream opened from a chat
  // window's card lands with its bot, as the in-window ones do.
  const workSessionsRef = useRef(workSessions)
  workSessionsRef.current = workSessions
  // The open chat's bot's work: its Bot Chat shows a line under its title, and a workstream's chat goes back to it.
  const [workOpen, setWorkOpen] = useState(false)
  // A workstream opened from its Bot Chat's Work panel shows live in the panel's place, the Bot Chat
  // staying open beside it (issue 3771, the phone's mockup A); Back goes back to the list.
  const openBotChat = selected.id ? roster.bots?.find(bot => bot.botChatId === selected.id) : undefined
  // The bots sidebar shows while the chat on screen is a bot's: its Bot Chat (or a new one) or one of its workstreams.
  // The workstream check rests on the cross-bot work read (useWorkSessions), which can lag a just-started
  // workstream or a slow read at launch, and a card click there used to eject to the sessions list. The bot's
  // own work read below (the one the reply's cards draw from) settles it, so the click keeps the bots beside
  // the chat, as the panel click does.
  const botsSideHolds =
    botsSide && !!roster.bots?.length && (dockedChat ? docked?.bots === true : selected.botChat === true || !!openBotChat || workSessions.has(selected.id ?? ''))
  // The workstream open in a Bot Chat's Work panel is that Bot Chat's, kept per dashboard and chat (useKeptBeside).
  const [workBeside, keepWorkBeside] = useKeptBeside<BesideChat>(status.url, selected.id)
  const workWay = useWorkWayBack()
  // A chat beside the open one: only where both fit, else the pane hides until the window widens.
  const [beside, setBeside] = useState<BesideChat | null>(null)
  // Read live while a Bot Chat's work, the Work panel or a side-panel chat (a workstream's own chat, or one kept
  // beside) may show the plan line, so its checklist follows as the Work panel's does.
  const workLive = section === 'chats' && (workOpen || botsSideHolds || !!openBotChat || workSessions.has(selected.id ?? '') || !!workBeside || !!beside)
  const work = useWork(selected.profile, connected, workLive)
  // The chat's call (components/ChatCall.tsx), drawn over the chat below. A call belongs to the chat it
  // started in: another chat opening doesn't end it, and CallChatBridge below keeps that chat's session,
  // transcript and send alive while another chat is on screen.
  const [callTarget, setCallTarget] = useState<CallChatTarget | null>(null)
  const [bridgeCall, setBridgeCall] = useState<CallChatData | null>(null)
  const [callTurnsDone, setCallTurnsDone] = useState(0)
  const callWasRunning = useRef(false)
  const callTargetSelected =
    !!callTarget &&
    (callTarget.profile ?? 'default') === (selected.profile ?? 'default') &&
    (callTarget.id ? callTarget.id === selected.id : !selected.id && callTarget.draft === selected.draft)
  const mainCallSend = useCallback(
    async (text: string, attachments: StagedAttachment[], options: { takeOver?: boolean; spoken?: boolean }) => {
      const created = await send(text, attachments, undefined, options)
      return created === false ? false : created ?? true
    },
    [send]
  )
  const mainCallData: CallChatData = {
    store: transcriptStore,
    liveId: chat.liveId,
    storedId: chat.storedId ?? selected.id,
    running,
    loading,
    send: mainCallSend,
    stop: () => void stop(),
    noteCorrection
  }
  // The call's own chat while it isn't the chat on screen. Before its bridge draws, the call keeps
  // its controls but sends nothing and draws nothing from the chat that just opened.
  const emptyCallData: CallChatData = {
    store: EMPTY_CALL_STORE,
    liveId: null,
    storedId: callTarget?.id ?? null,
    running: false,
    loading: true,
    send: async () => false,
    stop: () => undefined,
    noteCorrection: () => undefined
  }
  const callData = callTarget ? (callTargetSelected ? mainCallData : bridgeCall ?? emptyCallData) : mainCallData
  // The call's sends while its chat is off screen keep what the composer's add: a tagged bot's note, and a bot
  // chat's refusal to reset with attachments. A slash command is refused with a line saying where it works:
  // its new chat, model sheet and prefill are the chat on screen's, never the call's (desktop#804).
  const offScreenCallSend = async (text: string, attachments: StagedAttachment[], options: { takeOver?: boolean; spoken?: boolean }) => {
    // The roster may load after the call starts: decide from today's bots, not the start's snapshot.
    const botChat = callTarget?.botChat === true || !!callTarget?.id && !!roster.bots?.some(bot => bot.botChatId === callTarget.id)
    const refusal = offScreenCallRefusal(botChat, attachments, text)
    if (refusal) {
      void tell(refusal)
      return SEND_REFUSED
    }
    const liveId = callData.liveId
    const sent = await callData.send(withMentionNote(text, roster.bots, callTarget?.profile ?? 'default'), attachments, options)
    // The message answers the questions Hermes stopped waiting for in the call's chat, as a send on screen does.
    if (sent !== false) clearExpired(liveId)
    return sent
  }
  // Which view holds the call's chat: a handoff between them isn't a turn ending.
  const callSource = callTarget ? (callTargetSelected ? 'main' : bridgeCall ? 'bridge' : 'empty') : 'none'
  const callSourceRef = useRef(callSource)
  const callProfile = callTarget ? callTarget.profile : selected.profile
  const callBotChat = callTarget
    ? callTarget.botChat === true || (!!callTarget.id && !!roster.bots?.some(bot => bot.botChatId === callTarget.id))
    : selected.botChat === true || !!openBotChat
  // Keep the call's own bot's work snapshot when another profile's chat opens during the call.
  const callWorkSame = !callTarget || (callProfile ?? 'default') === (selected.profile ?? 'default')
  const callOwnWork = useWork(callProfile, connected, !callWorkSame, !callWorkSame)
  const callWorkRemembered = useRef<WorkSnapshot | null>(null)
  if (callTarget && callWorkSame && work.snapshot) callWorkRemembered.current = work.snapshot
  if (callTarget && !callWorkSame && callOwnWork.snapshot) callWorkRemembered.current = callOwnWork.snapshot
  const callWorkSnapshot = callWorkSame ? work.snapshot : callOwnWork.snapshot ?? callWorkRemembered.current
  const chatCall = useChatCall({
    startScope: { host: status.url ?? '', profile: selected.profile },
    profile: callProfile,
    chatId: callTarget ? callData.storedId ?? callTarget.id : selected.id,
    liveId: callTarget ? callData.liveId : chat.liveId,
    connected,
    store: callData.store,
    running: callData.running,
    turnsDone: callTarget ? callTurnsDone : turnsDone,
    onStop: callData.stop,
    onCorrected: callData.noteCorrection,
    tell: message => void tell(message),
    context: !callTarget || callTargetSelected ? chat.context : undefined,
    host: callTarget?.host ?? status.url ?? '',
    sessionAuthority: status.sessionAuthority === true,
    pets: !callTarget?.host || callTarget.host === status.url,
    title: callTarget ? callTarget.title : cleanTitle(chat.title || selected.title || ''),
    botChat: callBotChat,
    workSnapshot: callWorkSnapshot,
    chatLoading: callData.loading
  })
  const calling = chatCall.calling
  const endCall = chatCall.end
  /** The call runs in the chat on screen (not merely somewhere else in this window). */
  const callHere = calling && callTargetSelected
  // A finished turn in the call's chat, whether that chat or another is on screen. A change of view
  // (the chat opening or closing) isn't a finished turn, so it only moves the starting point.
  useEffect(() => {
    if (callSourceRef.current !== callSource) {
      callSourceRef.current = callSource
      callWasRunning.current = callData.running
      return
    }
    if (!callTarget) {
      callWasRunning.current = false
      return
    }
    if (callWasRunning.current && !callData.running) setCallTurnsDone(n => n + 1)
    callWasRunning.current = callData.running
  }, [callData.running, callSource, callTarget])
  const callTargetForSelection = (): CallChatTarget => ({
    id: selected.id,
    profile: selected.profile,
    title: selected.title ?? chat.title,
    host: status.url ?? '',
    // A bot's one chat opened by its id alone is one too, as the composer's send treats it.
    botChat: selected.botChat === true || !!openBotChat,
    ...(selected.id ? {} : { draft: selected.draft })
  })
  /**
   * Starts a call in the chat on screen, keeping that chat as the call's own; `ringId` when it answers Hermes' call,
   * `scheduled` when a scheduled job's run placed it (its requests then run in a new chat; hermes-conduit issue 4376).
   */
  const startCallHere = (ring?: Ring) => {
    if (!connected || chatCall.calling) return
    setCallTurnsDone(0)
    callWasRunning.current = false
    setBridgeCall(null)
    setCallTarget(callTargetForSelection())
    chatCall.start(ring?.id, ring?.scheduled ?? false, ring ? ringBrief(ring) : null)
  }
  /** Brings the call's chat back on screen, from wherever the reader went. */
  const openCallChat = () => {
    if (!callTarget) return
    setSection('chats')
    if (callTarget.id) setSelected({ id: callTarget.id, profile: callTarget.profile, title: callTarget.title, ...(callTarget.botChat ? { botChat: true } : {}) })
    else if (callTarget.draft !== undefined) setSelected({ id: null, profile: callTarget.profile, title: callTarget.title, draft: callTarget.draft })
  }
  // A call that ended keeps its chat for a moment, for what it left unsent; then its bridge can go.
  useEffect(() => {
    if (!callTarget || chatCall.calling || chatCall.afterCall) return
    const timer = window.setTimeout(() => setCallTarget(null), 5000)
    return () => window.clearTimeout(timer)
  }, [callTarget, chatCall.calling, chatCall.afterCall])
  const onCallBridgeData = useCallback((data: CallChatData | null) => setBridgeCall(data), [])
  const onCallChatCreated = useCallback(
    (id: string) => {
      setCallTarget(current => (current && !current.id ? { ...current, id } : current))
      void list.refresh()
    },
    // `refresh` is the list's stable refresh; the list object itself is new each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [list.refresh]
  )
  // The Live call shortcut's and the tray's small window: a call in a new chat for the bot open here, over other apps
  // (Eric, 2026-11-27). Call in This Chat falls back to it with no chat to call from; a call already running comes
  // forward instead of a second call taking the microphone.
  const [windowCalling, setWindowCalling] = useState(false)
  // A window opened or reloaded while the Live call window's call runs missed the status: it asks once it listens, and
  // the answer comes on the same channel, after anything sent before (issue #1385).
  useEffect(() => {
    const off = window.conduit.onWindowCall(setWindowCalling)
    window.conduit.askWindowCall?.()
    return off
  }, [])
  const startWindowCall = () => {
    if (!connected || calling || dockedCalling) {
      window.conduit.window.show()
      return
    }
    void window.conduit.openChatWindow({ id: LIVE_CALL_WINDOW_ID, profile: selected.profile, author: botTitle, call: true, fresh: true }).then(opened => {
      if (opened) return
      window.conduit.window.show()
      void tell(t('Up to {count} chats can have windows of their own. Close one to open another.', { count: CHAT_WINDOW_LIMIT }))
    })
  }
  // Call in This Chat's shortcut (Eric, 2026-11-29): a call in the chat on screen, as its Call pill starts one;
  // another dashboard's chat docked over it runs its own call. The small window is the fallback above.
  const startLiveCall = () => {
    const target = liveCallTarget({
      onChats: section === 'chats',
      connected,
      running: calling || dockedCalling || windowCalling,
      docked: !!dockedChat,
      dockedConnected: dockedLive
    })
    if (target === 'chat') {
      window.conduit.window.show()
      startCallHere()
    } else if (target === 'docked') {
      window.conduit.window.show()
      void tellDockedLiveCall(dockedFrame.current).then(sent => {
        if (!sent) void tell(t('That didn’t reach the chat. Try again.'))
      })
    } else startWindowCall()
  }
  // The microphone is the newest call's: one started here ends the call window's, and one started there ends this one.
  const windowCallingRef = useRef(windowCalling)
  windowCallingRef.current = windowCalling
  useEffect(() => {
    if ((calling || dockedCalling) && windowCallingRef.current) window.conduit.endWindowCall()
  }, [calling, dockedCalling])
  // The Live Call shortcuts come to the window with a call running, from whichever Hermes window is in front.
  useEffect(() => {
    window.conduit.setCalling?.(calling || dockedCalling)
  }, [calling, dockedCalling])
  const mainCalls = useRef({ calling, dockedCalling })
  mainCalls.current = { calling, dockedCalling }
  useEffect(() => {
    if (!windowCalling) return
    if (mainCalls.current.calling) endCall()
    if (mainCalls.current.dockedCalling) closeDocked()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [windowCalling])
  // A dashboard switch ends the call, so a pick asks first (state/callSwitch.ts); the docked chat's ends as its pane closes.
  useEffect(() => {
    if (!calling && !dockedCalling && !windowCalling) return
    // The Live call window's call too: a switch may close its window, so it asks first and ends that call.
    setRunningCall(calling ? endCall : dockedCalling ? closeDocked : () => window.conduit.endWindowCall())
    return () => setRunningCall(null)
  }, [calling, dockedCalling, windowCalling, endCall, closeDocked])
  const nextMode = chatCall.nextMode
  // The Call pill: ends the call wherever its chat is, or starts one in the chat on screen.
  const callHeader = {
    ...chatCall.header,
    disabled: !connected,
    onToggle: () => {
      if (chatCall.calling) {
        endCall()
        return
      }
      startCallHere()
    }
  }
  // Resume call, from a saved call's card: a live call in its chat that continues it, on the mode picked now.
  const resumeCall = (callId: string, saved: CallTranscript) => {
    setOpenCall(null)
    if (chatCall.calling) return
    setCallTurnsDone(0)
    callWasRunning.current = false
    setBridgeCall(null)
    setCallTarget(callTargetForSelection())
    chatCall.resume(callId, saved)
  }
  // The open chat's saved voice calls, read again once a call here ends (its save lands a moment later).
  const [chatCallList, setChatCallList] = useState<ChatCall[]>([])
  const [openCall, setOpenCall] = useState<string | null>(null)
  const chatCallsOf = useRef('')
  useEffect(() => {
    // Another chat, or a call starting: the cards and an open transcript go. The same chat
    // learning its stored id (a resume landing, a compression) only reads again and keeps them.
    const shown = `${selected.profile}\n${selected.id ?? ''}\n${calling}`
    if (chatCallsOf.current !== shown) {
      chatCallsOf.current = shown
      setChatCallList([])
      setOpenCall(null)
    }
    const id = selected.id
    if (!id || calling) return
    let live = true
    // By the id its resume stored too: a compressed chat can be picked by one id and stored under another. Once it's
    // open, so the read for the id it's picked by gives way to the one for both.
    const read = async () => {
      await chatsOpened()
      if (!live) return
      const calls = await loadChatCalls(selected.profile, [id, chat.storedId])
      if (live) setChatCallList(calls)
    }
    void read()
    const later = window.setTimeout(() => void read(), 3000)
    return () => {
      live = false
      window.clearTimeout(later)
    }
  }, [selected.id, chat.storedId, selected.profile, calling])
  /** Edit Bot, open over Bots home. */
  const [editingBot, setEditingBot] = useState<Bot | null>(null)
  /** Edit Bot opened to pick its coordination helper, from the work panel's tip. */
  const [editorOpensHelper, setEditorOpensHelper] = useState(false)
  const [newBot, setNewBot] = useState(false)
  /** A group chat being started from the Bots list: kept here, so leaving Bots for another section and coming back keeps it (desktop#336). */
  const [botsDraft, setBotsDraft] = useState<BotsDraft | null>(null)
  const [botNotice, setBotNotice] = useState<string | null>(null)
  // A call belongs to the chat it started in, and keeps running while another chat or
  // another section opens. Its own chat's session, transcript and send are kept by
  // CallChatBridge while that chat is off screen; only End call, another bot's
  // dashboard or quitting the app ends it.
  // A call from Hermes answered here: its chat opens, then the call starts in it.
  const answeredCall = useRef<{ id: string; ring: Ring } | null>(null)
  useEffect(() => {
    const answered = answeredCall.current
    if (!answered || answered.id !== selected.id || section !== 'chats') return
    answeredCall.current = null
    startCallHere(answered.ring)
  }, [selected.id, selected.profile, section])
  // Edit Bot closes when another section opens.
  /** Edit profile from Settings or the profile strip: the section to go back to, and a switch to Bots that keeps the editor. */
  const profileEditReturn = useRef<Section | null>(null)
  const keepEditor = useRef(false)
  /** Holds the Bots page's auto-open for the commit a carried Edit Bot opens its editor in (BotsAutoOpenHold). */
  const botsAutoOpen = useRef(new BotsAutoOpenHold())
  useEffect(() => {
    if (keepEditor.current) keepEditor.current = false
    else {
      setEditingBot(null)
      profileEditReturn.current = null
    }
  }, [section])
  /** The phone's Profiles card Edit (and Settings > Edit profile): Edit Bot for any profile, Bots or not, then back where it was opened. */
  const editProfile = useCallback((bot: Bot, opensHelper = false) => {
    setEditorOpensHelper(opensHelper)
    setNewBot(false)
    if (section !== 'bots') {
      profileEditReturn.current = section
      keepEditor.current = true
      setSection('bots')
    }
    setEditingBot(bot)
  }, [section])
  /**
   * Edit Bot for any bot: this dashboard's opens here; another combined dashboard's goes to its own dashboard,
   * whose window opens its editor once its bots are read (`editProfileAfterSwitch`), as its New Bot and settings do.
   */
  const editBot = useCallback(
    async (bot: Bot, host?: string) => {
      if (!host || host === status.url) {
        editProfile(bot)
        return
      }
      if (!(await switchEndingCall(hostName(host)))) return
      editProfileAfterSwitch({ host, bot })
      switchCarrying(host)
    },
    [status.url, editProfile]
  )
  /** New Bot from the bots sidebar: it opens on Bots wherever the sidebar is. */
  const newBotFromSide = () => {
    setEditingBot(null)
    profileEditReturn.current = null
    if (section !== 'bots') setSection('bots')
    setNewBot(true)
  }
  const closeBotEditor = () => {
    setEditingBot(null)
    const back = profileEditReturn.current
    profileEditReturn.current = null
    if (back) setSection(back)
  }
  // Read replies aloud: the open chat's reply, as its turn ends, unless a call speaks it.
  const readTurn = useRef(turnsDone)
  useEffect(() => {
    if (readTurn.current === turnsDone) return
    readTurn.current = turnsDone
    const reply = settledReplyOf(transcriptStore.get().items)
    if (!calling && !dockedCalling && !windowCalling && readsRepliesAloud() && reply && document.hasFocus()) void readAloud(`turn-${turnsDone}`, reply, selected.profile).catch(() => undefined)
  }, [turnsDone])
  const wasRunning = useRef(false)
  useEffect(() => {
    if (wasRunning.current && !running) setTurnsDone(n => n + 1)
    wasRunning.current = running
  }, [running])
  const pulseChat = pulse.feed?.homeChatId || null
  // Voice's rows: calls, Classic's chats and voice jobs under Voice, the plugin's archived ones listed again.
  const voiceProfiles = useMemo(() => [...new Set((list.rows ?? []).map(r => r.profile ?? ''))].sort(), [list.rows])
  const voice = useVoiceList(connected, voiceProfiles, `${list.rows?.length ?? 0}\t${list.archived.length}\t${list.rows?.[0]?.activeAt ?? 0}`)
  // Each chat's newest message as its line, and each bot's Bot Chat's (state/latestPreviews, issue 3717).
  const previewHttp = useCallback((method: 'POST', path: string, body?: unknown) => gateway.http(method, path, body), [])
  // Private guests' chats are theirs: the list leaves them out (notifier#1751's private_sessions).
  // The Shared ones guests started say who on their rows (shared_sessions).
  const guestChats = useGuestChats(connected, status.url ?? '', guestsHttp)
  const guestPrivate = guestChats.hidden
  // Private guests' chats and Pulse's own stay out of message matches; a workstream's match shows as the workstream (ChatList's `work`).
  const hiddenSearchIds = useMemo(() => new Set([...guestPrivate, ...(pulseChat ? [pulseChat] : [])]), [guestPrivate, pulseChat])
  const voicedRows = useMemo(() => {
    const rows = list.rows ? withVoice(list.rows, list.archived, voice) : list.rows
    const shown = rows && (pulseChat || workSessions.size || guestPrivate.size)
      ? rows.filter(row => row.id !== pulseChat && !workSessions.has(row.id) && !isGuestPrivate([row.id, row.lineageRoot], guestPrivate))
      : rows
    return shown && guestChats.starters.size ? shown.map(row => withGuestStarter(row, guestChats)) : shown
  }, [list.rows, list.archived, voice, pulseChat, workSessions, guestPrivate, guestChats])
  // The rows the list shows, voice's archived ones included, so every line shown is asked about.
  const latestAsks = useMemo(() => previewAsks(voicedRows, roster.bots), [voicedRows, roster.bots])
  const latestPreviews = useLatestPreviews(previewHttp, connected, latestAsks, status.url ?? '')
  const listedRows = useMemo(() => voicedRows && withLatestPreviews(voicedRows, latestPreviews), [voicedRows, latestPreviews])
  const shownRoster = useMemo(() => orderedRoster && botsWithLatestPreviews(orderedRoster, latestPreviews), [orderedRoster, latestPreviews])
  const archiveVisibleIds = useMemo(() => new Set((listedRows ?? []).map(row => row.id)), [listedRows])
  // A resolved workstream is on the bot's Resolved page, so its chat keeps its title line, as the phone's does.
  const openWorkItem = selected.id ? work.snapshot?.items.find(item => item.kind === 'workstream' && item.sessionId === selected.id) : undefined
  const workItem: WorkItem | undefined =
    openWorkItem ?? (selected.id ? work.resolved?.find(item => item.kind === 'workstream' && item.sessionId === selected.id) : undefined)
  // The bot's own read settles a workstream the cross-bot set hasn't listed yet; only while the bots
  // sidebar is asked for (until Chats in the rail asks for the sessions list), so an explicit Chats
  // click keeps its sessions list.
  const botsSideShown = botsSideHolds || (botsSide && section === 'chats' && !dockedChat && !!workItem)
  // The chat list, beside a chat or a group chat opened from it.
  const chatListShown = groupInChats || (section === 'chats' && !botsSideShown)
  // Wherever the bots list shows: beside a bot's chat, a group chat, or New Bot and Edit Bot.
  const botsListShown = section === 'bots' || (section === 'room' && !groupInChats) || (section === 'chats' && botsSideShown)
  const activeRailSection: RailSection | null =
    section === 'settings' || section === 'plugin'
      ? null
      : groupInChats
        ? 'chats'
        : section === 'room' || botsListShown
          ? 'bots'
          : section
  const changeRailLayout = useCallback(
    (next: RailLayout) => {
      let unpinned: RailSection | null = null
      for (const s of next.hidden) {
        if (!railLayout.hidden.has(s)) {
          unpinned = s
          break
        }
      }
      setRailLayout(next)
      writeRailLayout(next)
      if (unpinned) {
        const fallback = fallbackAfterUnpin(section, botsSideShown, unpinned, next)
        if (fallback.botsSide !== botsSideShown) setBotsSide(fallback.botsSide)
        if (fallback.section !== section && fallback.section !== 'studio') setSection(fallback.section)
      }
    },
    [railLayout, section, botsSideShown]
  )
  const readResolvedForChat = work.readResolved
  const resolvedChatOpen = !!selected.id && !!work.snapshot && !openWorkItem && workSessions.has(selected.id)
  useEffect(() => {
    if (resolvedChatOpen) readResolvedForChat()
  }, [resolvedChatOpen, readResolvedForChat])
  /** The open bot's workstream whose chat this is, on its open list. */
  // An open workstream's checklist is its chat's plan, ahead of Hermes' own todo list there.
  const shownPlan = useMemo(() => chatPlan(openWorkItem, transcriptPlan), [openWorkItem, transcriptPlan])
  const delegates = useAgents(chat.liveId, connected, running, selectedProfile)
  const chatTasks = useChatTasks(chat.storedId ?? chat.liveId, selectedProfile, connected, running)
  const replySpeeds = useReplySpeeds(chat.storedId ?? chat.liveId, selectedProfile, connected, running)
  const [drafting, setDrafting] = useState(false)
  const followedUp = useFollowUps(transcriptStore, connected && !calling ? (chat.liveId ?? undefined) : undefined, selectedProfile, !drafting)
  const predictions = usePredictions(transcriptStore, connected && !calling ? (chat.liveId ?? undefined) : undefined)
  // Hermes may have changed the goal, loop or heartbeat: a turn ended or a command answered.
  const outputs = useTranscriptValue(transcriptStore, state => state.items.filter(item => item.kind === 'output').length)
  const controlPulse = turnsDone + outputs
  const workBot = roster.bots?.find(bot => bot.name === (selectedProfile ?? 'default'))
  // The bot's browser: its own tabs and sign-ins, per dashboard and profile, the same in every chat with it.
  const browserBot = useMemo(
    () => (section === 'chats' && status.url ? { host: status.url, profile: selectedProfile ?? 'default', botName: workBot?.title ?? 'Hermes' } : null),
    [section, status.url, selectedProfile, workBot?.title]
  )
  /** The Bot Chat a workstream's chat is going back to, which opens where it was left (desktop#755). */
  const backToBotChat = useRef<string | null>(null)
  // A bot's chat (its Bot Chat, one not resolved yet, or a workstream's) offers its work once the host answers with some.
  const workHere = !!openBotChat || !!workItem || selected.botChat === true
  const showWork = workOpen && workHere && (!!work.snapshot || !!work.error)
  // A workstream open in the panel's place stays through a read that empties the list, and the list stays behind it (issue 3771).
  const workPanelUp = showWork || (workOpen && workHere && !!workBeside)
  // A reply's links to its work and to other chats (workLinks): a card or a link opens the chat here, as on the phone.
  const workSnapshot = work.snapshot
  const listRows = list.rows
  const workResolved = work.resolved
  const readResolvedWork = work.readResolved
  const reloadWork = work.reload
  // The chat on screen, by dashboard and id, for a work link's read that lands after it changed.
  const shownChatRef = useRef('')
  shownChatRef.current = `${status.url ?? ''}\n${selected.id ?? ''}\n${selected.profile ?? ''}`
  const inBotChat = !!openBotChat || selected.botChat === true
  // A Bot Chat names resolved work too: its Resolved page gives those refs their chats.
  useEffect(() => {
    if (inBotChat) readResolvedWork()
  }, [inBotChat, readResolvedWork])
  const statusHost = status.url ?? ''
  const workLinkActions = useMemo<WorkLinkActions>(() => {
    // The open list first, then the Resolved page, as the phone's cards read them.
    const known = [...(workSnapshot?.items ?? []), ...(workResolved ?? [])]
    const workstream = (ref: string) => known.find(item => item.kind === 'workstream' && item.ref === ref && !!item.sessionId)
    const ofSession = (sessionId: string) => known.find(i => i.sessionId === sessionId)
    return {
      open: (sessionId, profile, options) => {
        const item = ofSession(sessionId)
        const row = listRows?.find(r => r.id === sessionId)
        const targetProfile = profile ?? selected.profile
        const isWorkstream =
          options?.workstream === true || item?.kind === 'workstream' || !!workSnapshot?.sessionIds.includes(sessionId) || workSessions.has(sessionId)
        const title = item ? shownTitle(item) : (row?.title ?? options?.title)
        // Beside its Bot Chat, a workstream link opens live in the right Work panel (as clicking it in the
        // Work list does), keeping the Bot Chat open beside it with Back to the work list.
        const clickedIn = shownChatRef.current
        openWorkLink({
          inBotChat,
          isWorkstream,
          sessionId,
          currentSessionId: selected.id,
          targetProfile,
          currentProfile: selected.profile,
          reload: reloadWork,
          stillShown: () => shownChatRef.current === clickedIn,
          inPanel: () => {
            workWay.opened()
            keepWorkBeside({ id: sessionId, profile: selected.profile, title })
            openTabRef.current('work')
          },
          elsewhere: workstream => {
            // A workstream's chat lives with its bot: opening one from a reply's card or link keeps the bots
            // beside it (the side panel's behavior), wherever the click came from — a workstream opened from an
            // ordinary chat's reference doesn't land in the sessions list.
            if (workstream) setBotsSide(true)
            setSelected({ id: sessionId, profile: targetProfile, title })
            setSection('chats')
          }
        })
      },
      item: workstream,
      missing: readResolvedWork,
      chatOf: inBotChat
        ? ref => {
            const item = workstream(ref)
            return item ? { sessionId: item.sessionId, profile: selected.profile } : undefined
          }
        : undefined,
      titleOf: sessionId => {
        const item = ofSession(sessionId)
        return item ? shownTitle(item) : listRows?.find(r => r.id === sessionId)?.title || undefined
      },
      readAhead: (sessionId, profile) => readChatAhead(sessionId, profile ?? selected.profile, statusHost)
    }
  }, [workSnapshot, workResolved, readResolvedWork, reloadWork, listRows, inBotChat, selected.id, selected.profile, workSessions, statusHost, keepWorkBeside])
  // The bot's screen (Hermes' Bot Screen), offered only where the host can have one, as the phone checks.
  const screenProfile = selected.profile ?? 'default'
  // It opens in a window of its own, so the chat's text and tool output stay in view (Eric, 2026-11-21).
  const [screenWindows, setScreenWindows] = useState<string[]>([])
  useEffect(() => {
    const off = window.conduit.onScreenWindows(setScreenWindows)
    void window.conduit.screenWindows().then(setScreenWindows)
    return off
  }, [])
  const screenOpen = screenWindows.includes(screenKey(status.url ?? undefined, screenProfile))
  const [screenHosts, setScreenHosts] = useState<Record<string, boolean>>({})
  useEffect(() => setScreenHosts({}), [status.url])
  useEffect(() => {
    if (!connected || screenHosts[screenProfile] !== undefined) return
    let live = true
    gateway
      .rpc<{ supported?: unknown }>('display.status', { profile: screenProfile })
      .then(answer => live && setScreenHosts(all => ({ ...all, [screenProfile]: answer?.supported === true })))
      .catch(() => live && setScreenHosts(all => ({ ...all, [screenProfile]: false })))
    return () => {
      live = false
    }
  }, [connected, screenProfile, screenHosts])
  // The chat's artifacts beside it, after the phone's In This Chat sheet.
  const [artifactsOpen, setArtifactsOpen] = useState(false)
  // A Hermes Desktop plugin's panes are tabs of the side panel too (plugins/panes.ts): the one open, by its key.
  const panes = useMemo(() => pluginPanes(pluginContributions), [pluginContributions])
  const paneTitles = useMemo(() => Object.fromEntries(panes.map(pane => [paneTab(pane.key), pane.title])), [panes])
  const [paneOpen, setPaneOpen] = useState<string | null>(null)
  // The bot's CollaborativeIA Studio production, in compact form beside its chat (Eric, 2026-12-09): a tab while it works on one.
  const [studioPanelOpen, setStudioPanelOpen] = useState(false)
  const studioView = useStudioBeside(section === 'chats' && !dockedChat ? (status.url ?? null) : null, selected.profile ?? 'default', studioOn)
  // The side panel's tabs (Eric, 2026-11-20, option C, softer): the bot's Work, In This Chat and the chat's Files, where the chat has them, one open at a time.
  const panelTabs: PanelTab[] = [
    ...(workHere && (work.snapshot || work.error || workBeside) ? (['work'] as const) : []),
    ...(selected.id ? (['chat'] as const) : []),
    ...(chat.cwd ? (['files'] as const) : []),
    ...(browserBot ? (['browser'] as const) : []),
    ...(studioView ? (['studio'] as const) : []),
    ...panes.map(pane => paneTab(pane.key))
  ]
  const shownPane = paneOpen ? (panes.find(pane => pane.key === paneOpen) ?? null) : null
  // A pane that was here and went (its plugin turned off, its dashboard left) is closed, as a closed tab is: the bot's
  // kept tab then says so, and turning the plugin on again doesn't open it unasked. A kept pane not seen yet (plugins
  // still loading at launch) waits for its plugin.
  // The chats stay mounted behind another section (KeptPane), so a pane there is drawn but not on screen.
  useEffect(() => $chatsOnScreen.set(section === 'chats'), [section])
  const paneSeen = useRef<string | null>(null)
  useEffect(() => {
    if (shownPane) paneSeen.current = shownPane.key
    else if (paneOpen && paneSeen.current === paneOpen) setPaneOpen(null)
    if (!paneOpen) paneSeen.current = null
  }, [paneOpen, shownPane])
  const shownTab: PanelTab | null = artifactsOpen && selected.id ? 'chat' : workPanelUp ? 'work' : filesOpen && chat.cwd ? 'files' : browserOpen && browserBot ? 'browser' : studioPanelOpen && studioView ? 'studio' : shownPane ? paneTab(shownPane.key) : null
  const lastTab = useRef<PanelTab>('work')
  // Set by an explicit pick, so a pick made with the move to another bot (a Needs you row opening its Work) is that bot's.
  const panelPicked = useRef(false)
  const openTab = (tab: PanelTab | null) => {
    panelPicked.current = true
    // A pick that changed nothing renders nothing, so it mustn't wait for a later move to another bot.
    setTimeout(() => (panelPicked.current = false), 0)
    if (tab) lastTab.current = tab
    // The side panel and the workbench share the room beside the chat: one at a time.
    if (tab && benchShown) showBench(false)
    setArtifactsOpen(tab === 'chat')
    setWorkOpen(tab === 'work')
    showFiles(tab === 'files')
    showBrowser(tab === 'browser')
    setStudioPanelOpen(tab === 'studio')
    setPaneOpen(paneOfTab(tab))
  }
  const togglePanel = () => openTab(shownTab && !benchShown ? null : panelTabs.includes(lastTab.current) ? lastTab.current : panelTabs[0])
  const openTabRef = useRef(openTab)
  openTabRef.current = openTab
  // The tab is remembered per bot (Eric, 2026-12-05): moving to another bot brings back the tab it was left on, or
  // the panel closed; a bot never set keeps what shows. Every way the panel changes (a tab, a close, a reveal) is kept.
  const panelBot = dockedChat ? null : botPanelKey(status.url, selected.profile)
  const panelChoice: PanelTab | null = artifactsOpen ? 'chat' : workOpen ? 'work' : filesOpen ? 'files' : browserOpen ? 'browser' : studioPanelOpen ? 'studio' : paneOpen ? paneTab(paneOpen) : null
  // One of Conduit's own tabs opened some other way (a file revealed, the bot's browser asked for) takes the pane's place.
  useEffect(() => {
    if (artifactsOpen || workOpen || filesOpen || browserOpen) {
      setPaneOpen(null)
      setStudioPanelOpen(false)
    }
  }, [artifactsOpen, workOpen, filesOpen, browserOpen])
  const panelBotSeen = useRef<string | null>(null)
  useLayoutEffect(() => {
    if (!panelBot) return
    if (panelBotSeen.current !== panelBot) {
      panelBotSeen.current = panelBot
      if (!panelPicked.current) {
        const kept = readBotPanelTab(panelBot)
        if (kept === undefined || kept === panelChoice) return
        if (kept) lastTab.current = kept
        setArtifactsOpen(kept === 'chat')
        setWorkOpen(kept === 'work')
        showFiles(kept === 'files')
        showBrowser(kept === 'browser')
        setStudioPanelOpen(kept === 'studio')
        setPaneOpen(paneOfTab(kept))
        return
      }
    }
    writeBotPanelTab(panelBot, panelChoice)
  }, [panelBot, panelChoice, showFiles, showBrowser])
  // A pick counts only for the render it was made in.
  useLayoutEffect(() => {
    panelPicked.current = false
  })
  usePanelFocus(!!shownTab || !!beside)
  const browserShown = shownTab === 'browser' && !benchShown && !dockedChat && section === 'chats'
  // The header's Browser button, beside the chat or in its own window (desktop issue 1155).
  const browserOpens = useBrowserOpens()
  // The chat's side of its bot's browser: the bot's requests reach it, its opens show it, Ask lands in the draft, and the page on screen goes with a message.
  const sendRef = useRef<((text: string) => Promise<unknown>) | null>(null)
  const chatBrowser = useChatBrowser({
    bot: dockedChat ? null : browserBot,
    sessionId: shownSession,
    liveSession,
    open: chat.storedId ?? selected.id ? { storedId: (chat.storedId ?? selected.id)!, ...(selected.title ? { title: selected.title } : {}), ...(inBotChat ? { botChat: true } : {}) } : undefined,
    panelShown: browserShown,
    onReveal: () => openTabRef.current('browser'),
    onAsk: ask => {
      const draft = askedDraft(ask)
      if (draft) setQuote(quoteRequest(draft))
      window.focus()
      requestAnimationFrame(() => chatPane.current?.querySelector<HTMLTextAreaElement>('textarea')?.focus())
    },
    // An "allow" given after the bot stopped waiting goes to it as the user's message, the way they'd have typed it.
    onGoAhead: text => void sendRef.current?.(text)
  })
  // A bot whose browser task goes on while its chat is off screen.
  const awayBrowsers = useAwayBrowsers()
  const workDot = workHere ? workCount(work.snapshot) : null
  // The tabs show where there's more than one to pick between.
  const panelTabBar = shownTab && panelTabs.length > 1 ? <PanelTabs tabs={panelTabs} shown={shownTab} onPick={openTab} work={work.snapshot} paneTitles={paneTitles} /> : null
  // The list's and the side panel's widths, dragged by the lines beside them and kept on this device.
  const [listStored, setListStored] = useState(() => readWidth(LIST_COLUMN))
  const [panelStored, setPanelStored] = useState(() => readWidth(PANEL_COLUMN))
  const [listLive, setListLive] = useState<number | null>(null)
  const [panelLive, setPanelLive] = useState<number | null>(null)
  const [windowWidth, setWindowWidth] = useState(() => window.innerWidth)
  useEffect(() => {
    const resized = () => setWindowWidth(window.innerWidth)
    window.addEventListener('resize', resized)
    return () => window.removeEventListener('resize', resized)
  }, [])
  // The chat list hidden (the « at its top, ⌘\ or Ctrl+\, or a drag past its least width) until the » atop the rail brings it back.
  const [listHiddenPref, setListHidden] = useState(readListHidden)
  // The workbench tucks the list to its faces; showing the list again keeps it beside the bench until the bench closes.
  const listHidden = listHiddenPref || (benchShown && !benchKeepsList)
  // The lists slide out and back in (Ctrl+\\, the « and the rail's »): one for the Chats pane's, one for a group chat's or a bot page's.
  // Its divider shows while the list does, sliding out with it (desktop#860).
  const chatsListMotion = usePanelPresence(!listHidden, 'start', { withNext: true })
  const botsListMotion = usePanelPresence(!listHidden, 'start')
  const hideList = useCallback(
    (hidden: boolean) => {
      if (benchShownRef.current) {
        setBenchKeepsList(!hidden)
        if (!hidden && listHiddenPref) {
          setListHidden(false)
          writeListHidden(false)
        }
        return
      }
      setListHidden(hidden)
      writeListHidden(hidden)
    },
    [listHiddenPref]
  )
  // Hidden, the Bots sidebar lost its scroll (display: none); shown again, it goes back to its spot.
  useShownAgain(listHidden, () => botSideScroll.opened())
  // Combined dashboards' other hosts (keptHosts, above): their bots, on Bots Home and in the chat list's profile column (Eric, 2026-11-21: Chats held only this dashboard's).
  // Settings too: its profile dropdown lists every combined dashboard's profiles. So does Scheduled's column (Eric, 2026-11-22).
  const keptLiveUrls = useMemo(() => keptHosts.filter(h => h.state === 'live').map(h => h.url), [keptHosts])
  const otherBots = useKeptBots(keptHosts, botsListShown || onChats || section === 'settings' || section === 'tasks' || section === 'needs' || keptLiveUrls.length > 0)
  // ...with their pills, from their work read there (Eric, 2026-11-21: another host's "needs you" didn't show).
  const otherWork = useKeptWork(otherBots, botsListShown || onChats)
  // Which combined dashboards' plugin keeps guests: a far bot's Share with a guest where its own host serves it.
  const keptGuestHosts = useKeptGuestHosts(keptHosts, botsListShown)
  // The chat list's profile column, beside the list's own width: the list gives way to it before the chat does.
  // The same tiles ChatList draws (profileTiles below): none until this host's roster is read, other dashboards' once it has an address.
  const columnTiles = orderedRoster ? orderedRoster.length + (status.url ? otherBots.length : 0) : 0
  const profileSwitch = useProfileSwitch()
  const columnShown = onChats && profileSwitch === 'column' && !listHidden && !projectsOpen && !botsSideShown && columnTiles > 1
  const listColumn = columnShown ? PROFILE_COLUMN_WIDTH : 0
  const listWidth = shownListWidth(listLive ?? listStored, windowWidth - listColumn)
  const listTaken = (section === 'chats' || section === 'room' || section === 'bots') && listHidden ? 0 : (listWidth ?? Math.min(320, Math.max(240, windowWidth * 0.28))) + listColumn
  const panelWidth = shownPanelWidth(panelLive ?? panelStored, windowWidth, listTaken)
  const [browserStored, setBrowserStored] = useState(() => readWidth(BROWSER_COLUMN))
  const [browserLive, setBrowserLive] = useState<number | null>(null)
  const browserRoom = windowWidth - RAIL_WIDTH - listTaken
  const browserWidth = shownBrowserWidth(browserLive ?? browserStored, browserRoom)
  const commitBrowser = (width: number | null) => {
    setBrowserLive(null)
    // Kept as it's written, so a width from a small room's lowered least doesn't stay under the least.
    setBrowserStored(width === null ? null : clampWidth(width, BROWSER_COLUMN))
    writeWidth(BROWSER_COLUMN, width)
  }
  const [benchStored, setBenchStored] = useState(() => readWidth(BENCH_COLUMN))
  const [benchLive, setBenchLive] = useState<number | null>(null)
  const benchWidth = shownBenchWidth(benchLive ?? benchStored, windowWidth, listTaken)
  const commitBench = (width: number | null) => {
    setBenchLive(null)
    setBenchStored(width)
    writeWidth(BENCH_COLUMN, width)
  }
  const besideFits = besideChatFits(windowWidth, listTaken)
  const sameProfileAs = (a?: string, b?: string) => (a ?? 'default').toLowerCase() === (b ?? 'default').toLowerCase()
  // The chats in windows of their own (up to six), from the main process.
  const [chatWindowIds, setChatWindowIds] = useState<string[]>([])
  const chatWindowIdsRef = useRef(chatWindowIds)
  chatWindowIdsRef.current = chatWindowIds
  useEffect(() => {
    const off = window.conduit.onChatWindows(setChatWindowIds)
    void window.conduit.chatWindows().then(setChatWindowIds)
    return off
  }, [])
  // Chat windows reopened at launch whose chat didn't open (issue 931): said once, together.
  useEffect(
    () =>
      window.conduit.onChatWindowsNotReopened(failed => {
        const first = failed[0]
        if (!first) return
        if (failed.length === 1) void tell(t('“{title}” didn’t reopen in its own window: {reason}', { title: first.title || t('Chat'), reason: first.reason }))
        else void tell(t('{count} chat windows didn’t reopen: {titles}', { count: failed.length, titles: failed.map(f => `“${f.title || t('Chat')}”`).join(', ') }))
      }),
    []
  )
  // A call started in place (a wake phrase or a ring on the chat on screen) brings back the chat that has its controls.
  useEffect(() => {
    if (calling) setDocked(null)
  }, [calling])
  // A docked chat closes when its dashboard is no longer kept beside this one (out of the group, signed out of) and
  // when it moves to a window of its own (its pane's Open in New Window). Open in Main Window docks the chat before
  // its own window has closed, so only that window is let be until it goes.
  const windowsAtDock = useRef<string[]>([])
  useEffect(() => {
    windowsAtDock.current = docked?.fromWindow ? [docked.chat.id] : []
  }, [docked])
  useEffect(() => {
    if (!docked) return
    const windowed = chatWindowIds.includes(docked.chat.id) && !windowsAtDock.current.includes(docked.chat.id)
    if (!keptHosts.some(h => h.url === docked.chat.host) || windowed) setDocked(null)
    // Its old window gone, a window opened again later closes the pane.
    windowsAtDock.current = windowsAtDock.current.filter(id => chatWindowIds.includes(id))
  }, [docked, keptHosts, chatWindowIds])
  // A chat opened here closes its window of its own.
  useEffect(() => {
    if (selected.id && chatWindowIds.includes(selected.id)) window.conduit.closeChatWindows([selected.id])
  }, [selected.id, chatWindowIds])
  // The tabs over the chat column (issue 423): the shown tab follows the chat on screen, so a chat opened from
  // anywhere opens in it, or in its own tab when one holds it. A Bot Chat is the bots sidebar's, held by no tab.
  const [tabs, setTabs] = useState<WorkspaceTabs>(NO_WORKSPACE_TABS)
  const tabsRef = useRef(tabs)
  tabsRef.current = tabs
  // Drop tabs for a chat whether the tab carries the previous profile key or
  // the resolved one after a Hermes rename (selected and active tabs move to
  // the resolved key while chat rows can still hold the old one).
  const dropRenamedChatTabs = useCallback(
    (current: WorkspaceTabs, row: { id: string | null; profile?: string }) =>
      dropTabsForRenamedProfile(current, row, rosterAll),
    [rosterAll]
  )
  const tabCount = useRef(0)
  const nextTabKey = () => `tab-${++tabCount.current}`
  useEffect(() => {
    if (selected.botChat) return
    setTabs(current => followChat(current, { id: selected.id, profile: selected.profile, title: selected.title, folder: selected.folder, draft: selected.draft }, nextTabKey()))
  }, [selected.id, selected.profile, selected.title, selected.folder, selected.draft, selected.botChat])
  // A chat with a window of its own shows only there, so its tab closes.
  useEffect(() => {
    if (!chatWindowIds.length) return
    setTabs(current => {
      let next = current
      for (const tab of current.tabs) if (tab.chat.id && chatWindowIds.includes(tab.chat.id) && tab.key !== current.active) next = dropChatTabs(next, tab.chat).tabs
      return next
    })
  }, [chatWindowIds])
  /**
   * Shows a tab's chat, and that tab: a new chat's tab is told apart by its key alone, so the tab picked is the one
   * shown, never the one that was shown taking its new chat.
   */
  const showTab = (tab: WorkspaceTab) => {
    setTabs(current => (current.active === tab.key || !current.tabs.some(t => t.key === tab.key) ? current : { ...current, active: tab.key }))
    setSection('chats')
    setSelected(tabTarget(tab))
  }
  /** Open in New Tab, from a row's menu or a middle or ⌘/Ctrl click on it: the chat in a tab of its own beside the shown one. */
  const openRowInTab = (row: ChatRow) => {
    // A Bot Chat takes no tab.
    if (row.botChat) return selectRow(row)
    // An ask waiting for this chat opens it in a tab, which can take it, as selectRow does (#621, #649's review).
    const waits = pendingAsks.current.some(a => sameAsk(a, row.id, row.profile))
    if (chatWindowIds.includes(row.id) && !waits) {
      void window.conduit.openChatWindow({ id: row.id, profile: row.profile, title: row.title })
      return
    }
    const target = { id: row.id, profile: row.profile, title: row.title }
    const current = selected.botChat ? undefined : { chat: { id: selected.id, profile: selected.profile, title: selected.title }, key: nextTabKey() }
    setTabs(tabs => openInNewTab(tabs, target, nextTabKey(), current))
    setSection('chats')
    setSelected(target)
  }
  const closeTab = (tab: WorkspaceTab) => {
    const closed = closeWorkspaceTab(tabsRef.current, tab.key)
    setTabs(closed.tabs)
    if (closed.show) showTab(closed.show)
  }
  /** The strip's +: a new chat, in the profile the list shows, in a tab of its own. */
  const newTab = () => {
    const profile = chatProfileRef.current ?? selected.profile ?? newChatBot()
    setTabs(tabs => openInNewTab(tabs, { id: null, profile }, nextTabKey()))
    newChat(profile)
  }
  /**
   * Whether the transcript keeps the reader's place in a chat: one left while the strip shows, so tabs are in use, and
   * opens there while it holds a tab, also once the others have closed. A lone tab keeps none, as before tabs.
   */
  const keepsPlace = useCallback(
    (chat: string, leaving: boolean) =>
      ((!leaving || showsTabStrip(tabs)) && tabs.tabs.some(tab => tab.chat.id === chat)) ||
      keepsBotChatPlace(chat, leaving, {
        botChatId: workBot?.botChatId,
        // The bot's own work read can trail a just-started workstream; the cross-bot set may have it first.
        toWorkstream: !!workItem || workSessions.has(selected.id ?? ''),
        backTo: backToBotChat.current
      }),
    [tabs, workItem, workBot?.botChatId, workSessions, selected.id]
  )
  // Cleared once the chat it names has opened, so the Bot Chat opened any other way opens on its newest rows (desktop#467).
  useEffect(() => {
    backToBotChat.current = null
  }, [selected.id])
  // Ctrl+Tab and Ctrl+Shift+Tab step through the tabs, a Mac's too, as a browser's do.
  const stepTabs = useRef<(by: 1 | -1) => boolean>(() => false)
  stepTabs.current = by => {
    if (section !== 'chats' || selected.botChat || dockedRef.current || !showsTabStrip(tabs)) return false
    const next = stepTab(tabs, by)
    if (!next) return false
    showTab(next)
    return true
  }
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Tab' || !event.ctrlKey || event.metaKey || event.altKey) return
      if (stepTabs.current(event.shiftKey ? -1 : 1)) event.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  // Bots home: a bot opens its Bot Chat (or a new chat in its profile); Ask sends there once it's open.
  const lastBot = useRef<string | null>(null)
  const openBot = useCallback((bot: Bot) => {
    lastBot.current = bot.name
    setSelected({ id: bot.botChatId ?? null, profile: bot.name, title: bot.title, botChat: true })
    setSection('chats')
    setBotsSide(true)
  }, [])
  /**
   * Open in New Window, from a row's menu or the chat's header (Eric,
   * 2026-11-21): the chat gets a window of its own, a whole chat for its own
   * bot, or its window comes to the front when it has one. The chat on screen
   * moves there, and this window starts a new chat in its bot; the pane's
   * Open in New Window moves its chat the same way, and the pane closes.
   */
  const popOut = useCallback(
    async (target: { id: string; profile?: string; title?: string; author?: string; botChat?: boolean; host?: string; lineageRoot?: string }) => {
      const far = !!target.host && target.host !== status.url
      const targetProfile = far ? target.profile : (currentBotProfile(target.profile, rosterAll) ?? target.profile)
      // Another dashboard's row brings its own: its window keys the chat's saved Pinned place and category by it (desktop#1467 review).
      const lineageRoot = far ? target.lineageRoot : list.rows?.find(row => row.id === target.id && sameBotProfile(row.profile, targetProfile))?.lineageRoot
      const bot = far ? undefined : roster.bots?.find(b => sameBotProfile(b.name, targetProfile))
      const onScreen = !far && (target.id === selected.id || target.id === chat.storedId)
      // A call in the chat on screen would end with it: the header says so, and a row's menu does the same.
      // So would one in the docked chat, which a new window of its own would close (one it has already only comes forward).
      const dockedHere = dockedCalling && !!docked && docked.chat.id === target.id && (docked.chat.host === (target.host ?? status.url)) && !chatWindowIds.includes(target.id)
      if ((onScreen && callHere) || dockedHere) {
        void tell(t('End the call to move this chat to a window of its own'))
        return
      }
      // Away first, so the main window isn't still showing it when its window opens (which would close it).
      // A Bot Chat's place is the bots sidebar, so this window stays on Bots with another bot's Bot Chat (one
      // with no window of its own, or a first one for a bot that has none); a new chat here would be Chats, and a
      // new Bot Chat for the same bot a second one.
      const nextBot =
        onScreen && (target.botChat || bot?.botChatId === target.id)
          ? (orderedRoster ?? roster.bots ?? [])
              .filter(b => !sameBotProfile(b.name, targetProfile) && (!b.botChatId || (b.botChatId !== target.id && !chatWindowIds.includes(b.botChatId))))
              .sort((a, b) => (b.lastActive ?? 0) - (a.lastActive ?? 0))[0]
          : undefined
      // A chat in a tab gives its place to the tab beside it, as closing that tab would.
      const besideTab = onScreen && !nextBot ? dropRenamedChatTabs(tabsRef.current, target).show : undefined
      // Popped out from the bots sidebar while a group chat, an editor or another dashboard's chat is over it: that stays.
      const under = nextBot && (section !== 'chats' || dockedChat) ? { id: nextBot.botChatId ?? null, profile: nextBot.name, title: nextBot.title, botChat: true } : undefined
      if (under) {
        setSelected(under)
        setDocked(current => (current?.over === selected ? { ...current, over: under } : current))
      }
      else if (nextBot) openBot(nextBot)
      else if (besideTab) {
        setTabs(current => ({ ...current, active: besideTab.key }))
        setSelected(tabTarget(besideTab))
      }
      else if (onScreen) setSelected({ id: null, profile: selected.profile, draft: ++draftCount.current })
      const opened = await window.conduit.openChatWindow({
        id: target.id,
        profile: targetProfile,
        title: target.title,
        author: bot?.title ?? target.author ?? 'Hermes',
        host: target.host ?? status.url,
        ...(target.botChat ? { botChat: true } : {}),
        // What its category is kept under, so a delete from its window unfiles it (issue 3658).
        ...(lineageRoot && lineageRoot !== target.id ? { lineageRoot } : {})
      })
      if (!opened) {
        const back = { id: target.id, profile: targetProfile, title: target.title, botChat: target.botChat }
        if (under) setDocked(current => (current?.over === under ? { ...current, over: back } : current))
        if (onScreen)
          setSelected(current =>
            // Back only if nothing else was opened meanwhile.
            (nextBot ? current.id === (nextBot.botChatId ?? null) && sameBotProfile(current.profile, nextBot.name) : current.id === null && current.profile === selected.profile)
              ? back
              : current
          )
        // At the limit, say so; otherwise its dashboard went (a sign-out, a switch) as it opened.
        if (chatWindowIdsRef.current.length >= CHAT_WINDOW_LIMIT) void tell(t('Up to {count} chats can have windows of their own. Close one to open another.', { count: CHAT_WINDOW_LIMIT }))
        else void tell(t('The chat didn’t open. Try again.'))
        return
      }
      setBeside(current => (current?.id === target.id ? null : current))
    },
    [roster.bots, rosterAll, sameBotProfile, list.rows, orderedRoster, openBot, selected, section, dockedChat, chat.storedId, status.url, callHere, dockedCalling, docked, chatWindowIds, dropRenamedChatTabs]
  )
  /**
   * A bot picked from the bots sidebar or the rail's faces: one whose Bot Chat has a window of its own brings that
   * window to the front, as a chat's row does (Eric, 2026-12-22); any other opens here.
   */
  // An ask waiting for its Bot Chat needs it here, as selectRow's does.
  const botAskWaits = (bot: Bot) => pendingAsks.current.some(a => sameAsk(a, bot.botChatId ?? null, bot.name))
  const picksWindow = (bot: Bot) => !!bot.botChatId && chatWindowIds.includes(bot.botChatId) && !botAskWaits(bot)
  const pickBot = useCallback(
    (bot: Bot) => {
      if (bot.botChatId && picksWindow(bot))
        void window.conduit.openChatWindow({ id: bot.botChatId, profile: bot.name, title: bot.title, author: bot.title, botChat: true })
      else openBot(bot)
    },
    [chatWindowIds, openBot]
  )
  /** The chat a row opens. */
  const rowTarget = useCallback(
    (row: ChatRow) => {
      // A Bot Chat picked by an older id (Hermes compacted it) is still the bot's own, as Hermes' title for it says (desktop#2586).
      // It is shown by its bot's name, as one opened from the Bots list is (desktop#2586 review).
      const botChat = row.botChat === true
      const bot = botChat ? roster.bots?.find(b => sameBotProfile(b.name, row.profile)) : undefined
      return { id: row.id, profile: row.profile, title: bot?.title ?? row.title, ...(botChat ? { botChat: true } : {}) }
    },
    [roster.bots, sameBotProfile]
  )
  /** A row whose chat has a window of its own brings that window to the front; any other opens here. */
  const selectRow = useCallback(
    (row: ChatRow) => {
      // An ask waiting for this chat (Wrap Up) needs it here: a window can't take it, as it can't take a draft (#621).
      const waits = pendingAsks.current.some(a => sameAsk(a, row.id, row.profile))
      const target = rowTarget(row)
      if (chatWindowIds.includes(row.id) && !waits) void window.conduit.openChatWindow(target)
      else {
        setSelected(target)
        // From beside a group chat opened there, back to the chat.
        setSection('chats')
      }
    },
    [chatWindowIds, rowTarget]
  )
  // Opening the pane's chat in the chat's column, or a chat of another profile, closes it.
  useEffect(() => {
    if (beside && (selected.id === beside.id || !sameBotProfile(selected.profile, beside.profile))) setBeside(null)
  }, [beside, selected.id, selected.profile, sameBotProfile])
  /** Open Beside: the row opens, and the chat on screen stays in the pane (an ordinary chat of the same profile only). */
  const openBeside = (row: ChatRow) => {
    const keeps = !!selected.id && !selected.botChat && selected.id !== row.id
    setSelected(rowTarget(row))
    setSection('chats')
    setBeside(keeps ? { id: selected.id!, profile: selected.profile, title: chat.title ?? selected.title } : null)
  }
  const swapBeside = () => {
    if (!beside) return
    setBeside(selected.id && !selected.botChat ? { id: selected.id, profile: selected.profile, title: chat.title ?? selected.title } : null)
    setSelected({ id: beside.id, profile: beside.profile, title: beside.title })
  }
  const commitList = (width: number | null) => {
    setListLive(null)
    setListStored(width)
    writeWidth(LIST_COLUMN, width)
  }
  const commitPanel = (width: number | null) => {
    setPanelLive(null)
    setPanelStored(width)
    writeWidth(PANEL_COLUMN, width)
  }
  // An artifact's Show in Chat (state/revealRow.ts).
  const showInChat = useRevealRow(transcriptStore, selected.id, chat.storedId, key => requestAnimationFrame(() => revealMessage(chatPane.current, key)), seekRow)
  const [modelOpen, setModelOpen] = useState(false)
  const closeModel = useCallback(() => setModelOpen(false), [])
  const [contextOpen, setContextOpen] = useState(false)
  const closeContext = useCallback(() => setContextOpen(false), [])
  useEffect(() => {
    setModelOpen(false)
    setContextOpen(false)
  }, [selected.id, selected.profile])
  const canPickModel = connected && (!!chat.liveId || !chat.storedId)
  const defaultModel = !chat.storedId ? chatBot?.model : undefined
  // Pinned replies: on this computer, per host, as the phone keeps them per device.
  const pinHost = status.url ?? ''
  const [pins, setPins] = useState<PinnedReply[]>(() => loadPins(pinHost))
  useEffect(() => setPins(loadPins(pinHost)), [pinHost])
  const updatePins = useCallback(
    (change: (current: PinnedReply[]) => PinnedReply[]) =>
      setPins(current => {
        const next = change(current)
        if (next !== current) savePins(pinHost, next)
        return next
      }),
    [pinHost]
  )
  // Pins kept before a Hermes profile rename carry the old key; read them
  // through the roster so the bar and the sheet still find them.
  const readablePins = useMemo(
    () => pins.map(pin => {
      const profile = currentBotProfile(pin.profile, rosterAll)
      return profile && profile !== pin.profile ? { ...pin, profile } : pin
    }),
    [pins, rosterAll]
  )
  const withoutChatPins = useCallback(
    (current: PinnedReply[], row: { id: string | null; profile?: string }) =>
      withoutPinsForRenamedProfile(current, row, rosterAll),
    [rosterAll]
  )
  const [pinSheet, setPinSheet] = useState<{ scope: 'chat' | 'all'; editing?: string } | null>(null)
  const [pinReveal, setPinReveal] = useState<{ pin: PinnedReply; expires: number } | null>(null)
  // Bumped by a chat's own Delete, Rename, Archive and Move: an open project page reads its chats again (desktop#1172).
  const [projectsChanged, setProjectsChanged] = useState(0)
  // The open project page reads again as another chat's turn ends too (desktop#1350): a chat started from it that's no
  // longer on screen, or one running in its own window. The chat on screen already counts through turnsDone.
  const onScreenLiveId = useRef<string | null>(null)
  onScreenLiveId.current = chat.liveId ?? null
  useEffect(() => {
    if (!projectsOpen) return
    let timer: ReturnType<typeof setTimeout> | null = null
    const off = window.conduit.onEvent(event => {
      if (event.type !== 'message.complete' || !event.session_id || event.session_id === onScreenLiveId.current) return
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => setProjectsChanged(n => n + 1), 800)
    })
    return () => {
      off()
      if (timer) clearTimeout(timer)
    }
  }, [projectsOpen])
  /** A row's Pin, Rename or Delete: shown at once, put back with the reason when Hermes refuses it. */
  const chatAction = useCallback(
    async (row: ChatRow, patch: { pinned?: boolean; title?: string } | null) => {
      list.patchRow(row.id, patch)
      // A deleted chat's tab closes; on screen, the tab beside it shows in its place.
      const tabsBefore = tabsRef.current
      const dropped = patch === null ? dropRenamedChatTabs(tabsBefore, row) : undefined
      // What the open chat's copy is kept under, where the row now goes by a newer id.
      const openedAs = chat.storedId === row.id ? selected.id : null
      if (dropped) setTabs(dropped.tabs)
      if (patch === null && (selected.id === row.id || chat.storedId === row.id)) {
        if (dropped?.show) setSelected(tabTarget(dropped.show))
        else newChat()
      }
      if (patch === null) setBeside(current => (current?.id === row.id ? null : current))
      if (patch === null) window.conduit.closeChatWindows([row.id])
      // A deleted chat's pins go with it, under either key it may carry.
      if (patch === null) updatePins(current => withoutChatPins(current, row))
      try {
        await mutateSession(gateway.http, row.id, row.profile, patch)
        // And its category once Hermes has deleted it (issue 3658), from the list or the open chat's ⋯ menu.
        if (patch === null) forgetChatCategory(status.url ?? '', row, categoriesHttp)
        // And the copy kept on this computer.
        if (patch === null) for (const id of new Set([row.id, openedAs ?? row.id])) void forgetSavedTranscript(id, row.profile, status.url ?? '')
        // The open chat's was kept under the profile useChat was given, which can differ from its row's.
        if (patch === null && openedAs) void forgetSavedTranscript(openedAs, selectedProfile, status.url ?? '')
        // And its saved Pinned place, here and in the combined order (desktop#1438).
        if (patch === null && row.pinned) dropFromSavedOrder(status.url ?? '', row, prefsHttp)
      } catch (e) {
        void tell(t('Couldn’t change “{title}”: {reason}', { title: row.title, reason: e instanceof Error ? e.message : String(e) }))
        list.refresh()
        // A refused delete gives the chat its tab back, where nothing else changed the tabs meanwhile.
        if (dropped && dropped.tabs !== tabsBefore) setTabs(current => (current.tabs === dropped.tabs.tabs ? { ...tabsBefore, active: current.active } : current))
        return false
      }
      list.refresh()
      setProjectsChanged(n => n + 1)
      return true
    },
    [list, selected.id, selected.profile, selectedProfile, chat.storedId, newChat, updatePins, dropRenamedChatTabs, withoutChatPins, status.url, categoriesHttp]
  )
  /** Pin or unpin another combined dashboard's chat on its owning host (issue 1427). */
  const pinOtherChat = useCallback(async (row: OtherChatRow): Promise<boolean> => {
    const nextPinned = !row.pinned
    patchKeptChat(row.host, row.id, { pinned: nextPinned })
    try {
      await mutateSession(keptGateway(row.host).http, row.id, row.profile, { pinned: nextPinned })
    } catch (e) {
      void tell(t('Couldn’t change “{title}”: {reason}', { title: row.title, reason: e instanceof Error ? e.message : String(e) }))
      // Put the row back now: the read below may fail too, and a poll is minutes away (desktop#1438).
      patchKeptChat(row.host, row.id, { pinned: row.pinned })
      refreshKeptHostChats(row.host)
      return false
    }
    refreshKeptHostChats(row.host)
    return true
  }, [])
  // A chat's own window can rename or delete it (its header's menu), and closes on a delete: the list reads again.
  const windowsOpen = chatWindowIds.length
  const windowsSeen = useRef(windowsOpen)
  useEffect(() => {
    if (windowsSeen.current === windowsOpen) return
    windowsSeen.current = windowsOpen
    list.refresh()
    // Its Delete takes the chat's pinned replies out of what's kept here: this window's copy follows.
    setPins(loadPins(pinHost))
  }, [windowsOpen, list, pinHost])

  // Filter › Projects: the project tree of the profile the list shows (with one profile, All is that one), read again as
  // turns end, as Projects closes (a project made, renamed or deleted there) and after Move to Project.
  // A chat moved from its own window: the main window's tree reads again too.
  useEffect(() => {
    const stored = (event: StorageEvent) => {
      if (event.key === CHAT_MOVED_KEY) setProjectsChanged(n => n + 1)
    }
    window.addEventListener('storage', stored)
    return () => window.removeEventListener('storage', stored)
  }, [])
  const [listHiding, setListHiding] = useState(0)
  useEffect(() => {
    const follow = () => setListHiding(n => n + 1)
    // Another window's change arrives as a storage event on the key it wrote.
    const fromOtherWindow = (event: StorageEvent) => {
      if (event.key === null || LIST_HIDING_KEYS.includes(event.key)) follow()
    }
    window.addEventListener(LIST_HIDING_EVENT, follow)
    window.addEventListener('storage', fromOtherWindow)
    return () => {
      window.removeEventListener(LIST_HIDING_EVENT, follow)
      window.removeEventListener('storage', fromOtherWindow)
    }
  }, [])
  const filterProfile = chatProfile ?? (roster.bots?.length === 1 ? roster.bots[0].name : null)
  const [filterTree, setFilterTree] = useState<{ key: string; list: Project[] } | null>(null)
  const filterTreeKey = filterProfile && connected && status.url ? `${status.url}\t${filterProfile}` : null
  // The app icon's Unread and Chats' dot leave out what Filter › Projects hides, so the tree is read off Chats too when it hides any.
  const treeWanted = useMemo(
    () => wantsProjectTree(onChats, filterProfile, p => readHiddenProjects(status.url ?? '', p)),
    [onChats, filterProfile, status.url, listHiding]
  )
  useEffect(() => {
    if (!filterTreeKey || !treeWanted) return
    let live = true
    const profile = filterProfile && filterProfile !== 'default' ? filterProfile : undefined
    void chatsOpened()
      .then(() => (live ? gateway.rpc('projects.tree', profile ? { preview_limit: 3, profile } : { preview_limit: 3 }) : null))
      .then(response => live && setFilterTree({ key: filterTreeKey, list: parseProjects(response, filterProfile ?? undefined) }))
      // A Hermes without projects offers none.
      .catch(() => live && setFilterTree({ key: filterTreeKey, list: [] }))
    return () => {
      live = false
    }
  }, [filterTreeKey, filterProfile, section, treeWanted, turnsDone, projectsOpen, projectsChanged])
  const projectFilter = useMemo(
    () => (filterProfile && filterTreeKey ? { profile: filterProfile, list: filterTree?.key === filterTreeKey ? filterTree.list : null } : undefined),
    [filterProfile, filterTreeKey, filterTree]
  )
  // Move to Project: the chat's profile's projects with a folder, as the phone offers them.
  const moveTargets = useCallback((row: ChatRow): Promise<MoveTarget[]> => moveTargetsFor(gateway.rpc, row.profile), [])
  const moveToProject = useCallback(
    async (row: ChatRow, target: MoveTarget): Promise<boolean> => {
      try {
        // The open chat goes through its own setFolder, so its folder chip and cwd follow the move.
        if (row.id === (chat.storedId ?? selected.id)) await setFolder(target.path)
        else await moveChat(gateway.rpc, gateway.http, row.id, row.profile, target.path, status.sessionAuthority === true)
        setProjectsChanged(n => n + 1)
        return true
      } catch (e) {
        void tell(
          t('Couldn’t move “{title}” to {project}: {reason}', { title: row.title, project: target.title, reason: e instanceof Error ? e.message : String(e) })
        )
        return false
      }
    },
    [status.sessionAuthority, chat.storedId, selected.id, setFolder]
  )
  // A new chat's Project chip (desktop#605): until the chat is made, it starts in no project, one of its
  // profile's projects, or one made here (New Project, Browse included). The profile's projects are read
  // as the new chat opens, and again once a project is made.
  const pickingProject = section === 'chats' && !selected.id && !selected.botChat && !dockedChat && !chat.liveId && !chat.storedId
  const newChatProfile = selected.profile ?? chatProfile ?? undefined
  const [newChatTree, setNewChatTree] = useState<{ key: string; list: Project[] } | null>(null)
  const [newChatTreeRead, setNewChatTreeRead] = useState(0)
  const newChatTreeKey = `${status.url ?? ''}\n${newChatProfile ?? ''}`
  useEffect(() => {
    if (!pickingProject || !connected) return
    let live = true
    gateway
      .rpc('projects.tree', newChatProfile ? { preview_limit: 0, profile: newChatProfile } : { preview_limit: 0 })
      .then(response => live && setNewChatTree({ key: newChatTreeKey, list: parseProjects(response, newChatProfile) }))
      .catch(() => {})
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the key names the host and profile read
  }, [pickingProject, connected, newChatTreeKey, newChatTreeRead])
  const newChatProjectList = newChatTree?.key === newChatTreeKey ? newChatTree.list : null
  const projectMenu = useHeaderMenu()
  const [newProjectOpen, setNewProjectOpen] = useState(false)
  // A chat opened meanwhile (a notification, Quick Ask) takes the sheet and the menu away; the next new chat doesn't bring them back.
  useEffect(() => {
    if (pickingProject) return
    setNewProjectOpen(false)
    projectMenu.setOpen(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- setOpen is a state setter
  }, [pickingProject])
  const startIn = useCallback((folder: string | undefined) => setSelected(current => (current.id ? current : { ...current, folder })), [])
  const shownProject = projectFor(selected.folder, newChatProjectList)
  const projectChip = pickingProject
    ? {
        label: shownProject?.title ?? (selected.folder ? baseName(selected.folder) : t('No project')),
        open: !!projectMenu.open,
        onPick: (chip: DOMRect) => projectMenu.setOpen(current => (current ? null : { x: chip.left, y: chip.top - 6, above: true }))
      }
    : undefined
  const projectItems: HeaderMenuItem[] = [
    { key: 'none', label: `${selected.folder ? '' : '✓ '}${t('No project')}`, onClick: () => startIn(undefined) },
    ...newChatProjects(newChatProjectList ?? []).map(project => ({
      key: project.id,
      label: `${shownProject?.id === project.id ? '✓ ' : ''}${project.title}`,
      title: project.path,
      onClick: () => startIn(project.path)
    })),
    { key: 'new', label: t('New Project…'), onClick: () => setNewProjectOpen(true) }
  ]
  // Once the chat is made (a Bot Chat too), the chip moves it to another folder (ChatFolder.tsx).
  const folderChip = useChatFolder({
    on: section === 'chats' && !pickingProject && !dockedChat && !!chat.storedId,
    connected,
    host: status.url ?? '',
    profile: chat.profile ?? selected.profile ?? undefined,
    cwd: chat.cwd,
    title: chat.title,
    setFolder,
    onMoved: () => setProjectsChanged(n => n + 1)
  })
  // Stars and read state: on this computer, per host. Hermes' own unread flag is cleared too.
  const markHost = status.url ?? ''
  // Done chats, kept by the plugin for every Conduit (state/chatDone): read again as the list changes.
  const doneProfiles = useMemo(() => [...new Set((list.rows ?? []).map(r => r.profile ?? 'default'))].sort(), [list.rows])
  const doneHttp = useCallback((method: 'GET' | 'POST', path: string, body?: unknown) => gateway.http(method, path, body), [])
  const chatDone = useChatDone(doneHttp, connected, doneProfiles, `${list.rows?.length ?? 0}\t${list.rows?.[0]?.activeAt ?? 0}`, markHost)
  const isRowDone = useCallback((row: ChatRow) => isDone(chatDone.marks, row), [chatDone.marks])
  // Muted chats, kept by the plugin, which skips their pushes on every device (state/chatMute).
  const muteHttp = useCallback((method: 'GET' | 'PUT', path: string, body?: unknown) => gateway.http(method, path, body), [])
  const muteFailed = useCallback((reason: string) => void tell(t('Couldn’t change this chat’s notifications: {reason}', { reason })), [])
  const chatMute = useChatMute(muteHttp, connected, doneProfiles, `${list.rows?.length ?? 0}\t${list.rows?.[0]?.activeAt ?? 0}`, markHost, muteFailed)
  // eslint-disable-next-line react-hooks/exhaustive-deps -- tick: a timed mute that ended reads again
  const rowMute = useCallback((row: ChatRow) => muteOf(chatMute.mutes, row), [chatMute.mutes, chatMute.tick])
  // A muted chat's finished turn doesn't notify here either, as the plugin
  // doesn't push it; approvals and questions still do, as on the phone.
  // The chat an event names, as a mute knows it: its stored id and profile from
  // an open chat, else from Needs you's row (a chat this window never opened),
  // else the id the event carries, whose profile no one knows: its mute is
  // looked for under every listed profile (muteOfTarget).
  const muteRowRef = useRef<(sessionId: string) => MuteTarget>(id => ({ id, title: '', pinned: false, profileUnknown: true }))
  muteRowRef.current = (sessionId: string) => {
    const ref = chats.current.get(sessionId)
    const waitingRows = waitingRowsRef.current
    const waitingRow = ref ? undefined : waitingRows.find(row => row.sessionIds.includes(sessionId))
    const id = ref?.storedId ?? (waitingRow ? chatIdsOf(sessionId, null, waitingRows)[0] : undefined) ?? sessionId
    const listed = (list.rows ?? []).find(r => r.id === id)
    if (listed) return listed
    const profile = ref?.profile ?? waitingRow?.profile
    return { id, title: '', pinned: false, profile, profileUnknown: !ref && !waitingRow && !profile }
  }
  const mutedRef = useRef<(sessionId: string) => boolean>(() => false)
  mutedRef.current = (sessionId: string) => !!muteOfTarget(chatMute.mutes, muteRowRef.current(sessionId))
  const chatMuteRef = useRef(chatMute.mutes)
  chatMuteRef.current = chatMute.mutes
  const turnMuteReadsRef = useRef(chatMute.turnReads)
  turnMuteReadsRef.current = chatMute.turnReads
  // A chat whose profile isn't known is asked of every profile: those the
  // list shows and every bot's, so one with no listed rows is asked too
  // (hermes-conduit #3143).
  const muteProfilesRef = useRef<string[]>([])
  muteProfilesRef.current = muteProfilesToAsk(doneProfiles, glowBots)
  const [marks, setMarks] = useState<ChatMarks>(() => loadMarks(markHost))
  const marksRef = useRef(marks)
  marksRef.current = marks
  useEffect(() => {
    const loaded = loadMarks(markHost)
    marksRef.current = loaded
    setMarks(loaded)
  }, [markHost])
  const storeMarks = useCallback(
    (next: ChatMarks) => {
      if (next === marksRef.current) return
      marksRef.current = next
      saveMarksSoon(markHost, next)
      setMarks(next)
    },
    [markHost]
  )
  const updateMarks = useCallback(
    (change: (current: ChatMarks) => ChatMarks) => {
      const next = change(marksRef.current)
      if (next !== marksRef.current) storeMarks(next)
      return next
    },
    [storeMarks]
  )
  const chatSyncHttp = useCallback((method: 'GET' | 'POST', path: string, body?: unknown) => gateway.http(method, path, body), [])
  useChatSync({
    host: markHost,
    connected,
    available: chatSyncServed,
    http: chatSyncHttp,
    rows: list.rows ?? [],
    selectedProfile: selected.profile,
    store: composerDrafts,
    marks,
    marksRef,
    applyMarks: storeMarks
  })
  const writeUnread = useCallback(
    (row: ChatRow, unread: boolean) =>
      mutateSession(gateway.http, row.id, row.profile, { unread }).then(
        () => true,
        () => false
      ),
    []
  )
  // A bot's background work (hidden rows) doesn't make its chat unread (state/hiddenRows).
  const hiddenRowsHttp = useCallback((method: 'POST', path: string, body?: unknown) => gateway.http(method, path, body), [])
  const rowReads = useHiddenRowReads(hiddenRowsHttp, connected, list.rows, marks, updateMarks, markHost)
  // The marks the dots are drawn from: a running turn's held back (below, once the live registry is read).
  const drawnMarks = useRef(marks)
  const drawsUnread = useCallback((row: ChatRow) => isRowUnread(drawnMarks.current, row), [])
  const openId = chat.storedId ?? selected.id
  const openRow = openId ? list.rows?.find(row => row.id === openId) : undefined
  // The open chat reads as read, unless it was marked unread while open (state/openChatRead).
  // Another host's chat docked over it hides it: nothing is open here until it goes.
  // Voice and auto-archived rows are only in `listedRows`: using `list.rows` here would
  // leave an open voice chat's seen time unadvanced, so its dot comes back (issue 527).
  const readRow = readRowFor(listedRows, list.rows, dockedChat ? null : openId)
  // A gateway DM's other writer, from the open chat's listed row (state/inboundDMAuthor), an
  // archived one's too: its inbound rows take their name, and that bot's face when the name is
  // one of this gateway's bots. No row, no label — missing evidence never misattributes one.
  const dmAuthor = dockedChat ? undefined : (readRow ?? (openId ? list.archived.find(row => row.id === openId) : undefined))?.inboundDMAuthor
  const dmBot = dmAuthor ? dmAuthorBot(dmAuthor, glowBots) : undefined
  const dmFace = useReplyFace(dmBot)
  const inboundAuthor = dmAuthor ? { name: dmBot?.title || dmAuthor, face: dmFace } : undefined
  const toggleRead = useOpenChatRead(dockedChat ? null : openId, readRow, marks, updateMarks, writeUnread, connected, drawsUnread)
  const connectionActions = useMemo(
    () => ({ respond: respondConnection, reissue: reissueConnection, wake: wakeConnection }),
    [respondConnection, reissueConnection, wakeConnection]
  )
  /** Bumped when a tapped takeover makes the chat Conduit's: the composer sends what's in it. */
  const [sendNow, setSendNow] = useState(0)
  const commands = useCommands(selected.profile ?? chatProfile ?? undefined, connected, chatOpening)
  const onSend = useCallback(
    async (text: string, attachments: StagedAttachment[] = [], options: { takeOver?: boolean; spoken?: boolean } & SendExtras = {}) => {
      let created: string | null | false
      // The draft the send started in: if another chat opens before the RPC returns, its id lands there instead.
      const startedDraft = selected.draft
      // A bot's one chat never resets: /new compacts it, and a compaction carries no attachments.
      const botChat = selected.botChat === true || !!openBotChat
      if (botChatResetRefused(botChat, attachments, text)) {
        notice(t('This agent chat never resets. Remove the attachments to compact it instead.'), 'error')
        return SEND_REFUSED
      }
      // Sending here reads the chat: its finished-turn notifications can go.
      closeCompletionNotificationsForSessions(
        chatReadIds([selected.id, chat.storedId, chat.liveId]),
        notificationScope(statusUrlRef.current, selected.profile)
      )
      if (looksLikeSlashCommand(text) && !attachments.length) {
        const outcome = await command(text, commands, { botChat, mentionNote: words => withMentionNote(words, roster.bots, selected.profile ?? 'default') })
        if (outcome.kind === 'unsent') return false
        if (outcome.kind === 'new') {
          const left = chat.liveId
          newChat()
          noteReplacedChat(draftCount.current, left)
          return
        }
        if (outcome.kind === 'model') setModelOpen(true)
        if (outcome.kind === 'restart') {
          askRestart(status.url ?? '')
          return true
        }
        if (outcome.kind === 'prefill') setQuote(prefillRequest(withoutMentionNote(outcome.text), botTitle))
        created = outcome.created
      } else {
        created = await send(withMentionNote(text, roster.bots, selected.profile ?? 'default'), attachments, undefined, options)
        if (created === false) return false
        // The message answers the questions Hermes stopped waiting for here.
        clearExpired(chat.liveId)
      }
      if (created) {
        setCallTarget(current => (current && !current.id && current.draft === startedDraft ? { ...current, id: created } : current))
        setSelected(s => claimSentSelectionKeepingDraft(s, startedDraft, created, claimedDrafts.current))
        // The New Chat's draft, and the sends still out from it, belong to the chat Hermes just named (desktop#1130).
        setDraftClaim({ id: created })
        void list.refresh()
      }
      // Hand the created id back to a call: it must not claim a chat that opened meanwhile.
      return created || true
    },
    [send, command, notice, commands, newChat, list, botTitle, roster.bots, selected.id, selected.profile, selected.botChat, selected.draft, openBotChat, chat.liveId, chat.storedId]
  )
  sendRef.current = onSend
  // A card's send and tap buttons (hermes-conduit issue 1946): from this chat, while Hermes is free and the composer empty.
  const cardTaps = useCardTapCapabilities(connected, status.url)
  const cardSend = useCallback(async (text: string) => !sendDidNotGo(await onSend(text)), [onSend])
  const cardChat = useCardChat(
    reviewChatIds.length
      ? { host: status.url ?? '', profile: selected.profile ?? 'default', sessionIds: [...new Set(reviewChatIds)], canSend: connected && !running && !drafting, ...cardTaps, send: cardSend }
      : null
  )
  // The bots a chat can tag, in their order: every shown bot but the chat's own.
  const mentionBots = useMemo(() => mentionCandidates(orderedRoster, '', selected.profile ?? 'default'), [orderedRoster, selected.profile])

  // A Bot Chat goes by its bot's name: Hermes titles every one "Agent Chat".
  // Its bot's own name, also for one picked before the bots were read, whose row knew only Hermes' title.
  const title = workItem
    ? shownTitle(workItem)
    : selected.botChat && selected.title
      ? (roster.bots?.find(b => sameBotProfile(b.name, selected.profile))?.title ?? selected.title)
      : openBotChat
        ? openBotChat.title
        : cleanTitle(chat.title || selected.title || '') || (selected.id ? '' : t('New chat'))

  // A dashboard's own window keeps its Hermes' name.
  const windowChatTitle = section === 'chats' ? (dockedChat ? cleanTitle(dockedChat.title ?? '') : title) : ''
  useEffect(() => {
    if (DASHBOARD_WINDOW) return
    document.title = mainWindowTitle(windowChatTitle)
    // Locked, signed out or on a setup screen, no chat is open to name.
    return () => {
      document.title = mainWindowTitle('')
    }
  }, [windowChatTitle])

  // The open chat's own menu (issue 448): its row's steps, where the Chats list has its row.
  const menuItemsFor = (row: ChatRow, more?: { skip?: Array<keyof ChatMenuSteps>; excludingProject?: string; folder?: string }) => {
    // A pinned chat put in a category leaves Pinned, as the list does it (issue 1238). A made row (`skip` has pin) doesn't
    // know its pin, so the filing reads Hermes' before unpinning.
    const filing = filingUnpin(
      row,
      !more?.skip?.includes('pin'),
      () => readPinned(gateway.http, row.id, row.profile),
      async () => {
        const ok = await chatAction(row, { pinned: false })
        if (ok) dropFromSavedOrder(markHost, row, prefsHttp)
        return ok
      }
    )
    const steps: ChatMenuSteps = {
      openBeside: besideFits && row.id !== selected.id && row.id !== beside?.id && sameBotProfile(row.profile, selected.profile) ? () => openBeside(row) : undefined,
      openInTab: chatWindowIds.includes(row.id) ? undefined : () => openRowInTab(row),
      openInWindow: { shown: chatWindowIds.includes(row.id), open: () => void popOut({ id: row.id, profile: row.profile, title: row.title, botChat: row.botChat }) },
      // An unpinned or archived chat leaves the saved pinned order, as from its row's menu (desktop#503).
      archive: connected
        ? () =>
            void changeArchived(row, true).then(archived => {
              if (archived && row.pinned) dropFromSavedOrder(markHost, row, prefsHttp)
            })
        : undefined,
      pin: () => {
        // As with Archive: only drop the saved place once Hermes has accepted the unpin.
        void chatAction(row, { pinned: !row.pinned }).then(ok => {
          if (ok && row.pinned) dropFromSavedOrder(markHost, row, prefsHttp)
        })
      },
      star: { on: isStarred(marks, row), toggle: () => updateMarks(current => toggleStar(current, row)) },
      done: chatDone.available ? { on: isRowDone(row), toggle: () => chatDone.toggle(row) } : undefined,
      mute: chatMute.available ? { now: rowMute(row), set: seconds => chatMute.setMute(row, seconds) } : undefined,
      rename: async () => {
        const name = (await askText(t('Rename'), row.title))?.trim()
        if (name && name !== row.title) void chatAction(row, { title: name })
      },
      move: {
        // As the phone's excludingProjectID: a chat isn't offered the project it is in.
        targets: async () => (await moveTargets(row)).filter(target => target.id !== more?.excludingProject),
        to: target => moveToProject(row, target),
        folder: more?.folder
      },
      category: categoryStep(chatCategories, filing.row, () => askText(t('New Category'), '', { confirm: t('Create'), maxLength: 40 }), () => setManagingChatCategories(true), filing.unpin),
      read: { unread: isRowUnread(drawnMarks.current, row), toggle: () => toggleRead(row) },
      copy: copyToClipboard,
      exportChat: connected ? () => void exportChat(row.id, row.profile, row.title, tell) : undefined,
      remove: async () => {
        if (await ask(`${t('Delete conversation?')}\n\n${t('This permanently deletes the conversation and cannot be undone.')}`, { confirm: t('Delete'), destructive: true }))
          void chatAction(row, null)
      }
    }
    for (const key of more?.skip ?? []) delete steps[key]
    return chatMenuItems(row, steps)
  }
  // A chat in the Projects view (issue 1172): the menu its row has in the chat list, built from that row when the list
  // holds it, else from what the project lists (a Pin or Archive line only where the project's data says which it is).
  const projectChatMenu = (item: ProjectChat, projectId: string) => {
    const { row, skip } = projectChatRow(item, listedRows, chatProfile, list.rows)
    return menuItemsFor(row, { excludingProject: projectId, skip })
  }

  /**
   * ⋯'s Branch on a reply, as the phone's: a new chat with the turns through
   * it, titled "Branch of …", made in this chat's profile and opened. The
   * authority branches its own rows (through the reply's row); `hermes
   * dashboard` makes a chat from a copy of them.
   */
  const branching = useRef(false)
  const branchFrom = useCallback(
    async (key: string) => {
      const parent = chat.liveId
      if (!parent || branching.current) return
      const plan = branchPlan(transcriptStore.get().items, key)
      if (!plan) return notice(t('There is no message history to branch from.'), 'error')
      const profile = selected.profile
      const scoped = profile && profile !== 'default' ? { profile } : {}
      const branchTitle = t('Branch of {title}', { title: title || t('New chat') })
      branching.current = true
      try {
        let id: string
        if (status.sessionAuthority) {
          // Without the reply's row the branch would keep what came after it too.
          if (!plan.rowId && !plan.newest) throw new Error(t('Open the chat again to branch from this reply.'))
          const result = await authorityMutation<{ branched_session_id?: string }>(gateway.rpc, gateway.http, parent, profile, 'branch', {
            title: branchTitle,
            ...(plan.rowId ? { through_message_id: plan.rowId } : {})
          })
          if (!result?.branched_session_id) throw new Error(t('The chat didn’t open. Try again.'))
          id = result.branched_session_id
        } else {
          // The parent's folder is the branch's own choice, as a new chat's is (desktop#1350).
          const made = await sessionCreate((method, params) => gateway.rpc<{ session_id?: string; stored_session_id?: string | null }>(method, params), {
            cols: 96,
            source: 'desktop',
            // The stored chat: Hermes keeps the branch under it, and a runtime id names no stored row.
            parent_session_id: chat.storedId ?? selected.id ?? parent,
            title: branchTitle,
            messages: plan.messages,
            ...scoped,
            ...(chat.cwd ? { cwd: chat.cwd, cwd_explicit: true } : {})
          })
          if (!made?.session_id) throw new Error(t('The chat didn’t open. Try again.'))
          await gateway.rpc('session.title', { session_id: made.session_id, title: branchTitle, ...scoped }).catch(() => undefined)
          // Hermes resumes a chat by its stored id, never the runtime one.
          id = made.stored_session_id || made.session_id
        }
        setSelected({ id, profile, title: branchTitle })
        void list.refresh()
      } catch (e) {
        notice(t('Could not branch conversation: {error}', { error: e instanceof Error ? e.message : String(e) }), 'error')
      } finally {
        branching.current = false
      }
    },
    [chat.liveId, chat.storedId, chat.cwd, transcriptStore, selected.id, selected.profile, title, status.sessionAuthority, notice, list]
  )
  // Pinned replies in the open chat: ⋯'s Pin reply, the bar, and the list from the bar or the Chats list.
  const pinChat = chat.storedId ?? selected.id
  const chatPins = useMemo(() => pinsOfChat(readablePins, selectedProfile, pinChat), [readablePins, selectedProfile, pinChat])
  const revealPin = pinReveal && pinReveal.expires > Date.now() && pinReveal.pin.chat === pinChat ? pinReveal.pin : null
  const clearPinReveal = useCallback(() => setPinReveal(null), [])
  const refreshPins = useCallback(
    (next: PinnedReply[]) => {
      const byId = new Map(next.map(p => [p.id, p]))
      updatePins(current => current.map(p => byId.get(p.id) ?? p))
    },
    [updatePins]
  )
  const pinControls: PinControls | undefined =
    pinChat && !workItem
      ? {
          list: chatPins,
          pin: (item, passage) =>
            updatePins(current => [...current, newPin({ kind: 'assistant', ...item }, pinChat, selectedProfile, title || t('Chat'), Date.now(), passage)]),
          unpin: pin => updatePins(current => current.filter(p => p.id !== pin.id)),
          label: pin => setPinSheet({ scope: 'chat', editing: pin.id }),
          showAll: () => setPinSheet({ scope: 'chat' }),
          refresh: refreshPins,
          reveal: revealPin,
          onRevealed: clearPinReveal
        }
      : undefined
  const pinChatTitle = (pin: PinnedReply) =>
    cleanTitle(list.rows?.find(r => r.id === pin.chat && sameBotProfile(r.profile, pin.profile))?.title ?? '') ||
    pin.chatTitle ||
    t('Chat')
  const openPin = (pin: PinnedReply) => {
    setPinSheet(null)
    setPinReveal({ pin, expires: Date.now() + 20_000 })
    if (pin.chat !== pinChat || !sameBotProfile(pin.profile, selected.profile))
      setSelected({ id: pin.chat, profile: pin.profile === 'default' ? undefined : pin.profile, title: pinChatTitle(pin) })
    setSection('chats')
  }

  // Picking a bot on the strip opens its newest listed chat, or a new chat when it has none, so the open chat
  // matches the list. Never its Bot Chat, which the list leaves out: that's the bots sidebar's, and opening it
  // here took Chats over to Bots. Chats stays Chats, as the phone's chip only switches the profile the list shows.
  const chooseProfile = useCallback(
    (next: string | null) => {
      // Any change of profile closes the chat kept beside; chat windows stay, each a chat of its own bot (Eric, 2026-11-21).
      setChatProfile(next)
      if (next) setBeside(current => (current && !sameBotProfile(current.profile, next) ? null : current))
      if (!next) return
      const same = (name: string | undefined) => sameBotProfile(name, next)
      if (same(selected.profile) && !selected.botChat) return
      // A chat with a window of its own stays there: shown here, its window would close.
      const newest = (listedRows ?? [])
        .filter(row => same(row.profile) && !chatWindowIds.includes(row.id))
        .sort((a, b) => (b.activeAt ?? 0) - (a.activeAt ?? 0))[0]
      setBotsSide(false)
      setSelected(newest ? { id: newest.id, profile: newest.profile, title: newest.title } : { id: null, profile: next, draft: ++draftCount.current })
    },
    [selected.profile, selected.botChat, listedRows, chatWindowIds, sameBotProfile]
  )
  // A bot row's menu: Pin, Duplicate, Hide, Show and Delete, on the bot's own host (`host`: another combined
  // dashboard's, through its kept connection; this dashboard's when absent). Answers what went wrong, if anything.
  const botAction = useCallback(
    async (kind: BotAction, bot: Bot, host?: string): Promise<string | null> => {
      const far = !!host && host !== status.url
      const rpc = far
        ? keptGateway(host!).rpc
        : (method: string, params?: Record<string, unknown>) => gateway.rpc(method, params)
      try {
        if (kind === 'pin' || kind === 'unpin') {
          if (!(await writeMeta(rpc, bot, { pinned: kind === 'pin' ? true : undefined }))) return t('Couldn’t save that change. Try again.')
        } else if (kind === 'hide' || kind === 'show') {
          if (!(await writeMeta(rpc, bot, { hidden: kind === 'hide' ? true : undefined }))) return t('Couldn’t save that change. Try again.')
        } else if (kind === 'duplicate') {
          // The names taken on the bot's own host, read fresh there so a copy made a minute ago isn't taken twice.
          const taken = far
            ? await rpc('profiles.list', {}).then(body => {
                const list = rosterFromProfiles(body)
                return [...list.bots, ...list.hidden].map(b => b.name)
              })
            : [...(roster.bots ?? []), ...roster.hidden].map(b => b.name)
          const copy = await duplicateBot(rpc, bot, taken)
          if (!copy.lookSaved) return t('The agent was created, but its picture or look was not saved. Edit the agent to try again.')
        } else if (kind === 'delete') {
          if (!canDelete(bot)) return null
          if (
            !(await ask(
              `${t('Delete {name}?', { name: bot.title })}\n\n${t("This permanently removes the agent's profile, chats, memory and skills from the gateway.")}`,
              { confirm: t('Delete'), destructive: true }
            ))
          )
            return null
          if (far) {
            await keptGateway(host!).http('DELETE', `/api/profiles/${encodeURIComponent(bot.name)}`, undefined, 30000)
            forgetBotAvatar(host!, bot.name)
            // Its own background and stored picture on that host go with it too (desktop#1265).
            void forgetBotBackground(host!, bot.name, { deleted: true })
          } else {
            await gateway.http('DELETE', `/api/profiles/${encodeURIComponent(bot.name)}`, undefined, 30000)
            forgetAvatars()
            // Its own window background and stored picture go with it (desktop#1265).
            const home = await window.conduit.status().then(s => s.url, () => null)
            if (home) void forgetBotBackground(home, bot.name, { deleted: true })
          }
        }
        return null
      } catch (e) {
        return t('Couldn’t save that change: {error}', { error: e instanceof Error ? e.message : String(e) })
      } finally {
        if (far) window.dispatchEvent(new Event(KEPT_BOTS_CHANGED))
        else void roster.refresh()
      }
    },
    [roster, status.url]
  )
  /**
   * Files bots under a category (null: out of theirs), each on its own Hermes: this host's over the gateway,
   * another combined dashboard's through its kept connection. One write at a time, so each reads the last.
   */
  const fileBots = useCallback(
    async (tiles: MixedTile[], name: string | null): Promise<string | null> => {
      const own = [...(roster.bots ?? []), ...roster.hidden]
      let problem: string | null = null
      let far = false
      // A rename's later bots on a host take the id its first one got (Hermes Desktop draws one section).
      const file = categoryFiler()
      for (const tile of tiles) {
        const rpc = tile.own
          ? (method: string, params?: Record<string, unknown>) => gateway.rpc(method, params)
          : async (method: string, params?: Record<string, unknown>) => {
              const outcome = await window.conduit.keptRpc(tile.host, method, params)
              if (!outcome.ok) throw new Error(outcome.error)
              return outcome.result
            }
        const among = tile.own ? own : [...otherBots.filter(o => o.host === tile.host), ...keptHiddenBots(tile.host)].map(o => o.bot)
        const category = name ? file(tile.own ? '' : tile.host, name, among, tile.bot.category) : null
        try {
          if (!(await writeMeta(rpc, tile.bot, categoryPatch(category)))) problem ??= t('Couldn’t save that change. Try again.')
        } catch (e) {
          problem ??= t('Couldn’t save that change: {error}', { error: e instanceof Error ? e.message : String(e) })
        }
        if (!tile.own) far = true
      }
      void roster.refresh()
      if (far) window.dispatchEvent(new Event(KEPT_BOTS_CHANGED))
      return problem
    },
    [roster, otherBots]
  )
  // Asks waiting for their chat to open, one per chat: a bot's introduce and a room chat's Wrap Up no longer
  // take each other's place (#621).
  const pendingAsks = useRef<PendingAsk[]>([])
  const askWhenOpen = useCallback((ask: PendingAsk) => {
    pendingAsks.current = [...pendingAsks.current.filter(a => !sameAsk(a, ask.storedId, ask.profile)), ask]
  }, [])
  const dropAsk = (ask: PendingAsk) => {
    pendingAsks.current = pendingAsks.current.filter(a => a !== ask)
  }
  const askBot = useCallback(
    (bot: Bot, text: string) => {
      askWhenOpen({ text, storedId: bot.botChatId ?? null, profile: bot.name })
      openBot(bot)
    },
    [openBot, askWhenOpen]
  )
  useEffect(() => {
    // The profile as rows name it: the default one may be left out or spelled in another case (#621).
    const ask = pendingAsks.current.find(a => sameAsk(a, selected.id, selected.profile))
    if (!ask) return
    if (ask.storedId) {
      // A Bot Chat waits until it has resumed (this render may still hold the chat open before it).
      if (loading) {
        ask.resumed = true
        return
      }
      if (error && ask.resumed) {
        dropAsk(ask)
        return
      }
      if (!chat.liveId || (chat.storedId !== ask.storedId && !ask.resumed)) return
    }
    dropAsk(ask)
    void onSend(ask.text)
  }, [selected, loading, error, chat.liveId, chat.storedId, onSend])
  const groupRooms = useRooms(connected, status.url ?? '')
  // The group chats in the person's order (synced as groups.order), a room it doesn't name first.
  const orderedRooms = useMemo(() => (groupRooms.rooms ? arrange(groupRooms.rooms, roomOrder.order, r => r.roomId, 'rooms') : groupRooms.rooms), [groupRooms.rooms, roomOrder.order])
  const roomInvites = useRoomInvites(connected, status.url ?? '')
  // Share with a guest from a bot's menu: the bot it was opened from comes first; `host`: another combined dashboard's.
  const [guestShare, setGuestShare] = useState<(OwnBot & { host: string; client: OwnerClient; openedOn: string }) | null>(null)
  const [openInvite, setOpenInvite] = useState<string | null>(null)
  const shownInvite = openInvite ? roomInvites.invites.find(i => i.id === openInvite) : undefined
  const roomCopies = useRoomCopies(connected, status.url ?? '', roomInvites.capabilities)
  const roomDrafts = useRoomDrafts(connected, status.url ?? '', roomInvites.capabilities)
  const [newGroupOpen, setNewGroupOpen] = useState(false)
  const [openDraft, setOpenDraft] = useState<string | null>(null)
  const shownDraft = openDraft ? roomDrafts.drafts.find(d => d.id === openDraft) : undefined
  const refreshDraft = useCallback(
    async (started: boolean) => {
      await roomDrafts.refresh()
      if (started) await groupRooms.refresh()
    },
    [roomDrafts.refresh, groupRooms.refresh]
  )
  const [openRoom, setOpenRoom] = useState<Room | null>(null)
  /** Another combined dashboard's profile the Chats list shows, picked by its face in the column. */
  const [otherProfile, setOtherProfile] = useState<{ host: string; name: string } | null>(null)
  /** Another combined dashboard's group chat, open in place in the room pane (a frame on its kept connection). */
  const [dockedRoom, setDockedRoom] = useState<(DockedRoomRequest & { roomId: string }) | null>(null)
  const dockedRoomRef = useRef(dockedRoom)
  dockedRoomRef.current = dockedRoom
  /** The open room when someone else hosts it: read from this Hermes' copy, by its Link and room. */
  const [openCopy, setOpenCopy] = useState<string | null>(null)
  // The bots list's unread dots (state/botsUnread, hermes-conduit issue 4349): a Bot Chat read up to
  // its activity while it's on screen, here or docked from another dashboard, a room up to the newest
  // event its log shows, and each room first listed read up to what it holds.
  const [botsSeen, updateBotsSeen] = useBotsSeen()
  const seenHost = status.url ?? ''
  const shownBot = useShownBot(roster.bots, selected, seenHost)
  const openBotChatSeen = section === 'chats' && !dockedChat ? shownBot : undefined
  const dockedBotSeen =
    section === 'chats' && dockedChat?.botChat ? otherBots.find(o => o.host === dockedChat.host && sameProfileAs(o.bot.name, dockedChat.profile)) : undefined
  useEffect(() => {
    if (openBotChatSeen) updateBotsSeen(current => seeBot(current, seenHost, openBotChatSeen.name, openBotChatSeen.lastActive))
  }, [openBotChatSeen?.name, openBotChatSeen?.lastActive, seenHost, updateBotsSeen])
  // Read up to now as its replies land and when it's left, as a chat window's is: the roster's activity time comes
  // from a debounced read that can land after a switch away.
  const openBotChatItems = useTranscriptValue(transcriptStore, state => state.items.length)
  useSeesBotChat(openBotChatSeen && seenHost ? seenHost : undefined, openBotChatSeen?.name, !!shownSession, [openBotChatItems, running])
  useEffect(() => {
    if (dockedBotSeen) updateBotsSeen(current => seeBot(current, dockedBotSeen.host, dockedBotSeen.bot.name, dockedBotSeen.bot.lastActive))
  }, [dockedBotSeen?.host, dockedBotSeen?.bot.name, dockedBotSeen?.bot.lastActive, updateBotsSeen])
  // A Bot Chat in a window of its own is open too: read as its activity moves, and no dot meanwhile.
  // Another dashboard's too, by its host. Matched by key, as the list's tiles are copies of the roster's bots.
  const windowedBots = useMemo(() => {
    const windowed = (bot: Bot) => !!bot.botChatId && chatWindowIds.includes(bot.botChatId)
    return [
      ...(roster.bots ?? []).filter(windowed).map(bot => ({ host: seenHost, bot })),
      ...otherBots.filter(other => windowed(other.bot)).map(other => ({ host: other.host, bot: other.bot }))
    ]
  }, [roster.bots, otherBots, chatWindowIds, seenHost])
  const windowedBot = (bot: Bot) => !!bot.botChatId && chatWindowIds.includes(bot.botChatId)
  const windowedKeys = useMemo(() => new Set(windowedBots.map(w => botSeenKey(w.host, w.bot.name))), [windowedBots])
  const windowedSeenKey = windowedBots.map(w => `${w.host}\t${w.bot.name}\t${w.bot.lastActive ?? 0}`).join('\n')
  useEffect(() => {
    if (windowedBots.length)
      updateBotsSeen(current => windowedBots.reduce((seen, w) => seeBot(seen, w.host, w.bot.name, w.bot.lastActive), current))
    // windowedSeenKey: only when a windowed Bot Chat's activity moves.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [windowedSeenKey, updateBotsSeen])
  useEffect(() => {
    if (seenHost && groupRooms.rooms) updateBotsSeen(current => seedRooms(current, seenHost, groupRooms.rooms ?? []))
  }, [groupRooms.rooms, seenHost, updateBotsSeen])
  const openRoomSeen = section === 'room' ? openRoom : null
  const openRoomListedSeq = openRoomSeen ? groupRooms.rooms?.find(r => r.roomId === openRoomSeen.roomId)?.latestSeq : undefined
  useEffect(() => {
    if (openRoomSeen) updateBotsSeen(current => seeRoom(current, seenHost, openRoomSeen.roomId, openRoomListedSeq ?? openRoomSeen.latestSeq))
  }, [openRoomSeen?.roomId, openRoomListedSeq, seenHost, updateBotsSeen])
  const openRoomSeenId = openRoomSeen?.roomId
  const seeOpenRoomLog = useCallback(
    (seq: number) => {
      if (openRoomSeenId) updateBotsSeen(current => seeRoom(current, seenHost, openRoomSeenId, seq))
    },
    [openRoomSeenId, seenHost, updateBotsSeen]
  )
  // What's read here is read on the user's other devices, and theirs here (state/botsReadSync, hermes-conduit issue
  // 5584), on this dashboard and the combined ones whose bots the list holds.
  const openRoomSeenSeq = openRoomSeenId && seenHost ? botsSeen.rooms[roomSeenKey(seenHost, openRoomSeenId)] : undefined
  const roomReadOnceWatched = useReadOnceWatched(!!openRoomSeenId)
  useEffect(() => {
    if (openRoomSeenId && openRoomSeenSeq !== undefined) roomReadOnceWatched(() => noteRoomRead(seenHost, openRoomSeenId, openRoomSeenSeq))
  }, [openRoomSeenId, openRoomSeenSeq, seenHost, roomReadOnceWatched])
  const botsReadServed = usePluginServed(connected, status.url, keptHosts, BOTS_READ_CAPABILITY)
  useBotsReadSync(
    [...(connected && seenHost && botsReadServed.own ? [seenHost] : []), ...botsReadServed.far],
    host => (host === seenHost ? shownHostHttp(host) : keptGateway(host).http),
    updateBotsSeen
  )
  const botFaceUnread = useCallback(
    (tile: MixedTile) => {
      const host = tile.own ? seenHost : tile.host
      return isBotUnread(botsSeen, host, tile.bot, windowedKeys.has(botSeenKey(host, tile.bot.name)))
    },
    [botsSeen, seenHost, windowedKeys]
  )
  // Another dashboard's rooms wear none: they open docked, where nothing marks them seen (the map's Bots Home gap).
  const roomFaceUnread = useCallback(
    (room: Room, host?: string) => (!host || host === seenHost) && isRoomUnread(botsSeen, seenHost, room),
    [botsSeen, seenHost]
  )
  /** What wears a dot in the bots list, for the app icon's number: each Bot Chat by its id, so one that also waits counts once. */
  const botsUnreadIds = useMemo(() => {
    const ids: string[] = []
    for (const bot of roster.bots ?? []) {
      if (bot !== openBotChatSeen && !windowedKeys.has(botSeenKey(seenHost, bot.name)) && isBotUnread(botsSeen, seenHost, bot)) ids.push(bot.botChatId ?? `bot:${seenHost}\t${bot.name}`)
    }
    for (const other of otherBots) {
      if (other !== dockedBotSeen && !windowedKeys.has(botSeenKey(other.host, other.bot.name)) && isBotUnread(botsSeen, other.host, other.bot)) ids.push(other.bot.botChatId ?? `bot:${other.host}\t${other.bot.name}`)
    }
    for (const room of groupRooms.rooms ?? []) {
      if (room.roomId !== openRoomSeen?.roomId && isRoomUnread(botsSeen, seenHost, room)) ids.push(`room:${room.roomId}`)
    }
    return ids
  }, [roster.bots, otherBots, groupRooms.rooms, botsSeen, seenHost, openBotChatSeen, dockedBotSeen, openRoomSeen?.roomId, windowedKeys])
  const shownCopy = openCopy ? roomCopies.copies.find(c => c.id === openCopy) : undefined
  const shownCopyRoom = useMemo(() => (shownCopy ? copyRoom(shownCopy) : null), [shownCopy])
  const shownCopyApprovals = useMemo(
    () => (shownCopy ? copyApprovals(roomCopies.approvals, shownCopy, roomCopies.copies) : []),
    [shownCopy, roomCopies.approvals, roomCopies.copies]
  )
  const copiesWaiting = useMemo(
    () => new Set(roomCopies.copies.filter(c => copyApprovals(roomCopies.approvals, c, roomCopies.copies).length).map(c => c.id)),
    [roomCopies.approvals, roomCopies.copies]
  )
  /** The room whose settings a click on its row's Group Settings asked for: RoomView opens them once it can, then this clears. */
  const [roomSettingsFor, setRoomSettingsFor] = useState<string | null>(null)
  const showRoom = useCallback((room: Room) => {
    setRoomSettingsFor(current => (current === room.roomId ? current : null))
    setOpenRoom(room)
    setOpenCopy(null)
    setSection('room')
  }, [])
  // A request no room took up (settings it can't show, a room closed first) must not open them on a later visit.
  useEffect(() => {
    if (section !== 'room') setRoomSettingsFor(null)
  }, [section])
  /** A draft that started: its card closes and its room opens. */
  const openDraftRoom = useCallback(
    (room: Room) => {
      setOpenDraft(null)
      showRoom(room)
    },
    [showRoom]
  )
  // Every bot answering in some chat, the open one's at once (Eric, 2026-11-26: not only the chat open).
  const answeringNames = useMemo(() => botNames.slice(0, 24), [botNames])
  // ...with the step each is on there, from the plugin (the open chat's own comes live below).
  // Pets popped out on the desktop show their bots' work, lines and replies while the window is hidden too.
  const petsOut = usePetStore($petsOut)
  const petsShown = usePetStore($petsShown)
  const petsRoam = usePetStore($petsRoam)
  const petsSayReplies = usePetStore($petReplies)
  const petsOutHere = petsShown && petsOut.length > 0
  // Their bots' work and replies, read from their own registries (only the bots on the dashboard on screen: the pets out are kept per computer).
  const { replies: petReplies, working: petsWorking } = usePetReplies(
    gateway.rpc,
    gateway.http,
    petsOutOn(petsOut, roster.bots),
    petsShown && connected,
    petsSayReplies,
    status.url ?? ''
  )
  const answering = useAnsweringBots(connected, answeringNames, turnsDone, stepTitle, { hiddenToo: petsOutHere })
  const runningProfiles = useMemo(() => {
    const names = new Set<string>(answering.keys())
    if (running && selected.profile) names.add(selected.profile)
    return names
  }, [answering, running, selected.profile])

  // Needs you: the requests this window holds, and every bot's waiting list
  // (including bots whose chats are all archived — same as iOS strip profiles).
  const requests = useRequests()
  const profiles = useMemo(() => [...new Set((list.rows ?? []).map(r => r.profile ?? ''))].sort(), [list.rows])
  // The waiting lists alone are read for every bot: the live registry and the rings below stay with the listed
  // chats' profiles, whose first eight the registry reads.
  const waitingProfiles = useMemo(
    () => waitingProfileNames(list.rows ?? [], roster.bots ?? [], roster.hidden ?? []),
    [list.rows, roster.bots, roster.hidden]
  )
  const waiting = useWaiting(connected, waitingProfiles)
  const waitingRows = useMemo(() => unmatchedWaiting(waiting.rows, requests), [waiting.rows, requests])
  // The open chat's questions that wait past their turn, drawn over its transcript.
  const askedHere = useMemo(
    () => askedInChat(waiting.rows, selected.profile, [chat.storedId, selected.id, chat.liveId]),
    [waiting.rows, selected.profile, selected.id, chat.storedId, chat.liveId]
  )
  // ...and their waits, badged, each opening through a switch.
  const keptWaiting = useKeptWaiting(keptHosts)
  const otherWaiting = useMemo(() => otherHostsWaiting(keptWaiting, waiting.rows), [keptWaiting, waiting.rows])
  // ...by chat, as the Chats list keys another host's rows, so a folded heading counts their waits.
  const otherWaitingKeys = useMemo(() => {
    const keys = new Set<string>()
    for (const row of keptWaiting) for (const id of row.sessionIds) keys.add(`${row.host}\n${id}`)
    return keys
  }, [keptWaiting])
  // Each bot's "needs you" is its Needs you rows (its chats', workstreams' and questions'), so the pill and the list agree
  // (Eric, 2026-12-04); a bot with no work read still shows its chats' waits.
  const botWork = useMemo(() => {
    const out = new Map<string, BotWork>()
    for (const name of botNames) {
      const work = workByBot.get(name)
      const needsYou = profileWaits(waiting.rows, name, work?.needsYou ?? 0)
      if (work || needsYou) out.set(name, { working: work?.working ?? 0, waiting: work?.waiting, capacity: work?.capacity, doing: work?.doing, needsYou, chats: work?.chats, sessions: work?.sessions })
    }
    return out
  }, [botNames, workByBot, waiting.rows])
  const otherBotWork = useMemo(() => {
    const out = new Map(otherWork)
    for (const { host, bot } of otherBots) {
      const key = keptWorkKey(host, bot.name)
      const work = otherWork.get(key)
      const needsYou = profileWaits(keptWaiting.filter(row => row.host === host), bot.name, work?.needsYou ?? 0)
      if (work || needsYou) out.set(key, { working: work?.working ?? 0, waiting: work?.waiting, capacity: work?.capacity, doing: work?.doing, needsYou, chats: work?.chats, sessions: work?.sessions })
    }
    return out
  }, [otherBots, otherWork, keptWaiting])
  // Every bot's workstreams, for the Chats search: by name, and by what was said in them (workSide.ts).
  const workBots = useMemo<WorkBot[]>(
    () => {
      const found = (work: BotWork | undefined) => ({ chats: work?.chats ?? [], sessions: work?.sessions })
      return [
        ...(roster.bots ?? []).map(bot => ({ profile: bot.name, botName: bot.title, ...found(workByBot.get(bot.name)) })),
        ...otherBots.map(({ host, bot }) => ({ host, profile: bot.name, botName: bot.title, ...found(otherWork.get(keptWorkKey(host, bot.name))) }))
      ]
    },
    [roster.bots, workByBot, otherBots, otherWork]
  )
  const savedHosts = status.hosts
  const badgeFor = useCallback((url: string) => hostBadge(savedHosts ?? [], url, hostName), [savedHosts])
  // ...and their chats, in All.
  const keptChats = useKeptChats(keptHosts, onChats)
  const otherChats = useMemo(() => otherHostsChats(keptChats, list.rows ?? null), [keptChats, list.rows])
  // The list leaves out their bots' workstreams, as this dashboard's (voicedRows); a wait, a pin or a ring still finds one here.
  const listedOtherChats = useListedOthers(otherChats, otherWork)
  // Chat categories across the combined dashboards whose chats All lists: theirs file under the same headings, each on
  // its own host (issue 3899).
  const otherCategoryHosts = useMemo(() => (!chatProfile && !otherProfile ? [...new Set(listedOtherChats.map(r => r.host))] : []), [chatProfile, otherProfile, listedOtherChats])
  const listedCategories = useListedChatCategories(chatCategories, otherCategoryHosts, otherCategoriesHttp)
  // ...mixed with this host's in one order the person arranges, kept on this computer.
  const combinedCount = savedHosts ? savedHosts.filter(h => h.combined).length : null
  const mixedBotOrder = useMixedBotOrder(combinedCount === null ? null : combinedCount > 1)
  const savedHostUrls = useMemo(() => (savedHosts ?? []).map(h => h.url), [savedHosts])
  // The chat list's column, in Bots Home's order: in a combined group every dashboard's profiles, in the group's.
  const profileTiles = useMemo<MixedTile[] | undefined>(
    () =>
      !orderedRoster
        ? undefined
        : otherBots.length && status.url
          ? mixedTiles(status.url, orderedRoster, otherBots, savedHostUrls, mixedBotOrder.order)
          : orderedRoster.map(bot => ({ key: bot.name, host: status.url ?? '', bot, own: true })),
    [otherBots, status.url, orderedRoster, savedHostUrls, mixedBotOrder.order]
  )
  // A face moved in the column (issue 3524): Bots Home's own order, or in a combined group the group's, as the faces follow.
  const mixedProfileTiles = !!otherBots.length && !!status.url
  const moveProfileTile = useCallback(
    (dragged: string, target: string | null, shown: string[]) =>
      mixedProfileTiles ? mixedBotOrder.drop(dragged, target, shown) : botOrder.drop(dragged, target, shown),
    [mixedProfileTiles, mixedBotOrder.drop, botOrder.drop]
  )
  const tileBadge = useCallback((tile: MixedTile) => badgeFor(tile.own ? (status.url ?? '') : tile.host), [badgeFor, status.url])
  // The profile Settings edits, resolved once so its card, Edit profile and every page below name the same one:
  // the open chat's, matched case-insensitively, else the main profile when it's gone or hidden.
  const settingsBot = settingsProfileTile(profileTiles ?? [], selected.profile ?? 'default')?.bot ?? null
  const settingsProfile = settingsBot?.name ?? selected.profile ?? 'default'
  const otherWaits = useCallback((tile: MixedTile) => otherBotWork.get(keptWorkKey(tile.host, tile.bot.name))?.needsYou ?? 0, [otherBotWork])
  // A room started by dragging across dashboards brings the other's bots over your own Link to it.
  const farFor = useCallback(
    (host: string, name: string) =>
      farBotFor(
        name,
        otherBots.filter(o => o.host === host).map(o => o.bot.name),
        roomDrafts.ownBots
      ),
    [otherBots, roomDrafts.ownBots]
  )
  const hasOtherBots = otherBots.length > 0
  // ...and their group chats: each room once, under the host you talk in it from (Eric, 2026-11-20).
  const keptRooms = useKeptRooms(keptHosts, botsListShown || chatListShown)
  const keptCanDisband = useKeptCanDisband(keptHosts, botsListShown)
  // combinedRooms reads each kept host's room order from storage, which useKeptRooms saves on each read and then
  // answers a new Map: keptRooms changing is what draws a host's newly synced order (desktop#248).
  const groupChats = useMemo(
    () => combinedRooms(status.url ?? '', savedHostUrls, groupRooms.rooms ?? [], roomCopies.copies, keptRooms, copiesWaiting),
    [status.url, savedHostUrls, groupRooms.rooms, roomCopies.copies, keptRooms, copiesWaiting]
  )
  useEffect(() => {
    if (botsListShown && hasOtherBots) void roomDrafts.refreshPeople()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [botsListShown, hasOtherBots])
  const createFarDraft = useCallback(
    async (name: string, bots: Bot[], far: OwnHermesBot[]): Promise<'made' | 'sending'> => {
      const agents = draftAgents(bots)
      if (!agents) throw new Error(t('Two of these agents would have the same @handle. Rename one, then try again.'))
      const bring: Record<string, string[]> = {}
      for (const bot of far) (bring[bot.linkId] ??= []).push(bot.profile)
      const outcome = await roomDrafts.create(name, agents, Object.keys(bring).sort(), chatProfile ?? 'default', bring)
      return outcome.kind === 'made' ? 'made' : 'sending'
    },
    [roomDrafts, chatProfile]
  )
  // ...and New Bot's choice of where the bot is made: this one, then each other kept connected.
  const newBotDashboards = useMemo<NewBotDashboard[] | undefined>(() => {
    if (!status.url || !badgeFor(status.url)) return undefined
    const live = keptHosts.filter(h => h.state === 'live')
    return [
      { url: status.url, name: hostName(status.url), badge: badgeFor(status.url), taken: [] },
      ...live.map(h => ({
        url: h.url,
        name: hostName(h.url),
        badge: badgeFor(h.url),
        taken: otherBots.filter(o => o.host === h.url).map(o => o.bot.name)
      }))
    ]
  }, [status.url, badgeFor, keptHosts, otherBots])
  // ...and the Artifacts page's chips: this one, then each other kept connected.
  const artifactDashboards = useMemo(
    () => (newBotDashboards ? newBotDashboards.map(({ url, name, badge }) => ({ url, name, badge })) : undefined),
    [newBotDashboards]
  )
  // ...and, as the phone's page reads them, each other profile All shows (while the list is on All) and every other
  // bot's Bot Chat, kept in the bot's own profile. Read again as the page opens, so a profile left out of All since counts.
  const artifactOtherStores = useMemo<OtherStore[]>(() => {
    const bots = roster.bots ?? []
    const whole = chatProfile ? [chatProfile] : ['default', ...includedInAll(bots.map(b => b.name), readLeftOut())]
    const readWhole = (name: string) => whole.some(p => sameProfileAs(p, name))
    const profiles: OtherStore[] = chatProfile
      ? []
      : whole
          .filter((name, index) => !sameProfileAs(name, 'default') && whole.findIndex(p => sameProfileAs(p, name)) === index)
          .map(name => ({ profile: name, ids: [], label: bots.find(b => sameProfileAs(b.name, name))?.title || name }))
    const botChats = bots
      .filter(bot => bot.botChatId && !readWhole(bot.name))
      .map(bot => ({ profile: bot.name, ids: [bot.botChatId!], label: bot.title || bot.name }))
    return [...profiles, ...botChats]
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roster.bots, chatProfile, section])
  // ...and a Pulse chip each, with how many cards are new there.
  const { unseen: keptPulse, due: keptPulseDue } = useKeptPulse(keptHosts, section === 'pulse', badgeMode === 'urgent')
  const pulseUnseen = pulse.feed?.unseen ?? 0
  /**
   * Another combined dashboard whose Pulse feed the page shows, in a docked frame on its kept connection, with
   * no switch (Pulse keeps a feed per dashboard); null for this one's. Only while that dashboard is kept.
   */
  const [pulseHost, setPulseHost] = useState<string | null>(null)
  const shownPulseHost = pulseHost && keptHosts.some(h => h.url === pulseHost) ? pulseHost : null
  const pickPulseHost = useCallback((url: string) => setPulseHost(url === statusUrlRef.current ? null : url), [])
  const pulseHostChips = useMemo(() => {
    const shown = shownPulseHost ?? status.url ?? ''
    // The shown feed keeps its chip through a failed read, so the row back to this dashboard's feed stays.
    const counts = shownPulseHost && !keptPulse.has(shownPulseHost) ? new Map([...keptPulse, [shownPulseHost, 0]]) : keptPulse
    return pulseChips(savedHosts ?? [], status.url ?? '', pulseUnseen, counts, hostName).map(chip => ({ ...chip, current: chip.url === shown }))
  }, [savedHosts, status.url, pulseUnseen, keptPulse, shownPulseHost])
  const needsCount = requests.length + waitingRows.length + otherWaiting.length
  // The chat's requests, and the questions the plugin relays from another Hermes process drawn from their rows.
  const openRequests = useMemo(
    () => [
      ...requests.filter(r => r.sessionId && r.sessionId === chat.liveId),
      ...rowCards(waiting.rows, requests, selected.profile, [chat.liveId, chat.storedId, selected.id])
    ],
    [requests, chat.liveId, waiting.rows, selected.profile, chat.storedId, selected.id]
  )
  const expiredQuestions = useExpiredQuestions(chat.liveId)
  // Pets popped out of the window (pets stage 2): each one's window hears its bot's name, work and waits, as they change.
  const shownPetBot = selected.profile ?? chatProfile ?? 'default'
  // What the on-screen bot and the popped-out ones say through their pets (the plugin's conduit_pet_say). The pets out
  // are kept per computer, so only those whose bots are on the dashboard on screen are asked it.
  const petSaidBots = useMemo(() => [shownPetBot, ...petsOutOn(petsOut, roster.bots)], [shownPetBot, petsOut, roster.bots])
  const petSaid = usePetSaid(status.url ?? '', petSaidBots, petsShown && connected, false, petsOutHere)
  const petSaidOut = useMemo(() => petLines(petSaid, petReplies), [petSaid, petReplies])
  // A docked far chat's bot's line, read from its own dashboard for the pet over it.
  const dockedPetBot = dockedChat?.profile ?? 'default'
  const dockedPetBots = useMemo(() => [dockedPetBot], [dockedPetBot])
  const dockedSaid = usePetSaid(dockedHost ?? '', dockedPetBots, petsShown && dockedLive && section === 'chats', true)
  // A workstream open on screen: its turn doesn't hold its bot's pet out (Eric, 2026-12-19).
  const shownWorkstream = !!workItem || workSessions.has(selected.id ?? '')
  const petsOutNow = useMemo(
    () =>
      petsOutList({
        out: petsShown ? petsOut : [],
        host: status.url ?? '',
        bots: roster.bots ?? [],
        answering,
        waiting: waiting.rows,
        shown: { profile: shownPetBot, running, doing: liveDoingNow, failed: lastTurnFailed, requests: openRequests.length, workstream: shownWorkstream },
        working: petsWorking,
        said: petSaidOut,
        roams: petsRoam
      }),
    [petsShown, petsOut, status.url, roster.bots, answering, waiting.rows, shownPetBot, running, liveDoingNow, lastTurnFailed, openRequests.length, shownWorkstream, petsWorking, petSaidOut, petsRoam]
  )
  const petsSent = useRef('')
  useEffect(() => { petsSent.current = '' }, [status.url])
  useEffect(() => {
    // Before the bots are read (a launch, a reconnect) the windows stay as they are.
    if ((!connected || !roster.bots) && petsShown && petsOut.length) return
    const list = petsOutNow.map(pet => {
      const at = takeDropPoint(pet.profile)
      return at ? { ...pet, at } : pet
    })
    const key = JSON.stringify(list)
    if (key === petsSent.current) return
    petsSent.current = key
    window.conduit.setPetsOut?.(list)
  }, [petsOutNow, connected, roster.bots, petsShown, petsOut.length])
  useLayoutEffect(
    () =>
      window.conduit.onPetAction?.(action => {
        if (action.what === 'dock') dockPet(action.profile, action.at)
        else if (action.what === 'needs') setSection('needs')
        else if (action.what === 'open' && action.host === status.url) {
          // A pet's reply line: the chat the reply is in.
          setSection('chats')
          setSelected({ id: action.chat, profile: action.profile })
        }
      }),
    [status.url]
  )
  // Running and Needs approval on the list's rows: the gateway's live registry while the list shows, the
  // plugin's waiting list, and the open chat's own turn and requests.
  // The open tabs' bots too, so a tab whose chat runs says so whichever bot the list shows (issue 423).
  const tabProfiles = showsTabStrip(tabs) ? [...new Set(tabs.tabs.map(tab => tab.chat.profile ?? 'default'))].sort().join('\n') : ''
  const liveProfiles = useMemo(() => {
    const base = chatProfile ? [chatProfile] : profiles.slice(0, 8)
    const more = tabProfiles ? tabProfiles.split('\n').filter(name => !base.some(b => sameProfileAs(b, name))) : []
    return more.length ? [...base, ...more] : base
  }, [chatProfile, profiles, tabProfiles])
  const liveStatus = useLiveStatus(connected && onChats && !projectsOpen, liveProfiles, `${turnsDone}\t${list.rows?.length ?? 0}`)
  // Running on the other combined dashboards' rows the list shows (#3280, as the phone's far rows): each one's
  // registry through its kept connection, for the profiles its listed chats come from, or its face's alone.
  const keptLiveTargets = useMemo<KeptLiveTarget[]>(() => {
    if (otherProfile) return [{ host: otherProfile.host, profiles: [otherProfile.name] }]
    if (chatProfile) return []
    const byHost = new Map<string, Set<string>>()
    for (const row of listedOtherChats) {
      const names = byHost.get(row.host) ?? new Set<string>()
      names.add((row.profile ?? 'default').toLowerCase())
      byHost.set(row.host, names)
    }
    return [...byHost].map(([host, names]) => ({ host, profiles: [...names].sort() }))
  }, [otherProfile, chatProfile, listedOtherChats])
  const otherRunningKeys = useKeptLiveStatus(connected && onChats && !projectsOpen, keptLiveTargets, `${turnsDone}\t${listedOtherChats.length}`)
  const runningIds = useMemo(() => {
    const ids = new Set<string>()
    for (const [id, state] of liveStatus) if (state === 'working') ids.add(id)
    if (running && chat.storedId) ids.add(chat.storedId)
    return ids
  }, [liveStatus, running, chat.storedId])
  // A dashboard can change while a snapshot is being read: never send its
  // following mutation through the dashboard that replaced it.
  const archiveMutations = useRef(new Set<string>())
  const archiveHostMounted = useRef(false)
  useEffect(() => {
    archiveHostMounted.current = true
    return () => { archiveHostMounted.current = false }
  }, [])
  const changeArchived = async (row: ChatRow, archived: boolean | null): Promise<boolean> => {
    const host = status.url
    if (!connected || !host) {
      void tell(t('Not connected to Hermes.'))
      return false
    }
    if (archived !== false && (liveStatus.has(row.id) || runningIds.has(row.id) || waitingIds.has(row.id) || (calling && (callTarget?.id === row.id || callData.storedId === row.id)))) {
      void tell(t('Hermes is still busy in this chat. Try again in a moment.'))
      return false
    }
    const key = `${(row.profile ?? 'default').toLowerCase()}\0${row.id}`
    if (archiveMutations.current.has(key)) return false
    archiveMutations.current.add(key)
    try {
      if (archived !== false) {
        // The background registry covers at most eight profiles in All; ask
        // this row's own profile before making an irreversible state change.
        // A Hermes without that read leaves it to the busy signs checked above.
        const busy = await busyOnGateway(gateway.rpc, row.id, row.profile)
        if (!archiveHostMounted.current || statusUrlRef.current !== host) return false
        if (busy) {
          void tell(t('Hermes is still busy in this chat. Try again in a moment.'))
          return false
        }
      }
      const http: typeof gateway.http = (method, path, body, timeoutMs) => {
        if (!archiveHostMounted.current || statusUrlRef.current !== host) return Promise.reject(new Error(t('Not connected to Hermes.')))
        return gateway.http(method, path, body, timeoutMs)
      }
      await mutateSession(http, row.id, row.profile, archived === null ? null : { archived })
      // A chat deleted from the Archived sheet leaves its category (issue 3658).
      // `host` is this render's status.url, so the memoized pin is its own.
      if (archived === null) forgetChatCategory(host, row, categoriesHttp)
      if (archived === null) void forgetSavedTranscript(row.id, row.profile, host)
      if (archived === true && row.pinned) {
        try {
          await mutateSession(http, row.id, row.profile, { pinned: false })
        } catch (error) {
          if (archiveHostMounted.current && statusUrlRef.current === host) {
            void tell(t('Couldn’t change “{title}”: {reason}', { title: row.title, reason: error instanceof Error ? error.message : String(error) }))
          }
        }
      }
      if (!archiveHostMounted.current || statusUrlRef.current !== host) return false
      if (archived !== false) {
        list.patchRow(row.id, null)
        // An archived chat's tab closes, as a deleted one's does; on screen, the tab beside it shows.
        const dropped = dropRenamedChatTabs(tabsRef.current, row)
        if (dropped.tabs !== tabsRef.current) setTabs(dropped.tabs)
        const next = dropped.show ? tabTarget(dropped.show) : { id: null, profile: newChatBot(), draft: ++draftCount.current }
        setSelected(current => sameBotProfile(current.profile, row.profile) &&
          (current.id === row.id || (current === selected && chat.storedId === row.id))
          ? next
          : current)
        setBeside(current => current?.id === row.id && sameBotProfile(current.profile, row.profile) ? null : current)
        window.conduit.closeChatWindows([row.id])
        if (archived === null) updatePins(current => withoutChatPins(current, row))
      }
      void list.reload()
      setProjectsChanged(n => n + 1)
      return true
    } catch (error) {
      if (archiveHostMounted.current && statusUrlRef.current === host) {
        void tell(t('Couldn’t change “{title}”: {reason}', { title: row.title, reason: error instanceof Error ? error.message : String(error) }))
      }
      return false
    } finally {
      archiveMutations.current.delete(key)
    }
  }
  // A project's chats draw their dots as their chat rows do: the list's copy when it has one, and the
  // open chat only when marked unread by hand (Unread dot on projects).
  const shownOpenId = dockedChat ? null : openId
  const waitingIds = useMemo(() => {
    const ids = new Set<string>()
    for (const [id, state] of liveStatus) if (state === 'waiting') ids.add(id)
    for (const row of waiting.rows) for (const id of row.sessionIds) ids.add(id)
    if (openRequests.length && chat.storedId) ids.add(chat.storedId)
    return ids
  }, [liveStatus, waiting.rows, openRequests.length, chat.storedId])
  const shownMarks = useMemo(
    () => holdRunningTurns(marks, list.rows, rowReads, runningIds, waitingIds),
    [marks, list.rows, rowReads, runningIds, waitingIds]
  )
  drawnMarks.current = shownMarks
  // The open chat's header menu has the chat list row's lines, in its order (desktop issue 1244). Open Beside and Open in
  // New Tab are skipped: the chat is the one on screen, and its tab or the column already shows it (`openRow` can have
  // another id than `selected.id` when a resume took a different stored id, so this isn't left to an id comparison).
  // Built after `drawnMarks` holds this render's marks: its read line is worked out as it's built.
  // The guide's first try hears that one of the bot's workstreams was opened, here or beside its Bot Chat.
  const openedWork = workItem ?? (workBeside ? work.snapshot?.items.find(item => item.sessionId === workBeside.id) : undefined)
  const openedRef = openedWork?.ref
  // By the bot's name in the roster, as the guide keeps it: a chat's own can be from before a rename.
  const rosterBot = roster.bots?.find(b => sameBotProfile(b.name, selected.profile))
  const chatBotName = rosterBot?.name ?? selected.profile ?? 'default'
  const workItems = work.snapshot?.items
  useEffect(() => {
    if (openedRef) noteWorkOpened(status.url ?? '', chatBotName, { ref: openedRef }, workItems ?? [])
  }, [openedRef, status.url, chatBotName, workItems])
  // The Workstreams guide, for a chat of one of this dashboard's bots but a workstream's own (state/discovery.ts), a
  // resolved one's too, which a link opens without its card being read.
  const isWorkChat = !!workItem || (!!selected.id && !!work.snapshot?.sessionIds.includes(selected.id))
  const guideBot = section === 'chats' && !dockedChat && !isWorkChat ? rosterBot : undefined
  const headerMenu =
    openRow && section === 'chats' && !dockedChat
      ? [...menuItemsFor(openRow, { skip: ['openBeside', 'openInTab'], folder: chat.cwd }), ...(guideBot ? [{ key: 'discover', label: guideTitle(), onClick: () => askGuide('workstreams') }] : [])]
      : undefined
  const projectChatUnread = useCallback(
    (chat: ProjectChat) => projectChatUnreadIn(shownMarks, chat, list.rows, shownOpenId),
    [shownMarks, list.rows, shownOpenId]
  )
  // What each tab shows: its chat's title as the list has it (the open chat's as its header has it), its bot, and
  // whether it works or waits on you, as its row does.
  const tabLabel = (tab: WorkspaceTab): TabLabel => {
    const { id, profile } = tab.chat
    const row = id ? list.rows?.find(r => r.id === id && sameProfileAs(r.profile, profile)) : undefined
    const shown = tab.key === tabs.active && !selected.botChat
    const named = (shown ? title : '') || cleanTitle(row?.title || tab.chat.title || '') || (id ? t('Chat') : t('New chat'))
    return {
      title: named,
      bot: roster.bots?.find(b => sameProfileAs(b.name, profile))?.title,
      running: !!id && runningIds.has(id),
      waits: !!id && waitingIds.has(id)
    }
  }
 // A new chat's draft is its tab's own, so two new chats in tabs keep their words apart (ids come once they're sent).
  const newChatTabDraft = !selected.botChat && tabs.active ? `new\u0000${tabs.active}` : null
  // The composer's draft key, for the queue dock's unsent words to come back to this chat's own draft (queueReturn.ts).
  const composerDraft = chatDraft(selected.profile, selected.id ?? newChatTabDraft)
  const composerDraftKey = draftStoreKey(status.url ?? '', composerDraft)
  const tabsSpanBots = new Set(tabs.tabs.map(tab => (tab.chat.profile ?? 'default').toLowerCase())).size > 1

  /** The chats this window opened, by live id: a request's card outside its chat, and a notification's click. */
  const chats = useRef(new Map<string, ChatRef>())
  // A notification takes the chat's own title, never "New chat" for one Hermes hasn't titled yet, and else its bot.
  // The pick's row title only while the pane holds the picked chat: for a render after a pick it still holds the
  // last one, whose untitled ref mustn't take the new row's title.
  const paneIsPick = isPanePick(chat.storedId, selected.id)
  const notifyTitle = notificationTitleFor({ pick: paneIsPick, workItem, botChat: selected.botChat === true || !!openBotChat, title, chatTitle: chat.title, selectedTitle: selected.title })
  // Kept only while the live session is the pick's profile's (keepChatRef).
  keepChatRef(chats.current, chat.liveId, chat.profile, selectedProfile, {
    storedId: chat.storedId,
    profile: selectedProfile,
    title: notifyTitle || undefined,
    bot: botTitle,
    ...((paneIsPick && (selected.botChat === true || !!openBotChat)) || isBotChatTitle(chat.title) ? { botChat: true } : {})
  })
  const titleFor = useCallback(
    (sessionId: string) => chats.current.get(sessionId)?.title ?? waiting.rows.find(row => row.sessionIds.includes(sessionId))?.title,
    [waiting.rows]
  )

  const blockedTasks = useBlockedTasks(connected, status.url ?? '')
  // The tray's count (Needs you); the app icon's number is the badge below.
  useEffect(() => {
    window.conduit.setWaiting(needsCount)
  }, [needsCount])
  // The unread chats the list shows, for the app icon's number and Chats' dot in the rail.
  const listUnreadIds = useMemo(() => {
    // Only what the list's Unread shows (state/listedChats, issue 4295): its scope, less what Show in All, Filter ›
    // Projects and Filter › Sources leave out, so the number never counts a chat the list doesn't show.
    // Another dashboard's profile on screen is a look elsewhere: this dashboard's list still counts as it stands.
    const scope = { profile: chatProfile, botNames, leftOut: readLeftOut() }
    const projects = projectFilter?.list
    const hiding = {
      projects: projectFilter ? hiddenNow(readHiddenProjects(markHost, projectFilter.profile), projects) : new Set<string>(),
      projectsIndex: projectIndex(projects),
      sources: hiddenSourcesReader(),
      host: markHost
    }
    return unreadListedIds(listedRows, scope, hiding, row => showsUnread(shownMarks, row, row.id === readRow?.id))
    // listHiding: read Show in All and the filters' choices again once the list changes one.
  }, [listedRows, shownMarks, readRow, chatProfile, botNames, projectFilter, markHost, listHiding])
  // Pulse's cards that are urgent, due today or overdue, here and on the other combined dashboards (notifier issue 2086).
  const pulseDue = pulseDueCount(pulse.feed ? [pulse.feed, ...keptPulseDue] : keptPulseDue)
  const badge = useMemo(() => {
    // A live request's stored id: the chat on screen's, a chat this window opened (chats), else a waiting row's.
    const storedOf = (id: string) => (id === chat.liveId ? chat.storedId : chats.current.get(id)?.storedId)
    const requestIds = requests.flatMap(r => (r.sessionId ? [r.sessionId] : []))
    const badgeWaiting = badgeWaitingIds(waitingIds, requestIds, storedOf, waiting.rows, otherWaiting)
    // And what wears the unread dot in the bots list: Bot Chats and group chats (hermes-conduit issue 4349).
    return badgeCount(badgeMode, needsCount, badgeWaiting, [...listUnreadIds, ...botsUnreadIds], pulseDue)
  }, [badgeMode, pulseDue, needsCount, waitingIds, requests, chat.liveId, chat.storedId, waiting.rows, otherWaiting, listUnreadIds, botsUnreadIds])
  // The dashboard windows' own Hermes' share (a window per Hermes, stage 2b), which the main window draws with its own.
  const [windowsBadge, setWindowsBadge] = useState(0)
  useEffect(() => (DASHBOARD_WINDOW ? undefined : window.conduit.onWindowsBadge?.(setWindowsBadge)), [])
  const shownBadge = badge + windowsBadge
  // Only Windows draws the number itself; the Dock and Linux launchers take the count.
  useEffect(() => {
    window.conduit.setBadge(shownBadge, window.conduit.platform === 'win32' ? badgeImage(shownBadge) : null)
  }, [shownBadge])
  // No number, and nothing waiting in the tray, once this screen goes (signed out, or a host being edited).
  useEffect(() => () => {
    window.conduit.setBadge(0, null)
    window.conduit.setWaiting(0)
  }, [])

  // Notifications for what happens in a chat the user isn't looking at.
  const waitingRowsRef = useRef(waiting.rows)
  waitingRowsRef.current = waiting.rows
  const watching = useRef({ liveId: chat.liveId, onChats: section === 'chats' })
  // The chat on screen isn't watched while another dashboard's chat is docked over it.
  watching.current = { liveId: chat.liveId, onChats: section === 'chats' && !dockedChat }
  // A reply in the chat on screen sends the phone no push while a turn runs in it here (chatOnScreen.ts).
  useChatOnScreen(selectedProfile, [chat.liveId, chat.storedId], running, section === 'chats' && !dockedChat, connected, status.url ?? '')
  const listedChats = useRef<() => ListedChats>(() => ({ host: '', bots: [], rows: [], waiting: [] }))
  listedChats.current = () => ({ host: status.url ?? '', bots: rosterAll, rows: list.rows ?? [], waiting: waiting.rows })
  /** What this window knows of the chat an event names: `ref` for one only the plugin could name (quietTurns.ts). */
  const notifiedChat = useCallback((sessionId: string, ref?: ChatRef, host = statusUrlRef.current ?? '') => {
    const kept = chats.current.get(sessionId) ?? ref
    return notifiedRef({ sessionId, ids: chatIdsOf(sessionId, kept?.storedId, waitingRowsRef.current), ref: kept, host }, listedChats.current())
  }, [])
  const notify = useCallback(
    async (
      spec: NotificationSpec,
      sessionId: string,
      meta: { kind: 'completion' | 'waiting'; requestId?: string; profile?: string; ref?: ChatRef } = { kind: 'completion' }
    ) => {
      if (!notificationsEnabled() || typeof Notification === 'undefined') return
      // A chat in a window of its own notifies from that window. One still opening its session can't yet, so this
      // window does, and a click brings that window up: found by the ids this window knows the chat by, a chat it
      // never opened (popped out from a row) by a waiting row's.
      const storedIds = chatIdsOf(sessionId, (chats.current.get(sessionId) ?? meta.ref)?.storedId, waitingRowsRef.current)
      const where = await window.conduit.chatWindowOf(sessionId, false, storedIds)
      if (where === 'watching' || where === 'open') return
      const host = statusUrlRef.current ?? ''
      // The chat may move on before the click: compacted into a new session, or this window on another dashboard.
      const opens = () => notifiedOpen(notifiedChat(sessionId, meta.ref, host), host)
      const n = showSpec(spec, opens())
      trackNotification(n, {
        tag: spec.tag,
        kind: meta.kind,
        sessionIds: [...new Set([sessionId, ...storedIds].filter(Boolean))],
        ...(meta.requestId ? { requestId: meta.requestId } : {}),
        host,
        profile: meta.profile ?? chats.current.get(sessionId)?.profile,
        shownAt: Date.now()
      })
      n.onclick = async () => {
        // A chat in a window of its own opens there.
        if (await window.conduit.chatWindowOf(sessionId, true, storedIds)) return
        const chat = opens()
        // By way of the main process: this screen has gone once the window shows another dashboard, and it finds the one that's there.
        if (chat) return window.conduit.openChat(chat)
        window.conduit.window.show()
        showDashboard()
        setSection('needs')
      }
    },
    [notifiedChat]
  )
  const sessionAuthorityRef = useRef(false)
  sessionAuthorityRef.current = status.sessionAuthority === true
  const turnReplies = useRef(new TurnReplies())
  useEffect(() => void (connected || turnReplies.current.disconnected()), [connected])
  useEffect(
    () =>
      window.conduit.onEvent(event => {
        const sid = event.session_id
        if (!sid) return
        const end = turnReplies.current.note(event)
        if (event.type === 'session.title') {
          const t = (event.payload as { title?: unknown } | undefined)?.title
          const ref = chats.current.get(sid)
          if (ref && typeof t === 'string') chats.current.set(sid, { ...ref, title: cleanTitle(t) })
          return
        }
        if (event.type !== 'message.complete' || isWatching(sid, watching.current.liveId, watching.current.onChats)) return
        // A chat drawn in this window's side panel notifies from the pane's own screen (state/panelChat.ts).
        if (panelChatDrawn(sid, chatIdsOf(sid, chats.current.get(sid)?.storedId, waitingRowsRef.current))) return
        // Named once the plugin has answered; asked first whether there is anything to tell.
        const tells = turnTells(event.payload, end?.streamed)
        // Notifications off: the mutes aren't asked at all (desktop#539).
        if (!tells || mutedRef.current(sid) || !notificationsEnabled()) return
        // A mute set on another device since the last read: asked then, each
        // profile's answer shared for a few seconds by the turns after it. A
        // chat this window never opened is asked under what Needs you knows
        // of it, or under every listed profile when nothing does.
        // And a reply the plugin sent the phone no push for (a Bot Chat's answer to an update of only waits, a
        // workstream's turn...) stays quiet here too, asked under the same ids and profiles (state/quietTurns).
        void (async () => {
          let target = muteRowRef.current(sid)
          // A Hermes without session authority names its events by a live id nothing is kept under.
          const stored = target.profileUnknown && !sessionAuthorityRef.current ? await storedIdOf(gateway.rpc, sid) : undefined
          if (stored) target = { ...target, id: stored }
          const ids = [...new Set([target.id, ...chatIdsOf(sid, chats.current.get(sid)?.storedId, waitingRowsRef.current)].filter(Boolean))]
          const profiles = target.profileUnknown ? muteProfilesRef.current : [target.profile]
          const [notifies, decision] = await Promise.all([
            turnNotifies(muteHttp, chatMuteRef.current, target, muteProfilesRef.current, turnMuteReadsRef.current),
            turnDecision(muteHttp, ids, profiles, end?.startedAt ?? null)
          ])
          if (!notifies || decision.quiet) return
          // A chat this window never opened: the plugin says which it is.
          let ref: ChatRef | undefined = decision.chat && { storedId: decision.chat.sessionId, profile: decision.chat.profile }
          let known = notifiedChat(sid, ref)
          // Nothing here says whose it is, or what it's called: Hermes does.
          if (!known?.botChat && !known?.title) {
            const found = await whoseChat(muteHttp, known?.storedId ?? target.id, known ? [known.profile] : profiles)
            if (found && (ref || !known)) ref = { ...ref, ...found }
            known = known ? { ...known, title: found?.title } : notifiedChat(sid, ref)
          }
          const spec = turnNotification(sid, event.payload, known, end?.streamed)
          // Titled with where the chat lives, as the phone's push is (plugin 0.211+).
          if (spec) void notify(placedNotification(spec, decision.place, known), sid, { kind: 'completion', profile: target.profile ?? known?.profile, ref })
        })()
      }),
    [notify, notifiedChat]
  )
  const notified = useRef(new Set<string>())
  useEffect(() => {
    for (const request of requests) {
      if (notified.current.has(request.id)) continue
      notified.current.add(request.id)
      if (isWatching(request.sessionId, watching.current.liveId, watching.current.onChats)) continue
      // A chat drawn in this window's side panel notifies from the pane's own screen (state/panelChat.ts).
      if (panelChatDrawn(request.sessionId, chatIdsOf(request.sessionId, chats.current.get(request.sessionId)?.storedId, waitingRowsRef.current))) continue
      void notify(requestNotification(request, notifiedChat(request.sessionId)), request.sessionId, {
        kind: 'waiting',
        requestId: request.id,
        profile:
          request.relay?.profile ??
          chats.current.get(request.sessionId)?.profile ??
          waitingRowsRef.current.find(row => row.sessionIds.includes(request.sessionId))?.profile
      })
    }
  }, [requests, notify, notifiedChat])

  const openWaiting = useCallback(
    (row: WaitingRow) => {
      // A wait in a room this Hermes hosts opens the room, as the phone's does.
      const room = row.roomId ? groupRooms.rooms?.find(r => r.roomId === row.roomId) : undefined
      if (room) return showRoom(room)
      // A workstream with no chat yet: its bot's Bot Chat, with the Work panel holding its card.
      const bot = opensWork(row) && !row.sessionIds.length ? roster.bots?.find(b => sameProfileAs(b.name, row.profile)) : undefined
      if (bot) {
        openBot(bot)
        openTabRef.current('work')
        return
      }
      const known = (list.rows ?? []).find(r => row.sessionIds.includes(r.id))
      setSelected({ id: known?.id ?? row.sessionIds[0] ?? null, profile: known?.profile ?? row.profile, title: known?.title ?? row.title, ...((known ? known.botChat : isBotChatTitle(row.title)) ? { botChat: true } : {}) })
      setSection('chats')
      // A workstream's wait opens its chat with its bot's Work panel beside it, where its card answers it, as the phone
      // opens the workstream's chat at its bar (Eric, 2026-12-04).
      if (opensWork(row)) {
        setBotsSide(true)
        openTabRef.current('work')
      }
    },
    [list.rows, groupRooms.rooms, showRoom, roster.bots, openBot]
  )

  /**
   * Another combined dashboard's chat opens in place, in the chat pane, with
   * no switch (the phone's no-switch open, stage 2): the dashboard on screen,
   * its lists and a call in progress stay as they are.
   */
  const openDocked = useCallback(
    (chat: DockedChat, fromWindow = false, bots = chat.botChat === true) => {
      // During a call the chat on screen keeps the call's controls, so another dashboard's chat opens in a window of its own;
      // so does any other during a call in the docked chat.
      const callingHere = calling || (dockedCalling && !(docked && docked.chat.host === chat.host && docked.chat.id === chat.id))
      // A chat that has a window of its own brings it to the front, as its row does (Open in Main Window excepted, and
      // words for its message box or its Work list, which a window already open can't be told, dock it here).
      const windowed = !fromWindow && chatWindowIdsRef.current.includes(chat.id)
      if (windowed && !chat.draft && (!chat.work || callingHere)) {
        void window.conduit.openChatWindow(chat)
        return
      }
      if (callingHere) {
        // A window can't start a new chat, take words for its message box or send a new bot's hello, so those wait for the call to end.
        if (chat.fresh || chat.draft || chat.ask) {
          void tell(t('End the call to open this chat'))
          return
        }
        void window.conduit.openChatWindow(chat).then(opened => {
          if (opened) return
          if (chatWindowIdsRef.current.length >= CHAT_WINDOW_LIMIT) void tell(t('Up to {count} chats can have windows of their own. Close one to open another.', { count: CHAT_WINDOW_LIMIT }))
          else void tell(t('The chat didn’t open. Try again.'))
        })
        return
      }
      // Its window goes, as with Open in Main Window; left open, it would close the pane again.
      if (windowed) window.conduit.closeChatWindows([chat.id])
      setDocked({ chat, over: selected, ...(fromWindow || windowed ? { fromWindow: true } : {}), ...(bots ? { bots: true } : {}) })
      setBotsSide(bots)
      setSection('chats')
    },
    [selected, calling, dockedCalling, docked]
  )
  /**
   * A workstream picked by name, from the rows under its bot (`bots`, which stay beside it) or from the Chats search:
   * its chat opens in the chat's place, on its own dashboard when that's another combined one, or its window comes forward.
   */
  const openWork = useCallback(
    (work: { host?: string; profile: string; botName: string; sessionId: string; title: string }, bots: boolean) => {
      const host = work.host ?? status.url ?? ''
      const chat = { host, id: work.sessionId, profile: work.profile, title: work.title, author: work.botName }
      if (host !== (status.url ?? '')) return openDocked(chat, false, bots)
      if (chatWindowIdsRef.current.includes(work.sessionId)) return void window.conduit.openChatWindow(chat)
      if (bots) setBotsSide(true)
      setSelected({ id: work.sessionId, profile: work.profile, title: work.title })
      setSection('chats')
    },
    [status.url, openDocked]
  )
  // From the Chats search the chat list, and its results, stay.
  const workSearch = useMemo(
    () => ({ bots: workBots, onOpen: (match: WorkMatch) => openWork(match, false) }),
    [workBots, openWork]
  )
  const openDockedRef = useRef(openDocked)
  openDockedRef.current = openDocked
  const statusUrl = status.url ?? ''
  const openOtherNewChat = useCallback(
    (host: string, profile: string, title?: string) => {
      // A second click while that fresh one is shown keeps it, and what's typed in it.
      const shown = dockedRef.current
      if (shown?.fresh && !shown.botChat && shown.host === host && sameProfileAs(shown.profile, profile)) {
        setSection('chats')
        return
      }
      openDocked({ host, id: `new-${Date.now()}`, fresh: true, profile, title: title ?? profile, author: title ?? profile })
    },
    [openDocked]
  )
  /** New Chat: here in this dashboard's profile, or in place on another combined dashboard's kept connection. */
  const startNewChat = useCallback(
    (profile?: string, host?: string) => {
      if (host && host !== statusUrl) {
        const other = otherBots.find(o => o.host === host && sameProfileAs(o.bot.name, profile))
        openOtherNewChat(host, profile ?? 'default', other?.bot.title)
        return
      }
      newChat(profile)
    },
    [statusUrl, otherBots, openOtherNewChat, newChat]
  )
  // A shown/kept handoff invalidates the share sheet's pinned transport.
  useEffect(() => { setGuestShare(null) }, [statusUrl])
  // Hide both local and far-host shares before the close effect on a dashboard switch.
  const liveShare = liveGuestShare(guestShare, statusUrl)
  const openOtherChat = useCallback(
    (row: OtherChatRow) => openDocked(farChatWindow(row)),
    [openDocked]
  )
  /** Another dashboard's row whose chat has a window of its own brings the window to the front, with no switch. */
  const selectOtherRow = useCallback(
    (row: OtherChatRow) => {
      if (chatWindowIds.includes(row.id)) void window.conduit.openChatWindow(farChatWindow(row))
      else openOtherChat(row)
    },
    [chatWindowIds, openOtherChat]
  )
  // Ask Hermes about a feed's report: a new chat in the profile that keeps the feed, on the dashboard that keeps it.
  const askAboutFeedReport = useCallback(
    async (store: FeedStore, text: string) => {
      const chat = { text, profile: store.profile, sends: false }
      if (!store.host || store.host === statusUrl) return void openNewChatLink(chat)
      if (!(await switchEndingCall(hostName(store.host)))) return
      newChatAfterSwitch(store.host, chat)
      switchCarrying(store.host)
    },
    [openNewChatLink, statusUrl]
  )
  useEffect(() => {
    if (!connected || roster.bots === undefined) return
    const chat = takeNewChatAfterSwitch(statusUrl)
    if (chat) void openNewChatLink(chat)
  }, [connected, statusUrl, roster.bots, openNewChatLink])
  /** A bot New Bot just made on another combined dashboard: its new Bot Chat docked, with its hello sent as it opens. */
  const openNewOtherBot = useCallback(
    (other: OtherBot, ask?: string) => {
      // Its one Bot Chat when Hermes made it with the bot; else a fresh one its first send makes.
      openDocked({
        host: other.host,
        ...(other.bot.botChatId ? { id: other.bot.botChatId } : { id: `new-${Date.now()}`, fresh: true }),
        profile: other.bot.name,
        title: other.bot.title,
        author: other.bot.title,
        botChat: true,
        ...(ask ? { ask } : {})
      })
    },
    [openDocked]
  )
  const openOtherBot = useCallback((other: OtherBot, work?: number) => {
    // Its Bot Chat opens in place; a bot with none yet starts one there, made on its own dashboard by the first send.
    // A second click while that fresh one is shown keeps it, and what's typed in it.
    const shown = dockedRef.current
    if (!other.bot.botChatId && shown?.fresh && shown.botChat && shown.host === other.host && (shown.profile ?? 'default').toLowerCase() === other.bot.name.toLowerCase()) {
      setSection('chats')
      return
    }
    openDocked(
      other.bot.botChatId
        ? { host: other.host, id: other.bot.botChatId, profile: other.bot.name, title: other.bot.title, author: other.bot.title, botChat: true, ...(work ? { work } : {}) }
        : { host: other.host, id: `new-${Date.now()}`, fresh: true, profile: other.bot.name, title: other.bot.title, author: other.bot.title, botChat: true, ...(work ? { work } : {}) }
    )
  }, [openDocked])
  const openOtherWaiting = useCallback(
    (row: KeptWaitingRow) => {
      // A wait in a room that dashboard hosts opens the room in place, as the phone's does, while its list holds it.
      const room = row.roomId ? [...groupChats.before, ...groupChats.after].find(o => o.host === row.host && o.kind === 'room' && o.room.roomId === row.roomId) : undefined
      if (room && room.kind === 'room') {
        setOpenRoom(null)
        setOpenCopy(null)
        setDockedRoom({ host: row.host, kind: 'room', id: room.room.roomId, roomId: room.room.roomId, title: room.room.name })
        setSection('room')
        return
      }
      // The chat as that dashboard's list names it, when it's listed.
      const known = otherChats.find(r => r.host === row.host && row.sessionIds.includes(r.id))
      const id = known?.id ?? row.sessionIds[0]
      // A workstream with no chat yet opens its bot's Bot Chat there, whose Work tab holds its card.
      const bot = !id && opensWork(row) ? otherBots.find(o => o.host === row.host && sameProfileAs(o.bot.name, row.profile)) : undefined
      if (bot) return openOtherBot(bot)
      if (!id) return
      openDocked(known ? farChatWindow(known) : { host: row.host, id, profile: row.profile, title: row.title })
    },
    [otherChats, openDocked, groupChats.before, groupChats.after, otherBots, openOtherBot]
  )
  useEffect(() => {
    const bot = takeBotAfterSwitch(statusUrl, roster.bots)
    if (bot) openBot(bot)
  }, [statusUrl, roster.bots, openBot])
  // Edit Bot for another combined dashboard's bot: its editor opens here once this dashboard's bots are read.
  useEffect(() => {
    if (!connected || roster.bots === undefined) return
    const bot = takeEditProfileAfterSwitch(statusUrl, roster.bots)
    if (bot) {
      // The Bots auto-open effect reads `editingBot` as still null in this commit: hold it until the editor is set.
      botsAutoOpen.current.hold()
      editProfile(bot)
    }
  }, [connected, statusUrl, roster.bots, editProfile])
  /**
   * Another dashboard's face in the chat list's column: the list shows that profile's chats, read through its
   * kept connection, with no switch, and its newest listed chat opens docked, as this dashboard's faces open
   * theirs; never its Bot Chat, which would take Chats over to Bots.
   */
  const showOtherProfile = useCallback(
    (tile: MixedTile) => {
      const same = (name: string | undefined) => (name ?? 'default').toLowerCase() === tile.bot.name.toLowerCase()
      setChatProfile(null)
      setOtherProfile({ host: tile.host, name: tile.bot.name })
      const newest = listedOtherChats.filter(r => r.host === tile.host && !r.botChat && same(r.profile)).sort((a, b) => (b.activeAt ?? 0) - (a.activeAt ?? 0))[0]
      if (newest) openDocked(farChatWindow(newest))
      // A bot with no chats there yet starts a new chat in place, as this dashboard's faces do; not before that
      // dashboard's chats are first read, when it may have some.
      else if (keptChatsRead.has(tile.host)) {
        // A second click while that fresh one is shown keeps it, and what's typed in it, as openOtherBot's does.
        const shown = dockedRef.current
        if (shown?.fresh && !shown.botChat && shown.host === tile.host && same(shown.profile)) return
        openDocked({ host: tile.host, id: `new-${Date.now()}`, fresh: true, profile: tile.bot.name, title: tile.bot.title, author: tile.bot.title })
      }
    },
    [listedOtherChats, openDocked]
  )
  // This dashboard's profile picked anywhere (a face, Settings' dropdown) stops showing the far one.
  useEffect(() => {
    if (chatProfile) setOtherProfile(null)
  }, [chatProfile])
  // The strip follows a chat of another profile opened some other way (a pin, search, a notification, Back),
  // so it never lights one bot over another's chat (issue 1023). The chat kept beside goes, as on a pick.
  useEffect(() => {
    const next = profileFollowingOpenChat(chatProfileRef.current, selected)
    if (!next) return
    setChatProfile(next)
    setBeside(current => (current && !sameBotProfile(current.profile, next) ? null : current))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected.id, selected.profile, sameBotProfile])
  // So does a chat of this dashboard's opening (New Chat, a Needs you row, a send making one), which the far
  // filter would hide from the list.
  useEffect(() => {
    setOtherProfile(null)
  }, [selected])
  // A far face stops showing when its dashboard is no longer kept.
  useEffect(() => {
    if (otherProfile && !keptHosts.some(h => h.url === otherProfile.host)) setOtherProfile(null)
  }, [otherProfile, keptHosts])
  const pickProfile = useCallback(
    (next: string | null) => {
      setOtherProfile(null)
      chooseProfile(next)
    },
    [chooseProfile]
  )
  // Settings' profile dropdown: this dashboard's profile is picked as the Chats list's faces pick it, staying
  // in Settings; another dashboard's switches there and comes back to Settings on that profile.
  const pickSettingsProfile = useCallback(
    async (tile: MixedTile) => {
      if (tile.own) {
        chooseProfile(tile.bot.name)
        setSection('settings')
        return
      }
      if (!(await switchEndingCall(hostName(tile.host)))) return
      reopenSettings()
      showProfileAfterSwitch({ host: tile.host, bot: tile.bot })
      switchCarrying(tile.host)
    },
    [chooseProfile]
  )
  const listReady = !!listedRows
  useEffect(() => {
    if (!connected || !listReady) return
    const bot = takeProfileAfterSwitch(statusUrl, roster.bots)
    if (!bot) return
    // Picked in Settings' dropdown: Settings stays open on it.
    const stay = section === 'settings'
    chooseProfile(bot.name)
    setSection(stay ? 'settings' : 'chats')
  }, [connected, listReady, statusUrl, roster.bots, chooseProfile, section])
  /** Whether it opens: a switch to its dashboard that a call keeps from happening doesn't. */
  const openOtherRoom = useCallback(async (other: OtherRoom): Promise<boolean> => {
    // A kept dashboard's group chat opens in place, in the room pane on its kept connection, with no switch.
    if (keptHosts.some(h => h.url === other.host)) {
      const room = other.kind === 'room' ? other.room : copyRoom(other.copy)
      setOpenRoom(null)
      setOpenCopy(null)
      setDockedRoom({ host: other.host, kind: other.kind, id: other.kind === 'room' ? other.room.roomId : other.copy.id, roomId: room.roomId, title: room.name })
      setSection('room')
      return true
    }
    if (!(await switchEndingCall(hostName(other.host)))) return false
    openRoomAfterSwitch(other)
    switchCarrying(other.host)
    return true
  }, [keptHosts])
  // A near group chat opened closes the docked one; so does its dashboard no longer kept, or the room leaving its list.
  useEffect(() => {
    if (openRoom || openCopy) setDockedRoom(null)
  }, [openRoom, openCopy])
  // The open room follows the list as it's read again: a roster change (here or on another device) brings its
  // new members and revision, so the next change is checked against the room as it stands (hermes-conduit#4704).
  useEffect(() => {
    setOpenRoom(current => followRoom(current, groupRooms.rooms))
  }, [groupRooms.rooms])
  // Its copy deleted from the docked room: Group chats comes back, as when a copy here is deleted.
  // Its copy was deleted there: it leaves Group chats now, and the pane goes back to Bots.
  const closeDockedRoom = useCallback(() => {
    const shown = dockedRoomRef.current
    if (shown?.kind === 'copy') dropKeptCopy(shown.host, shown.id)
    setDockedRoom(null)
    leaveGroup()
  }, [leaveGroup])
  // The docked room as its dashboard lists it now, for its name.
  const dockedRoomListed = useMemo(
    () => (dockedRoom ? [...groupChats.before, ...groupChats.after].find(o => o.host === dockedRoom.host && (o.kind === 'room' ? o.room.roomId : o.copy.id) === dockedRoom.id) : undefined),
    [dockedRoom, groupChats.before, groupChats.after]
  )
  useEffect(() => {
    if (!dockedRoom) return
    // Its list is read while the bots sidebar shows, which the room pane does; an unread host's list holds nothing yet.
    const gone = !keptHosts.some(h => h.url === dockedRoom.host) || (!dockedRoomListed && keptRooms.has(dockedRoom.host))
    if (!gone) return
    setDockedRoom(null)
    // Group chats comes back, as when a room here is deleted, rather than an empty room pane.
    if (!openRoom && !openCopy) leaveGroup()
  }, [dockedRoom, dockedRoomListed, keptHosts, keptRooms, openRoom, openCopy])
  // A group chat opened on another host: open it here once its rooms or copies are read.
  useEffect(() => {
    if (!connected) return
    // Its copies only once they've been read: an unread list is empty, not missing the copy.
    const taken = takeRoomAfterSwitch(statusUrl, groupRooms.rooms, roomCopies.loaded ? roomCopies.copies : null)
    if (!taken) return
    if ('room' in taken) return showRoom(taken.room)
    setOpenCopy(taken.copy.id)
    setOpenRoom(null)
    setSection('room')
  }, [connected, statusUrl, groupRooms.rooms, roomCopies.loaded, roomCopies.copies, showRoom])

  // Calls from Hermes ring here too: every dashboard profile here, and every kept live dashboard's own profiles.
  const ringHosts = useMemo<RingHost[]>(() => {
    const addDefault = (names: string[]) => (names.includes('') ? names : ['', ...names].sort())
    const own = addDefault(waitingProfileNames(list.rows ?? [], roster.bots ?? [], roster.hidden ?? []))
    const others = keptHosts
      .filter(h => h.state === 'live' && h.url !== status.url)
      .map(h => ({
        host: h.url,
        profiles: addDefault(
          waitingProfileNames(
            [],
            otherBots.filter(o => o.host === h.url).map(o => o.bot),
            keptHiddenBots(h.url).map(o => o.bot)
          )
        )
      }))
    return [{ profiles: own }, ...others]
  }, [list.rows, roster.bots, roster.hidden, keptHosts, otherBots, status.url])
  const rings = useRings(connected, ringHosts, status.url ?? '')
  // Control from Hermes: allowed bots' actions run on this computer.
  const pcState = usePcControlState()
  usePcControl(connected, status.url ?? '', status.url ? hostName(status.url) : '', roster.bots ?? [], pcState)
  // Another combined dashboard's ticked bots ask too, through its kept connection, with no switch (#3280's audit).
  const farPcHosts = useMemo(
    () =>
      keptHosts
        .filter(h => h.state === 'live' && h.url !== status.url)
        .map(h => ({ host: h.url, bots: farPcBots(pcState, h.url, otherBots.filter(o => o.host === h.url).map(o => o.bot)) }))
        .filter(h => h.bots.length),
    [keptHosts, status.url, pcState, otherBots]
  )
  // Every other live combined host's pins, listed beside this one's (each kept on this computer per host, as the
  // phone lists its other combined dashboards'), opened docked on their host with no switch. Read whether or not
  // the sheet is open, so Chats offers the sheet when only another host has pins.
  const [farPinsRevision, setFarPinsRevision] = useState(0)
  const farPins = useMemo(
    () => keptHosts.filter(h => h.state === 'live' && h.url !== status.url).flatMap(h => loadPins(h.url).map(pin => ({ ...pin, host: h.url }))),
    // farPinsRevision: a far pin unpinned or labelled reads its host's again; pinSheet: opening the sheet reads them
    // afresh, for a pin made in that host's own window meanwhile.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pinSheet, keptHosts, status.url, farPinsRevision]
  )
  const changeFarPins = (host: string, change: (current: PinnedReply[]) => PinnedReply[]) => {
    savePins(host, change(loadPins(host)))
    setFarPinsRevision(n => n + 1)
  }
  const farPinRow = (pin: PinnedReply) =>
    otherChats.find(r => r.host === pin.host && r.id === pin.chat && (r.profile ?? 'default').toLowerCase() === pin.profile.toLowerCase())
  const farPinChatTitle = (pin: PinnedReply) => cleanTitle(farPinRow(pin)?.title ?? '') || pin.chatTitle || t('Chat')
  const shownPinTitle = (pin: PinnedReply) => (pin.host ? `${farPinChatTitle(pin)} · ${hostName(pin.host)}` : pinChatTitle(pin))
  const openShownPin = (pin: PinnedReply) => {
    if (!pin.host) return openPin(pin)
    setPinSheet(null)
    // Its listed row when Chats has it (its lineage kept), opened docked at the chat's end: a docked chat takes no
    // reply to scroll to.
    const listed = farPinRow(pin)
    openOtherChat(listed ?? { host: pin.host, id: pin.chat, title: farPinChatTitle(pin), profile: pin.profile === 'default' ? undefined : pin.profile, pinned: false })
  }
  const ring = rings.ringing.at(-1)
  // The wake phrase: heard offline while Conduit is connected and showing, never during a call or a ring.
  const [wakeRevision, setWakeRevision] = useState(0)
  useEffect(() => {
    const changed = () => setWakeRevision(n => n + 1)
    window.addEventListener(WAKE_EVENT, changed)
    return () => window.removeEventListener(WAKE_EVENT, changed)
  }, [])
  const [showing, setShowing] = useState(() => document.visibilityState === 'visible')
  useEffect(() => {
    const changed = () => setShowing(document.visibilityState === 'visible')
    document.addEventListener('visibilitychange', changed)
    return () => document.removeEventListener('visibilitychange', changed)
  }, [])
  const wakeList = useMemo(
    () => wakeBindings(wakeProfiles(status.url ?? ''), glowBots.map(bot => bot.name)),
    // wakeRevision: Settings changed the phrases.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [status.url, glowBots, wakeRevision]
  )
  const wakePhrases = connected && showing && !calling && !dockedCalling && !windowCalling && !ring && wakeList.length ? JSON.stringify(wakeList.map(b => b.phrase)) : ''
  useEffect(() => {
    window.conduit.wake.listen(wakePhrases ? (JSON.parse(wakePhrases) as string[]) : null)
  }, [wakePhrases])
  useEffect(() => () => window.conduit.wake.listen(null), [])
  // The model copies an earlier version left in IndexedDB (issue 1462) go when Conduit opens, the wake phrase on or
  // off, and again when the model is replaced or removed. Not mid-download: the kept one is changing.
  useEffect(() => {
    const prune = (copy: string | null | undefined) => void pruneWakeModelCopies(copy ?? null).catch(() => undefined)
    void window.conduit.wake.modelCopy().then(prune, () => undefined)
    return window.conduit.wake.onModels(state => {
      if (!state.downloading) prune(state.copy)
    })
  }, [])
  // A phrase heard: voice on its profile, in a new chat or the one it continues, once that chat is open.
  const wakeCall = useRef<{ id: string | null; profile: string } | null>(null)
  useEffect(() => {
    const pending = wakeCall.current
    if (!pending || section !== 'chats' || selected.id !== pending.id || !sameProfile(selected.profile, pending.profile)) return
    wakeCall.current = null
    startCallHere()
  }, [selected.id, selected.profile, section])
  const heardWake = useRef<(binding: WakeBinding) => void>(() => undefined)
  heardWake.current = binding => {
    if (calling || dockedCalling || windowCalling) return
    const id = binding.fresh ? null : wakeChat(binding.profile, selected, list.rows)
    if (section === 'chats' && selected.id === id && sameProfile(selected.profile, binding.profile)) {
      startCallHere()
      return
    }
    wakeCall.current = { id, profile: binding.profile }
    const row = id ? list.rows?.find(r => r.id === id) : undefined
    setSelected(id ? { id, profile: binding.profile, title: row?.title } : { id: null, profile: binding.profile, draft: ++draftCount.current })
    setSection('chats')
  }
  const wakeListRef = useRef(wakeList)
  wakeListRef.current = wakeList
  useEffect(
    () =>
      window.conduit.wake.onHeard(index => {
        const binding = wakeListRef.current[index]
        if (binding) heardWake.current(binding)
      }),
    []
  )
  // A far ring's answered chat opens docked; its page starts the call on its own host/profile with the ring's opening.
  useEffect(() => {
    if (!dockedRingCall) return
    if (dockedCalling) {
      setDockedRingCall(null)
      return
    }
    const expiresAt = dockedRingCall.start.expiresAt
    if (Date.now() >= expiresAt) {
      setDockedRingCall(null)
      return
    }
    if (!dockedChat) {
      const timer = window.setTimeout(() => setDockedRingCall(null), Math.max(0, expiresAt - Date.now()))
      return () => window.clearTimeout(timer)
    }
    if (dockedChat.host !== dockedRingCall.host || dockedChat.id !== dockedRingCall.id || !sameProfile(dockedChat.profile, dockedRingCall.profile)) {
      setDockedRingCall(null)
      return
    }
    let stopped = false
    let timer: number | undefined
    const attempt = () => {
      if (stopped) return
      if (Date.now() >= expiresAt) {
        setDockedRingCall(null)
        return
      }
      void tellDockedLiveCall(dockedFrame.current, dockedRingCall.start)
      timer = window.setTimeout(attempt, 250)
    }
    attempt()
    return () => {
      stopped = true
      if (timer) window.clearTimeout(timer)
    }
  }, [dockedRingCall, dockedChat, dockedCalling])
  // Settings' Try a test call confirms itself: said aloud, or shown when this computer has no voice to say it with.
  // A test ring held back by a call here is shown only, never spoken over the call (desktop issue 2057).
  const confirmTestRing = (call: Ring, line: string, spoken: boolean) => {
    const show = () => {
      // Not showNotification: it answers the ring the user just took, so it asks for no attention. It plays the picked sound, as every notification does.
      if (typeof Notification !== 'undefined') {
        const sounded = withNotificationSound({ body: line, tag: `test-${call.id}` }, loadNotificationSound())
        const n = new Notification(t('Try a test call'), sounded.options)
        trackNotification(n, { tag: `test-${call.id}`, kind: 'other', host: statusUrlRef.current ?? '', profile: call.profile, shownAt: Date.now() })
        if (sounded.plays && Notification.permission === 'granted') playNotificationSound(sounded.plays)
      }
    }
    if (spoken && computerCanSpeak()) void speakOnComputer(line).done.catch(show)
    else show()
  }
  const answerRing = (call: Ring) => {
    // Answering here settles the ring on its own host and profile at once, and remembers it across a reconnect.
    rings.answer(call)
    // Settings' Try a test call: no chat to open, nothing for Hermes to hear. It says calls ring here.
    if (isTestRing(call.sessionIds)) {
      confirmTestRing(call, testCallSpokenLine(call.name || 'Hermes'), true)
      return
    }
    window.conduit.window.show()
    const target = ringChatTarget(call, statusUrl, list.rows ?? [], otherChats ?? [])
    if (!target.id) return
    if (target.far && target.host) {
      const chat = farChatWindow({ host: target.host, id: target.id, profile: target.profile, title: target.title })
      // A chat window of its own can't run the call: close it and dock the chat here as Open in Main Window does.
      if (chatWindowIdsRef.current.includes(target.id)) {
        window.conduit.closeChatWindows([target.id])
        openDocked(chat, true)
      } else {
        openDocked(chat)
      }
      setDockedRingCall({
        host: target.host,
        id: target.id,
        profile: target.profile,
        title: target.title,
        start: { ringId: call.id, scheduled: call.scheduled, brief: ringBrief(call), expiresAt: Date.now() + DOCKED_CALL_TTL_MS }
      })
      return
    }
    const id = target.id
    const profile = target.profile
    if (selected.id === id && section === 'chats' && sameProfile(selected.profile, profile)) {
      if (!calling) {
        startCallHere(call)
      }
      return
    }
    answeredCall.current = { id, ring: call }
    setSelected({ id, profile, title: target.title })
    setSection('chats')
  }
  // A call from Hermes during a call here doesn't ring over it: it's missed at once (ringMissedWhileBusy).
  const inCall = calling || dockedCalling || windowCalling
  const missedRing = ringMissedWhileBusy(ring, inCall)
  const missBusyRing = useRef<(call: Ring) => void>(() => undefined)
  missBusyRing.current = call => {
    // Settings' Try a test call is confirmed, not dropped without a word, when a call here held its ring back (issue 2057).
    const line = heldTestRingLine(call, inCall)
    if (line) {
      rings.dismiss(call)
      // Shown by notification only, and a ring the user never took: it follows the Notifications setting as every
      // other unsolicited notification does (desktop issue 2057 review).
      if (notificationsEnabled()) confirmTestRing(call, line, false)
    } else declineRing(call, true)
  }
  useEffect(() => {
    if (missedRing) missBusyRing.current(missedRing)
  }, [missedRing?.id])
  const missedChat = useRef<(call: Ring) => OpenChatRequest | null>(() => null)
  const declineRing = (call: Ring, missed: boolean) => {
    rings.dismiss(call)
    // A test ring declined or missed leaves no missed call and tells Hermes nothing: no chat has it.
    if (isTestRing(call.sessionIds)) return
    // A miss is the iPhone's to report (it may still be answered there), unless no iPhone is paired; a decline is the user's, from here.
    if (!missed) declineOnHost(call)
    else if (call.reportsMiss) declineOnHost(call, 'missed')
    if (missed && notificationsEnabled() && typeof Notification !== 'undefined') {
      const n = showNotification(call.name ? t('Missed call from {name}', { name: call.name }) : t('Missed call from Hermes'), {
        body: call.body || call.reason,
        tag: `missed-${call.id}`
      }, missedChat.current(call))
      trackNotification(n, { tag: `missed-${call.id}`, kind: 'other', sessionIds: call.sessionIds, host: statusUrlRef.current ?? '', profile: call.profile, shownAt: Date.now() })
      n.onclick = () => {
        // By way of the main process, as a reply's click: this screen may have gone with its dashboard.
        const chat = missedChat.current(call)
        if (chat) window.conduit.openChat(chat)
        else {
          window.conduit.window.show()
          showDashboard()
        }
      }
    }
  }
  /** A missed call's chat, on the dashboard it rang on. */
  missedChat.current = call => {
    const target = ringChatTarget(call, statusUrl, list.rows ?? [], otherChats ?? [])
    return target.id ? { storedId: target.id, profile: target.profile, title: target.title, host: target.host ?? statusUrl } : null
  }
  // While an update started here has Hermes away, the banner follows it instead of a bare "reconnecting".
  const hostUpdate = useHostActions(status.url ?? '').update
  // A downloaded Conduit update waits for a restart: Settings' rail button says so with a dot.
  const [appUpdate] = useAppUpdate()
  const updateAway = updateBanner(hostUpdate)
  useEffect(() => {
    if (connected && status.url) hostReachable(status.url)
  }, [connected, status.url, hostUpdate.kind])
  // The backdrop glows in the open chat's agent's color, and elsewhere in the profile in use's.
  const glowOf = useGlowColors(glowBots, status.url ?? '')
  const roomChatsServed = roomInvites.capabilities.includes(ROOM_CHATS_CAPABILITY)
  // Files in rooms with other people's agents go through the plugin, which reads their pictures back.
  const roomFilesStored = roomInvites.capabilities.includes(ROOM_FILES_CAPABILITY)
  const roomFilePictures = roomInvites.capabilities.includes(ROOM_FILE_PICTURES_CAPABILITY)
  /** The plugin reads back a stored room file of any type (`room-file-reads`), so a sent file's chip opens it. */
  const roomFileReads = roomInvites.capabilities.includes(ROOM_FILE_READS_CAPABILITY)
  const roomChoicesServed = roomInvites.capabilities.includes(ROOM_RULES_CAPABILITY)
  // What Hermes waits on in each bot's profile: its confirmations, and rooms' and linked people's asks.
  const presentProfiles = useMemo(() => (roster.bots?.length ? roster.bots.map(b => b.name) : ['default']), [roster.bots])
  const presented = usePresented(connected, status.url ?? '', roomInvites.capabilities, presentProfiles)
  // While Conduit is in use here, the phone gets no reply pushes: this computer notifies (state/computerInUse).
  // Every profile, hidden bots' too: they keep working, and this computer notifies their replies.
  const inUseProfiles = useMemo(
    () => [...new Set([...presentProfiles, ...(roster.hidden ?? []).map(b => b.name)])],
    [presentProfiles, roster.hidden]
  )
  useComputerInUse(connected, status.url ?? '', inUseProfiles)
  const shownConfirm = presented.waiting[0]
  // A new room invite, and an ask Hermes waits on while the window isn't in front, as the phone's pushes.
  const inviteIds = roomInvites.loaded ? roomInvites.invites.filter(i => i.status === 'waiting' && !i.removed).map(i => i.id).join('\n') : null
  useEffect(() => {
    if (inviteIds === null || !status.url) return
    const fresh = newlyArrived(`conduit.notified.invites.${status.url}`, inviteIds ? inviteIds.split('\n') : [])
    if (!fresh.length || !notificationsEnabled() || typeof Notification === 'undefined') return
    for (const id of fresh) {
      const invite = roomInvites.invites.find(i => i.id === id)
      if (!invite) continue
      const spec = inviteNotification(invite)
      const n = showSpec(spec)
      trackNotification(n, { tag: spec.tag, kind: 'other', host: statusUrlRef.current ?? '', shownAt: Date.now() })
      n.onclick = () => {
        window.conduit.window.show()
        showDashboard()
        setOpenInvite(id)
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inviteIds, status.url])
  const askedAbout = useRef(new Set<string>())
  useEffect(() => {
    for (const item of presented.waiting) {
      if (askedAbout.current.has(item.prompt.id)) continue
      askedAbout.current.add(item.prompt.id)
      if (document.hasFocus() || !notificationsEnabled() || typeof Notification === 'undefined') continue
      const spec = askNotification(item.prompt, askerLine(item.prompt))
      const n = showSpec(spec)
      trackNotification(n, {
        tag: spec.tag,
        kind: 'waiting',
        sessionIds: item.prompt.sessionId ? [item.prompt.sessionId] : [],
        requestId: item.prompt.id,
        host: statusUrlRef.current ?? '',
        profile: item.profile,
        shownAt: Date.now()
      })
      n.onclick = () => {
        window.conduit.window.show()
        showDashboard()
      }
    }
  }, [presented.waiting])

  // Reading a chat on screen (a selection/open or the window coming into view/focus) closes its finished-turn
  // notifications and tells the host plugin, once per chat-open. Unrelated recomputes (waiting rows, reconnect)
  // and a hidden/unfocused window neither close notifications nor report.
  const reportedRead = useRef('')
  const reportingRead = useRef('')
  const readContext = useRef({
    section,
    dockedChat,
    selected,
    chat,
    waitingRows: waiting.rows,
    connected,
    host: statusUrl
  })
  readContext.current = { section, dockedChat, selected, chat, waitingRows: waiting.rows, connected, host: statusUrl }
  const readOpenChat = useCallback(async () => {
    /** The chat being read now and the ids it goes by, its notifications closed. */
    const readNow = () => {
      const ctx = readContext.current
      if (ctx.section !== 'chats' || ctx.dockedChat) return null
      if (document.visibilityState !== 'visible' || !document.hasFocus()) return null
      const base = [ctx.selected.id, ctx.chat.storedId, ctx.chat.liveId].filter((id): id is string => !!id)
      if (!base.length) return null
      const list = chatReadIds(base, ctx.waitingRows)
      closeCompletionNotificationsForSessions(list, notificationScope(ctx.host, ctx.selected.profile))
      return ctx.connected ? { ctx, list, profile: ctx.selected.profile } : null
    }
    if (!readNow()) return
    // Told once the chat is open, under the ids it settles on, rather than at each id its open learns.
    await chatsOpened()
    const reading = readNow()
    if (!reading) return
    const { ctx, list, profile } = reading
    const key = `${normalizeHost(ctx.host)}\u0000${profileKey(profile)}\u0000${ctx.selected.id ?? ''}\u0000${ctx.chat.storedId ?? ''}\u0000${ctx.chat.liveId ?? ''}`
    if (reportedRead.current === key || reportingRead.current === key) return
    reportingRead.current = key
    const ok = await reportNotificationRead(profile, list, ctx.host)
    if (reportingRead.current === key) {
      reportingRead.current = ''
      if (ok) reportedRead.current = key
    }
  }, [])
  useEffect(() => {
    reportedRead.current = ''
    reportingRead.current = ''
  }, [section, dockedChat, selected.id, selected.profile, chat.storedId, chat.liveId, statusUrl])
  useEffect(() => {
    void readOpenChat()
  }, [readOpenChat, section, dockedChat, selected.id, selected.profile, chat.storedId, chat.liveId, statusUrl, connected])
  useEffect(() => {
    const onFocus = () => void readOpenChat()
    const onVisible = () => {
      if (document.visibilityState === 'visible') void readOpenChat()
    }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [readOpenChat])

  // Waiting notifications the current requests, confirmations and waiting list no longer hold are closed.
  const reconcileWaiting = useCallback(() => {
    if (!connected) return
    const ids = waitingListIds({
      requests,
      presented: presented.served ? presented.waiting : [],
      waitingRows: waiting.available ? waiting.rows : undefined
    })
    reconcileWaitingNotifications(ids, { loaded: true, scope: { host: normalizeHost(statusUrl) } })
  }, [connected, requests, presented.served, presented.waiting, waiting.available, waiting.rows, statusUrl])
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
  // Remote clears from the plugin's profile-scoped log close matching local notifications.
  useNotificationClears(connected, status.url ?? '', {
    profiles: ringHosts[0]?.profiles ?? [''],
    onWaitingClear: () => reconcileWaitingRef.current()
  })

  /** A room's private chat with one of your agents: kept, or made and told its room; Wrap Up asks it for notes once it's open. */
  // Counts every move to another chat, section or room (one room to another in the room pane too), so a
  // room's chat that opens late can tell the user moved on.
  const roomChatNavigation = useRef(0)
  useEffect(() => {
    roomChatNavigation.current += 1
  }, [selected.id, section, openRoom?.roomId, shownCopy?.id, dockedRoom?.host, dockedRoom?.id])
  const openRoomChatWith = useCallback(
    async (room: Room, agent: RoomChatAgent, wrapUp: boolean) => {
      const at = roomChatNavigation.current
      const opened = await openRoomChatHere(room.roomId, room.name, agent.profile, status.sessionAuthority === true)
      // Wrap Up's ask goes once that chat is open, now or when they open it from the list.
      if (wrapUp) askWhenOpen({ text: wrapUpPrompt(), storedId: opened.chatId, profile: agent.profile })
      // Moved on while it opened (a gone chat's replacement takes a while): it waits in the list, and
      // nothing is pulled over where they went (hermes-conduit #3323's viewport fence).
      if (roomChatNavigation.current !== at) {
        list.refresh()
        return
      }
      setSelected({ id: opened.chatId, profile: agent.profile, title: opened.title })
      setSection('chats')
      list.refresh()
    },
    [status.sessionAuthority, list]
  )
  const roomLooks = useRoomLooks(connected, status.url ?? '', roomInvites.capabilities, roster.bots, glowOf)
  const personPicture = useMemo<PersonPicture>(
    () => ({ served: roomLooks.served, picture: roomLooks.you, saving: roomLooks.youSaving, set: roomLooks.setYou }),
    [roomLooks.served, roomLooks.you, roomLooks.youSaving, roomLooks.setYou]
  )
  // How the rooms over Links look: Bots Home's, or the open one's, each read at most every 30 s while the window shows.
  const looksRooms = useMemo(() => {
    if (!botsListShown && !chatListShown) return { ids: [], over: [] }
    // The listed rooms over Links, and the open one's.
    const hosted = (groupRooms.rooms ?? []).filter(r => r.linked).map(r => r.roomId)
    const ids = new Set([...hosted, ...roomCopies.copies.map(c => c.roomId)])
    const over = new Set(roomCopies.copies.filter(isOver).map(c => c.roomId))
    if (section === 'room' && shownCopy) ids.add(shownCopy.roomId)
    if (section === 'room' && !shownCopy && openRoom?.members.some(m => m.peer)) ids.add(openRoom.roomId)
    return { ids: [...ids], over: [...over] }
  }, [botsListShown, chatListShown, section, shownCopy, openRoom, groupRooms.rooms, roomCopies.copies])
  const looksKey = `${looksRooms.ids.join(',')}|${looksRooms.over.join(',')}`
  const readLooks = roomLooks.read
  useEffect(() => {
    if (!looksRooms.ids.length) return
    const once = new Set(looksRooms.over)
    void readLooks(looksRooms.ids, once)
    return everyWhileVisible(() => void readLooks(looksRooms.ids, once), LOOKS_READ_MS)
    // The rooms are read again when the list of them changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [looksKey, readLooks])
  const glow = glowOf(section === 'chats' ? (selected.profile ?? chatProfile) : chatProfile)
  useEffect(() => {
    document.documentElement.style.setProperty('--glow', glow)
  }, [glow])
  useEffect(
    () => () => {
      document.documentElement.style.removeProperty('--glow')
    },
    []
  )
  // The window background follows the same bot as the glow: one with its own shows it, the rest the Everywhere one;
  // a room has no one bot, so it shows the Everywhere one (desktop#1265).
  const backgroundProfile = section === 'room' ? null : section === 'chats' ? (selected.profile ?? chatProfile) : chatProfile
  useEffect(() => {
    // A room shows Everywhere; a chat with no profile is the default bot's, as its glow is.
    showBackgroundOf(status.url ?? null, section === 'room' ? null : (backgroundProfile ?? 'default'))
  }, [status.url, backgroundProfile, section])
  // Bots has no page of its own (Eric, 2026-11-20): it opens the bot last opened here, else the one used most recently.
  useEffect(() => {
    if (section !== 'bots' || newBot || editingBot) {
      // Bots is showing its editor, or was left: a carried Edit Bot's hold lets go.
      botsAutoOpen.current.release()
      return
    }
    // An Edit Bot carried across a switch opens its editor in this commit; the auto-open waits for it.
    if (botsAutoOpen.current.blocks()) return
    const bots = orderedRoster ?? roster.bots
    if (!bots?.length) return
    // A bot whose Bot Chat has a window of its own stays there: opening it here would close that window.
    const here = bots.filter(b => !b.botChatId || !chatWindowIds.includes(b.botChatId))
    if (!here.length) return
    const same = (name: string | null) => here.find(b => b.name.toLowerCase() === name?.toLowerCase())
    openBot(same(lastBot.current) ?? [...here].sort((a, b) => (b.lastActive ?? 0) - (a.lastActive ?? 0))[0])
  }, [section, newBot, editingBot, orderedRoster, roster.bots, openBot, chatWindowIds])
  // Share with a guest: the hosts whose plugin keeps guests, this dashboard's and each other combined one's
  // (per-host, so a far bot's menu offers it only where its own host serves it).
  const guestShareHosts = useMemo(
    () =>
      new Set([
        ...(connected && roomInvites.capabilities.includes(GUESTS_CAPABILITY) && statusUrl ? [statusUrl] : []),
        ...keptGuestHosts,
      ]),
    [connected, roomInvites.capabilities, statusUrl, keptGuestHosts]
  )
  const showCopy = (copy: { id: string }) => {
    setOpenCopy(copy.id)
    setOpenRoom(null)
    setSection('room')
  }
  // Group chats in the chat list (desktop#2649): the Bots list's, opened with this list still beside them.
  const chatsGroups: ChatsGroupsSource = {
    groups: useMemo(
      () => listedGroups(statusUrl, { rooms: orderedRooms ?? [], copies: groupChats.copies, before: groupChats.before, after: groupChats.after }, { unread: roomFaceUnread, waiting: copiesWaiting }),
      [statusUrl, orderedRooms, groupChats, roomFaceUnread, copiesWaiting]
    ),
    openKey: !groupInChats ? null : shownCopy ? groupKey(statusUrl, 'copy', shownCopy.id) : openRoom ? groupKey(statusUrl, 'room', openRoom.roomId) : dockedRoom ? groupKey(dockedRoom.host, dockedRoom.kind, dockedRoom.id) : null,
    otherBots,
    looks: roomLooks.looks,
    onOpen: ({ from }: ListedGroup) => {
      setGroupFromChats(true)
      if (from.kind === 'room') showRoom(from.room)
      else if (from.kind === 'copy') showCopy(from.copy)
      // The switch to its dashboard called off: the next group chat opened from Bots has the bots beside it.
      else void openOtherRoom(from.other).then(opens => opens || setGroupFromChats(false))
    }
  }
  const botsHomeProps: Omit<ComponentProps<typeof BotsHome>, 'side'> = {
    // The group chat being started outlives the Bots list, which goes with its section (desktop#336).
    draft: botsDraft,
    onDraft: setBotsDraft,
    botUnread: botFaceUnread,
    roomUnread: roomFaceUnread,
    onOpenAppearance: () => {
      setSection('settings')
      setAppearanceRequest(Date.now())
    },
    bots: shownRoster,
    error: roster.error,
    runningProfiles: runningProfiles,
    liveDoing: liveDoingNow ? { bot: selected.profile ?? 'default', text: liveDoingNow } : null,
    otherChatsDoing: answering,
    rooms: orderedRooms,
    canStartRooms: groupRooms.capabilities?.supported === true && connected,
    onOpen: pickBot,
    openInWindow: {
      shown: windowedBot,
      open: (bot, host = statusUrl) => {
        if (!bot.botChatId) return
        // A window can't take words waiting for its Bot Chat, so it opens here with them.
        if (host === statusUrl && botAskWaits(bot)) return openBot(bot)
        // The Bot Chat on screen goes by the id it has now, which the roster can be a read behind on.
        const here = host === statusUrl && selected.botChat && sameBotProfile(selected.profile, bot.name)
        void popOut({ id: (here && chat.storedId) || bot.botChatId, profile: bot.name, title: bot.title, author: bot.title, botChat: true, host })
      }
    },
    onOpenRoom: showRoom,
    onCreateRoom: groupRooms.create,
    // Beside a chat or a group chat, Edit Bot and New Bot open on Bots, and closing goes back.
    onEdit: connected ? editBot : undefined,
    shareWithGuest: connected ? {
      hosts: guestShareHosts,
      open: (bot, host = statusUrl) => {
        const client = host === statusUrl
          ? ownerClient(host, shownHostHttp(host), roomInvites.capabilities)
          : ownerClient(host, keptGateway(host).http)
        setGuestShare({ id: bot.name, name: bot.title, host, client, openedOn: statusUrl })
      },
    } : undefined,
    hidden: roster.hidden,
    onNewBot: connected ? newBotFromSide : undefined,
    onAction: connected ? botAction : undefined,
    notice: botNotice,
    onDismissNotice: () => setBotNotice(null),
    invites: roomInvites.rows,
    onOpenInvite: invite => setOpenInvite(invite.id),
    drafts: roomDrafts.rows,
    onOpenDraft: draft => setOpenDraft(draft.id),
    roomLooks: roomLooks.looks,
    otherBots: otherBots,
    otherWork: otherBotWork,
    badgeFor: badgeFor,
    onOpenOther: openOtherBot,
    onOpenWork: (tile, chat) => openWork({ host: tile.host, profile: tile.bot.name, botName: tile.bot.title, sessionId: chat.sessionId, title: chat.title }, true),
    // Its Work list opens beside its chat on screen (the Bot Chat or a workstream's), or beside its Bot Chat, opened first.
    onAllWork: tile => {
      if (!tile.own) {
        if (dockedChat && dockedChat.host === tile.host && sameProfileAs(dockedChat.profile, tile.bot.name)) {
          // The same page, asked by its address; the words it was opened with are in its box already.
          const { draft: _draft, ...here } = dockedChat
          openDocked({ ...here, work: Date.now() }, docked?.fromWindow, true)
        } else openOtherBot({ host: tile.host, bot: tile.bot }, Date.now())
        return
      }
      if (section !== 'chats' || dockedChat || !workHere || !sameBotProfile(selected.profile, tile.bot.name)) openBot(tile.bot)
      else keepWorkBeside(null)
      openTab('work')
    },
    hostUrl: statusUrl,
    savedHosts: savedHostUrls,
    keptHostUrls: keptLiveUrls,
    mixedOrder: mixedBotOrder.order,
    onMoveMixed: mixedBotOrder.drop,
    onMoveBot: botOrder.drop,
    onMoveRoom: roomOrder.drop,
    onRoomSettings:
      connected && groupRooms.capabilities?.context === true
        ? (room: Room) => {
            setRoomSettingsFor(room.roomId)
            showRoom(room)
          }
        : undefined,
    roomDisband:
      connected && groupRooms.capabilities?.canDisband === true
        ? {
            warning: async (room: Room) => disbandWarning(room.members, await readRoomChatsKept()),
            run: async (room: Room) => groupRooms.disband(room.roomId)
          }
        : undefined,
    farFor: farFor,
    onCreateFarDraft: roomDrafts.ownBots.length ? createFarDraft : undefined,
    onNewGroup: connected && groupRooms.capabilities?.supported === true
                ? () => {
                    setNewGroupOpen(true)
                    void roomDrafts.refresh()
                    void roomDrafts.refreshPeople()
                  }
                : undefined,
    copies: groupChats.copies,
    otherRoomsBefore: groupChats.before,
    otherRoomsAfter: groupChats.after,
    otherRoomDisband: keptCanDisband.size
      ? {
          hosts: keptCanDisband,
          warning: async (host: string, room: Room) => disbandWarning(room.members, await readRoomChatsKept(host)),
          run: async (host: string, room: Room) => {
            await disbandOn(keptGateway(host), room.roomId)
            dropKeptRoom(host, room.roomId)
          }
        }
      : undefined,
    onOpenOtherRoom: openOtherRoom,
    copiesWaiting: copiesWaiting,
    onOpenCopy: showCopy,
    work: botWork,
    // Headings always; filing only while connected (the menus and drops need Edit Bot, which needs the host).
    categories: {
      order: categoryOrder.order,
      setOrder: categoryOrder.set,
      file: fileBots,
      rooms: roomCategories.rooms,
      // Filed while connected only, as bots are: the host's copy is read on each connection and wins.
      fileRoom: connected ? roomCategories.file : undefined,
      refileRooms: connected ? (old: string, to: string | null) => roomCategories.set(refilingRooms(roomCategories.rooms, old, to)) : undefined
    },
  }

  /** The group chat on screen: beside the bots, or beside the chat list it was opened from. */
  const groupPane =
    section !== 'room' ? null : shownCopy && shownCopyRoom ? (
      <RoomView
        key={shownCopy.id}
        room={shownCopyRoom}
        readsStoredFiles={roomFilePictures && roomInvites.capabilities.includes(ROOM_FILES_LINKED_CAPABILITY)}
        opensStoredFiles={roomFileReads && roomInvites.capabilities.includes(ROOM_FILES_LINKED_CAPABILITY)}
        people={{ canSetChoices: roomChoicesServed, freeBusy: roomInvites.freeBusy, canLeave: roomCopies.canLeave, onChanged: () => void roomCopies.refresh() }}
        looks={roomLooks.looks[shownCopy.roomId]}
        onOpenRoomChat={roomChatsServed ? (agent, wrapUp) => openRoomChatWith(shownCopyRoom, agent, wrapUp) : undefined}
        bots={roster.bots ?? []}
        rosterNames={rosterAll.map(b => b.name)}
        connected={connected}
        canStop={false}
        canAttach={false}
        copy={shownCopy}
        onRefreshCopies={roomCopies.refresh}
        canPostInCopy={roomCopies.canPost}
        copyApprovals={shownCopyApprovals}
        copyAnswers={roomCopies.answers}
        onAnswerCopyApproval={(approval, choice) => void roomCopies.answer(approval, choice)}
        onLeaveCopy={
          canLeaveCopy(shownCopy, roomCopies.canLeave)
            ? async () => {
                const kind = await roomCopies.leave(shownCopy)
                void roomInvites.refresh()
                return kind
              }
            : undefined
        }
        onDeleteCopy={
          roomCopies.canForget
            ? async () => {
                const invite = roomInvites.invites.find(i => i.id === shownCopy.id)
                await roomCopies.remove(shownCopy, invite)
                // Its invite, ended, would take its tile back.
                if (invite) void roomInvites.remove(invite)
                setOpenCopy(null)
                leaveGroup()
              }
            : undefined
        }
      />
    ) : dockedRoom && !openRoom && !shownCopy ? (
      <main className="docked-chat docked-room" aria-label={dockedRoomListed ? (dockedRoomListed.kind === 'room' ? dockedRoomListed.room.name : copyRoom(dockedRoomListed.copy).name) : dockedRoom.title}>
        <DockedRoomFrame key={`${dockedRoom.host}\u0000${dockedRoom.kind}\u0000${dockedRoom.id}`} room={dockedRoom} onClosed={closeDockedRoom} />
      </main>
    ) : openRoom ? (
      <RoomView
        key={openRoom.roomId}
        room={openRoom}
        storesFiles={roomFilesStored}
        people={{
          canSetChoices: roomChoicesServed,
          freeBusy: roomInvites.freeBusy,
          canLeave: roomInvites.capabilities.includes(ROOM_LEAVE_CAPABILITY),
          onChanged: () => groupRooms.refresh()
        }}
        readsStoredFiles={roomFilePictures}
        opensStoredFiles={roomFileReads}
        looks={roomLooks.looks[openRoom.roomId]}
        onOpenRoomChat={roomChatsServed ? (agent, wrapUp) => openRoomChatWith(openRoom, agent, wrapUp) : undefined}
        bots={roster.bots ?? []}
        rosterNames={rosterAll.map(b => b.name)}
        connected={connected}
        canStop={groupRooms.capabilities?.canStop === true}
        canAttach={groupRooms.capabilities?.attachments === true}
        canEditSettings={groupRooms.capabilities?.context === true}
        openSettingsRequest={roomSettingsFor === openRoom.roomId}
        onSettingsRequestHandled={() => setRoomSettingsFor(null)}
        canContinueDiscussions={groupRooms.capabilities?.canContinue === true}
        canApprove={groupRooms.capabilities?.canApprove === true}
        onSeen={seeOpenRoomLog}
      />
    ) : null
  // A group chat gone from its list (a copy deleted on another device) gives the chat back, not an empty pane.
  const groupGone = groupInChats && !groupPane
  useEffect(() => {
    if (groupGone) leaveGroup()
  }, [groupGone, leaveGroup])

  // The command palette's rows (⌘K), from what this window knows now; the palette keeps the list it opened with.
  const paletteItems = (): PaletteItem[] => {
    const mac = window.conduit.platform === 'darwin'
    const items: PaletteItem[] = []
    const addAction = (id: MenuAction, title: string, keywords = '') => {
      items.push({ key: `action:${id}`, group: 'commands', title, glyph: glyphs(id, mac), keywords, run: () => runShortcut.current(id) })
    }
    addAction('new-chat', t('New Chat'), 'new chat start')
    addAction('new-window', t('New Window'), 'window hermes')
    addAction('search', t('Search'), 'find chats messages')
    addAction('stop', t('Stop'), 'stop cancel halt')
    addAction('record', t('Record'), 'record voice dictate microphone')
    addAction('toggle-sidebar', t('Show or Hide Sidebar'), 'sidebar list')
    if (workbenchOn) addAction('toggle-workbench', t('Show or Hide Workbench'), 'workbench code terminal')
    addAction('toggle-side-panel', t('Show or Hide Side Panel'), 'side panel files browser')
    addAction('text-bigger', t('Make Text Bigger'), 'text size larger zoom')
    addAction('text-smaller', t('Make Text Smaller'), 'text size smaller zoom')
    addAction('text-normal', t('Make Text Normal Size'), 'text size normal reset')
    addAction('shortcuts', t('Keyboard Shortcuts'), 'shortcuts keys sheet')
    for (const target of visiblePinnedRail) {
      items.push({ key: `go:${target}`, group: 'go', title: sectionTitle(target), keywords: `go to ${target}`, run: () => selectRailSection(target) })
    }
    items.push({ key: 'go:settings', group: 'go', title: t('Settings'), glyph: glyphs('settings', mac), keywords: 'settings preferences', run: () => runShortcut.current('settings') })
    for (const row of listedRows ?? []) {
      const title = cleanTitle(row.title ?? '')
      if (!title) continue
      items.push({ key: `chat:${row.profile ?? ''}:${row.id}`, group: 'chats', title, keywords: row.preview ?? '', run: () => selectRow(row) })
    }
    for (const bot of roster.bots ?? []) {
      items.push({
        key: `bot:${bot.name}`,
        group: 'bots',
        title: bot.title ?? bot.name,
        subtitle: `${t('Agent')} · ${bot.name}`,
        keywords: `bot ${bot.name}`,
        run: () => openBot(bot)
      })
    }
    const settingAvailability = { url: Boolean(status.url), hosts: status.hosts?.length ?? 0, links: linksServed, directory: directoryServed, mac: window.conduit.platform === 'darwin' }
    for (const entry of settingsIndex()) {
      if (!settingAvailable(entry, settingAvailability)) continue
      const page = entry.page === 'main' ? t('Settings') : SETTINGS_PAGES[entry.page].title()
      items.push({
        key: `setting:${entry.id}`,
        group: 'settings',
        title: entry.label,
        subtitle: page,
        keywords: [entry.section, page, ...(entry.terms ?? [])].filter(Boolean).join(' '),
        run: () => {
          setSection('settings')
          setSettingRequest({ id: entry.id, n: Date.now() })
        }
      })
    }
    for (const command of pluginCommands($contributions.get(), reservedCombos(mac), mac)) {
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

  return (
    <GlowContext.Provider value={glowOf}>
      {farPcHosts.map(h => <FarPcControl key={h.host} host={h.host} hostName={hostName(h.host)} bots={h.bots} state={pcState} />)}
      {/* The chat a call belongs to, kept live while another chat or section is on screen. */}
      {callTarget && !callTargetSelected ? (
        <CallChatBridge
          target={callTarget}
          host={status.url ?? ''}
          sessionAuthority={status.sessionAuthority === true}
          connected={connected}
          onData={onCallBridgeData}
          onCreated={onCallChatCreated}
        />
      ) : null}
      {shownConfirm && !ring ? (
        <ConfirmPanel
          key={shownConfirm.prompt.id}
          item={shownConfirm}
          more={presented.waiting.length - 1}
          onAnswer={(outcome, text) => presented.answer(shownConfirm, outcome, text)}
          onEdit={
            shownConfirm.prompt.sessionId
              ? () => {
                  // Hermes hears the user wants changes; the chat opens with the preview to rework and send.
                  presented.answer(shownConfirm, 'edit')
                  setSelected({ id: shownConfirm.prompt.sessionId, profile: shownConfirm.profile === 'default' ? undefined : shownConfirm.profile })
                  setSection('chats')
                  setQuote(prefillRequest(shownConfirm.prompt.preview, botTitle))
                }
              : undefined
          }
        />
      ) : null}
      {ring && !inCall ? (
        <IncomingCall
          key={ring.id}
          ring={ring}
          bot={
            ring.host && ring.host !== statusUrl
              ? otherBots.find(o => o.host === ring.host && sameProfileAs(o.bot.name, ring.profile))?.bot
              : roster.bots?.find(b => sameProfileAs(b.name, ring.profile))
          }
          chat={
            isTestRing(ring.sessionIds)
              ? ''
              : ((ring.host && ring.host !== statusUrl
                  ? otherChats.find(r => r.host === ring.host && ring.sessionIds.includes(r.id))?.title
                  : (list.rows ?? []).find(r => ring.sessionIds.includes(r.id))?.title) ?? ring.title)
          }
          onAnswer={() => answerRing(ring)}
          onDecline={missed => declineRing(ring, missed)}
        />
      ) : null}
      {/* Only an update started here has a banner while Hermes is away; otherwise the dashboard button says so. */}
      {status.phase !== 'open' && updateAway ? (
        <div className="banner" role="status">
          {updateAway === 'updating' || updateAway === 'restarting' ? <Spinner /> : <span className="dot warn" />}
          {updateAwayText(updateAway)}
          {status.phase === 'reconnecting' ? <button onClick={() => void window.conduit.reconnect()}>{t('Try now')}</button> : null}
          {status.phase === 'reconnecting' && status.url ? <button onClick={onRepair}>{t('Repair Connection')}</button> : null}
        </div>
      ) : null}
      <CrashReportBanner />
      <div
        className={codeRoot ? 'body code-open' : 'body'}
        style={
          {
            ...(listWidth !== null ? { '--list-width': `${listWidth}px` } : {}),
            ...(panelWidth !== null ? { '--panel-width': `${panelWidth}px` } : {}),
            '--bench-width': `${benchWidth}px`,
            '--browser-width': `${browserWidth}px`
          } as CSSProperties
        }
      >
        <SectionRail
          layout={railLayout}
          activeSection={activeRailSection}
          settingsSelected={section === 'settings'}
          showSidebarButton={(section === 'chats' || section === 'room' || section === 'bots') && listHidden}
          onShowSidebar={() => hideList(false)}
          pulseUnseen={pulse.feed?.unseen ?? 0}
          inboxUnread={inbox.unreadCount + feeds.badge}
          inboxAvailable={inboxOffered}
          pagesAvailable={pagesAvailable}
          studioOn={studioOn}
          workbenchOn={workbenchOn}
          onWorkbenchSettings={() => {
            setSection('settings')
            setSwitchRequest({ id: 'browser.workbench', n: Date.now() })
          }}
          needsCount={needsCount}
          botsUnread={botsUnreadIds.length > 0}
          chatsUnread={listUnreadIds.length > 0}
          blockedTasks={blockedTasks}
          onSelect={selectRailSection}
          onSettings={() => setSection('settings')}
          browserLine={section !== 'chats' && awayBrowsers.length ? awayBrowsers.map(awayLine).join(' · ') : undefined}
          settingsDot={updateWaits(appUpdate)}
          onChangeLayout={changeRailLayout}
          pluginPages={pluginPages}
          activePluginPath={section === 'plugin' ? pluginPath : null}
          onPluginPage={path => {
            setPluginPath(path)
            setSection('plugin')
          }}
          brand={
            <Brand
              {...brand}
              inRail
              picture={personPicture.served ? personPicture.picture : null}
              badge={status.url ? badgeFor(status.url) : null}
              onPicture={
                personPicture.served
                  ? () => {
                      setSection('settings')
                      setAppearanceRequest(Date.now())
                    }
                  : undefined
              }
            />
          }
          faces={
            (section === 'chats' || section === 'room' || section === 'bots') && listHidden && profileTiles ? (
              <RailFaces
                tiles={profileTiles}
                // Whatever chat is on screen marks its bot, as the Bots list's side does.
                open={
                  section === 'bots' && editingBot
                    ? { profile: editingBot.name }
                    : section !== 'chats'
                      ? undefined
                      : dockedChat
                      ? { profile: dockedChat.profile ?? 'default', host: dockedChat.host }
                      : { profile: selected.profile ?? 'default' }
                }
                running={runningProfiles}
                workOf={tile => (tile.own ? botWork.get(tile.bot.name) : otherBotWork.get(keptWorkKey(tile.host, tile.bot.name)))}
                badgeFor={tileBadge}
                onOpen={tile => (tile.own ? pickBot(tile.bot) : openOtherBot({ host: tile.host, bot: tile.bot }))}
              />
            ) : undefined
          }
        />
        {/* Chats stays mounted once shown, hidden while another section is open, so coming back doesn't rebuild every row and the open transcript. */}
        {chatsShown || codeRoot ? (
          <KeptPane away={section !== 'chats' && !groupInChats && !codeRoot} onShown={() => botSideScroll.opened()}>
            {/* The side pane's Agents list opens at the spot it shares with a group chat page's, which may have moved it meanwhile (desktop#256). */}
            {/* Hidden, the list stays mounted, so its search and an open project are there when it comes back. */}
            <div className={`list-keeper${chatsListMotion.present ? ' shown' : ''}`} ref={chatsListMotion.holder} hidden={!chatsListMotion.present} inert={chatsListMotion.leaving || undefined}>
              {projectsOpen ? (
                <ProjectsPane
                  host={status.url ?? ''}
                  profile={chatProfile}
                  profiles={roster.bots ?? undefined}
                  connected={connected}
                  selectedId={chat.storedId ?? selected.id}
                  onSelect={item => {
                    setSelected({ id: item.id, profile: item.profile ?? chatProfile ?? undefined, title: item.title })
                    setSection('chats')
                  }}
                  onNewChat={(folder, project) => {
                    setSelected({ id: null, profile: project.profile ?? newChatBot(), folder, draft: ++draftCount.current })
                    setSection('chats')
                  }}
                  onClose={() => setProjectsOpen(false)}
                  isUnread={projectChatUnread}
                  menuFor={projectChatMenu}
                  reloadKey={projectsChanged + turnsDone}
                  runningIds={runningIds}
                  guestChats={guestChats}
                  onHide={() => hideList(true)}
                />
              ) : botsSideShown && orderedRoster ? (
                <BotsHome
                  {...botsHomeProps}
                  side={
                    dockedChat
                      ? {
                          openProfile: dockedChat.profile ?? 'default',
                          openHost: dockedChat.host,
                          openIds: [dockedChat.id],
                          openWork: workOnScreen(otherWork.get(keptWorkKey(dockedChat.host, dockedChat.profile ?? 'default')), dockedChat)
                        }
                      : { openProfile: selected.profile ?? 'default', openIds: [selected.id, chat.storedId], openWork: workItem ? workChat(workItem) : null }
                  }
                  onHide={() => hideList(true)}
                />
              ) : (
                <ChatList
                  rows={listedRows}
                  hiddenSearchIds={hiddenSearchIds}
                  guestChats={guestChats}
                  work={workSearch}
                  pageSearch={pagesAvailable ? pageSearch : undefined}
                  error={list.error}
                  updating={list.updating}
                  ownProfileOnly={list.ownProfileOnly}
                  unread={list.unread}
                  selectedId={groupInChats ? null : (dockedChat?.id ?? chat.storedId ?? selected.id)}
                  groups={chatsGroups}
                  runningIds={runningIds}
                  waitingIds={waitingIds}
                  otherWaitingKeys={otherWaitingKeys}
                  otherRunningKeys={otherRunningKeys}
                  runningStatus={runningStatus}
                  onSelect={selectRow}
                  onOpenBeside={besideFits ? openBeside : undefined}
                  onOpenInTab={openRowInTab}
                  onOpenInWindow={row => void popOut({ id: row.id, profile: row.profile, title: row.title, botChat: row.botChat, host: (row as Partial<OtherChatRow>).host, lineageRoot: row.lineageRoot })}
                  windowIds={chatWindowIds}
                  canOpenBeside={row => row.id !== selected.id && row.id !== beside?.id && sameBotProfile(row.profile, selected.profile)}
                  onNewChat={startNewChat}
                  bots={roster.bots}
                  profile={chatProfile}
                  onProfile={pickProfile}
                  otherProfile={otherProfile}
                  onEditProfile={connected ? editBot : undefined}
                  onMoveProfile={moveProfileTile}
                  profileTiles={profileTiles}
                  tileBadge={tileBadge}
                  otherWaits={otherWaits}
                  onOtherProfile={showOtherProfile}
                  onPin={row => chatAction(row, { pinned: !row.pinned })}
                  onUnpin={row => chatAction(row, { pinned: false })}
                  onRename={(row, title) => void chatAction(row, { title })}
                  onArchive={connected ? row => changeArchived(row, true) : undefined}
                  onArchived={connected ? () => {
                    refreshGuestChats()
                    setArchivedOpen(true)
                  } : undefined}
                  marks={shownMarks}
                  onStar={row => updateMarks(current => toggleStar(current, row))}
                  onToggleRead={toggleRead}
                  isDone={chatDone.available ? isRowDone : undefined}
                  onDone={chatDone.available ? chatDone.toggle : undefined}
                  muteOf={chatMute.available ? rowMute : undefined}
                  onMute={chatMute.available ? chatMute.setMute : undefined}
                  onExport={connected ? row => void exportChat(row.id, row.profile, row.title, tell) : undefined}
                  onDelete={async row => {
                    if (await ask(`${t('Delete conversation?')}\n\n${t('This permanently deletes the conversation and cannot be undone.')}`, { confirm: t('Delete'), destructive: true }))
                      void chatAction(row, null)
                  }}
                  onProjects={() => setProjectsOpen(true)}
                  projects={projectFilter}
                  onNeedsYou={waiting.available || otherWaiting.length ? () => setSection('needs') : undefined}
                  searchScope={markHost}
                  onPinnedReplies={readablePins.length || farPins.length ? () => {
                    // Its sheet is the chat's, under a group chat opened from here.
                    setSection('chats')
                    setPinSheet({ scope: 'all' })
                  } : undefined}
                  moveTargets={moveTargets}
                  onMove={moveToProject}
                  otherRows={listedOtherChats}
                  badgeFor={badgeFor}
                  onOpenOther={selectOtherRow}
                  onPinOther={pinOtherChat}
                  combinedGroup={combinedCount === null ? null : combinedCount > 1}
                  onHide={() => hideList(true)}
                  categories={listedCategories}
                  onManageCategories={() => setManagingChatCategories(true)}
                  footer={offerIphone.shown ? <IPhoneAppCard onDone={offerIphone.done} /> : null}
                />
              )}
            </div>
            {!chatsListMotion.present ? null : (
              <ColumnDivider
                label={t('Chat list width')}
                bounds={LIST_COLUMN}
                sign={1}
                width={listWidth}
                onLive={setListLive}
                onCommit={commitList}
                onCollapse={() => hideList(true)}
              />
            )}
            {/* Over the chat, which stays as it was under it. */}
            {groupInChats ? <div className="group-pane">{groupPane}</div> : null}
            {dockedChat ? <DockedChatPane key={dockedChat.host} chat={dockedChat} frame={dockedFrame} shown={dockedShown} onMoved={closeDocked} onPalette={openPalette} onCall={setDockedCalling} /> : null}
            {/* Kept while another dashboard's chat is docked over it, so coming back to it doesn't open it again. */}
            <main className="chat" aria-label={title || t('Chat')} ref={chatPane} inert={!!codeRoot || !!dockedChat || groupInChats} style={dockedChat ? { display: 'none' } : undefined}>
              {showsTabStrip(tabs) && !selected.botChat ? (
                <WorkspaceTabStrip tabs={tabs} label={tabLabel} showBots={tabsSpanBots} onPick={showTab} onClose={closeTab} onNewTab={newTab} />
              ) : null}
              <ChatHeader
                title={title}
                workItem={workItem}
                // A Bot Chat's work is counted on the Work tab and the panel button (Eric, 2026-11-20), not again under its name.
                subtitle={
                  workItem && workBot
                    ? {
                        text: t('{agent}’s work · {ref}', { agent: workBot.title, ref: workItem.ref }),
                        title: t('Back to {agent}', { agent: workBot.title }),
                        back: !!workBot.botChatId,
                        onClick: () => {
                          if (!workBot.botChatId) return
                          // In a window of its own, that window comes forward and this chat stays.
                          if (!picksWindow(workBot)) backToBotChat.current = workBot.botChatId
                          pickBot(workBot)
                        }
                      }
                    : undefined
                }
                call={callHeader}
                newWindow={
                  selected.id && section === 'chats'
                    ? {
                        label: t('Open in New Window'),
                        title: callHere ? t('End the call to move this chat to a window of its own') : `${t('Open in New Window')}: ${t('Moves this chat to a window of its own.')}`,
                        disabled: callHere,
                        onClick: () =>
                          void popOut({
                            id: chat.storedId ?? selected.id!,
                            profile: selected.profile,
                            title: title || undefined,
                            botChat: selected.botChat === true
                          })
                      }
                    : undefined
                }
                browser={browserBot && section === 'chats' ? browserHeaderButton(browserOpens, browserBot, { shown: browserShown, show: open => openTab(open ? 'browser' : null) }) : undefined}
                screen={
                  screenHosts[screenProfile]
                    ? { label: t("Agent's Screen"), on: screenOpen, onClick: () => window.conduit.openScreenWindow({ profile: screenProfile, botName: botTitle, ...(status.url ? { host: status.url } : {}) }) }
                    : undefined
                }
                bench={
                  workbenchOn && (chatFolder || benchShown) && section === 'chats'
                    ? {
                        label: benchShown ? t('Hide Workbench') : t('Show Workbench'),
                        title: `${benchShown ? t('Hide Workbench') : t('Show Workbench')} (${navigator.platform.startsWith('Mac') ? '⌘' : 'Ctrl+'}B)`,
                        on: benchShown,
                        onClick: () => showBench(!benchShown)
                      }
                    : undefined
                }
                panel={
                  panelTabs.length
                    ? {
                        label: shownTab && !benchShown ? t('Hide side panel') : t('Show side panel'),
                        title: `${shownTab && !benchShown ? t('Hide side panel') : t('Show side panel')} (${glyphs('toggle-side-panel', window.conduit.platform === 'darwin')})`,
                        on: !!shownTab && !benchShown,
                        onClick: togglePanel,
                        dot: workDot && shownTab !== 'work' ? workDot : null
                      }
                    : undefined
                }
                menu={headerMenu}
              />
              {/* A question the bot asked here that waits past its turn. */}
              <DockMotion chatKey={selected.id ?? 'new'}>
                <AskedQuestionBar rows={askedHere} onChanged={() => void waiting.refresh()} liveId={chat.liveId} />
              </DockMotion>
              <FileLinks.Provider value={fileLinks}>
                <ReviewChatContext.Provider value={reviewChat}>
                <CardChatContext.Provider value={cardChat}>
                <LivePagesContext.Provider value={livePagesHere}>
                <WorkLinks.Provider value={workLinkActions}>
                  <ConnectionActionsContext.Provider value={connectionActions}>
                    <LiveTranscript
                      store={transcriptStore}
                      check={check}
                      coordinatorRows={workItem?.coordinatorRows}
                      chatId={selected.id || undefined}
                      keepsPlace={keepsPlace}
                      switching={switching}
                      loading={loading}
                      error={error}
                      requests={openRequests}
                      expired={expiredQuestions}
                      profile={selected.profile}
                      author={botTitle}
                      face={chatFace}
                      onQuote={setQuote}
                      quoteDesk={quoteDesk}
                      inCall={calling || dockedCalling || windowCalling}
                      onCommand={text => void onSend(text)}
                      teammates={glowBots}
                      inboundAuthor={inboundAuthor}
                      display={chatDisplay}
                      sessionId={chat.liveId ?? undefined}
                      calls={chatCallList}
                      onOpenCall={setOpenCall}
                      followedUp={followedUp}
                      replySpeeds={replySpeeds.rows}
                      pins={pinControls}
                      onReact={chat.liveId ? reactTo : undefined}
                      onBranch={chat.liveId && !running ? branchFrom : undefined}
                      onRemoveNote={removeNote}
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
              <PanelPresence edge="pop">
                {pinSheet ? (
                  <PinnedRepliesSheet
                    pins={farPins.length ? [...readablePins, ...farPins] : readablePins}
                    open={{ profile: selectedProfile ?? selected.profile, chat: pinChat }}
                    initialScope={pinSheet.scope}
                    editing={pinSheet.editing}
                    chatTitle={shownPinTitle}
                    onOpen={openShownPin}
                    onUnpin={pin => {
                      const change = (current: PinnedReply[]) => current.filter(p => p.id !== pin.id)
                      if (pin.host) changeFarPins(pin.host, change)
                      else updatePins(change)
                    }}
                    onLabel={(pin, label) => {
                      const change = (current: PinnedReply[]) => current.map(p => (p.id === pin.id ? { ...p, label } : p))
                      if (pin.host) changeFarPins(pin.host, change)
                      else updatePins(change)
                    }}
                    onClose={() => setPinSheet(null)}
                  />
                ) : null}
              </PanelPresence>
              <PanelPresence edge="pop">
                {openCall && selected.id ? (
                  <CallTranscriptSheet
                    profile={selected.profile}
                    chatId={chatCallList.find(call => call.callId === openCall)?.chatId ?? selected.id}
                    callId={openCall}
                    onResume={!calling && connected && nextMode !== 'classic' ? call => resumeCall(openCall, call) : undefined}
                    onClose={() => setOpenCall(null)}
                  />
                ) : null}
              </PanelPresence>
              <PanelPresence edge="pop">
                {contextOpen ? (
                  <ContextPanel
                    chat={chat}
                    profile={selected.profile}
                    running={running}
                    onClose={closeContext}
                    onCompress={() => void onSend('/compress')}
                    onAllUsage={() => {
                      closeContext()
                      openUsageSettings()
                    }}
                    compressing={compressing}
                  />
                ) : null}
              </PanelPresence>
              <PanelPresence edge="pop">
                {modelOpen && canPickModel ? (
                  <ModelPicker
                    chat={chat}
                    profile={selected.profile}
                    defaultModel={defaultModel}
                    onClose={closeModel}
                    setModel={setModel}
                    setReasoning={setReasoning}
                    setSpeed={setSpeed}
                    setYolo={setYolo}
                    setApprovalMode={setApprovalMode}
                  />
                ) : null}
              </PanelPresence>
              {guideBot ? (
                <WorkstreamsGuide
                  key={`${status.url}\n${guideBot.name}\n${selected.id ?? 'new'}`}
                  pane={chatPane}
                  host={status.url ?? ''}
                  bot={{ profile: guideBot.name, title: guideBot.title, face: <BotAvatar bot={guideBot} size={50} /> }}
                  place={inBotChat ? 'botChat' : 'session'}
                  snapshot={work.snapshot}
                  atRest={
                    !!selected.id && connected && !loading && !switching && !running && !drafting && !calling && !askedHere.length && !openRequests.length && !queue.length && !takeover && !modelOpen && !contextOpen && !workBeside && !beside
                  }
                  running={running}
                  drafting={drafting}
                  workBeside={!!workBeside}
                  onDraft={text => setQuote(quoteRequest({ draft: text }))}
                  onOpenBotChat={() => pickBot(guideBot)}
                  onOpenPlugin={() => {
                    setConduitPluginRequest(n => (n ?? 0) + 1)
                    setSection('settings')
                  }}
                />
              ) : null}
              {guideBot ? <ExampleThread botName={guideBot.title} /> : null}
              {chatCall.view({
                requests: callTarget ? requests.filter(request => request.sessionId && request.sessionId === callData.liveId) : openRequests,
                everyRequest: requests,
                onSend: callTarget ? (callTargetSelected ? onSend : offScreenCallSend) : onSend
              })}
              <div className="call-elsewhere" hidden={!(calling && !callTargetSelected && callTarget)}>
                {callTarget ? (
                  <>
                    <span className="call-elsewhere-dot" />
                    <span>
                      {t('Voice call')}: {callTarget.title || t('Chat')}
                    </span>
                    <button className="link" onClick={openCallChat}>
                      {t('Open chat')}
                    </button>
                  </>
                ) : null}
              </div>
              <DockMotion chatKey={selected.id ?? 'new'}>
                <BrowserElsewhere tasks={awayBrowsers} here={browserShown ? chatBrowser.key : null} />
                <ControlDock liveId={chat.liveId} profile={selected.profile} connected={connected} pulse={controlPulse} onGoalActive={setGoalActive} />
                <BackgroundWorkDock
                  agents={delegates.agents}
                  running={running}
                  chatKey={selected.id ?? 'new'}
                  steer={delegates.steer}
                  stop={delegates.stop}
                  tail={delegates.tail}
                  processes={delegates.processes}
                  kill={delegates.kill}
                  tasks={chatTasks.tasks}
                  bots={roster.bots}
                  onTasksChanged={() => void chatTasks.refresh()}
                  onOpenTask={task => {
                    setTaskFocus(focus => ({ slug: task.board, id: task.id, n: (focus?.n ?? 0) + 1 }))
                    setSection('tasks')
                  }}
                />
                <PlanDock plan={shownPlan} running={running} chatKey={selected.id ?? 'new'} />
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
                  chatKey={selected.id ?? 'new'}
                  busyMode={running ? busyMode : undefined}
                  onSendNow={sendQueuedNow}
                  onSteer={row => giveBackQueueWords(composerDraftKey, () => steerQueued(row), botTitle)}
                  onInterrupt={row => giveBackQueueWords(composerDraftKey, () => interruptQueued(row), botTitle)}
                  onEdit={(row, text) => editQueued(row, withMentionNote(text, roster.bots, selected.profile ?? 'default'))}
                  onCancel={cancelQueued}
                  onDiscard={discardLost}
                  onResend={row => giveBackQueueWords(composerDraftKey, () => resendLost(row), botTitle)}
                />
              </DockMotion>
              <Composer
                stageFiles={petFiles}
                chooseBusyMode
                filesInterrupt={status.sessionAuthority === true}
                busyMode={busyMode}
                goalActive={goalActive}
                pluginSessions={[chat.liveId ?? '', pluginStoredId ?? '']}
                pluginPrimary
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
                project={projectChip ?? folderChip.chip}
                onSend={onSend}
                replies={predictions.replies}
                onDraftPause={predictions.askDraft}
                onDrafting={setDrafting}
                onSuggestion={text => void onSend(text, [])}
                onStop={() => void stop()}
                focusKey={selected.id ?? 'new'}
                draftKey={composerDraft}
                draftClaim={draftClaimKey}
                canAttach
                canReferenceWorkspace
                dropZone={chatPane}
                voice={calling ? undefined : { profile: selected.profile }}
                mentionBots={mentionBots}
              />
            </main>
            {benchShown && benchRoot ? (
              <ColumnDivider label={t('Workbench width')} bounds={BENCH_COLUMN} sign={-1} width={benchWidth} onLive={setBenchLive} onCommit={commitBench} />
            ) : dockedChat ? null : browserShown ? (
              <ColumnDivider label={t('Browser width')} bounds={browserBounds(browserRoom)} sign={-1} width={browserWidth} onLive={setBrowserLive} onCommit={commitBrowser} />
            ) : (artifactsOpen && selected.id) || workPanelUp || (filesOpen && chat.cwd) || shownPane || (beside && besideFits) ? (
              <ColumnDivider label={t('Side panel width')} bounds={PANEL_COLUMN} sign={-1} width={panelWidth} onLive={setPanelLive} onCommit={commitPanel} />
            ) : null}
            {/* The Workbench and the side panels slide in and out (PanelMotion.tsx). */}
            <PanelPresence edge="end">
              {workspaceRoot ? (
                <Workbench
                  root={workspaceRoot}
                  account={status.username}
                  windowChoices={windowChoices}
                  codeHost={codeRoot ? hostName(status.url ?? '') : undefined}
                  codeBotPicker={codeRoot ? codeBotPicker : undefined}
                  onResumeTerminal={codeRoot && resumeHost ? () => setResumeCode(true) : undefined}
                  waiting={benchWaiting}
                  profile={selected.profile}
                  host={status.url}
                  refreshKey={turnsDone}
                  reveal={shownReveal}
                  transcript={transcriptStore}
                  onShowStep={key => (key === null ? revealLatest(chatPane.current) : revealMessage(chatPane.current, key))}
                  onInsertPath={path => setQuote(quoteRequest({ insert: pathForDraft(path) }))}
                  onClose={() => showBench(false)}
                />
              ) : null}
            </PanelPresence>
            <PanelPresence edge="end">
            {dockedChat || benchShown ? null : artifactsOpen && selected.id ? (
              <ArtifactsPanel
                profile={selected.profile}
                sessionIds={[selected.id]}
                refreshKey={turnsDone}
                folder={chat.cwd}
                onShowInFolder={path => {
                  setArtifactsOpen(false)
                  openPath?.(path)
                }}
                onOpenChat={item => showInChat(item.sessionId, item.messageId)}
                onClose={() => setArtifactsOpen(false)}
                tabs={panelTabBar}
              />
            ) : workPanelUp ? (
              // Keyed: the list keeps its place while a workstream is open in front of it.
              [
                workBeside ? (
                  <BesideChatPane
                    key={`work:${workBeside.id}`}
                    chat={workBeside}
                    host={status.url ?? ''}
                    sessionAuthority={status.sessionAuthority === true}
                    connected={connected}
                    onBack={() => {
                      keepWorkBeside(null)
                      workWay.back()
                    }}
                    onOpenChat={() => {
                      keepWorkBeside(null)
                      setBotsSide(true)
                      setSelected({ id: workBeside.id, profile: workBeside.profile, title: workBeside.title })
                    }}
                    onOpenLinked={(sessionId, title, options) => {
                      keepWorkBeside(null)
                      if (options?.workstream) setBotsSide(true)
                      setSelected({ id: sessionId, profile: options?.profile ?? selected.profile, title, ...(options?.botChat ? { botChat: true } : {}) })
                      setSection('chats')
                    }}
                    onRevealFile={path => {
                      keepWorkBeside(null)
                      revealPanelFile(path)
                    }}
                    onOpenTask={task => {
                      setTaskFocus(focus => ({ slug: task.board, id: task.id, n: (focus?.n ?? 0) + 1 }))
                      setSection('tasks')
                    }}
                    onMoved={() => setProjectsChanged(n => n + 1)}
                    livePages={livePagesHere}
                    work={work}
                  />
                ) : null,
                workPanelUp ? (
                  <WorkPanel
                    key={`list:${selected.profile ?? 'default'}`}
                    hidden={!!workBeside}
                    profile={selected.profile}
                    botName={workBot?.title ?? 'Hermes'}
                    snapshot={work.snapshot}
                    error={work.error}
                    onReload={() => void work.reload()}
                    onAnswered={() => void waiting.refresh()}
                    openChat={{ storedId: selected.id, liveId: chat.liveId, botChat: selected.botChat === true || !!openBotChat }}
                    onReadAhead={item => readChatAhead(item.sessionId, selected.profile, statusHost)}
                    onOpenChat={item => {
                      // Beside its Bot Chat, a workstream opens in the panel's place (issue 3771).
                      if (inBotChat) {
                        workWay.opened()
                        keepWorkBeside({ id: item.sessionId, profile: selected.profile, title: shownTitle(item) })
                        return
                      }
                      // The panel is the bot tab's list of its work: its rows keep the bots beside the chat they open.
                      setBotsSide(true)
                      setSelected({ id: item.sessionId, profile: selected.profile, title: shownTitle(item) })
                    }}
                    onClose={() => setWorkOpen(false)}
                    host={status.url}
                    onChooseHelper={connected && workBot ? () => editProfile(workBot, true) : undefined}
                    tabs={panelTabBar}
                  />
                ) : null,
              ]
            ) : filesOpen && chat.cwd ? (
              <FilesPanel
                root={chat.cwd}
                profile={selected.profile}
                refreshKey={turnsDone}
                reveal={shownReveal}
                onInsertPath={path => setQuote(quoteRequest({ insert: pathForDraft(path) }))}
                onClose={() => showFiles(false)}
                tabs={panelTabBar}
              />
            ) : browserShown && browserBot ? (
              <SharedBrowserPanel bot={browserBot} tabs={panelTabBar} onClose={() => showBrowser(false)} />
            ) : shownTab === 'studio' && studioView ? (
              <StudioPanel view={studioView} host={status.url ?? ''} profile={selected.profile ?? 'default'} tabs={panelTabBar} onClose={() => setStudioPanelOpen(false)} />
            ) : shownPane ? (
              <PluginPanePanel key={shownPane.key} pane={shownPane} tabs={panelTabBar} onClose={() => setPaneOpen(null)} />
            ) : beside && besideFits ? (
              <BesideChatPane
                key={beside.id}
                chat={beside}
                host={status.url ?? ''}
                sessionAuthority={status.sessionAuthority === true}
                connected={connected}
                onSwap={swapBeside}
                onClose={() => setBeside(null)}
                onOpenInWindow={() => void popOut(beside)}
                onOpenLinked={(sessionId, title, options) =>
                  setBeside(current =>
                    current ? { id: sessionId, profile: options?.profile ?? current.profile ?? selected.profile, title } : current
                  )
                }
                onRevealFile={path => revealPanelFile(path)}
                onOpenTask={task => {
                  setTaskFocus(focus => ({ slug: task.board, id: task.id, n: (focus?.n ?? 0) + 1 }))
                  setSection('tasks')
                }}
                onMoved={() => setProjectsChanged(n => n + 1)}
                livePages={livePagesHere}
                work={work}
              />
            ) : null}
            </PanelPresence>
          </KeptPane>
        ) : null}
        {/* A group chat, New Bot and Edit Bot keep the bots beside them, as an open Bot Chat does, hidden and shown with it (its « and the rail's »). */}
        {/* Hidden, it stays mounted, so a group chat being started in it keeps its picked bots and name. */}
        {(section === 'room' && !groupInChats) || section === 'bots' ? (
          <div className={`list-keeper${botsListMotion.present ? ' shown' : ''}`} ref={botsListMotion.holder} hidden={!botsListMotion.present} inert={botsListMotion.leaving || undefined}>
            <BotsHome
              {...botsHomeProps}
              side={{ openRoomId: section === 'room' ? (shownCopy?.roomId ?? openRoom?.roomId ?? dockedRoom?.roomId) : undefined, openHost: section === 'room' && !shownCopy && !openRoom ? dockedRoom?.host : undefined, openProfile: editingBot?.name }}
              onHide={() => hideList(true)}
            />
          </div>
        ) : null}
        {liveShare ? (
          <ShareWithGuestSheet
            bots={
              liveShare.host !== statusUrl
                ? otherBots.filter(o => o.host === liveShare.host).map(o => ({ id: o.bot.name, name: o.bot.title }))
                : (roster.bots ?? []).map(b => ({ id: b.name, name: b.title }))
            }
            bot={liveShare}
            owner={readLinkName() || null}
            client={liveShare.client}
            onClose={() => setGuestShare(null)}
          />
        ) : null}
        {section === 'code' ? (
          codeRoot ? null : workbenchOn && resumeHost ? (
            <CodeTerminalResume
              key={JSON.stringify([resumeHost, status.username, codeBot ?? selected.profile ?? 'default'])}
              connected={connected}
              account={status.username}
              windowChoices={windowChoices}
              host={resumeHost}
              hostLabel={hostName(resumeHost)}
              profile={codeBot ?? selected.profile}
              botPicker={codeBotPicker}
              onBack={resumeCode && chatFolder ? () => setResumeCode(false) : () => selectRailSection('chats')}
              backLabel={resumeCode && chatFolder ? t('Code') : t('Chats')}
            />
          ) : (
            <main className="bench-empty" aria-label={t('Code')}>
              <Icon name="terminal" />
              <p className="meta">{loading ? t('Loading…') : t('Open a chat with a folder on this Hermes host to use the terminal.')}</p>
              <button className="secondary" onClick={() => selectRailSection('chats')}>{t('Chats')}</button>
            </main>
          )
        ) : section === 'chats' || groupInChats ? null : section === 'bots' && newBot ? (
          <NewBot
            bots={[...(roster.bots ?? []), ...roster.hidden]}
            protocol={roster.protocol}
            host={status.url}
            dashboards={newBotDashboards}
            onClose={() => setNewBot(false)}
            onCreated={(bot, introduce, warning, host) => {
              setNewBot(false)
              setBotNotice(warning)
              // Made on another combined dashboard in place: its Bot Chat opens there in place too, docked, and says
              // hello as one made here does.
              if (host) {
                // Its Bots grid and the sheet's taken names read that dashboard again now, not at the next minute's read.
                window.dispatchEvent(new Event(KEPT_BOTS_CHANGED))
                if (bot) openNewOtherBot({ host, bot }, introduce ? t('Hey, tell me about yourself!') : undefined)
                else setBotNotice([warning, t('The agent was created on {host}. Open it from Agents.', { host: hostName(host) })].filter(Boolean).join(' '))
                return
              }
              void roster.refresh()
              if (bot) {
                if (introduce) askBot(bot, t('Hey, tell me about yourself!'))
                else openBot(bot)
              }
            }}
          />
        ) : section === 'bots' && editingBot ? (
          <BotEditor key={editingBot.name} bot={editingBot} among={glowBots} host={status.url} onClose={closeBotEditor} onSaved={() => void roster.refresh()} opensHelper={editorOpensHelper} />
        ) : section === 'bots' ? null : section === 'tasks' ? (
          <Tasks
            blockedTasks={blockedTasks}
            bots={orderedRoster}
            connected={connected}
            profile={chatProfile}
            // Only the list's profile: picking one here doesn't open its chats.
            onProfile={setChatProfile}
            tiles={profileTiles}
            badgeFor={tileBadge}
            onMoveProfile={moveProfileTile}
            focus={taskFocus}
            onFocused={clearTaskFocus}
            hostBadge={host => badgeFor(host ?? status.url ?? '')}
            onOpenRun={(run, job) => {
              if (!run.id) return
              // Another dashboard's run opens docked, on its kept connection, as its chats do.
              if (run.host) {
                openDocked({ host: run.host, id: run.id, profile: run.profile ?? job.profile, title: run.title })
                return
              }
              setSelected({ id: run.id, profile: run.profile ?? job.profile, title: run.title })
              setSection('chats')
            }}
          />
        ) : section === 'inbox' ? (
          <ReportVoice.Provider value={chatProfile ?? undefined}>
            <Inbox
              connected={connected}
              available={inbox.available}
              unsupported={inbox.unsupported}
              loaded={inbox.loaded}
              loadError={inbox.loadError}
              items={inbox.items}
              profileLabel={
                inboxProfiles.length > 1
                  ? profile => inboxProfileLabel(profile, roster.bots ?? [])
                  : undefined
              }
              refreshing={inbox.refreshing}
              onRefresh={() => void inbox.refresh()}
              onOpenItem={item => {
                setSelected({ id: item.sessionId, profile: item.profile ?? chatProfile ?? undefined, title: item.jobName })
                setSection('chats')
                if (item.unread) void inbox.markRead(item.sessionId, true)
              }}
              onToggleRead={item => void inbox.markRead(item.sessionId, item.unread)}
              deleting={item => {
                const profile = item.profile ?? chatProfile ?? undefined
                const row = list.rows?.find(r => r.id === item.sessionId && sameBotProfile(r.profile, profile))
                const forget = inbox.forgetting(item.sessionId)
                return async () => {
                  // In the profile the Inbox names: a chat's row can still say one renamed since.
                  const chat = row ? { ...row, profile: profile ?? row.profile } : { id: item.sessionId, title: item.jobName, profile, pinned: false }
                  const deleted = await changeArchived(chat, null)
                  if (deleted) forget()
                  return deleted
                }
              }}
              feeds={feeds}
              dashboardUrl={status.url ?? null}
              onAskFeed={askAboutFeedReport}
            />
          </ReportVoice.Provider>
        ) : section === 'plugin' ? (
          <HermesPluginPage path={pluginPath} />
        ) : section === 'pages' ? (
          <LivePages
            connected={connected}
            stores={pageStores}
            served={livePages.own}
            farHosts={livePages.far}
            onCreatePresentation={() => {
              // A new chat with the request in its composer, unsent, as the phone's Create presentation.
              // Through newChat so a draft opened before the roster was read still takes All's one bot.
              newChat()
              setQuote(quoteRequest({ draft: PRESENTATION_PROMPT }))
            }}
          />
        ) : section === 'artifacts' ? (
          <main className="needs artifacts-section" aria-label={t('Artifacts')}>
            <div className="needs-inner">
              <ArtifactsPanel
                page
                profile={chatProfile ?? undefined}
                sessionIds={[]}
                kept={keptHosts}
                dashboards={artifactDashboards}
                otherStores={artifactOtherStores}
                onOpenOtherChat={item =>
                  openOtherChat({ host: item.dashboard, id: item.sessionId, title: item.sessionTitle ?? '', profile: item.dashboardProfile, pinned: false })
                }
                onOpenChat={item => {
                  // A bot's Bot Chat's row opens that chat in the bot's profile, as Bots opens it, also one a profile's
                  // whole list carried (All reads each profile whole, its Bot Chat with it).
                  const bot = roster.bots?.find(b => b.botChatId && b.botChatId === item.sessionId)
                  const botChat = !!item.storeBotChat || !!bot
                  setSelected({
                    id: item.sessionId,
                    profile: bot?.name ?? item.storeProfile ?? chatProfile ?? undefined,
                    title: item.sessionTitle,
                    ...(botChat ? { botChat: true } : {})
                  })
                  // With the bots beside it, as Bots opens a Bot Chat.
                  if (botChat) setBotsSide(true)
                  setSection('chats')
                  showInChat(item.sessionId, item.messageId)
                }}
              />
            </div>
          </main>
        ) : section === 'pulse' && shownPulseHost ? (
          <main className="needs pulse-page docked-pulse" aria-label={t('Pulse')}>
            {/* The chips sit over the frame on the page's own padding and column, so picking one moves nothing. */}
            <div className="docked-pulse-chips">
              <div className="needs-inner">
                <PulseHostChips chips={pulseHostChips} onPick={pickPulseHost} />
              </div>
            </div>
            <DockedPulseFrame key={shownPulseHost} host={shownPulseHost} />
          </main>
        ) : section === 'pulse' ? (
          <ReportVoice.Provider value={chatProfile ?? undefined}>
            <PulsePage
              pulse={pulse}
              onOpenChat={(target, draft) => {
                setSelected({ id: target.id, profile: target.profile, title: target.title, ...(target.botChat ? { botChat: true } : {}) })
                setSection('chats')
                if (draft) setQuote(quoteRequest({ draft }))
              }}
              onOpenBoard={() => setSection('tasks')}
              chips={pulseHostChips}
              onPickHost={pickPulseHost}
              bots={roster.bots === null ? null : glowBots}
              onReloadBots={() => void roster.refresh()}
              connected={connected}
              host={status.url}
              onAskReport={(store, text) => void askAboutFeedReport(store, text)}
            />
          </ReportVoice.Provider>
        ) : groupPane ? (
          groupPane
        ) : section === 'needs' ? (
          <NeedsYou
            requests={requests}
            waiting={waitingRows}
            otherWaiting={otherWaiting}
            badgeFor={badgeFor}
            onOpenOther={openOtherWaiting}
            listAvailable={waiting.available}
            titleFor={titleFor}
            onOpen={openWaiting}
            onOpenLive={sessionId => {
              if (sessionId === chat.liveId) setSection('chats')
            }}
            openLiveId={chat.liveId}
          />
        ) : (
          <Settings
            opensHere={page => launchInstead(page, railLayout)}
            onOpensOn={page => {
              // The page chosen to open on is pinned here too: an unpinned section opens the first pinned one instead.
              if (page !== 'settings' && railLayout.hidden.has(page)) changeRailLayout(setSectionPinned(railLayout, page, true))
            }}
            status={status}
            onAddHost={() => {
              reopenSettings()
              onAddHost()
            }}
            onEditHost={host => {
              reopenSettings()
              onEditHost(host)
            }}
            bots={(roster.bots ?? []).map(bot => ({ name: bot.name, title: bot.title }))}
            pulseBots={glowBots}
            profile={settingsProfile}
            profileTiles={profileTiles ?? []}
            tileBadge={tileBadge}
            onPickProfile={pickSettingsProfile}
            onEditProfile={connected && settingsBot ? () => editProfile(settingsBot) : undefined}
            chatScale={chatScale}
            setChatScale={setChatScale}
            onShortcuts={() => setShortcutsOpen(true)}
            appsRequest={appsRequest}
            onAppsRequestTaken={() => setAppsRequest(null)}
            modelsRequest={modelsRequest}
            onModelsRequestTaken={() => setModelsRequest(null)}
            linkRequest={linkRequest}
            onLinkRequestTaken={() => setLinkRequest(null)}
            personPicture={personPicture}
            appearanceRequest={appearanceRequest}
            onAppearanceRequestTaken={() => setAppearanceRequest(null)}
            studioOn={studioOn}
            onStudioOn={setStudioOn}
            workbenchOn={workbenchOn}
            onWorkbenchOn={setWorkbenchOn}
            switchRequest={switchRequest}
            onSwitchRequestTaken={() => setSwitchRequest(null)}
            settingRequest={settingRequest}
            onSettingRequestTaken={() => setSettingRequest(null)}
            usageRequest={usageRequest}
            onUsageRequestTaken={() => setUsageRequest(null)}
            connectionRequest={connectionRequest}
            onConnectionRequestTaken={() => setConnectionRequest(null)}
            conduitPluginRequest={conduitPluginRequest}
            onConduitPluginRequestTaken={() => setConduitPluginRequest(null)}
            onNewChatWith={
              connected
                ? draft => {
                    // A new chat's canvas: what's sent from it goes only into the chat it makes (A new chat that something waits on).
                    // In the profile the Calls page showed and edited (the resolved one, never a hidden or gone name).
                    setSelected({ id: null, profile: settingsProfile, draft: ++draftCount.current })
                    setSection('chats')
                    setQuote(quoteRequest({ draft }))
                  }
                : undefined
            }
          />
        )}
      </div>
      <PanelPresence edge="pop">{shortcutsOpen ? <ShortcutsSheet sections={visiblePinnedRail} onClose={closeShortcuts} /> : null}</PanelPresence>
      <PanelPresence edge="pop">{paletteOpen ? <CommandPalette items={paletteItems()} onClose={closePalette} /> : null}</PanelPresence>
      {archivedOpen && onChats && connected ? (
        <ArchivedChats
          host={status.url ?? ''}
          profile={chatProfile}
          visibleVoiceIds={archiveVisibleIds}
          guestChats={guestChats}
          onClose={() => setArchivedOpen(false)}
          onRestore={row => changeArchived(row, false)}
          onDelete={row => changeArchived(row, null)}
        />
      ) : null}
      {shownInvite ? (
        <RoomInviteCard
          invite={shownInvite}
          bots={roster.bots}
          freeBusy={roomInvites.freeBusy}
          onAnswer={roomInvites.answer}
          onRemove={invite => void roomInvites.remove(invite)}
          onRefresh={roomInvites.refresh}
          onClose={() => setOpenInvite(null)}
        />
      ) : null}
      {pickingProject ? <HeaderMenu menu={projectMenu} title={t('Project')} items={projectItems} /> : null}
      {folderChip.menus}
      {managingChatCategories ? (
        <ManageCategoriesSheet
          names={chatCategoryNames(listedCategories.categories)}
          onRename={name => promptRenameChatCategory(listedCategories, name)}
          onDelete={name => promptDeleteChatCategory(listedCategories, name)}
          onClose={() => setManagingChatCategories(false)}
        />
      ) : null}
      {newProjectOpen && pickingProject ? (
        <div className="shortcuts-backdrop" onClick={() => setNewProjectOpen(false)}>
          <div className="shortcuts-sheet link-sheet new-project-sheet" role="dialog" aria-modal="true" aria-label={t('New Project')} onClick={e => e.stopPropagation()}>
            <header>
              <h2>{t('New Project')}</h2>
            </header>
            <ProjectForm
              withProfile={params => (newChatProfile ? { ...params, profile: newChatProfile } : params)}
              profile={newChatProfile}
              start={folderStart(undefined, newChatProjectList)}
              onDone={project => {
                setNewProjectOpen(false)
                if (!project) return
                setNewChatTreeRead(n => n + 1)
                setProjectsChanged(n => n + 1)
                if (project.path) startIn(project.path)
              }}
            />
          </div>
        </div>
      ) : null}
      {newGroupOpen ? (
        <NewGroupChat
          bots={roster.bots ?? []}
          people={roomDrafts.people}
          ownBots={roomDrafts.ownBots}
          peopleOffered={roomDrafts.served && roomDrafts.read}
          startsUnavailable={roomDrafts.read && !roomDrafts.startsAvailable}
          canLink={roomInvites.capabilities.includes('room-links')}
          onCreateRoom={groupRooms.create}
          onCreateDraft={(name, agents, links, bring) => roomDrafts.create(name, agents, links, chatProfile ?? 'default', bring)}
          onOpenRoom={showRoom}
          onClose={() => setNewGroupOpen(false)}
        />
      ) : null}
      {shownDraft ? (
        <RoomDraftCard
          draft={shownDraft}
          rooms={groupRooms.rooms}
          onStart={roomDrafts.start}
          onWithdraw={roomDrafts.withdraw}
          onDismiss={roomDrafts.dismiss}
          onRefresh={refreshDraft}
          onOpenRoom={openDraftRoom}
          onClose={() => setOpenDraft(null)}
        />
      ) : null}
      {/* The on-screen bot's pet, floating over the window (Hermes' pets, petdex). It steps aside while this chat's
          call card shows (Chats on screen): the card's own pet stands by its bars (CallPet). */}
      {callHere && section === 'chats' ? null : dockedChat && section === 'chats' ? (
        // Another combined dashboard's chat docked in the pane: its bot's pet and line, read from that dashboard. Its
        // turn, asks and files are the docked page's, so otherwise it only stands by.
        <FloatingPet
          profile={dockedChat.profile ?? 'default'}
          host={dockedChat.host}
          botTitle={dockedChat.author ?? dockedChat.profile ?? 'Hermes'}
          activity={{}}
          requests={[]}
          needsCount={needsCount}
          onOpenNeeds={() => setSection('needs')}
          chatTitle={dockedChat.title}
          chatId={`docked\n${dockedChat.id}`}
          said={dockedSaid.get(petOutKey(dockedPetBot))}
        />
      ) : (
        <FloatingPet
          profile={selected.profile ?? chatProfile ?? 'default'}
          botTitle={chatBot?.title ?? selected.profile ?? 'Hermes'}
          activity={{ running, doing: liveDoingNow, needsYou: openRequests.length > 0, failed: lastTurnFailed }}
          requests={openRequests}
          needsCount={needsCount}
          onOpenNeeds={() => setSection('needs')}
          chatTitle={selected.title}
          chatId={petChatKey(selected, claimedDrafts.current)}
          onFiles={files => {
            // As a drop on the chat: they attach to the bot's chat on screen, shown if another section, a docked chat
            // or the archived list covers it.
            setSection('chats')
            closeDocked()
            setArchivedOpen(false)
            setPetFiles({ id: Date.now(), files })
          }}
          said={petSaid.get(petOutKey(shownPetBot))}
        />
      )}
    </GlowContext.Provider>
  )
}

/** Asks Settings for its search field (the Search shortcut while Settings shows). */
const SETTINGS_SEARCH_EVENT = 'conduit:settings-search'

/** A Settings page of rows moved off Settings home: its title and Back, as the other pages have. */
function SettingsSubpage({ title, scope, onBack, children }: { title: string; scope?: ReactNode; onBack: () => void; children: ReactNode }) {
  useMouseBack(onBack)
  return (
    <div className="pset">
      <div className="pulse-head">
        <SettingsBack onBack={onBack} />
        <h1>{title}</h1>
      </div>
      {scope}
      {children}
    </div>
  )
}

/** The page Settings showed last, opened again when Settings comes back in this window. */
let lastSettingsPage: Exclude<SettingsPage, 'main'> = 'chat'
/** The plugin's capabilities as Settings last read them, with the dashboard they're from, so a remembered People page opens again without waiting for the read. */
let lastPluginCapabilities: { url: string | undefined; capabilities: string[] } = { url: undefined, capabilities: [] }

/** Settings' scrolling pane, the same element for every page, so Back can put it where it was. */
function SettingsPane({ pane, children }: { pane: RefObject<HTMLElement | null>; children: ReactNode }) {
  return (
    <ScrollPane.Provider value={pane}>
      <main className="settings" aria-label={t('Settings')} ref={pane}>
        {children}
      </main>
    </ScrollPane.Provider>
  )
}

/** A Settings row that opens a page: the whole row is the button, its label on the left, what's inside on the right. */
function SettingsLink({ label, detail, disabled, onOpen, setting }: { label: string; detail: string; disabled?: boolean; onOpen: () => void; setting?: string }) {
  return (
    <button className="settings-link" data-setting={setting} disabled={disabled} onClick={onOpen}>
      <span className="settings-link-label">{label}</span>
      <span className="settings-link-detail">
        <span>{detail}</span>
        <Icon name="chevron" />
      </span>
    </button>
  )
}

function Settings({
  status,
  onAddHost,
  onEditHost,
  bots,
  pulseBots,
  profile,
  profileTiles,
  tileBadge,
  onPickProfile,
  onEditProfile,
  chatScale,
  setChatScale,
  onShortcuts,
  appsRequest,
  onAppsRequestTaken,
  modelsRequest,
  onModelsRequestTaken,
  linkRequest,
  onLinkRequestTaken,
  personPicture,
  appearanceRequest,
  onAppearanceRequestTaken,
  studioOn,
  onStudioOn,
  workbenchOn,
  onWorkbenchOn,
  switchRequest,
  onSwitchRequestTaken,
  settingRequest,
  onSettingRequestTaken,
  usageRequest,
  onUsageRequestTaken,
  connectionRequest,
  onConnectionRequestTaken,
  conduitPluginRequest,
  onConduitPluginRequestTaken,
  onNewChatWith,
  onOpensOn,
  opensHere
}: {
  /** The section a launch on a page opens instead here, when the rail has it unpinned. */
  opensHere: (page: LaunchPage) => RailSection | null
  /** Settings > Appearance > Open on chose a page. */
  onOpensOn: (page: LaunchPage) => void
  status: ConnectionStatus
  onAddHost: () => void
  onEditHost: (host: HostSummary) => void
  bots: { name: string; title: string }[]
  /** Every bot, hidden ones too: Pulse can run in a hidden bot's profile, and its settings name it. */
  pulseBots: readonly { name: string; title: string }[]
  profile: string
  /** Every profile Settings can switch to, every combined dashboard's included, in the Chats list's order. */
  profileTiles: readonly MixedTile[]
  tileBadge: (tile: MixedTile) => HostBadge | null
  onPickProfile: (tile: MixedTile) => void
  /** Settings > Edit profile: the profile in use, in Edit Bot. */
  onEditProfile?: () => void
  chatScale: number
  setChatScale: (scale: number) => void
  onShortcuts: () => void
  appsRequest: AppsRequest | null
  onAppsRequestTaken: () => void
  /** Settings > Models & providers for this profile, asked from Group Settings. */
  modelsRequest: ModelsRequest | null
  onModelsRequestTaken: () => void
  /** A Link invite opened from another app: Multiplayer opens it. */
  linkRequest: { url: string; at: number } | null
  onLinkRequestTaken: () => void
  /** The picture you show in rooms over Links. */
  personPicture: PersonPicture
  /** The rail brand's Your Picture asked for Appearance. */
  appearanceRequest: number | null
  onAppearanceRequestTaken: () => void
  studioOn: boolean
  onStudioOn: (on: boolean) => void
  workbenchOn: boolean
  onWorkbenchOn: (on: boolean) => void
  switchRequest: { id: string; n: number } | null
  onSwitchRequestTaken: () => void
  /** A setting the command palette picked: Settings opens on its page and lands on the row. */
  settingRequest: { id: string; n: number } | null
  onSettingRequestTaken: () => void
  /** The Context panel's All usage asked for Usage (hermes-conduit issue 3847). */
  usageRequest: number | null
  onUsageRequestTaken: () => void
  /** `/restart` asked for Connection, where Restart Gateway is (hermes-conduit issue 4292). */
  connectionRequest: number | null
  onConnectionRequestTaken: () => void
  /** The Workstreams guide asked for the Conduit plugin's page. */
  conduitPluginRequest: number | null
  onConduitPluginRequestTaken: () => void
  /** A new chat with `draft` in its composer, for the user to send (Try a test call, Have Hermes watch for this). */
  onNewChatWith?: (draft: string) => void
}) {
  const pcControlState = usePcControlState()
  const kept = useKeptHosts()
  const keptState = (url: string) => kept.find(h => h.url === url)?.state ?? null
  const [notifications, setNotifications] = useState(notificationsEnabled)
  const [readAloudOn, setReadAloudOn] = useState(readsRepliesAloud)
  const [speed, setSpeed] = useState(readAloudSpeed)
  // 'main' is Settings with no page asked for: a search's results while it holds words, else the page shown last.
  const [page, setPage] = useState<SettingsPage>('main')
  // A Hermes Desktop plugin's settings page (plugins/settingsPages.ts): the one in the pane, over `page`, and its sub-page.
  const pluginEntries = pluginSettingsPages(useValue($contributions))
  const [pluginPage, setPluginPage] = useState<{ key: string; sub: string } | null>(null)
  const pluginRequest = useValue($pluginSettingsRequest)
  useEffect(() => {
    if (!pluginRequest) return
    const asked = takePluginSettingsRequest(pluginEntries)
    if (asked) setPluginPage(asked)
  }, [pluginRequest])
  const pluginEntry = pluginPage ? (pluginEntries.find(each => each.key === pluginPage.key) ?? null) : null
  const [lastPage, setLastPage] = useState(lastSettingsPage)
  useEffect(() => {
    if (page === 'main') return
    lastSettingsPage = page
    setLastPage(page)
  }, [page])
  // Voice's own pages, Listens with and Speaks with (hermes-conduit#3724).
  const [voicePage, setVoicePage] = useState<'listens' | 'speaks' | null>(null)
  useEffect(() => setVoicePage(null), [page])
  // Back from a page lands where Settings was, on the row it was opened from.
  const pane = useRef<HTMLElement>(null)
  // The sidebar and the pane: a search's profile result lands on the sidebar's picker.
  const root = useRef<HTMLDivElement>(null)
  // Multiplayer shows while the host's plugin keeps Links.
  const [pluginCapabilities, setPluginCapabilities] = useState<string[]>(() => (lastPluginCapabilities.url === status.url ? lastPluginCapabilities.capabilities : []))
  const linksServed = pluginCapabilities.includes(ROOM_LINKS_CAPABILITY)
  // The bot directory's page shows while the host's plugin keeps it.
  const directoryServed = pluginCapabilities.includes(BOT_DIRECTORY_CAPABILITY)
  // Search: the query stays while a found page is open, so Back comes back to the results.
  const [query, setQuery] = useState('')
  // The words stay while a found page is open: the sidebar keeps its narrowing, and Back comes back to the results.
  const hasQuery = query.trim() !== ''
  const searching = page === 'main' && hasQuery
  const searchField = useRef<HTMLInputElement>(null)
  const resultList = useRef<HTMLUListElement>(null)
  const [found, setFound] = useState<{ ids: string[]; n: number } | null>(null)
  const opened = useRef<string | null>(null)
  // Settings home's own rows that are drawn here (the profile card, once there's a profile to show): the rest aren't offered.
  const [homeRows, setHomeRows] = useState<ReadonlySet<string>>(new Set())
  useLayoutEffect(() => {
    if (!searching || !root.current) return
    const drawn = new Set([...root.current.querySelectorAll<HTMLElement>('[data-setting]')].map(el => el.dataset.setting!))
    setHomeRows(previous => (previous.size === drawn.size && [...drawn].every(id => previous.has(id)) ? previous : drawn))
  }, [searching, query])
  const results = useMemo(() => {
    if (!hasQuery) return []
    const availability = { url: Boolean(status.url), hosts: status.hosts?.length ?? 0, links: linksServed, directory: directoryServed, mac: window.conduit.platform === 'darwin' }
    const offered = settingsIndex().filter(entry => (entry.page === 'main' ? homeRows.has(entry.id) : settingAvailable(entry, availability)))
    return searchSettings(offered, query)
  }, [hasQuery, query, homeRows, linksServed, directoryServed, status.url, status.hosts])
  // Multiplayer's home link is off while disconnected, so its results are too.
  const unavailable = (entry: IndexedSetting) =>
    (entry.needs === 'connected' || entry.needs === 'links' || entry.needs === 'directory') && status.phase !== 'open' ? t('Not connected to Hermes.') : null
  const openFound = (entry: IndexedSetting) => {
    // A row on Settings home: the search makes way for it, and there's no
    // result to come back to.
    if (entry.page === 'main') {
      opened.current = null
      setQuery('')
    } else {
      opened.current = entry.id
      setPage(entry.page)
    }
    setFound({ ids: entry.id.startsWith('page.') ? [] : [entry.id, ...(entry.fallback ? [entry.fallback] : [])], n: Date.now() })
  }
  useEffect(() => {
    // A page found by its name lands on the page's own title, in the pane, not the sidebar's.
    const within = found?.ids.length ? root.current : pane.current
    if (!found || !within) return
    return revealSetting(within, found.ids)
  }, [found])
  // ⌘F (Ctrl+F) here: the sidebar's search field, with its results if it holds words.
  const [searchAsked, setSearchAsked] = useState(0)
  useEffect(() => {
    const ask = () => {
      // A new search: the field keeps focus, not the result last opened.
      opened.current = null
      setPage('main')
      setSearchAsked(n => n + 1)
    }
    window.addEventListener(SETTINGS_SEARCH_EVENT, ask)
    return () => window.removeEventListener(SETTINGS_SEARCH_EVENT, ask)
  }, [])
  useEffect(() => {
    if (!searchAsked) return
    searchField.current?.focus()
    searchField.current?.select()
  }, [searchAsked])
  // Back from a found page: on the result it was opened from.
  useEffect(() => {
    if (page !== 'main' || !searching || !opened.current) return
    const id = opened.current
    opened.current = null
    resultList.current?.querySelector<HTMLElement>(`[data-result="${CSS.escape(id)}"]`)?.focus({ preventScroll: true })
  }, [page, searching])
  // Another dashboard's plugin may keep other things: what this one keeps is read afresh.
  useEffect(() => {
    if (lastPluginCapabilities.url !== status.url) setPluginCapabilities([])
  }, [status.url])
  useEffect(() => {
    if (status.phase !== 'open') return
    let live = true
    gateway
      .http('GET', PLUGIN_STATUS_PATH, undefined, 8_000)
      .then(body => {
        const plugin = pluginStatus(body)
        if (!live) return
        lastPluginCapabilities = { url: status.url, capabilities: plugin.state === 'reported' ? plugin.capabilities : [] }
        setPluginCapabilities(lastPluginCapabilities.capabilities)
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [status.phase, status.url])
  // Each of these asks for one of Settings' own pages, so it closes a plugin's page that is open.
  // The apps card's ask, taken once: Capabilities opens on Browse Apps with its picks.
  const [apps, setApps] = useState<AppsRequest | null>(null)
  useEffect(() => {
    if (!appsRequest) return
    setApps(appsRequest)
    setPluginPage(null)
    setPage('capabilities')
    onAppsRequestTaken()
  }, [appsRequest, onAppsRequestTaken])
  // Studio or Code asked for while its switch is off: Browser & this computer, on that switch.
  useEffect(() => {
    if (switchRequest === null) return
    setPluginPage(null)
    opened.current = switchRequest.id
    setPage('browser')
    setFound({ ids: [switchRequest.id], n: Date.now() })
    onSwitchRequestTaken()
  }, [switchRequest, onSwitchRequestTaken])
  useEffect(() => {
    if (settingRequest === null) return
    const entry = settingsIndex().find(each => each.id === settingRequest.id)
    if (entry) {
      setQuery('')
      setPluginPage(null)
      opened.current = entry.page === 'main' ? null : entry.id
      setPage(entry.page)
      const ids = entry.id.startsWith('page.') ? [] : [entry.id, ...(entry.fallback ? [entry.fallback] : [])]
      setFound({ ids, n: Date.now() })
    }
    onSettingRequestTaken()
  }, [settingRequest, onSettingRequestTaken])
  useEffect(() => {
    if (appearanceRequest === null) return
    setPluginPage(null)
    setPage('appearance')
    onAppearanceRequestTaken()
  }, [appearanceRequest, onAppearanceRequestTaken])
  useEffect(() => {
    if (usageRequest === null) return
    setPluginPage(null)
    setPage('usage')
    onUsageRequestTaken()
  }, [usageRequest, onUsageRequestTaken])
  useEffect(() => {
    if (connectionRequest === null) return
    setPluginPage(null)
    setPage('connection')
    onConnectionRequestTaken()
  }, [connectionRequest, onConnectionRequestTaken])
  useEffect(() => {
    if (conduitPluginRequest === null) return
    setPluginPage(null)
    setPage('plugin')
    onConduitPluginRequestTaken()
  }, [conduitPluginRequest, onConduitPluginRequestTaken])
  // A link into Models, taken once: it opens on that profile.
  const [modelsProfile, setModelsProfile] = useState<{ profile: string; n: number } | null>(null)
  useEffect(() => {
    if (!modelsRequest) return
    setModelsProfile(modelsRequest)
    setPluginPage(null)
    setPage('models')
    onModelsRequestTaken()
  }, [modelsRequest, onModelsRequestTaken])
  // A Link invite from another app, taken once: Multiplayer opens on it.
  const [linkInvite, setLinkInvite] = useState<{ url: string; at: number } | null>(null)
  useEffect(() => {
    if (!linkRequest) return
    setLinkInvite(linkRequest)
    setPluginPage(null)
    setPage('multiplayer')
    onLinkRequestTaken()
  }, [linkRequest, onLinkRequestTaken])
  // A page with no row in the sidebar now (People's, without the plugin's Links or directory) or one that needs
  // Hermes while it's away isn't opened again by itself: Chat is, as the sidebar's first.
  const pageShown = (to: Exclude<SettingsPage, 'main'>) =>
    to === 'multiplayer' ? linksServed && Boolean(status.url) : to === 'directory' ? directoryServed : true
  const pageOff = (to: Exclude<SettingsPage, 'main'>) => (SETTINGS_PAGES[to].needs !== undefined && status.phase !== 'open' ? t('Not connected to Hermes.') : null)
  const view: SettingsPage = page !== 'main' ? page : searching ? 'main' : pageShown(lastPage) && !pageOff(lastPage) ? lastPage : 'chat'
  // Back from a page lands where Settings was: the results on the one it was opened from.
  useBackScroll(view, pane)
  const speaksWithTitle = useSpeaksWithTitle(profile, view === 'voice' ? voicePage : 'closed')
  const matches = hasQuery ? results.reduce((counts, entry) => (entry.page === 'main' ? counts : counts.set(entry.page, (counts.get(entry.page) ?? 0) + 1)), new Map<Exclude<SettingsPage, 'main'>, number>()) : null
  const connection = status.phase === 'open' ? 'open' : status.phase === 'connecting' ? 'connecting' : 'closed'
  const profileName = bots.find(bot => bot.name === profile)?.title ?? profile
  // What a result says its setting is for.
  const resultScope = (entry: IndexedSetting) => {
    const scope = settingScope(entry, { profile, dictationShared: isShared(status.url) })
    return scope ? scopeLabel(scope, profileName) : null
  }
  // Every page is drawn in the same frame, so the sidebar and the scrolling pane stay the same elements from page to page.
  const frame = (children: ReactNode) => (
    <div className="settings-split" ref={root}>
      <aside className="settings-sidebar">
        <h1>{t('Settings')}</h1>
        <SettingsProfilePicker tiles={profileTiles} profile={profile} badgeFor={tileBadge} onPick={onPickProfile} />
        <SettingsSearchField
          query={query}
          onQuery={typed => {
            setQuery(typed)
            setPluginPage(null)
            setPage('main')
          }}
          onFocus={() => {
            if (hasQuery && page !== 'main') {
              opened.current = null
              setPage('main')
            }
          }}
          field={searchField}
          resultsShown={searching}
          onFirst={open => {
            const first = results.find(entry => !unavailable(entry))
            if (open && first) openFound(first)
            else if (!open) resultList.current?.querySelector<HTMLElement>('button:not(:disabled)')?.focus()
          }}
        />
        <SettingsNav
          page={view === 'main' || pluginEntry ? null : view}
          shown={pageShown}
          disabled={pageOff}
          matches={matches}
          connection={connection}
          onOpen={to => {
            opened.current = null
            setPluginPage(null)
            setPage(to)
          }}
          onEditProfile={onEditProfile}
          plugins={pluginEntries}
          pluginOpen={pluginEntry?.key ?? null}
          onOpenPlugin={key => setPluginPage({ key, sub: '' })}
        />
      </aside>
      {/* A page's own Back only while a search's results wait behind it: the sidebar shows where you are. */}
      <SettingsBackShown.Provider value={hasQuery}>
        <SettingsProfileName.Provider value={profileName}>
          <SettingsPane pane={pane}>{children}</SettingsPane>
        </SettingsProfileName.Provider>
      </SettingsBackShown.Provider>
    </div>
  )
  // A plugin's settings page stands in the pane until another page is picked or a search starts; it goes with its plugin.
  if (pluginEntry && pluginPage && !searching)
    return frame(<PluginSettingsPage entry={pluginEntry} sub={pluginPage.sub} onSub={sub => setPluginPage({ key: pluginEntry.key, sub })} />)
  if (view === 'voice' && voicePage)
    return (
      frame(<>
        {/* A drill-in inside Voice: its Back goes up to Voice, which the sidebar doesn't show, so it's always there. */}
        <SettingsBackShown.Provider value={true}>
        <SettingsSubpage title={voicePage === 'listens' ? t('Listens with') : t('Speaks with')} onBack={() => setVoicePage(null)}>
          <div className="settings-card settings-card-single">
            <div className="voice-mode-settings">
              <p className="meta settings-caption">
                {voicePage === 'listens'
                  ? t('How Classic voice hears what you say. This is a Hermes setting, so your phone and Hermes’ own apps use it too.')
                  : t('The voice Classic speaks with and Read Aloud reads with. Live modes use their own.')}
              </p>
              {voicePage === 'listens' ? <HermesSpeechSettings key={profile ?? ''} kind="stt" profile={profile} /> : <SpeaksWithSettings profile={profile} />}
            </div>
          </div>
        </SettingsSubpage>
        </SettingsBackShown.Provider>
      </>)
    )
  if (view === 'voice')
    return (
      frame(<>
        <SettingsSubpage title={t('Voice')} scope={<PageScope page="voice" />} onBack={() => setPage('main')}>
          <dl className="settings-card">
            <dt data-setting="voice.mode">{t('Voice mode')}</dt>
            <dd>
              <VoiceModeSettings host={status.phase === 'open' ? status.url : undefined} profile={profile} speaksWith={speaksWithTitle} onOpen={setVoicePage} />
            </dd>
            <dt data-setting="voice.readAloud">{t('Read Aloud')}</dt>
            <dd>
              <div className="voice-mode-settings">
                <label className="toggle">
                  <input
                    type="checkbox" role="switch"
                    checked={readAloudOn}
                    onChange={e => {
                      setReadsRepliesAloud(e.target.checked)
                      setReadAloudOn(e.target.checked)
                    }}
                  />
                  {t('Read replies aloud')}
                </label>
                <p className="meta settings-caption">
                  {t('Each reply in the open chat is read aloud as it finishes, in the voice below. Calls speak their own replies.')}
                </p>
                <span className="meta">{t('Speed')}</span>
                <div className="segmented" role="group" aria-label={t('Speed')} data-setting="voice.speed">
                  {READ_ALOUD_SPEEDS.map(s => (
                    <button
                      key={s}
                      aria-pressed={speed === s}
                      onClick={() => {
                        setSpeed(s)
                        setReadAloudSpeed(s)
                      }}
                    >
                      {speedLabel(s)}
                    </button>
                  ))}
                </div>
                <p className="meta settings-caption">
                  {t('How fast a reply is read aloud, without changing the voice’s pitch. Applies from the next reply read, on this computer. Your speech server and voice calls always play at normal speed.')}
                </p>
                <VoiceLink label={t('Speaking voice')} detail={speaksWithTitle} setting="voice.readAloudVoice" onOpen={() => setVoicePage('speaks')} />
                <ScopeNote setting="voice.readAloudVoice" scope={speaksWithScope(profile)} />
                <p className="meta settings-caption">{t('Classic voice speaks with this voice too.')}</p>
              </div>
            </dd>
            <dt data-setting="voice.calls">{t('Calls')}</dt>
            <dd>
              <VoiceCallsSettings />
            </dd>
            <dt data-setting="voice.dictationWords">{t('Dictation')}</dt>
            <dd>
              <DictationWordsSettings host={status.url || undefined} />
            </dd>
            {status.url ? (
              <>
                <dt data-setting="voice.wake">{t('Wake phrase')}</dt>
                <dd>
                  <ScopeNote setting="voice.wake" />
                  <WakePhraseSettings host={status.url} profile={profile} />
                </dd>
              </>
            ) : null}
          </dl>
        </SettingsSubpage>
      </>)
    )
  if (view === 'calls')
    return (
      frame(<>
        <SettingsSubpage title={t('Calls from Hermes')} scope={<PageScope page="calls" />} onBack={() => setPage('main')}>
          <div className="settings-card settings-card-single">
            <HermesCallSettings profile={profile} onNewChat={onNewChatWith} />
          </div>
        </SettingsSubpage>
      </>)
    )
  if (view === 'usage')
    return (
      frame(<>
        <UsagePage bots={bots} profile={profile} onBack={() => setPage('main')} />
      </>)
    )
  if (view === 'models')
    return (
      frame(<>
        <ModelsPage
          key={modelsProfile ? `link:${modelsProfile.n}` : 'models'}
          bots={bots}
          profile={modelsProfile?.profile ?? profile}
          host={status.url}
          onBack={() => {
            setModelsProfile(null)
            setPage('main')
          }}
        />
      </>)
    )
  if (view === 'appearance')
    return (
      frame(<>
        <AppearancePage host={status.url ?? ''} bot={pulseBots.find(b => b.name === profile) ?? null} bots={pulseBots} onBack={() => setPage('main')} onOpensOn={onOpensOn} opensHere={opensHere} personPicture={personPicture}>
          <ProfileSwitchSetting />
          {status.url ? <GroupChatsSetting host={status.url} /> : null}
          <section className="pset-section">
            <h2 data-setting="appearance.language">{t('Language')}</h2>
            <Select
              className="language-select"
              value={window.conduit.language.choice}
              onChange={picked => {
                // The window reloads in the new language; come back to Settings.
                try {
                  sessionStorage.setItem(REOPEN_SECTION, 'settings')
                } catch {
                  // Opens on Chats instead.
                }
                window.conduit.setLanguage(picked as LanguageChoice)
              }}
              aria-label={t('Language')}
            >
              <option value="system">{t('Same as this computer')}</option>
              {LANGUAGES.map(language => (
                <option key={language} value={language} lang={language}>
                  {LANGUAGE_NAMES[language]}
                </option>
              ))}
            </Select>
          </section>
        </AppearancePage>
      </>)
    )
  if (view === 'multiplayer' && status.url)
    return (
      frame(<>
        <MultiplayerPage
          host={status.url}
          capabilities={pluginCapabilities}
          bots={bots}
          profile={profile}
          invite={linkInvite}
          personPicture={personPicture}
          onBack={() => setPage('main')}
        />
      </>)
    )
  if (view === 'vault')
    return (
      frame(<>
        <VaultPage bots={bots} profile={profile} onBack={() => setPage('main')} />
      </>)
    )
  if (view === 'plugin')
    return (
      frame(<>
        <ConduitPluginPage onBack={() => setPage('main')} />
      </>)
    )
  // Pulse's settings, also behind the Pulse page's gear: Hermes and the plugin say "Settings > Pulse" (desktop#398).
  if (view === 'iphone')
    return (
      frame(<>
        <SettingsSubpage title={t('CollaborativeIA on iPhone')} onBack={() => setPage('main')}>
          <div className="settings-card settings-card-single">
            <IPhoneAppPanel />
          </div>
          <div className="settings-card settings-card-single">
            <SignInYourIphone />
          </div>
        </SettingsSubpage>
      </>)
    )
  if (view === 'directory')
    return (
      frame(<>
        <BotDirectoryPage profile={profile} onBack={() => setPage('main')} />
      </>)
    )
  if (view === 'pulse')
    return (
      frame(<>
        <PulseSettings onBack={() => setPage('main')} onChanged={() => undefined} bots={pulseBots} connected={status?.phase === 'open'} />
      </>)
    )
  if (view === 'chat')
    return (
      frame(<>
        <ConfigPage
          page="chat"
          title={t('Chat')}
          subtitle={SETTINGS_PAGES.chat.detail()}
          sections={chatSections}
          after={config => <LiveActivitySetting cardsStayOpen={!!config && toolCardsOpen(config) === 'always'} />}
          bots={bots}
          profile={profile}
          onBack={() => setPage('main')}
        >
          <dl className="settings-card">
            <dt data-setting="chat.textSize">{t('Chat text size')}</dt>
            <dd>
              <input
                className="text-size-slider"
                type="range"
                min={0}
                max={SCALES.length - 1}
                step={1}
                value={Math.max(0, SCALES.indexOf(chatScale))}
                onChange={e => setChatScale(SCALES[Number(e.target.value)] ?? 1)}
                aria-label={t('Chat text size')}
              />
              <span className="meta">{Math.round(chatScale * 100)}%</span>
              <InterfaceSizeHint />
            </dd>
            <ChatWidthSetting />
            <ChatRowsSetting />
            <AttachmentLimitSetting />
          </dl>
          <TakeoverSettings />
          <StepSummarySettings />
          <ReplySpeedSetting />
          <CronReportSetting />
          <PromptCacheSetting />
          <PredictiveSettings />
        </ConfigPage>
      </>)
    )
  if (view === 'workspace' || view === 'advanced')
    return (
      frame(<>
        <ConfigPage
          key={view}
          page={view}
          title={view === 'workspace' ? t('Approvals & safety') : t('Advanced')}
          subtitle={
            view === 'workspace'
              ? t('Working defaults and safeguards for this profile.')
              : t('Limits and runtime defaults for this profile. Most profiles never need to change these.')
          }
          sections={view === 'workspace' ? workspaceSections : advancedSections}
          bots={bots}
          profile={profile}
          onBack={() => setPage('main')}
        >
          {view === 'workspace' ? <TerminalSettings /> : null}
        </ConfigPage>
      </>)
    )
  if (view === 'memory')
    return (
      frame(<>
        <MemoryPage bots={bots} profile={profile} onBack={() => setPage('main')} />
      </>)
    )
  if (view === 'capabilities')
    return (
      frame(<>
        <CapabilitiesPage
          bots={bots}
          profile={profile}
          host={status.url}
          apps={apps}
          onBack={() => {
            setApps(null)
            setPage('main')
          }}
        />
      </>)
    )
  const methods = { password: t('User name and password'), token: t('Session token'), open: t('No sign-in'), oidc: t('Browser'), browser: t('Sign-in page') }
  const settingsBadge = (url: string) => hostBadge(status.hosts ?? [], url, hostName)
  if (view === 'connection')
    return (
      frame(<>
        <SettingsSubpage title={t('Connection')} scope={<PageScope page="connection" />} onBack={() => setPage('main')}>
          <dl className="settings-card">
            <dt data-setting="connection.status">{t('Connection')}</dt>
            <dd>
              {status.phase === 'open' ? t('Connected') : status.phase === 'connecting' ? t('Connecting…') : t('Not connected')}
              {status.phase === 'open' && status.sessionAuthority ? ` · ${t('session authority')}` : ''}
            </dd>
            <dt data-setting="connection.hosts">Hermes</dt>
            <dd>
              <ul className="hosts">
                {/* A dashboard window lists its own Hermes only: the others, and every sign-in, are the main window's. */}
                {(DASHBOARD_WINDOW
                  ? (status.hosts ?? []).filter(h => h.url === DASHBOARD_WINDOW)
                  : status.hosts?.length
                    ? status.hosts
                    : status.url
                      ? [{ url: status.url, method: status.method ?? 'open', username: status.username }]
                      : []
                ).map(
                  host => (
                    <li key={host.url} className={host.url === status.url ? 'current' : undefined}>
                      {settingsBadge(host.url) ? <HostBadgeMark badge={settingsBadge(host.url)!} /> : null}
                      <span className="host-label" title={host.url}>
                        {hostName(host.url)}
                      </span>
                      {host.username ? <span className="meta">{host.username}</span> : null}
                      <span className="spacer" />
                      <button
                        className="link"
                        onClick={async () => {
                          const name = await askText(
                            `${t('Rename Dashboard')}\n\n${t("Its badge shows the name's first letter. Leave it empty to go back to the automatic name.")}`,
                            host.named ? hostName(host.url) : '',
                            { confirm: t('Save'), maxLength: HOST_NAME_MAX }
                          )
                          if (name !== null) void window.conduit.renameHost(host.url, name)
                        }}
                      >
                        {t('Rename')}
                      </button>
                      {host.url === status.url ? (
                        <>
                          <span className="meta">{t('In use')}</span>
                          {DASHBOARD_WINDOW ? null : (
                            <button className="link" onClick={() => onEditHost(host)}>
                              {t('Connection Setup')}
                            </button>
                          )}
                        </>
                      ) : keptState(host.url) ? (
                        <span className="meta">{keptStateLabel(keptState(host.url)!)}</span>
                      ) : null}
                      {host.url === status.url ? null : (
                        <button className="link" onClick={() => void switchEndingCall(hostName(host.url)).then(ok => ok && window.conduit.switchHost(host.url))}>
                          {t('Switch')}
                        </button>
                      )}
                      {host.url !== status.url ? (
                        <button
                          className="link danger"
                          onClick={async () => {
                            if (await ask(t('Sign out of {host} on this computer?', { host: hostName(host.url) }))) {
                              composerDrafts.dropHost(host.url)
                              dropHost(host.url)
                              void window.conduit.removeHost(host.url)
                            }
                          }}
                        >
                          {t('Sign out')}
                        </button>
                      ) : null}
                    </li>
                  )
                )}
              </ul>
              {DASHBOARD_WINDOW ? (
                <>
                  <p className="meta">{t('Sign-ins and your other Hermes are in CollaborativeIA’s main window.')}</p>
                  {/* Its Settings, where they are (a window per Hermes, stage 2b). */}
                  <button className="link add-host" onClick={() => window.conduit.toMainWindow?.('settings')}>
                    {t('Open in Main Window')}
                  </button>
                </>
              ) : (
                <button className="link add-host" onClick={onAddHost}>
                  {t('Add another Hermes…')}
                </button>
              )}
            </dd>
            <dt data-setting="connection.dashboard">{t('Dashboard')}</dt>
            <dd>{status.url}</dd>
            <dt data-setting="connection.signedIn">{t('Signed in with')}</dt>
            <dd>
              {status.method ? methods[status.method] : '—'}
              {status.username ? ` (${status.username})` : ''}{' '}
              {/* Sign out sits with how you signed in, where Eric looked for it (2026-11-21); a dashboard window's is the main window's. */}
              {DASHBOARD_WINDOW ? null : (
                <button
                  className="link danger"
                  onClick={() => {
                    composerDrafts.dropHost(status.url ?? '')
                    dropHost(status.url ?? '')
                    void window.conduit.signOut()
                  }}
                >
                  {(status.hosts?.length ?? 0) > 1 ? t('Sign out of {host}', { host: status.hostLabel ?? '' }) : t('Sign out')}
                </button>
              )}
            </dd>
            {status.url ? (
              <>
                <UpdatesNotice text={t('Hermes updates are on the Updates page.')} onOpen={() => setPage('updates')} />
                <HostActions host={status.url} connected={status.phase === 'open'} part="gateway" />
              </>
            ) : null}
            {DASHBOARD_WINDOW ? null : (
              <>
                <AskDashboardSetting hosts={status.hosts?.length ?? 0} />
                <CombineDashboardsSetting hosts={status.hosts ?? []} />
              </>
            )}
          </dl>
        </SettingsSubpage>
      </>)
    )
  if (view === 'keys')
    return (
      frame(<>
        <SettingsSubpage title={t('Keys & Quick Ask')} scope={<PageScope page="keys" />} onBack={() => setPage('main')}>
          <dl className="settings-card">
            <HotkeySetting which="quickAsk" />
            <HotkeySetting which="liveCall" />
            <HotkeySetting which="liveCallHere" />
            <EnterSendsSetting />
            <SettingsLink setting="keys.keyboard" label={t('Keyboard')} detail={t('Keyboard Shortcuts')} onOpen={onShortcuts} />
          </dl>
          <VoiceControlSettings pc={pcControlState} />
        </SettingsSubpage>
      </>)
    )
  if (view === 'browser')
    return (
      frame(<>
        <SettingsSubpage title={t('Browser & this computer')} scope={<PageScope page="browser" />} onBack={() => setPage('main')}>
          <PcControlSetting state={pcControlState} bots={bots} host={status.url ?? ''} />
          <ThisComputerSetting bots={bots} host={status.url ?? ''} />
          <StudioSetting on={studioOn} onChange={onStudioOn} />
          <WorkbenchSetting on={workbenchOn} onChange={onWorkbenchOn} />
          <SharedBrowserSetting bots={bots} host={status.url ?? ''} />
        </SettingsSubpage>
      </>)
    )
  if (view === 'notifications')
    return (
      frame(<>
        <SettingsSubpage title={t('Notifications')} scope={<PageScope page="notifications" />} onBack={() => setPage('main')}>
          <dl className="settings-card">
            <dt data-setting="notifications.replies">{t('Notifications')}</dt>
            <dd>
              <label className="toggle">
                <input
                  type="checkbox" role="switch"
                  checked={notifications}
                  onChange={e => {
                    setNotificationsEnabled(e.target.checked)
                    setNotifications(e.target.checked)
                  }}
                />
                {t('When a reply finishes or something needs you in a chat you’re not looking at')}
              </label>
              <p className="meta settings-caption">
                {t('While you’re using CollaborativeIA here, your phone stays quiet for replies, since this computer tells you. Approvals and questions still reach it.')}
              </p>
            </dd>
            <NotificationSoundSetting />
            <AppBadgeSetting />
          </dl>
        </SettingsSubpage>
      </>)
    )
  if (view === 'windows')
    return (
      frame(<>
        <SettingsSubpage title={t('Windows & startup')} scope={<PageScope page="windows" />} onBack={() => setPage('main')}>
          <dl className="settings-card">
            <LoginItemSetting />
            <ReopenChatWindowsSetting />
            <MenuBarSettings />
            <AppLockSetting />
            <GraphicsSetting />
            <UpdatesNotice text={t('CollaborativeIA and Hermes updates are in one place now.')} onOpen={() => setPage('updates')} />
          </dl>
        </SettingsSubpage>
      </>)
    )
  if (view === 'updates')
    return (
      frame(<>
        <SettingsSubpage title={t('Updates')} scope={<PageScope page="updates" />} onBack={() => setPage('main')}>
          <dl className="settings-card">
            <UpdatesSetting />
            {status.url ? <HostActions host={status.url} connected={status.phase === 'open'} part="update" /> : null}
          </dl>
        </SettingsSubpage>
      </>)
    )
  if (view === 'help')
    return (
      frame(<>
        <SettingsSubpage title={t('Help & privacy')} onBack={() => setPage('main')}>
          <dl className="settings-card">
            <dt data-setting="help.lastCall">{t('Last live call')}</dt>
            <dd>
              <LastCallTrace />
              <p className="meta">{t('The steps of the last Grok Live, Qwen Live, Local Live or GPT-Live call, without what was said, to paste into an issue.')}</p>
            </dd>
            <dt data-setting="help.lastReadAloud">{t('Last Read Aloud')}</dt>
            <dd>
              <LastCallTrace reading />
              <p className="meta">{t('How the last reply read aloud went: the voice and playback, without the reply’s words, to paste into an issue.')}</p>
            </dd>
            <dt data-setting="help.deviceReports">{t('Device reports')}</dt>
            <dd>
              <DeviceReportsSetting />
              <p className="meta">
                {t(
                  'When part of CollaborativeIA stops or the window stops responding, it keeps a report of which part and why, never your messages, and asks once before sending it to CollaborativeIA’s developer.'
                )}
              </p>
            </dd>
          </dl>
        </SettingsSubpage>
      </>)
    )
  // A search's results, in the pane beside the narrowed sidebar.
  return frame(
    searching ? (
      <>
        <h1>{t('Results')}</h1>
        <SettingsSearchResults results={results} query={query} unavailable={unavailable} scopeOf={resultScope} onOpen={openFound} onClear={() => setQuery('')} field={searchField} list={resultList} />
      </>
    ) : null
  )
}

/**
 * A dashboard window whose Hermes isn't signed in or can't connect: it signs in, and is repaired, from the main window,
 * which keeps the sign-ins (the dashboard window stays on its own Hermes).
 */
function DashboardWindowAway({ url }: { url: string }) {
  return (
    <div className="dashboard-window-away">
      <p>{t('Sign in to {name} in CollaborativeIA’s main window, then open it here again.', { name: hostName(url) })}</p>
      <button className="primary" onClick={() => window.conduit.window.close()}>{t('Close')}</button>
    </div>
  )
}
