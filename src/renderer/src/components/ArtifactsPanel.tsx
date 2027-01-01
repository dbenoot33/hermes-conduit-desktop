import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { formatDate, t } from '@shared/i18n'
import { GatewayError, gateway } from '../gateway'
import { answerKeeper, answerOut, keptAnswer, keptAnswersHost } from '../state/keptAnswers'
import { focusIfNowhere } from '../state/sectionFocus'
import {
  VIDEO_AUDIO_CAPABILITY,
  days,
  filterTitle,
  filtersFor,
  includes,
  kindTitle,
  feedItems,
  withoutCopies,
  listPath,
  matches,
  nextStore,
  openablePath,
  parsePage,
  parsePins,
  pinBody,
  pinsPath,
  savedAcross,
  unpinPath,
  type ArtifactFilter,
  type ArtifactItem,
  type FeedStore,
  withoutRows
} from '../state/artifacts'
import { STATUS_PATH, askAgainMs, askPluginStatus, pluginStatus, serves } from '../state/plugin'
import { dayLabel } from '../state/groups'
import { changePath, dataUrlPath, listPath as workspaceListPath, parseListing, parsePreview, readTextPath, sizeText } from '../state/workspace'
import { WORKSPACE_FILES_CAPABILITY, canEditArtifact, editRoot, editVersion, hasUnsavedWords, isConfiguration, isEnvironmentFile, readBack, saveOutcome, saveRefused, unsettledAfter } from '../state/artifactEditing'
import { usePageDialogs } from '../state/dialogs'
import { DELETE_CAPABILITY, REMOVE_CAPABILITY, changeKeptLists, changeRemoved, checkFiles, deleteFiles, goneIn, hostId, isGone, keptPathsOf, savedIn, undoRemoved, type Change, type Send, type Taken } from '../state/artifactRemoval'
import { ArtifactDeleteSheet, type ArtifactDeletion } from './ArtifactDeleteSheet'
import { useFittedMenu } from '../state/menuFit'
import { Markdown } from './Markdown'
import { DocumentEditor } from './DocumentEditor'
import { DelimitedPreview, type KeptTable } from './DelimitedPreview'
import { viewerKind } from './FileViewer'
import { forgetPageCache, PageFrame, PageFull, pageAddress } from './PagePreview'
import { openPageInBrowser } from '../state/saveMedia'
import { isPagePath } from '@shared/viewFileRules'
import { pictureHost } from '../state/gatewayPictures'
import { GatewayPicture, PictureImage, PictureProfile, useSeen } from './Picture'
import { HeldButton } from './HeldButton'
import { Icon, type IconName } from './icons'
import { pdfFirstPage } from '../state/pdfThumb'
import { KEPT_PROFILES_MAX_AGE_MS, keptArtifactKey, profileNames, type HostBadge, type KeptArtifact } from '../state/keptHosts'
import type { KeptHost } from '@shared/ipc'
import { HostBadgeMark } from './CombinedDashboards'
import { Select } from './Select'
import { useElementWidth } from '../state/elementWidth'

interface Props {
  profile?: string
  /** The chat's ids; empty lists every chat's. */
  sessionIds: string[]
  /** Reads the list again when it changes: each reply's end. */
  refreshKey?: number
  /** The chat's folder: a file inside it can be shown there. */
  folder?: string | null
  onShowInFolder?: (path: string) => void
  /** Opens the chat an artifact came from, on the every-chat list. */
  onOpenChat?: (item: ArtifactItem) => void
  onClose?: () => void
  /** The side panel's tabs, atop it. */
  tabs?: ReactNode
  /** A page of its own rather than a panel beside the chat. */
  page?: boolean
  /** Combined dashboards, on the page: the hosts kept beside this one, whose artifacts list after its own. */
  kept?: readonly KeptHost[]
  /** This host and the others, for their chips and badges. */
  dashboards?: { url: string; name: string; badge: HostBadge | null }[]
  /** Show in Chat on another host's artifact: switch there and open it. */
  onOpenOtherChat?: (item: KeptArtifact) => void
  /**
   * On the page, read after the profile's own (the phone's artifactSources): each other profile All shows, whole,
   * and every other bot's Bot Chat, kept in the bot's own profile.
   */
  otherStores?: readonly OtherStore[]
}

/** A store the page reads besides the profile's own: a profile whole (no `ids`), or a bot's Bot Chat by its ids. */
export interface OtherStore {
  profile: string
  ids: string[]
  /** The profile's name, or the bot's. */
  label: string
}

/** A store the list reads: this host's profile ('here'), or a profile of another combined host. */
type Store = FeedStore & { key: string; dashboard?: string; profile?: string; other?: OtherStore }
/** The stores read so far, how many hosts' first pages are still out, and the read failure the list shows (this host's, or a dashboard its chip shows alone). */
type Feed = { stores: Store[]; pending: number; error: string | null }
/**
 * `source`: a Markdown file shown as its source rather than formatted, as the Folder's and the phone's Show Source (issue 1043).
 * `draft`: the text being edited, with `version`, the file's date its folder listed as editing began (issue 1043, the phone's #4046).
 * `saving`: the text a running save carries to the host.
 * `unsettled`: the text of a save that failed without a refusal, while the host may hold it (hermes-conduit#5372).
 * `revealed`: a configuration file's text shown, which stays hidden until asked for, as on the phone.
 */
type Viewer = {
  item: ArtifactItem
  image?: string
  page?: string
  text?: string
  truncated?: boolean
  error?: string
  source?: boolean
  draft?: string
  version?: number
  saving?: string
  unsettled?: string
  revealed?: boolean
}

/** Whether leaving the viewer drops words. */
const dropsWords = ({ draft, text, saving, unsettled }: Viewer) => hasUnsavedWords(draft, text, saving, unsettled)

/** A text file the viewer formats: Markdown, by its name (or its path, where the name doesn't carry the extension). */
const isMarkdown = (item: ArtifactItem) => viewerKind(item.name) === 'markdown' || (!!item.path && viewerKind(item.path) === 'markdown')

const ICONS: Record<ArtifactItem['kind'], IconName> = {
  image: 'image',
  video: 'video',
  audio: 'audio',
  page: 'code',
  document: 'file',
  file: 'file',
  link: 'link'
}

const failure = (e: unknown) =>
  e instanceof GatewayError && e.code === 404
    ? t('Update the CollaborativeIA plugin on your Hermes host to see artifacts here. Settings › CollaborativeIA plugin can update it.')
    : e instanceof Error
      ? e.message
      : String(e)

const SHOW_MISSING_KEY = 'conduit.artifacts.showMissing'
/** The panel this wide or wider names Saved and Show missing beside their icons (desktop issue 1155's mock: icons at 340, words at 460). */
export const FILTER_LABELS_FROM = 440

/** Whether the lists show files no longer on the host: off by default, as on the phone, kept on this computer. */
function readShowMissing(): boolean {
  try {
    return localStorage.getItem(SHOW_MISSING_KEY) === '1'
  } catch {
    return false
  }
}

/** Another host's rows, named by it: one path there is one artifact, whichever of its profiles lists it. */
const fromHost = (items: ArtifactItem[], dashboard: string, profile?: string): KeptArtifact[] =>
  items.map(item => ({ ...item, id: keptArtifactKey(dashboard, item.id), dashboard, dashboardProfile: profile }))

/** Another store's rows, read through its profile: a Bot Chat's by the bot's name, a profile's named by it. */
const fromStore = (items: ArtifactItem[], store: OtherStore): ArtifactItem[] =>
  items.map(item =>
    store.ids.length
      ? { ...item, storeProfile: store.profile, storeBotChat: true, sessionTitle: store.label || item.sessionTitle }
      : { ...item, storeProfile: store.profile, storeLabel: store.label }
  )

/** Other dashboards' profiles, read again after KEPT_PROFILES_MAX_AGE_MS as Needs you does, not on every reload (desktop#308). */
const farProfileNames = new Map<string, { names: string[]; at: number }>()
async function farProfiles(url: string): Promise<{ names: string[]; error: string | null }> {
  const last = farProfileNames.get(url)
  if (last && Date.now() - last.at <= KEPT_PROFILES_MAX_AGE_MS) return { names: last.names, error: null }
  const listed = await window.conduit.keptHttp(url, '/api/profiles')
  const read = listed.ok ? profileNames(listed.result) : null
  if (read) farProfileNames.set(url, { names: read, at: Date.now() })
  return { names: read ?? last?.names ?? ['default'], error: listed.ok ? null : listed.error }
}

/**
 * Whether another combined host lists videos and audio on their own, asked
 * again after KEPT_PROFILES_MAX_AGE_MS as farProfiles does (artifact-video-audio).
 * Only a clean answer is kept: a plugin that reported, or a route the host
 * doesn't have. A read that couldn't tell (the host briefly away, the plugin
 * restarting) is null and isn't kept, so the next ask reads again (desktop#1418).
 */
const farVideoAudio = new Map<string, { read: Promise<boolean | null>; at: number }>()
function hostListsVideoAndAudio(url: string): Promise<boolean | null> {
  const last = farVideoAudio.get(url)
  if (last && Date.now() - last.at <= KEPT_PROFILES_MAX_AGE_MS) return last.read
  const read: Promise<boolean | null> = window.conduit
    .keptHttp(url, STATUS_PATH)
    .then(outcome => {
      if (!outcome.ok) return outcome.code === 404 ? false : null
      const status = pluginStatus(outcome.result)
      return status.state === 'reported' ? serves(status, [VIDEO_AUDIO_CAPABILITY]) : null
    })
    .catch(() => null)
  const entry = { read, at: Date.now() }
  farVideoAudio.set(url, entry)
  void read.then(answer => {
    if (answer === null && farVideoAudio.get(url) === entry) farVideoAudio.delete(url)
  })
  return read
}

/** `stores` with `store` in its key's place, else after them. */
const put = (stores: Store[], store: Store) =>
  stores.some(s => s.key === store.key) ? stores.map(s => (s.key === store.key ? store : s)) : [...stores, store]

const inside = (path: string, folder?: string | null) =>
  !!folder && (path === folder || path.startsWith(folder.replace(/[\\/]+$/, '') + '/') || path.startsWith(folder.replace(/[\\/]+$/, '') + '\\'))

