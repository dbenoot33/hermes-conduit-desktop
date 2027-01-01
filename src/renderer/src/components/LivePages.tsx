/**
 * Live Pages (hermes-conduit: Pages), after the phone's V2PagesViews and
 * PageCardBlock: the pages Hermes publishes with `conduit_page_publish` and
 * keeps updating, like Claude's artifacts. The section lists every store's
 * pages (this dashboard's profiles and bots, then every other combined
 * dashboard's), searched by title and description. A page opens over the
 * window, interactive, with its versions (an older one read-only) and Reload,
 * and keeps what the user enters on the host through `window.hermes.storage`.
 * A reply shows one where it writes `::page{id="…"}`.
 */
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { KeptHost } from '@shared/ipc'
import { t } from '@shared/i18n'
import { presentationPrelude, presentsAsSlides } from '@shared/livePresentation'
import { dashboardHttp, gateway, keptGateway } from '../gateway'
import { ask, tell } from '../state/dialogs'
import { hostName } from '../state/hostNames'
import { KEPT_PROFILES_MAX_AGE_MS, profileNames } from '../state/keptHosts'
import { CardChatContext, type CardChat } from '../state/cardActions'
import { drawnCard } from '../state/boards'
import {
  CARD_FRESH_S,
  CARD_STATE_KEY,
  PAGES_CAPABILITY,
  PageData,
  PageStorage,
  matchingRows,
  pageRows,
  pagesPath,
  parseHtml,
  parseKeptCard,
  parseMeta,
  parsePages,
  findPageFile,
  rowKey,
  storeKey,
  titledRows,
  type KeptCard,
  type PageDirective,
  type PageFile,
  type PageHttp,
  type PageMeta,
  type PageRow,
  type PageStore,
  type PageSummary
} from '../state/livePages'
import { STATUS_PATH, askAgainMs, askPluginStatus, pluginStatus, serves } from '../state/plugin'
import { pictureHost } from '../state/gatewayPictures'
import { relativeTime } from '../state/pulseLook'
import { saveHostFile, sayIfFailed } from '../state/saveMedia'
import { dataUrlPath } from '../state/workspace'
import { CardView } from './BoardView'
import { CARD_EXPORT_CAPABILITY } from '../state/cardExport'
import { ExportableCard } from './ExportCard'
import { Icon } from './icons'
import { Markdown } from './Markdown'
import { BytesViewer, FileViewer, type ViewedBytes } from './FileViewer'
import { PageCard, PageFull, type OpenPageFile } from './PagePreview'
import { PageLoading } from './PageLoading'
import { SlidePdfButton } from './SlidePdf'
import { PictureProfile } from './Picture'
import { Select } from './Select'

const code = (error: unknown): number | undefined => {
  const value = (error as { code?: unknown } | null)?.code
  return typeof value === 'number' ? value : undefined
}

/** A store's calls: this dashboard's, or another combined dashboard's through its kept connection. */
const httpFor = (store: Pick<PageStore, 'host'>): PageHttp => dashboardHttp(store.host)

/** The calls that write a store's cards out, once its dashboard's plugin says it can (`card-export`); null until then. */
export function useExportPost(store: PageStore): PageHttp | null {
  const key = storeKey(store)
  const [able, setAble] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    let timer: number | undefined
    const read = (attempt: number) => {
      void httpFor(store)('GET', STATUS_PATH)
        .then(pluginStatus)
        .then(
          status => {
            if (!live) return
            if (serves(status, [CARD_EXPORT_CAPABILITY])) setAble(key)
            else if (status.state !== 'reported') timer = window.setTimeout(() => read(attempt + 1), askAgainMs(attempt))
          },
          e => {
            if (live && code(e) !== 404) timer = window.setTimeout(() => read(attempt + 1), askAgainMs(attempt))
          }
        )
    }
    read(0)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  return able === key ? httpFor(store) : null
}

// --- Whether any dashboard in reach keeps pages -------------------------------------

/**
 * Whether Live Pages has anything to show: this dashboard's plugin reports
 * `pages`, or another combined dashboard's does. The rail's section and a
 * reply's card wait on it; an ask that couldn't tell is asked again.
 */
export function useLivePagesServed(connected: boolean, host: string | undefined, kept: readonly KeptHost[]): { own: boolean | null; far: readonly string[] } {
  return usePluginServed(connected, host, kept, PAGES_CAPABILITY)
}

