import { searchFold } from '../state/searchFold'
import { glyphs } from '../state/shortcuts'
import { opensInTab } from '../state/workspaceTabs'
import { Fragment, memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { closestCenter } from '@dnd-kit/core'
import { SortableContext, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { DragArea, onlyVertical, reorderedIds, useSortableItem } from './Sortable'
import { underSource } from '../state/voiceList'
import { includedInAll, profileGroups, readClosedSections, readGroupByProfile, readLeftOut, shownInAll, writeClosedSections, writeGroupByProfile, writeLeftOut } from '../state/profileGroups'
import { matchesBot } from '../state/botSearch'
import { NO_GUEST_CHATS, guestStarterLine, withGuestStarter, type GuestChats } from '../state/guests'
import { foldedKeyForSelection, sectionFolded, sectionRows, startOfDay, timeLabel, type ChatRow, type UnreadProfile } from '../state/chats'
import { focusIfNowhere } from '../state/sectionFocus'
import { keptRosters, type Bot } from '../state/bots'
import { BotAvatar } from './BotsHome'
import { t } from '@shared/i18n'
import { HideListButton } from './HideListButton'
import { HeaderMenu, useHeaderMenu } from './HeaderMenu'
import { Icon } from './icons'
import { PluginRowSlot } from './PluginSlots'
import { UpdatingCapsule } from './UpdatingCapsule'
import { useChatRowLook, usageLine, usageTip, type SecondLine } from '../state/chatRows'
import { facetOf, isHostKey, isSourceKey, isStarred, isUnread, parseSelection, selectRows, settingFilter, showsUnread, type ChatFilterKey, type ChatMarks } from '../state/chatMarks'
import { sourceName, sourcesIn, type ChatSource } from '../state/chatSources'
import { contentRows, isSessionId, matchesSessionId, useContentSearch, type SearchTarget, type SnippetRun } from '../state/contentSearch'
import { matchPlace, workNamed, workOfHit, type WorkBot, type WorkMatch } from '../state/workSide'
import type { PageRow } from '../state/livePages'
import { LivePageFull, foundPageDetail, useFoundPages, type PageSearch } from './LivePages'
import { arrangePinned, edgeScrollStep, moved, usePinnedOrder } from '../state/pinnedOrder'
import { gateway, keptGateway } from '../gateway'
import type { HostBadge, OtherChatRow } from '../state/keptHosts'
import { HostBadgeMark } from './CombinedDashboards'
import { EMPTY_NESTING, ancestorsOf, descendants, nestRows, nestSummary, nestedUnderDrawn } from '../state/chatNesting'
import { ChatFilterMenu, type FilterChoice } from './ChatFilterMenu'
import { MUTE_CHOICES, muteEnd } from '../state/chatMute'
import { filterProjects, hiddenNow, hiddenProjectsSlot, projectIndex, readHiddenProjects, writeHiddenProjects, NO_PROJECT } from '../state/hiddenProjects'
import { hiddenSourcesReader, offeredSources, writeHiddenSources } from '../state/hiddenSources'
import { inListScope, listHides, noteListHidingChanged } from '../state/listedChats'
import type { Project } from '../state/projects'
import { ChatsGroups, type ChatsGroupsSource } from './ChatsGroups'
import { useGroupChatsShown } from '../state/groupChatsShown'
import { GROUPS_KEY, groupsInView, groupsPlace } from '../state/chatsGroups'
import { ProfileColumn } from './ProfileColumn'
import { ProfileMenu } from './ProfileMenu'
import { useProfileSwitch } from '../state/profileColumn'
import type { MixedTile } from '../state/botOrder'
import { Spinner } from './Spinner'
import { useListMotion } from '../state/listMotion'
import { chatCategoryNames, hiddenCategoryMarks, withCategoryHeadings, type ListedChatCategories } from '../state/chatCategories'
import { cleanName } from '../state/botCategories'
import { askText } from '../state/dialogs'
import { fileChat } from '../state/chatMenu'
import { hostName } from '../state/hostNames'
import { CHAT_CATEGORY_RENAMED, CHAT_CATEGORY_RENAMED_STORAGE, ManageCategoriesSheet, promptDeleteChatCategory, promptRenameChatCategory } from './ManageCategoriesSheet'
import { sessionReference } from '../state/sessionRef'

/** A rename done or left by its key: the field goes, and its row has the keyboard again. */
function backToRow(field: HTMLElement) {
  const row = field.closest('.row-wrap')
  focusIfNowhere(() => row?.querySelector<HTMLElement>('button.row'))
}

const EXPANDED_NESTS = 'conduit.expanded-nests'
/** The Pinned section's key (sectionRows'): filed pins stay there and name no category. */
const PINNED_KEY = 'date:pinned'
function readExpandedNests(): Set<string> {
  try {
    const saved = JSON.parse(localStorage.getItem(EXPANDED_NESTS) ?? '[]') as unknown
    return new Set(Array.isArray(saved) ? saved.filter((id): id is string => typeof id === 'string') : [])
  } catch {
    return new Set()
  }
}
function writeExpandedNests(ids: Set<string>): void {
  try {
    localStorage.setItem(EXPANDED_NESTS, JSON.stringify([...ids].slice(-200)))
  } catch {
    // Kept for this window only.
  }
}

/** The Filter menu's words for each choice. */
const FILTER_LABELS: Record<Exclude<ChatFilterKey, `source:${string}`>, () => string> = {
  starred: () => t('Starred'),
  unread: () => t('Unread'),
  running: () => t('Running'),
  waiting: () => t('Needs approval'),
  inprogress: () => t('In progress'),
  done: () => t('Done')
}
const STATUS_CHOICES = ['unread', 'running', 'waiting'] as const
const PROGRESS_CHOICES = ['inprogress', 'done'] as const

/** The Filter menu's choices, kept on this computer as the phone keeps its own. */
const FILTERS_KEY = 'conduit.chatFilters'
function readSelection(): ChatFilterKey[] {
  try {
    return parseSelection(JSON.parse(localStorage.getItem(FILTERS_KEY) ?? '[]'))
  } catch {
    return []
  }
}
function writeSelection(selection: readonly ChatFilterKey[]): void {
  try {
    if (selection.length) localStorage.setItem(FILTERS_KEY, JSON.stringify(selection))
    else localStorage.removeItem(FILTERS_KEY)
  } catch {
    // Kept for this window only.
  }
}

/** A section of the list: a date's (or Pinned), or a profile's when grouped by profile. */
interface ListSection {
  title: string
  rows: ChatRow[]
  /** Stable id for folding: a date bucket's `date:` key, a profile's name, or a host's `host:<url>`. */
  key: string
  profile?: string
  hidden?: number
  extra?: number
  /** A chat category's heading (issue 3658): its name. */
  category?: string
  /** A category's every chat, `rows` being the ones it lists. */
  allRows?: ChatRow[]
}

interface Props {
  /** Chat categories (issue 3658): this host's filings, synced as `chats.categories`, with in All every other combined
   * host's whose chats the list shows, filed on their own hosts (issue 3899). */
  categories?: ListedChatCategories
  /** Under the list, outside its scroll: the one-time Conduit on iPhone card. */
  footer?: ReactNode
  /** Live Pages the search finds by title, under In messages (hermes-conduit: Pages); none where nothing keeps pages. */
  pageSearch?: PageSearch
  rows: ChatRow[] | null
  /** Hides the list: the « at its top. */
  onHide?: () => void
  error: string | null
  /** Rows that may be out of date are being read again: the Updating… capsule. */
  updating?: boolean
  /** Only the gateway's own profile's chats are listed: this dashboard has no every-profile list (an older Hermes). */
  ownProfileOnly?: boolean
  /** Profiles whose chats Hermes couldn't read on the last list answer. */
  unread?: UnreadProfile[]
  selectedId: string | null
  runningIds: ReadonlySet<string>
  /** Chats Hermes waits on the user in (an approval or a question): Needs approval on the row. */
  waitingIds?: ReadonlySet<string>
  /** Another combined host's chats waiting on the user, by `host\nid`: a folded heading counts them too, and the row says Needs approval. */
  otherWaitingKeys?: ReadonlySet<string>
  /** Another combined host's chats running a turn, by `host\nid`, read through its kept connection: the row says Running. */
  otherRunningKeys?: ReadonlySet<string>
  runningStatus?: string
  onSelect: (row: ChatRow) => void
  /** A new chat, in `profile` when New Chat under All asked which one, on `host` when another combined dashboard's. */
  onNewChat: (profile?: string, host?: string) => void
  /** The bots, for the profile column and the rows' bot names. */
  bots?: Bot[] | null
  /** The profile the list shows (null: every one). */
  profile?: string | null
  onProfile?: (profile: string | null) => void
  /** Edit profile from a face's right-click in the column. */
  onEditProfile?: (bot: Bot, host?: string) => void
  /** A face dragged, or moved from its menu, to another place in the column (ProfileColumn's onMove). */
  onMoveProfile?: (dragged: string, target: string | null, shown: string[]) => void
  /**
   * The column's faces: in a combined group every dashboard's profiles in the
   * group's order (state/botOrder mixedTiles); else this dashboard's bots.
   */
  profileTiles?: MixedTile[]
  /** A face's dashboard badge, in a combined group. */
  tileBadge?: (tile: MixedTile) => HostBadge | null
  /** What waits on the person in another dashboard's profile, read through its kept connection. */
  otherWaits?: (tile: MixedTile) => number
  /** Another dashboard's face: the list shows that profile's chats, with no switch. */
  onOtherProfile?: (tile: MixedTile) => void
  /** Another dashboard's profile the list shows, from its face; this dashboard's `profile` is null then. */
  otherProfile?: { host: string; name: string } | null
  /** A row's menu (right-click or ⋯): Pin or Unpin, Rename, Archive, Delete. Returns whether Hermes accepted the change; a refused unpin keeps its saved place. */
  onPin?: (row: ChatRow) => Promise<boolean>
  /** Takes a chat out of Pinned whatever its pin is now (a chat put in a category, issue 1238); `onPin` switches. */
  onUnpin?: (row: ChatRow) => Promise<boolean>
  onRename?: (row: ChatRow, title: string) => void
  onArchive?: (row: ChatRow) => Promise<boolean>
  onDelete?: (row: ChatRow) => void
  /** Export Chat… (desktop issue 1069): Hermes' export of the chat, saved where the person picks. */
  onExport?: (row: ChatRow) => void
  /** Stars and read state, kept on this computer; the filter chips use them. */
  marks?: ChatMarks
  onStar?: (row: ChatRow) => void
  onToggleRead?: (row: ChatRow) => void
  /** Done chats, kept by the plugin: left out on a plugin that doesn't keep them. */
  isDone?: (row: ChatRow) => boolean
  /** A muted chat's mute (state/chatMute), null when it isn't; with onMute, the menu offers Mute Notifications. */
  muteOf?: (row: ChatRow) => { until: number | null } | null
  /** Mutes the chat for `seconds` (null: until unmuted), or unmutes it (0). */
  onMute?: (row: ChatRow, seconds: number | null) => void
  onDone?: (row: ChatRow) => void
  /** Opens Projects, the phone's Chats › Projects. */
  onProjects?: () => void
  /**
   * Filter › Projects: the profile the list shows and its project tree (null
   * while it's read); left out in All with several profiles, where projects
   * belong to no one profile.
   */
  projects?: { profile: string; list: Project[] | null }
  /** Filter › Needs you: every profile's waiting chats, where the list is served. */
  onNeedsYou?: () => void
  /** Filter › Archived: this dashboard's manually archived chats. */
  onArchived?: () => void
  /** The host, so a Hermes without message search isn't asked again. */
  searchScope?: string
  /** This dashboard's Private and Pulse chats stay out of message matches too. */
  hiddenSearchIds?: ReadonlySet<string>
  /** Who started this dashboard's Shared guest chats, for a match no listed row (which carries it) stands for. */
  guestChats?: GuestChats
  /**
   * The bots' workstreams, which the list leaves to their bots and the search finds (Eric, 2026-12-23): by name in a
   * section of their own, and by what was said in them. `sessions`: every workstream's chat on this dashboard.
   */
  work?: { bots: readonly WorkBot[]; onOpen: (match: WorkMatch) => void }
  /** The group chats, listed over the chats (desktop#2649). */
  groups?: ChatsGroupsSource
  /** Opens every pinned reply; left out while there are none. */
  onPinnedReplies?: () => void
  /** Move to Project: the projects a chat can move into (its profile's, each with its folder), read when asked. */
  moveTargets?: (row: ChatRow) => Promise<MoveTarget[]>
  /** Says whether the move landed, which the line shows before the menu closes. */
  onMove?: (row: ChatRow, target: MoveTarget) => Promise<boolean> | void
  /** Open Beside: the row opens and the chat on screen stays beside it; only in a window wide enough for both. */
  onOpenBeside?: (row: ChatRow) => void
  canOpenBeside?: (row: ChatRow) => boolean
  /** Open in New Window: the chat in a window of its own, or its window to the front when it has one. */
  onOpenInWindow?: (row: ChatRow) => void
  /** Open in New Tab (issue 423), also a middle or ⌘/Ctrl click on a row: the chat in a tab of its own over the chat column. */
  onOpenInTab?: (row: ChatRow) => void
  /** The chats with windows of their own. */
  windowIds?: readonly string[]
  /** Combined dashboards: the other hosts' chats, only in All, each opening through a switch. */
  otherRows?: OtherChatRow[]
  badgeFor?: (url: string) => HostBadge | null
  onOpenOther?: (row: OtherChatRow) => void
  /** Pin or unpin another combined dashboard's chat on its owning host (issue 1427). */
  onPinOther?: (row: OtherChatRow) => Promise<boolean>
  /** Whether two or more dashboards are combined (null while hosts are loading); clears local combined pin order when false. */
  combinedGroup?: boolean | null
  /** Opens Manage Categories from Category › (desktop#1287); omitted in standalone lists, which open their own sheet. */
  onManageCategories?: () => void
}

export interface MoveTarget {
  id: string
  title: string
  path: string
}

/** Profiles In messages asks at most, one request each. */
const MAX_SEARCH_PROFILES = 8
const NONE: ReadonlySet<string> = new Set()
const NO_UNREAD: UnreadProfile[] = []
const NO_ROWS: OtherChatRow[] = []
/** Grouped by profile, another host's section shows its newest five until Show more. */
const OTHER_HOST_ROWS = 5
const isOther = (row: ChatRow): row is OtherChatRow => typeof (row as Partial<OtherChatRow>).host === 'string'
const rowKey = (row: ChatRow) => (isOther(row) ? `${row.host}\n${row.id}` : row.id)
const searchHttp = (target: SearchTarget, path: string) => (target.far ? keptGateway(target.host).http('GET', path) : gateway.http('GET', path))
const prefsHttp = (method: 'GET' | 'PUT', path: string, body?: unknown) => gateway.http(method, path, body)
const otherPrefsHttp = (host: string, method: 'GET' | 'PUT', path: string, body?: unknown) => keptGateway(host).http(method, path, body)

/** A row's words for the search, folded once per row object (rows keep theirs across refreshes: keepSameRows). */
const searchTexts = new WeakMap<ChatRow, string>()
function searchText(row: ChatRow): string {
  let text = searchTexts.get(row)
  if (text === undefined) {
    text = searchFold(`${row.title} ${row.preview ?? ''}`)
    searchTexts.set(row, text)
  }
  return text
}

const sameProfile = (row: ChatRow, name: string) => (row.profile ?? 'default').toLowerCase() === name.toLowerCase()
/** Workstreams a search lists by name before Show more, as the phone's. */
const WORK_SHOWN_FIRST = 3
/** The profiles a message search asks: the ones with chats listed, then the ones with only workstreams, which aren't. */
function searchedProfiles(listed: Iterable<string>, atWork: readonly string[]): string[] {
  const names = [...new Set(listed)].sort()
  for (const name of [...atWork].sort()) if (!names.some(one => sameName(one, name))) names.push(name)
  return names.slice(0, MAX_SEARCH_PROFILES)
}

const sameName = (a: string | undefined, b: string | undefined) => (a ?? 'default').toLowerCase() === (b ?? 'default').toLowerCase()

export function ChatList({
  rows,
  updating,
  error,
  ownProfileOnly = false,
  unread = NO_UNREAD,
  selectedId,
  runningIds,
  waitingIds = NONE,
  otherWaitingKeys = NONE,
  otherRunningKeys = NONE,
  runningStatus,
  onSelect,
  onNewChat,
  bots,
  profile = null,
  onProfile,
  onEditProfile,
  onMoveProfile,
  profileTiles,
  tileBadge,
  otherWaits,
  onOtherProfile,
  otherProfile = null,
  onPin,
  onUnpin,
  onRename,
  onArchive,
  onDelete,
  onExport,
  marks,
  onStar,
  onToggleRead,
  isDone,
  muteOf,
  onMute,
  onDone,
  onProjects,
  projects: projectTree,
  onNeedsYou,
  onArchived,
  onPinnedReplies,
  searchScope = '',
  hiddenSearchIds,
  guestChats = NO_GUEST_CHATS,
  work,
  groups,
  moveTargets,
  onMove,
  onOpenBeside,
  onOpenInWindow,
  onOpenInTab,
  windowIds,
  canOpenBeside,
  otherRows = NO_ROWS,
  badgeFor,
  onOpenOther,
  onPinOther,
  combinedGroup,
  onHide,
  categories,
  onManageCategories,
  footer,
  pageSearch
}: Props) {
  const [query, setQuery] = useState('')
  // A copied ID is a lookup, not words to send to every combined dashboard. Recognize
  // custom IDs from the catalog too, but only show matches within the normal filters.
  const trimmed = query.trim()
  const knownId = useMemo(() => !!trimmed && !!(rows?.some(r => matchesSessionId(r, trimmed)) || otherRows.some(r => matchesSessionId(r, trimmed))), [trimmed, rows, otherRows])
  const exact = knownId || isSessionId(trimmed)
  const foundPages = useFoundPages(pageSearch, exact ? '' : query)
  const [openPage, setOpenPage] = useState<PageRow | null>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const [menu, setMenu] = useState<{ row: ChatRow; x: number; y: number } | null>(null)
  const [renaming, setRenaming] = useState<{ id: string; title: string } | null>(null)
  const hasActions = !!(onPin || onRename || onArchive || onDelete || onStar || onExport)
  // Move to Project's targets: null while they're read.
  const [moving, setMoving] = useState<MoveTarget[] | null | false>(false)
  const canMove = !!onMove && !!moveTargets
  useEffect(() => setMoving(false), [menu])
  // Mute Notifications' durations, shown in place of the menu.
  const [muting, setMuting] = useState(false)
  useEffect(() => setMuting(false), [menu])
  // A chat's Category choices (issue 3658), shown in place of the menu.
  const [filing, setFiling] = useState(false)
  useEffect(() => setFiling(false), [menu])
  // Copy Session ID / Reference (desktop issue 1175): which was copied, and whether it worked; it shows in the item, then the menu closes.
  const [copied, setCopied] = useState<{ what: 'id' | 'reference'; ok: boolean } | null>(null)
  useEffect(() => setCopied(null), [menu])
  // The menu a slow copy was asked from: its result counts only while that same menu is open.
  // Set while rendering, so a result that lands between a new menu's commit and any effect still sees the new menu.
  const openMenuRef = useRef(menu)
  openMenuRef.current = menu
  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setMenu(null), 900)
    return () => window.clearTimeout(timer)
  }, [copied])
  // Move to Project's line says the move landed (the row stays where it is in the list), then the menu closes, as Copy's does.
  const [projectMove, setProjectMove] = useState<{ id: string; ok: boolean } | null>(null)
  useEffect(() => setProjectMove(null), [menu])
  useEffect(() => {
    if (!projectMove) return
    const timer = window.setTimeout(() => setMenu(null), 900)
    return () => window.clearTimeout(timer)
  }, [projectMove])
  /** A category heading's menu: Rename…, Move Earlier and Later, Delete Category. */
  const [headingMenu, setHeadingMenu] = useState<{ name: string; x: number; y: number; fromRight?: boolean } | null>(null)
  const [managingCategories, setManagingCategories] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)
  const [menuTop, setMenuTop] = useState<number | null>(null)
  // The old clamp assumed a fixed menu height; a Move-to-Project or Mute submenu is taller and
  // its last items fell past the window edge (issue 447). Measure the drawn menu instead.
  useLayoutEffect(() => {
    if (!menu) {
      setMenuTop(null)
      return
    }
    const height = menuRef.current?.offsetHeight ?? 220
    setMenuTop(Math.max(8, Math.min(menu.y, window.innerHeight - height - 8)))
  }, [menu, moving, muting, filing])
  async function startMove(row: ChatRow) {
    setMoving(null)
    const targets = await moveTargets!(row).catch(() => [])
    setMoving(current => (current === null ? targets : current))
  }
  /** The Filter menu's choices: none is All. */
  const [selection, setSelectionState] = useState<ChatFilterKey[]>(readSelection)
  const setSelection = (next: ChatFilterKey[]) => {
    setSelectionState(next)
    writeSelection(next)
  }
  const [filterOpen, setFilterOpen] = useState(false)
  // Filter › Projects, kept per dashboard and profile; only the projects listed now count.
  const projectsSlot = projectTree?.profile ?? null
  const projects = projectTree?.list
  const [keptHidden, setKeptHidden] = useState<{ slot: string; ids: string[] } | null>(null)
  const keptKey = projectsSlot ? hiddenProjectsSlot(searchScope, projectsSlot) : null
  const keptIds = useMemo(
    () => (!keptKey || !projectsSlot ? [] : keptHidden?.slot === keptKey ? keptHidden.ids : readHiddenProjects(searchScope, projectsSlot)),
    [keptKey, keptHidden, searchScope, projectsSlot]
  )
  const hiddenProjects = useMemo(() => (projectsSlot ? hiddenNow(keptIds, projects) : new Set<string>()), [projectsSlot, keptIds, projects])
  const setHiddenProjects = (ids: string[]) => {
    if (!keptKey) return
    setKeptHidden({ slot: keptKey, ids })
    writeHiddenProjects(searchScope, projectsSlot!, ids)
    noteListHidingChanged()
  }
  const projectsIndex = useMemo(() => projectIndex(projects), [projects])
  const homeTitle = projects?.find(p => p.isHome)?.title
  const projectChoices = useMemo(() => {
    const offered = projectsSlot ? filterProjects(projects) : []
    return offered.length
      ? { home: homeTitle, list: offered.map(p => ({ id: p.id, title: p.title })), hidden: hiddenProjects, onHidden: (ids: string[]) => setHiddenProjects(ids) }
      : undefined
    // setHiddenProjects reads keptKey, which projectsSlot and searchScope make.
  }, [projectsSlot, projects, homeTitle, hiddenProjects, searchScope])

  useEffect(() => {
    if (!menu && !headingMenu) return
    const close = () => {
      setMenu(null)
      setHeadingMenu(null)
    }
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close()
    window.addEventListener('click', close)
    window.addEventListener('keydown', onKey)
    window.addEventListener('blur', close)
    return () => {
      window.removeEventListener('click', close)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('blur', close)
    }
  }, [menu, headingMenu])

  // A pinned chat put in a category leaves Pinned, as its Unpin line does it (issue 1238).
  async function unpinForCategory(row: ChatRow): Promise<boolean> {
    const scope = searchScope
    // Another combined host's chat unpins on its own host, as its Pin line does (issue 1427).
    const ok = isOther(row) ? row.pinned && (await onPinOther?.(row)) : await onUnpin?.(row)
    if (ok && latest.current.searchScope === scope) latest.current.dropPin(row)
    return !!ok
  }
  async function newChatCategory(row: ChatRow) {
    setMenu(null)
    const name = cleanName(await askText(t('New Category'), '', { confirm: t('Create'), maxLength: 40 }))
    if (name && categories) fileChat(categories.file, row, name, () => unpinForCategory(row))
  }
  async function renameChatCategory(old: string) {
    setHeadingMenu(null)
    if (!categories) return
    await promptRenameChatCategory(categories, old)
  }
  async function deleteChatCategory(name: string) {
    setHeadingMenu(null)
    if (!categories) return
    await promptDeleteChatCategory(categories, name)
  }

  function finishRename(save: boolean) {
    if (!renaming) return
    const row = rows?.find(r => r.id === renaming.id)
    const title = renaming.title.trim()
    setRenaming(null)
    if (save && row && title && title !== row.title) onRename?.(row, title)
  }
  const pinOrder = usePinnedOrder(searchScope, rows, prefsHttp, otherRows, otherPrefsHttp, combinedGroup)
  // The column: shown with two or more profiles, every combined dashboard's counted, as the phone's strip is.
  const tiles = useMemo<MixedTile[]>(
    () => profileTiles ?? (bots ?? []).map(bot => ({ key: bot.name, host: '', bot, own: true })),
    [profileTiles, bots]
  )
  // All profiles, grouped by profile: a section per profile with its pinned chats and five newest (issue 1560, #1571).
  // Offered under All with two or more profiles, as the profile strip is.
  const canGroup = !profile && !otherProfile && tiles.length > 1
  const [groupByProfile, setGroupByProfile] = useState(readGroupByProfile)
  const grouped = canGroup && groupByProfile
  const [showingAll, setShowingAll] = useState<Set<string>>(() => new Set())
  const [closedSections, setClosedSections] = useState<string[]>(readClosedSections)
  // A renamed category keeps its folded and Show-more state whichever window renamed it (heading, row, header, or pop-out).
  useEffect(() => {
    const migrate = (oldKey: string, newKey: string) => {
      setClosedSections(current => (current.includes(oldKey) ? [...new Set(current.map(k => (k === oldKey ? newKey : k)))] : current))
      setShowingAll(current => {
        if (!current.has(oldKey)) return current
        const next = new Set(current)
        next.delete(oldKey)
        next.add(newKey)
        return next
      })
    }
    const onRenamed = (event: Event) => {
      const { oldKey, newKey } = (event as CustomEvent<{ oldKey: string; newKey: string }>).detail
      migrate(oldKey, newKey)
    }
    const onStorage = (event: StorageEvent) => {
      if (event.key !== CHAT_CATEGORY_RENAMED_STORAGE || !event.newValue) return
      try {
        const parsed = JSON.parse(event.newValue) as { oldKey?: unknown; newKey?: unknown }
        if (typeof parsed.oldKey === 'string' && typeof parsed.newKey === 'string') migrate(parsed.oldKey, parsed.newKey)
      } catch {
        // Ignore malformed cross-window payloads.
      }
    }
    window.addEventListener(CHAT_CATEGORY_RENAMED, onRenamed)
    window.addEventListener('storage', onStorage)
    return () => {
      window.removeEventListener(CHAT_CATEGORY_RENAMED, onRenamed)
      window.removeEventListener('storage', onStorage)
    }
  }, [])
  const toggleSection = (p: string) => {
    const next = closedSections.includes(p) ? closedSections.filter(x => x !== p) : [...closedSections, p]
    setClosedSections(next)
    writeClosedSections(next)
  }
  const sectionKey = (section: ListSection) => section.key
  const profileTitle = (p: string) => bots?.find(b => b.name.toLowerCase() === p)?.title ?? p
  // Show in All: the profiles All lists, kept by the names left out (the phone's sheet from the All chip).
  const [leftOut, setLeftOut] = useState<string[]>(readLeftOut)
  const [showInAll, setShowInAll] = useState(false)
  const botNames = useMemo(() => (bots ?? []).map(b => b.name), [bots])
  const allLeftOut = canGroup ? leftOut : []
  // Filter › Sources › Show in Chats, kept per dashboard and profile (issue 3483). All with several profiles asks
  // each row's own profile, so the menu and the chip are on one profile's list, or All's only profile, where the
  // choice is made (a one-profile dashboard lists All).
  const [sourcesVersion, setSourcesVersion] = useState(0)
  const readSources = useMemo(
    () => hiddenSourcesReader(),
    // sourcesVersion: read again after a write.
    [sourcesVersion]
  )
  const sourcesProfile = useMemo(() => {
    if (profile) return profile
    const included = includedInAll(botNames, allLeftOut)
    return included.length === 1 ? included[0] : null
  }, [profile, botNames, allLeftOut])
  const hiddenSources = useMemo(
    () => (sourcesProfile && !otherProfile ? readSources(searchScope, sourcesProfile) : new Set<ChatSource>()),
    [readSources, searchScope, sourcesProfile, otherProfile]
  )
  const setHiddenSources = (sources: ChatSource[]) => {
    if (!sourcesProfile) return
    writeHiddenSources(searchScope, sourcesProfile, sources)
    noteListHidingChanged()
    setSourcesVersion(v => v + 1)
  }

  // New Chat under All asks which profile, as the phone's "New chat in" menu does (issue 394).
  // In the column's order (Bots Home's, every combined dashboard's profiles), the main ones first.
  // Show in All leaves out this dashboard's profiles only, as it does in the chat list; other dashboards' are theirs.
  const newChatIn = useMemo(() => {
    if (!canGroup) return []
    const own = new Set(includedInAll(tiles.filter(tile => tile.own).map(tile => tile.bot.name), allLeftOut).map(p => p.toLowerCase()))
    const listed = tiles.filter(tile => !tile.own || own.has(tile.bot.name.toLowerCase()))
    return [...listed.filter(tile => tile.bot.isDefault), ...listed.filter(tile => !tile.bot.isDefault)]
  }, [canGroup, tiles, allLeftOut])
  const [botQuery, setBotQuery] = useState('')
  const shownBots = useMemo(() => newChatIn.filter(tile => matchesBot(tile.bot.name, tile.bot.title, botQuery)), [newChatIn, botQuery])
  const newChatMenu = useHeaderMenu()
  // The field exists only while the menu is open: a query left over would greet the next open with stale text.
  useEffect(() => {
    if (!newChatMenu.open && botQuery) setBotQuery('')
  }, [newChatMenu.open, botQuery])
  const includeInAll = (name: string, on: boolean) => {
    const next = on ? leftOut.filter(p => p.toLowerCase() !== name.toLowerCase()) : [...leftOut, name]
    setLeftOut(next)
    writeLeftOut(next)
    noteListHidingChanged()
  }
  const filterContext = useMemo(
    () => (marks ? { marks, running: runningIds, waiting: waitingIds, done: isDone ?? (() => false), underSource } : null),
    [marks, runningIds, waitingIds, isDone]
  )
  // The chats the list shows before any filter: the profile chosen's, or All's (state/listedChats, which the app
  // icon's number reads too).
  const inShown = useMemo(
    () => inListScope(rows, { profile, otherProfile: !!otherProfile, botNames, leftOut }),
    [rows, profile, otherProfile, botNames, leftOut]
  )
  // The Sources the menu offers: the ones the chats shown come from, so none lists nothing.
  const shownSources = useMemo(() => sourcesIn(inShown), [inShown])
  // What applies: without stars and read state nothing filters; In progress and Done sit out on a plugin that keeps
  // no Done marks, and a source none of the chats shown comes from sits out, rather than empty the list.
  // Filter › Dashboards (issue 3899): in All with other combined dashboards' chats listed, this one and each of theirs.
  const dashboardChoices = useMemo(() => {
    if (profile || otherProfile || !searchScope) return []
    const hosts = [...new Set(otherRows.map(r => r.host))].filter(h => h !== searchScope)
    if (!hosts.length) return []
    const named = (host: string) => badgeFor?.(host)?.name ?? hostName(host)
    return [searchScope, ...hosts.sort((a, b) => named(a).localeCompare(named(b)))].map(host => ({ host, name: named(host) }))
  }, [profile, otherProfile, searchScope, otherRows, badgeFor])
  const active = useMemo(
    () =>
      marks
        ? selection.filter(k =>
            isHostKey(k)
              ? dashboardChoices.some(c => c.host === k.slice(5))
              : isSourceKey(k)
                ? shownSources.length > 1 && shownSources.includes(k.slice(7) as ChatSource)
                : (k !== 'inprogress' && k !== 'done') || !!isDone
          )
        : [],
    [marks, selection, shownSources, isDone, dashboardChoices]
  )
  // The dashboards chosen (none: every one), and the filters that narrow each one's chats.
  const chosenHosts = useMemo(() => new Set(active.filter(isHostKey).map(k => k.slice(5))), [active])
  const narrowing = useMemo(() => active.filter(k => !isHostKey(k)), [active])
  // A status, Starred, In progress or Done is a lookup, not a browse: every match, flat; a source or a dashboard alone is still a browse.
  const looksUp = narrowing.some(k => !isSourceKey(k))
  // A search or a lookup lists every match flat: a folded group must never hide one.
  const sectionClosed = (section: ListSection) =>
    sectionFolded(section.key, closedSections, !!query.trim() || looksUp)
  // Pinned rows move while the list shows every pinned chat: not during a search or under a filter, nor grouped by profile.
  const canReorder = !query.trim() && !active.length
  // Only grouped by profile does the open chat change what's listed (its section keeps it past the cap), so a click elsewhere doesn't list again.
  const groupOpenId = grouped ? selectedId : null
  // Chat categories (issue 3658): once a chat is filed, Pinned, then today's chats (filed or not), then a heading per
  // category with its older chats, then the older days; a search or a lookup lists every match by day, a filed one
  // naming its category.
  const filedCategories = categories?.categories
  // Another dashboard's face lists that profile's chats alone, which its own list heads (issue 3899 review).
  const categorizes = !grouped && !otherProfile && !!filedCategories && Object.keys(filedCategories.chats).length > 0 && !query.trim() && !looksUp
  const categoryOpenId = categorizes ? selectedId : null
  const { sections, listed, listedOthers, searchedOthers, allowed, pinnedSection, nesting, hidesEverything } = useMemo(() => {
    const q = searchFold(query.trim())
    const inProfile = inShown
    // Filter › Dashboards without this one leaves only the others' chats (issue 3899).
    const ownShown = !chosenHosts.size || chosenHosts.has(searchScope)
    const hostShown = (host: string) => !chosenHosts.size || chosenHosts.has(host)
    const selected = !ownShown ? [] : marks && narrowing.length ? selectRows(inProfile, narrowing, filterContext!) : inProfile
    // A search looks through every chat, a hidden project's or source's too; Needs approval keeps every wait, as the
    // amber dot counts them, and a source the filter chose lists its chats.
    const listsWaits = narrowing.includes('waiting')
    const chosenSources = new Set(narrowing.filter(isSourceKey).map(k => k.slice(7)))
    // What Filter › Projects and Filter › Sources leave out, as the app icon's number reads it (state/listedChats).
    const hiding = { projects: hiddenProjects, projectsIndex, sources: readSources, host: searchScope }
    const sourced = q ? selected : selected.filter(r => !listHides(r, hiding, listsWaits && waitingIds.has(r.id), chosenSources))
    const matches = (r: ChatRow) => exact ? matchesSessionId(r, trimmed) : searchText(r).includes(q)
    const filtered = q ? sourced.filter(matches) : sourced
    // Another combined host's chats, only in All with no filter but Filter › Dashboards: found by title or by the host's
    // name, and left out by their own host's source choices. Another dashboard's face shows only its profile's, and none
    // of this dashboard's.
    const others = otherProfile
      ? otherRows.filter(r => r.host === otherProfile.host && sameProfile(r, otherProfile.name) && (!q || matches(r)))
      : !profile && !narrowing.length
        ? otherRows.filter(
            r =>
              hostShown(r.host) &&
              (q ? matches(r) || (!exact && searchFold(badgeFor?.(r.host)?.name ?? '').includes(q)) : !listHides(r, { ...hiding, projects: new Set<string>(), host: r.host }))
          )
        : []
    // The other hosts' chats In messages searches the profiles of: those the list shows while browsing, whatever the
    // words typed, as this dashboard's are its whole list's (a message-only match is what it's for).
    const searchedOthers = otherProfile
      ? otherRows.filter(r => r.host === otherProfile.host && sameProfile(r, otherProfile.name))
      : !profile && !narrowing.length
        ? otherRows.filter(r => hostShown(r.host) && !listHides(r, { ...hiding, projects: new Set<string>(), host: r.host }))
        : []
    const sections = sectionRows(grouped ? filtered : [...filtered, ...others])
    // The Pinned section in the person's order, arranged from every pinned chat the view holds (including other combined hosts in All or their profile).
    const otherPinnedBase = otherProfile
      ? otherRows.filter(r => r.host === otherProfile.host && sameProfile(r, otherProfile.name) && r.pinned)
      : !profile && !narrowing.length
        ? otherRows.filter(r => r.pinned && hostShown(r.host))
        : []
    const pinned = pinOrder.arrange(sectionRows([...(ownShown ? inProfile.filter(r => r.pinned) : []), ...otherPinnedBase])[0]?.rows ?? [])
    const shown = new Set([...filtered, ...others].map(rowKey))
    const arranged: ListSection[] = grouped
      ? profileGroups(
          filtered,
          includedInAll(botNames, allLeftOut),
          {
            // A search or a status or Starred filter lists every match; a source filter is still a browse.
            capped: !q && !looksUp,
            showsAll: p => showingAll.has(p),
            openId: groupOpenId,
            pinnedOrder: list => arrangePinned(list, pinOrder.orders)
          }
        ).map(group => ({ title: profileTitle(group.profile), rows: group.rows, key: group.profile, profile: group.profile, hidden: group.hidden, extra: group.extra }))
      : sections.map(section => (section.rows[0]?.pinned ? { ...section, rows: pinned.filter(r => shown.has(rowKey(r))) } : section))
    const categorized: ListSection[] =
      categorizes && filedCategories
        ? withCategoryHeadings(arranged, filedCategories, {
            fileable: () => true,
            categoryOf: categories!.categoryOf,
            showsAll: key => showingAll.has(key),
            openId: categoryOpenId,
            pinnedKey: PINNED_KEY,
            freshKey: 'date:today'
          })
        : arranged
    if (grouped) {
      // A section per other host, after this host's profiles: pinned chats first (uncapped), then its newest five until Show more.
      for (const host of [...new Set(others.map(r => r.host))]) {
        const key = `host:${host}`
        const hostRows = others.filter(r => r.host === host)
        const hostPinned = pinOrder.arrange(hostRows.filter(r => r.pinned).sort((a, b) => (b.activeAt ?? 0) - (a.activeAt ?? 0)))
        const hostRest = hostRows.filter(r => !r.pinned).sort((a, b) => (b.activeAt ?? 0) - (a.activeAt ?? 0))
        const all = [...hostPinned, ...hostRest]
        if (q || looksUp) {
          arranged.push({ title: badgeFor?.(host)?.name ?? host, rows: all, key, profile: key, hidden: 0, extra: 0 })
          continue
        }
        const kept = new Set(hostRest.slice(0, OTHER_HOST_ROWS).map(r => r.id))
        const shownHost = all.filter(r => r.pinned || kept.has(r.id) || r.id === groupOpenId)
        const capHides = all.length - shownHost.length
        arranged.push({
          title: badgeFor?.(host)?.name ?? host,
          rows: showingAll.has(key) ? all : shownHost,
          key,
          profile: key,
          hidden: showingAll.has(key) ? 0 : capHides,
          extra: showingAll.has(key) ? capHides : 0
        })
      }
    }
    // A job under the call or chat it came from, while the list is a browse: a search or a filter lists every row flat (the phone's nests).
    const nesting = !q && !narrowing.length ? nestRows(categorized.flatMap(section => section.rows.filter(r => !isOther(r)))) : EMPTY_NESTING
    const nestedOut = nesting.nested.size
      ? categorized
          .map(section => ({ ...section, rows: section.rows.filter(r => isOther(r) || !nesting.nested.has(r.id)) }))
          // A category whose chats all nested under their parents has nothing left to head.
          .filter(section => (section.category ? section.rows.length : section.profile !== undefined || section.rows.length))
      : categorized
    return {
      sections: nestedOut,
      listed: filtered,
      listedOthers: others,
      searchedOthers,
      allowed: active.length ? sourced : undefined,
      pinnedSection: pinned,
      nesting,
      hidesEverything: !filtered.length && selected.length > 0 && !q
    }
  }, [rows, inShown, query, exact, trimmed, profile, marks, active, narrowing, chosenHosts, looksUp, filterContext, pinOrder.orders, pinOrder.arrange, grouped, showingAll, groupOpenId, bots, botNames, allLeftOut, otherRows, otherProfile, badgeFor, hiddenProjects, projectsIndex, waitingIds, readSources, searchScope, categorizes, filedCategories, categories, categoryOpenId])
  /**
   * The pins a pinned row moves among: the Pinned section, or grouped by
   * profile its own section's, so a move there orders only that profile's
   * pins, as the phone's section does.
   */
  const pinsBeside = (row: ChatRow): ChatRow[] => {
    if (!grouped) return pinnedSection
    return sections.find(section => section.profile !== undefined && section.rows.some(r => rowKey(r) === rowKey(row)))?.rows.filter(r => r.pinned) ?? []
  }
  const movePinned = (row: ChatRow, to: number) => {
    const pins = pinsBeside(row)
    const from = pins.findIndex(r => rowKey(r) === rowKey(row))
    const next = moved(pins, from, to)
    if (next !== pins) pinOrder.reorder(next, !grouped && !profile && !otherProfile)
  }
  const rowsByKey = useMemo(() => new Map(sections.flatMap(section => section.rows).map(row => [rowKey(row), row] as const)), [sections])
  const [expandedNests, setExpandedNests] = useState<Set<string>>(readExpandedNests)
  // A nested chat shows under its top-level parent, so it is out of the list only while a section draws that parent:
  // a folded section draws nothing, and the chat's own category heading then has to count it (desktop#1352).
  const nestedShown = useMemo(() => {
    if (!nesting.nested.size) return new Set<string>()
    const drawn = new Set(sections.filter(section => !sectionClosed(section)).flatMap(section => section.rows.map(row => row.id)))
    return nestedUnderDrawn(nesting, drawn)
  }, [sections, nesting, closedSections, query, looksUp])
  // The open chat's parents stay open, so its row shows.
  const openAncestors = useMemo(() => ancestorsOf(nesting, selectedId), [nesting, selectedId])
  const toggleNest = (id: string, open: boolean) =>
    setExpandedNests(current => {
      const next = new Set(current)
      if (open) next.add(id)
      else next.delete(id)
      writeExpandedNests(next)
      return next
    })
  type Item = { row: ChatRow; depth: number } | { nest: ChatRow; depth: number; open: boolean }
  const withNests = (list: ChatRow[]): Item[] => {
    if (!nesting.children.size) return list.map(row => ({ row, depth: 0 }))
    const out: Item[] = []
    const walk = (row: ChatRow, depth: number) => {
      out.push({ row, depth })
      if (!nesting.children.has(row.id)) return
      const open = expandedNests.has(row.id) || openAncestors.has(row.id)
      out.push({ nest: row, depth, open })
      if (open) for (const child of nesting.children.get(row.id)!) walk(child, depth + 1)
    }
    for (const row of list) walk(row, 0)
    return out
  }
  const [dragging, setDragging] = useState<string | null>(null)
  // In messages: Hermes' full-text search, on the profile shown or every profile the list holds. Another
  // combined dashboard's are searched through its kept connection, as the phone's are (#3280): its face's
  // profile alone, or in All every profile its listed chats come from, while All lists them.
  const searchTargets = useMemo<SearchTarget[]>(() => {
    if (otherProfile) return [{ host: otherProfile.host, profile: otherProfile.name, far: true }]
    // A filter is about chats, and finds no workstream.
    const atWork = work && !active.length ? work.bots.filter(bot => bot.chats.length || bot.sessions?.length) : []
    const own: SearchTarget[] = !rows || (chosenHosts.size > 0 && !chosenHosts.has(searchScope))
      ? []
      : (profile
          ? [profile]
          : searchedProfiles(
              rows.filter(r => shownInAll(r.profile, botNames, allLeftOut)).map(r => r.profile || 'default'),
              atWork.filter(bot => !bot.host && shownInAll(bot.profile, botNames, allLeftOut)).map(bot => bot.profile)
            )
        ).map(name => ({ host: searchScope, profile: name }))
    if (profile) return own
    const far = [...new Set([...searchedOthers.map(row => row.host), ...atWork.flatMap(bot => bot.host ?? [])])]
    const others = far.flatMap(host =>
      searchedProfiles(
        searchedOthers.filter(row => row.host === host).map(row => row.profile || 'default'),
        atWork.filter(bot => bot.host === host).map(bot => bot.profile)
      ).map(name => ({ host, profile: name, far: true }))
    )
    return [...own, ...others]
  }, [rows, profile, otherProfile, botNames, allLeftOut, searchScope, searchedOthers, chosenHosts, active, work])
  const content = useContentSearch(knownId ? '' : query, searchTargets, searchHttp)
  // The workstreams found by name: the bots' this list shows chats of. A filter is about chats, and lists none.
  const [everyWork, setEveryWork] = useState(false)
  useEffect(() => setEveryWork(false), [query, profile, otherProfile?.host, otherProfile?.name, active.length > 0])
  const workFound = useMemo(() => {
    if (!work || exact || active.length || !query.trim()) return []
    const bots = work.bots.filter(bot =>
      otherProfile
        ? bot.host === otherProfile.host && sameName(bot.profile, otherProfile.name)
        : profile
          ? !bot.host && sameName(bot.profile, profile)
          : !!bot.host || shownInAll(bot.profile, botNames, allLeftOut)
    )
    return workNamed(bots, query)
  }, [work, exact, active, query, profile, otherProfile, botNames, allLeftOut])
  // One still behind Show more isn't drawn by name yet, so a message found in it shows below.
  const workDrawn = useMemo(() => (everyWork ? workFound : workFound.slice(0, WORK_SHOWN_FIRST)), [everyWork, workFound])
  const contentMatches = useMemo(
    () =>
      !knownId && content.hits.length
        ? contentRows(
            content.hits.filter(hit => hit.host || !(hiddenSearchIds?.has(hit.sessionId) || (hit.lineageRoot && hiddenSearchIds?.has(hit.lineageRoot)))),
            [...listed, ...listedOthers], [...(rows ?? []), ...otherRows], allowed,
            work ? hit => workOfHit(hit, work.bots) : undefined
          ).filter(m => !m.work || !workDrawn.some(found => found.key === m.work!.key)).filter(m =>
            isOther(m.row) ? !otherProfile || (m.row.host === otherProfile.host && sameProfile(m.row, otherProfile.name)) : !otherProfile && (!profile || sameProfile(m.row, profile))
          ).map(m => (m.known || isOther(m.row) ? m : { ...m, row: withGuestStarter(m.row, guestChats) }))
        : [],
    [knownId, hiddenSearchIds, guestChats, content.hits, listed, listedOthers, rows, otherRows, allowed, profile, otherProfile, work, workDrawn]
  )
  // The column: shown with two or more profiles, every combined dashboard's counted, as the phone's strip is.
  // Settings › Appearance › Profiles in Chats can put them in a menu above the list instead (desktop#2341).
  const profileSwitch = useProfileSwitch()
  const showProfiles = !!onProfile && tiles.length > 1
  const showColumn = showProfiles && profileSwitch === 'column'
  // Each of this dashboard's profiles: whether it has unread chats, and how many wait on the person.
  const profileMarks = useMemo(() => {
    const unread = new Set<string>()
    const waits = new Map<string, number>()
    for (const row of rows ?? []) {
      const p = (row.profile ?? 'default').toLowerCase()
      if (waitingIds.has(row.id)) waits.set(p, (waits.get(p) ?? 0) + 1)
      else if (marks && isUnread(marks, row)) unread.add(p)
    }
    return { unread, waits }
  }, [rows, waitingIds, marks])
  // Group chats: what the filters, the search and Settings leave of them.
  const groupsHidden = !useGroupChatsShown(searchScope)
  const groupsUnder = (filters: ChatFilterKey[], words: string) =>
    groups && !(words && exact) ? groupsInView(groups.groups, { here: searchScope, profile, otherHost: otherProfile?.host, filters, query: words, openKey: groups.openKey, hidden: groupsHidden }) : []
  const shownGroups = groupsUnder(otherProfile ? [] : active, trimmed)
  const groupsAt = groupsPlace(sections, grouped)
  const groupsSection = shownGroups.length ? (
      <ChatsGroups
        source={groups!}
        groups={shownGroups}
        bots={bots ?? []}
        badgeFor={badgeFor}
        closed={sectionFolded(GROUPS_KEY, closedSections, !!trimmed || looksUp)}
        onToggle={() => toggleSection(GROUPS_KEY)}
        showsAll={showingAll.has(GROUPS_KEY)}
        onShowAll={
          trimmed || looksUp
            ? undefined
            : all =>
                setShowingAll(current => {
                  const next = new Set(current)
                  if (all) next.add(GROUPS_KEY)
                  else next.delete(GROUPS_KEY)
                  return next
                })
        }
      />
    ) : null
  // The Filter menu's counts: each choice beside the other groups' choices, alone in its own (the phone's facet).
  const choice = (key: ChatFilterKey, label: string): FilterChoice => ({
    key,
    label,
    // This dashboard's chats count only while Filter › Dashboards lists them.
    count:
      (filterOpen && filterContext && (!chosenHosts.size || chosenHosts.has(searchScope)) ? selectRows(inShown, facetOf(active, key), filterContext).length : 0) +
      (filterOpen ? groupsUnder(facetOf(active, key), '').length : 0)
  })
  // Filter › Dashboards' counts: this one's chats under the other filters; another's while nothing else narrows, as
  // only then does the list show them. Its group chats too.
  const dashboardChoice = ({ host, name }: { host: string; name: string }): FilterChoice => ({
    key: `host:${host}`,
    label: name,
    count: !filterOpen
      ? 0
      : groupsUnder([...narrowing, `host:${host}`], '').length +
        (host === searchScope
        ? filterContext && narrowing.length
          ? selectRows(inShown, narrowing, filterContext).length
          : inShown.length
        : narrowing.length
          ? 0
          : otherRows.filter(r => r.host === host).length)
  })
  // The empty list's words: the phone's emptyStateFilter, Starred first, then In progress or Done, then a status.
  const emptyFilter =
    (active.includes('starred') ? 'starred' : null) ??
    active.find(k => k === 'inprogress' || k === 'done') ??
    active.find(k => k === 'unread' || k === 'running' || k === 'waiting') ??
    null
  // Why chats are missing, said above the rows in place of a misleading "No chats yet." (desktop#400):
  // the profiles shown whose chats Hermes couldn't read, and a list that holds the gateway's own profile's
  // chats alone, where only that profile ('default', as its rows go unnamed) has any to show.
  const unreadShown = otherProfile
    ? []
    : unread.filter(u => (profile ? sameName(u.profile, profile) : shownInAll(u.profile, botNames, allLeftOut)))
  const othersMissing =
    ownProfileOnly && !otherProfile && (profile ? !sameName(profile, 'default') : includedInAll(botNames, allLeftOut).length > 1)
  // When a note above says why nothing is listed, the empty list's own words would only mislead.
  const explained = unreadShown.length > 0 || othersMissing
  // The chip: the filters chosen, or All, then what Filter › Projects hides (Home by name, since its chats are in no project).
  const hiddenOthers = [...hiddenProjects].filter(id => id !== NO_PROJECT).length
  const chipParts = [
    ...active.map(k =>
      isHostKey(k) ? (dashboardChoices.find(c => c.host === k.slice(5))?.name ?? hostName(k.slice(5))) : isSourceKey(k) ? sourceName(k.slice(7) as ChatSource) : FILTER_LABELS[k]()
    ),
    ...(hiddenProjects.has(NO_PROJECT) ? [homeTitle ? t('{name} hidden', { name: homeTitle }) : t('Chats outside projects hidden')] : []),
    ...(hiddenOthers ? [hiddenOthers === 1 ? t('1 project hidden') : t('{count} projects hidden', { count: hiddenOthers })] : []),
    ...(hiddenSources.size === 1
      ? [t('{source} chats hidden', { source: sourceName([...hiddenSources][0]) })]
      : hiddenSources.size
        ? [t('{count} sources hidden', { count: hiddenSources.size })]
        : [])
  ]
  // The Show in Chats page: the other apps' sources the profile's chats come from, and the hidden ones.
  const sourceChoices = useMemo(() => {
    if (!sourcesProfile || otherProfile) return undefined
    const list = offeredSources(shownSources, hiddenSources)
    return list.length
      ? { list: list.map(key => ({ key, label: sourceName(key) })), hidden: hiddenSources, onHidden: (sources: ChatSource[]) => setHiddenSources(sources) }
      : undefined
    // setHiddenSources reads sourcesProfile and searchScope.
  }, [sourcesProfile, otherProfile, shownSources, hiddenSources, searchScope])
  const waitingShown = useMemo(() => inShown.filter(r => waitingIds.has(r.id)).length, [inShown, waitingIds])
  const botName = (row: ChatRow) => {
    if (!row.profile || row.profile === 'default' || profile) return null
    return bots?.find(b => b.name === row.profile)?.title ?? row.profile
  }
  // The phone's row picture (V2ChatsView badgesRows: All, not grouped by profile, whose section says whose chat it
  // is): each row's bot leads it as a face in place of the "Name · " text. A search lists matches, so its rows keep the text.
  // Looked up the way shownInAll names a row's profile (lower-cased), so a row All lists always finds its bot.
  const botsByName = useMemo(() => new Map((bots ?? []).map(b => [b.name.toLowerCase(), b])), [bots])
  const rowFaces = canGroup && !grouped && !query.trim()
  // Another dashboard's row takes its face from that host's own roster (kept while it is connected), its picture read from that host.
  const rowBot = (row: ChatRow): Bot | null => {
    if (!rowFaces) return null
    const name = (row.profile || 'default').toLowerCase()
    if (!isOther(row)) return botsByName.get(name) ?? null
    return keptRosters.get(row.host)?.bots.find(b => b.name.toLowerCase() === name) ?? null
  }

  // Bring the open chat into view once its row is there: a chat just made
  // from the composer shows up a moment after its first send.
  const scroller = useRef<HTMLDivElement>(null)
  // A chat with a new message glides up to its new place (docs/design/animation-libraries.md).
  useListMotion(scroller)
  const revealed = useRef<string | null>(null)
  // Dragging a pinned chat near the list's top or bottom edge scrolls it, so a chat far down moves to the
  // top in one drag (issue 396). The loop runs every frame while the pointer stays near an edge, held still or
  // moving, and stops when it leaves both edges or the drag ends; the next move near an edge starts it again.
  const edge = useRef<{ y: number; frame: number }>({ y: 0, frame: 0 })
  const stopEdgeScroll = () => {
    cancelAnimationFrame(edge.current.frame)
    edge.current.frame = 0
  }
  const edgeScroll = () => {
    const box = scroller.current
    const state = edge.current
    state.frame = 0
    if (!box) return
    const rect = box.getBoundingClientRect()
    const step = edgeScrollStep(state.y, rect.top, rect.bottom)
    if (!step) return
    const before = box.scrollTop
    box.scrollTop += step
    // At the list's end the scroll doesn't move: stop until the next move near an edge.
    if (box.scrollTop === before) return
    state.frame = requestAnimationFrame(edgeScroll)
  }
  useEffect(() => {
    if (!dragging) stopEdgeScroll()
  }, [dragging])
  useEffect(() => stopEdgeScroll, [])
  const present = !!selectedId && sections.some(s => s.rows.some(r => r.id === selectedId))
  // A job nested under its call is listed by the row at the top of its nest.
  const listedAs = !selectedId
    ? null
    : present
      ? selectedId
      : sections.flatMap(s => s.rows).find(r => openAncestors.has(r.id))?.id ?? null
  useEffect(() => {
    if (!listedAs || revealed.current === selectedId) return
    // In a folded group its row isn't drawn yet: the unfold below draws it, and this runs again.
    const row = scroller.current?.querySelector('.row[aria-current="true"]')
    if (!row) return
    revealed.current = selectedId
    row.scrollIntoView({ block: 'nearest' })
  }, [listedAs, selectedId, closedSections])
  // A chat opened from a notification or a link must be visible, even when its group was folded.
  // Once per chat, when its row is first listed: folding the open chat's group afterwards keeps it folded.
  const unfoldedFor = useRef<string | null>(null)
  useEffect(() => {
    // A group chat open over the chat leaves its group as it was, for the way back.
    if (!selectedId && !groups?.openKey) unfoldedFor.current = null
    if (!listedAs || unfoldedFor.current === selectedId) return
    unfoldedFor.current = selectedId
    const key = foldedKeyForSelection(sections, listedAs)
    if (key && closedSections.includes(key)) toggleSection(key)
  }, [listedAs, selectedId])

  // What a row's handlers read, so they keep one identity and memoized rows skip a redraw (desktop#199).
  const latest = useRef({ onSelect, onOpenInTab, finishRename, dropPin: pinOrder.drop, searchScope })
  latest.current = { onSelect, onOpenInTab, finishRename, dropPin: pinOrder.drop, searchScope }
  const rowHandlers = useMemo<RowHandlers>(
    () => ({
      select: (row, e) => {
        const { onSelect, onOpenInTab } = latest.current
        if (e && onOpenInTab && opensInTab(e)) onOpenInTab(row)
        else onSelect(row)
      },
      menuAt: (row, x, y) => {
        setHeadingMenu(null)
        setMenu({ row, x, y })
      },
      toggleMenu: (row, x, y) => {
        setHeadingMenu(null)
        setMenu(m => (m?.row.id === row.id ? null : { row, x, y }))
      },
      rename: (id, title) => setRenaming({ id, title }),
      finishRename: save => latest.current.finishRename(save)
    }),
    []
  )
  const today = startOfDay(Date.now())
  // The wrapper is a div since the clear control joined the field (#420), so unlike the sibling
  // fields' labels it no longer focuses the field by itself; forward its clicks, and leave the
  // clear control's own press alone.
  const focusSearch = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement
    if (target === searchRef.current || target.closest('button')) return
    e.preventDefault()
    searchRef.current?.focus()
  }

  /** A workstream the search found: its name, whose it is, and where it stands, or the line its messages matched on. */
  const workRow = (match: WorkMatch, snippet?: SnippetRun[]) => (
    <div key={match.key} className="row-wrap">
      <button className="row" aria-current={match.sessionId === selectedId ? 'true' : undefined} onClick={() => work?.onOpen(match)}>
        <span className="row-top">
          <span className="row-title">
            {match.host && badgeFor?.(match.host) ? <HostBadgeMark badge={badgeFor(match.host)!} /> : null}
            {match.title}
          </span>
          <span className="meta work-place">{matchPlace(match)}</span>
        </span>
        <span className="meta content-snippet">
          {snippet ? snippet.map((run, i) => (run.match ? <mark key={i}>{run.text}</mark> : <span key={i}>{run.text}</span>)) : match.note}
        </span>
      </button>
    </div>
  )
  const profileUnread = (tile: MixedTile) => tile.own && profileMarks.unread.has(tile.bot.name.toLowerCase())
  const profileWaits = (tile: MixedTile) => (tile.own ? (profileMarks.waits.get(tile.bot.name.toLowerCase()) ?? 0) : (otherWaits?.(tile) ?? 0))
  const openShowInAll = canGroup ? () => setShowInAll(true) : undefined
  const showInAllPanel =
    showInAll && bots ? (
      <ShowInAll
        bots={bots}
        leftOut={leftOut}
        onInclude={includeInAll}
        groupByProfile={groupByProfile}
        onGroupByProfile={on => {
          setGroupByProfile(on)
          writeGroupByProfile(on)
        }}
        onClose={() => setShowInAll(false)}
      />
    ) : null

  return (
    <section className={`chatlist${showColumn ? ' has-column' : ''}`} aria-label={t('Chats')}>
      {showColumn ? (
        <div className="profile-column-wrap">
          <ProfileColumn
            tiles={tiles}
            profile={profile}
            otherProfile={otherProfile}
            onProfile={onProfile!}
            onOther={onOtherProfile}
            badgeFor={tileBadge}
            unread={profileUnread}
            waits={profileWaits}
            onShowInAll={openShowInAll}
            onEditProfile={onEditProfile}
            onMove={onMoveProfile}
          />
          {showInAllPanel}
        </div>
      ) : null}
      {showProfiles && !showColumn && showInAllPanel ? <div className="show-in-all-over">{showInAllPanel}</div> : null}
      <div className="chatlist-main">
      <div className="chatlist-head">
        <h1>{t('Chats')}</h1>
        {onPinnedReplies ? (
          <button className="round" aria-label={t('Pinned replies')} title={t('Pinned replies')} onClick={onPinnedReplies}>
            <Icon name="pin" />
          </button>
        ) : null}
        {onProjects ? (
          <button className="round" aria-label={t('Projects')} title={t('Projects')} onClick={onProjects}>
            <Icon name="folder" />
          </button>
        ) : null}
        <button
          className="round"
          aria-label={t('New chat')}
          title={t('New chat')}
          data-tip-keys={glyphs('new-chat', window.conduit.platform === 'darwin')}
          aria-haspopup={newChatIn.length > 1 ? 'menu' : undefined}
          aria-expanded={newChatIn.length > 1 ? !!newChatMenu.open : undefined}
          onClick={e => {
            if (otherProfile) return onNewChat(otherProfile.name, otherProfile.host)
            // With fewer than two offered, the one is this dashboard's (a far tile only comes with its own dashboard's,
            // since canGroup needs two tiles and Show in All never leaves this dashboard with none).
            if (newChatIn.length < 2) return onNewChat(newChatIn[0]?.bot.name)
            // The window's click closes the menu; this one opens it, so it closes a row's menu itself.
            e.stopPropagation()
            setMenu(null)
            const box = e.currentTarget.getBoundingClientRect()
            newChatMenu.setOpen(current => (current ? null : { x: box.right, y: box.bottom + 6, fromRight: true }))
          }}
        >
          <Icon name="plus" />
        </button>
        <HeaderMenu
          menu={newChatMenu}
          title={t('New chat in')}
          items={shownBots.map(tile => {
            const badge = tileBadge?.(tile) ?? null
            const label = tile.bot.title || tile.bot.name
            return {
              key: tile.key || `${tile.host}\u001f${tile.bot.name.toLowerCase()}`,
              label,
              title: badge ? `${label} · ${badge.name}` : label,
              badge: badge ? <HostBadgeMark badge={badge} /> : undefined,
              onClick: () => (tile.own ? onNewChat(tile.bot.name) : onNewChat(tile.bot.name, tile.host))
            }
          })}
          search={{ value: botQuery, onChange: setBotQuery, placeholder: t('Search agents'), empty: t('No agents match') }}
        />
        {onHide ? <HideListButton onHide={onHide} /> : null}
      </div>
      {showProfiles && !showColumn ? (
        <ProfileMenu
          tiles={tiles}
          profile={profile}
          otherProfile={otherProfile}
          onProfile={onProfile!}
          onOther={onOtherProfile}
          badgeFor={tileBadge}
          unread={profileUnread}
          waits={profileWaits}
          leftOut={allLeftOut}
          onShowInAll={openShowInAll}
        />
      ) : null}
      <div className="chatlist-searchrow">
        <div className="chatlist-search" onMouseDown={focusSearch}>
          <Icon name="search" />
          <input
            ref={searchRef}
            aria-label={t('Search chats')}
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder={t('Search chats')}
          />
          {query ? (
            <button
              className="chatlist-search-clear"
              aria-label={t('Clear search')}
              title={t('Clear search')}
              // Clearing unmounts this button, which would drop focus to the body: keep it in the field.
              onClick={() => {
                setQuery('')
                searchRef.current?.focus()
              }}
            >
              <Icon name="close" />
            </button>
          ) : null}
        </div>
        {/* Another dashboard's chats aren't filtered from here, so its face shows no Filter menu. */}
        {marks && !otherProfile ? (
          <ChatFilterMenu
            selection={active}
            allCount={inShown.length}
            starred={choice('starred', FILTER_LABELS.starred())}
            statuses={STATUS_CHOICES.map(key => choice(key, FILTER_LABELS[key]()))}
            progress={isDone ? PROGRESS_CHOICES.map(key => choice(key, FILTER_LABELS[key]())) : []}
            sources={shownSources.length > 1 ? shownSources.map(kind => choice(`source:${kind}`, sourceName(kind))) : []}
            dashboards={dashboardChoices.map(dashboardChoice)}
            waiting={waitingShown}
            onToggle={(key, on) => setSelection(settingFilter(selection, key, on))}
            onClear={() => setSelection([])}
            groupByProfile={groupByProfile}
            onGroupByProfile={
              canGroup
                ? on => {
                    setGroupByProfile(on)
                    writeGroupByProfile(on)
                  }
                : undefined
            }
            open={filterOpen}
            onOpen={setFilterOpen}
            onNeedsYou={onNeedsYou}
            onArchived={onArchived}
            projects={projectChoices}
            shownSources={sourceChoices}
          />
        ) : null}
      </div>
      {!otherProfile && (active.length || hiddenProjects.size || hiddenSources.size) ? (
        <div className="filter-active">
          <button className="filter-active-chip" onClick={() => setFilterOpen(true)}>
            {chipParts.join(', ')}
          </button>
          <button
            className="filter-active-clear"
            aria-label={t('Clear')}
            title={t('Clear')}
            onClick={() => {
              setSelection([])
              if (hiddenProjects.size) setHiddenProjects([])
              if (hiddenSources.size) setHiddenSources([])
            }}
          >
            <Icon name="close" />
          </button>
        </div>
      ) : null}
      <div className="chatlist-scroll" ref={scroller}>
        {rows === null && !error ? <div className="empty">{t('Loading chats…')}</div> : null}
        {error ? <div className="empty">{t('Couldn’t load your chats: {error}', { error })}</div> : null}
        {othersMissing ? <div className="empty">{t('This version of Hermes lists the chats of one profile only. Update it on the host to see every profile’s chats.')}</div> : null}
        {unreadShown.map(u => (
          <div key={u.profile} className="empty">
            {u.corrupt
              ? t('Hermes couldn’t read {profile}’s chats: its chat history on the host is damaged.', { profile: u.profile })
              : u.error
                ? t('Hermes couldn’t read {profile}’s chats: {error}', { profile: u.profile, error: u.error })
                : t('Hermes couldn’t read {profile}’s chats.', { profile: u.profile })}
          </div>
        ))}
        {rows && sections.length === 0 && !(looksUp && shownGroups.length) && !query.trim() && !error && !(explained && emptyFilter === null) ? (
          <div className="empty">
            {hidesEverything && hiddenProjects.size && hiddenSources.size
              ? t('The chats here are hidden in Filter > Projects and Filter > Sources > Show in Chats. Tick them again to show them.')
              : hidesEverything && hiddenProjects.size
              ? t('The chats here are hidden in Filter > Projects. Tick them again to show them.')
              : hidesEverything && !sourcesProfile
              ? t("The chats here are hidden in their profile's Filter > Sources > Show in Chats. Pick the profile to tick them again.")
              : hidesEverything
              ? t('The chats here are hidden in Filter > Sources > Show in Chats. Tick them again to show them.')
              : emptyFilter === 'starred'
              ? t('No starred chats. Star one from its menu to keep it here.')
              : emptyFilter === 'unread'
                ? t('No unread chats.')
                : emptyFilter === 'running'
                  ? t('Nothing is running.')
                  : emptyFilter === 'waiting'
                    ? t('No chat is waiting on your answer.')
                    : emptyFilter === 'inprogress'
                      ? t('Every chat here is marked done.')
                      : emptyFilter === 'done'
                        ? t('No done chats. Mark one done from its menu.')
                        : t('No chats yet. Start one with the + button.')}
          </div>
        ) : null}
        {workFound.length ? (
          // Over the chats, which can run long, and a few until asked for: neither buries the other.
          <div role="group" aria-label={t('Workstreams')}>
            <div className="sect">{t('Workstreams')}</div>
            {workDrawn.map(match => workRow(match))}
            {workFound.length > workDrawn.length ? (
              <button className="row show-more" onClick={() => setEveryWork(true)}>
                {t('Show {count} more', { count: workFound.length - workDrawn.length })}
              </button>
            ) : null}
          </div>
        ) : null}
        <DragArea
          collisionDetection={closestCenter}
          modifiers={[onlyVertical]}
          // The list rolls on near its edges by its own rule (edgeScrollStep), not dnd kit's.
          autoScroll={false}
          onDragStart={event => {
            setMenu(null)
            setDragging(String(event.active.id))
          }}
          onDragMove={event => {
            edge.current.y = (event.activatorEvent as PointerEvent).clientY + event.delta.y
            if (!edge.current.frame) edge.current.frame = requestAnimationFrame(edgeScroll)
          }}
          onDragEnd={({ active, over }) => {
            setDragging(null)
            const row = rowsByKey.get(String(active.id))
            if (!row || !over) return
            const order = reorderedIds(pinsBeside(row).map(rowKey), active.id, over.id)
            if (order) movePinned(row, order.indexOf(rowKey(row)))
          }}
          onDragCancel={() => setDragging(null)}
        >
        {groupsAt < 0 ? groupsSection : null}
        {sections.map((section, at) => (
          <Fragment key={sectionKey(section)}>
          <SortableContext items={canReorder ? section.rows.filter(r => r.pinned).map(rowKey) : []} strategy={verticalListSortingStrategy}>
          <div role="group" aria-label={section.title}>
            {(() => {
              const closed = sectionClosed(section)
              if (section.category && categories) {
                const name = section.category
                const menuOpen = headingMenu?.name.toLowerCase() === name.toLowerCase()
                // A folded heading, or one past Show more, never hides an unread reply or an approval waiting.
                // A row nested under a parent a section draws shows on it (its dot, the nest's line), so it isn't
                // hidden; a parent in a folded section draws nothing, so the row is counted here instead.
                const hiddenMarks = hiddenCategoryMarks(section, closed, r => !!marks && showsUnread(marks, r, r.id === selectedId), r => (isOther(r) ? otherWaitingKeys.has(rowKey(r)) : waitingIds.has(r.id)), r => nestedShown.has(r.id))
                return (
                  <div
                    className="sect-head"
                    onContextMenu={e => {
                      e.preventDefault()
                      setMenu(null)
                      setHeadingMenu({ name, x: e.clientX, y: e.clientY })
                    }}
                  >
                    <button className="sect sect-profile" aria-expanded={!closed} onClick={() => toggleSection(sectionKey(section))}>
                      <Icon name="chevronDown" className={closed ? 'closed' : undefined} />
                      <Icon name="folder" className="sect-category" />
                      <span className="sect-title">{section.title}</span>
                      {hiddenMarks.unread ? <span className="unread-dot sect-unread" role="img" aria-label={t('Unread')} /> : null}
                      {hiddenMarks.waiting ? (
                        <span className="running waiting sect-waiting">
                          {hiddenMarks.waiting === 1 ? t('1 to approve') : t('{count} to approve', { count: hiddenMarks.waiting })}
                        </span>
                      ) : null}
                    </button>
                    <button
                      type="button"
                      className="sect-more"
                      aria-label={t('More')}
                      title={t('More')}
                      aria-haspopup="menu"
                      aria-expanded={menuOpen}
                      onClick={e => {
                        e.stopPropagation()
                        setMenu(null)
                        const box = e.currentTarget.getBoundingClientRect()
                        setHeadingMenu(current => (current && current.name.toLowerCase() === name.toLowerCase() ? null : { name, x: box.right, y: box.bottom + 4, fromRight: true }))
                      }}
                    >
                      <Icon name="more" />
                    </button>
                  </div>
                )
              }
              return (
                <button className="sect sect-profile" aria-expanded={!closed} onClick={() => toggleSection(sectionKey(section))}>
                  <Icon name="chevronDown" className={closed ? 'closed' : undefined} />
                  {section.profile?.startsWith('host:') && badgeFor?.(section.profile.slice(5)) ? <HostBadgeMark badge={badgeFor(section.profile.slice(5))!} /> : null}
                  {section.title}
                </button>
              )
            })()}
            {withNests(sectionClosed(section) ? [] : section.rows).map(item => {
              if ('nest' in item) {
                const below = descendants(nesting, item.nest)
                const summary = nestSummary(
                  below,
                  r => runningIds.has(r.id),
                  r => waitingIds.has(r.id)
                )
                return (
                  <button
                    key={`nest:${item.nest.id}`}
                    className="nest-toggle"
                    style={{ paddingInlineStart: `${12 + item.depth * 16}px` }}
                    aria-expanded={item.open}
                    aria-label={`${item.nest.title}, ${summary}`}
                    onClick={() => toggleNest(item.nest.id, !item.open)}
                  >
                    <Icon name="chevronDown" className={item.open ? undefined : 'closed'} />
                    {summary}
                  </button>
                )
              }
              const row = item.row
              const depth = item.depth
              // A closed nest's unread reply shows on its parent, so it never hides.
              const nestUnread =
                !!marks && nesting.children.has(row.id) && !(expandedNests.has(row.id) || openAncestors.has(row.id)) && descendants(nesting, row).some(r => showsUnread(marks, r, r.id === selectedId))
              if (isOther(row)) {
                const badge = badgeFor?.(row.host) ?? null
                const otherFace = rowBot(row)
                const hasPinActions = !!(onPinOther || (canReorder && row.pinned && pinsBeside(row).length > 1))
                const hasMenu = !!(onOpenInWindow || hasPinActions)
                const OtherItem = canReorder && row.pinned ? SortableOtherChatRow : OtherChatRowItem
                return (
                  <OtherItem
                    key={rowKey(row)}
                    row={row}
                    badge={badge}
                    face={otherFace}
                    today={today}
                    selected={row.id === selectedId}
                    waits={otherWaitingKeys.has(rowKey(row))}
                    running={otherRunningKeys.has(rowKey(row))}
                    windowed={!!windowIds?.includes(row.id)}
                    hasMenu={hasMenu}
                    hasMore={hasPinActions}
                    onOpen={() => onOpenOther?.(row)}
                    onMenu={(x, y) => {
                      setHeadingMenu(null)
                      setMenu({ row, x, y })
                    }}
                    onToggleMenu={(x, y) => {
                      setHeadingMenu(null)
                      setMenu(m => (m && rowKey(m.row) === rowKey(row) ? null : { row, x, y }))
                    }}
                  />
                )
              }
              const waits = waitingIds.has(row.id)
              const running = !waits && runningIds.has(row.id)
              const selected = row.id === selectedId
              const face = rowBot(row)
              const RowItem = canReorder && row.pinned && renaming?.id !== row.id ? SortableChatRow : ChatRowItem
              return (
                <RowItem
                  key={row.id}
                  row={row}
                  depth={depth}
                  today={today}
                  selected={selected}
                  waits={waits}
                  running={running}
                  status={running && selected ? runningStatus : undefined}
                  // The open chat shows a dot only when marked unread by hand, which keeps it while open.
                  unread={(!!marks && showsUnread(marks, row, selected)) || nestUnread}
                  starred={!!marks && isStarred(marks, row)}
                  done={!!isDone?.(row)}
                  muted={!!muteOf?.(row)}
                  windowed={!!windowIds?.includes(row.id)}
                  botName={face ? null : botName(row)}
                  bot={face}
                  // A filed chat in a day section (one active today, over the headings) says where it's filed (Eric, 2026-12-10).
                  category={!grouped && filedCategories && categories && !section.category && section.key !== PINNED_KEY ? categories.categoryOf(row) : null}
                  renameTitle={renaming?.id === row.id ? renaming.title : null}
                  hasActions={hasActions}
                  on={rowHandlers}
                />
              )
            })}
            {!sectionClosed(section) && (section.hidden || section.extra) ? (
              <button
                className="row show-more"
                onClick={() =>
                  setShowingAll(current => {
                    const next = new Set(current)
                    if (section.hidden) next.add(section.profile!)
                    else next.delete(section.profile!)
                    return next
                  })
                }
              >
                {section.hidden ? t('Show {count} more', { count: section.hidden }) : t('Show fewer')}
              </button>
            ) : null}
          </div>
          </SortableContext>
          {at === groupsAt ? groupsSection : null}
          </Fragment>
        ))}
        </DragArea>
        {query.trim() && (contentMatches.length || content.searching) ? (
          <div role="group" aria-label={t('In messages')}>
            <div className="sect content-sect">
              {t('In messages')}
              {content.searching ? (
                <span className="content-spinner" role="status" aria-label={t('Searching messages')}>
                  <Spinner />
                </span>
              ) : null}
            </div>
            {contentMatches.map(match => {
              if (match.work) return workRow(match.work, match.snippet)
              // A chat the list holds keeps its row's actions (desktop#1254), as the phone's match keeps its row actions:
              // the right-click menu at the click, the ⋯ button, and Rename's editor in place, since the match is its only row on screen.
              // Another dashboard's match opens there in place, as its row does, with its badge.
              const far = isOther(match.row) ? match.row : null
              const acts = hasActions && match.known && !far
              const renamingThis = acts && renaming?.id === match.row.id
              return (
              <div
                key={match.key}
                className="row-wrap"
                onContextMenu={
                  acts
                    ? e => {
                        e.preventDefault()
                        rowHandlers.menuAt(match.row, e.clientX, e.clientY)
                      }
                    : undefined
                }
              >
                {renamingThis ? (
                  <input
                    className="row-rename"
                    aria-label={t('Rename')}
                    autoFocus
                    value={renaming!.title}
                    onChange={e => rowHandlers.rename(match.row.id, e.target.value)}
                    onKeyDown={e => {
                      if (e.key !== 'Enter' && e.key !== 'Escape') return
                      backToRow(e.currentTarget)
                      rowHandlers.finishRename(e.key === 'Enter')
                    }}
                    onBlur={() => rowHandlers.finishRename(true)}
                  />
                ) : (
                <button
                  className="row"
                  aria-current={match.row.id === selectedId ? 'true' : undefined}
                  onClick={e => (far ? onOpenOther?.(far) : onOpenInTab && opensInTab(e) ? onOpenInTab(match.row) : onSelect(match.row))}
                  onAuxClick={e => (!far && onOpenInTab && opensInTab(e) ? onOpenInTab(match.row) : undefined)}
                  onMouseDown={e => (!far && onOpenInTab && e.button === 1 ? e.preventDefault() : undefined)}
                >
                  <span className="row-top">
                    <span className="row-title">
                      {far && badgeFor?.(far.host) ? <HostBadgeMark badge={badgeFor(far.host)!} /> : null}
                      {match.row.title || t('Untitled conversation')}
                    </span>
                    <span className="meta row-time">{timeLabel(match.row.activeAt, today)}</span>
                  </span>
                  <span className="meta content-snippet">
                    {[botName(match.row), guestStarterLine(match.row)].filter(Boolean).map(lead => `${lead} · `).join('')}
                    {match.snippet.map((run, i) => (run.match ? <mark key={i}>{run.text}</mark> : <span key={i}>{run.text}</span>))}
                  </span>
                </button>
                )}
                {acts && !renamingThis ? (
                  <button
                    className="row-more"
                    aria-label={t('More')}
                    title={t('More')}
                    aria-haspopup="menu"
                    onClick={e => {
                      e.stopPropagation()
                      const box = e.currentTarget.getBoundingClientRect()
                      rowHandlers.toggleMenu(match.row, box.right, box.bottom)
                    }}
                  >
                    <Icon name="more" />
                  </button>
                ) : null}
              </div>
              )
            })}
          </div>
        ) : null}
        {foundPages.length ? (
          <div role="group" aria-label={t('Live Pages')}>
            <div className="sect content-sect">{t('Live Pages')}</div>
            {foundPages.map(found => (
              <div key={found.key} className="row-wrap">
                <button className="row" onClick={() => setOpenPage(found)}>
                  <span className="row-top">
                    <span className="row-title">{found.page.title}</span>
                    <span className="meta row-time">{timeLabel(found.page.updatedAt * 1000, today)}</span>
                  </span>
                  <span className="meta content-snippet">{foundPageDetail(found)}</span>
                </button>
              </div>
            ))}
          </div>
        ) : null}
        {rows && query.trim() && !sections.length && !shownGroups.length && !workFound.length && !contentMatches.length && !content.searching && !foundPages.length ? (
          <div className="empty">{t('No matching conversations')}</div>
        ) : null}
      </div>
      {openPage ? <LivePageFull key={openPage.key} store={openPage.store} id={openPage.page.id} title={openPage.page.title} card={openPage.page.card} onClose={() => setOpenPage(null)} /> : null}
      <UpdatingCapsule shown={!!updating && sections.length > 0} />
      {footer}
      {menu ? (
        <div
          ref={menuRef}
          className="host-menu row-menu"
          role="menu"
          style={{
            left: Math.min(menu.x, window.innerWidth - 220),
            top: menuTop ?? Math.max(8, Math.min(menu.y, window.innerHeight - 220))
          }}
        >
          {isOther(menu.row) && !filing ? (
            // Another dashboard's chat: open in its own window, Pin/Unpin on its owning host, reorder among Pinned (issue 1427),
            // and file it in a category on its owning host (issue 3899).
            <>
              {onOpenInWindow ? (
                <button role="menuitem" onClick={() => onOpenInWindow(menu.row)}>
                  {windowIds?.includes(menu.row.id) ? t('Show Window') : t('Open in New Window')}
                </button>
              ) : null}
              {onPinOther ? (
                <button
                  role="menuitem"
                  onClick={() => {
                    const row = menu.row as OtherChatRow
                    const scope = searchScope
                    setMenu(null)
                    void onPinOther(row).then(
                      ok => {
                        if (ok && row.pinned && latest.current.searchScope === scope) latest.current.dropPin(row)
                      },
                      () => undefined
                    )
                  }}
                >
                  {menu.row.pinned ? t('Unpin') : t('Pin')}
                </button>
              ) : null}
              {canReorder && menu.row.pinned && pinsBeside(menu.row).length > 1
                ? (() => {
                    const pins = pinsBeside(menu.row)
                    const at = pins.findIndex(r => rowKey(r) === rowKey(menu.row))
                    return (
                      <>
                        {at > 1 ? (
                          <button role="menuitem" onClick={() => movePinned(menu.row, 0)}>
                            {t('Move to Top')}
                          </button>
                        ) : null}
                        {at > 0 ? (
                          <button role="menuitem" onClick={() => movePinned(menu.row, at - 1)}>
                            {t('Move Earlier')}
                          </button>
                        ) : null}
                        {at >= 0 && at < pins.length - 1 ? (
                          <button role="menuitem" onClick={() => movePinned(menu.row, at + 1)}>
                            {t('Move Later')}
                          </button>
                        ) : null}
                        {at >= 0 && at < pins.length - 2 ? (
                          <button role="menuitem" onClick={() => movePinned(menu.row, pins.length - 1)}>
                            {t('Move to Bottom')}
                          </button>
                        ) : null}
                      </>
                    )
                  })()
                : null}
              {/* On another dashboard's face the list keeps no headings and its names aren't these: filed from All. */}
              {categories && !otherProfile ? (
                <button
                  role="menuitem"
                  aria-haspopup="menu"
                  onClick={e => {
                    e.stopPropagation()
                    setFiling(true)
                  }}
                >
                  {t('Category')} ›
                </button>
              ) : null}
            </>
          ) : muting && onMute ? (
            <>
              <button
                role="menuitem"
                onClick={e => {
                  e.stopPropagation()
                  setMuting(false)
                }}
              >
                ‹ {t('Mute Notifications')}
              </button>
              {MUTE_CHOICES.map(choice => (
                <button key={choice.key} role="menuitem" onClick={() => onMute(menu.row, choice.seconds)}>
                  {choice.label()}
                </button>
              ))}
            </>
          ) : filing && categories ? (
            <>
              <button
                role="menuitem"
                onClick={e => {
                  e.stopPropagation()
                  setFiling(false)
                }}
              >
                ‹ {t('Category')}
              </button>
              {chatCategoryNames(categories.categories).map(name => {
                const current = categories.categoryOf(menu.row)
                const checked = !!current && current.toLowerCase() === name.toLowerCase()
                return (
                  <button key={name} role="menuitemradio" aria-checked={checked} onClick={() => fileChat(categories.file, menu.row, name, () => unpinForCategory(menu.row))}>
                    {checked ? '✓ ' : ''}
                    {name}
                  </button>
                )
              })}
              <button role="menuitem" onClick={() => void newChatCategory(menu.row)}>
                {t('New Category…')}
              </button>
              {categories.categoryOf(menu.row) ? (
                <button role="menuitem" onClick={() => categories.file(menu.row, null)}>
                  {t('Remove from Category')}
                </button>
              ) : null}
              {chatCategoryNames(categories.categories).length ? (
                <button
                  role="menuitem"
                  onClick={() => {
                    setMenu(null)
                    if (onManageCategories) onManageCategories()
                    else setManagingCategories(true)
                  }}
                >
                  {t('Manage Categories…')}
                </button>
              ) : null}
            </>
          ) : moving !== false ? (
            <>
              <button
                role="menuitem"
                onClick={e => {
                  e.stopPropagation()
                  setMoving(false)
                }}
              >
                ‹ {t('Move to Project')}
              </button>
              {moving === null ? <div className="menu-note">{t('Loading projects…')}</div> : null}
              {moving && !moving.length ? <div className="menu-note">{t('No Projects')}</div> : null}
              {moving?.map(target => (
                <button
                  key={target.id}
                  role="menuitem"
                  title={target.path}
                  onClick={e => {
                    const asked = menu
                    const landed = onMove?.(menu.row, target)
                    if (!landed) return
                    // Stays open for the answer: the window's click would close it.
                    e.stopPropagation()
                    const land = (ok: boolean) => {
                      if (openMenuRef.current === asked) setProjectMove({ id: target.id, ok })
                    }
                    landed.then(land, () => land(false))
                  }}
                >
                  {projectMove?.id === target.id ? (projectMove.ok ? t('Moved to {project}', { project: target.title }) : t('Couldn’t move')) : target.title}
                </button>
              ))}
            </>
          ) : (
            <>
              {onOpenBeside && canOpenBeside?.(menu.row) ? (
                <button role="menuitem" onClick={() => onOpenBeside(menu.row)}>
                  {t('Open Beside')}
                </button>
              ) : null}
              {onOpenInTab && !windowIds?.includes(menu.row.id) ? (
                <button role="menuitem" onClick={() => onOpenInTab(menu.row)}>
                  {t('Open in New Tab')}
                </button>
              ) : null}
              {onOpenInWindow ? (
                <button role="menuitem" onClick={() => onOpenInWindow(menu.row)}>
                  {windowIds?.includes(menu.row.id) ? t('Show Window') : t('Open in New Window')}
                </button>
              ) : null}
              {onArchive ? (
                <button
                  role="menuitem"
                  onClick={() => {
                    const row = menu.row
                    const scope = searchScope
                    setMenu(null)
                    void onArchive(row).then(archived => {
                      // Another pin may have moved while the request was in flight.
                      if (archived && row.pinned && latest.current.searchScope === scope) latest.current.dropPin(row)
                    })
                  }}
                >
                  {t('Archive')}
                </button>
              ) : null}
              {onPin ? (
                <button
                  role="menuitem"
                  onClick={() => {
                    // As Archive above: the row and scope are taken now, and a refused unpin keeps its place.
                    const row = menu.row
                    const scope = searchScope
                    setMenu(null)
                    void onPin(row).then(
                      ok => {
                        if (ok && row.pinned && latest.current.searchScope === scope) latest.current.dropPin(row)
                      },
                      () => undefined
                    )
                  }}
                >
                  {menu.row.pinned ? t('Unpin') : t('Pin')}
                </button>
              ) : null}
              {canReorder && menu.row.pinned && pinsBeside(menu.row).length > 1
                ? (() => {
                    const pins = pinsBeside(menu.row)
                    const at = pins.findIndex(r => rowKey(r) === rowKey(menu.row))
                    return (
                      <>
                        {at > 1 ? (
                          <button role="menuitem" onClick={() => movePinned(menu.row, 0)}>
                            {t('Move to Top')}
                          </button>
                        ) : null}
                        {at > 0 ? (
                          <button role="menuitem" onClick={() => movePinned(menu.row, at - 1)}>
                            {t('Move Earlier')}
                          </button>
                        ) : null}
                        {at >= 0 && at < pins.length - 1 ? (
                          <button role="menuitem" onClick={() => movePinned(menu.row, at + 1)}>
                            {t('Move Later')}
                          </button>
                        ) : null}
                        {at >= 0 && at < pins.length - 2 ? (
                          <button role="menuitem" onClick={() => movePinned(menu.row, pins.length - 1)}>
                            {t('Move to Bottom')}
                          </button>
                        ) : null}
                      </>
                    )
                  })()
                : null}
              {onStar && marks ? (
                <button role="menuitem" onClick={() => onStar(menu.row)}>
                  {isStarred(marks, menu.row) ? t('Unstar') : t('Star')}
                </button>
              ) : null}
              {onDone && isDone ? (
                <button role="menuitem" onClick={() => onDone(menu.row)}>
                  {isDone(menu.row) ? t('Mark as Not Done') : t('Mark as Done')}
                </button>
              ) : null}
              {onMute && muteOf ? (
                (() => {
                  const mute = muteOf(menu.row)
                  return mute ? (
                    <button role="menuitem" onClick={() => onMute(menu.row, 0)}>
                      {mute.until === null
                        ? t('Unmute Notifications')
                        : t('Unmute (Muted Until {time})', { time: muteEnd(mute.until) })}
                    </button>
                  ) : (
                    <button
                      role="menuitem"
                      aria-haspopup="menu"
                      onClick={e => {
                        e.stopPropagation()
                        setMuting(true)
                      }}
                    >
                      {t('Mute Notifications')} ›
                    </button>
                  )
                })()
              ) : null}
              {categories ? (
                <button
                  role="menuitem"
                  aria-haspopup="menu"
                  onClick={e => {
                    e.stopPropagation()
                    setFiling(true)
                  }}
                >
                  {t('Category')} ›
                </button>
              ) : null}
              {onToggleRead && marks ? (
                <button role="menuitem" onClick={() => onToggleRead(menu.row)}>
                  {isUnread(marks, menu.row) ? t('Mark as read') : t('Mark as unread')}
                </button>
              ) : null}
              {onRename ? (
                <button role="menuitem" onClick={() => setRenaming({ id: menu.row.id, title: menu.row.title })}>
                  {t('Rename')}
                </button>
              ) : null}
              {canMove ? (
                <button
                  role="menuitem"
                  aria-haspopup="menu"
                  onClick={e => {
                    e.stopPropagation()
                    void startMove(menu.row)
                  }}
                >
                  {t('Move to Project')} ›
                </button>
              ) : null}
              {(['id', 'reference'] as const).map(what => (
                <button
                  key={what}
                  role="menuitem"
                  onClick={e => {
                    e.stopPropagation()
                    const text = what === 'id' ? menu.row.id : sessionReference(menu.row)
                    const asked = menu
                    const land = (ok: boolean) => {
                      if (openMenuRef.current === asked) setCopied({ what, ok })
                    }
                    navigator.clipboard.writeText(text).then(
                      () => land(true),
                      () => land(false)
                    )
                  }}
                >
                  {copied?.what === what
                    ? copied.ok
                      ? t('Copied')
                      : t("Couldn't copy")
                    : what === 'id'
                      ? t('Copy Session ID')
                      : t('Copy Session Reference')}
                </button>
              ))}
              {onExport ? (
                <button
                  role="menuitem"
                  onClick={() => {
                    const row = menu.row
                    setMenu(null)
                    onExport(row)
                  }}
                >
                  {t('Export Chat…')}
                </button>
              ) : null}
              {onDelete ? (
                <button role="menuitem" className="danger" onClick={() => onDelete(menu.row)}>
                  {t('Delete')}
                </button>
              ) : null}
            </>
          )}
        </div>
      ) : null}
      {headingMenu && categories ? (() => {
        const shown = sections.flatMap(section => (section.category ? [section.category] : []))
        const at = shown.findIndex(name => name.toLowerCase() === headingMenu.name.toLowerCase())
        const left = Math.max(8, Math.min(headingMenu.fromRight ? headingMenu.x - 180 : headingMenu.x, window.innerWidth - 220))
        return (
          <div className="host-menu row-menu" role="menu" aria-label={headingMenu.name} style={{ left, top: Math.max(8, Math.min(headingMenu.y, window.innerHeight - 170)) }}>
            <button role="menuitem" onClick={() => void renameChatCategory(headingMenu.name)}>
              {t('Rename…')}
            </button>
            <button role="menuitem" disabled={at <= 0} onClick={() => categories.move(headingMenu.name, -1, shown)}>
              {t('Move Earlier')}
            </button>
            <button role="menuitem" disabled={at < 0 || at >= shown.length - 1} onClick={() => categories.move(headingMenu.name, 1, shown)}>
              {t('Move Later')}
            </button>
            <button role="menuitem" className="danger" onClick={() => void deleteChatCategory(headingMenu.name)}>
              {t('Delete Category')}
            </button>
          </div>
        )
      })() : null}
      {!onManageCategories && managingCategories && categories ? (
        <ManageCategoriesSheet
          names={chatCategoryNames(categories.categories)}
          onRename={renameChatCategory}
          onDelete={deleteChatCategory}
          onClose={() => setManagingCategories(false)}
        />
      ) : null}
      </div>
    </section>
  )
}