/** Previews already drawn in this launch, by artifact: scrolling back doesn't decode the file again. */
const previewFrames = new Map<string, string>()
/** Reads already under way, so a StrictMode remount joins the first instead of reading up to 16 MB twice. */
const previewLoads = new Map<string, { promise: Promise<unknown>; signal: AbortSignal }>()
const PREVIEW_FRAMES_MAX = 40
/** The most a preview reads: `/api/fs/read-data-url` stops at 16 MB. */
const PREVIEW_LIMIT = 16 * 1024 * 1024
/** A preview's longer edge, in pixels: twice the 40 px thumb, for a sharp picture on a Retina screen. */
const PREVIEW_EDGE = 96

/** Whether a row's file is a PDF, by its name or path. */
const isPdf = (item: ArtifactItem, path?: string | null) => /\.pdf$/i.test(item.name || '') || /\.pdf$/i.test(path ?? '')

/** A video's first frame, a moment in so a clip fading in from black still shows something; null when Chromium can't draw it. */
function videoFrame(url: string, signal: AbortSignal): Promise<string | null> {
  return new Promise(resolve => {
    const video = document.createElement('video')
    const done = (frame: string | null) => {
      release(video)
      resolve(frame)
    }
    if (signal.aborted) return done(null)
    signal.addEventListener('abort', () => done(null), { once: true })
    video.preload = 'metadata'
    video.muted = true
    video.playsInline = true
    video.src = url
    const draw = () => {
      if (signal.aborted) return
      try {
        const edge = Math.max(video.videoWidth, video.videoHeight)
        if (!edge) return
        const scale = Math.min(1, PREVIEW_EDGE / edge)
        const canvas = document.createElement('canvas')
        canvas.width = Math.max(1, Math.round(video.videoWidth * scale))
        canvas.height = Math.max(1, Math.round(video.videoHeight * scale))
        const context = canvas.getContext('2d')
        if (!context) return
        context.drawImage(video, 0, 0, canvas.width, canvas.height)
        done(canvas.toDataURL('image/png'))
      } catch {
        // A codec Chromium can't draw keeps the video glyph.
      }
    }
    const seek = () => {
      const duration = video.duration
      if (!Number.isFinite(duration) || duration <= 0) {
        draw()
        return
      }
      try {
        video.currentTime = Math.min(0.1, duration)
      } catch {
        draw()
      }
    }
    video.onloadedmetadata = seek
    video.onloadeddata = seek
    video.onseeked = draw
    video.onerror = () => done(null)
  })
}

/**
 * A preview in a row's thumb, read from the host up to 16 MB and drawn by
 * `draw`: a video's first frame or a PDF's first page (desktop#1420). The
 * glyph stays when the file is larger, its read fails or it can't be drawn.
 */
function PreviewThumb({
  item,
  cacheKey,
  load,
  draw,
  glyph,
  className,
  mark
}: {
  item: ArtifactItem
  cacheKey: string
  load: (signal?: AbortSignal) => Promise<unknown>
  draw: (url: string, signal: AbortSignal) => Promise<string | null>
  glyph: IconName
  className: string
  mark?: string
}) {
  const [seenRef, seen] = useSeen<HTMLSpanElement>()
  const [src, setSrc] = useState<string | null>(() => previewFrames.get(cacheKey) ?? null)
  const loadRef = useRef(load)
  loadRef.current = load
  const drawRef = useRef(draw)
  drawRef.current = draw

  useEffect(() => {
    if (!seen) return
    const kept = previewFrames.get(cacheKey)
    if (kept) {
      setSrc(kept)
      return
    }
    // The key can change under a kept row (another profile's file at the
    // same path): never show the last key's preview while this one loads.
    setSrc(null)
    if (item.size !== undefined && item.size > PREVIEW_LIMIT) return
    let live = true
    const stop = new AbortController()
    const running = previewLoads.get(cacheKey)
    let pending: Promise<unknown>
    if (running && !running.signal.aborted) {
      pending = running.promise
    } else {
      if (running) previewLoads.delete(cacheKey)
      pending = loadRef.current(stop.signal).finally(() => {
        if (previewLoads.get(cacheKey)?.promise === pending) previewLoads.delete(cacheKey)
      })
      previewLoads.set(cacheKey, { promise: pending, signal: stop.signal })
    }
    void pending
      .then(async raw => {
        if (!live) return
        const already = previewFrames.get(cacheKey)
        if (already) {
          setSrc(already)
          return
        }
        const r = (raw ?? {}) as { data_url?: unknown; dataUrl?: unknown }
        const url = typeof r.data_url === 'string' ? r.data_url : typeof r.dataUrl === 'string' ? r.dataUrl : null
        if (!url) return
        const frame = await drawRef.current(url, stop.signal)
        if (!live || !frame) return
        if (previewFrames.size >= PREVIEW_FRAMES_MAX) previewFrames.delete(previewFrames.keys().next().value as string)
        previewFrames.set(cacheKey, frame)
        setSrc(frame)
      })
      .catch(() => undefined)
    return () => {
      live = false
      stop.abort()
    }
  }, [cacheKey, item.size, seen])

  return (
    <span className={className} ref={seenRef}>
      {src ? (
        <>
          <img src={src} alt={item.name} />
          {mark ? <span className={mark} aria-hidden="true" /> : null}
        </>
      ) : (
        <Icon name={glyph} />
      )}
    </span>
  )
}

/** Let a decoded element go, and with it the data URL it held. */
function release(video: HTMLVideoElement) {
  video.onloadedmetadata = null
  video.onloadeddata = null
  video.onseeked = null
  video.onerror = null
  video.removeAttribute('src')
  video.load()
}