/** Whether this dashboard's plugin, and each other combined dashboard's, reports `capability` (Live Pages' `pages`, Inbox feeds' `feeds`). */
export function usePluginServed(connected: boolean, host: string | undefined, kept: readonly KeptHost[], capability: string): { own: boolean | null; far: readonly string[] } {
  const [own, setOwn] = useState<{ host: string | undefined; served: boolean } | null>(null)
  const [far, setFar] = useState<Record<string, boolean>>({})
  useEffect(() => {
    if (!connected) return
    let live = true
    let timer: number | undefined
    const read = (attempt: number) => {
      void askPluginStatus(() => gateway.http('GET', STATUS_PATH)).then(status => {
        if (!live) return
        if (status) return setOwn({ host, served: status.state === 'reported' && serves(status, [capability]) })
        timer = window.setTimeout(() => read(attempt + 1), askAgainMs(attempt))
      })
    }
    read(0)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [connected, host, capability])
  const liveUrls = kept
    .filter(h => h.state === 'live')
    .map(h => h.url)
    .join('\n')
  useEffect(() => {
    let live = true
    const urls = liveUrls ? liveUrls.split('\n') : []
    setFar(current => Object.fromEntries(Object.entries(current).filter(([url]) => urls.includes(url))))
    // A live connection can precede a working status route. Only ask
    // unanswered hosts again; a missing route is a definitive answer.
    const timers = new Map<string, number>()
    const read = async (url: string, attempt: number) => {
      const answer = await window.conduit.keptHttp(url, STATUS_PATH).catch(() => null)
      if (!live) return
      const status = answer?.ok ? pluginStatus(answer.result) : null
      if (status?.state === 'reported' || (answer && !answer.ok && answer.code === 404)) {
        const served = status?.state === 'reported' && serves(status, [capability])
        setFar(current => ({ ...current, [url]: served }))
      } else {
        timers.set(url, window.setTimeout(() => void read(url, attempt + 1), askAgainMs(attempt)))
      }
    }
    for (const url of urls) void read(url, 0)
    return () => {
      live = false
      timers.forEach(timer => window.clearTimeout(timer))
    }
  }, [liveUrls, capability])
  const farServed = useMemo(() => Object.keys(far).filter(url => far[url]), [far])
  return { own: own && own.host === host ? own.served : null, far: farServed }
}

/** Another dashboard's profiles, read again after KEPT_PROFILES_MAX_AGE_MS as its artifacts' are. */
const farProfileNames = new Map<string, { names: string[]; at: number }>()
export async function farProfiles(url: string): Promise<string[]> {
  const last = farProfileNames.get(url)
  if (last && Date.now() - last.at <= KEPT_PROFILES_MAX_AGE_MS) return last.names
  const listed = await window.conduit.keptHttp(url, '/api/profiles').catch(() => null)
  const read = listed?.ok ? profileNames(listed.result) : null
  if (read) farProfileNames.set(url, { names: read, at: Date.now() })
  return read ?? last?.names ?? ['default']
}

/** Where the Chats search looks for Live Pages: this dashboard's stores and the combined ones that keep pages. */
export interface PageSearch {
  connected: boolean
  /** This dashboard's stores (`ownStores`). */
  stores: readonly PageStore[]
  /** Whether this dashboard's plugin keeps pages; null until it has answered. */
  served: boolean | null
  /** The other combined dashboards whose plugins keep pages. */
  farHosts: readonly string[]
}

/**
 * The Live Pages whose title matches the Chats search, read once a search
 * starts (and again when the stores change), not at each key. A store that
 * can't be read lists none.
 */
export function useFoundPages(search: PageSearch | undefined, query: string): PageRow[] {
  const searching = !!search?.connected && query.trim().length > 0
  const [rows, setRows] = useState<PageRow[]>([])
  const own = search?.served ? search.stores : NO_STORES
  const ownKey = own.map(store => `${storeKey(store)}\u0000${store.label ?? ''}`).join('\n')
  const farKey = (search?.farHosts ?? []).join('\n')
  useEffect(() => {
    if (!searching) return
    let live = true
    void (async () => {
      const far: PageStore[] = []
      for (const url of farKey ? farKey.split('\n') : []) {
        const name = hostName(url)
        for (const profile of await farProfiles(url)) far.push({ host: url, profile, label: profile === 'default' ? name : `${name} · ${profile}` })
      }
      const read = await Promise.all(
        [...own, ...far].map(async store => {
          try {
            return { store, pages: parsePages(await httpFor(store)('GET', pagesPath(store.profile))) ?? [] }
          } catch {
            return { store, pages: [] }
          }
        })
      )
      if (live) setRows(pageRows(read))
    })()
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searching, ownKey, farKey])
  return useMemo(() => (searching ? titledRows(rows, query) : NO_ROWS), [searching, rows, query])
}

const NO_STORES: readonly PageStore[] = []
const NO_ROWS: PageRow[] = []

/** What a found page's row says under its title: whose it is, when it isn't the profile in use's. */
export const foundPageDetail = (row: PageRow): string => (row.store.label ? `${t('Live Page')} · ${row.store.label}` : t('Live Page'))

// --- A page's address ---------------------------------------------------------------

type PageFound = { url: string; html: string } | { gone: true } | { failed: string }
/** What a page's read found, and the page (`page`) it found it for: a card handed another page never reads this as its own. */
type Loaded = PageFound & { page: string }

/**
 * A version's HTML read from its store and handed to the page scheme with
 * its storage; `reads` counts Reload. Undefined while it's read.
 */
function usePageAddress(store: PageStore, id: string, version: number | null, reads: number, viewerData?: PageData, skip = false): Loaded | undefined {
  const [loaded, setLoaded] = useState<Loaded | undefined>(undefined)
  const page = `${storeKey(store)}\u0000${id}\u0000${version ?? ''}`
  const key = `${page}\u0000${reads}`
  useEffect(() => {
    let live = true
    setLoaded(undefined)
    // A card is read as a card, not as the words it has for an older Conduit.
    if (skip) return
    void (async () => {
      try {
        const html = parseHtml(await httpFor(store)('GET', pagesPath(store.profile, id, 'html', undefined, version)))
        if (!html) throw new Error(t('Update the CollaborativeIA plugin'))
        // A read that Reload or another version overtook takes none of the 40 addresses the main process keeps.
        if (!live) return
        const url = await window.conduit.pageUrl(html, true)
        if (!live) return
        // Like the phone's viewer, full screen, Reload and a version pick read the host's data again.
        if (url) viewerData?.invalidate()
        setLoaded(url ? { page, url, html } : { page, failed: t('This page is too large to show here.') })
      } catch (error) {
        if (!live) return
        const status = code(error)
        setLoaded({ page, ...(status === 404 || status === 410 ? { gone: true as const } : { failed: error instanceof Error ? error.message : String(error) }) })
      }
    })()
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, viewerData, skip])
  return loaded
}

/** Another combined dashboard's file, as bytes: this window's own file routes don't reach that host. */
async function farFile(host: string, profile: string, file: PageFile): Promise<ViewedBytes | null> {
  const outcome = await window.conduit.keptHttp(host, dataUrlPath(file.path, profile), 'GET', undefined, 60_000)
  const answer = (outcome.ok ? outcome.result : null) as { data_url?: unknown; dataUrl?: unknown } | null
  const url = answer?.data_url ?? answer?.dataUrl
  const found = typeof url === 'string' ? /^data:([^;,]*)[^,]*;base64,(.*)$/s.exec(url) : null
  return found ? { name: file.name, mime: found[1]!, base64: found[2]! } : null
}

/**
 * The files a page opens with `window.hermes.openFile`: one at a time, each only once the host says the profile's
 * Artifacts list it, shown over the page as a chat's file card shows one. What stops one is said here too, since
 * the page may say nothing. `covered`: something of this is over the page.
 */
function usePageFiles(store: PageStore): { open: OpenPageFile; covered: boolean; viewer: ReactNode } {
  const { host, profile } = store
  const [file, setFile] = useState<PageFile | null>(null)
  const [told, setTold] = useState(false)
  const [saving, setSaving] = useState(false)
  const busy = useRef(false)
  const gone = useRef<AbortController | null>(null)
  useEffect(() => {
    const leaving = new AbortController()
    gone.current = leaving
    busy.current = false
    setFile(null)
    setTold(false)
    return () => leaving.abort()
  }, [host, profile])
  const open = useCallback<OpenPageFile>(
    async path => {
      const leaving = gone.current?.signal
      if (!leaving || leaving.aborted) return 'unavailable'
      if (busy.current) return 'busy'
      busy.current = true
      const shown = pictureHost()
      const lookup: PageHttp = (method, path) => (host ? keptGateway(host).http(method, path, undefined, 30_000) : gateway.http(method, path, undefined, 30_000))
      const found = await findPageFile(lookup, profile, path)
      // The page has gone, or its dashboard has: nothing opens over what's there now.
      if (leaving.aborted) return 'unavailable'
      if (typeof found !== 'string' && (host !== null || pictureHost() === shown)) {
        setFile(found)
        return null
      }
      const refusal = typeof found === 'string' ? found : 'unavailable'
      setTold(true)
      void tell(refusal === 'gone' ? t('This file is no longer on your Hermes host.') : t("Couldn't open this file."), { signal: leaving }).then(() => {
        if (leaving.aborted) return
        busy.current = false
        setTold(false)
      })
      return refusal
    },
    [host, profile]
  )
  const close = useCallback(() => {
    busy.current = false
    setFile(null)
  }, [])
  const read = useCallback(async () => (host && file ? farFile(host, profile, file) : null), [host, profile, file])
  const download = async (path: string) => {
    setSaving(true)
    try {
      sayIfFailed(await saveHostFile(path, profile))
    } finally {
      setSaving(false)
    }
  }
  const viewer = !file ? null : host ? (
    <BytesViewer key={file.path} read={read} name={file.name} downloads onClose={close} />
  ) : (
    <FileViewer file={{ path: file.path, profile, saving, onDownload: () => void download(file.path) }} name={file.name} onClose={close} />
  )
  return { open, covered: file !== null || told, viewer }
}

/** One storage per page shown, kept while its view lives, so a redraw doesn't hand the frame a new one. */
function usePageStorage(data: PageData, readOnly: boolean): PageStorage {
  return useMemo(() => new PageStorage(data, readOnly), [data, readOnly])
}

/** A page's data for the views of one card or one opened row: they share it, so each shows what the other saved. */
function usePageData(store: PageStore, id: string): PageData {
  const key = `${storeKey(store)}\u0000${id}`
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => new PageData(id, store.profile, httpFor(store)), [key])
}