/**
 * Show in All, from the All chip (right-click, or a click while All is
 * already chosen): which profiles All lists, and Group by profile. The last
 * profile left in can't be turned off, so All never lists nothing.
 */
function ShowInAll({
  bots,
  leftOut,
  onInclude,
  groupByProfile,
  onGroupByProfile,
  onClose
}: {
  bots: Bot[]
  leftOut: string[]
  onInclude: (name: string, on: boolean) => void
  groupByProfile: boolean
  onGroupByProfile: (on: boolean) => void
  onClose: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose()
    }
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [onClose])
  const included = includedInAll(
    bots.map(b => b.name),
    leftOut
  )
  const isIn = (name: string) => included.some(p => p.toLowerCase() === name.toLowerCase())
  return (
    <div className="host-menu show-in-all" role="dialog" aria-label={t('Show in All')} ref={ref}>
      <strong>{t('Show in All')}</strong>
      <span className="meta">{t("All lists these profiles' chats together, newest first. A new chat asks which profile to use.")}</span>
      <div className="show-in-all-list">
        {bots.map(bot => (
          <label key={bot.name} className="show-in-all-row">
            <BotAvatar bot={bot} size={22} />
            <span className="show-in-all-name">{bot.title}</span>
            <input
              type="checkbox"
              checked={isIn(bot.name)}
              disabled={isIn(bot.name) && included.length === 1}
              aria-label={t('{name} profile', { name: bot.title })}
              onChange={e => onInclude(bot.name, e.target.checked)}
            />
          </label>
        ))}
      </div>
      <label className="show-in-all-row group">
        <span className="show-in-all-name">{t('Group by profile')}</span>
        <input type="checkbox" checked={groupByProfile} onChange={e => onGroupByProfile(e.target.checked)} />
      </label>
    </div>
  )
}