/** Artifacts beside a chat, or every chat's on a page, after the phone's In This Chat sheet and Artifacts screen. */
export function ArtifactsPanel({ profile, sessionIds, refreshKey, folder, onShowInFolder, onOpenChat, onClose, page, kept, dashboards, onOpenOtherChat, tabs, otherStores }: Props) {
  // Its questions go with it: a late Replace never saves over another Hermes' file (issue 1646).
  const dialogs = usePageDialogs()
  // The kind chips and Saved combine: Saved narrows the list to what's kept, the kind to its type.
  const [pickedFilter, setFilter] = useState<ArtifactFilter>('all')
  const [onlySaved, setOnlySaved] = useState(false)
  const [query, setQuery] = useState('')
  const [words, setWords] = useState('')
  const [feed, setFeed] = useState<Feed>({ stores: [], pending: 1, error: null })
  const [showMissing, setShowMissing] = useState(readShowMissing)
  // The panel's own width: its filters' words show only where they fit.
  const [panelRef, panelWidth] = useElementWidth<HTMLElement>()
  const [pageFailed, setPageFailed] = useState(false)
  const [onlyHost, setOnlyHost] = useState<string | null>(null)
  const [saved, setSaved] = useState<ArtifactItem[] | null | { error: string }>(null)
  // Videos and Audios are the host's own kind groups, so the chips wait for
  // the plugin to report them: this host's, and every live one in the group.
  // This host's answer is kept with the profile it was asked for, so a switch
  // hides the chips until the new profile answers (desktop#1419).
  const [ownVideoAudioOf, setOwnVideoAudioOf] = useState<{ profile: string | undefined; on: boolean } | null>(null)
  const ownVideoAudio = !!ownVideoAudioOf && ownVideoAudioOf.profile === profile && ownVideoAudioOf.on
  const [farVideoAudioOn, setFarVideoAudioOn] = useState<Record<string, boolean>>({})
  // The other stores' saved sets, by profile: one that couldn't be read keeps what it read last, or lists none.
  const [otherPins, setOtherPins] = useState<Record<string, ArtifactItem[]>>({})
  const [viewer, setViewer] = useState<Viewer | null>(null)
  // A table's filter, sort and page, through an edit and until the file is closed.
  const viewing = viewer?.item.id
  const table = useMemo<KeptTable>(() => ({ current: null }), [viewing])
  const viewerRef = useRef(viewer)
  viewerRef.current = viewer
  // Whether this profile's plugin saves files (its workspace routes), for the viewer's Edit.
  const [editsFilesOf, setEditsFilesOf] = useState<{ profile: string | undefined; on: boolean } | null>(null)
  const editsFiles = editsFilesOf?.profile === profile && editsFilesOf?.on === true
  // The page in the viewer, over the whole window (desktop#882): the list's column is narrow for a dashboard.
  const [fullPage, setFullPage] = useState(false)
  const closeFullPage = useCallback(() => setFullPage(false), [])
  const viewedId = viewer?.item.id
  useEffect(() => setFullPage(false), [viewedId])
  const [busy, setBusy] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  // What this host's plugin can do with an artifact, kept with the profile it was asked for, as the chips above.
  const [removalOf, setRemovalOf] = useState<{ profile: string | undefined; remove: boolean; delete: boolean } | null>(null)
  const removal = removalOf?.profile === profile ? removalOf : null
  const [showRemoved, setShowRemoved] = useState(false)
  const [picking, setPicking] = useState(false)
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set())
  const [removing, setRemoving] = useState(false)
  // The last removal, for its Undo, or what an Undo or a Put Back left, to try again: where it was made, since the panel can show another dashboard by then.
  const [undo, setUndo] = useState<{ how: 'removed' | 'partly removed' | 'not back' | 'partly back'; taken: Taken[]; send: Send; store: string; keptHost: string } | null>(null)
  const [deletion, setDeletion] = useState<(ArtifactDeletion & { send: Send; store: string }) | null>(null)
  const deletionRun = useRef(0)
  const [rowMenu, setRowMenu] = useState<{ x: number; y: number; item: ArtifactItem } | null>(null)
  const rowMenuFit = useFittedMenu(rowMenu)
  const [reload, setReload] = useState(0)
  const ids = sessionIds.join('\n')
  const load = useRef(0)
  const openRun = useRef(0)
  const editReadInFlight = useRef<number | null>(null)
  const [editingRead, setEditingRead] = useState<number | null>(null)
  // Another chat or profile: a file left open from the last one closes, so an edit can't save it through this one, and
  // its note goes with it; an open, edit or save still on its way lands nowhere (`openRun`).
  const shownFor = useRef({ profile, ids })
  useEffect(() => {
    if (shownFor.current.profile === profile && shownFor.current.ids === ids) return
    shownFor.current = { profile, ids }
    openRun.current++
    deletionRun.current++
    setViewer(null)
    setNote(null)
    setUndo(null)
    setDeletion(null)
    setRowMenu(null)
    setPicking(false)
    setPicked(new Set())
  }, [profile, ids])
  useEffect(() => {
    if (!rowMenu) return
    const close = () => setRowMenu(null)
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close()
    window.addEventListener('click', close)
    window.addEventListener('keydown', onKey)
    window.addEventListener('blur', close)
    return () => {
      window.removeEventListener('click', close)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('blur', close)
    }
  }, [rowMenu])

  // The search, a moment after typing stops.
  useEffect(() => {
    const timer = window.setTimeout(() => setWords(query.trim()), 300)
    return () => window.clearTimeout(timer)
  }, [query])

  const here = dashboards?.[0]?.url
  // A chip whose dashboard left the group (its chip gone with it) no longer narrows the list.
  const chipped = onlyHost && dashboards?.some(d => d.url === onlyHost) ? onlyHost : null
  useEffect(() => {
    if (onlyHost && !chipped) setOnlyHost(null)
  }, [onlyHost, chipped])
  // The other combined hosts, on the page only; a chip per host shows its alone, a second tap every one again.
  const live =
    page && dashboards && dashboards.length > 1
      ? (kept ?? [])
          .filter(h => h.state === 'live')
          .map(h => h.url)
          .join('\n')
      : ''
  // Other profiles and bots' Bot Chats, on the page: by value, so a roster read that changes nothing reads nothing again.
  const others = page ? JSON.stringify(otherStores ?? []) : '[]'

  // This host's plugin, for the two kind groups it may not offer yet. An ask
  // that couldn't tell (a timeout, a restart just after an update) is asked
  // again rather than read as an old plugin; Refresh asks again too.
  useEffect(() => {
    let alive = true
    let timer = 0
    const path =
      profile && profile !== 'default' ? `${STATUS_PATH}?profile=${encodeURIComponent(profile)}` : STATUS_PATH
    const ask = (attempt: number) =>
      void askPluginStatus(() => gateway.http('GET', path, undefined, 8_000)).then(status => {
        if (!alive) return
        if (status === null) {
          timer = window.setTimeout(() => ask(attempt + 1), askAgainMs(attempt))
          return
        }
        setOwnVideoAudioOf({ profile, on: serves(status, [VIDEO_AUDIO_CAPABILITY]) })
        setRemovalOf({ profile, remove: serves(status, [REMOVE_CAPABILITY]), delete: serves(status, [DELETE_CAPABILITY]) })
        setEditsFilesOf({ profile, on: serves(status, [WORKSPACE_FILES_CAPABILITY]) })
      })
    ask(0)
    return () => {
      alive = false
      window.clearTimeout(timer)
    }
  }, [profile, gateway, reload])

  // The other combined hosts', each asked once and kept by value. A host that
  // left the group takes its answer with it; one that couldn't tell is asked
  // again, and Refresh asks every host whose answer isn't kept.
  useEffect(() => {
    const urls = live ? live.split('\n') : []
    setFarVideoAudioOn(current => {
      const kept = Object.fromEntries(Object.entries(current).filter(([url]) => urls.includes(url)))
      return Object.keys(kept).length === Object.keys(current).length ? current : kept
    })
    if (!urls.length) return
    let alive = true
    const timers: number[] = []
    const ask = (url: string, attempt: number) =>
      void hostListsVideoAndAudio(url).then(splits => {
        if (!alive) return
        if (splits === null) {
          timers.push(window.setTimeout(() => ask(url, attempt + 1), askAgainMs(attempt)))
          return
        }
        setFarVideoAudioOn(current => (current[url] === splits ? current : { ...current, [url]: splits }))
      })
    for (const url of urls) ask(url, 0)
    return () => {
      alive = false
      for (const timer of timers) window.clearTimeout(timer)
    }
  }, [live, reload])

  const splitHosts = live ? live.split('\n').every(url => farVideoAudioOn[url] === true) : true
  const filters = filtersFor(ownVideoAudio && splitHosts)
  // A kind no live host serves reads as All at once, so no list asks for it, not even on the render a
  // profile switch hides it in; the pick goes back to All too, so no hidden chip stays picked.
  const filter: ArtifactFilter = filters.includes(pickedFilter) ? pickedFilter : 'all'
  useEffect(() => {
    if (!filters.includes(pickedFilter)) setFilter('all')
  }, [filters, pickedFilter])

  // Every store's first page, then each pages on from its own cursor, merged newest first (the phone's ArtifactFeed).
  useEffect(() => {
    if (onlySaved) return
    const id = ++load.current
    const settle = (change: (feed: Feed) => Feed) => id === load.current && setFeed(change)
    const ownShown = !onlyHost || onlyHost === here
    const urls = (live ? live.split('\n') : []).filter(url => !onlyHost || onlyHost === url)
    const path = listPath({ profile, sessionIds, filter, query: words, showMissing, showRemoved })
    const otherList = JSON.parse(others) as OtherStore[]
    // A list without a search opens on what it showed last time, then reads Hermes again (keptAnswers.ts).
    const keep = words ? null : answerKeeper(path)
    const keptRows = words || !ownShown ? undefined : keptAnswer(path)
    let opening: Store[] = []
    if (keptRows !== undefined) {
      try {
        const page = parsePage(keptRows, showMissing, showRemoved)
        // Without its cursor: Hermes' first page, on its way, takes its place before anything pages on.
        opening = [{ key: 'here', profile, read: page.items, cursor: null }]
      } catch {
        // A kept answer it can't read waits for Hermes'.
      }
    }
    setPageFailed(false)
    // A page still out for the last request no longer holds this one's Show More.
    setBusy(current => (current === 'more' ? null : current))
    setFeed(current => ({
      // Beside the chat, a reply's end reads the list again under the rows it's refreshing.
      stores:
        refreshKey !== undefined && current.stores.length && !current.error
          ? // Kept until each answers, without paging on: their cursors were for the last request.
            current.stores.map(s => ({ ...s, cursor: null }))
          : opening,
      pending: (ownShown ? 1 : 0) + urls.length + (ownShown && otherList.length ? 1 : 0),
      error: null
    }))
    if (ownShown) {
      const answered = keep ? answerOut(path) : undefined
      gateway
        .http('GET', path, undefined, 30_000)
        .then(r => {
          const page = parsePage(r, showMissing, showRemoved)
          keep?.(r)
          settle(f => ({ ...f, pending: f.pending - 1, stores: put(f.stores, { key: 'here', profile, read: page.items, cursor: page.nextBefore }) }))
        })
        .catch((e: unknown) =>
          // Rows it opened on stay, without paging on.
          settle(f => ({ ...f, pending: f.pending - 1, error: failure(e), stores: f.stores.map(s => (s.key === 'here' ? { ...s, cursor: null } : s)) }))
        )
        .finally(answered)
    }
    // Each other store, one after another beside the profile's read: the host reads two lists at once at most.
    // One that can't be read leaves the rest listed.
    // Another dashboard's list never shows what was removed there: only that dashboard puts it back.
    if (ownShown && otherList.length)
      void (async () => {
        for (const other of otherList) {
          if (id !== load.current) return
          try {
            const page = parsePage(
              await gateway.http('GET', listPath({ profile: other.profile, sessionIds: other.ids, filter, query: words, showMissing, showRemoved }), undefined, 30_000),
              showMissing,
              showRemoved
            )
            const store: Store = { key: `other\u0000${other.profile}`, profile: other.profile, other, read: fromStore(page.items, other), cursor: page.nextBefore }
            settle(f => ({ ...f, stores: put(f.stores, store) }))
          } catch {
            // Its rows stay out; the profile's own list is the list.
          }
        }
        settle(f => ({ ...f, pending: f.pending - 1 }))
      })()
    for (const url of urls)
      void (async () => {
        const { names, error: why0 } = await farProfiles(url)
        let read = 0
        let why: string | null = why0
        await Promise.all(
          names.map(async name => {
            const other = name === 'default' ? undefined : name
            try {
              const outcome = await window.conduit.keptHttp(url, listPath({ profile: other, filter, query: words, showMissing }))
              if (!outcome.ok) {
                why = outcome.error
                return
              }
              const page = parsePage(outcome.result, showMissing)
              read++
              const store: Store = { key: `${url}\u0000${other ?? ''}`, dashboard: url, profile: other, read: fromHost(page.items, url, other), cursor: page.nextBefore }
              settle(f => ({ ...f, stores: put(f.stores, store) }))
            } catch (e) {
              // A profile that can't be read leaves the rest listed.
              why = failure(e)
            }
          })
        )
        // A dashboard shown alone by its chip that couldn't be read says so, not that it has nothing.
        if (!read && !ownShown && urls.length === 1) settle(f => ({ ...f, error: why ?? t("Artifacts couldn't load") }))
      })()
        .catch(() => undefined)
        .finally(() => settle(f => ({ ...f, pending: f.pending - 1 })))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile, ids, filter, words, refreshKey, onlySaved, reload, showMissing, showRemoved, onlyHost, live, here, others])

  const otherProfiles = useMemo(
    () => [...new Set((JSON.parse(others) as OtherStore[]).map(store => store.profile))].filter(p => p !== (profile ?? 'default')),
    [others, profile]
  )
  // The saved sets read last were this dashboard's and profile's; a newer read wins over a slower older one.
  const pinsRead = useRef({ id: 0, of: '' })
  const readSaved = useCallback(() => {
    const of = `${here ?? ''}\u0000${profile ?? ''}`
    const id = ++pinsRead.current.id
    if (pinsRead.current.of !== of) {
      // Another dashboard or profile: the last one's saved sets never show, nor answer a star, here (desktop#807, #808).
      pinsRead.current.of = of
      setSaved(null)
      setOtherPins({})
    }
    const current = () => id === pinsRead.current.id
    const path = pinsPath(profile)
    const keep = answerKeeper(path)
    const kept = keptAnswer(path)
    if (kept !== undefined) {
      try {
        const rows = parsePins(kept)
        setSaved(prev => prev ?? rows)
      } catch {
        // A malformed kept answer waits for the host's read, like the other stores' branch.
      }
    }
    const answered = answerOut(path)
    gateway
      .http('GET', path, undefined, 20_000)
      .then(r => {
        if (!current()) return
        keep(r)
        setSaved(parsePins(r))
      })
      .catch((e: unknown) => current() && setSaved({ error: failure(e) }))
      .finally(answered)
    // Each other store's saved set, in its own profile (the phone's reloadSaved), one after another.
    void (async () => {
      for (const other of otherProfiles) {
        if (!current()) return
        const otherPath = pinsPath(other)
        const keepOther = answerKeeper(otherPath)
        const keptOther = keptAnswer(otherPath)
        if (keptOther !== undefined) {
          try {
            const rows = parsePins(keptOther)
            setOtherPins(prev => (other in prev ? prev : { ...prev, [other]: rows }))
          } catch {
            // A kept answer it can't read waits for the host's.
          }
        }
        const otherAnswered = answerOut(otherPath)
        try {
          const r = await gateway.http('GET', otherPath, undefined, 20_000)
          if (!current()) return
          keepOther(r)
          const rows = parsePins(r)
          setOtherPins(prev => ({ ...prev, [other]: rows }))
        } catch (e) {
          if (!current()) return
          // Unread, it keeps what it read last, or lists none, so its rows' stars still answer.
          setOtherPins(prev => (other in prev ? prev : { ...prev, [other]: [] }))
          console.warn(e)
        } finally {
          otherAnswered()
        }
      }
    })()
  }, [here, profile, otherProfiles])
  useEffect(() => readSaved(), [readSaved])
  // The dashboard, profile and chats on screen now, for a save or a download that answers after a switch: comparing
  // the chats too, a chat-to-chat move counts, and the note lands in neither panel.
  // The saved sets belong to the dashboard and profile, not the chats: a chat move alone leaves them unread.
  const shownStoreNow = useRef('')
  shownStoreNow.current = `${here ?? ''}\u0000${profile ?? ''}`
  const shownNow = useRef('')
  shownNow.current = `${shownStoreNow.current}\u0000${ids}`

  const elsewhere = (item: ArtifactItem): KeptArtifact | null => ('dashboard' in item && typeof item.dashboard === 'string' ? (item as KeptArtifact) : null)
  // Edit asks the plugin of the profile on screen whether it serves the workspace routes; another profile's row has a
  // home and a plugin of its own, so it isn't offered there.
  const sameStore = (item: ArtifactItem) => (item.storeProfile ?? profile ?? 'default') === (profile ?? 'default')
  /** The rows on screen now, which are all a bulk step ever acts on. */
  const shownItems = (): ArtifactItem[] => {
    if (onlySaved) return ownSaved.filter(item => includes(filter, item.kind) && matches(item, query))
    // One Hermes saved at two or more addresses lists each file once, this host's row first (desktop#308).
    // This host's rows, every profile's it read, stand for a file before another address's copy does.
    const hereRows = feed.stores.filter(s => !s.dashboard).flatMap(s => s.read)
    return withoutCopies(feedItems(feed.stores), hereRows, item => !!elsewhere(item)).filter(item => includes(filter, item.kind))
  }
  // Another dashboard's rows are that dashboard's to change, as with Save. Saved has its own Remove from Saved.
  const canRemove = (item: ArtifactItem) => !!removal?.remove && !elsewhere(item) && !onlySaved && !item.removed
  const canPutBack = (item: ArtifactItem) => !!removal?.remove && !elsewhere(item) && !!item.removed
  const canDelete = (item: ArtifactItem) => !!removal?.delete && !elsewhere(item) && !!item.path && item.exists
  const canPick = (item: ArtifactItem) => canRemove(item) || canDelete(item)

  /** This dashboard's requests, pinned to it: main refuses them once another is shown, instead of sending them there. */
  const pinnedSend = (): Send => {
    const at = pictureHost() || undefined
    return (path, body, timeoutMs) => gateway.http('POST', path, body, timeoutMs, undefined, at)
  }

  // A read asked before a removal or a delete still lists what's gone: asked again, on what's kept without it.
  const feedNow = useRef(feed)
  feedNow.current = feed
  const reading = useRef(false)
  reading.current = feed.pending > 0 || busy === 'more'
  const readAgainIfReading = () => {
    if (reading.current) setReload(n => n + 1)
  }

  const removeItems = async (items: ArtifactItem[], action: 'remove' | 'restore') => {
    if (removing || !items.length) return
    const send = pinnedSend()
    const store = shownStoreNow.current
    const keptHost = keptAnswersHost()
    setRemoving(true)
    setNote(null)
    setUndo(null)
    const change = await changeRemoved(send, action, items, [profile, ...otherProfiles])
    if (action === 'restore') return settleBack(change, { send, store, keptHost })
    const { taken, failure: failed } = change
    if (failed) console.warn(failed)
    setRemoving(false)
    // Out of what the lists open on next time, whatever shows by now.
    for (const one of taken) changeKeptLists(keptHost, one, 'removed')
    // Another dashboard or profile shows by now, with lists of its own.
    if (shownStoreNow.current !== store) return
    if (failed) {
      // Taken in part only: said, with an Undo for that part.
      if (taken.length) setUndo({ how: 'partly removed', taken, send, store, keptHost })
      else setNote(t('Couldn’t remove from Artifacts'))
      // What Hermes lists now is what counts.
      return setReload(n => n + 1)
    }
    const gone = new Set(items.map(item => item.id))
    // Out of the rows at once: reading the list again would open on its kept rows, these among them.
    setFeed(current => ({
      ...current,
      stores: current.stores.map(s =>
        s.dashboard ? s : showRemoved ? { ...s, read: s.read.map(row => (gone.has(row.id) ? { ...row, removed: true } : row)) } : withoutRows(s, gone)
      )
    }))
    setPicked(new Set())
    setPicking(false)
    setUndo({ how: 'removed', taken, send, store, keptHost })
    readAgainIfReading()
  }

  const undoRemoval = async () => {
    if (removing || !undo) return
    const { taken, ...where } = undo
    // The note stays while it's asked, its button held, so the keyboard keeps its place.
    setRemoving(true)
    setNote(null)
    settleBack(await undoRemoved(where.send, taken), where)
  }

  /** After an Undo or a Put Back: what wasn't taken stays there to try again, with when it had been taken out before. */
  const settleBack = ({ taken, rest, failure }: Change, { send, store, keptHost }: { send: Send; store: string; keptHost: string }) => {
    if (failure) console.warn(failure)
    setRemoving(false)
    for (const one of taken) changeKeptLists(keptHost, one, 'restored')
    if (shownStoreNow.current !== store) return
    setUndo(rest.length ? { how: taken.length ? 'partly back' : 'not back', taken: rest, send, store, keptHost } : null)
    // Back at once, but for one an earlier removal took out: Hermes says about those.
    const back = (row: ArtifactItem, of: string) => taken.some(one => one.profile === of && one.ids.includes(hostId(row)) && !one.was?.[hostId(row)])
    setFeed(current => ({
      ...current,
      stores: current.stores.map(s => (s.dashboard ? s : { ...s, read: s.read.map(row => (row.removed && back(row, s.profile ?? 'default') ? { ...row, removed: undefined } : row)) }))
    }))
    setReload(n => n + 1)
  }

  // What was pressed can go with its row or its note: the keyboard lands on what can be done next, or on the list,
  // or on the open file's Back, which is there in the list's place.
  const undoRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const backRef = useRef<HTMLButtonElement>(null)
  const wasRemoving = useRef(false)
  useEffect(() => {
    if (wasRemoving.current && !removing) focusIfNowhere(() => undoRef.current?.querySelector('button') ?? listRef.current ?? backRef.current)
    wasRemoving.current = removing
  }, [removing])

  const askToDelete = async (items: ArtifactItem[]) => {
    if (deletion || !items.length) return
    const run = ++deletionRun.current
    const send = pinnedSend()
    const at = pictureHost() || undefined
    const store = shownStoreNow.current
    setNote(null)
    setDeletion({ files: null, send, store })
    try {
      const files = await checkFiles(send, items, item => item.storeProfile ?? profile ?? 'default')
      if (run !== deletionRun.current) return
      const saved = await savedIn((path, timeoutMs) => gateway.http('GET', path, undefined, timeoutMs, undefined, at), [profile, ...otherProfiles])
      if (run === deletionRun.current) setDeletion({ files, saved, send, store })
    } catch (e) {
      console.warn(e)
      if (run !== deletionRun.current) return
      setDeletion(null)
      setNote(t('Couldn’t check these files on the host. Nothing was deleted.'))
    }
  }

  const deleteChecked = async () => {
    if (!deletion?.files || deletion.deleting || deletion.left) return
    const run = deletionRun.current
    const { files, send, store } = deletion
    const keptHost = keptAnswersHost()
    const own = [...new Set([profile, ...otherProfiles].map(p => p ?? 'default'))]
    setDeletion({ ...deletion, deleting: true })
    const done = await deleteFiles(send, files)
    const went = done.filter(({ status }) => isGone(status)).map(({ file }) => file)
    const paths = [...new Set(went.map(file => hostId(file.item)))]
    for (const of of own) {
      const its = went.filter(file => file.profile === of).map(file => hostId(file.item))
      if (its.length) changeKeptLists(keptHost, { profile: of, ids: its }, 'deleted')
      // Only looked at there: a file of another machine at the same path stays listed.
      const others = keptPathsOf(keptHost, paths.filter(path => !its.includes(path)), of)
      if (others.length) void goneIn(send, of, others).then(ids => ids.length && changeKeptLists(keptHost, { profile: of, ids }, 'deleted'))
    }
    if (shownStoreNow.current !== store) return
    const gone = new Set(went.map(file => file.item.id))
    // With what the check already kept back, so the sheet names all that stayed.
    const left = [...done.filter(({ status }) => !isGone(status)), ...files.flatMap(file => (file.stays ? [{ file, status: file.stays }] : []))]
    // Another profile on screen lists the same path. On this host that's the same file; on a machine of its own it isn't, and only Hermes can say.
    const listedTwice = went.some(file => feedNow.current.stores.some(s => !s.dashboard && (s.profile ?? 'default') !== file.profile && s.read.some(row => row.id === file.item.id)))
    setFeed(current => ({
      ...current,
      stores: current.stores.map(s =>
        s.dashboard ? s : showMissing ? { ...s, read: s.read.map(row => (gone.has(row.id) ? { ...row, exists: false } : row)) } : withoutRows(s, gone)
      )
    }))
    forgetPageCache()
    previewFrames.clear()
    previewLoads.clear()
    if (listedTwice) setReload(n => n + 1)
    else readAgainIfReading()
    // The originals are gone; the copies Saved keeps open in their place.
    readSaved()
    if (run !== deletionRun.current) return
    // What stayed stays picked, to look at or try again.
    setPicked(new Set(left.map(({ file }) => file.item.id)))
    if (!left.length) setPicking(false)
    setDeletion(left.length ? { ...deletion, deleting: false, left } : null)
  }
  const closeDeletion = useCallback(() => {
    deletionRun.current++
    setDeletion(null)
  }, [])

  const dashboardOf = (item: ArtifactItem) => dashboards?.find(d => d.url === elsewhere(item)?.dashboard)

  /** A file's data, from the host it's on. */
  const fileData = async (item: ArtifactItem, path: string, signal?: AbortSignal): Promise<unknown> => {
    const other = elsewhere(item)
    if (!other) return gateway.http('GET', dataUrlPath(path, item.storeProfile ?? profile), undefined, 60_000, signal)
    const outcome = await window.conduit.keptHttp(other.dashboard, dataUrlPath(path, other.dashboardProfile))
    if (!outcome.ok) throw new Error(outcome.error)
    return outcome.result
  }

  /** A preview's key: the dashboard and profile the file is read from, and the artifact. */
  const previewKey = (item: ArtifactItem) =>
    `${elsewhere(item)?.dashboard ?? pictureHost() ?? ''}\u0000${elsewhere(item)?.dashboardProfile ?? item.storeProfile ?? profile ?? ''}\u0000${item.id}`

  const chats = useMemo(() => new Set(sessionIds), [ids]) // eslint-disable-line react-hooks/exhaustive-deps
  // A chat's own saved ones; every chat's on the page, with each other store's (a Bot Chat's only its own chats').
  const ownSaved = useMemo(
    () =>
      savedAcross([
        { rows: Array.isArray(saved) ? saved : undefined, ids: sessionIds },
        ...(JSON.parse(others) as OtherStore[]).map(store => ({
          rows: store.profile === (profile ?? 'default') ? undefined : otherPins[store.profile],
          ids: store.ids,
          tag: (item: ArtifactItem) => fromStore([item], store)[0]
        }))
      ]),
    [saved, ids, others, otherPins, profile] // eslint-disable-line react-hooks/exhaustive-deps
  )
  // Every saved one by id, the pin's store with it, so Remove from Saved acts where it's kept.
  const savedById = new Map(ownSaved.map(item => [item.id, item]))
  for (const item of Array.isArray(saved) ? saved : []) if (!savedById.has(item.id)) savedById.set(item.id, item)
  const savedIds = new Set(savedById.keys())

  const next = nextStore(feed.stores)
  /** The next page of the store whose rows reach the least far back. */
  const more = async () => {
    const store = next === null ? undefined : feed.stores[next]
    if (!store || store.cursor === null || busy === 'more') return
    const id = load.current
    const before = store.cursor
    setBusy('more')
    try {
      const path = listPath({ profile: store.profile, sessionIds: store.other ? store.other.ids : store.dashboard ? [] : sessionIds, filter, query: words, showMissing, showRemoved: showRemoved && !store.dashboard, before })
      let read: ArtifactItem[]
      let cursor: number | null
      if (store.dashboard) {
        const outcome = await window.conduit.keptHttp(store.dashboard, path)
        if (!outcome.ok) throw new Error(outcome.error)
        const page = parsePage(outcome.result, showMissing)
        read = fromHost(page.items, store.dashboard, store.profile)
        cursor = page.nextBefore
      } else {
        const page = parsePage(await gateway.http('GET', path, undefined, 30_000), showMissing)
        read = store.other ? fromStore(page.items, store.other) : page.items
        cursor = page.nextBefore
      }
      if (id !== load.current) return
      setFeed(f => ({ ...f, stores: f.stores.map(s => (s.key === store.key && s.cursor === before ? { ...s, read: [...s.read, ...read], cursor } : s)) }))
    } catch (e) {
      if (id !== load.current) return
      setPageFailed(true)
      setNote(failure(e))
    } finally {
      // A page for an older request leaves the new one's Show More alone.
      if (id === load.current) setBusy(null)
    }
  }

  // Reaching the list's end reads the next page, page after page while the end stays in view.
  const [end, setEnd] = useState<HTMLElement | null>(null)
  const [atEnd, setAtEnd] = useState(false)
  useEffect(() => {
    if (!end || typeof IntersectionObserver === 'undefined') return
    const watch = new IntersectionObserver(entries => setAtEnd(entries.some(entry => entry.isIntersecting)))
    watch.observe(end)
    return () => {
      watch.disconnect()
      setAtEnd(false)
    }
  }, [end])
  useEffect(() => {
    if (atEnd && !pageFailed && busy === null && next !== null) void more()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [atEnd, pageFailed, busy, next, feed])

  const toggleShowMissing = () => {
    const on = !showMissing
    try {
      localStorage.setItem(SHOW_MISSING_KEY, on ? '1' : '0')
    } catch {
      // Kept for this window only.
    }
    setShowMissing(on)
  }

  const toggleSaved = async (item: ArtifactItem) => {
    setBusy(item.id)
    // A save or removal that answers once another dashboard, profile or chat shows leaves that one's
    // Saved sets alone: they're read for it already, and its fence must not lose to this one.
    const shown = shownNow.current
    const store = shownStoreNow.current
    const stillShown = () => shownNow.current === shown
    try {
      const pin = savedById.get(item.id)
      if (pin) {
        // Removed from the store that holds the pin, whichever store's row showed it.
        const owner = pin.storeProfile
        await gateway.http('DELETE', unpinPath(item, owner ?? profile), undefined, 20_000)
        if (!stillShown()) {
          // Only the chats moved: the store holds the removal, so its saved sets are read again (desktop#1626).
          if (shownStoreNow.current === store) readSaved()
          return
        }
        if (owner) setOtherPins(current => ({ ...current, [owner]: (current[owner] ?? []).filter(i => i.id !== item.id) }))
        else setSaved(current => (Array.isArray(current) ? current.filter(i => i.id !== item.id) : current))
      } else {
        // Saved in the profile its store reads. Saving copies the file on the host, which takes a moment for a large one.
        await gateway.http('POST', pinsPath(item.storeProfile ?? profile), pinBody(item), 90_000)
        if (!stillShown()) {
          // Only the chats moved: the store holds the new pin, so its saved sets are read again (desktop#1626).
          if (shownStoreNow.current === store) readSaved()
          return
        }
        // The store that owns the row may be slow to read back: flip its star now (#798).
        if (item.storeProfile)
          setOtherPins(current => ({
            ...current,
            [item.storeProfile!]: [...(current[item.storeProfile!] ?? []).filter(i => i.id !== item.id), item]
          }))
        else readSaved()
      }
    } catch (e) {
      // Not over another dashboard's or profile's list, which it isn't about.
      if (stillShown()) setNote(savedIds.has(item.id) ? t("Couldn't Remove from Saved") : t("Couldn't Save"))
      console.warn(e)
    } finally {
      setBusy(null)
    }
  }

  const download = async (item: ArtifactItem) => {
    const path = openablePath(item)
    if (!path) return
    setBusy(item.id)
    // A download that fails once another dashboard, profile or chat shows leaves that one's note alone.
    const shown = shownNow.current
    const stillShown = () => shownNow.current === shown
    try {
      const raw = (await fileData(item, path)) as { data_url?: unknown; dataUrl?: unknown } | null
      const url = typeof raw?.data_url === 'string' ? raw.data_url : typeof raw?.dataUrl === 'string' ? raw.dataUrl : null
      if (!url) throw new Error(t("Couldn't save the file. Try again."))
      const a = document.createElement('a')
      a.href = url
      a.download = item.name
      a.click()
    } catch (e) {
      if (stillShown()) setNote(e instanceof Error ? e.message : t("Couldn't save the file. Try again."))
      console.warn(e)
    } finally {
      setBusy(null)
    }
  }

  /**
   * Edit: the file's version as its folder lists it, then its whole text read again, so the save asks before
   * replacing a file that changed on the host since (issue 1043, the phone's #4046).
   */
  const startEdit = async (shown: Viewer) => {
    const { item } = shown
    const path = item.path
    if (!path) return
    const itsProfile = item.storeProfile ?? profile
    const run = openRun.current
    if (editReadInFlight.current === run || shown.draft !== undefined) return
    editReadInFlight.current = run
    setEditingRead(run)
    setNote(null)
    try {
      const root = editRoot(path)
      const version = editVersion(path, parseListing(await gateway.http('GET', workspaceListPath(root, root, itsProfile))))
      if (version === undefined) throw new Error(t("This file couldn't be opened for editing."))
      if (run !== openRun.current) return
      const preview = parsePreview(await gateway.http('GET', readTextPath(path, itsProfile), undefined, 30_000))
      if (preview.binary || preview.truncated) throw new Error(t("This file couldn't be opened for editing."))
      setViewer(current =>
        run !== openRun.current || current?.item.id !== item.id || current.draft !== undefined ? current : { ...current, text: preview.text, truncated: false, draft: preview.text, version, revealed: true }
      )
    } catch (e) {
      if (run === openRun.current) setNote(e instanceof Error ? e.message : String(e))
    } finally {
      if (editReadInFlight.current === run) {
        editReadInFlight.current = null
        setEditingRead(null)
      }
    }
  }

  /** Save: over the version editing began from, else (asked first) whatever the host has now. */
  const saveEdit = async (shown: Viewer, replace = false) => {
    const { item, draft } = shown
    const path = item.path
    if (draft === undefined || !path) return
    const itsProfile = item.storeProfile ?? profile
    // A configuration file asks before it's replaced, as on the phone.
    if (!replace && isConfiguration(path) && !(await dialogs.ask(t('Replace this file?')))) return
    const run = openRun.current
    const mine = (current: Viewer | null) => run === openRun.current && current?.item.id === item.id
    setViewer(current => (mine(current) ? { ...current!, saving: draft } : current))
    setNote(null)
    const root = editRoot(path)
    // Text typed while the save ran stays as changes on the saved file.
    const landed = (version: number | undefined) =>
      setViewer(current =>
        mine(current)
          ? { ...current!, text: draft, draft: current!.draft === draft ? undefined : current!.draft, version: version ?? shown.version, saving: undefined, unsettled: undefined }
          : current
      )
    try {
      const answer = (await gateway.http('POST', changePath('save', itsProfile), {
        root,
        path,
        content: draft,
        ...(replace || shown.version === undefined ? {} : { expected_mtime: shown.version / 1000 })
      })) as { entry?: { mtime?: unknown } } | null
      let version = typeof answer?.entry?.mtime === 'number' ? answer.entry.mtime * 1000 : undefined
      // A save answered without a date: the folder's date now, else the old one, so the next save still asks first.
      if (version === undefined)
        version = await gateway
          .http('GET', workspaceListPath(root, root, itsProfile))
          .then(raw => editVersion(path, parseListing(raw)))
          .catch(() => undefined)
      landed(version)
    } catch (e) {
      const refused = saveRefused(e)
      const now = refused ? null : await readBack(gateway.http, root, path, itsProfile)
      const outcome = refused ? 'refused' : saveOutcome(draft, shown.text, now?.text)
      if (outcome === 'landed') return landed(now?.version)
      setViewer(current =>
        mine(current) ? { ...current!, saving: undefined, unsettled: unsettledAfter(outcome, draft, shown.text, current!.unsettled) } : current
      )
      const text = e instanceof Error ? e.message : String(e)
      if ((e as { code?: unknown }).code === 409 && (await dialogs.ask(`${text}\n\n${t('Replace it with your changes?')}`))) {
        const now = viewerRef.current
        if (now && mine(now)) void saveEdit(now, true)
      } else if (run === openRun.current) setNote(text)
    }
  }

  const open = async (item: ArtifactItem) => {
    const run = ++openRun.current
    if (item.kind === 'link' && item.url) return void window.open(item.url, '_blank')
    // A picture on the web (one image generation hosted, or one a reply drew from its address) shows from there.
    if (item.kind === 'image' && !item.path && item.url) return setViewer({ item, image: item.url })
    const path = openablePath(item)
    if (!path) return setViewer({ item, error: t('This file is no longer on your Hermes host.') })
    setViewer({ item })
    try {
      const other = elsewhere(item)
      if (other && item.kind !== 'image') {
        // A page or a text file opens through that host's own window.
        const outcome = await window.conduit.keptHttp(other.dashboard, readTextPath(path, other.dashboardProfile))
        if (!outcome.ok) throw new Error(outcome.error)
        const preview = parsePreview(outcome.result)
        setViewer(current =>
          run !== openRun.current || current?.item.id !== item.id ? current : preview.binary ? { item, error: t("This file isn't text, so it can't be shown here.") } : { item, text: preview.text, truncated: preview.truncated }
        )
        return
      }
      if (item.kind === 'image') {
        const raw = (await fileData(item, path)) as { data_url?: unknown; dataUrl?: unknown } | null
        const url = typeof raw?.data_url === 'string' ? raw.data_url : typeof raw?.dataUrl === 'string' ? raw.dataUrl : null
        setViewer(current =>
          run !== openRun.current || current?.item.id !== item.id ? current : url ? { item, image: url } : { item, error: t("Couldn't open this file.") }
        )
        return
      }
      const itsProfile = item.storeProfile ?? profile
      if (item.kind === 'page') {
        const url = await pageAddress(path, itsProfile)
        setViewer(current =>
          run !== openRun.current || current?.item.id !== item.id ? current : url ? { item, page: url } : { item, error: t("Couldn't open this file.") }
        )
        return
      }
      const preview = parsePreview(await gateway.http('GET', readTextPath(path, itsProfile), undefined, 30_000))
      setViewer(current =>
        run !== openRun.current || current?.item.id !== item.id
          ? current
          : preview.binary
            ? { item, error: t("This file isn't text, so it can't be shown here.") }
            : { item, text: preview.text, truncated: preview.truncated }
      )
    } catch (e) {
      setViewer(current => (run !== openRun.current || current?.item.id !== item.id ? current : { item, error: e instanceof Error ? e.message : String(e) }))
    }
  }

  const meta = (item: ArtifactItem, stamp: number) =>
    [
      dashboardOf(item) ? [dashboardOf(item)!.name, elsewhere(item)?.dashboardProfile].filter(Boolean).join(' · ') : (item.storeLabel ?? ''),
      kindTitle(item.kind),
      item.source === 'attached' ? t('You sent') : '',
      item.host ?? '',
      item.size !== undefined ? sizeText(item.size) : '',
      // A chat's own list gives the time its day heading groups by, as the phone's does; every chat's shows the chat.
      chats.size ? formatDate(stamp, { hour: 'numeric', minute: '2-digit' }) : item.sessionTitle,
      item.removed ? t('Removed from Artifacts') : '',
      item.exists ? '' : t('No longer on the host'),
      !item.exists && item.keptPath ? t('Kept copy') : ''
    ]
      .filter(Boolean)
      .join(' · ')

  // Not in Saved, which has Remove from Saved; its rows still offer Delete from Host one by one.
  const selecting = picking && !onlySaved && !!removal && (removal.remove || removal.delete)
  const togglePicked = (item: ArtifactItem) => {
    if (!canPick(item)) return
    setPicked(current => {
      const next = new Set(current)
      if (!next.delete(item.id)) next.add(item.id)
      return next
    })
  }

  const row = (item: ArtifactItem, stamp: number) => {
    const path = openablePath(item)
    return (
      <div
        key={item.id}
        className={`artifact-row${item.exists || item.keptPath ? '' : ' gone'}${item.removed ? ' removed' : ''}${selecting && picked.has(item.id) ? ' picked' : ''}`}
        onContextMenu={e => {
          if (selecting || (!canRemove(item) && !canDelete(item))) return
          e.preventDefault()
          setRowMenu({ x: e.clientX, y: e.clientY, item })
        }}
      >
        {selecting ? <input type="checkbox" className="artifact-pick" aria-label={item.name} disabled={!canPick(item)} checked={picked.has(item.id)} onChange={() => togglePicked(item)} /> : null}
        <button
          className="artifact-main"
          title={item.path ?? item.url}
          // The checkbox says it all, so a reader isn't told of each row twice.
          tabIndex={selecting ? -1 : undefined}
          aria-hidden={selecting || undefined}
          onClick={() => (selecting ? togglePicked(item) : void open(item))}
        >
          <span className="artifact-thumb">
            {item.kind === 'image' && path ? (
              // Another dashboard's picture is read there, its badge standing in until it shows.
              <GatewayPicture
                path={path}
                name={item.name}
                className="artifact-picture"
                still
                // A far row's profile is that host's (its default when unnamed), never this window's.
                profile={elsewhere(item) ? (elsewhere(item)!.dashboardProfile ?? 'default') : item.storeProfile}
                dashboard={elsewhere(item)?.dashboard}
                fallback={dashboardOf(item)?.badge ? <HostBadgeMark badge={dashboardOf(item)!.badge!} /> : <Icon name="image" />}
              />
            ) : item.kind === 'image' && item.url ? (
              <PictureImage src={item.url} name={item.name} className="artifact-picture" still />
            ) : item.kind === 'video' && path ? (
              <PreviewThumb
                item={item}
                cacheKey={previewKey(item)}
                load={signal => fileData(item, path, signal)}
                draw={videoFrame}
                glyph="video"
                className="artifact-video-frame"
                mark="artifact-video-mark"
              />
            ) : item.kind === 'document' && path && isPdf(item, path) ? (
              <PreviewThumb
                item={item}
                cacheKey={previewKey(item)}
                load={signal => fileData(item, path, signal)}
                draw={(url, signal) => pdfFirstPage(url, PREVIEW_EDGE, signal)}
                glyph={ICONS.document}
                className="artifact-pdf-page"
              />
            ) : dashboardOf(item)?.badge ? (
              <HostBadgeMark badge={dashboardOf(item)!.badge!} />
            ) : (
              <Icon name={ICONS[item.kind]} />
            )}
          </span>
          <span className="artifact-body">
            <span className="artifact-name">{item.name}</span>
            <span className="meta artifact-meta">{meta(item, stamp)}</span>
            {item.note ? <span className="artifact-note">{item.note}</span> : null}
          </span>
        </button>
        {selecting ? null : (
        <span className="artifact-actions">
          {canPutBack(item) ? (
            // In place of the rest, which come back with the row.
            <HeldButton className="secondary artifact-put-back" held={removing} onClick={() => void removeItems([item], 'restore')}>
              {t('Put Back')}
            </HeldButton>
          ) : (
            <>
              {elsewhere(item) ? null : (
              <button
                className={`staged-remove${savedIds.has(item.id) ? ' on' : ''}`}
                aria-label={savedIds.has(item.id) ? t('Remove from Saved') : t('Save')}
                title={savedIds.has(item.id) ? t('Remove from Saved') : t('Save')}
                disabled={busy === item.id || otherProfiles.some(p => !(p in otherPins)) || (!item.storeProfile && (saved === null || (!Array.isArray(saved) && !savedIds.has(item.id))))}
                onClick={() => void toggleSaved(item)}
              >
                <Icon name="star" />
              </button>
              )}
              {path && item.kind !== 'link' ? (
                <button className="staged-remove" aria-label={t('Download')} title={t('Download')} disabled={busy === item.id} onClick={() => void download(item)}>
                  ↓
                </button>
              ) : null}
              {item.path && item.exists && onShowInFolder && inside(item.path, folder) ? (
                <button className="staged-remove" aria-label={t('Show in Folder')} title={t('Show in Folder')} onClick={() => onShowInFolder(item.path!)}>
                  <Icon name="folder" />
                </button>
              ) : null}
              {elsewhere(item) ? (
                onOpenOtherChat ? (
                  <button className="staged-remove" aria-label={t('Show in Chat')} title={t('Show in Chat')} onClick={() => onOpenOtherChat(elsewhere(item)!)}>
                    <Icon name="chats" />
                  </button>
                ) : null
              ) : onOpenChat ? (
                <button className="staged-remove" aria-label={t('Show in Chat')} title={t('Show in Chat')} onClick={() => onOpenChat(item)}>
                  <Icon name="chats" />
                </button>
              ) : null}
              <button
                className="staged-remove"
                aria-label={item.path ? t('Copy Path') : t('Copy Link')}
                title={item.path ? t('Copy Path') : t('Copy Link')}
                onClick={() => void navigator.clipboard.writeText(item.path ?? item.url ?? '')}
              >
                <Icon name="copy" />
              </button>
            </>
          )}
          {canRemove(item) || canDelete(item) ? (
            <button
              className="staged-remove"
              aria-label={t('More')}
              title={t('More')}
              aria-haspopup="menu"
              aria-expanded={rowMenu?.item.id === item.id}
              onClick={e => {
                // The window's click closes the menu; this one opens it.
                e.stopPropagation()
                const box = e.currentTarget.getBoundingClientRect()
                setRowMenu(current => (current?.item.id === item.id ? null : { x: box.left, y: box.bottom + 4, item }))
              }}
            >
              <Icon name="more" />
            </button>
          ) : null}
        </span>
        )}
      </div>
    )
  }

  const grouped = (items: ArtifactItem[], at?: (item: ArtifactItem) => number) => {
    const stamp = at ?? ((item: ArtifactItem) => item.at)
    return days(items, stamp).map(group => (
      <section key={group.day} className="artifact-day">
        <h4 className="meta">{dayLabel(group.day)}</h4>
        {group.items.map(item => row(item, stamp(item)))}
      </section>
    ))
  }

  const list = () => {
    if (onlySaved) {
      if (saved === null) return <div className="ws-note">{t('Loading…')}</div>
      // The profile's own saved set unread: its failure, above what the other stores keep.
      const failed = Array.isArray(saved) ? null : <div className="ws-note error-text">{saved.error}</div>
      const shown = shownItems()
      if (failed && !ownSaved.length) return failed
      if (failed)
        return (
          <>
            {failed}
            {shown.length ? grouped(shown, item => item.savedAt ?? item.at) : <div className="ws-note">{t('Nothing here matches.')}</div>}
          </>
        )
      // Something is saved, just not of this kind or these words: a no-match note, not the first-save hint.
      if (!shown.length)
        return query.trim() || ownSaved.length ? (
          <div className="ws-note">{t('Nothing here matches.')}</div>
        ) : (
          <div className="artifact-empty">
            <strong>{t('Nothing Saved Yet')}</strong>
            <p className="meta">
              {t('Save an artifact with its star to keep it here. Hermes keeps a copy of each file, so it still opens after its chat is gone.')}
            </p>
          </div>
        )
      return grouped(shown, item => item.savedAt ?? item.at)
    }
    const items = shownItems()
    const reading = feed.pending > 0 || next !== null
    const hiddenNote = showMissing ? null : (
      <p className="meta">
        {t('Files no longer on your Hermes host are hidden.')}{' '}
        <button className="link-button" onClick={toggleShowMissing}>
          {t('Show Missing Files')}
        </button>
      </p>
    )
    const endButton =
      next !== null ? (
        <button
          ref={setEnd}
          className="secondary artifact-more"
          disabled={busy === 'more'}
          onClick={() => {
            setPageFailed(false)
            void more()
          }}
        >
          {busy === 'more' ? t('Loading…') : pageFailed ? t('Try Again') : t('Show More')}
        </button>
      ) : null
    if (!items.length) {
      if (feed.error && !reading)
        return (
          <div className="artifact-empty">
            <strong>{t("Artifacts couldn't load")}</strong>
            <p className="meta">{feed.error}</p>
          </div>
        )
      // A history of deleted files, or of chats without the chip's kind, can take a few pages to get past.
      if (reading)
        return (
          <>
            <div className="ws-note">{t('Loading…')}</div>
            {feed.stores.length ? hiddenNote : null}
            {endButton}
          </>
        )
      return words ? (
        <div className="artifact-empty">
          <p className="meta">{t('Nothing here matches.')}</p>
          {hiddenNote}
        </div>
      ) : (
        <div className="artifact-empty">
          <strong>{t('No Artifacts Yet')}</strong>
          <p className="meta">
            {chats.size
              ? t('Files, pages and links from this chat show up here once Hermes has saved it.')
              : t('Files Hermes sends or writes, pages it draws, files you attach and links show up here.')}
          </p>
          {hiddenNote}
        </div>
      )
    }
    return (
      <>
        {feed.error ? <div className="ws-note error-text">{feed.error}</div> : null}
        {grouped(items)}
        {endButton}
      </>
    )
  }

  /** What the viewer's file can do besides being read here: a page in the browser, any file saved. */
  const viewerActions = (shown: Viewer) =>
    shown.draft !== undefined ? (
      <>
        <button
          className="secondary"
          disabled={shown.saving !== undefined}
          onClick={async () => {
            const now = viewerRef.current
            if (now && dropsWords(now) && !(await dialogs.ask(t('Discard unsaved changes?')))) return
            setViewer(current => (current?.item.id === shown.item.id ? { ...current, draft: undefined, unsettled: undefined } : current))
          }}
        >
          {t('Cancel')}
        </button>
        <button className="primary" disabled={shown.saving !== undefined} onClick={() => void saveEdit(shown)}>
          {shown.saving !== undefined ? t('Saving…') : t('Save')}
        </button>
      </>
    ) : (
    <>
      {shown.text !== undefined && isConfiguration(shown.item.path ?? shown.item.name) ? (
        <button className="secondary" onClick={() => setViewer(current => (current?.item.id === shown.item.id ? { ...current, revealed: !current.revealed } : current))}>
          {shown.revealed ? t('Hide Contents') : t('Reveal Contents')}
        </button>
      ) : null}
      {shown.text !== undefined && isMarkdown(shown.item) ? (
        <button className="secondary" onClick={() => setViewer(current => (current?.item.id === shown.item.id ? { ...current, source: !current.source } : current))}>
          {shown.source ? t('Show Formatted') : t('Show Source')}
        </button>
      ) : null}
      {shown.item.kind === 'page' && openablePath(shown.item) && isPagePath(openablePath(shown.item)!) && !elsewhere(shown.item) ? (
        <button className="secondary" onClick={() => void openPageInBrowser(openablePath(shown.item)!, shown.item.storeProfile ?? profile)}>
          {t('Open in Browser')}
        </button>
      ) : null}
      {openablePath(shown.item) ? (
        <button className="secondary" disabled={busy === shown.item.id} onClick={() => void download(shown.item)}>
          {t('Download')}
        </button>
      ) : null}
      {editsFiles && sameStore(shown.item) && shown.text !== undefined && canEditArtifact(shown.item, shown, !!elsewhere(shown.item)) ? (
        <button className="secondary" disabled={editingRead === openRun.current} onClick={() => void startEdit(shown)}>
          {t('Edit')}
        </button>
      ) : null}
    </>
    )

  const shownViewer = viewer ? (
    <div className="ws-viewer">
      <div className="ws-viewer-head wraps">
        <button
          className="staged-remove"
          data-back
          ref={backRef}
          aria-label={t('Back')}
          title={t('Back')}
          onClick={async () => {
            const now = viewerRef.current
            if (now && dropsWords(now) && !(await dialogs.ask(t('Discard unsaved changes?')))) return
            setViewer(null)
          }}
        >
          ‹
        </button>
        <span className="ws-viewer-name" title={viewer.item.path ?? viewer.item.url}>
          {viewer.item.name}
        </span>
        <span className="spacer" />
        {viewer.page !== undefined ? (
          <button className="secondary" onClick={() => setFullPage(true)}>
            {t('Full Screen')}
          </button>
        ) : null}
        {viewerActions(viewer)}
      </div>
      {viewer.error ? (
        <p className="meta artifact-viewer-note">{viewer.error}</p>
      ) : viewer.image ? (
        <div className="ws-image">
          <img src={viewer.image} alt={viewer.item.name} />
        </div>
      ) : viewer.page !== undefined ? (
        <>
          {/* Full screen has the page: the viewer's frame goes meanwhile, so the page doesn't run twice (#899). */}
          {fullPage ? <div className="page-frame page-frame-loading" /> : <PageFrame url={viewer.page} title={viewer.item.name} />}
          {fullPage ? (
            <PageFull url={viewer.page} name={viewer.item.name} onClose={closeFullPage}>
              {viewerActions(viewer)}
            </PageFull>
          ) : null}
        </>
      ) : viewer.draft !== undefined ? (
        isMarkdown(viewer.item) && !isConfiguration(viewer.item.path ?? viewer.item.name) ? (
          <DocumentEditor
            key={viewer.item.id}
            name={viewer.item.name}
            draft={viewer.draft}
            onChange={draft => {
              setViewer(current => (current?.item.id === viewer.item.id ? { ...current, draft } : current))
            }}
            onSave={viewer.saving !== undefined ? undefined : () => void saveEdit(viewer)}
          />
        ) : (
          <textarea
            className="ws-editor"
            aria-label={viewer.item.name}
            value={viewer.draft}
            spellCheck={false}
            autoFocus
            onChange={e => {
              const draft = e.target.value
              setViewer(current => (current?.item.id === viewer.item.id ? { ...current, draft } : current))
            }}
            onKeyDown={e => {
              if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
                e.preventDefault()
                if (viewer.saving === undefined) void saveEdit(viewer)
              }
            }}
          />
        )
      ) : viewer.text !== undefined && isConfiguration(viewer.item.path ?? viewer.item.name) && !viewer.revealed ? (
        // A configuration file's text stays hidden until asked for, as on the phone: it can hold keys.
        <p className="meta artifact-viewer-note">
          {t('Contents Hidden')}
          {isEnvironmentFile(viewer.item.path ?? viewer.item.name) ? ` ${t('Hermes protects environment files. For a Hermes provider or tool key, use its settings in CollaborativeIA.')}` : ''}
        </p>
      ) : viewer.text !== undefined ? (
        <>
          {isMarkdown(viewer.item) && !viewer.source ? (
            <div className="ws-markdown">
              <Markdown text={viewer.text} />
            </div>
          ) : (
            <DelimitedPreview
              key={viewer.item.id}
              path={openablePath(viewer.item) ?? ''}
              text={viewer.text}
              truncated={viewer.truncated}
              kept={table}
            >
              <pre className="ws-code artifact-text">{viewer.text}</pre>
            </DelimitedPreview>
          )}
          {/* A long file is read only in part, as in the Folder: say so rather than end mid-document. */}
          {viewer.truncated ? <p className="meta artifact-viewer-note">{t('Only the start of this file is shown.')}</p> : null}
        </>
      ) : (
        <p className="meta artifact-viewer-note">{t('Loading…')}</p>
      )}
    </div>
  ) : null

  const refresh = (
    <button
      className="staged-remove"
      aria-label={t('Refresh')}
      title={t('Refresh')}
      onClick={() => {
        forgetPageCache()
        // A file rewritten at the same path gets a new preview.
        previewFrames.clear()
        previewLoads.clear()
        // A page open in the viewer keeps its old URL otherwise: read it again now, even if it refused before.
        if (viewer?.item.kind === 'page') void open(viewer.item)
        setFeed({ stores: [], pending: 1, error: null })
        setReload(n => n + 1)
        readSaved()
      }}
    >
      ↻
    </button>
  )
  const pickable = selecting ? shownItems().filter(canPick) : []
  // A pick a chip, a search or a reload took off the screen is never acted on.
  const chosen = pickable.filter(item => picked.has(item.id))
  const toRemove = chosen.filter(canRemove)
  const removalBar =
    !onlySaved && removal && (removal.remove || removal.delete) ? (
      <div className="artifact-select-bar" role="group" aria-label={t('Select')}>
        {selecting ? (
          <>
            <button className="secondary" disabled={!pickable.length} onClick={() => setPicked(new Set(chosen.length === pickable.length ? [] : pickable.map(item => item.id)))}>
              {chosen.length === pickable.length && pickable.length ? t('Deselect All') : t('Select All')}
            </button>
            {removal.remove ? (
              <button className="secondary" disabled={!toRemove.length || removing} onClick={() => void removeItems(toRemove, 'remove')}>
                {t('Remove from Artifacts')}
                {toRemove.length ? ` (${toRemove.length})` : ''}
              </button>
            ) : null}
            {removal.delete ? (
              <button className="secondary danger" disabled={!chosen.some(canDelete) || !!deletion} onClick={() => void askToDelete(chosen)}>
                {t('Delete from Host…')}
                {chosen.some(canDelete) ? ` (${chosen.filter(canDelete).length})` : ''}
              </button>
            ) : null}
            <span className="spacer" />
            <button
              className="secondary"
              onClick={() => {
                setPicking(false)
                setPicked(new Set())
              }}
            >
              {t('Done')}
            </button>
          </>
        ) : (
          <>
            <button className="secondary" onClick={() => setPicking(true)}>
              {t('Select')}
            </button>
            {removal.remove ? (
              <button className={`secondary${showRemoved ? ' on' : ''}`} aria-pressed={showRemoved} onClick={() => setShowRemoved(on => !on)}>
                {t('Show Removed')}
              </button>
            ) : null}
          </>
        )}
      </div>
    ) : null
  const close = onClose ? (
    <button className="staged-remove" aria-label={t('Close')} title={t('Close')} onClick={onClose}>
      <Icon name="close" />
    </button>
  ) : null
  // Kept while Saved is on, so a failed read never leaves Saved on with no way to turn it off (the phone's `offersSaved || savedOnly`).
  const offersSaved = Array.isArray(saved) || saved === null || ownSaved.length > 0 || onlySaved
  const savedLabel = `${t('Saved')}${ownSaved.length ? ` ${ownSaved.length}` : ''}`
  // The panel's filters on one row under its search (desktop issue 1155): the kind as a menu, Saved and Show missing
  // as toggles, words beside their icons only where the panel is wide enough for them.
  const labelled = (panelWidth ?? 0) >= FILTER_LABELS_FROM
  const panelFilters = (
    <div className="artifact-filter-row">
      <label className="chatlist-search ws-search">
        <Icon name="search" />
        <input value={query} onChange={e => setQuery(e.target.value)} placeholder={t('Search names and chats')} spellCheck={false} />
      </label>
      <Select className={`artifact-kind${filter === 'all' ? '' : ' filtered'}`} value={filter} onChange={picked => setFilter(picked as ArtifactFilter)} aria-label={t('Kind')} title={t('Kind')}>
        {filters.map(f => (
          <option key={f} value={f}>
            {filterTitle(f)}
          </option>
        ))}
      </Select>
      {offersSaved ? (
        <button
          className={`artifact-toggle${onlySaved ? ' on' : ''}${labelled ? ' labelled' : ''}`}
          aria-pressed={onlySaved}
          aria-label={labelled ? undefined : savedLabel}
          title={t('Only what you saved')}
          onClick={() => setOnlySaved(on => !on)}
        >
          <Icon name="star" />
          {labelled ? <span>{savedLabel}</span> : null}
        </button>
      ) : null}
      {!onlySaved ? (
        <button
          className={`artifact-toggle${showMissing ? ' on' : ''}${labelled ? ' labelled' : ''}`}
          aria-pressed={showMissing}
          aria-label={labelled ? undefined : t('Show Missing Files')}
          title={t('Show Missing Files')}
          onClick={toggleShowMissing}
        >
          <Icon name="eye" />
          {labelled ? <span>{t('Show missing')}</span> : null}
        </button>
      ) : null}
    </div>
  )

  return (
    <PictureProfile.Provider value={profile}>
      <aside ref={page ? undefined : panelRef} className={page ? 'artifacts-page' : 'ws-panel artifacts-panel'} aria-label={chats.size ? t('In This Chat') : t('Artifacts')}>
        {/* Under the panel's tabs the tab names it, so its Refresh and Close sit on the tabs' row (desktop issue 1155). */}
        {tabs && !page ? (
          <div className="panel-tab-row">
            {tabs}
            <span className="spacer" />
            {refresh}
            {close}
          </div>
        ) : (
          <>
            {tabs}
            <div className="ws-head">
              <Icon name="paperclip" />
              <span className="ws-title">{chats.size ? t('In This Chat') : t('Artifacts')}</span>
              <span className="spacer" />
              {refresh}
              {close}
            </div>
          </>
        )}
        {note ? (
          <div className="model-note" role="status">
            {note}
            <button className="staged-remove" aria-label={t('Close')} onClick={() => setNote(null)}>
              <Icon name="close" />
            </button>
          </div>
        ) : null}
        {undo ? (
          <div ref={undoRef} className="model-note artifact-removed-note" role="status">
            {undo.how === 'removed'
              ? t('Removed from Artifacts. Nothing on your Hermes host was deleted.')
              : undo.how === 'partly removed'
                ? t('Not everything was taken out, so some may still be listed.')
                : undo.how === 'partly back'
                  ? t('Not everything was put back in Artifacts.')
                  : t('Couldn’t put back in Artifacts')}{' '}
            <HeldButton className="link-button" held={removing} onClick={() => void undoRemoval()}>
              {undo.how === 'removed' || undo.how === 'partly removed' ? t('Undo') : t('Try Again')}
            </HeldButton>
            <button className="staged-remove" aria-label={t('Close')} onClick={() => setUndo(null)}>
              <Icon name="close" />
            </button>
          </div>
        ) : null}
        {shownViewer ?? (
          <>
            {page ? (
              <>
                <label className="chatlist-search ws-search">
                  <Icon name="search" />
                  <input value={query} onChange={e => setQuery(e.target.value)} placeholder={t('Search names and chats')} spellCheck={false} />
                </label>
                <div className="filter-chips artifact-chips" role="group" aria-label={t('Artifacts')}>
                  {filters.map(f => (
                    <button key={f} className={filter === f ? 'on' : ''} aria-pressed={filter === f} onClick={() => setFilter(f)}>
                      {filterTitle(f)}
                    </button>
                  ))}
                  {offersSaved ? (
                    <button className={onlySaved ? 'on' : ''} aria-pressed={onlySaved} onClick={() => setOnlySaved(on => !on)}>
                      {t('Saved')}
                      {ownSaved.length ? ` ${ownSaved.length}` : ''}
                    </button>
                  ) : null}
                  {page && dashboards && dashboards.length > 1 && !onlySaved
                    ? dashboards.map(d => (
                        <button
                          key={d.url}
                          className={`artifact-host-chip${onlyHost === d.url ? ' on' : ''}`}
                          aria-pressed={onlyHost === d.url}
                          onClick={() => setOnlyHost(current => (current === d.url ? null : d.url))}
                        >
                          {d.badge ? <HostBadgeMark badge={d.badge} /> : null}
                          {d.name}
                        </button>
                      ))
                    : null}
                  {!onlySaved ? (
                    <button className={showMissing ? 'on' : ''} aria-pressed={showMissing} onClick={toggleShowMissing}>
                      {t('Show Missing Files')}
                    </button>
                  ) : null}
                </div>
              </>
            ) : (
              panelFilters
            )}
            {removalBar}
            <div ref={listRef} className="ws-tree artifact-list" role="group" aria-label={t('Artifacts')} tabIndex={-1}>{list()}</div>
          </>
        )}
        {rowMenu ? (
          <div ref={rowMenuFit.ref} className="host-menu row-menu" role="menu" style={rowMenuFit.style} onMouseDown={e => e.stopPropagation()}>
            {canRemove(rowMenu.item) ? (
              <button role="menuitem" disabled={removing} onClick={() => void removeItems([rowMenu.item], 'remove')}>
                {t('Remove from Artifacts')}
              </button>
            ) : null}
            {canDelete(rowMenu.item) ? (
              <button role="menuitem" className="danger" onClick={() => void askToDelete([rowMenu.item])}>
                {t('Delete from Host…')}
              </button>
            ) : null}
          </div>
        ) : null}
        {deletion ? (
          <ArtifactDeleteSheet
            deletion={deletion}
            onDelete={() => void deleteChecked()}
            onClose={closeDeletion}
          />
        ) : null}
      </aside>
    </PictureProfile.Provider>
  )
}
