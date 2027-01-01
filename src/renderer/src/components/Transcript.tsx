import { memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentProps, type CSSProperties, type RefObject } from 'react'
import { useEnterSends } from '../state/returnKey'
import { drawKeys } from '../state/drawKeys'
import { chatScaleNow, keepPlaceOnScale, rescaledTop } from '../state/chatScale'
import { flushSync } from 'react-dom'
import { cronReportMediaTags, cronReportPreview, cronReportWords, joinReplyPictures, livePageBlockKeys, mediaKind, splitReply, withoutBoardLines } from '../state/media'
import { PagePreview, ReplyPage } from './PagePreview'
import { baseName, namesHostFile, type Attachment } from '../state/text'
import { namedFromChatFolder, sentFileWithoutFolder } from '../state/linkOpener'
import { displayName } from '../state/attachments'
import type { PendingRequest } from '@shared/ipc'
import { attributedState, type CoordinatorReceipt, editTurns, emptyTranscript, TAPBACKS, runningTurnStart, type Reaction, type ToolItem, type TranscriptItem, type TranscriptState, type HandoffItem, type WorkResultItem } from '../state/transcript'
import { eventByline, type ConnectorEvent } from '../state/connectorEvents'
import { useTranscript, type TranscriptStore } from '../state/transcriptStore'
import { ChatCheck, useChatCheck, useChatCheckFailed } from '../state/chatCheck'
import type { DelegationEntry } from '../state/timeline'
import { ReplyAnnouncer } from './ReplyAnnouncer'
import { ExpiredClarifyCard, RequestCard } from './RequestCard'
import type { ExpiredQuestion } from '../state/expiredQuestions'
import { Icon, type IconName } from './icons'
import { JumpToLatest } from './JumpToLatest'
import { atEnd, keepEndInView } from '../state/scrollEnd'
import { EndFollower } from '../state/sendMotion'
import { chatPlaces, type ChatPlace } from '../state/chatPlaces'
import { drawnRowElement, heldStart, nearTop, olderStart, registerRowOpener, rowElement, rowIndex, rowKey, rowWindow, scrollStep, showLatest, startAt } from '../state/rowWindow'
import { WorkLinkCard, WorkLinks } from './WorkLinkCard'
import { linkNamedRefs, linkSessionRefs, splitWorkLinks, workLinkTarget } from '../state/workLinks'
import { FileLinks, Markdown, StreamingMarkdown } from './Markdown'
import { useCronReportsOpenInFull } from '../state/cronReports'
import { GatewayPicture, PictureGallery, PictureImage, PictureMosaic, PictureProfile, chatSource, gatewaySource, pictureFrom, useGatewaySources, usePicture, useSeen } from './Picture'
import { chatPictures } from '../state/chatPictures'
import { isWebPicture, lookFailed } from '../state/lookedAt'
import { openPageInBrowser, saveHostFile, sayIfFailed } from '../state/saveMedia'
import { FileViewer, viewerKind } from './FileViewer'
import { locale, t } from '@shared/i18n'
import { viewedType } from '@shared/viewFileRules'
import { sentTime } from '../state/sentTime'
import { passageRange } from '../state/passageRange'
import { replySelection, selectionAnchorRect, type SelectionRect } from '../state/replySelection'
import { blockquote, copyableReply, excerpt, givenBackSource, parsePartsEnvelope, parseQuotedMessage, parseReplyEnvelope, type QuotedPart, type QuoteRequest, type ReplyReference } from '../state/quote'
import { useQuoteMarks, useQuoteSendState, type QuoteDesk, type QuoteMark, type QuoteSendState } from '../state/quoteDesk'
import { BoardFollowUps, BoardView } from './BoardView'
import { ReplyCardView } from './ReplyCard'
import { LivePageCard } from './LivePages'
import { placeBoards, sameBoards, withCurrentLiveCards, type PlacedBoard } from '../state/boards'
import { DEFAULT_DISPLAY, opensThought, type ChatDisplay, type ThinkingOpen } from '../state/display'
import { liveBar, liveDoing, orbForDoing, orbForTool, stepBar, toolItemTitle } from '../state/liveDoing'
import { reportSpoken, stopReadingOf, useReadAloud } from '../state/readAloud'
import { ReadProblem, ReportReadButton } from './ReportReadButton'
import { VOICE_FILE_PREFIX, parseVoiceMessage } from '../state/voice'
import { liveLine, useLiveActivity } from '../state/liveLine'
import { LiveLineRow, type Waiting } from './LiveLineRow'
import { foldRuns, foldsRunningTurn, isStep, runStart, span, spanText, turnStart, workedSpan, workedStart, type Row, type StepsRow } from '../state/runs'
import { Elapsed, useElapsed } from './Elapsed'
import { StepBar, StepBarText } from './StepBar'
import { useStepSummaries, type StepSummaries } from '../state/useStepSummaries'
import { callLength, firstTime, withCalls, type ChatCall } from '../state/voiceCalls'
import { followedUpKeys } from '../state/predictive'
import {
  replyProviderLabel,
  replyProviderSpoken,
  replyProvidersFor,
  replySpeedFor,
  replySpeedLabel,
  replySpeedSpoken,
  type ReplySpeeds
} from '../state/replySpeeds'
import { ConnectionCardView } from './ConnectionCardView'
import { PinnedReplyBar, type PinControls } from './PinnedReplies'
import { barOrder, pinFor, pinForPassage, pinnedWhole, refreshed, resolved } from '../state/pinnedReplies'
import { delivery, inbound, teammateName, teammateReplies } from '../state/teammateMessages'
import { ask } from '../state/dialogs'
import { Orb } from './Orb'
import { MediaPlace, PluginToolMedia, ReplyItemKey, toolMediaFor, useMediaChatParts, useToolMediaScope, type MediaChat } from './PluginToolMedia'
import { $toolMediaClaims } from '../plugins/toolMedia'
import { DirectivePlace } from './PluginDirective'
import { ReviewChangesWhenOpen } from './ReviewChanges'
import { FoldChat, foldChatKey, foldChoice, foldKeys, noteFoldToggle, rememberFold, runFoldKeys, thoughtFoldKeys, useFoldChat } from '../state/foldChoices'

export interface MessageMenuItem {
  label: string
  onSelect: () => void
}

/** Read aloud's button in a reply's row: playing turns it into Stop. */
export interface ReadControls {
  reading: boolean
  onToggle: () => void
}

/** React, Copy, Read aloud, and ⋯ with the rest (Quote, Retry…), under a message on hover: the phone's reply row. */
export function MessageActions({ copy, menu = [], react, read }: { copy: string; menu?: MessageMenuItem[]; react?: ReactControls; read?: ReadControls }) {
  const [copied, setCopied] = useState(false)
  const [open, setOpen] = useState(false)
  const [picking, setPicking] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(timer)
  }, [copied])
  useEffect(() => {
    if (!open) return
    const close = () => setOpen(false)
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close()
    window.addEventListener('click', close)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('click', close)
      window.removeEventListener('keydown', onKey)
    }
  }, [open])
  useEffect(() => {
    if (!picking) return
    const close = () => setPicking(false)
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close()
    window.addEventListener('click', close)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('click', close)
      window.removeEventListener('keydown', onKey)
    }
  }, [picking])
  const mine = react?.reactions.find(r => r.author === 'user')?.emoji
  return (
    <div className={`message-actions${open || picking || read?.reading ? ' open' : ''}`}>
      {react ? (
        <span className="message-more">
          <button
            className="message-action"
            aria-label={mine ? t('Change your reaction') : t('React to this response')}
            title={mine ? t('Change your reaction') : t('React to this response')}
            aria-haspopup="menu"
            aria-expanded={picking}
            onClick={e => {
              e.stopPropagation()
              setOpen(false)
              setPicking(p => !p)
            }}
          >
            <Icon name="smile" />
          </button>
          {picking ? (
            <div className="host-menu reaction-picker" role="menu">
              {TAPBACKS.map(emoji => (
                <button
                  key={emoji}
                  role="menuitemradio"
                  aria-checked={mine === emoji}
                  className={mine === emoji ? 'chosen' : undefined}
                  aria-label={mine === emoji ? t('Remove reaction {emoji}', { emoji }) : t('React with {emoji}', { emoji })}
                  title={mine === emoji ? t('Remove reaction {emoji}', { emoji }) : t('React with {emoji}', { emoji })}
                  onClick={() => {
                    setPicking(false)
                    react.onPick(mine === emoji ? null : emoji)
                  }}
                >
                  {emoji}
                </button>
              ))}
            </div>
          ) : null}
        </span>
      ) : null}
      <button
        className="message-action"
        aria-label={copied ? t('Copied') : t('Copy')}
        title={copied ? t('Copied') : t('Copy')}
        onClick={() => {
          window.conduit.copyText(copy)
          setCopied(true)
        }}
      >
        <Icon name={copied ? 'check' : 'copy'} />
      </button>
      {read ? (
        <button
          className={`message-action${read.reading ? ' active' : ''}`}
          aria-label={read.reading ? t('Stop reading response') : t('Read Aloud')}
          title={read.reading ? t('Stop reading response') : t('Read Aloud')}
          aria-pressed={read.reading}
          onClick={read.onToggle}
        >
          <Icon name={read.reading ? 'stop' : 'speaker'} />
        </button>
      ) : null}
      {menu.length ? (
        <span className="message-more">
          <button
            className="message-action"
            aria-label={t('More')}
            title={t('More')}
            aria-haspopup="menu"
            aria-expanded={open}
            onClick={e => {
              e.stopPropagation()
              setPicking(false)
              setOpen(o => !o)
            }}
          >
            <Icon name="more" />
          </button>
          {open ? (
            <div className="host-menu message-menu" role="menu">
              {menu.map(item => (
                <button
                  key={item.label}
                  role="menuitem"
                  onClick={() => {
                    setOpen(false)
                    item.onSelect()
                  }}
                >
                  {item.label}
                </button>
              ))}
            </div>
          ) : null}
        </span>
      ) : null}
    </div>
  )
}

/** A reply's reactions and the pick that changes yours (null takes it back). */
export interface ReactControls {
  reactions: Reaction[]
  onPick: (emoji: string | null) => void
}

/** The reactions under a reply, one chip per emoji with its count; yours is outlined, and a click on it takes it back. */
export function ReactionChips({ reactions, author, onPick }: { reactions: Reaction[]; author: string; onPick?: (emoji: string | null) => void }) {
  if (!reactions.length) return null
  const groups: { emoji: string; authors: string[] }[] = []
  for (const r of reactions) {
    const group = groups.find(g => g.emoji === r.emoji)
    if (group) group.authors.push(r.author)
    else groups.push({ emoji: r.emoji, authors: [r.author] })
  }
  return (
    <div className="reaction-chips">
      {groups.map(({ emoji, authors }) => {
        const mine = authors.includes('user')
        const others = authors.filter(a => a !== 'user').length > 0
        const label =
          mine && others
            ? t('You and {name} reacted {emoji}', { name: author, emoji })
            : mine
              ? t('You reacted {emoji}', { emoji })
              : t('{name} reacted {emoji}', { name: author, emoji })
        const click = mine && onPick ? () => onPick(null) : undefined
        return (
          <button
            key={emoji}
            className={`reaction-chip${mine ? ' mine' : ''}`}
            aria-label={click ? `${label}. ${t('Remove reaction {emoji}', { emoji })}` : label}
            title={label}
            disabled={!click}
            onClick={click}
          >
            <span aria-hidden="true">{emoji}</span>
            {authors.length > 1 ? <span className="reaction-count">{authors.length}</span> : null}
          </button>
        )
      })}
    </div>
  )
}

/**
 * Your message's words: a voice message's transcript as it was said, anything else as Markdown,
 * as the phone's bubble draws it (UserMessageContent's MarkdownText; araidai, 2026-11-30).
 */
export function UserWords({ words }: { words: string }) {
  const voice = parseVoiceMessage(words)
  if (voice)
    return (
      <div className="bubble voice-bubble">
        <span className="voice-head">
          <Icon name="mic" />
          {t('Voice message')} · {voice.duration}
        </span>
        {voice.transcript ? <span>{voice.transcript}</span> : null}
      </div>
    )
  return words.trim() ? (
    <div className="bubble md-bubble">
      <Markdown text={words} />
    </div>
  ) : null
}

/** The "Replying to" card on a sent message: the quoted message in a line, a click away. */
export function QuotedCard({ name, quote, onJump }: { name: string; quote: string; onJump?: () => void }) {
  return (
    <button className="quoted-card" title={onJump ? t('Show the message') : quote} onClick={onJump} disabled={!onJump}>
      <span className="quoted-card-name">{t('Replying to {name}', { name })}</span>
      <span className="quoted-card-text">{excerpt(quote)}</span>
    </button>
  )
}

/**
 * The numbered quotes on a sent message (issue 1672): a card for each, with the comment the user wrote under it, a
 * click away from the reply it quoted when that's a whole loaded reply.
 */
export function QuotedParts({ name, parts, onJump }: { name: string; parts: QuotedPart[]; onJump: (quote: string) => (() => void) | undefined }) {
  return (
    <ol className="quoted-parts" aria-label={t('Replying to {name}', { name })}>
      {parts.map((part, i) => {
        const jump = onJump(part.quote)
        return (
          <li key={i} className="quoted-part">
            <button className="quoted-card" title={jump ? t('Show the message') : part.quote} onClick={jump} disabled={!jump}>
              <span className="quoted-part-quote">
                <span className="quote-number" aria-hidden="true">{i + 1}</span>
                <span className="quoted-card-text">{excerpt(part.quote)}</span>
              </span>
            </button>
            {part.comment ? <div className="quoted-part-comment"><Markdown text={part.comment} /></div> : null}
          </li>
        )
      })}
    </ol>
  )
}

