import { createContext, useCallback, useContext, useEffect, useRef, useState, type MutableRefObject, type ReactNode, type RefObject } from 'react'
import { keptPicture, keptSentPicture, pictureHost, readGatewayPicture, readSentPicture, type PicturePlace } from '../state/gatewayPictures'
import { namedFromChatFolder, sentFileWithoutFolder } from '../state/linkOpener'
import { t } from '@shared/i18n'
import { FITTED, ZOOM_STEP, placed, wheelFactor, zoomedAt, type PictureRoom, type PictureView } from '../state/pictureZoom'
import { copyPicture, pictureFileName, saveFromUrl } from '../state/saveMedia'
import { HeldButton } from './HeldButton'
import { inSelectMenu } from './Select'
import { Icon } from './icons'

/** The profile whose files a transcript's pictures are read from. */
export const PictureProfile = createContext<string | undefined>(undefined)

/**
 * One picture of a message, wherever its bytes come from: here already (`kept`
 * gives it), or read when first shown (`read`). `kept` answers null for one
 * that won't load and undefined for one not read yet. The viewer and a
 * message's mosaic (desktop#1161) read their pictures through it alike.
 */
export interface PictureSource {
  /** Its identity in the group: a path, an address or the picture itself. */
  key: string
  name: string
  kept: () => string | null | undefined
  read?: () => Promise<string | null>
  /** What it reads from, so a picture that reads elsewhere (a dashboard switch) reads again. */
  from?: string
}

/** A picture already here (a data URL or an address). */
export const pictureFrom = (src: string, name: string): PictureSource => ({ key: src, name, kept: () => src })

/** A picture on the Hermes host, read through the dashboard (gatewayPictures). */
export function gatewaySource(path: string, name: string, profile?: string, dashboard?: string): PictureSource {
  return {
    key: `${dashboard ?? ''}\0${profile ?? ''}\0${path}`,
    name,
    kept: () => keptPicture(path, profile, dashboard),
    read: () => readGatewayPicture(path, profile, dashboard),
    from: pictureHost()
  }
}

/**
 * A chat's picture on the Hermes host, where a sent one can be named from the chat's folder (`place`): that one is
 * found there first. Without a chat folder, a path into Hermes' own folder is in the home folder.
 */
export function chatSource(path: string, name: string, profile: string | undefined, place: PicturePlace | null): PictureSource {
  if (!place || !namedFromChatFolder(path)) return gatewaySource(sentFileWithoutFolder(path), name, profile)
  return {
    key: gatewaySource(path, name, profile).key,
    name,
    kept: () => keptSentPicture(path, place, profile),
    read: () => readSentPicture(path, place, profile),
    from: `${pictureHost()}\0${place.folder}`
  }
}