interface RowHandlers {
  select: (row: ChatRow, e?: React.MouseEvent) => void
  menuAt: (row: ChatRow, x: number, y: number) => void
  toggleMenu: (row: ChatRow, x: number, y: number) => void
  rename: (id: string, title: string) => void
  finishRename: (save: boolean) => void
}

/** The row's right end: the time, or in a compact row the Running / Needs approval that would be its second line. */
function RowEnd({ compact, waits, running, time }: { compact: boolean; waits: boolean; running: boolean; time: string }) {
  if (compact && (waits || running)) return <span className={`running row-state${waits ? ' waiting' : ''}`}>{waits ? t('Needs approval') : t('Running')}</span>
  return <span className="meta row-time">{time}</span>
}

/** What a comfortable row says under its title; the usage choices keep the bot and category before them. */
function usageText(row: ChatRow, choice: SecondLine, lead: (string | null | undefined)[]): { text: string; tip?: string } | null {
  if (choice === 'nothing') return null
  if (choice === 'message') return row.preview || lead.some(Boolean) ? { text: [...lead, row.preview].filter(Boolean).join(' · ') } : null
  return { text: [...lead, usageLine(row, choice)].filter(Boolean).join(' · '), tip: choice === 'model' ? undefined : usageTip() }
}

/**
 * What a screen reader gets for a row beyond its title: the state and the lead Compact leaves off the row, and the
 * usage note a hover title would carry (a title on a non-focusable span is not reachable).
 */