/** Every transcript's quote marks, painted as one highlight: two chats can be on screen at once. */
const quoteMarkRanges = new Map<object, Range[]>()
const QUOTE_HIGHLIGHT = 'quote-marks'
function paintQuoteMarks() {
  const highlights = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights
  const Mark = (window as unknown as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight
  if (!highlights || !Mark) return
  const ranges = [...quoteMarkRanges.values()].flat()
  if (ranges.length) highlights.set(QUOTE_HIGHLIGHT, new Mark(...ranges))
  else highlights.delete(QUOTE_HIGHLIGHT)
}

/**
 * The quotes waiting in the composer, marked where they stand (issue 1672): a quoted passage lit in its reply with its
 * chip's number before it, a whole message with its number alone. A number's click opens that quote's comment. A row
 * the window left out, or a reply no longer showing the passage, has no mark.
 */
function QuoteMarks({ marks, scroller, inner, rows, onEdit }: { marks: QuoteMark[]; scroller: RefObject<HTMLDivElement | null>; inner: RefObject<HTMLDivElement | null>; rows: unknown; onEdit: (n: number) => void }) {
  const [spots, setSpots] = useState<{ n: number; x: number; y: number }[]>([])
  const owner = useRef({})
  // What a resize re-runs: the latest placement, so the observer outlives each streamed row.
  const placeRef = useRef<() => void>(() => {})
  useLayoutEffect(() => {
    const container = scroller.current
    const frame = inner.current
    if (!container || !frame) return
    const place = () => {
      const zoom = parseFloat(getComputedStyle(frame).zoom || '1') || 1
      const box = frame.getBoundingClientRect()
      const ranges: Range[] = []
      const next: { n: number; x: number; y: number }[] = []
      for (const mark of marks) {
        // Only a drawn row: a mark never opens the window or unpins the reader from the latest.
        const drawn = drawnRowElement(container, mark.source)
        const row = drawn?.matches('.cron-report') ? drawn.querySelector<HTMLElement>('[data-quote-source]') : drawn
        if (!row) continue
        const range = mark.passage ? passageRange(row, mark.text, mark.at) : null
        if (mark.passage && !range) continue
        if (range) ranges.push(range)
        // A row inside a closed <details> is drawn but has no box: no mark.
        const at = range ? range.getClientRects()[0] : row.getClientRects()[0]
        if (!at) continue
        next.push({ n: mark.n, x: (at.left - box.left) / zoom, y: (at.top - box.top) / zoom })
      }
      if (ranges.length) quoteMarkRanges.set(owner.current, ranges)
      else quoteMarkRanges.delete(owner.current)
      paintQuoteMarks()
      setSpots(was => (was.length === next.length && was.every((s, i) => s.n === next[i]!.n && Math.abs(s.x - next[i]!.x) < 0.5 && Math.abs(s.y - next[i]!.y) < 0.5) ? was : next))
    }
    placeRef.current = place
    place()
  }, [marks, rows, scroller, inner])
  const marking = marks.length > 0
  useLayoutEffect(() => {
    const frame = inner.current
    if (!frame || !marking) return
    const observer = new ResizeObserver(() => placeRef.current())
    observer.observe(frame)
    return () => observer.disconnect()
  }, [marking, inner])
  useEffect(
    () => () => {
      quoteMarkRanges.delete(owner.current)
      paintQuoteMarks()
    },
    []
  )
  return (
    <>
      {spots.map(spot => (
        <button
          key={spot.n}
          className="quote-mark"
          style={{ left: spot.x, top: spot.y }}
          title={t('Quote {n}: add or change its comment', { n: spot.n })}
          aria-label={t('Quote {n}: add or change its comment', { n: spot.n })}
          onClick={() => onEdit(spot.n)}
        >
          {spot.n}
        </button>
      ))}
    </>
  )
}

/** Takes the chat in `container` back to its newest rows, following it again. */
export function revealLatest(container: HTMLElement | null) {
  showLatest(container)
}

/** A jump is opening a folded run (revealMessage): its head's click isn't kept as the reader's pick. */
let revealingRun = false

/** Scrolls to the message a card quoted and flashes it, drawing it first when a window left it out (rowWindow.ts). */
export function revealMessage(container: HTMLElement | null, key: string | undefined) {
  if (!container || !key) return
  const el = rowElement(container, key)
  if (!el) return
  // A step inside a folded run: the run opens, so the step is there to see. A jump's open isn't the reader's pick, so it isn't kept.
  if (el.matches('.step-run:not(.open)')) {
    revealingRun = true
    try {
      el.querySelector<HTMLElement>(':scope > .step-run-head')?.click()
    } finally {
      revealingRun = false
    }
  }
  el.scrollIntoView({ block: 'center', behavior: 'smooth' })
  el.classList.remove('flash')
  void el.offsetWidth
  el.classList.add('flash')
}

const PASSAGE_HIGHLIGHT = 'pinned-passage'
let passageTimer: ReturnType<typeof setTimeout> | null = null

/**
 * Scrolls to a pinned passage in its reply and marks it for a moment, as
 * the phone flashes it; a reply that no longer shows the passage gets the
 * whole reply's flash.
 */
export function revealPassage(container: HTMLElement | null, key: string | undefined, passage: string) {
  if (!container || !key) return
  const el = rowElement(container, key)
  const range = el ? passageRange(el, passage) : null
  if (!range) return revealMessage(container, key)
  const box = range.getBoundingClientRect()
  const frame = container.getBoundingClientRect()
  container.scrollTo({ top: container.scrollTop + box.top - frame.top - frame.height / 2 + box.height / 2, behavior: 'smooth' })
  const highlights = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights
  const Mark = (window as unknown as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight
  if (!highlights || !Mark) return
  highlights.set(PASSAGE_HIGHLIGHT, new Mark(range))
  if (passageTimer) clearTimeout(passageTimer)
  passageTimer = setTimeout(() => highlights.delete(PASSAGE_HIGHLIGHT), 2400)
}

/** The menu for text selected in a reply (right-click): Copy, Quote and Pin, as the phone's selection menu. */
function SelectionMenu({ at, items, onClose }: { at: { x: number; y: number }; items: MessageMenuItem[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const [place, setPlace] = useState(at)
  useLayoutEffect(() => {
    const box = ref.current?.getBoundingClientRect()
    if (!box) return
    setPlace({ x: Math.max(8, Math.min(at.x, window.innerWidth - box.width - 8)), y: Math.max(8, Math.min(at.y, window.innerHeight - box.height - 8)) })
  }, [at])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('mousedown', onClose)
    window.addEventListener('keydown', onKey)
    window.addEventListener('blur', onClose)
    return () => {
      window.removeEventListener('mousedown', onClose)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('blur', onClose)
    }
  }, [onClose])
  return (
    <div ref={ref} className="host-menu message-menu selection-menu" role="menu" style={{ left: place.x, top: place.y }} onMouseDown={e => e.stopPropagation()}>
      {items.map(item => (
        <button
          key={item.label}
          role="menuitem"
          onClick={() => {
            onClose()
            item.onSelect()
          }}
        >
          {item.label}
        </button>
      ))}
    </div>
  )
}

/** Words /undo gave back, for the draft: a message that quoted others gets its quotes back as chips, comments and all. */
export function prefillRequest(text: string, author: string): QuoteRequest {
  const quoted = parseQuotedMessage(text, author)
  return quoted
    ? ({ id: ++quoteIds, draft: quoted.message, quotes: quoted.quotes } as QuoteRequest)
    : ({ id: ++quoteIds, draft: text } as QuoteRequest)
}

/**
 * Floating quick-reply bar and inline comment popover for text selected in a reply or expanded report.
 * Selecting text (drag, double-click, triple-click, or keyboard) offers Reply (opens an inline comment box right at
 * the selection: Enter accumulates to the composer, Shift+Enter adds a newline, ⌘/Ctrl+Enter sends right away) and
 * Quote (one-click adds the quote chip to the composer).
 */
function SelectionQuickReply({
  author,
  text,
  rect,
  open,
  sendState,
  boundsEl,
  onOpen,
  onAdd,
  onSend,
  onClose
}: {
  author: string
  text: string
  rect: SelectionRect
  open: boolean
  sendState: QuoteSendState
  boundsEl: React.RefObject<HTMLDivElement | null>
  onOpen: () => void
  onAdd: (comment: string) => void
  onSend: (comment: string) => void
  onClose: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const [comment, setComment] = useState('')
  const canSend = sendState.enabled && (comment.trim().length > 0 || sendState.hasContent)
  const [place, setPlace] = useState<{ x: number; y: number }>(() => ({
    x: Math.max(8, rect.left),
    y: Math.max(8, rect.top - 40)
  }))

  const position = useCallback(() => {
    const box = ref.current?.getBoundingClientRect()
    if (!box) return
    const scrollerRect = boundsEl.current?.getBoundingClientRect()
    const head = boundsEl.current?.parentElement?.querySelector<HTMLElement>('.chat-head, header')
    const headBottom = head ? head.getBoundingClientRect().bottom + 4 : 0
    const topMargin = Math.max(8, scrollerRect ? Math.max(scrollerRect.top + 8, headBottom) : 60)
    const bottomLimit = scrollerRect && scrollerRect.bottom > topMargin + box.height ? scrollerRect.bottom - 8 : window.innerHeight - 8
    const centerX = rect.left + rect.width / 2 - box.width / 2
    const x = Math.max(8, Math.min(centerX, window.innerWidth - box.width - 8))
    const above = rect.top - box.height - 8
    const below = rect.bottom + 8
    const y = above >= topMargin ? above : Math.max(topMargin, Math.min(below, bottomLimit - box.height))
    setPlace({ x, y })
  }, [rect, boundsEl])

  useLayoutEffect(() => {
    position()
  }, [position, open])

  useEffect(() => {
    const onResize = () => {
      if (!open) onClose()
      else position()
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [open, onClose, position])

  useEffect(() => {
    if (!open) return
    const el = field.current
    if (!el) return
    el.focus({ preventScroll: true })
    el.setSelectionRange(el.value.length, el.value.length)
  }, [open])

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (ref.current && e.target instanceof Node && ref.current.contains(e.target)) return
      onClose()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [open, onClose])

  if (!open) {
    return (
      <div
        key="pill"
        ref={ref}
        className="selection-reply-pill"
        role="toolbar"
        aria-label={t('Selection actions')}
        style={{ left: place.x, top: place.y }}
        onMouseDown={e => {
          // Keep the DOM selection intact when clicking a pill button.
          e.preventDefault()
          e.stopPropagation()
        }}
      >
        <button type="button" className="selection-reply-btn primary-pill" aria-label={t('Reply to selection')} onClick={onOpen}>
          {t('Reply')}
        </button>
        <button type="button" className="selection-reply-btn" title={t('Add quote')} onClick={() => onAdd('')}>
          {t('Quote')}
        </button>
      </div>
    )
  }

  const mac = typeof window !== 'undefined' && window.conduit?.platform === 'darwin'
  return (
    <div
      key="popover"
      ref={ref}
      className="selection-reply-popover"
      role="dialog"
      aria-modal="true"
      aria-label={t('Reply to selection')}
      style={{ left: place.x, top: place.y }}
      onMouseDown={e => e.stopPropagation()}
    >
      <div className="selection-reply-head">
        <span className="reply-chip-name">{t('Replying to {name}', { name: author })}</span>
        <button type="button" className="staged-remove" aria-label={t('Cancel')} onClick={onClose}>
          <Icon name="close" />
        </button>
      </div>
      <blockquote className="selection-reply-quote" title={text}>{excerpt(text, 160)}</blockquote>
      <textarea
        ref={field}
        className="selection-reply-input"
        rows={2}
        value={comment}
        placeholder={t('Add a comment (optional)')}
        aria-label={t('Comment on selection')}
        onChange={e => setComment(e.target.value)}
        onKeyDown={e => {
          if (e.nativeEvent.isComposing) return
          if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            onClose()
            return
          }
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault()
            e.stopPropagation()
            if (canSend) onSend(comment)
            else onAdd(comment)
            return
          }
          if (e.key === 'Enter' && !e.shiftKey && !e.altKey) {
            e.preventDefault()
            e.stopPropagation()
            onAdd(comment)
          }
        }}
      />
      <div className="selection-reply-foot">
        <span className="selection-reply-hint">
          {!canSend ? t('Enter adds') : mac ? t('Enter adds · ⌘ Enter sends') : t('Enter adds · Ctrl Enter sends')}
        </span>
        <div className="selection-reply-actions">
          <button type="button" className="secondary" onClick={() => onAdd(comment)}>
            {t('Add')}
          </button>
          <button type="button" className="primary" disabled={!canSend} onClick={() => onSend(comment)}>
            {t('Send')}
          </button>
        </div>
      </div>
    </div>
  )
}

let quoteIds = 0
/** A fresh quote request. */
export function quoteRequest(content: { text: string } | { reply: ReplyReference; quiet?: true; sendNow?: true } | { draft: string } | { insert: string }): QuoteRequest {
  return { id: ++quoteIds, ...content } as QuoteRequest
}

const MEDIA_ICONS: Record<ReturnType<typeof mediaKind>, IconName> = { image: 'image', audio: 'audio', video: 'video', file: 'file' }

/**
 * A file Hermes delivered (`MEDIA:`) or a message named (`@file:`): its name,
 * with the full path on hover. Open shows it in the viewer, as the phone's
 * card opens it; a page also opens in the browser (desktop#554).
 */
export function FileCard({ path, label, link }: { path: string; label?: string; link?: boolean }) {
  const profile = useContext(PictureProfile)
  const [audio, setAudio] = useState<'loading' | 'failed' | { src: string } | null>(null)
  const [saving, setSaving] = useState(false)
  const [viewing, setViewing] = useState(false)
  // The copy a Play is playing from, by its ticket: another file in this block's place, the card going, or the sound
  // failing stops it, and lets the copy go back to the six kept (desktop#2546).
  const playing = useRef<string | null>(null)
  const name = label || (link ? path : baseName(path))
  const folder = path.slice(0, Math.max(0, path.length - baseName(path).length)).replace(/[\\/]+$/, '')
  const kind = mediaKind(path)
  const page = viewerKind(path) === 'page'
  /** Lets go of the copy this card's sound was played from. */
  const letGo = () => {
    if (playing.current) window.conduit.cancelViewHostFile(playing.current)
    playing.current = null
  }
  const play = async () => {
    setAudio('loading')
    const ticket = crypto.randomUUID()
    playing.current = ticket
    let answer: { url: string } | { error: string }
    try {
      // Played from the same host copy Open gets: a file served from the host's download stream, which seeks and
      // takes files past the data URL's 16 MB cap, with an older host's data URL as the copy's fallback. The phone's
      // MEDIA: sound cards play the same way (hermes-conduit's file card ruling).
      answer = await window.conduit.viewHostFile(path, profile, ticket)
    } catch {
      if (playing.current !== ticket) return
      playing.current = null
      setAudio('failed')
      return
    }
    if (playing.current !== ticket) {
      // Another press or file took this one's place: its copy is nobody's now.
      window.conduit.cancelViewHostFile(ticket)
      return
    }
    if ('url' in answer) setAudio({ src: answer.url })
    else {
      playing.current = null
      setAudio('failed')
    }
  }
  const download = async () => {
    setSaving(true)
    try {
      sayIfFailed(await saveHostFile(path, profile))
    } finally {
      setSaving(false)
    }
  }
  const closeViewer = useCallback(() => setViewing(false), [])
  // A streaming reply can put another file in this block's place: its viewer and its sound don't follow, and the copy
  // still on its way or being played is let go.
  useEffect(() => {
    setViewing(false)
    setAudio(null)
    letGo()
  }, [path])
  useEffect(
    () => () => {
      letGo()
    },
    []
  )
  return (
    <div className="file-card" title={path}>
      <div className="file-card-row">
        <span className="file-icon">
          <Icon name={link ? 'link' : MEDIA_ICONS[kind]} />
        </span>
        <span className="file-body">
          <span className="file-name">{name}</span>
          {!link && folder ? <span className="file-path">{folder}</span> : null}
        </span>
        {link ? null : (
          <span className="file-actions">
            {kind === 'audio' && viewedType(path) !== null && (audio === null || audio === 'failed') ? (
              <button className="secondary" onClick={() => void play()}>
                {t('Play')}
              </button>
            ) : null}
            <button className="secondary" onClick={() => setViewing(true)}>
              {t('Open')}
            </button>
            {page ? (
              <button className="secondary" onClick={() => void openPageInBrowser(path, profile)}>
                {t('Open in Browser')}
              </button>
            ) : null}
            <button className="secondary" disabled={saving} onClick={() => void download()}>
              {t('Download')}
            </button>
          </span>
        )}
      </div>
      {audio === 'loading' ? <span className="meta">{t('Loading…')}</span> : null}
      {audio === 'failed' ? <span className="meta error-text">{t("Couldn't open this file")}</span> : null}
      {audio && typeof audio === 'object' ? (
        <audio
          className="file-audio"
          controls
          autoPlay
          src={audio.src}
          onError={() => {
            letGo()
            setAudio('failed')
          }}
        />
      ) : null}
      {viewing ? (
        <FileViewer file={{ path, profile, saving, onDownload: () => void download() }} name={name} onClose={closeViewer} />
      ) : null}
    </div>
  )
}

/**
 * A sent message's file, by its name (a long paste as "Pasted text"). A click
 * opens it in the viewer, as the phone's chip opens it in Quick Look: from
 * the bytes still here for one this window just sent, otherwise read from the
 * host, with Download. A folder, a picture that wouldn't load and a bare name
 * with no chat folder to find it in stay a name. One Hermes named from the
 * chat's folder is found on the host first, or its read would fail
 * (hermes-conduit 5111), one in that folder itself by its bare name too (5366).
 */
export function FileChip({ attachment: a }: { attachment: Attachment }) {
  const profile = useContext(PictureProfile)
  const links = useContext(FileLinks)
  const [viewing, setViewing] = useState(false)
  // Kept with the name it was found for: the chip outlives a sent row turning into its stored one.
  const [found, setFound] = useState<{ value: string; path: string } | null>(null)
  const path = found?.value === a.value ? found.path : a.value
  const [saving, setSaving] = useState(false)
  const closeViewer = useCallback(() => setViewing(false), [])
  const name = displayName(baseName(a.value))
  const label = (
    <>
      <Icon name={a.kind === 'image' ? 'image' : 'file'} />
      <span>{name}</span>
    </>
  )
  if (a.kind !== 'file' || !(a.staged || namesHostFile(a.value) || (links && a.value.trim()))) {
    return (
      <span className="chip" title={a.value}>
        {label}
      </span>
    )
  }
  const open = async () => {
    if (!a.staged && namedFromChatFolder(a.value)) {
      setFound({ value: a.value, path: links ? await links.locate(a.value) : sentFileWithoutFolder(a.value) })
    }
    setViewing(true)
  }
  const download = async () => {
    setSaving(true)
    try {
      sayIfFailed(await saveHostFile(path, profile))
    } finally {
      setSaving(false)
    }
  }
  return (
    <>
      <button className="chip" title={t('Open {name}', { name })} onClick={() => void open()}>
        {label}
      </button>
      {/* FileViewer portals itself (OverWindow). */}
      {viewing ? (
        <FileViewer
          file={a.staged ? { staged: a.staged } : { path, profile, saving, onDownload: () => void download() }}
          name={name}
          onClose={closeViewer}
        />
      ) : null}
    </>
  )
}

/** A sent picture on the host, its name while it loads or if it won't. */
function SentPicture({ attachment: a }: { attachment: Attachment }) {
  const source = chatSource(a.value, baseName(a.value), useContext(PictureProfile), useContext(FileLinks))
  const src = usePicture(source)
  return src ? <PictureImage src={src} name={source.name} source={source} /> : <FileChip attachment={a} />
}

/**
 * A message's attachments: its pictures first, two or more as one mosaic
 * (desktop#1161), then its files and links as chips.
 */
export function AttachmentChips({ attachments }: { attachments: Attachment[] }) {
  const profile = useContext(PictureProfile)
  const links = useContext(FileLinks)
  const pictures = attachments.filter(a => a.kind === 'image')
  const rest = attachments.filter(a => a.kind !== 'image')
  const mosaic = pictures.length > 1
  return (
    <div className="attachments">
      {mosaic ? (
        <PictureMosaic
          className="sent-mosaic"
          pictures={pictures.map(a =>
            a.preview ? pictureFrom(a.preview, baseName(a.value)) : chatSource(a.value, baseName(a.value), profile, links)
          )}
        />
      ) : (
        pictures.map((a, i) =>
          a.preview ? (
            <PictureImage key={i} src={a.preview} name={baseName(a.value)} />
          ) : (
            <SentPicture key={i} attachment={a} />
          )
        )
      )}
      {mosaic && rest.length ? <span className="attachments-break" /> : null}
      {rest.map((a, i) =>
        a.kind === 'url' ? (
          <a key={i} className="chip" href={a.value} target="_blank" rel="noreferrer" title={a.value}>
            <Icon name="link" />
            <span>{a.value.replace(/^https?:\/\//, '')}</span>
          </a>
        ) : (
          <FileChip key={i} attachment={a} />
        )
      )}
    </div>
  )
}

/** The picture a step looked at (lookedAt.ts), read once its step is open and on screen; a web one is only linked to. */
function LookedAtPicture({ picture }: { picture: string }) {
  const [seenRef, seen] = useSeen<HTMLDivElement>()
  const web = isWebPicture(picture)
  const source = gatewaySource(picture, baseName(picture), useContext(PictureProfile))
  const src = usePicture(source, seen && !web)
  if (web)
    return (
      <a className="chip" href={picture} target="_blank" rel="noreferrer" title={picture}>
        <Icon name="link" />
        <span>{picture.replace(/^https?:\/\//i, '')}</span>
      </a>
    )
  return (
    <div ref={seenRef} className="looked-at">
      {src ? (
        <PictureImage src={src} name={source.name} title={picture} className="reply-picture" source={source} />
      ) : (
        <span className="meta">{src === null && seen ? t('Picture unavailable') : t('Loading…')}</span>
      )}
    </div>
  )
}

/** A run of a reply's `MEDIA:` pictures as one mosaic; a picture a plugin's own tool made is drawn by that plugin. */
function ReplyPictures({ paths }: { paths: { path: string; name: string }[] }) {
  const claims = useSyncExternalStore(listenToolMediaClaims, toolMediaClaimsNow, toolMediaClaimsNow)
  return claims.length ? <ClaimedPictures paths={paths} /> : <Mosaic paths={paths} />
}

const listenToolMediaClaims = (change: () => void) => $toolMediaClaims.listen(change)
const toolMediaClaimsNow = () => $toolMediaClaims.get()

/** The run with each picture a plugin claims drawn on its own, the pictures between them as mosaics. */
function ClaimedPictures({ paths }: { paths: { path: string; name: string }[] }) {
  const { claims, chat, key, owned } = useToolMediaScope()
  // Each picture's claim is looked for once per run and chat, not again on every draw of the same reply (a nit in #1564).
  const [items, profile, sessionId] = useMediaChatParts(chat, key)
  // Each streaming frame hands a new `paths` array for the same pictures: keyed by their paths, the scan waits for a
  // real change (issue 1818's review).
  const pathsKey = paths.map(each => each.path).join('\u0000')
  const claimed = useMemo(
    () => paths.map(each => !!toolMediaFor({ claims, chat: chat && items && { items, profile: chat.profile, sessionId }, key, owned }, each.path)),
    // `chat` itself is read only for what the parts name.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [claims, items, profile, sessionId, key, owned, pathsKey]
  )
  if (!claimed.some(Boolean)) return <Mosaic paths={paths} />
  const runs: { claimed: boolean; paths: { path: string; name: string }[] }[] = []
  paths.forEach((each, i) => {
    const last = runs[runs.length - 1]
    if (last && !claimed[i] && !last.claimed) last.paths.push(each)
    else runs.push({ claimed: claimed[i]!, paths: [each] })
  })
  return (
    <>
      {runs.map((run, i) =>
        run.claimed ? (
          <PluginToolMedia key={`${i}:${run.paths[0]!.path}`} path={run.paths[0]!.path} fallback={<GatewayPicture path={run.paths[0]!.path} name={run.paths[0]!.name} className="reply-picture" fallback={<FileCard path={run.paths[0]!.path} />} />} />
        ) : run.paths.length > 1 ? (
          <Mosaic key={`${i}:${run.paths[0]!.path}`} paths={run.paths} />
        ) : (
          <GatewayPicture key={`${i}:${run.paths[0]!.path}`} path={run.paths[0]!.path} name={run.paths[0]!.name} className="reply-picture" fallback={<FileCard path={run.paths[0]!.path} />} />
        )
      )}
    </>
  )
}

function Mosaic({ paths }: { paths: { path: string; name: string }[] }) {
  return <PictureMosaic className="reply-mosaic" pictures={useGatewaySources(paths)} />
}

/** A reply's Markdown, with each `MEDIA:` file as a card where the tag stood. */
export const Reply = memo(function Reply({
  text,
  streaming = false,
  boards
}: {
  text: string
  streaming?: boolean
  /** The boards its `::conduit-board` lines place, drawn where the lines are (boards.ts placeBoards). */
  boards?: readonly PlacedBoard[]
}) {
  // Its links to its work become cards under it, and Hermes' references to chats links to them (workLinks).
  const links = useContext(WorkLinks)
  // Only where a card can open its chat: elsewhere (a chat beside, a window, a room) the reply stays as written.
  const split = useMemo(() => (links ? splitWorkLinks(text, link => workLinkTarget(link, links.item(link.ref))) : null), [text, links])
  const shown = useMemo(() => {
    const words = split ? split.text : text
    if (!links) return words
    const referred = linkSessionRefs(words, links.titleOf, t('Open chat'))
    return links.chatOf ? linkNamedRefs(referred, links.chatOf) : referred
  }, [split, text, links])
  const boardIds = boards?.map(board => board.id).join(' ') ?? ''
  const blocks = useMemo(() => joinReplyPictures(splitReply(shown, boardIds ? new Set(boardIds.split(' ')) : undefined)), [shown, boardIds])
  // While it streams, its markdown parses in blocks, only the open last one again per delta (desktop#198).
  const Text = streaming ? StreamingMarkdown : Markdown
  // A plugin's directive card hears its chat and whether this reply still streams (PluginDirective).
  const chat = useContext(DirectivePlace)
  const place = useMemo(() => ({ sessionId: chat.sessionId, streaming }), [chat.sessionId, streaming])
  const livePageKeys = livePageBlockKeys(blocks)
  return (
    <DirectivePlace.Provider value={place}>
      {blocks.map((block, i) =>
        block.kind === 'markdown' ? (
          <Text key={i} text={block.text} />
        ) : block.kind === 'board' ? (
          <PlacedBoardView key={block.id} board={boards?.find(board => board.id === block.id)} />
        ) : block.kind === 'card' ? (
          // Keyed by which of the reply's cards it is, so one still being written stays mounted, its values with it.
          <ReplyCardView key={`card:${blocks.slice(0, i).filter(before => before.kind === 'card').length}`} markup={block.markup} complete={block.complete || !streaming} />
        ) : block.kind === 'preview' ? (
          <PagePreview key={i} path={block.path} name={baseName(block.path)} fallback={<FileCard path={block.path} />} />
        ) : block.kind === 'livePage' ? (
          // Keyed by the page, not its place: a block streaming in above it
          // shifts its index, and a new key would mount it again, reading the
          // page and reloading its frame mid-reply (issue 1814).
          <LivePageCard key={livePageKeys[i]} page={block} />
        ) : block.kind === 'page' ? (
          <ReplyPage key={i} html={block.html} ready={block.complete || !streaming} />
        ) : block.kind === 'pictures' ? (
          <ReplyPictures key={i} paths={block.paths} />
        ) : mediaKind(block.path) === 'image' ? (
          // A file a plugin's own tool made is drawn by that plugin (PluginToolMedia); the rest as Conduit draws them.
          <PluginToolMedia
            key={i}
            path={block.path}
            fallback={<GatewayPicture path={block.path} name={block.alt || baseName(block.path)} className="reply-picture" fallback={<FileCard path={block.path} label={block.alt} />} />}
          />
        ) : (
          <PluginToolMedia key={i} path={block.path} fallback={<FileCard path={block.path} label={block.alt} />} />
        )
      )}
      {split ? (
        <div className="work-links">
          {split.links.map(link => (
            <WorkLinkCard key={link.ref} link={link} />
          ))}
        </div>
      ) : null}
    </DirectivePlace.Provider>
  )
}, sameReply)

/** A reply redraws for its words or its boards, not for a new list of the same boards. */
function sameReply(a: { text: string; streaming?: boolean; boards?: readonly PlacedBoard[] }, b: typeof a): boolean {
  return a.text === b.text && a.streaming === b.streaming && sameBoards(a.boards, b.boards)
}

/** A board where its reply's line placed it; its follow-ups go under the reply. Kept while the reply streams (desktop#542). */
const PlacedBoardView = memo(
  function PlacedBoardView({ board }: { board?: PlacedBoard }) {
    return board ? <BoardView board={board.board} /> : null
  },
  (a, b) => a.board?.board === b.board?.board
)

/** When a message was sent: the time today, with its day before that (sentTime.ts, issue 1205). */
export function clock(ms?: number): string {
  return sentTime(ms)
}

/**
 * The one other writer of a gateway direct message (state/inboundDMAuthor), as the chat shows
 * them: their name — that bot's title when the name is one of the gateway's bots — and its face
 * when it is, their initial when it isn't. The name alone: which platform the chat came from is
 * the chat list's to say, once.
 */
export interface InboundAuthor {
  name: string
  face?: (moving: boolean) => React.ReactNode
}

interface ItemProps {
  newest?: boolean
  /** Settings > Chat > Show reply speed: this reply's tokens per second, beside its time. */
  speed?: number
  /** Settings > Chat > Show provider: who an aggregator such as OpenRouter sent it to, after its speed. */
  servedBy?: string
  /** This reply answers a turn Hermes took on its own (Predictive follow-ups). */
  followedUp?: boolean
  item: TranscriptItem
  /** Who answers in this chat, for "Replying to". */
  author: string
  /** The answering bot's face heading each reply with its name, as on the phone, moving on the newest one. */
  face?: (moving: boolean) => React.ReactNode
  onQuote?: (request: QuoteRequest) => void
  /** The card's click for a quote, when the quoted reply is loaded. */
  jump: (quote: string, before: string) => (() => void) | undefined
  /** ⋯'s Retry, on the newest reply while it answers the last message sent. */
  onRetry?: () => void
  /** ⋯'s Edit and resend on this message of yours. */
  onEdit?: () => void
  /** A board's follow-up, sent as the user's message: on the last turn's last board. */
  onFollowUp?: (text: string) => void
  /** On a reply: the boards its `::conduit-board` lines place, drawn where the lines are. */
  boards?: readonly PlacedBoard[]
  /** On a reply: the follow-ups of the board it placed, while that is the last turn's last board. */
  followUps?: string[]
  /** ⋯'s Show thinking or Hide thinking, on a reply while Thinking is On request. */
  thinkingToggle?: { label: string; onSelect: () => void }
  /** Settings > Chat > Open tool cards is Always. */
  expandTools?: boolean
  /** Settings > Chat > Open thinking, and whether the item's turn is still going (While running opens it). */
  openThinking?: ThinkingOpen
  live?: boolean
  /** A saved call's card opens its transcript. */
  onOpenCall?: (callId: string) => void
  /** ⋯'s Pin reply or Unpin reply. */
  pinToggle?: { label: string; onSelect: () => void }
  /** The bots, for a teammate's name on its messages. */
  teammates?: { name: string; title: string }[]
  /** The teammate this reply answers: folded under "Replied to Atlas", since it isn't for the user. */
  repliedTo?: string
  /** Who wrote this row, on a gateway DM's inbound row alone; the operator's rows draw as before. */
  inboundAuthor?: InboundAuthor
  /** React on a reply Hermes can address now; the chips show either way. */
  onReact?: (emoji: string | null) => void
  /** ⋯'s Branch: a new chat with the turns through this reply. */
  onBranch?: () => void
}

/** A reply's Copy and ⋯, with Read Aloud (Stop reading response while it plays). */
const outcomeLabel = (outcome: DelegationEntry['outcome']) =>
  outcome === 'completed' ? t('Completed') : outcome === 'incomplete' ? t('Incomplete') : outcome === 'stopped' ? t('Interrupted') : t('Failed')
const outcomeMark = { completed: '✓', incomplete: '⚠', stopped: '■', failed: '✕' }

/** Background agents finished, after the phone's DelegationReportCard: each agent's goal and how it ended; Show all opens their results. */
function DelegationCard({ title, entries, at }: { title: string; entries: DelegationEntry[]; at?: number }) {
  const [open, setOpen] = useState(false)
  const shown = open ? entries : entries.slice(0, 6)
  return (
    <div className="delegation-card">
      <div className="delegation-head">
        <span className="review-label">{t('System')}</span>
        <span className="spacer" />
        {at ? <span className="meta">{clock(at)}</span> : null}
      </div>
      <div className="delegation-title">
        <strong>{title}</strong>
        <span className="spacer" />
        <button className="link" aria-expanded={open} onClick={() => setOpen(o => !o)}>
          {open ? t('Show less') : t('Show all')}
        </button>
      </div>
      <ul>
        {shown.map(entry => {
          const time = entry.duration != null ? `${entry.duration < 10 ? entry.duration.toFixed(1) : Math.round(entry.duration)}s` : null
          const caption =
            entry.outcome === 'completed' ? (time ?? outcomeLabel(entry.outcome)) : [outcomeLabel(entry.outcome), time].filter(Boolean).join(' · ')
          return (
            <li key={entry.number} className={`delegation-entry ${entry.outcome}`}>
              <div className="delegation-line">
                <span className="delegation-mark" aria-hidden="true">
                  {outcomeMark[entry.outcome]}
                </span>
                <span className={open ? 'delegation-goal' : 'delegation-goal folded'}>{entry.goal || t('Delegate agent')}</span>
                <span className="meta">{caption}</span>
              </div>
              {open && entry.result ? (
                <div className="delegation-result">
                  <Markdown text={entry.result} />
                </div>
              ) : null}
            </li>
          )
        })}
      </ul>
      {!open && entries.length > 6 ? <span className="meta">{t('{count} more', { count: String(entries.length - 6) })}</span> : null}
    </div>
  )
}

/** A voice call saved with this chat, where it started, after the phone's VoiceCallMarkerCard. */
function CallCard({ startedAt, endedAt, onOpen }: { startedAt: number; endedAt: number; onOpen?: () => void }) {
  const length = callLength(endedAt - startedAt)
  return (
    <button
      className="call-card"
      onClick={onOpen}
      disabled={!onOpen}
      aria-label={`${t('Voice call')}, ${length}, ${t('Started {time}', { time: clock(startedAt) })}`}
    >
      <span className="call-card-icon" aria-hidden="true">
        <Icon name="phone" />
      </span>
      <span className="call-card-text">
        <strong>{t('Voice call')}</strong>
        <span className="meta">{t('{duration} · Open transcript', { duration: length })}</span>
      </span>
      <span className="call-card-time">{clock(startedAt)}</span>
      <Icon name="chevron" />
    </button>
  )
}

/**
 * A card's folded text drawn as its markdown, after the phone's BotWorkLook.rendered (issue desktop#785):
 * a heading at the text's size, marks and links drawn, never the raw `###` or `**`. It stops at `lines`
 * lines, fading out its last when there is more.
 */
function FoldedMarkdown({ text, lines }: { text: string; lines: number }) {
  const ref = useRef<HTMLDivElement>(null)
  const [cut, setCut] = useState(false)
  useLayoutEffect(() => {
    const box = ref.current
    if (!box) return
    const measure = () => setCut(box.scrollHeight > box.clientHeight + 1)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(box)
    return () => observer.disconnect()
  }, [text])
  return (
    // Inert: Show all is the card's one control, so a link clipped out of sight never takes focus.
    <div ref={ref} className={cut ? 'folded-markdown cut' : 'folded-markdown'} style={{ '--folded-lines': lines } as CSSProperties} inert>
      <Markdown text={text} />
    </div>
  )
}

/** A scheduled job's report the bot was only shown, after the phone's CronReportCard: folded to a preview, Show all opens it. */
export function CronReportCard({ rowKey, job, report, acted, at }: { rowKey: string; job: string; report: string; acted?: boolean; at?: number }) {
  // Settings > Chat > Open reports in full sets where it starts; Show all and Show less still fold one.
  const opensInFull = useCronReportsOpenInFull()
  const [tapped, setTapped] = useState<boolean | null>(null)
  const open = tapped ?? opensInFull
  const shown = useMemo(() => cronReportMediaTags(report), [report])
  const folded = useMemo(() => cronReportPreview(report), [report])
  // A report the bot acts on has its reply right below: folded, it is one line naming the turn's trigger (notifier issue 1225).
  const oneLine = acted && !open
  // In the chat's own voice, a bot's in its Bot Chat, as the replies around it are read.
  const read = useReadAloud(rowKey, () => reportSpoken(job, cronReportWords(report)), useContext(PictureProfile))
  // The one line has no Stop.
  useEffect(() => {
    if (oneLine) stopReadingOf(rowKey)
  }, [oneLine, rowKey])
  const meta = `${t('Scheduled job report')}${at ? ` · ${clock(at)}` : ''}`
  return (
    <div className={oneLine ? 'cron-report one-line' : 'cron-report'} data-key={rowKey}>
      <div className="cron-report-head">
        <Icon name="clock" />
        <strong>{job}</strong>
        {oneLine ? <span className="meta">{meta}</span> : null}
        <span className="spacer" />
        {report ? (
          <button className="link" aria-expanded={open} onClick={() => setTapped(!open)}>
            {open ? t('Show less') : t('Show all')}
          </button>
        ) : null}
      </div>
      {oneLine ? null : (
        <>
          {report ? <div className="cron-report-body" data-quote-source={open ? rowKey : undefined}>{open ? <Reply text={shown} /> : <FoldedMarkdown text={folded} lines={6} />}</div> : null}
          <div className="cron-report-foot">
            <span className="meta">{meta}</span>
            {report ? <ReportReadButton read={read} /> : null}
          </div>
          <ReadProblem problem={read.problem} />
        </>
      )}
    </div>
  )
}

/**
 * An event a bot's rule brought to its Bot Chat (Edit Bot > Events), after the phone's ConnectorEventCard: who sent
 * it, where, its headline and the sender's words. The words are outside content, so they show as plain text, never
 * as Markdown. One that woke the bot has its reply right below, so folded it is one line, as a report it acts on is.
 * A webhook event's link (its issue or pull request) opens in the browser, a web page only.
 */
export function ConnectorEventCard({ event, at }: { event: ConnectorEvent; at?: number }) {
  const [open, setOpen] = useState(false)
  const oneLine = event.woke && !open
  const byline = eventByline(event) || event.source
  const meta = `${byline}${at ? ` · ${clock(at)}` : ''}`
  return (
    <div className={oneLine ? 'cron-report one-line' : 'cron-report'}>
      <div className="cron-report-head">
        <Icon name={event.source === 'Webhook' || event.source === 'MCP' ? 'bolt' : 'envelope'} />
        <strong>{event.rule}</strong>
        {oneLine ? <span className="meta">{meta}</span> : null}
        <span className="spacer" />
        {event.words || event.woke ? (
          <button className="link" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? t('Show less') : t('Show all')}
          </button>
        ) : null}
      </div>
      {oneLine ? null : (
        <>
          {event.headline ? <strong className="connector-event-headline">{event.headline}</strong> : null}
          {event.words ? <div className={open ? 'cron-report-body connector-event-words' : 'cron-report-body connector-event-words folded'}>{event.words}</div> : null}
          {event.link ? (
            <a className="link connector-event-link" href={event.link} target="_blank" rel="noreferrer">
              {t('Open {name}', { name: new URL(event.link).hostname })}
            </a>
          ) : null}
          <span className="meta">{meta}</span>
        </>
      )}
    </div>
  )
}

/**
 * A one-way handoff another bot's chat passed to this Bot Chat (its visible entry), or the receipt the source
 * chat shows for it (W13, notifier work_handoff.py). Its body is Markdown, with `@image:`/`@file:` reference
 * lines drawn as the file or picture, and its chat links tappable, as a report's are.
 */
export function HandoffNoteCard({ note, at }: { note: HandoffItem; at?: number }) {
  const shown = useMemo(() => cronReportMediaTags(note.body), [note.body])
  return (
    <div className="cron-report">
      <div className="cron-report-head">
        <Icon name={note.isReceipt ? 'check' : 'send'} />
        <strong>{note.title}</strong>
        <span className="spacer" />
        {at ? <span className="meta">{clock(at)}</span> : null}
      </div>
      {shown ? (
        <div className="cron-report-body">
          <Reply text={shown} />
        </div>
      ) : null}
    </div>
  )
}

/** A result this long starts folded; a shorter one is read where it lands. */
const RESULT_FOLDS_AT = 1500

/** A finished workstream's result in its Bot Chat, after the phone's WorkResultCard: which one, what it found, and its chat a click away. */
export function WorkResultCard({ note, at, rowKey }: { note: WorkResultItem; at?: number; rowKey?: string }) {
  const long = note.body.length > RESULT_FOLDS_AT
  const [open, setOpen] = useState(!long)
  return (
    <div className="cron-report" data-key={rowKey}>
      <div className="cron-report-head">
        <Icon name="check" />
        <strong>{t('{ref} finished', { ref: note.ref })}</strong>
        {note.title ? <span className="meta work-result-title">{note.title}</span> : null}
        <span className="spacer" />
        {long ? (
          <button className="link" aria-expanded={open} onClick={() => setOpen(o => !o)}>
            {open ? t('Show less') : t('Show all')}
          </button>
        ) : null}
      </div>
      <div className="cron-report-body" data-quote-source={open ? rowKey : undefined}>{open ? <Reply text={note.body} /> : <FoldedMarkdown text={note.body} lines={6} />}</div>
      {at ? <span className="meta">{clock(at)}</span> : null}
    </div>
  )
}

/**
 * A workstream's brief from the bot coordinating it, or what the bot passed on after it (`followUp`), after the
 * phone's WorkstreamBriefCard: the task folded to a few lines, Show all opens it.
 */
export function BriefCard({ bot, task, words, followUp, answer, at }: { bot: string; task: string; words?: string; followUp?: boolean; answer?: boolean; at?: number }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="cron-report brief-card">
      <div className="cron-report-head">
        <strong className="brief-from">{answer ? t('{bot} answered', { bot }) : followUp ? t('{bot} passes on', { bot }) : t('Brief from {bot}', { bot })}</strong>
        <span className="spacer" />
        <button className="link" aria-expanded={open} onClick={() => setOpen(o => !o)}>
          {open ? t('Show less') : t('Show all')}
        </button>
      </div>
      <div className="cron-report-body">{open ? <Markdown text={task} /> : <FoldedMarkdown text={task} lines={3} />}</div>
      {words ? <span className={open ? 'meta' : 'meta brief-words'}>{t('For: “{words}”', { words })}</span> : null}
      {at ? <span className="meta">{clock(at)}</span> : null}
    </div>
  )
}

function ReplyActions({
  stamp,
  messageKey,
  text,
  menu,
  react
}: {
  /** The reply's time and speed, always shown, ahead of the buttons that show on hover. */
  stamp?: React.ReactNode
  messageKey: string
  text: string
  menu: MessageMenuItem[]
  react?: ReactControls
}) {
  const read = useReadAloud(messageKey, () => text, useContext(PictureProfile))
  return (
    <>
      <div className="reply-foot">
        {stamp}
        <MessageActions copy={copyableReply(text)} menu={menu} react={react} read={read} />
      </div>
      <ReadProblem problem={read.problem} />
    </>
  )
}

/**
 * Items redraw only when what they show changes (desktop#197): a streaming
 * delta changes the last item, and every other one is skipped. The
 * Transcript hands them callbacks that keep one identity and read its
 * latest state, so only whether each is offered, and the labels, count.
 */
const offered = (a: unknown, b: unknown) => !a === !b
function sameItemProps(a: ItemProps, b: ItemProps): boolean {
  return (
    a.item === b.item &&
    a.author === b.author &&
    a.followedUp === b.followedUp &&
    a.expandTools === b.expandTools &&
    a.openThinking === b.openThinking &&
    a.live === b.live &&
    a.repliedTo === b.repliedTo &&
    a.inboundAuthor?.name === b.inboundAuthor?.name &&
    a.inboundAuthor?.face === b.inboundAuthor?.face &&
    a.jump === b.jump &&
    a.face === b.face &&
    a.newest === b.newest &&
    a.speed === b.speed &&
    a.servedBy === b.servedBy &&
    sameBoards(a.boards, b.boards) &&
    a.followUps === b.followUps &&
    sameTeammates(a.teammates, b.teammates) &&
    a.thinkingToggle?.label === b.thinkingToggle?.label &&
    a.pinToggle?.label === b.pinToggle?.label &&
    offered(a.onQuote, b.onQuote) &&
    offered(a.onRetry, b.onRetry) &&
    offered(a.onEdit, b.onEdit) &&
    offered(a.onFollowUp, b.onFollowUp) &&
    offered(a.onOpenCall, b.onOpenCall) &&
    offered(a.onReact, b.onReact) &&
    offered(a.onBranch, b.onBranch)
  )
}
/** The newest item's key, past the steps of a turn that has said nothing yet. */
function newestBeforeSteps(items: TranscriptState['items']): string | undefined {
  let at = items.length - 1
  while (at >= 0 && items[at]!.kind === 'tool') at--
  return items[at]?.key
}
const sameTeammates = (a: ItemProps['teammates'], b: ItemProps['teammates']) =>
  a === b || (!!a && !!b && a.length === b.length && a.every((x, i) => x.name === b[i]!.name && x.title === b[i]!.title))

const Item = memo(function Item({
  item,
  author,
  face,
  newest,
  onQuote,
  jump,
  onRetry,
  onEdit,
  onFollowUp,
  boards,
  followUps,
  thinkingToggle,
  expandTools,
  openThinking,
  live,
  onOpenCall,
  followedUp,
  pinToggle,
  teammates,
  repliedTo,
  inboundAuthor,
  onReact,
  onBranch,
  speed,
  servedBy
}: ItemProps) {
  // A thought or a tool card opened or closed by hand stays so for the chat (foldChoices).
  const foldChat = useFoldChat()
  switch (item.kind) {
    case 'user': {
      // A teammate's delivery: a note with its name, what it said one click away.
      const teammate = inbound(item.text)
      if (teammate)
        return (
          <details className="teammate-note" data-key={item.key}>
            <summary>
              <Icon name="bots" />
              {t('Message from {name}', { name: teammateName(teammate.handle, teammates, teammate.sender) })}
              <span className="time">{clock(item.at)}</span>
            </summary>
            {teammate.body ? <Reply text={teammate.body} /> : null}
          </details>
        )
      const parts = parsePartsEnvelope(item.text)
      const envelope = parts ? null : parseReplyEnvelope(item.text)
      const words = parts ? parts.message : envelope ? envelope.message : item.text
      // Copy and Edit and resend keep the comments: a message can be comments alone.
      const written = parts ? [...parts.parts.map(p => p.comment), parts.message].filter(w => w.trim()).join('\n\n') : words
      const voice = parseVoiceMessage(words)
      // A voice message's audio is the message itself, not a file beside it.
      const files = voice ? item.attachments?.filter(a => !baseName(a.value).includes(VOICE_FILE_PREFIX)) : item.attachments
      return (
        <div className={`user${item.pending ? ' pending' : ''}`} data-key={item.key}>
          {/* Who wrote it, when the gateway brought it into a direct message: the bubble itself
              is unchanged, as on the phone — this labels the row, it doesn't redraw the chat. */}
          {inboundAuthor ? (
            <span className="inbound-author">
              {inboundAuthor.face?.(false) ?? (
                <span className="reply-mark" aria-hidden="true">
                  {[...inboundAuthor.name.trim()][0]?.toUpperCase() || '?'}
                </span>
              )}
              <span className="reply-name" role="heading" aria-level={3}>{inboundAuthor.name}</span>
            </span>
          ) : (
            // Not drawn: a screen reader's heading keys go from message to message, and this says whose it is.
            <span className="sr-only message-by" role="heading" aria-level={3}>
              {t('You')}
            </span>
          )}
          {envelope ? <QuotedCard name={author} quote={envelope.quote} onJump={jump(envelope.quote, item.key)} /> : null}
          {parts ? <QuotedParts name={author} parts={parts.parts} onJump={quote => jump(quote, item.key)} /> : null}
          {files?.length ? <AttachmentChips attachments={files} /> : null}
          <UserWords words={words} />
          {/* The agent's reactions to your message; you react only to replies, as on the phone. */}
          <ReactionChips reactions={item.reactions ?? []} author={author} />
          <span className="time">{item.pending ? t('Sending…') : clock(item.at)}</span>
          {/* Its actions' room from the start: they come once Hermes has it, and the chat mustn't jump by them then. */}
          {item.pending && written.trim() ? <div className="message-actions" aria-hidden="true" /> : null}
          {!item.pending && written.trim() ? (
            <MessageActions
              copy={voice ? voice.transcript || written : written}
              menu={[
                ...(onQuote ? [{ label: t('Quote'), onSelect: () => onQuote(quoteRequest({ text: blockquote(written) })) }] : []),
                ...(onEdit ? [{ label: t('Edit and resend'), onSelect: onEdit }] : [])
              ]}
            />
          ) : null}
        </div>
      )
    }
    case 'assistant': {
      // How fast it was written and when it was sent, at the end of the reply where the reading ends, as under your own message (issue 1205).
      const stamp =
        item.at || speed || servedBy ? (
          <>
            {speed ? (
              <span className="time reply-speed" title={replySpeedSpoken(speed)} aria-label={replySpeedSpoken(speed)}>
                {replySpeedLabel(speed)}
              </span>
            ) : null}
            {servedBy ? (
              <span className="time reply-provider" title={replyProviderSpoken(servedBy)} aria-label={replyProviderSpoken(servedBy)}>
                {replyProviderLabel(servedBy)}
              </span>
            ) : null}
            {item.at ? <span className="time">{clock(item.at)}</span> : null}
          </>
        ) : null
      const reply = (
        <div className={`assistant${item.streaming ? ' streaming' : ''}`} data-key={item.key}>
          <div className="reply-head">
            {face?.(!!newest) ?? (
              <span className="reply-mark" aria-hidden="true">
                {author.trim().charAt(0).toUpperCase() || 'H'}
              </span>
            )}
            <span className="reply-name" role="heading" aria-level={3}>{author}</span>
          </div>
          {followedUp ? (
            <span className="followed-up">
              <span aria-hidden="true">✦</span>
              {t('Hermes followed up')}
            </span>
          ) : null}
          <ReplyItemKey.Provider value={item.key}>
            <Reply text={item.text} streaming={item.streaming} boards={boards} />
          </ReplyItemKey.Provider>
          {onFollowUp && followUps?.length ? <BoardFollowUps next={followUps} onFollowUp={onFollowUp} /> : null}
          <ReactionChips reactions={item.reactions ?? []} author={author} onPick={onReact} />
          {item.streaming ? null : item.text.trim() ? (
            <ReplyActions
              stamp={stamp}
              messageKey={item.key}
              text={item.text}
              react={onReact ? { reactions: item.reactions ?? [], onPick: onReact } : undefined}
              menu={[
                ...(onQuote ? [{ label: t('Quote'), onSelect: () => onQuote(quoteRequest({ reply: { author, text: withoutBoardLines(item.text), source: item.key } })) }] : []),
                ...(onBranch ? [{ label: t('Branch'), onSelect: onBranch }] : []),
                ...(onRetry ? [{ label: t('Retry'), onSelect: onRetry }] : []),
                ...(pinToggle ? [pinToggle] : []),
                ...(thinkingToggle ? [thinkingToggle] : [])
              ]}
            />
          ) : stamp ? (
            <div className="reply-foot">{stamp}</div>
          ) : null}
        </div>
      )
      // The bot answering a teammate, not the user: folded, the reply a click away, as the phone and Hermes Desktop show it.
      if (repliedTo)
        return (
          <details className="teammate-reply">
            <summary>
              <Icon name="send" />
              {t('Replied to {name}', { name: teammateName(repliedTo, teammates) })}
            </summary>
            {reply}
          </details>
        )
      return reply
    }
    case 'thinking': {
      // Settings > Chat's Open thinking opens it until the reader picks (issue 4257).
      const opens = opensThought(openThinking ?? 'never', !!live) // The prop is optional: unset keeps today's fold.
      return (
        <details
          className="thinking"
          open={foldChoice(foldChat, thoughtFoldKeys(item)) ?? opens}
          onToggle={e => noteFoldToggle(foldChat, thoughtFoldKeys(item), e.currentTarget.open, opens)}
        >
          <summary>
            <Icon name="chats" />
            {item.streaming ? t('Thinking…') : t('Thought')}
            {item.streaming && item.at != null ? (
              <Elapsed since={item.at} />
            ) : item.durationS != null && item.durationS >= 0.05 ? (
              <span className="time">{item.durationS.toFixed(1)}s</span>
            ) : null}
            <span className="show">{t('Show')}</span>
          </summary>
          <div className="thinking-text">{item.text}</div>
        </details>
      )
    }
    case 'tool': {
      const done = item.status === 'done'
      const bar = stepBar(item)
      if (item.board) return <BoardView board={item.board} onFollowUp={onFollowUp} />
      // A message to a teammate reads as one: "Messaged Atlas" and what was said; one that failed is the plain step it was.
      const sent = delivery(item.name, item.args, item.result)
      const sentTo = sent ? teammateName(sent.target, teammates) : null
      const head = (
        <>
          <span className={`card-icon${done ? '' : ' running'}`}>
            {done ? <Icon name="code" /> : <Orb state={orbForTool(item.name)} />}
          </span>
          <span className="card-body">
            <span className="card-title">
              {sentTo ? (done ? t('Messaged {name}', { name: sentTo }) : t('Messaging {name}…', { name: sentTo })) : toolItemTitle(item)}{' '}
              {item.notRun ? <span className="card-place not-run">{t('Not run on this computer')}</span> : item.onUser ? <span className="card-place">{t('On this computer')}</span> : null}{' '}
              {item.moved ? <span className="card-place moved">{t('Moved to background')}</span> : null}{' '}
              {item.durationS != null ? (
                <span className="time">{item.durationS.toFixed(1)}s</span>
              ) : !done && item.at != null ? (
                <>
                  <Elapsed since={item.at} />
                  {bar ? <StepBarText bar={bar} /> : null}
                </>
              ) : null}
            </span>
            {bar ? <StepBar bar={bar} /> : null}
            {sent?.message ? (
              <span className="card-detail">{sent.message}</span>
            ) : !done && item.progress?.message ? (
              <span className="card-detail">{item.progress.message}</span>
            ) : item.context || item.summary ? (
              <span className="card-detail">{item.summary || item.context}</span>
            ) : null}
          </span>
        </>
      )
      // A finished call's arguments and result open under it, kept open by Settings > Chat.
      if (!done || (!item.args && !item.result)) return <div className="card">{head}</div>
      return (
        <details
          className="card-details"
          open={foldChoice(foldChat, foldKeys(item.key, item.toolId)) ?? !!expandTools}
          onToggle={e => noteFoldToggle(foldChat, foldKeys(item.key, item.toolId), e.currentTarget.open, !!expandTools)}
        >
          <summary className="card">{head}</summary>
          {item.picture && !lookFailed(item.result) ? (
            <div className="card-section">
              <LookedAtPicture picture={item.picture} />
            </div>
          ) : null}
          {item.args ? (
            <div className="card-section">
              <span className="meta">{t('Input')}</span>
              <pre>{item.args}</pre>
            </div>
          ) : null}
          {item.result ? (
            <div className="card-section">
              <span className="meta">{t('Output')}</span>
              <pre>{item.result}</pre>
            </div>
          ) : null}
        </details>
      )
    }
    case 'delegation':
      return <DelegationCard title={item.title} entries={item.entries} at={item.at} />
    case 'call':
      return <CallCard startedAt={item.startedAt} endedAt={item.endedAt} onOpen={onOpenCall ? () => onOpenCall(item.callId) : undefined} />
    case 'cron':
      return <CronReportCard rowKey={item.key} job={item.job} report={item.report} acted={item.acted} at={item.at} />
    case 'event':
      return <ConnectorEventCard event={item} at={item.at} />
    case 'brief':
      return <BriefCard bot={item.bot} task={item.task} words={item.words} followUp={item.followUp} answer={item.answer} at={item.at} />
    case 'review':
      return (
        <details className="review-card" data-key={item.key}>
          <summary>
            <span className="review-label">{t('SELF-IMPROVEMENT REVIEW')}</span>
            <span className="review-summary">{item.summary}</span>
            {/* The changes are under this row: say so, as the phone's card does (issue 1757). */}
            {item.details.length ? <Icon name="chevron" className="review-chevron" /> : null}
          </summary>
          {item.details.length ? (
            <ul>
              {item.details.map(detail => (
                <li key={detail}>{detail}</li>
              ))}
            </ul>
          ) : null}
          <ReviewChangesWhenOpen body={item.body} at={item.at} />
        </details>
      )
    case 'result':
      return <WorkResultCard note={item} at={item.at} rowKey={item.key} />
    case 'handoff':
      return <HandoffNoteCard note={item} at={item.at} />
    case 'notice':
      if (item.hermes) {
        // A notice Hermes showed (hermes-conduit issue 4222): a muted line among the steps, its detail opened under it.
        const level = `hermes-notice ${item.hermes.level}`
        return item.hermes.detail ? (
          <details className={level}>
            <summary>{item.text}</summary>
            <div className="hermes-notice-detail">{item.hermes.detail}</div>
          </details>
        ) : (
          <div className={level}>{item.text}</div>
        )
      }
      return <div className={`notice${item.tone === 'error' ? ' error' : ''}`}>{item.text}</div>
    case 'connection':
      return <ConnectionCardView card={item.card} />
    case 'output':
      return (
        <div className="command-output" data-key={item.key}>
          {item.command ? <div className="command-name">{item.command}</div> : null}
          {item.format === 'plain' ? (
            <pre>{item.text}</pre>
          ) : (
            <div className="assistant">
              <Markdown text={item.text} />
            </div>
          )}
        </div>
      )
  }
}, sameItemProps)

/**
 * A turn's run of steps as one card, after the phone's ChatStepGroupHeader:
 * "4 steps · 12s", folded once the turn is done unless Open tool cards is
 * Always, open while it runs unless it is When I open them; the reader's
 * choice holds after.
 */
export function StepRun({
  row,
  live,
  expandTools,
  openWhileRunning = true,
  openThinking = 'never',
  thinkingLive = live,
  summaries,
  oneLine = false,
  waiting = null,
  onAnswer,
  onLine,
  children
}: {
  row: StepsRow
  live: boolean
  expandTools: boolean
  /** Open while it runs (Open tool cards isn't When I open them). */
  openWhileRunning?: boolean
  /** Settings > Chat's Open thinking: a run with a thought opens when it opens the thought. */
  openThinking?: ThinkingOpen
  /** The run is in the turn Hermes is on, its reply streaming below included (While running's thoughts stay open). */
  thinkingLive?: boolean
  summaries: StepSummaries
  /** Settings > Chat's While it works is One line: a running run is one row until opened. */
  oneLine?: boolean
  /** An approval or a question waits on the reader: the one-line row says so and goes to its card. */
  waiting?: Waiting | null
  onAnswer?: () => void
  /** Told whether this run is drawn as the live line (the status line under it then repeats it). */
  onLine?: (drawn: boolean) => void
  children: React.ReactNode
}) {
  const steps = row.items.filter(isStep)
  const summary = summaries.summary(steps)
  const lookingBack = summaries.lookingBack(steps)
  const explain = live ? undefined : summaries.explain(steps)
  // The reader's pick, kept for the chat (foldChoices), else Settings > Chat's Open tool cards.
  const foldChat = useFoldChat()
  const foldKey = runFoldKeys(row.id, row.items, row.worked)
  const [choice, setChoice] = useState<boolean | null>(() => foldChoice(foldChat, foldKey) ?? null)
  // A run that began with thoughts gets its tool call's key once a call joins: the pick kept under its
  // old key moves to the new one. Only a kept pick moves, never a jump's open (revealMessage).
  const foldKeyText = foldKey.join(' ')
  const keptKeys = useRef(foldKey)
  useEffect(() => {
    const kept = foldChoice(foldChat, keptKeys.current)
    if (kept !== undefined) rememberFold(foldChat, foldKey, kept)
    keptKeys.current = foldKey
    // Runs when the keys change, not on every render's new array.
  }, [foldKeyText])
  // A thought opened while it streamed is kept by its row key alone; settled in a folded run its card
  // isn't drawn to move the pick to its words, so the run does.
  for (const item of row.items) if (item.kind === 'thinking') foldChoice(foldChat, thoughtFoldKeys(item))
  const thoughts = row.items.some(i => i.kind === 'thinking')
  const open = choice ?? ((live && openWhileRunning) || expandTools || (thoughts && opensThought(openThinking, thinkingLive)))
  const tools = steps.filter(i => i.kind === 'tool').length
  // One line: the running run's row, until the reader opens its cards (a pick they made before holds too).
  const [peeked, setPeeked] = useState(false)
  const line = oneLine && live && !peeked && choice !== true ? liveLine(row.items) : null
  const drawsLine = line !== null
  // Opening the line swaps its button for the run's: keyboard focus that was on the one goes to the other.
  const headRef = useRef<HTMLButtonElement>(null)
  const loneRef = useRef<HTMLDivElement>(null)
  const takeFocus = useRef(false)
  useEffect(() => {
    if (takeFocus.current) (headRef.current ?? loneRef.current)?.focus({ preventScroll: true })
    takeFocus.current = false
  }, [peeked])
  // Before the paint, so the status line it replaces never shows beside it.
  useLayoutEffect(() => {
    onLine?.(drawsLine)
    return () => onLine?.(false)
  }, [drawsLine, onLine])
  if (line) {
    return (
      <LiveLineRow
        line={line}
        since={row.worked ? workedStart(row) : runStart(row.items)}
        waiting={waiting}
        onClick={event => {
          // A jump into the run (revealMessage) opens its cards and leaves focus where it is.
          if (waiting && !revealingRun) return onAnswer?.()
          takeFocus.current = document.activeElement === event.currentTarget
          if (!revealingRun) rememberFold(foldChat, foldKey, true)
          setChoice(true)
          setPeeked(true)
        }}
        data-key={row.id}
        data-step-keys={row.items.map(item => item.key).join(' ')}
      />
    )
  }
  // One step is never folded: opened from the line, it is its own card, as with Cards.
  if (row.items.length === 1 && !row.worked)
    return (
      <div ref={loneRef} tabIndex={-1} className="lone-step" data-key={row.id} data-step-keys={row.id}>
        {children}
      </div>
    )
  return (
    <div className={open ? 'step-run open' : 'step-run'} data-key={row.id} data-step-keys={row.items.map(item => item.key).join(' ')}>
      <button
        ref={headRef}
        className="step-run-head"
        aria-expanded={open}
        onClick={() => {
          if (!revealingRun) rememberFold(foldChat, foldKey, !open)
          setChoice(!open)
        }}
      >
        <span className="step-run-icons" aria-hidden>
          {thoughts ? <Icon name="chats" /> : null}
          {tools ? <Icon name="code" /> : null}
        </span>
        <span className="step-run-title">{row.worked ? <WorkedTitle row={row} live={live} tools={tools} /> : <StepsTitle row={row} live={live} />}</span>
        <Icon name="chevron" className="step-run-chevron" />
      </button>
      {summary ? <p className="step-run-summary">{summary}</p> : null}
      {lookingBack ? (
        <p className="step-run-summary looking">
          <span className="running" /> {t('Hermes is looking back…')}
        </p>
      ) : null}
      {open ? (
        <div className="step-run-body">
          {children}
          {explain && !lookingBack ? (
            <button className="link step-run-explain" onClick={explain}>
              {summary ? t('Explain again') : t('Explain these steps')}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

/** A run's line, "4 steps · 12s"; a running one's time counts up until the turn settles and the run's own span takes over (issue 1456). */
function StepsTitle({ row, live }: { row: StepsRow; live: boolean }) {
  const count = t('{count} steps', { count: String(row.items.length) })
  const started = live ? runStart(row.items) : null
  if (started !== null) return <LiveTime since={started}>{(time, timer) => (time ? <>{count} · {timer(time)}</> : count)}</LiveTime>
  const time = live ? null : spanText(span(row.items), locale())
  return time ? `${count} · ${time}` : count
}

/** A worked section's line, "Worked for 1m 12s · 4 tools"; while its turn runs, "Working for" and the time since the turn began. */
function WorkedTitle({ row, live, tools }: { row: StepsRow; live: boolean; tools: number }) {
  const ran = tools ? ` · ${tools === 1 ? t('1 tool') : t('{count} tools', { count: tools })}` : ''
  const started = live ? workedStart(row) : null
  if (started !== null) {
    return <LiveTime since={started}>{(time, timer) => (time ? timer(`${t('Working for {time}', { time })}${ran}`) : `${t('Working…')}${ran}`)}</LiveTime>
  }
  if (live) return `${t('Working…')}${ran}`
  const time = spanText(workedSpan(row), locale())
  return `${time ? t('Worked for {time}', { time }) : t('Worked')}${ran}`
}

/** Words with a time that counts up from `since`, and `timer` to mark the part a screen reader isn't read each second. */
function LiveTime({ since, children }: { since: number; children: (time: string | null, timer: (words: string) => React.ReactNode) => React.ReactNode }) {
  return (
    <>
      {children(spanText(useElapsed(since), locale()), words => (
        <span role="timer" aria-live="off">
          {words}
        </span>
      ))}
    </>
  )
}

/** A step on its own, after the phone's singleExplained: its card, then what Hermes said about it when asked (Explain this step). */
export function LoneStep({ step, live, summaries, children }: { step: ToolItem; live: boolean; summaries: StepSummaries; children: React.ReactNode }) {
  const steps = [step]
  const summary = summaries.summary(steps)
  const lookingBack = summaries.lookingBack(steps)
  const explain = live || lookingBack ? undefined : summaries.explain(steps)
  return (
    <div className="lone-step" data-key={step.key}>
      {children}
      {summary ? <p className="step-run-summary">{summary}</p> : null}
      {lookingBack ? (
        <p className="step-run-summary looking">
          <span className="running" /> {t('Hermes is looking back…')}
        </p>
      ) : null}
      {explain ? (
        <button className="link step-run-explain lone" onClick={explain}>
          {summary ? t('Explain again') : t('Explain this step')}
        </button>
      ) : null}
    </div>
  )
}

/** Consecutive self-improvement reviews as one line, after the phone's ChatReviewRun: folded until opened. */
function ReviewRun({ count, children }: { count: number; children: React.ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <div className={open ? 'review-run open' : 'review-run'}>
      <button className="step-run-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="step-run-title">{t('{count} self-improvement reviews', { count: String(count) })}</span>
        <Icon name="chevron" className="step-run-chevron" />
      </button>
      {open ? <div className="step-run-body">{children}</div> : null}
    </div>
  )
}

/** Sent cards and restored chips look in report bodies, never the job name or delivery wrapper. */
function quoteSources(items: readonly TranscriptItem[], before?: string) {
  const sources: { key: string; text: string; passageOnly?: boolean }[] = []
  for (const item of items) {
    if (item.key === before) break
    if (item.kind === 'assistant' && !item.streaming) sources.push({ key: item.key, text: item.text })
    if (item.kind === 'cron') sources.push({ key: item.key, text: cronReportMediaTags(item.report), passageOnly: true })
    if (item.kind === 'result') sources.push({ key: item.key, text: item.body, passageOnly: true })
  }
  return sources
}

/** The reply's words are streaming in: they are the sign of life, and the status line steps aside, as on the phone. */
function replyStreams(items: readonly TranscriptItem[]): boolean {
  const last = items[items.length - 1]
  return last?.kind === 'assistant' && last.streaming
}

/** How long a jump's smooth scroll to its row may take, in ms. */
const JUMP_MS = 1500

/**
 * The open chat's transcript, from its store: only this runs as a reply
 * streams, not the window around it (desktop#212). `switching`: the store
 * still holds the last chat's rows, which are never drawn as this one's (useChat).
 */
/** A transcript whose reads nobody follows. */
const NO_CHECK = new ChatCheck()

export function LiveTranscript({
  store,
  check = NO_CHECK,
  coordinatorRows,
  switching = false,
  ...props
}: Omit<ComponentProps<typeof Transcript>, 'state'> & { store: TranscriptStore; check?: ChatCheck; coordinatorRows?: CoordinatorReceipt[]; switching?: boolean }) {
  const held = useTranscript(store)
  const checking = useChatCheck(check) === 'checking'
  // The line over the composer says it, with a Retry (ChatCheckLine).
  const checkFailed = useChatCheckFailed(check)
  const state = switching ? emptyTranscript : held
  const drawn = useMemo(() => attributedState(state, coordinatorRows), [state, coordinatorRows])
  return <Transcript {...props} state={drawn} stored={state.items} loading={props.loading || switching} error={switching || checkFailed ? null : props.error} checking={checking && !switching} />
}

export function Transcript({
  state,
  stored,
  loading,
  checking = false,
  error,
  requests = [],
  expired = [],
  profile,
  author = 'Hermes',
  face,
  onQuote,
  onCommand,
  display = DEFAULT_DISPLAY,
  sessionId,
  chatId,
  calls,
  onOpenCall,
  followedUp,
  pins,
  teammates,
  inboundAuthor,
  onReact,
  onBranch,
  onRemoveNote,
  onLoadOlder,
  loadingOlder = false,
  olderRows = false,
  onSeekRow,
  keepsPlace,
  replySpeeds,
  quoteDesk,
  inCall = false
}: {
  state: TranscriptState
  /** The chat's rows as stored, where `state` holds them as drawn (LiveTranscript): Hermes' `/undo N` counts these. */
  stored?: readonly TranscriptItem[]
  loading: boolean
  /** A read of the chat is taking a while (chatCheck.ts): a mark says so over its last row. */
  checking?: boolean
  error: string | null
  /** The approvals and questions this chat waits on, drawn after its last item. */
  requests?: PendingRequest[]
  /** Questions Hermes stopped waiting for in this chat, kept to answer in a message. */
  expired?: ExpiredQuestion[]
  /** The chat's profile, whose files its pictures are read from. */
  profile?: string
  /** Who answers in this chat, named on "Replying to" and over each reply. */
  author?: string
  /** The answering bot's face over each reply, moving on the newest one; its initial when left out. */
  face?: (moving: boolean) => React.ReactNode
  /** Quote goes to the composer; without it there is only Copy. */
  onQuote?: (request: QuoteRequest) => void
  /** Runs a slash command for ⋯'s Retry (`/retry`) and Edit and resend (`/undo N`). */
  onCommand?: (command: string) => void
  /** The profile's Thinking and Tool cards settings. */
  display?: ChatDisplay
  /** The chat's runtime session, which step summaries ask about. */
  sessionId?: string
  /** The chat's own id where one pane draws chat after chat, so each opens at its newest rows. */
  chatId?: string
  /** Voice calls saved with this chat, each drawn as a card where it started. */
  calls?: ChatCall[]
  onOpenCall?: (callId: string) => void
  /** The replies that answer a turn Hermes took on its own, by `followUpId`. */
  followedUp?: Set<string>
  /** Pinned replies: ⋯'s Pin reply and the bar; left out where replies can't be pinned. */
  pins?: PinControls
  /** The bots, for a teammate's name on its messages and on a message sent to one. */
  teammates?: { name: string; title: string }[]
  /**
   * The one other writer of the open chat when it is a gateway direct message
   * (state/inboundDMAuthor): its inbound rows are labelled with this name instead of reading as
   * the operator's. Left out for every other chat, and where the chat's listed row isn't known
   * (a chat beside the open one, a window of its own), as on the phone.
   */
  inboundAuthor?: InboundAuthor
  /** Saves your reaction on a reply (null takes it back); left out where replies can't take one. */
  onReact?: (key: string, emoji: string | null) => void
  /** ⋯'s Branch on a reply; left out while a turn runs or the chat isn't open. */
  onBranch?: (key: string) => void
  /** Right-click's Remove on one of the chat's own notes (a command's output), which this computer keeps (issue 3696). */
  onRemoveNote?: (key: string) => void
  /** Reads the stored page before the rows the chat holds; a chat opened on its newest page has more behind it (desktop#291). */
  onLoadOlder?: () => void
  /** Whether that page is on its way, drawn as a line above the rows. */
  loadingOlder?: boolean
  /** Whether the chat has stored rows before the ones it holds: a call from before them is drawn once its page is read. */
  olderRows?: boolean
  /**
   * Reads the pages before until `found` says the chat holds the row a jump is after (useChat's seekRow);
   * `missed` runs when the chat has no page left and no such row. The answer drops the seek.
   */
  onSeekRow?: (found: (items: readonly TranscriptItem[]) => boolean, missed?: () => void) => (() => void) | void
  /** Whether a chat holds a tab (issue 423): left, it keeps the reader's place, and back, opens there (chatPlaces.ts). */
  keepsPlace?: (chat: string, leaving: boolean) => boolean
  /** Settings > Chat > Show reply speed: the chat's reply speeds, while it's on. */
  replySpeeds?: ReplySpeeds
  /** The chat's quote desk: the quotes waiting in its composer are marked in their replies (issue 1672). */
  quoteDesk?: QuoteDesk
  /** A voice call speaks this chat's replies: the screen reader's line leaves them to it. */
  inCall?: boolean
}) {
  const deskMarks = useQuoteMarks(quoteDesk)
  const quoteSendState = useQuoteSendState(quoteDesk)
  // A quote given back with no row is marked on the reply it's found in (issue 4524).
  const quoteMarks = useMemo(() => {
    if (deskMarks.every(m => m.source)) return deskMarks
    const replies = quoteSources(state.items)
    return deskMarks.flatMap((m): QuoteMark[] => {
      if (m.source) return [m]
      const found = givenBackSource(m.text, replies)
      return found ? [{ ...m, source: found.source, passage: found.passage, at: found.at ?? m.at }] : []
    })
  }, [deskMarks, state.items])
  const transcriptInner = useRef<HTMLDivElement>(null)
  const [thinkingShown, setThinkingShown] = useState(false)
  const showsThinking = display.thinking === 'show' || (display.thinking === 'on_request' && thinkingShown)
  const hasThinking = display.thinking === 'on_request' && state.items.some(i => i.kind === 'thinking')
  const thinkingToggle = hasThinking
    ? { label: thinkingShown ? t('Hide thinking') : t('Show thinking'), onSelect: () => setThinkingShown(shown => !shown) }
    : undefined
  // A chat with stored rows before the ones it holds draws a call once its page is read:
  // the first stored row's time, whether or not that row is drawn.
  const heldFrom = useMemo(() => (olderRows ? firstTime(state.items) : undefined), [olderRows, state.items])
  // A board its reply's line places is drawn there, and its own row draws nothing (phone issue 3215).
  // A live card shows only at the last board that showed its name (desktop#1405, as the phone).
  const items = useMemo(() => withCurrentLiveCards(state.items), [state.items])
  const placement = useMemo(() => placeBoards(items), [items])
  // Every picture in the chat, oldest first, read when one is clicked: the viewer pages them all (desktop#1161).
  const fileLinks = useContext(FileLinks)
  const pictureItems = useRef(state.items)
  pictureItems.current = state.items
  const pictureGallery = useCallback(
    () => chatPictures(pictureItems.current).map(p => (p.kind === 'here' ? pictureFrom(p.src, p.name) : chatSource(p.path, p.name, profile, fileLinks))),
    [profile, fileLinks]
  )
  const shown = useMemo(
    () =>
      withCalls(
        items.filter(item =>
          // A reply held back while it could still be a silence marker isn't drawn yet.
          item.kind === 'assistant'
            ? !!item.text.trim()
            : item.kind === 'thinking'
            ? showsThinking
            : item.kind === 'tool' && !item.board
              ? display.toolCards
              : item.kind === 'tool' && item.board && !item.board.cards.length && !item.board.markdown && !item.board.next.length
                ? false
              : item.kind === 'review'
                  ? display.showReviews
                  : true
        ),
        calls ?? [],
        heldFrom
      ),
    [items, showsThinking, display.toolCards, display.showReviews, calls, heldFrom]
  )
  // A placed board's row goes after the fold, so the steps either side of it stay the runs they were.
  // Only a worked section's fold reads whether the turn runs: not while another app's turn has no
  // message drawn here yet, as the last rows are still the finished turn's (runs.ts foldsRunningTurn).
  const foldRunning = display.foldNotes && foldsRunningTurn(state)
  // Settings > Chat's While it works. Always keeps the cards open, so there the cards stay.
  const oneLine = useLiveActivity() === 'line' && !display.expandTools
  const loneLine = oneLine && state.running
  const rows = useMemo(() => {
    let folded = foldRuns(shown, { foldNotes: display.foldNotes, running: foldRunning })
    if (placement.hidden.size) folded = folded.filter(row => !(row.type === 'item' && row.item.kind === 'tool' && placement.hidden.has(row.item.key)))
    // One line: a running step on its own is a run too, or a turn's first step would draw as a card.
    const last = folded[folded.length - 1]
    if (!loneLine || last?.type !== 'item' || !isStep(last.item)) return folded
    return [...folded.slice(0, -1), { type: 'steps' as const, id: last.item.key, items: [last.item], trailing: true }]
  }, [shown, placement, display.foldNotes, foldRunning, loneLine])
  // A chat past a window's worth of rows draws a window of them — its newest, and the
  // rows above them as the reader scrolls up (rowWindow.ts) — so a streaming reply
  // draws into its own row each frame instead of laying the whole history out again
  // (desktop#291).
  // Which chat the window belongs to: its id, since every chat's history rows carry the
  // same keys (row-0, row-1, …), and the row the window starts on (`anchor`), which a
  // pane with no id tells its chats apart by.
  const chatKey = chatId ?? ''
  // What React draws an item under: the chat and the row. Every chat's history rows carry the same
  // keys (row-0, row-1, …) and this transcript stays mounted as another chat opens, so the row key
  // alone would hand one chat's card state (Show all tapped on a job report or a brief, a step run's
  // fold) to the card at the same key in the chat that opens next (issue 1013). A draft chat takes
  // the created session's id as it is claimed; nothing foldable is drawn that early, and a card drawn
  // then remounts folded under the new key.
  const chatItemKey = (key: string) => `${chatKey}\u0000${key}`
  const [windowed, setWindowed] = useState<{ chat?: string; start: number | null; anchor?: string }>({ start: null })
  const scroller = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  // Whether the last run is drawn as the live line, so the status line that repeats it is marked.
  const [lineDrawn, setLineDrawn] = useState(false)
  const waiting: Waiting | null = requests.length ? (requests.some(r => r.method === 'approval') ? 'approval' : 'question') : null
  // The one-line row's click while a card waits on you: that card, in view and read out (a user's click may take the keyboard).
  const revealRequest = useCallback(() => {
    // The newest request card (connection cards are .ask too, settled ones among them).
    const card = [...(scroller.current?.querySelectorAll<HTMLElement>('[data-request]:not(.expired)') ?? [])].pop()
    card?.scrollIntoView({ block: 'center' })
    card?.querySelector<HTMLElement>('.ask-title')?.focus({ preventScroll: true })
  }, [])
  /** Until when a jump to a row the window left out is scrolling to it. */
  const jumpUntil = useRef(0)
  // What the scroll listener reads: the rows and the window as the last frame had them, until this one's are set below.
  const liveRows = useRef<{ rows: Row[]; start: number; scrolledUp: boolean; chat: string }>({ rows: [], start: 0, scrolledUp: false, chat: chatKey })
  /** A tab's chat coming back to the place it was left at, until its rows are drawn there. */
  const restoring = useRef<(ChatPlace & { from: TranscriptState }) | null>(null)
  // Another chat opens on its newest rows and follows them, wherever the last one was left (desktop#467);
  // a chat that holds a tab opens where it was left (issue 423).
  const pinnedChat = useRef(chatKey)
  if (pinnedChat.current !== chatKey) {
    const left = pinnedChat.current
    const el = scroller.current
    const was = liveRows.current
    if (keepsPlace?.(left, true)) {
      const first = was.chat === left ? was.rows[was.start] : undefined
      chatPlaces.keep(left, el && first && !pinned.current ? { start: was.start, anchor: rowKey(first), top: el.scrollTop, scale: chatScaleNow() } : null)
    }
    pinnedChat.current = chatKey
    const back = keepsPlace?.(chatKey, false) ? chatPlaces.take(chatKey) : undefined
    // The rows drawn as it opens are still the last chat's until its transcript is read (useChat resets it after this
    // render), so a place whose row they lack waits for the chat's own rather than giving up.
    restoring.current = back ? { ...back, from: state } : null
    pinned.current = !back
    jumpUntil.current = 0
    if (back) setWindowed({ chat: chatKey, start: back.start, anchor: back.anchor })
  }
  // Another chat opened: its own newest rows, not the window the last one was left at.
  // Rows read in above the chat's (a page before the one it opened on) leave the window
  // on the rows it drew: it starts where its first row is now.
  const start = windowed.chat === chatKey ? heldStart(rows, windowed.start, windowed.anchor) : null
  const drawnWindow = rowWindow(rows.length, start)
  const drawn = drawnWindow.start > 0 ? rows.slice(drawnWindow.start, drawnWindow.end) : rows
  // The running turn's start, for the status line's timer: its own start when it began while the chat was open.
  const turnStarted = state.running ? (state.turnAt ?? turnStart(state.items)) : null
  const lineBar = state.running ? liveBar(state.items, state.status) : null
  // What the scroll listener reads: the rows and the window as this frame has them.
  liveRows.current.rows = rows
  liveRows.current.start = drawnWindow.start
  liveRows.current.scrolledUp = start !== null
  liveRows.current.chat = chatKey
  /** A window of this frame's rows starting at `from`, or the chat's newest rows (null). */
  const windowAt = (from: number | null) => {
    const { rows: thisFrame, chat } = liveRows.current
    const first = from === null ? undefined : thisFrame[from]
    return { chat, start: from, anchor: first ? rowKey(first) : undefined }
  }
  // The page before the chat's rows is read as the reader reaches the top of them (longChat.ts).
  const older = useRef(onLoadOlder)
  older.current = onLoadOlder
  const followedUpKeySet = useMemo(() => followedUpKeys(state.items, followedUp), [state.items, followedUp])
  const repliesToTeammates = useMemo(() => teammateReplies(state.items), [state.items])
  const summaries = useStepSummaries(state, sessionId, profile, display.foldNotes)
  // What a plugin's media renderer looks through: the chat as it stands, on one object kept across renders.
  // A new object when older rows are read in above (a file's tool call may sit there), or when the chat's session or
  // profile changes (a stored chat's live id arriving): every file looks again then (issue 1564).
  const mediaChatNow: MediaChat = { items: state.items, profile, sessionId: sessionId ?? null }
  const oldestRow = state.items[0]?.key
  const mediaChat = useMemo(() => ({ current: mediaChatNow }), [oldestRow, sessionId, profile])
  mediaChat.current = mediaChatNow
  const directivePlace = useMemo(() => ({ sessionId: sessionId ?? null, streaming: false }), [sessionId])

  // Any way the reader picks a place (back to the newest rows, a jump to a row): a pin still being read for doesn't take them away later.
  const dropReveals = useRef(() => {})
  // Follow the reply while the reader is at the bottom; leave them be once they scroll up.
  // At the top of what's drawn the window takes on the rows above it, and back at the
  // bottom it gives them up again, so a long chat stays a window. Once the window holds
  // the chat's first row, the top asks for the stored page before it.
  useEffect(() => {
    const el = scroller.current
    if (!el) return
    const onScroll = () => {
      const { rows: thisFrame, start: from, scrolledUp } = liveRows.current
      const step = scrollStep({
        jumping: performance.now() < jumpUntil.current,
        atEnd: atEnd(el),
        scrollTop: el.scrollTop,
        start: from,
        count: thisFrame.length,
        scrolledUp
      })
      // Scrolled back to the end by hand: a pin still being read for doesn't take the reader away later.
      if (step.follows && !pinned.current) dropReveals.current()
      pinned.current = step.follows
      if (step.start !== undefined) setWindowed(windowAt(step.start))
      if (step.older) older.current?.()
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => el.removeEventListener('scroll', onScroll)
  }, [])

  // Keeps the chat at its end, eased for a message sent from here (sendMotion.ts).
  const follower = useRef<EndFollower | null>(null)
  useLayoutEffect(() => {
    if (!scroller.current) return
    const end = new EndFollower(scroller.current, () => pinned.current)
    follower.current = end
    return () => {
      end.destroy()
      follower.current = null
    }
  }, [])

  // A text size change keeps the reader on the reply they were reading (chatScale.ts).
  useEffect(() => (scroller.current ? keepPlaceOnScale(scroller.current) : undefined), [])

  // A reader at the end stays on the newest rows when the scroller shrinks under them: the message box grows, a dock opens, the window gets shorter (desktop#1341).
  useEffect(() => (scroller.current ? keepEndInView(scroller.current, () => pinned.current) : undefined), [])

  // A jump to a row the window left out — a pin, a quote, Show in Chat — draws that row's
  // part of the window before the jump looks for it (rowWindow.ts).
  useEffect(() => {
    const el = scroller.current
    if (!el) return
    return registerRowOpener(el, key => {
      const at = rowIndex(liveRows.current.rows, key)
      if (at < 0) return false
      // This jump (a timeline step, a quote, Show in Chat) is the one asked for now: a pin still being read for gives way.
      dropReveals.current()
      follower.current?.stop()
      // The jump scrolls to the row smoothly: until it lands, a reader who was at the end
      // isn't taken to be there still, which would give the window's rows back mid-jump.
      pinned.current = false
      jumpUntil.current = performance.now() + JUMP_MS
      flushSync(() => setWindowed(windowAt(startAt(at, liveRows.current.rows.length))))
      return true
    }, () => {
      // Back to the newest rows, as the jump-to-latest button: a jump's hold is over, and replies are followed again.
      dropReveals.current()
      follower.current?.stop()
      jumpUntil.current = 0
      pinned.current = true
      flushSync(() => setWindowed(windowAt(null)))
      el.scrollTo({ top: el.scrollHeight, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
    }, () => {
      // A jump to a row already drawn (a quote, Show in Chat, a timeline step in the window) gives way too (#648).
      dropReveals.current()
      follower.current?.stop()
    })
  }, [])

  // Retry is on the newest reply while it answers the last message sent;
  // Edit and resend on a message of yours with only words, which /undo can give back.
  const actions = useMemo(() => {
    const retryKey = new Set<string>()
    let followUpKey: string | undefined
    if (!onCommand || state.running) return { retryKey, editTurns: new Map<string, number>(), followUpKey }
    const items = state.items
    // Nothing sent since the last turn's last board: a follow-up asks the next question.
    // A steer is part of the turn it steers, so the walk goes past it.
    for (let i = items.length - 1; i >= 0; i--) {
      const row = items[i]!
      if (row.kind === 'user' && !row.steer) break
      if (row.kind === 'tool' && row.board) {
        if (row.board.next.length) followUpKey = row.key
        break
      }
    }
    const lastUser = items.findLastIndex(i => i.kind === 'user')
    const lastReply = items.findLastIndex(i => i.kind === 'assistant' && !i.commentaryOf)
    if (lastReply > lastUser && lastUser >= 0) retryKey.add(items[lastReply]!.key)
    return { retryKey, editTurns: editTurns(stored ?? items), followUpKey }
  }, [state, stored, onCommand])

  const retry = async () => {
    const lastUser = state.items.findLastIndex(i => i.kind === 'user')
    const ranSteps = state.items.slice(lastUser + 1).some(i => i.kind === 'tool')
    // Steps run again: a file written, a message sent, twice.
    if (ranSteps && !(await ask(`${t('Retry this reply?')}\n\n${t('Steps ran for this reply, and retrying runs them again.')}`))) return
    onCommand?.('/retry')
  }

  const edit = async (turns: number) => {
    const later = turns > 1
    if (
      later &&
      !(await ask(
        `${t('Edit and resend this message?')}\n\n${t('Your later messages and the replies to them leave the chat, and this one goes back in the composer to change and send again.')}`
      ))
    )
      return
    onCommand?.(turns > 1 ? `/undo ${turns}` : '/undo')
  }

  // What the items' callbacks read, so each keeps one identity (sameItemProps).
  const latest = useRef({ state, actions, onQuote, onCommand, onOpenCall, onReact, onBranch, retry, edit, togglePin: (_: { key: string; text: string }) => {} })
  latest.current = { ...latest.current, state, actions, onQuote, onCommand, onOpenCall, onReact, onBranch, retry, edit }
  const stable = useMemo(
    () => ({
      jump: (quote: string, before: string) => {
        const target = givenBackSource(quote, quoteSources(latest.current.state.items, before))
        if (!target) return undefined
        return () => {
          // As a pin's jump does: the window it opens isn't given back as the reader at the bottom's.
          pinned.current = false
          revealMessage(scroller.current, target.source)
        }
      },
      quote: (request: QuoteRequest) => latest.current.onQuote?.(request),
      command: (text: string) => latest.current.onCommand?.(text),
      openCall: (callId: string) => latest.current.onOpenCall?.(callId),
      retry: () => void latest.current.retry()
    }),
    []
  )
  const perItem = useRef(new Map<string, { edit: () => void; react: (emoji: string | null) => void; branch: () => void; pin: () => void }>())
  // Each chat opened adds its items' keys; identities don't matter to sameItemProps, so a long session just starts over.
  if (perItem.current.size > 4_000) perItem.current.clear()
  const forItem = (key: string) => {
    let callbacks = perItem.current.get(key)
    if (!callbacks) {
      callbacks = {
        edit: () => {
          const turns = latest.current.actions.editTurns.get(key)
          if (turns) void latest.current.edit(turns)
        },
        react: emoji => latest.current.onReact?.(key, emoji),
        branch: () => latest.current.onBranch?.(key),
        pin: () => {
          const item = latest.current.state.items.find(i => i.key === key)
          if (item?.kind === 'assistant') latest.current.togglePin(item)
        }
      }
      perItem.current.set(key, callbacks)
    }
    return callbacks
  }
  const jump = stable.jump

  // A message sent from here takes the reader to it, wherever in the chat they were, as on the phone. Only as it joins the
  // chat on screen: a chat opened with one still on its way, or its row drawn again, isn't a send.
  const newest = state.items[state.items.length - 1]
  const sendingKey = newest?.kind === 'user' && newest.pending ? newest.key : undefined
  const lastSending = useRef({ chat: chatKey, key: sendingKey })
  /** The message last sent from here, whose arrival and first signs of an answer the chat eases to. */
  const sentHere = useRef<string | undefined>(undefined)
  useLayoutEffect(() => {
    const was = lastSending.current
    lastSending.current = { chat: chatKey, key: sendingKey ?? (was.chat === chatKey ? was.key : undefined) }
    const el = scroller.current
    if (!el || !sendingKey || was.chat !== chatKey || was.key === sendingKey) return
    dropReveals.current()
    restoring.current = null
    jumpUntil.current = 0
    pinned.current = true
    sentHere.current = sendingKey
    if (start !== null) setWindowed(windowAt(null))
    // Into a running reply it waits in the queue's dock, or goes in as a correction: no thread for that.
    follower.current?.sent(() => drawnRowElement(el, sendingKey)?.querySelector<HTMLElement>('.bubble') ?? null, !state.running)
  }, [chatKey, sendingKey])

  useLayoutEffect(() => {
    // Until its answer's words start: those are followed as they come.
    if (pinned.current) follower.current?.follow(newestBeforeSteps(state.items) === sentHere.current && sentHere.current !== undefined)
  }, [state, requests, expired, drawnWindow.start])

  // A tab's chat back at its place: once its rows are drawn from the row it was left on, the scroll it had from
  // there. A chat whose row is gone (read again, another history) opens on its newest rows, as any other does.
  useLayoutEffect(() => {
    const back = restoring.current
    const el = scroller.current
    if (!back || !el || windowed.chat !== chatKey) return
    if (start === null) {
      // Not before this chat's own rows are read: the last chat's, still drawn as it opens, may just lack the row.
      if (state === back.from || loading || !rows.length) return
      restoring.current = null
      pinned.current = true
      setWindowed(windowAt(null))
      el.scrollTop = el.scrollHeight
      return
    }
    restoring.current = null
    pinned.current = false
    // Left at another text size: the rows above the place grew or shrank with it (#641).
    el.scrollTop = rescaledTop(back.top, back.scale, chatScaleNow())
  })

  // Rows drawn above the reader keep their place, whether the window took them on or a
  // stored page was read in: the chat grew above them, so the reader stays as far from its
  // end as they were. That is read before the rows are drawn and set after, so it holds
  // whether or not the browser's own scroll anchoring moved the scroller too.
  // Rows can arrive under a first row that stays first (a row with no time of its own),
  // so a new second row counts as well as a new first one. Rows that come and go further
  // down (Show thinking) are left to the browser's scroll anchoring.
  const topKey = drawn[0] ? rowKey(drawn[0]) : undefined
  const nextKey = drawn[1] ? rowKey(drawn[1]) : undefined
  const endKey = rows.length ? rowKey(rows[rows.length - 1]!) : undefined
  const before = useRef<{ chat: string; top?: string; next?: string; end?: string } | null>(null)
  const fromEnd = useRef<number | null>(null)
  {
    const el = scroller.current
    const last = before.current
    // Not for a jump, which scrolls to its row itself.
    const jumping = performance.now() < jumpUntil.current
    const grewAbove = !jumping && el && last && last.chat === chatKey && last.end === endKey && (last.top !== topKey || last.next !== nextKey)
    fromEnd.current = grewAbove ? el.scrollHeight - el.scrollTop : null
  }
  useLayoutEffect(() => {
    const el = scroller.current
    if (el && fromEnd.current !== null && !pinned.current) el.scrollTop = el.scrollHeight - fromEnd.current
    fromEnd.current = null
    before.current = { chat: chatKey, top: topKey, next: nextKey, end: endKey }
  })

  // A page read in above the chat moved the window's start: the window keeps it from here
  // on. A reader still at the top of the rows they had takes on the first of the page now,
  // since a scroller at its top sends no scroll to ask with.
  useLayoutEffect(() => {
    // Not while a tab's chat comes back to its place: the last chat's rows, still drawn, lack its row (issue 423).
    if (restoring.current || windowed.chat !== chatKey || windowed.start === null || start === windowed.start) return
    const el = scroller.current
    const reading = start !== null && start > windowed.start && el && !pinned.current && nearTop(el.scrollTop)
    setWindowed(windowAt(reading ? olderStart(start, rows.length) : start))
  })

  // Rows that leave the scroller at its very top — too few to fill it, a page that drew
  // nothing new above the reader, a window that opened there — can't be scrolled for more,
  // so the window takes on the rows above it, or the page before is asked for.
  const itemCount = state.items.length
  useEffect(() => {
    const el = scroller.current
    if (!el || !itemCount || loading || el.scrollTop > 0) return
    if (drawnWindow.start === 0) older.current?.()
    else if (!pinned.current) setWindowed(windowAt(olderStart(drawnWindow.start, liveRows.current.rows.length)))
  }, [itemCount, loading, drawnWindow.start])

  // Pins: which reply each shows, the bar's order, and the row ids replies pinned as they arrived took.
  const pinList = pins?.list
  const pinKeys = useMemo(() => (pinList?.length ? resolved(pinList, state.items) : new Map<string, string>()), [pinList, state.items])
  const pinnedKeys = useMemo(() => (pinList?.length ? pinnedWhole(pinList, state.items) : new Set<string>()), [pinList, state.items])
  const barPins = useMemo(() => (pinList?.length ? barOrder(pinList, state.items) : []), [pinList, state.items])
  const refreshPins = pins?.refresh
  useEffect(() => {
    if (!pinList?.length || state.running) return
    const next = refreshed(pinList, state.items)
    if (next) refreshPins?.(next)
  }, [pinList, state.items, state.running, refreshPins])
  // A pin from the bar whose reply is in a page not read yet: it jumps once that page is (desktop#486).
  const [barReveal, setBarReveal] = useState<{ id: string; passage?: string } | null>(null)
  const listReveal = pins?.reveal
  const onRevealed = pins?.onRevealed
  const jumpToPin = (pin: { id: string; passage?: string }) => {
    if (!pinKeys.has(pin.id) && onSeekRow) {
      // A bar jump to a pin still being read must end a pending pins-list reveal too:
      // `reveal` prefers listReveal, so leaving it set would jump back to its pin later.
      if (listReveal) onRevealed?.()
      return setBarReveal({ id: pin.id, passage: pin.passage })
    }
    // This jump is the one asked for now: a pin still being read for, from the bar or the pins list, doesn't take the reader away later.
    setBarReveal(null)
    if (listReveal) onRevealed?.()
    pinned.current = false
    if (pin.passage) revealPassage(scroller.current, pinKeys.get(pin.id), pin.passage)
    else revealMessage(scroller.current, pinKeys.get(pin.id))
  }
  // A pin opened from the list, or from the bar, scrolls to its reply once the chat has it;
  // a chat opened on its newest stored page reads the pages before for it.
  const reveal = listReveal ?? barReveal
  /** Drops the seek the last reveal asked for, so its pages stop being read once it is no longer wanted. */
  const dropSeek = useRef<(() => void) | null>(null)
  useEffect(() => {
    dropSeek.current?.()
    dropSeek.current = null
    if (!reveal || loading) return
    const key = pinKeys.get(reveal.id)
    if (!key) {
      const pin = pinList?.find(p => p.id === reveal.id)
      // A bar pin whose reply no page holds (deleted since) stops waiting; the pins list's is its chat's to end.
      const missed = listReveal ? undefined : () => setBarReveal(current => (current?.id === reveal.id ? null : current))
      if (pin) dropSeek.current = onSeekRow?.(items => resolved([pin], items as TranscriptItem[]).has(pin.id), missed) ?? null
      else if (!listReveal) setBarReveal(null)
      return
    }
    pinned.current = false
    const passage = reveal.passage
    requestAnimationFrame(() => (passage ? revealPassage(scroller.current, key, passage) : revealMessage(scroller.current, key)))
    if (listReveal) onRevealed?.()
    else setBarReveal(null)
  }, [reveal, listReveal, pinKeys, pinList, loading, onRevealed, onSeekRow])
  dropReveals.current = () => {
    setBarReveal(null)
    if (listReveal) onRevealed?.()
  }
  // Another chat: a bar pin still being read for isn't this chat's.
  useEffect(() => setBarReveal(null), [chatKey])
  // A pin opened from the pins list is the jump asked for now: one from the bar still being read for gives way.
  useEffect(() => {
    if (listReveal) setBarReveal(null)
  }, [listReveal])

  // The follow-ups of a board its reply placed go under that reply, while it is the last turn's last board.
  const placedFollowUp = useMemo(() => {
    if (!actions.followUpKey || !placement.hidden.has(actions.followUpKey)) return undefined
    for (const [reply, boards] of placement.placed) {
      const board = boards.find(placed => placed.key === actions.followUpKey)
      if (board) return { reply, next: board.board.next }
    }
    return undefined
  }, [placement, actions.followUpKey])

  // What reactionTarget allows, without a walk of the chat per reply.
  const newestReply = useMemo(() => {
    // A note has no target; don't redirect a newest-role reaction to an older reply either.
    const last = state.items.findLast(i => i.kind === 'assistant')
    return last?.commentaryOf ? undefined : last?.key
  }, [state.items])
  const reactable = (item: TranscriptItem) =>
    item.kind === 'assistant' && !item.commentaryOf && !!item.text.trim() && (!!item.rowId || (!state.running && !state.newestUndrawn && item.key === newestReply))
  // Each row's key once in this draw, though two items share one (a tool's start Hermes sends again):
  // a key twice leaves a row on the page after it's gone, over the next chat's empty page.
  const drawKey = drawKeys()
  // An item's key tells chats apart as well as rows, so a card opened in one chat never opens a
  // same-key card in the chat that opens next (issue 1013).
  // The running turn's rows: Open thinking's While running keeps its thoughts open until the turn is
  // done, not only while they're the last row (the reply streaming below folded them early).
  // They begin where its `message.start` came, so a turn Hermes starts with no message of yours (a
  // cron's, a hidden one) counts too. A turn already running when the chat opened follows your last
  // prompt instead, its stored thoughts included (runningTurnStart).
  const runningTurnKeys = new Set(state.running ? state.items.slice(runningTurnStart(state)).map(i => i.key) : [])
  const runLive = (row: StepsRow) => state.running && (row.worked ? row.items.some(item => runningTurnKeys.has(item.key)) : row.trailing)
  // One line: only the newest running section is the live line; an earlier one (a question split the turn) reads as settled.
  const lastLiveId = [...drawn].reverse().find((r): r is StepsRow => r.type === 'steps' && runLive(r))?.id
  const renderItem = (item: TranscriptItem) => (
    <Item
      key={drawKey(chatItemKey(item.key))}
      item={item}
      author={author}
      face={face}
      newest={item.key === newestReply}
      onQuote={onQuote ? stable.quote : undefined}
      jump={jump}
      onRetry={actions.retryKey.has(item.key) ? stable.retry : undefined}
      onEdit={actions.editTurns.has(item.key) ? forItem(item.key).edit : undefined}
      onFollowUp={(actions.followUpKey === item.key || placedFollowUp?.reply === item.key) && onCommand ? stable.command : undefined}
      boards={item.kind === 'assistant' ? placement.placed.get(item.key) : undefined}
      followUps={placedFollowUp?.reply === item.key ? placedFollowUp.next : undefined}
      thinkingToggle={item.kind === 'assistant' ? thinkingToggle : undefined}
      expandTools={display.expandTools}
      openThinking={item.kind === 'thinking' ? display.openThinking : undefined}
      live={item.kind === 'thinking' ? runningTurnKeys.has(item.key) : undefined}
      onOpenCall={onOpenCall ? stable.openCall : undefined}
      teammates={teammates}
      followedUp={followedUpKeySet.has(item.key)}
      speed={item.kind === 'assistant' && !item.commentaryOf && !item.streaming ? replySpeedFor(replySpeeds, item, newestReply, state.running) : undefined}
      servedBy={item.kind === 'assistant' && !item.commentaryOf && !item.streaming ? replyProvidersFor(replySpeeds, item, newestReply, state.running) : undefined}
      repliedTo={repliesToTeammates.get(item.key)}
      inboundAuthor={item.kind === 'user' && item.inbound ? inboundAuthor : undefined}
      onReact={onReact && reactable(item) ? forItem(item.key).react : undefined}
      onBranch={onBranch && item.kind === 'assistant' && !item.commentaryOf && !item.streaming ? forItem(item.key).branch : undefined}
      pinToggle={
        pins && item.kind === 'assistant' && !item.commentaryOf && !item.streaming
          ? { label: pinnedKeys.has(item.key) ? t('Unpin reply') : t('Pin reply'), onSelect: forItem(item.key).pin }
          : undefined
      }
    />
  )
  const togglePin = (item: { key: string; text: string }) => {
    if (!pins) return
    const existing = pinFor({ kind: 'assistant', ...item }, pins.list, state.items)
    if (existing) pins.unpin(existing)
    else pins.pin(item)
  }
  latest.current.togglePin = togglePin

  // Right-click in a finished reply or expanded report: Copy and Quote. Only replies can be pinned.
  // Right-click on one of the chat's own notes: Copy and Remove (issue 3696).
  const [selectionMenu, setSelectionMenu] = useState<{ x: number; y: number; key: string; text: string; at?: number; note?: true } | null>(null)
  const closeSelectionMenu = useCallback(() => setSelectionMenu(null), [])
  const selectionMenuRef = useRef(selectionMenu)
  selectionMenuRef.current = selectionMenu

  // Floating quick-reply pill and inline popover on text selection (drag, double-click, triple-click, or keyboard).
  const [selectionReply, setSelectionReply] = useState<{ key: string; text: string; at?: number; rect: SelectionRect; open: boolean } | null>(null)
  const selectionReplyRef = useRef(selectionReply)
  selectionReplyRef.current = selectionReply
  const selectingRef = useRef(false)
  const selectionTimer = useRef<number | null>(null)
  const closeSelectionReply = useCallback(() => {
    const wasOpen = !!selectionReplyRef.current?.open
    setSelectionReply(null)
    if (!wasOpen) return
    // Put focus back in this pane's composer textarea so dismissing never leaves focus on document.body.
    const pane = scroller.current?.closest('.chat, .beside-chat, .quick-ask') ?? scroller.current?.parentElement
    const box = pane?.querySelector<HTMLTextAreaElement>('.composer-wrap textarea')
    box?.focus({ preventScroll: true })
  }, [])

  useEffect(() => {
    setSelectionReply(null)
  }, [chatId])

  const readSelectionForReply = useCallback(() => {
    if (!onQuote || selectionMenuRef.current) return
    const sel = window.getSelection()
    if (!sel || sel.isCollapsed || !sel.anchorNode || !scroller.current?.contains(sel.anchorNode)) {
      if (!selectionReplyRef.current?.open) setSelectionReply(null)
      return
    }
    const selected = replySelection()
    const item = selected && latest.current.state.items.find(i => i.key === selected.key)
    if (!selected || !item || !(item.kind === 'cron' || item.kind === 'result' || (item.kind === 'assistant' && !item.streaming))) {
      if (!selectionReplyRef.current?.open) setSelectionReply(null)
      return
    }
    const rect = selectionAnchorRect()
    if (!rect) return
    setSelectionReply({ key: selected.key, text: selected.text, ...(selected.at ? { at: selected.at } : {}), rect, open: false })
  }, [onQuote])

  useEffect(() => {
    if (!onQuote) {
      setSelectionReply(null)
      return
    }
    const onMouseUp = (e: MouseEvent) => {
      if (!selectingRef.current) return
      selectingRef.current = false
      if (e.button === 2) return
      if (selectionTimer.current) clearTimeout(selectionTimer.current)
      // Wait a tick so double-click and triple-click settle their final browser selection range.
      selectionTimer.current = window.setTimeout(() => {
        selectionTimer.current = null
        readSelectionForReply()
      }, 0)
    }
    const onSelectionChange = () => {
      if (selectingRef.current || selectionReplyRef.current?.open) return
      readSelectionForReply()
    }
    const box = scroller.current
    const onScroll = () => {
      if (selectionReplyRef.current) closeSelectionReply()
    }
    window.addEventListener('mouseup', onMouseUp)
    document.addEventListener('selectionchange', onSelectionChange)
    box?.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      if (selectionTimer.current) {
        clearTimeout(selectionTimer.current)
        selectionTimer.current = null
      }
      window.removeEventListener('mouseup', onMouseUp)
      document.removeEventListener('selectionchange', onSelectionChange)
      box?.removeEventListener('scroll', onScroll)
    }
  }, [onQuote, readSelectionForReply, closeSelectionReply])

  const submitSelectionReply = useCallback(
    (comment: string, sendNow: boolean) => {
      const current = selectionReplyRef.current
      if (!current || !onQuote) return
      const trimmed = comment.trim()
      onQuote(
        quoteRequest({
          reply: {
            author,
            text: current.text,
            ...(trimmed ? { comment } : {}),
            source: current.key,
            passage: true,
            ...(current.at ? { at: current.at } : {})
          },
          ...(sendNow ? { sendNow: true } : { quiet: true })
        })
      )
      window.getSelection()?.removeAllRanges()
      setSelectionReply(null)
    },
    [author, onQuote]
  )

  const onContextMenu = (e: React.MouseEvent) => {
    setSelectionReply(null)
    const selected = replySelection()
    const item = selected && state.items.find(i => i.key === selected.key)
    if (selected && item && (item.kind === 'cron' || item.kind === 'result' || (item.kind === 'assistant' && !item.streaming))) {
      e.preventDefault()
      setSelectionMenu({ x: e.clientX, y: e.clientY, key: selected.key, text: selected.text, ...(selected.at ? { at: selected.at } : {}) })
      return
    }
    // A link or control inside a note keeps its own menu (Copy Link and the like).
    const target = e.target instanceof Element ? e.target : null
    if (!onRemoveNote || !target || target.closest('a[href], button, input, textarea')) return
    const box = target.closest<HTMLElement>('.command-output[data-key]')
    const note = box ? state.items.find(i => i.key === box.dataset.key && i.kind === 'output') : undefined
    if (!box || !note || note.kind !== 'output') return
    e.preventDefault()
    // Copy takes the passage selected inside the note, as a reply's does, else the whole note.
    const selection = window.getSelection()
    const inside = !!selection && !selection.isCollapsed && !!selection.anchorNode && !!selection.focusNode
      && box.contains(selection.anchorNode) && box.contains(selection.focusNode)
    const picked = inside ? selection.toString() : ''
    setSelectionMenu({ x: e.clientX, y: e.clientY, key: note.key, text: picked.trim() ? picked : note.text, note: true })
  }
  const selectionItems = (menu: { key: string; text: string; at?: number; note?: true }): MessageMenuItem[] => {
    if (menu.note) {
      return [
        { label: t('Copy'), onSelect: () => void navigator.clipboard.writeText(menu.text) },
        ...(onRemoveNote ? [{ label: t('Remove'), onSelect: () => onRemoveNote(menu.key) }] : [])
      ]
    }
    const item = state.items.find(i => i.key === menu.key)
    const reply = item && item.kind === 'assistant' && !item.commentaryOf ? { kind: 'assistant', key: item.key, text: item.text } : null
    const pinnedPassage = pins && reply ? pinForPassage(menu.text, reply, pins.list, state.items) : undefined
    return [
      { label: t('Copy'), onSelect: () => void navigator.clipboard.writeText(menu.text) },
      ...(onQuote ? [{ label: t('Quote'), onSelect: () => onQuote(quoteRequest({ reply: { author, text: menu.text, source: menu.key, passage: true, ...(menu.at ? { at: menu.at } : {}) } })) }] : []),
      ...(pins && reply
        ? [
            pinnedPassage
              ? { label: t('Unpin'), onSelect: () => pins.unpin(pinnedPassage) }
              : { label: t('Pin'), onSelect: () => pins.pin({ key: reply.key, text: reply.text }, menu.text) }
          ]
        : [])
    ]
  }

  return (
    <PictureProfile.Provider value={profile}>
      <MediaPlace.Provider value={mediaChat}>
      <DirectivePlace.Provider value={directivePlace}>
      <FoldChat.Provider value={foldChatKey(profile, chatId)}>
      <PictureGallery.Provider value={pictureGallery}>
      {pins && barPins.length ? <PinnedReplyBar pins={barPins} jump={jumpToPin} onUnpin={pins.unpin} onLabel={pins.label} onShowAll={pins.showAll} /> : null}
      <ReplyAnnouncer
        state={state}
        chat={`${profile ?? ''}\n${chatId ?? ''}`}
        loading={loading}
        author={author}
        whole={display.readWholeReplies}
        waits={requests.length > 0}
        lapsed={expired.length}
        inCall={inCall}
        silent={reply => repliesToTeammates.has(reply.key)}
      />
      {/* No live region: a reply streams in here in fragments, with its tools' raw details (replyAnnouncer.ts says it once). */}
      <div
        className="transcript"
        ref={scroller}
        onMouseDown={e => {
          if (e.button !== 0 || !onQuote) return
          selectingRef.current = true
          if (selectionTimer.current) {
            clearTimeout(selectionTimer.current)
            selectionTimer.current = null
          }
          if (selectionReplyRef.current && !selectionReplyRef.current.open) setSelectionReply(null)
        }}
        onContextMenu={onContextMenu}
      >
        <div className="transcript-inner" ref={transcriptInner}>
          {quoteDesk && quoteMarks.length ? <QuoteMarks marks={quoteMarks} scroller={scroller} inner={transcriptInner} rows={drawn} onEdit={n => quoteDesk.edit(n)} /> : null}
          {loadingOlder && drawnWindow.start === 0 ? <div className="notice">{t('Loading earlier messages…')}</div> : null}
          {loading && shown.length === 0 ? <div className="notice">{t('Loading…')}</div> : null}
          {error ? <div className="notice error" role="alert">{error}</div> : null}
          {!loading && !error && shown.length === 0 ? (
            <div className="welcome">
              <h2>{t('What can Hermes do for you?')}</h2>
              <WelcomeKeys />
            </div>
          ) : null}
          {drawn.map(row =>
            row.type === 'steps' ? (
              <StepRun key={drawKey(chatItemKey(row.id))} row={row} live={runLive(row) && (!oneLine || row.id === lastLiveId)} onLine={row.id === lastLiveId ? setLineDrawn : undefined} expandTools={display.expandTools} openWhileRunning={display.openRunningSteps} openThinking={display.openThinking} thinkingLive={row.items.some(item => runningTurnKeys.has(item.key))} summaries={summaries} oneLine={oneLine} waiting={waiting} onAnswer={revealRequest}>
                {row.items.map(renderItem)}
              </StepRun>
            ) : row.type === 'reviews' ? (
              <ReviewRun key={drawKey(chatItemKey(row.id))} count={row.items.length}>
                {row.items.map(renderItem)}
              </ReviewRun>
            ) : row.item.kind === 'tool' && isStep(row.item) ? (
              <LoneStep key={drawKey(`lone-${chatItemKey(row.item.key)}`)} step={row.item} live={state.running && row === rows[rows.length - 1]} summaries={summaries}>
                {renderItem(row.item)}
              </LoneStep>
            ) : (
              renderItem(row.item)
            )
          )}
          {expired
            .filter(e => !requests.some(r => r.id === e.request.id))
            .map(e => (
              <ExpiredClarifyCard key={drawKey(`expired-${e.request.id}`)} expired={e} onAnswer={onQuote ? text => onQuote(quoteRequest({ text })) : undefined} />
            ))}
          {requests.map(request => (
            <RequestCard key={drawKey(`request-${request.id}`)} request={request} arrives />
          ))}
          {state.running && (state.status || !replyStreams(state.items)) ? (
            // The turn's line, there until its words stream, as the phone's working line: Hermes' own status,
            // else the running step or thought, Thinking… before the first one and Working… between them, with
            // how long the turn has run, so a long step never reads as a hung chat (issue 1456). Its words
            // and orb are the Bots line's (liveDoing, orbForDoing), so the two never disagree.
            <div className={!state.status && lineDrawn ? 'status-line echoes' : 'status-line'}>
              <Orb state={orbForDoing(liveDoing(state.items, state.status))} />
              {liveDoing(state.items, state.status) ?? t('Working…')}
              {turnStarted !== null ? <Elapsed since={turnStarted} face="clock" /> : null}
              {lineBar ? <StepBar bar={lineBar} /> : null}
            </div>
          ) : null}
        </div>
        {/* A running turn's line and a waiting question speak for themselves. By chat, so a mark never fades out over the next one. */}
        <JumpToLatest key={chatId} scroller={scroller} checking={checking && shown.length > 0 && !state.running && requests.length === 0} onJump={() => {
            // Back to the latest: a jump's hold is over, a pin still being read for gives way, and replies are followed again.
            dropReveals.current()
            jumpUntil.current = 0
            pinned.current = true
          }}
        />
      </div>
      {selectionMenu ? <SelectionMenu at={selectionMenu} items={selectionItems(selectionMenu)} onClose={closeSelectionMenu} /> : null}
      {selectionReply && !selectionMenu && onQuote ? (
        <SelectionQuickReply
          key={`${selectionReply.key}-${selectionReply.at ?? 0}-${selectionReply.text}`}
          author={author}
          text={selectionReply.text}
          rect={selectionReply.rect}
          open={selectionReply.open}
          sendState={quoteSendState}
          boundsEl={scroller}
          onOpen={() => setSelectionReply(current => (current ? { ...current, open: true } : null))}
          onAdd={comment => submitSelectionReply(comment, false)}
          onSend={comment => submitSelectionReply(comment, true)}
          onClose={closeSelectionReply}
        />
      ) : null}
      </PictureGallery.Provider>
      </FoldChat.Provider>
      </DirectivePlace.Provider>
      </MediaPlace.Provider>
    </PictureProfile.Provider>
  )
}

/** The empty chat's hint, following Settings › Keys & Quick Ask › Enter sends (issue 1065). */
function WelcomeKeys() {
  const enterSends = useEnterSends()
  if (enterSends) return <span>{t('Ask anything. Enter sends, Shift Enter adds a line.')}</span>
  return (
    <span>
      {window.conduit.platform === 'darwin'
        ? t('Ask anything. ⌘ Enter sends, Enter adds a line.')
        : t('Ask anything. Ctrl Enter sends, Enter adds a line.')}
    </span>
  )
}