/** The picture's address once read, null when it won't load, undefined while it loads. */
export function usePicture(source: PictureSource, wanted = true): string | null | undefined {
  const [src, setSrc] = useState<string | null | undefined>(() => source.kept())
  const { key, from } = source
  useEffect(() => {
    let live = true
    const known = source.kept()
    if (known !== undefined || !source.read) {
      setSrc(known ?? null)
      return
    }
    // Not on screen yet: a strip or grid of a long chat's pictures reads only those in view.
    if (!wanted) return
    setSrc(undefined)
    void source.read().then(url => {
      if (live) setSrc(url)
    })
    return () => {
      live = false
    }
    // A new source object for the same picture reads nothing again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, from, wanted])
  return src
}

/**
 * Whether an element has come near the screen inside its scrolling strip or
 * grid; once seen it stays seen. Without IntersectionObserver every element counts as seen.
 */
export function useSeen<T extends Element>(): [React.RefCallback<T>, boolean] {
  const [seen, setSeen] = useState(() => typeof IntersectionObserver === 'undefined')
  const observer = useRef<IntersectionObserver | null>(null)
  useEffect(() => () => observer.current?.disconnect(), [])
  const ref = useCallback(
    (element: T | null) => {
      observer.current?.disconnect()
      if (!element || seen) return
      observer.current = new IntersectionObserver(
        entries => {
          if (!entries.some(entry => entry.isIntersecting)) return
          setSeen(true)
          observer.current?.disconnect()
        },
        { rootMargin: '200px' }
      )
      observer.current.observe(element)
    },
    [seen]
  )
  return [ref, seen]
}

interface Viewer {
  /** Opens the pictures over the window at one of them, paged with the arrows and the strip. */
  open: (pictures: readonly PictureSource[], index: number) => void
  /** Opens the grid of all the pictures, the one at `index` ringed, a click opening one (a mosaic's "+N"). */
  grid: (pictures: readonly PictureSource[], index: number) => void
}

const ViewerContext = createContext<Viewer>({ open: () => undefined, grid: () => undefined })

/**
 * Every picture of what the picture shows in (a chat's, oldest first), read
 * when one is clicked: the viewer, its strip and its grid page through all of
 * them, as on the phone (Eric 2026-12-03). Without one a picture pages its
 * own message's.
 */
export const PictureGallery = createContext<(() => readonly PictureSource[]) | null>(null)

/** Each picture once, where it first shows. */
export function placePicture(
  group: readonly PictureSource[],
  index: number,
  gallery: readonly PictureSource[] | undefined
): { pictures: readonly PictureSource[]; index: number } {
  const picked = group[index]
  if (!picked || !gallery?.length) return { pictures: group, index }
  const seen = new Set<string>()
  const unique = gallery.filter(picture => !seen.has(picture.key) && !!seen.add(picture.key))
  const at = unique.findIndex(picture => picture.key === picked.key)
  // One the list doesn't hold yet (a reply still streaming) opens with its own message's.
  return at < 0 ? { pictures: group, index } : { pictures: unique, index: at }
}

/** The viewer, opening a picture among its gallery's when there is one. */
function useViewer(): Viewer {
  const viewer = useContext(ViewerContext)
  const gallery = useContext(PictureGallery)
  return {
    open: (pictures, index) => {
      const placed = placePicture(pictures, index, gallery?.())
      viewer.open(placed.pictures, placed.index)
    },
    grid: (pictures, index) => {
      const placed = placePicture(pictures, index, gallery?.())
      viewer.grid(placed.pictures, placed.index)
    }
  }
}

/** What the open viewer does with a key; null while none shows. True when it took the key. */
let viewerKey: ((event: KeyboardEvent) => boolean) | null = null

// Listened for as this module loads, before any sheet or file viewer listens: an
// Escape with the viewer open closes the viewer alone, never the sheet under it,
// and the arrows page its pictures, never the transcript under it.
if (typeof window !== 'undefined') {
  window.addEventListener(
    'keydown',
    event => {
      if (viewerKey && !inSelectMenu(event) && viewerKey(event)) {
        event.preventDefault()
        event.stopImmediatePropagation()
      }
    },
    true
  )
}

/** A field the person types in, where the arrows move the caret. */
function typing(event: KeyboardEvent): boolean {
  const target = event.target
  return target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))
}

const reducedMotion = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

interface Shown {
  pictures: readonly PictureSource[]
  index: number
  /** The grid of all of them shows over the picture. */
  grid: boolean
  /** The grid was opened on its own (a "+N"), so closing it closes the viewer. */
  gridAlone: boolean
}

