import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { t } from '@shared/i18n'
import { gateway } from '../gateway'
import { parsePreview, readTextPath } from '../state/workspace'
import { PictureProfile } from './Picture'
import { inSelectMenu } from './Select'
import { OverWindow } from './OverWindow'
import { openPageInBrowser } from '../state/saveMedia'
import { isPagePath } from '@shared/viewFileRules'
import { pictureHost, refused } from '../state/gatewayPictures'
import { notePage, pageCacheKey, prunePages, rememberedPage, type PageCache } from '../state/pagePreviewCache'
import { usePageTheme } from '../state/pageTheme'
import { themedPageUrl } from '@shared/pageTheme'
import type { OpenRefusal, PageStorage } from '../state/livePages'

/** Opens a file for a Live Page that asked; null once it's open, else why not. */
export type OpenPageFile = (path: unknown) => Promise<OpenRefusal | null>

const PLACEHOLDER = 280
const MIN_HEIGHT = 60
const MAX_HEIGHT = 900

// Pages already read, per dashboard and profile: a chat scrolled back draws them again at once.
const kept: PageCache = new Map()
/** Reads in flight, so blocks of the same page drawn together share one. */
const reading = new Map<string, Promise<string | null>>()
let keptHost: string | null = null

/** Artifacts Refresh forgets every page in this window so an edited HTML file is read again. */
export function forgetPageCache(): void {
  kept.clear()
  reading.clear()
  keptHost = null
  window.dispatchEvent(new Event(PAGE_CACHE_REFRESHED))
}

/** Fired by Artifacts Refresh: every drawn page asks its address again, so an edited file isn't the old frame. */
export const PAGE_CACHE_REFRESHED = 'conduit:page-cache-refreshed'

/** Counts Artifacts Refresh while this component is mounted. */
function usePageCacheRefresh(): number {
  const [refreshed, setRefreshed] = useState(0)
  useEffect(() => {
    const again = () => setRefreshed(current => current + 1)
    window.addEventListener(PAGE_CACHE_REFRESHED, again)
    return () => window.removeEventListener(PAGE_CACHE_REFRESHED, again)
  }, [])
  return refreshed
}

/** A page's address on the page scheme, read from this host once; null when it can't be shown. */
export async function pageAddress(path: string, profile?: string): Promise<string | null> {
  const host = pictureHost()
  // Every window follows its own host (the main window, Quick Ask, a docked room): another
  // dashboard's copies go as this one's first page is asked for.
  if (host !== keptHost) {
    keptHost = host
    prunePages(kept, host)
    reading.clear()
  }
  const key = pageCacheKey(path, profile, host)
  const known = rememberedPage(kept, path, profile, host)
  if (known === null) return null
  // The main process keeps the newest 40 pages: one it forgot is read again rather than drawn as "Not found".
  if (known !== undefined) {
    if (await window.conduit.pageServed(known).catch(() => true)) return known
    if (kept.get(key)?.url === known) kept.delete(key)
  }
  let read = reading.get(key)
  if (!read) {
    read = readPage(path, profile).then(({ url, refused: wasRefused }) => {
      // An answer that lands after a host switch belongs to the old dashboard.
      if (reading.get(key) === read) notePage(kept, path, profile, host, url, wasRefused)
      return url
    })
    reading.set(key, read)
    void read.finally(() => {
      if (reading.get(key) === read) reading.delete(key)
    })
  }
  return read
}

async function readPage(path: string, profile?: string): Promise<{ url: string | null; refused: boolean }> {
  let preview
  try {
    preview = parsePreview(await gateway.http('GET', readTextPath(path, profile), undefined, 30_000))
  } catch (error) {
    // Gone or not allowed is Hermes' answer; a timeout or a dropped connection may read next time.
    return { url: null, refused: refused(error) }
  }
  if (preview.binary || preview.truncated) return { url: null, refused: true }
  const url = await window.conduit.pageUrl(preview.text).catch(() => undefined)
  // Too big to serve is the page's own; a failed call to the main process may work next time.
  return url === undefined ? { url: null, refused: false } : { url, refused: url === null }
}