function rowDescription(parts: (string | null | undefined | false)[]): string | undefined {
  const text = parts.filter(Boolean).join(' · ')
  return text || undefined
}

/**
 * One chat's row. Memoized on plain values and the row itself, which keeps
 * its object while a refresh brings nothing new for it (keepSameRows), so a
 * click, a keystroke in the search or a running tick redraws only the rows
 * it changes (desktop#199).
 */
const ChatRowItem = memo(function ChatRowItem({
  row,
  depth,
  today,
  selected,
  waits,
  running,
  status,
  unread,
  starred,
  done,
  muted,
  windowed,
  botName,
  bot,
  category,
  drag,
  renameTitle,
  hasActions,
  on
}: {
  row: ChatRow
  depth: number
  /** Today's start, so the time reads again when the day turns. */
  today: number
  selected: boolean
  waits: boolean
  running: boolean
  status?: string
  unread: boolean
  starred: boolean
  done: boolean
  muted: boolean
  /** The chat is open in a window of its own (desktop#479): its row says so, and a click brings that window forward. */
  windowed: boolean
  botName: string | null
  /** In All (not grouped by profile), the bot whose chat this is: its face leads the row, as on the phone. */
  bot: Bot | null
  /** The category a filed chat listed in a day section is in, named before its preview, as the phone does. */
  category?: string | null
  /** A pinned row the list can reorder: dnd kit's ref, slide and pointer listener (SortableChatRow). */
  drag?: ReturnType<typeof useSortableItem>
  renameTitle: string | null
  hasActions: boolean
  on: RowHandlers
}) {
  const { compact, secondLine } = useChatRowLook()
  const starter = guestStarterLine(row)
  const second = usageText(row, secondLine, [botName, category, starter])
  // The line a compact row, a turn's state or Nothing leaves out.
  const starterUnseen = starter && (compact || waits || running || !second)
  const description = rowDescription([
    compact && (waits ? t('Needs approval') : running ? `${t('Running')}${status ? ` · ${status}` : ''}` : null),
    compact && botName,
    compact && category,
    starterUnseen && starter,
    !compact && !waits && !running && second?.tip
  ])
  return (
    <div
      ref={drag?.ref}
      data-motion-key={row.id}
      style={depth || drag ? { ...drag?.style, ...(depth ? { marginInlineStart: `${14 + (depth - 1) * 16}px` } : null) } : undefined}
      className={`row-wrap${depth ? ' nested' : ''}${drag?.isDragging ? ' dragging' : ''}${compact ? ' compact' : ''}`}
      {...drag?.listeners}
      onContextMenu={
        hasActions
          ? e => {
              e.preventDefault()
              on.menuAt(row, e.clientX, e.clientY)
            }
          : undefined
      }
    >
      {renameTitle !== null ? (
        <input
          className="row-rename"
          aria-label={t('Rename')}
          autoFocus
          value={renameTitle}
          onChange={e => on.rename(row.id, e.target.value)}
          onKeyDown={e => {
            if (e.key !== 'Enter' && e.key !== 'Escape') return
            backToRow(e.currentTarget)
            on.finishRename(e.key === 'Enter')
          }}
          onBlur={() => on.finishRename(true)}
        />
      ) : (
        <button
          className={`${done ? 'row done' : 'row'}${bot ? ' has-face' : ''}`}
          aria-current={selected ? 'true' : undefined}
          aria-description={description}
          onClick={e => on.select(row, e)}
          onAuxClick={e => (e.button === 1 ? on.select(row, e) : undefined)}
          onMouseDown={e => (e.button === 1 ? e.preventDefault() : undefined)}
        >
          {bot ? (
            // BotAvatar is hidden from assistive tech: the name the "Name · " text gave stays on the face.
            <span className="row-face" role="img" aria-label={bot.title}>
              <BotAvatar bot={bot} size={30} />
            </span>
          ) : null}
          <span className="row-top">
            <span className="row-title">
              {unread ? <span className="unread-dot" role="img" aria-label={t('Unread')} /> : null}
              {row.pinned ? <Icon name="pin" className="row-pin" /> : null}
              {starred ? <Icon name="star" className="row-pin row-star" /> : null}
              {done ? <Icon name="check" className="row-pin row-done" aria-label={t('Done')} /> : null}
              {muted ? (
                <span role="img" aria-label={t('Notifications muted')}>
                  <Icon name="bellSlash" className="row-pin" />
                </span>
              ) : null}
              {windowed ? (
                <span role="img" aria-label={t('Open in its own window')} title={t('Open in its own window')}>
                  <Icon name="window" className="row-pin row-windowed" />
                </span>
              ) : null}
              <PluginRowSlot slot="leading" sessionId={row.lineageRoot ?? row.id} />
              {row.title}
            </span>
            {row.sourceKind && row.sourceKind !== 'chat' ? <span className="row-source">{sourceName(row.sourceKind)}</span> : null}
            <PluginRowSlot slot="trailing" sessionId={row.lineageRoot ?? row.id} />
            <RowEnd compact={compact} waits={waits} running={running} time={timeLabel(row.activeAt, today)} />
          </span>
          {compact ? null : waits ? (
            <span className="running waiting">{t('Needs approval')}</span>
          ) : running ? (
            <span className="running">
              {t('Running')}
              {status ? ` · ${status}` : ''}
            </span>
          ) : second ? (
            <span className="meta" title={second.tip}>
              {second.text}
            </span>
          ) : null}
        </button>
      )}
      {hasActions && renameTitle === null ? (
        <button
          className="row-more"
          aria-label={t('More')}
          title={t('More')}
          aria-haspopup="menu"
          onClick={e => {
            e.stopPropagation()
            const box = e.currentTarget.getBoundingClientRect()
            on.toggleMenu(row, box.right, box.bottom)
          }}
        >
          <Icon name="more" />
        </button>
      ) : null}
    </div>
  )
})