export function PictureViewerHost({ children }: { children: ReactNode }) {
  const [shown, setShown] = useState<Shown | null>(null)
  const [viewer] = useState<Viewer>(() => ({
    open: (pictures, index) => pictures.length && setShown({ pictures, index: Math.max(0, Math.min(index, pictures.length - 1)), grid: false, gridAlone: false }),
    grid: (pictures, index) =>
      pictures.length && setShown({ pictures, index: Math.max(0, Math.min(index, pictures.length - 1)), grid: true, gridAlone: true })
  }))
  // The zoom's keys, from the picture on show.
  const zoomKey = useRef<((key: string) => boolean) | null>(null)
  useEffect(() => {
    if (!shown) return
    const many = shown.pictures.length > 1
    const handle = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setShown(now => (now && now.grid && !now.gridAlone ? { ...now, grid: false } : null))
        return true
      }
      if (shown.grid || typing(event) || event.altKey || event.metaKey || event.ctrlKey) return false
      // Zoomed in, the arrows move the picture; fitted, they page.
      if (zoomKey.current?.(event.key)) return true
      if (!many) return false
      const step = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0
      if (!step) return false
      setShown(now => (now ? { ...now, index: Math.max(0, Math.min(now.index + step, now.pictures.length - 1)) } : now))
      return true
    }
    viewerKey = handle
    return () => {
      if (viewerKey === handle) viewerKey = null
    }
  }, [shown])
  const close = () => setShown(null)
  return (
    <ViewerContext.Provider value={viewer}>
      {children}
      {shown && !shown.gridAlone ? (
        <PictureViewer
          shown={shown}
          zoomKey={zoomKey}
          onPick={index => setShown({ ...shown, index })}
          onGrid={() => setShown({ ...shown, grid: true })}
          onClose={close}
        />
      ) : null}
      {shown?.grid ? (
        <PictureGrid
          pictures={shown.pictures}
          current={shown.index}
          onPick={index => setShown({ ...shown, index, grid: false, gridAlone: false })}
          onClose={() => setShown(shown.gridAlone ? null : { ...shown, grid: false })}
        />
      ) : null}
    </ViewerContext.Provider>
  )
}

/** A pinch over the pictures, one still loading included, never changes the chat's text size behind them. */
function usePinchKept(over: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const element = over.current
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return
      event.preventDefault()
      event.stopPropagation()
    }
    element?.addEventListener('wheel', onWheel, { passive: false })
    return () => element?.removeEventListener('wheel', onWheel)
  }, [over])
}

/**
 * The picture large over the window: its name and "2 of 6", the arrows and a
 * strip of the group's pictures to move between them, Copy, Download and All
 * (the grid), and close. A click outside the controls closes it, as before,
 * but on a picture zoomed in, which a drag moves (ZoomedPicture).
 * Under the grid it's inert, so a screen reader finds one sheet, not two.
 */