/**
 * A page in a sandboxed frame: its own scripts run, it keeps nothing and reaches nothing but its height and,
 * for a view Escape closes, that Escape was pressed in it (the keys are the frame's once the page is clicked).
 * It's told Conduit's look, light or dark and its colors, as the phone tells it; `inline` (a page in a message)
 * draws on the message, with no background of its own unless the page sets one. A theme or accent change
 * draws it again, except when presenting (which would lose the current slide): that frame keeps
 * the look it opened with, for as long as it's mounted. It's read as given at the mount, so a view that starts
 * presenting mounts a frame of its own (a new key) rather than turning it on. `storage`: a Live Page's own data (LivePages), asked for by the `window.hermes.storage` its
 * address was given; each call is answered to this frame alone. `onOpenFile`: its `window.hermes.openFile`, asked
 * only while the browser says the user has just clicked or pressed a key in this frame. `light`: the look the
 * caller shows it in (a review option preview picked light or dark), or the app's own when left out.
 */
export function PageFrame({
  url,
  title,
  height,
  inline = false,
  light,
  onHeight,
  onEscape,
  storage,
  onOpenFile,
  presenting = false
}: {
  url: string
  title: string
  height?: number
  inline?: boolean
  light?: boolean
  onHeight?: (height: number) => void
  onEscape?: () => void
  storage?: PageStorage
  onOpenFile?: OpenPageFile
  presenting?: boolean
}) {
  const frame = useRef<HTMLIFrameElement>(null)
  const appTheme = usePageTheme()
  const theme = light === undefined || !appTheme ? appTheme : { ...appTheme, light }
  // Updating the framed address reloads its script; an active deck must keep its slide.
  const [initialTheme] = useState(theme)
  // Only an explicit Present slides hands the keyboard to the sandbox. A later load or
  // appearance change must not take it back from Done.
  useLayoutEffect(() => {
    if (presenting) frame.current?.focus({ preventScroll: true })
  }, [presenting])
  useEffect(() => {
    if (!onHeight && !onEscape && !storage) return
    const listen = (event: MessageEvent) => {
      const from = frame.current?.contentWindow
      if (!from || event.source !== from) return
      const data = event.data as { conduitPageHeight?: unknown; conduitPageEscape?: unknown; conduitPageStorage?: unknown } | null
      const reported = data?.conduitPageHeight
      if (typeof reported === 'number' && Number.isFinite(reported)) onHeight?.(reported)
      if (data?.conduitPageEscape === true) onEscape?.()
      const call = data?.conduitPageStorage as { id?: unknown } | null | undefined
      if (storage && call && typeof call === 'object' && typeof call.id === 'number') {
        const id = call.id
        const { op, value } = call as { op?: unknown; value?: unknown }
        // The browser's own word on the frame that sent it: the page can't set it, nor borrow a click elsewhere in Conduit.
        const clicked = (event as MessageEvent & { userActivation?: { isActive: boolean } | null }).userActivation?.isActive === true
        const answered =
          op !== 'openFile'
            ? storage.answer(call)
            : (onOpenFile && clicked ? onOpenFile(value) : Promise.resolve(onOpenFile ? 'not_allowed' : 'unavailable')).then(error => (error ? { ok: false, error } : { ok: true, value: null }))
        // The page's origin is opaque (a sandboxed frame), so the answer is addressed to its window, not an origin.
        void answered
          .then(answer => from.postMessage({ conduitPageStorageReply: { id, ...answer } }, '*'))
          // The frame went while its call was answered: nobody is left to tell.
          .catch(() => undefined)
      }
    }
    window.addEventListener('message', listen)
    return () => window.removeEventListener('message', listen)
  }, [onHeight, onEscape, storage, onOpenFile])
  return (
    <iframe
      ref={frame}
      className="page-frame"
      title={title}
      src={themedPageUrl(url, presenting ? initialTheme : theme, inline)}
      sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
      style={height === undefined ? undefined : { height }}
    />
  )
}

/** Hermes' `::preview{file="…"}` in a reply, after the phone's HTMLPreviewBlock; `fallback` when it can't be drawn. */
export function PagePreview({ path, name, fallback }: { path: string; name: string; fallback: ReactNode }) {
  const profile = useContext(PictureProfile)
  const refreshed = usePageCacheRefresh()
  const [url, setUrl] = useState<string | null | undefined>(undefined)
  useEffect(() => {
    let live = true
    setUrl(undefined)
    void pageAddress(path, profile).then(address => live && setUrl(address))
    return () => {
      live = false
    }
  }, [path, profile, refreshed])
  if (url === null) return <>{fallback}</>
  return (
    <PageCard
      url={url}
      name={name}
      title={path}
      browser={isPagePath(path) ? () => void openPageInBrowser(path, profile) : undefined}
    />
  )
}