/** A pinned row the list reorders by dragging: the row lifts and the other pins slide aside (Sortable.tsx). */
function SortableChatRow(props: Omit<ComponentProps<typeof ChatRowItem>, 'drag'>) {
  const drag = useSortableItem(props.row.id)
  return <ChatRowItem {...props} drag={drag} />
}

function OtherChatRowItem({
  row,
  badge,
  face,
  today,
  selected,
  waits = false,
  running = false,
  windowed,
  hasMenu,
  hasMore,
  drag,
  onOpen,
  onMenu,
  onToggleMenu
}: {
  row: OtherChatRow
  badge: HostBadge | null
  face: Bot | null
  today: number
  selected: boolean
  /** Waits on the user there (its plugin's list): Needs approval, as this dashboard's rows say it. */
  waits?: boolean
  /** Runs a turn there now (its registry): Running. */
  running?: boolean
  windowed: boolean
  hasMenu: boolean
  hasMore: boolean
  drag?: ReturnType<typeof useSortableItem>
  onOpen: () => void
  onMenu: (x: number, y: number) => void
  onToggleMenu: (x: number, y: number) => void
}) {
  const { compact, secondLine } = useChatRowLook()
  const starter = guestStarterLine(row)
  const lead = [!face && row.profile && row.profile !== 'default' ? row.profile : null, starter].filter(Boolean).join(' · ') || null
  // Today's line keeps its trailing separator on a row with a bot name and no preview.
  const second = secondLine === 'message' ? (row.preview || lead ? { text: `${lead ? `${lead} · ` : ''}${row.preview ?? ''}` } : null) : usageText(row, secondLine, [lead])
  const description = rowDescription([
    compact && (waits ? t('Needs approval') : running ? t('Running') : null),
    (compact ? lead : (waits || running || !second) && starter),
    !compact && !waits && !running && second?.tip
  ])
  return (
    <div
      ref={drag?.ref}
      data-motion-key={rowKey(row)}
      style={drag?.style}
      className={`row-wrap${drag?.isDragging ? ' dragging' : ''}${compact ? ' compact' : ''}`}
      {...drag?.listeners}
      onContextMenu={
        hasMenu
          ? e => {
              e.preventDefault()
              onMenu(e.clientX, e.clientY)
            }
          : undefined
      }
    >
      {/* Open in place (docked in the chat pane), it's marked as this dashboard's open chat is. */}
      <button className={face ? 'row has-face' : 'row'} aria-current={selected ? 'true' : undefined} aria-description={description} onClick={onOpen}>
        {face ? (
          <span className="row-face" role="img" aria-label={face.title}>
            <BotAvatar bot={face} size={30} host={row.host} />
          </span>
        ) : null}
        <span className="row-top">
          <span className="row-title">
            {badge ? <HostBadgeMark badge={badge} /> : null}
            {row.pinned ? <Icon name="pin" className="row-pin" /> : null}
            {windowed ? (
              <span role="img" aria-label={t('Open in its own window')} title={t('Open in its own window')}>
                <Icon name="window" className="row-pin row-windowed" />
              </span>
            ) : null}
            {row.title}
          </span>
          <RowEnd compact={compact} waits={waits} running={running} time={timeLabel(row.activeAt, today)} />
        </span>
        {compact ? null : waits ? (
          <span className="running waiting">{t('Needs approval')}</span>
        ) : running ? (
          <span className="running">{t('Running')}</span>
        ) : second ? (
          <span className="meta" title={second.tip}>
            {second.text}
          </span>
        ) : null}
      </button>
      {hasMore ? (
        <button
          className="row-more"
          aria-label={t('More')}
          title={t('More')}
          aria-haspopup="menu"
          onClick={e => {
            e.stopPropagation()
            const box = e.currentTarget.getBoundingClientRect()
            onToggleMenu(box.right, box.bottom)
          }}
        >
          <Icon name="more" />
        </button>
      ) : null}
    </div>
  )
}

/** A pinned other-host row the list reorders by dragging among the combined Pinned section. */
function SortableOtherChatRow(props: Omit<ComponentProps<typeof OtherChatRowItem>, 'drag'>) {
  const drag = useSortableItem(rowKey(props.row))
  return <OtherChatRowItem {...props} drag={drag} />
}