function PictureViewer({ shown, zoomKey, onPick, onGrid, onClose }: { shown: Shown; zoomKey: ZoomKey; onPick: (index: number) => void; onGrid: () => void; onClose: () => void }) {
  const { pictures, index } = shown
  const picture = pictures[index]!
  const src = usePicture(picture)
  const count = pictures.length
  const many = count > 1
  const viewer = useRef<HTMLDivElement>(null)
  usePinchKept(viewer)
  const keep = (act: () => void) => (event: React.MouseEvent) => {
    event.stopPropagation()
    act()
  }
  return (
    <div ref={viewer} className="picture-viewer" role="dialog" aria-modal="true" aria-label={picture.name} tabIndex={-1} inert={shown.grid || undefined} onClick={onClose}>
      {src ? (
        // Another picture starts fitted.
        <ZoomedPicture key={`${index}\0${picture.key}`} src={src} name={picture.name} zoomKey={zoomKey} />
      ) : (
        <div className="picture-viewer-stage">
          <span className="picture-viewer-note">{src === null ? t("Couldn't load this picture") : t('Loading…')}</span>
        </div>
      )}
      {many ? (
        <>
          <span className="picture-viewer-caption">
            {picture.name} · {t('{index} of {count}', { index: String(index + 1), count: String(count) })}
          </span>
          <button className="picture-viewer-all" onClick={keep(onGrid)} aria-haspopup="dialog">
            <Icon name="grid" />
            <span>{t('All {count}', { count: String(count) })}</span>
          </button>
          {/* Not `disabled` at an end: that drops the keyboard as the last press lands there. */}
          <button className="picture-viewer-step previous" aria-label={t('Previous picture')} aria-disabled={index === 0 || undefined} onClick={keep(() => index > 0 && onPick(index - 1))}>
            <Icon name="back" />
          </button>
          <button className="picture-viewer-step next" aria-label={t('Next picture')} aria-disabled={index === count - 1 || undefined} onClick={keep(() => index < count - 1 && onPick(index + 1))}>
            <Icon name="chevron" />
          </button>
          <ViewerStrip pictures={pictures} index={index} onPick={onPick} />
        </>
      ) : null}
      {/* A press on one that's held, for a picture still loading, does nothing: closing included. */}
      <div className="picture-viewer-actions" onClick={event => event.stopPropagation()}>
        <ViewerCopy of={picture.key} src={src ?? undefined} />
        <HeldButton
          className="picture-viewer-save"
          held={!src}
          onClick={() => {
            if (src) void saveFromUrl(src, pictureFileName(picture.name, src))
          }}
        >
          {t('Download')}
        </HeldButton>
      </div>
      <button className="picture-viewer-close" aria-label={t('Close')} onClick={keep(onClose)}>
        <Icon name="close" />
      </button>
    </div>
  )
}

type ZoomKey = MutableRefObject<((key: string) => boolean) | null>

const ARROWS: Record<string, [number, number]> = { ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }

/**
 * The picture in the viewer's room (desktop#2549). The wheel or a pinch anywhere over the viewer zooms toward the
 * pointer, a drag moves a picture zoomed in, and a double-click on it goes back to the fitted size; + − 0 and the
 * arrows do the same from the keyboard. The turns stop here, so a pinch never changes the chat's text size behind it.
 */