/**
 * HTML written in the reply itself, after the phone's HTMLPreviewBlock: drawn as a `::preview` page is, once
 * nothing more will join it; while the reply is still writing it, its room waits with a line saying so.
 */
export function ReplyPage({ html, ready }: { html: string; ready: boolean }) {
  const [url, setUrl] = useState<string | null | undefined>(undefined)
  const refreshed = usePageCacheRefresh()
  useEffect(() => {
    if (!ready) return
    let live = true
    // Not the last page's address while this one's is asked for.
    setUrl(undefined)
    // A failed ask shows the HTML, as a page too large to keep does (#628).
    window.conduit.pageUrl(html).then(
      address => live && setUrl(address),
      () => live && setUrl(null),
    )
    return () => {
      live = false
    }
  }, [html, ready, refreshed])
  if (!ready) {
    return (
      <div className="page-preview">
        <div className="page-frame page-frame-loading page-frame-writing" style={{ height: PLACEHOLDER }}>
          <span className="meta">{t('Drawing the page when it’s finished…')}</span>
        </div>
      </div>
    )
  }
  // A page too large to keep stays as the HTML it is.
  if (url === null) return <pre className="page-source">{html}</pre>
  return <PageCard url={url} name={t('Page')} title={t('Page')} />
}

/**
 * A page over the whole window, with its name, the buttons its caller gives it and Done; Escape closes it, unless
 * it's `covered` by something of its own, which takes the key.
 */
export function PageFull({ live, url, name, onClose, children, storage, onOpenFile, covered = false, note, presenting, light }: { live?: boolean; url: string | undefined; name: string; onClose: () => void; children?: ReactNode; storage?: PageStorage; onOpenFile?: OpenPageFile; covered?: boolean; note?: ReactNode; presenting?: boolean; light?: boolean }) {
  useEffect(() => {
    if (covered) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !inSelectMenu(event)) {
        event.preventDefault()
        event.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose, covered])
  return (
    <OverWindow>
      <div className="page-full" data-live={live || undefined} role="dialog" aria-modal="true" aria-label={name} tabIndex={-1}>
        <div className="page-full-head">
          <span className="page-preview-name">{name}</span>
          {children}
          <button className="secondary" onClick={onClose}>
            {t('Done')}
          </button>
        </div>
        {note}
        {url ? <PageFrame url={url} title={name} onEscape={covered ? undefined : onClose} storage={storage} onOpenFile={onOpenFile} presenting={presenting} light={light} /> : note ? null : <div className="page-frame page-frame-loading" />}
      </div>
    </OverWindow>
  )
}

/**
 * A page's card in a message: its name, Open full screen, and the page up to 900 px, the rest full screen.
 * `storage` and `full` are a Live Page's (LivePages): its own data in the card's frame, and its own full
 * screen view (its versions, Reload and All Live Pages) in place of this one's.
 */
export function PageCard({
  url,
  name,
  title,
  browser,
  storage,
  onOpenFile,
  full: fullView
}: {
  url: string | undefined
  name: string
  title: string
  browser?: () => void
  storage?: PageStorage
  onOpenFile?: OpenPageFile
  full?: (close: () => void) => ReactNode
}) {
  const [height, setHeight] = useState(PLACEHOLDER)
  const [cut, setCut] = useState(false)
  const [full, setFull] = useState(false)
  const close = useCallback(() => setFull(false), [])
  return (
    <div className="page-preview" title={title}>
      <div className="page-preview-head">
        <span className="page-preview-name">{name}</span>
        <button className="link" disabled={!url} onClick={() => setFull(true)}>
          {t('Open full screen')}
        </button>
      </div>
      {/* Full screen has the page: the card's frame goes meanwhile, so the page doesn't run twice (#899). */}
      {url && !full ? (
        <PageFrame
          url={url}
          title={name}
          height={height}
          inline
          storage={storage}
          onOpenFile={onOpenFile}
          onHeight={reported => {
            setCut(reported > MAX_HEIGHT)
            setHeight(Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, Math.ceil(reported))))
          }}
        />
      ) : (
        <div className="page-frame page-frame-loading" style={{ height }} />
      )}
      {cut ? <div className="meta page-preview-cut">{t('The page goes on. Open it full screen to see the rest.')}</div> : null}
      {full && fullView ? (
        fullView(close)
      ) : full && url ? (
        <PageFull url={url} name={name} onClose={close}>
          {browser ? (
            <button className="secondary" onClick={browser}>
              {t('Open in Browser')}
            </button>
          ) : null}
        </PageFull>
      ) : null}
    </div>
  )
}