// --- A page that is a card ------------------------------------------------------------

type CardRead = { page: string; kept?: KeptCard; gone?: boolean; failed?: string }

/**
 * A card page's version, read as `active`. The current one's live values are asked again as it opens, when they're
 * older than CARD_FRESH_S, and every CARD_FRESH_S while it's up; `refresh` asks at once. A read that fails keeps what
 * shows.
 */
function useKeptCard(store: PageStore, id: string, version: number | null, reads: number, data: PageData, active: boolean) {
  const page = `${storeKey(store)}\u0000${id}\u0000${version ?? ''}`
  const [read, setRead] = useState<CardRead | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const ask = useRef<(maxAge: number) => void>(() => undefined)
  useEffect(() => {
    if (!active) return
    let live = true
    let asking = false
    const http = httpFor(store)
    // Opened or reloaded, what another device set in it shows.
    data.invalidate()
    const take = (response: unknown) => {
      const kept = parseKeptCard(response)
      if (!kept) throw new Error(t('Update the CollaborativeIA plugin'))
      // The same card stays the same object, so its code isn't started again.
      if (live) setRead(last => ({ page, kept: last?.page === page && last.kept && JSON.stringify(last.kept.card) === JSON.stringify(kept.card) ? { ...kept, card: last.kept.card } : kept }))
      return kept
    }
    const failed = (error: unknown) => {
      if (!live) return
      const status = code(error)
      setRead(last => ({
        page,
        ...(status === 404 || status === 410 ? { gone: true } : { kept: last?.page === page ? last.kept : undefined, failed: error instanceof Error ? error.message : String(error) })
      }))
    }
    ask.current = maxAge => {
      if (asking || version !== null) return
      asking = true
      setBusy(true)
      void http('POST', pagesPath(store.profile, id, 'refresh'), { max_age: maxAge })
        .then(take)
        .catch(failed)
        .finally(() => {
          asking = false
          if (live) setBusy(false)
        })
    }
    void http('GET', pagesPath(store.profile, id, 'card', undefined, version))
      .then(take)
      .then(kept => live && kept.filled.length > 0 && ask.current(CARD_FRESH_S))
      .catch(failed)
    const timer = window.setInterval(() => !document.hidden && ask.current(CARD_FRESH_S), CARD_FRESH_S * 1000)
    return () => {
      live = false
      ask.current = () => undefined
      setBusy(false)
      window.clearInterval(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, reads, active])
  return { read: read?.page === page ? read : undefined, busy, refresh: () => ask.current(0) }
}

/** The kept card itself: what the user sets in it is its page's, and one shown `readOnly` keeps nothing. `failed`: its values couldn't be asked again. */
function KeptCardView({ kept, failed, store, data, readOnly }: { kept: KeptCard; failed: boolean; store: PageStore; data: PageData; readOnly: boolean }) {
  const place = useMemo<CardChat>(() => {
    const chat = `page\u0000${storeKey(store)}\u0000${data.pageId}\u0000${readOnly ? kept.version : ''}`
    return {
      chat,
      host: store.host ?? '',
      profile: store.profile,
      sessionIds: [],
      canSend: false,
      taps: false,
      drops: false,
      states: true,
      written: null,
      page: {
        read: async () => (await data.read())[CARD_STATE_KEY],
        save: async state => {
          if (!readOnly) await data.change(CARD_STATE_KEY, { value: state })
          return true
        }
      },
      send: async () => false,
      latest: () => null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storeKey(store), data, readOnly, readOnly && kept.version])
  const post = useExportPost(store)
  return (
    <PictureProfile.Provider value={store.profile}>
      <CardChatContext.Provider value={place}>
        {drawnCard(kept.card) ? (
          <ExportableCard card={kept.card} profile={store.profile} post={post}>
            <CardView card={kept.card} titled={false} growing filled={kept.filled} />
          </ExportableCard>
        ) : (
          <Markdown text={kept.markdown} />
        )}
      </CardChatContext.Provider>
      {kept.problems.length || (failed && kept.filled.length) ? <div className="meta">{t('Some values couldn’t be updated, so they show as they last were.')}</div> : null}
    </PictureProfile.Provider>
  )
}

/** What shows in place of a card page that has no card to draw. */
function KeptCardMissing({ read, onRetry }: { read: CardRead | undefined; onRetry: () => void }) {
  if (!read) return <div className="meta">{t('Loading…')}</div>
  if (read.gone) return <div className="empty">{t('Page no longer on the host')}</div>
  return (
    <div className="empty">
      <p>{read.failed}</p>
      <button className="secondary" onClick={onRetry}>
        {t('Try Again')}
      </button>
    </div>
  )
}

// --- A page over the window ---------------------------------------------------------

const versionTitle = (version: PageMeta['versions'][number], current: number): string => {
  const parts = [t('Version {number}', { number: version.number })]
  if (version.number === current) parts.push(t('Current'))
  if (version.createdAt) parts.push(new Date(version.createdAt * 1000).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }))
  return parts.join(' · ')
}

/**
 * A Live Page over the whole window: interactive, with its storage, its
 * versions (an older one opens read-only) and Reload. `first`: the version a
 * reply named. `onAll`: All Live Pages, from a reply's card.
 */
export function LivePageFull({
  store,
  id,
  title,
  first = null,
  card = false,
  data: given,
  again = 0,
  onClose,
  onAll
}: {
  store: PageStore
  id: string
  title: string
  first?: number | null
  /** Known to be a card already, from the list; otherwise the page's own read says. */
  card?: boolean
  /** A reply's card's data, so the card shows what the page saves here. */
  data?: PageData
  /** A changed count reads the page and its card again (a newer card version written while this is open). */
  again?: number
  onClose: () => void
  onAll?: () => void
}) {
  const own = usePageData(store, id)
  const data = given ?? own
  const [version, setVersion] = useState<number | null>(first)
  // The version a reply named is shown as it was, read-only even when it's the current one, as the reply's
  // card shows it (the phone's rule); picking a version in the menu ends that.
  const [named, setNamed] = useState(first !== null)
  const [reads, setReads] = useState(0)
  const readCount = reads + again
  const [meta, setMeta] = useState<PageMeta | null>(null)
  const [metaFailed, setMetaFailed] = useState(false)
  const isCard = meta?.card ?? card
  const kept = useKeptCard(store, id, version, readCount, data, isCard)
  const loaded = usePageAddress(store, id, version, readCount, data, isCard)
  useEffect(() => {
    let live = true
    setMetaFailed(false)
    void httpFor(store)('GET', pagesPath(store.profile, id))
      .then(response => {
        if (!live) return
        const read = parseMeta(response)
        setMeta(read)
        setMetaFailed(!read)
      })
      .catch(() => live && setMetaFailed(true))
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storeKey(store), id, readCount])
  // The version a reply named only reads its data, whatever the versions read says, until one is picked in the
  // menu. A version picked there is read-only when it's older than the current one.
  const older = named || (version !== null && (meta ? version < meta.current : !metaFailed))
  const storage = usePageStorage(data, older)
  const files = usePageFiles(store)
  const versions = meta?.versions ?? []
  const shown = version ?? meta?.current ?? null
  const url = loaded && 'url' in loaded ? loaded.url : undefined
  const deckRead = loaded && 'html' in loaded && presentsAsSlides(loaded.html) ? loaded : null
  const deck = deckRead ? deckRead.html : null
  const [presenting, setPresenting] = useState<string | null>(null)
  const [exportCovered, setExportCovered] = useState(false)
  // The read whose Present slides attempt failed, by identity: a re-read (version pick, Reload) drops the note.
  const [presentFailedOn, setPresentFailedOn] = useState<Loaded | null>(null)
  const presentRun = useRef(0)
  const presentButton = useRef<HTMLButtonElement>(null)
  const wasPresenting = useRef(false)
  // Done and Escape return to a newly mounted reader. Leave its initial open alone.
  useLayoutEffect(() => {
    if (wasPresenting.current && !presenting) presentButton.current?.focus({ preventScroll: true })
    wasPresenting.current = !!presenting
  }, [presenting])
  const presentFailed = presentFailedOn !== null && presentFailedOn === loaded
  const present = useCallback(async (html: string, read: Loaded) => {
    // The version shown, frozen as Present slides is pressed, without the page's storage (the phone's rule).
    const prelude = presentationPrelude({ previous: t('Previous slide'), next: t('Next slide'), count: t('Slide'), navigation: t('Slide navigation') })
    const run = ++presentRun.current
    setPresentFailedOn(null)
    try {
      const address = await window.conduit.pageUrl(html + prelude, false)
      // Only the newest press answers: an earlier attempt that fails late never notes over a later one.
      if (run !== presentRun.current) return
      if (address) setPresenting(address)
      else setPresentFailedOn(read)
    } catch {
      // A deck near the size cap can make the main process refuse: say so instead of doing nothing.
      if (run === presentRun.current) setPresentFailedOn(read)
    }
  }, [])
  const shownCard = kept.read?.kept
  if (presenting) return <PageFull key={presenting} presenting url={presenting} name={meta?.title ?? title} onClose={() => setPresenting(null)} />
  return (
    <PageFull
      live
      url={isCard ? undefined : url}
      name={meta?.title ?? title}
      onClose={onClose}
      storage={storage}
      onOpenFile={files.open}
      covered={files.covered || exportCovered}
      note={
        isCard ? (
          <>
            {older && shown !== null ? <div className="meta live-page-older">{t('Version {number}, read-only', { number: shown })}</div> : null}
            <div className="live-card-page">
              {shownCard ? <KeptCardView kept={shownCard} failed={kept.read?.failed !== undefined} store={store} data={data} readOnly={older} /> : <KeptCardMissing read={kept.read} onRetry={() => setReads(count => count + 1)} />}
              {shownCard && shownCard.filled.length > 0 && shownCard.refreshedAt ? (
                <div className="meta">{t('Updated {time}', { time: relativeTime(new Date(shownCard.refreshedAt * 1000)) })}</div>
              ) : null}
            </div>
          </>
        ) : presentFailed ? (
          <div className="empty">{t('This page is too large to show here.')}</div>
        ) : loaded && 'gone' in loaded ? (
          <div className="empty">{t('Page no longer on the host')}</div>
        ) : loaded && 'failed' in loaded ? (
          <div className="empty">
            <p>{loaded.failed}</p>
            <button className="secondary" onClick={() => setReads(count => count + 1)}>
              {t('Try Again')}
            </button>
          </div>
        ) : older && shown !== null ? (
          <div className="meta live-page-older">{t('Version {number}, read-only', { number: shown })}</div>
        ) : null
      }
    >
      {onAll ? (
        <button className="secondary" onClick={onAll}>
          {t('All Live Pages')}
        </button>
      ) : null}
      {versions.length > 1 && shown !== null ? (
        <Select
          aria-label={t('Version')}
          value={String(shown)}
          onChange={picked => {
            setNamed(false)
            setVersion(Number(picked) === meta!.current ? null : Number(picked))
          }}
        >
          {versions.map(entry => (
            <option key={entry.number} value={String(entry.number)}>
              {versionTitle(entry, meta!.current)}
            </option>
          ))}
        </Select>
      ) : null}
      {deck && deckRead ? <SlidePdfButton key={deckRead.url} html={deck} onCovered={setExportCovered} /> : null}
      {deck && deckRead ? (
        <button ref={presentButton} className="secondary" onClick={() => void present(deck, deckRead)}>
          {t('Present slides')}
        </button>
      ) : null}
      {isCard && shownCard && shownCard.filled.length > 0 && version === null ? (
        <button className="secondary" disabled={kept.busy} onClick={kept.refresh}>
          {t('Refresh')}
        </button>
      ) : (
        <button className="secondary" onClick={() => setReads(count => count + 1)}>
          {t('Reload')}
        </button>
      )}
      {files.viewer}
    </PageFull>
  )
}

// --- A reply's card -----------------------------------------------------------------

/** What the window gives a reply's cards: whether this dashboard keeps pages, and the way to the Live Pages section. */
export interface LivePagesHere {
  /** Null until the plugin has answered. */
  served: boolean | null
  onAll?: () => void
}

/** Where no window says (a chat's own window): the card asks the host itself, and has no list to go to. */
export const LivePagesContext = createContext<LivePagesHere>({ served: null })

/** Where a Live Page can't be drawn: the host no longer has it, or keeps none. */
function LivePageUnavailable({ reason }: { reason: 'gone' | 'unserved' }) {
  return (
    <div className="page-preview live-page-unavailable">
      <div className="page-preview-head">
        <span className="page-preview-name">{t('Live Page')}</span>
      </div>
      <div className="meta">{reason === 'gone' ? t('Page no longer on the host') : t('Live Pages need a newer CollaborativeIA plugin on your Hermes host.')}</div>
    </div>
  )
}

/** A page the card couldn't read and has no frame left to keep: what failed, and Try Again. */
function LivePageFailed({ name, message, onRetry }: { name: string; message: string; onRetry: () => void }) {
  return (
    <div className="page-preview live-page-unavailable">
      <div className="page-preview-head">
        <span className="page-preview-name">{name}</span>
      </div>
      <div className="meta">
        <p>{message}</p>
        <button className="secondary" onClick={onRetry}>
          {t('Try Again')}
        </button>
      </div>
    </div>
  )
}

/**
 * A Live Page in a reply (`::page{id="…"}`), drawn as a `::preview` page is:
 * read from the chat's own profile and given its storage. A reply that names a
 * version shows that one as it was: its page reads its data but can't change it.
 */
export function LivePageCard({ page }: { page: PageDirective }) {
  const here = useContext(LivePagesContext)
  const profile = useContext(PictureProfile)
  const store = useMemo<PageStore>(() => ({ host: null, profile: profile ?? 'default' }), [profile])
  // Read again each time its full screen view closes: the main process keeps only the newest 40 addresses, so
  // the one this card had may be gone by then, and the page may have been published again meanwhile.
  const [reads, setReads] = useState(0)
  // Its full screen view shares the data: back from there, the card's frame loads again and reads the host's data
  // again, as its own Reload does, so a value saved elsewhere meanwhile is shown.
  const data = usePageData(store, page.id)
  // Whether the page is a card, once its read says; until then its frame waits, so a card's words for an older
  // Conduit never show first.
  const [isCard, setIsCard] = useState<boolean | null>(null)
  const loaded = usePageAddress(store, page.id, page.version, reads, data, isCard === true)
  const pageKey = `${storeKey(store)}\u0000${page.id}\u0000${page.version ?? ''}`
  const mine = loaded && loaded.page === pageKey ? loaded : undefined
  // The frame the card drew last for this page, kept for a read again that failed (the host didn't answer for a
  // moment) and cleared when another page or store arrives.
  const lastUrl = useRef<{ page: string; url: string } | null>(null)
  // An address the main process no longer serves: it keeps the newest 40, so a long session can drop this one, and
  // the card says what failed rather than draw its Not found frame with no reason and no Try Again.
  const [unserved, setUnserved] = useState<string | null>(null)
  const kept = lastUrl.current?.page === pageKey && lastUrl.current.url !== unserved ? lastUrl.current.url : undefined
  const storage = usePageStorage(data, page.version !== null)
  const files = usePageFiles(store)
  const [title, setTitle] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  // Full screen asks for the values meanwhile, so they aren't asked for twice.
  const cardRead = useKeptCard(store, page.id, page.version, reads, data, isCard === true && !open).read
  useEffect(() => {
    let live = true
    setIsCard(null)
    void httpFor(store)('GET', pagesPath(store.profile, page.id))
      .then(response => {
        if (!live) return
        const meta = parseMeta(response)
        setTitle(meta?.title ?? null)
        setIsCard(meta?.card ?? false)
      })
      .catch(() => live && setIsCard(false))
    return () => {
      live = false
    }
  }, [store, page.id])
  useEffect(() => {
    if (!mine) return
    if ('url' in mine) {
      lastUrl.current = { page: pageKey, url: mine.url }
      if (unserved) setUnserved(null)
      return
    }
    if (!('failed' in mine) || !kept) return
    let live = true
    void window.conduit
      .pageServed(kept)
      .catch(() => true)
      .then(served => live && !served && setUnserved(kept))
    return () => {
      live = false
    }
  }, [mine, kept, pageKey, unserved])
  if (here.served === false) return <LivePageUnavailable reason="unserved" />
  if (mine && 'gone' in mine) return <LivePageUnavailable reason="gone" />
  const name = title ?? t('Live Page')
  const full = (close: () => void) => (
    <LivePageFull
      store={store}
      id={page.id}
      title={name}
      first={page.version}
      card={isCard === true}
      data={data}
      onClose={() => {
        setReads(count => count + 1)
        close()
      }}
      onAll={
        here.onAll
          ? () => {
              close()
              here.onAll!()
            }
          : undefined
      }
    />
  )
  if (isCard) {
    return (
      <div className="page-preview live-card">
        <div className="page-preview-head">
          <span className="page-preview-name">{name}</span>
          <button className="link" onClick={() => setOpen(true)}>
            {t('Open full screen')}
          </button>
        </div>
        {/* Full screen has the card meanwhile, so its code doesn't run twice. */}
        {open ? null : (
          <div className="live-card-page">
            {cardRead?.kept ? <KeptCardView kept={cardRead.kept} failed={cardRead.failed !== undefined} store={store} data={data} readOnly={page.version !== null} /> : <KeptCardMissing read={cardRead} onRetry={() => setReads(count => count + 1)} />}
          </div>
        )}
        {open ? full(() => setOpen(false)) : null}
      </div>
    )
  }
  const failed = mine && 'failed' in mine ? mine.failed : null
  if (failed && !kept) return <LivePageFailed name={name} message={failed} onRetry={() => setReads(count => count + 1)} />
  const url = isCard === null ? undefined : mine && 'url' in mine ? mine.url : failed ? kept : undefined
  return (
    <>
      <PageCard
        url={url}
        name={name}
        title={name}
        storage={storage}
        onOpenFile={files.open}
        full={full}
      />
      {files.viewer}
    </>
  )
}

// --- The section --------------------------------------------------------------------

type Read = { pages: PageSummary[] } | { error: string } | { unserved: true }

const detail = (row: PageRow, now: Date): string => {
  const parts: string[] = []
  if (row.store.label) parts.push(row.store.label)
  if (row.page.updatedAt) parts.push(relativeTime(new Date(row.page.updatedAt * 1000), now))
  parts.push(row.page.versionCount === 1 ? t('1 version') : t('{count} versions', { count: row.page.versionCount }))
  return parts.join(' · ')
}

// Only use the ID for cover art. Opening a page is still the only way
// the library requests its HTML or starts an interactive frame.
function PageCover({ id }: { id: string }) {
  let seed = 0
  for (const letter of id) seed = (seed * 31 + letter.charCodeAt(0)) >>> 0
  return <span aria-hidden="true" className={'page-cover tone-' + (seed % 5)}>
    <svg viewBox="0 0 320 104" preserveAspectRatio="xMidYMid slice">
      {seed % 3 === 0 ? (
        <g fill="currentColor">
          {[0, 1, 2, 3, 4].map(i => (
            <circle key={i} cx={100 + i * 41} cy="52" r="70" opacity=".21" />
          ))}
          <circle cx="100" cy="52" r="28" fill="white" opacity=".8" />
        </g>
      ) : seed % 3 === 1 ? (
        <g stroke="currentColor" fill="none" opacity=".65">
          {Array.from({ length: 14 }, (_, i) => (
            <path key={i} transform={`translate(0 ${i * 6})`} d="M-5 15Q68 -42 154 9T330 -4" />
          ))}
        </g>
      ) : (
        <>
          <circle cx={65 + (seed % 185)} cy="44" r="24" fill="white" opacity=".78" />
          <path d="M0 78Q52 24 138 65T320 27V104H0Z" fill="currentColor" opacity=".24" />
          <path d="M0 54Q92 115 192 65T320 74V104H0Z" fill="currentColor" opacity=".42" />
          <path d="M0 102Q74 53 171 83T320 67V104H0Z" fill="currentColor" opacity=".67" />
        </>
      )}
    </svg>
    <Icon name="file" />
  </span>
}

const layoutKey = 'conduit.livePages.list'

/**
 * The Live Pages section: every store's pages, the one changed last first,
 * each row naming whose it is when it isn't the profile in use's. A store that
 * can't be read keeps the rows it showed; the list fails only when none answered.
 */
export function LivePages({
  connected,
  stores,
  served,
  farHosts,
  onCreatePresentation,
  children
}: {
  connected: boolean
  /** This dashboard's stores (`ownStores`). */
  stores: readonly PageStore[]
  /** Whether this dashboard's plugin keeps pages; null until it has answered. */
  served: boolean | null
  /** The other combined dashboards whose plugins keep pages. */
  farHosts: readonly string[]
  /** Create presentation: a new chat with the deck request in its composer, unsent (the phone's Live Pages button). */
  onCreatePresentation?: () => void
  children?: ReactNode
}) {
  const [compact, setCompact] = useState(() => {
    try { return localStorage.getItem(layoutKey) === '1' } catch { return false }
  })
  function layout(list: boolean) {
    setCompact(list)
    try { localStorage.setItem(layoutKey, list ? '1' : '0') } catch { /* In-memory only. */ }
  }
  const [reads, setReads] = useState<Record<string, Read>>({})
  const [farStores, setFarStores] = useState<PageStore[]>([])
  const [loading, setLoading] = useState(false)
  const [reload, setReload] = useState(0)
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState<PageRow | null>(null)
  const [now, setNow] = useState(() => new Date())
  const run = useRef(0)
  const ownKey = served ? stores.map(store => `${storeKey(store)}\u0000${store.label ?? ''}`).join('\n') : ''
  const farKey = farHosts.join('\n')

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 60_000)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    if (!connected) return
    const mine = ++run.current
    const own = served ? [...stores] : []
    setLoading(true)
    void (async () => {
      const far: PageStore[] = []
      for (const url of farHosts) {
        const name = hostName(url)
        for (const profile of await farProfiles(url)) far.push({ host: url, profile, label: profile === 'default' ? name : `${name} · ${profile}` })
      }
      if (mine !== run.current) return
      setFarStores(far)
      const all = [...own, ...far]
      const answers = await Promise.all(
        all.map(async (store): Promise<[string, Read]> => {
          try {
            const pages = parsePages(await httpFor(store)('GET', pagesPath(store.profile)))
            return [storeKey(store), pages ? { pages } : { error: t('Update the CollaborativeIA plugin') }]
          } catch (error) {
            return [storeKey(store), code(error) === 404 ? { unserved: true } : { error: error instanceof Error ? error.message : String(error) }]
          }
        })
      )
      if (mine !== run.current) return
      setReads(current => {
        const next: Record<string, Read> = {}
        for (const [key, read] of answers) {
          const last = current[key]
          // A store that couldn't be read keeps the rows it showed.
          next[key] = 'error' in read && last && 'pages' in last ? last : read
        }
        return next
      })
      setLoading(false)
    })()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connected, ownKey, farKey, reload])

  const allStores = useMemo(() => [...(served ? stores : []), ...farStores], [served, stores, farStores])
  const rows = useMemo(
    () =>
      pageRows(
        allStores.flatMap(store => {
          const read = reads[storeKey(store)]
          return read && 'pages' in read ? [{ store, pages: read.pages }] : []
        })
      ),
    [allStores, reads]
  )
  const shown = useMemo(() => matchingRows(rows, query), [rows, query])
  const answered = allStores.filter(store => reads[storeKey(store)]).length
  const failure = allStores.map(store => reads[storeKey(store)]).find((read): read is { error: string } => !!read && 'error' in read)
  const anyRead = allStores.some(store => {
    const read = reads[storeKey(store)]
    return read && 'pages' in read
  })

  const remove = useCallback(async (row: PageRow) => {
    if (!(await ask(`${t('Delete this page?')}\n\n${t('Hermes removes the page, every version of it and what it saved.')}`, { confirm: t('Delete'), destructive: true }))) return
    const key = storeKey(row.store)
    const without = (current: Record<string, Read>): Record<string, Read> => {
      const read = current[key]
      return read && 'pages' in read ? { ...current, [key]: { pages: read.pages.filter(page => page.id !== row.page.id) } } : current
    }
    // Off the list at once; back if the host keeps it.
    setReads(without)
    try {
      await httpFor(row.store)('DELETE', pagesPath(row.store.profile, row.page.id))
    } catch (error) {
      if (code(error) === 404) return
      setReads(current => {
        const read = current[key]
        if (!read || !('pages' in read) || read.pages.some(page => page.id === row.page.id)) return current
        return { ...current, [key]: { pages: [...read.pages, row.page].sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id)) } }
      })
      void tell(t('Couldn’t delete the page. Try again.'))
    }
  }, [])

  const nothingServes = served === false && farHosts.length === 0
  return (
    <main aria-label={t('Live Pages')} className="needs live-pages-section">
      <div className="needs-inner">
        <div className="pulse-head">
          <h1>{t('Live Pages')}</h1>
          <span className="spacer" />
          {onCreatePresentation && served ? (
            <button className="secondary" onClick={onCreatePresentation}>
              {t('Create presentation')}
            </button>
          ) : null}
          <button className="round" aria-label={t('Refresh')} title={t('Refresh')} disabled={!connected || loading} onClick={() => setReload(count => count + 1)}>
            <Icon name="refresh" />
          </button>
        </div>
        {children}
        {rows.length > 0 || query ? (
          <div className="page-library-tools">
            <label className="chatlist-search live-pages-search">
              <Icon name="search" />
              <input type="search" value={query} placeholder={t('Search Live Pages')} aria-label={t('Search Live Pages')} onChange={event => setQuery(event.target.value)} />
            </label>
            <div className="page-layout">
              <button type="button" className="page-view" aria-label={t('Gallery view')} title={t('Gallery view')}
                aria-pressed={!compact} onClick={() => layout(false)}><Icon name="grid" /></button>
              <button type="button" className="page-view" aria-label={t('List view')} title={t('List view')}
                aria-pressed={compact} onClick={() => layout(true)}>
                <svg aria-hidden="true" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
                  <path d="M5 6h14M5 12h14M5 18h14" />
                </svg>
              </button>
            </div>
          </div>
        ) : null}
        {!connected && rows.length === 0 ? (
          <div className="empty">{t('Connect to Hermes to see your Live Pages.')}</div>
        ) : nothingServes ? (
          <div className="empty">
            <p>{t('Update the CollaborativeIA plugin')}</p>
            <p className="meta">{t('Live Pages need a newer CollaborativeIA plugin on your Hermes host.')}</p>
          </div>
        ) : rows.length === 0 && failure && !anyRead ? (
          <div className="empty">
            <p>{t('Live Pages couldn’t load')}</p>
            <p className="meta">{failure.error}</p>
            <button className="secondary" disabled={loading} onClick={() => setReload(count => count + 1)}>
              {t('Try Again')}
            </button>
          </div>
        ) : rows.length === 0 && (served === null || loading || answered < allStores.length) ? (
          <PageLoading />
        ) : shown.length === 0 && query.trim() ? (
          <div className="empty">
            <p>{t('No Results')}</p>
            <p className="meta">{t('Nothing here matches.')}</p>
          </div>
        ) : rows.length === 0 ? (
          <div className="empty">
            <p>{t('No Live Pages Yet')}</p>
            <p className="meta">{t('Ask Hermes for a tracker, a checklist or a calculator and it can publish one here.')}</p>
          </div>
        ) : (
          <ul className="live-pages-list" data-layout={compact ? 'list' : 'gallery'} role="list">
            {shown.map(row => (
              <li key={row.key} className="live-page-row">
                <button className="page-entry" onClick={() => setOpen(row)}>
                  <PageCover id={row.page.id} />
                  <span className="page-summary">
                    <span className="live-page-title" dir="auto">{row.page.title}</span>
                    {row.page.description && <span className="page-description" dir="auto">{row.page.description}</span>}
                    <span className="live-page-detail">{detail(row, now)}</span>
                  </span>
                </button>
                <button className="page-remove" aria-label={t('Delete {title}', { title: row.page.title })} title={t('Delete')} onClick={() => void remove(row)}>
                  <Icon name="trash" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {open ? <LivePageFull key={rowKey(open.store, open.page.id)} store={open.store} id={open.page.id} title={open.page.title} card={open.page.card} onClose={() => setOpen(null)} /> : null}
    </main>
  )
}