function ZoomedPicture({ src, name, zoomKey }: { src: string; name: string; zoomKey: ZoomKey }) {
  const stage = useRef<HTMLDivElement>(null)
  const image = useRef<HTMLImageElement>(null)
  const [view, setView] = useState<PictureView>(FITTED)
  const zoomed = view.scale > 1
  // Where the pointer last was in a drag, and whether it moved: the click that ends a drag closes nothing.
  const drag = useRef<{ x: number; y: number } | null>(null)
  const dragged = useRef(false)
  const room = (): PictureRoom => ({
    // The layout's sizes, which the zoom doesn't change.
    width: image.current?.offsetWidth ?? 0,
    height: image.current?.offsetHeight ?? 0,
    stageWidth: stage.current?.clientWidth ?? 0,
    stageHeight: stage.current?.clientHeight ?? 0,
    naturalWidth: image.current?.naturalWidth
  })
  useEffect(() => {
    const viewer = stage.current?.closest<HTMLElement>('.picture-viewer')
    if (!viewer) return
    const onWheel = (event: WheelEvent) => {
      // The strip scrolls its own pictures.
      if (!event.ctrlKey && event.target instanceof Element && event.target.closest('.picture-viewer-strip')) return
      const factor = wheelFactor(event)
      if (factor === null) return
      event.preventDefault()
      event.stopPropagation()
      const box = stage.current!.getBoundingClientRect()
      const at = { x: event.clientX - box.left - box.width / 2, y: event.clientY - box.top - box.height / 2 }
      setView(now => zoomedAt(now, factor, at, room()))
    }
    const onResize = () => setView(now => placed(now, room()))
    viewer.addEventListener('wheel', onWheel, { passive: false })
    window.addEventListener('resize', onResize)
    return () => {
      viewer.removeEventListener('wheel', onWheel)
      window.removeEventListener('resize', onResize)
    }
  }, [])
  useEffect(() => {
    const onKey = (key: string) => {
      if (key === '+' || key === '=') setView(now => zoomedAt(now, ZOOM_STEP, { x: 0, y: 0 }, room()))
      else if (key === '-') setView(now => zoomedAt(now, 1 / ZOOM_STEP, { x: 0, y: 0 }, room()))
      else if (key === '0') setView(FITTED)
      else if (zoomed && ARROWS[key]) {
        const [x, y] = ARROWS[key]
        setView(now => placed({ ...now, x: now.x + x * 80, y: now.y + y * 80 }, room()))
      } else return false
      return true
    }
    zoomKey.current = onKey
    return () => {
      if (zoomKey.current === onKey) zoomKey.current = null
    }
  }, [zoomKey, zoomed])
  return (
    <div className="picture-viewer-stage" ref={stage}>
      <img
        ref={image}
        className={zoomed ? 'zoomed' : undefined}
        src={src}
        alt={name}
        // Fitted, a drag still takes the picture out of the window.
        draggable={!zoomed}
        style={zoomed ? { transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` } : undefined}
        onPointerDown={event => {
          dragged.current = false
          if (!zoomed || event.button !== 0) return
          drag.current = { x: event.clientX, y: event.clientY }
          event.currentTarget.setPointerCapture?.(event.pointerId)
        }}
        onPointerMove={event => {
          const from = drag.current
          if (!from) return
          const x = event.clientX - from.x
          const y = event.clientY - from.y
          // A click's own tremble isn't a drag.
          if (!dragged.current && Math.hypot(x, y) < 4) return
          dragged.current = true
          drag.current = { x: event.clientX, y: event.clientY }
          setView(now => placed({ ...now, x: now.x + x, y: now.y + y }, room()))
        }}
        onPointerUp={() => (drag.current = null)}
        onPointerCancel={() => (drag.current = null)}
        onClick={event => {
          // Zoomed in, a click is the start of a double-click or the end of a drag; Esc and the close button close.
          if (zoomed || dragged.current) event.stopPropagation()
        }}
        onDoubleClick={() => setView(FITTED)}
      />
    </div>
  )
}

/** The group's pictures small along the bottom, the one shown ringed; a click shows it. */
function ViewerStrip({ pictures, index, onPick }: { pictures: readonly PictureSource[]; index: number; onPick: (index: number) => void }) {
  const strip = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const thumb = strip.current?.children[index] as HTMLElement | undefined
    thumb?.scrollIntoView?.({ block: 'nearest', inline: 'center', behavior: reducedMotion() ? 'auto' : 'smooth' })
  }, [index])
  return (
    <div className="picture-viewer-strip" ref={strip} onClick={event => event.stopPropagation()}>
      {pictures.map((picture, i) => (
        <ViewerThumb key={`${i}\0${picture.key}`} picture={picture} current={i === index} onClick={() => onPick(i)} />
      ))}
    </div>
  )
}

function ViewerThumb({ picture, current, onClick }: { picture: PictureSource; current: boolean; onClick: () => void }) {
  const [seenRef, seen] = useSeen<HTMLButtonElement>()
  const src = usePicture(picture, seen || current)
  return (
    <button ref={seenRef} className={current ? 'picture-thumb current' : 'picture-thumb'} title={picture.name} aria-label={picture.name} aria-current={current || undefined} onClick={onClick}>
      {src && (seen || current) ? <img src={src} alt="" /> : <Icon name="image" />}
    </button>
  )
}

/** Every picture of the group as a grid, from a mosaic's "+N" or the viewer's All; a click opens one, Esc closes. */
function PictureGrid({ pictures, current, onPick, onClose }: { pictures: readonly PictureSource[]; current: number; onPick: (index: number) => void; onClose: () => void }) {
  const title = t('{count} pictures', { count: String(pictures.length) })
  const first = useRef<HTMLButtonElement>(null)
  const backdrop = useRef<HTMLDivElement>(null)
  usePinchKept(backdrop)
  useEffect(() => {
    first.current?.focus()
    first.current?.scrollIntoView?.({ block: 'nearest' })
  }, [])
  return (
    <div className="picture-grid-backdrop" ref={backdrop} onClick={onClose}>
      <div className="picture-grid" role="dialog" aria-modal="true" aria-label={title} onClick={event => event.stopPropagation()}>
        <div className="picture-grid-head">
          <Icon name="grid" />
          <span className="picture-grid-title">{title}</span>
          <button className="picture-grid-close" aria-label={t('Close')} onClick={onClose}>
            <Icon name="close" />
          </button>
        </div>
        <div className="picture-grid-tiles">
          {pictures.map((picture, i) => (
            <GridTile key={`${i}\0${picture.key}`} picture={picture} current={i === current} onClick={() => onPick(i)} buttonRef={i === current ? first : undefined} />
          ))}
        </div>
        <div className="picture-grid-foot">{t('Click a picture to open it · Esc closes')}</div>
      </div>
    </div>
  )
}

function GridTile({ picture, current, onClick, buttonRef }: { picture: PictureSource; current: boolean; onClick: () => void; buttonRef?: React.Ref<HTMLButtonElement> }) {
  const [seenRef, seen] = useSeen<HTMLButtonElement>()
  const src = usePicture(picture, seen || current)
  const ref = useCallback(
    (element: HTMLButtonElement | null) => {
      seenRef(element)
      if (typeof buttonRef === 'function') buttonRef(element)
      else if (buttonRef) (buttonRef as React.MutableRefObject<HTMLButtonElement | null>).current = element
    },
    [seenRef, buttonRef]
  )
  return (
    <button ref={ref} className={current ? 'picture-grid-tile current' : 'picture-grid-tile'} title={picture.name} aria-label={picture.name} onClick={onClick}>
      {src && (seen || current) ? <img src={src} alt="" /> : <PictureMissing name={picture.name} loading={src === undefined || !(seen || current)} />}
    </button>
  )
}

/** A tile's picture still loading, or one that won't: its icon, and its name once it's known not to load. */
function PictureMissing({ name, loading }: { name: string; loading: boolean }) {
  return (
    <span className="picture-missing">
      <Icon name="image" />
      {loading ? null : <span>{name}</span>}
    </span>
  )
}

/**
 * The viewer's Copy, beside Download: the picture itself goes on the
 * clipboard, and the button says Copied (or Couldn't copy) for a moment. A
 * right-click on any picture has Copy Image too (src/main/editMenu.ts).
 * Another picture (`of`) starts at Copy, in the same button, which may have the
 * keyboard.
 */
function ViewerCopy({ of, src }: { of: string; src?: string }) {
  const [noteState, setNote] = useState<{ of: string; copied: boolean } | null>(null)
  // Another picture starts at Copy: the note and its moment belong to the one it was copied from.
  if (noteState && noteState.of !== of) setNote(null)
  const note = noteState?.of === of ? noteState : null
  useEffect(() => {
    if (!note) return
    const timer = setTimeout(() => setNote(null), 1500)
    return () => clearTimeout(timer)
  }, [note])
  const said = note ? (note.copied ? t('Copied') : t("Couldn't copy")) : null
  return (
    <>
      <HeldButton
        className="picture-viewer-save"
        held={!src}
        onClick={() => {
          if (src) void copyPicture(src).then(copied => setNote({ of, copied }))
        }}
      >
        {said ?? t('Copy')}
      </HeldButton>
      {/* How it went is read out, not the button going back to Copy. */}
      <span className="sr-only" role="status">
        {said}
      </span>
    </>
  )
}

/**
 * A picture drawn in place that opens larger when clicked. `still` draws it without the button, for a picture
 * inside a control of its own (an Artifacts row), where a button in a button would be a second, hidden tab stop.
 */
export function PictureImage({
  src,
  name,
  title,
  className = 'sent-picture',
  still,
  source
}: {
  src: string
  name: string
  title?: string
  className?: string
  still?: boolean
  /** Where it was read from, so the viewer finds it in its gallery (a gateway picture's path). */
  source?: PictureSource
}) {
  const viewer = useViewer()
  if (still)
    return (
      <span className={className}>
        <img src={src} alt={name} />
      </span>
    )
  return (
    <button className={`picture-button ${className}`} title={title || name} onClick={() => viewer.open([source ?? pictureFrom(src, name)], 0)}>
      <img src={src} alt={name} />
    </button>
  )
}

/**
 * A picture on the Hermes host, read through the dashboard; `fallback` while it loads or if it won't. `profile`
 * overrides the surrounding PictureProfile (a row from another profile's store), and `dashboard` reads it from
 * another combined dashboard through its kept connection.
 */
export function GatewayPicture({
  path,
  name,
  fallback,
  className,
  profile: ownProfile,
  dashboard,
  still
}: {
  path: string
  name: string
  fallback: ReactNode
  className?: string
  profile?: string
  dashboard?: string
  still?: boolean
}) {
  const shownProfile = useContext(PictureProfile)
  const profile = ownProfile ?? shownProfile
  const source = gatewaySource(path, name, profile, dashboard)
  const src = usePicture(source)
  return src ? <PictureImage src={src} name={name} className={className} still={still} source={source} /> : <>{fallback}</>
}

/** A message's pictures where a mosaic's tiles read gateway paths from the surrounding profile. */
export function useGatewaySources(pictures: readonly { path: string; name: string }[], ownProfile?: string): PictureSource[] {
  const shownProfile = useContext(PictureProfile)
  const profile = ownProfile ?? shownProfile
  return pictures.map(picture => gatewaySource(picture.path, picture.name, profile))
}

/**
 * Two or more pictures of one message as one mosaic of a fixed shape, whatever
 * the pictures' own (desktop#1161, Eric chose the gallery 2026-12-03): two side
 * by side, three as one wide over two, four as 2 × 2, and past four the fourth
 * tile says "+N" for itself and the rest and opens the grid, that picture
 * ringed. A tile opens the viewer there. Both page the chat's pictures
 * (PictureGallery), or the group's where there is none. Each tile keeps its box while
 * it loads, so the message never changes height as its pictures arrive. One
 * picture alone keeps its own shape: callers draw it as before.
 */
export function PictureMosaic({ pictures, className }: { pictures: readonly PictureSource[]; className?: string }) {
  const viewer = useViewer()
  const shown = pictures.slice(0, 4)
  const more = pictures.length > 4 ? pictures.length - 3 : 0
  return (
    <div
      className={className ? `picture-mosaic ${className}` : 'picture-mosaic'}
      data-count={shown.length}
      role="group"
      aria-label={t('{count} pictures', { count: String(pictures.length) })}
    >
      {shown.map((picture, i) => {
        const last = more > 0 && i === 3
        return (
          <MosaicTile
            key={`${i}\0${picture.key}`}
            picture={picture}
            more={last ? more : 0}
            onOpen={() => (last ? viewer.grid(pictures, i) : viewer.open(pictures, i))}
          />
        )
      })}
    </div>
  )
}

function MosaicTile({ picture, more, onOpen }: { picture: PictureSource; more: number; onOpen: () => void }) {
  const src = usePicture(picture)
  const label = more ? `${picture.name}, ${t('{count} more pictures', { count: String(more) })}` : picture.name
  return (
    <button className="picture-tile" title={picture.name} aria-label={label} onClick={onOpen}>
      {src ? <img src={src} alt="" /> : <PictureMissing name={picture.name} loading={src === undefined} />}
      {more ? <span className="picture-tile-more" aria-hidden="true">+{more}</span> : null}
    </button>
  )
}
