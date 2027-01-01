/**
 * Review cards (plugin 0.147+), after the phone's RichReviewCardViews: a quick pick draws its
 * options in the chat to tap one and send it; a review lists its decisions and opens the review
 * sheet, where each option's page draws at a phone, tablet or desktop width, light or dark, and
 * each decision is marked Approve, Change or Skip with a note. A round already marked, and earlier
 * rounds, open read-only with their marks. The pages are the host's (GET /boards/reviews) and draw
 * through the same sandboxed page frame as a reply's preview, so they run their own scripts with
 * nothing of Conduit's; the marks go as a tap with action "review", then the user's message.
 */
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { t } from '@shared/i18n'
import type { Card } from '../state/boards'
import { CardChatContext, TapNotSent, sendReviewTap, setTapState, tapKey, tapState, useTapStates, type CardChat } from '../state/cardActions'
import {
  MAX_REVIEW_NOTE,
  REVIEW_ACTION,
  ROW_FRESH_MS,
  anyMarkComplete,
  forgetReviewRound,
  keepReviewDraft,
  keptReviewDraft,
  keptReviewRound,
  loadReviewRound,
  parseReview,
  reviewHasPages,
  reviewLabel,
  reviewMessage,
  reviewPage,
  reviewQuickPick,
  reviewTap,
  type MarkKind,
  type Review,
  type ReviewDecision,
  type ReviewMark,
  type ReviewOption,
  type ReviewRound,
  type ReviewRoundRef,
  type ReviewSettled
} from '../state/reviewCards'
import { HeldButton } from './HeldButton'
import { Icon } from './icons'
import { OverWindow } from './OverWindow'
import { PageFrame, PageFull } from './PagePreview'
import { PictureProfile } from './Picture'
import { inSelectMenu } from './Select'

/** The widths a page is laid out at, as on the device it's for. */
const WIDTHS = { phone: 390, tablet: 820, desktop: 1280 } as const
type WidthKind = keyof typeof WIDTHS
const MARK_KINDS: readonly MarkKind[] = ['approve', 'change', 'skip']

const optionName = (option: ReviewOption): string => `${option.id} · ${option.label}`

const markWord = (kind: MarkKind): string => (kind === 'approve' ? t('Approve') : kind === 'change' ? t('Change') : t('Skip'))
const markSymbol = (kind: MarkKind): string => (kind === 'approve' ? '✓' : kind === 'change' ? '✎' : '→')

/** A note being typed: kept as typed (no trimming) up to the plugin's 2,000 code points. */
const typingNote = (value: string): string => [...value].slice(0, MAX_REVIEW_NOTE).join('')

// A page's address on the page scheme, one per option's HTML while the window is open: a card's tile,
// the sheet and full screen all show the same page, not a new address each time.
const pageUrls = new Map<string, Promise<string | null>>()
const MAX_PAGE_URLS = 80

function reviewPageUrl(html: string): Promise<string | null> {
  const ask = (): Promise<string | null> => {
    try {
      return window.conduit.pageUrl(html).then(
        url => url ?? null,
        () => null
      )
    } catch {
      return Promise.resolve(null)
    }
  }
  // One that couldn't be made is asked for again the next time it's drawn.
  const keep = (asked: Promise<string | null>): Promise<string | null> => {
    pageUrls.set(html, asked)
    void asked.then(url => {
      if (!url && pageUrls.get(html) === asked) pageUrls.delete(html)
    })
    return asked
  }
  let found = pageUrls.get(html)
  if (!found) {
    found = keep(ask())
    while (pageUrls.size > MAX_PAGE_URLS) pageUrls.delete(pageUrls.keys().next().value!)
    return found
  }
  // The main process keeps the newest 40 pages only: one it has forgotten is made again from the same HTML.
  return found.then(async url => {
    if (!url || typeof window.conduit.pageServed !== 'function') return url
    const served = await window.conduit.pageServed(url).catch(() => true)
    if (served) return url
    return keep(ask())
  })
}

/** The address for a page's HTML: undefined while it's asked for, null when it can't be shown. */
function usePageUrl(html: string | undefined): string | null | undefined {
  const [url, setUrl] = useState<string | null | undefined>(undefined)
  useEffect(() => {
    if (!html) {
      setUrl(undefined)
      return
    }
    let live = true
    setUrl(undefined)
    void reviewPageUrl(html).then(address => {
      if (live) setUrl(address)
    })
    return () => {
      live = false
    }
  }, [html])
  return url
}

/** A round as loaded, with whether the host answered for it and how the last read went. */
interface RoundState {
  round: ReviewRound | null
  known: boolean
  failed: boolean
  stale: boolean
}

/**
 * A review's round: `row` keeps the round read for a while (a card's row is drawn again each time
 * it scrolls back) and a round already sent is not asked for again; the sheet always asks the host
 * again, since another device may have marked it. A failed read keeps what was read before and
 * says whether the pages need the host (failed) or the round just shows stale.
 */
function useReviewRound(ref: ReviewRoundRef, review: Review, mode: 'row' | 'sheet'): RoundState & { reload: () => void } {
  const key = [ref.host ?? '', ref.profile ?? '', ref.id, ref.round].join('\u001F')
  const [state, setState] = useState<RoundState>(() => {
    const kept = keptReviewRound(ref)
    return { round: kept, known: kept?.wasSent === true, failed: false, stale: false }
  })
  const [attempt, setAttempt] = useState(0)
  const reads = useRef(0)
  useEffect(() => {
    const kept = keptReviewRound(ref)
    if (mode === 'row' && kept?.wasSent) {
      setState({ round: kept, known: true, failed: false, stale: false })
      return
    }
    setState({ round: kept, known: kept?.wasSent === true, failed: false, stale: false })
    const read = ++reads.current
    let live = true
    const options = mode === 'row' ? { fresh: !!kept, freshFor: ROW_FRESH_MS } : { fresh: true }
    void loadReviewRound(ref, options).then(
      round => {
        if (!live || reads.current !== read) return
        setState({ round, known: true, failed: false, stale: false })
      },
      () => {
        if (!live || reads.current !== read) return
        const fallback = keptReviewRound(ref)
        const failed = fallback === null && reviewHasPages(review)
        setState({ round: fallback, known: false, failed, stale: !failed })
      }
    )
    return () => {
      live = false
    }
    // The ref's own fields make the key; another round, host or profile reads for it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, mode, attempt, review])
  const reload = useCallback(() => setAttempt(count => count + 1), [])
  return { ...state, reload }
}

/** One option's picture or page in a box, the page laid out at `width` and scaled down to fit. */
function ReviewPreview({
  option,
  html,
  width,
  light,
  height
}: {
  option: ReviewOption
  html: string | undefined
  width: number
  light?: boolean
  height: number
}) {
  const url = usePageUrl(option.kind === 'page' ? html : undefined)
  const [box, setBox] = useState<HTMLDivElement | null>(null)
  const [boxWidth, setBoxWidth] = useState(0)
  useEffect(() => {
    if (!box) return
    const read = () => setBoxWidth(box.clientWidth)
    read()
    if (typeof ResizeObserver === 'function') {
      const observer = new ResizeObserver(read)
      observer.observe(box)
      return () => observer.disconnect()
    }
    window.addEventListener('resize', read)
    return () => window.removeEventListener('resize', read)
  }, [box])
  // A light or dark preview has its own backdrop behind the page, as the phone's does.
  const background = light === undefined ? undefined : light ? '#ffffff' : '#000000'
  if (option.kind === 'image') {
    return (
      <div ref={setBox} className="shown-review-preview" style={{ height, background }}>
        {option.url ? <img src={option.url} alt="" referrerPolicy="no-referrer" /> : null}
      </div>
    )
  }
  const scale = boxWidth > 0 ? Math.min(1, boxWidth / width) : 1
  const frameHeight = height / scale
  return (
    <div ref={setBox} className="shown-review-preview" style={{ height, background }}>
      {url === undefined ? (
        <span className="meta shown-review-loading">{t('Loading…')}</span>
      ) : url === null ? (
        <span className="meta shown-review-loading">{optionName(option)}</span>
      ) : (
        <div className="shown-review-scaler" style={{ width, height: frameHeight, transform: `scale(${scale})` }}>
          <PageFrame url={url} title={optionName(option)} height={frameHeight} inline light={light} />
        </div>
      )}
    </div>
  )
}

/** An option over the whole window: its page at the phone's width, or its picture. */
function ReviewFull({ option, html, light, onClose }: { option: ReviewOption; html: string | undefined; light?: boolean; onClose: () => void }) {
  const url = usePageUrl(option.kind === 'page' ? html : undefined)
  useEffect(() => {
    if (option.kind === 'page' && url) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !inSelectMenu(event)) {
        event.preventDefault()
        event.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [option.kind, url, onClose])
  if (option.kind === 'page' && url) return <PageFull url={url} name={optionName(option)} onClose={onClose} light={light} />
  return (
    <OverWindow>
      <div className="page-full review-full" role="dialog" aria-modal="true" aria-label={optionName(option)} tabIndex={-1}>
        <div className="page-full-head">
          <span className="page-preview-name">{optionName(option)}</span>
          <button type="button" className="secondary" onClick={onClose}>
            {t('Done')}
          </button>
        </div>
        {option.kind === 'image' && option.url ? (
          <img className="review-full-picture" src={option.url} alt={option.label} referrerPolicy="no-referrer" />
        ) : (
          <div className="page-frame page-frame-loading" />
        )}
      </div>
    </OverWindow>
  )
}

function MarkBadge({ mark, decision }: { mark: ReviewMark; decision: ReviewDecision }) {
  const option = mark.kind !== 'skip' && mark.option ? decision.options.find(each => each.id === mark.option) : undefined
  return (
    <span className={`shown-review-mark ${mark.kind}`}>
      <span aria-hidden="true">{markSymbol(mark.kind)}</span>
      {markWord(mark.kind)}
      {option ? ` ${option.id}` : ''}
    </span>
  )
}

function SettledLines({ settled }: { settled: ReviewSettled[] }) {
  if (!settled.length) return null
  return (
    <div className="shown-review-settled">
      {settled.map((entry, index) => (
        <div key={index} className="shown-review-settled-row">
          <span className={entry.approved ? 'good' : 'meta'} aria-hidden="true">
            {entry.approved ? '✓' : '→'}
          </span>
          <span>{[entry.title, entry.choice].filter(Boolean).join(': ')}</span>
          <span className="meta">{entry.approved ? t('Approved earlier') : t('Skipped earlier')}</span>
        </div>
      ))}
    </div>
  )
}

/** "Pick one", or the review's round, and the workstream it's for. */
function ReviewHeader({ review }: { review: Review }) {
  const quick = reviewQuickPick(review)
  return (
    <div className="shown-review-head">
      <span className="shown-review-kind">
        <Icon name={quick ? 'hand' : 'screen'} />
        {quick ? t('Pick one') : `${t('Review')} · ${t('Round')} ${review.round}`}
      </span>
      {review.forRef ? <span className="shown-review-for">{t('For {ref}', { ref: review.forRef })}</span> : null}
    </div>
  )
}

/** One option's preview and its expansions, a button choosing it over the preview. */
function OptionPanel({
  option,
  chosen,
  editable,
  html,
  width,
  light,
  onChoose,
  onFull
}: {
  option: ReviewOption
  chosen: boolean
  editable: boolean
  html: string | undefined
  width: number
  light?: boolean
  onChoose: () => void
  onFull: () => void
}) {
  const name = optionName(option)
  return (
    <div className={`shown-review-option${chosen ? ' on' : ''}`}>
      <div className="shown-review-option-preview">
        <ReviewPreview option={option} html={html} width={width} light={light} height={360} />
        <button
          type="button"
          className="shown-review-pick"
          aria-label={option.recommended ? `${name}, ${t('Recommended')}` : name}
          aria-pressed={chosen}
          disabled={!editable}
          onClick={onChoose}
        />
        <button type="button" className="shown-review-expand" aria-label={`${t('Open full screen')}, ${name}`} onClick={onFull}>
          <span aria-hidden="true">⤢</span>
        </button>
      </div>
      <div className="shown-review-option-head">
        <strong>{name}</strong>
        {option.recommended ? <span className="shown-composed-badge accent">{t('Recommended')}</span> : null}
      </div>
      {option.text ? <div className="meta shown-review-option-text">{option.text}</div> : null}
    </div>
  )
}

/** A review card: a quick pick in the chat, or the review's decisions and the sheet that marks them. */
export function ReviewCard({ card }: { card: Card }) {
  const review = useMemo(() => parseReview(card), [card])
  if (!review) return null
  // Another card in this card's place starts over, as does another round of it.
  return <ReviewCardBody key={`${review.id}\u001F${review.round}`} card={card} review={review} />
}

function ReviewCardBody({ card, review }: { card: Card; review: Review }) {
  const place = useContext(CardChatContext)
  const pictureProfile = useContext(PictureProfile)
  // A kept card page can't send or read the host's pages.
  const context = place?.page ? null : place
  const host = context?.host
  const profile = place?.profile || pictureProfile
  const ref = useMemo<ReviewRoundRef>(() => ({ id: review.id, round: review.round, host, profile }), [review.id, review.round, host, profile])
  const { round, known, failed, stale, reload } = useReviewRound(ref, review, 'row')
  useTapStates()
  const quick = reviewQuickPick(review)
  const decision = quick ? review.decisions[0]! : null
  const key = context ? tapKey(card, REVIEW_ACTION, context.chat) : null
  const state = key ? tapState(key) : null
  const sent = state === 'sent' || round?.wasSent === true
  // Kept for the card and chat while the window is open: a card scrolled away and back has what was picked and typed.
  const [picked, setPicked] = useState<string | null>(() => keptReviewDraft(key)?.picked ?? null)
  const [note, setNote] = useState(() => keptReviewDraft(key)?.note ?? '')
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (quick) keepReviewDraft(key, sent || (!picked && !note) ? null : { picked, note, marks: {}, choices: {} })
  }, [quick, key, sent, picked, note])
  const [reviewing, setReviewing] = useState(false)
  const [fullScreen, setFullScreen] = useState<{ option: ReviewOption; html: string | undefined } | null>(null)
  const [sendFailed, setSendFailed] = useState<'unsent' | 'unreached' | null>(null)
  // Said once, for a send made here: a round sent earlier is the chat's history.
  const [justSent, setJustSent] = useState(false)
  // A failed load is said once the user asked again: a card drawn as the chat scrolls says nothing by itself.
  const [retried, setRetried] = useState(false)
  const retry = () => {
    // Try again goes while it reads: the card keeps the keyboard.
    if (root.current?.contains(document.activeElement)) root.current.focus({ preventScroll: true })
    setRetried(true)
    reload()
  }
  const canPick = !!context?.taps && !sent
  const shownPick = decision ? (round?.marks[decision.id]?.option ?? picked) : null

  const sendPick = () => {
    if (!context || !decision || !picked || !key) return
    const marks: Record<string, ReviewMark> = { [decision.id]: { kind: 'approve', option: picked, note } }
    const label = reviewLabel(review)
    const tap = reviewTap(review, marks, '', label)
    const message = reviewMessage(review, marks, label, card.title)
    setTapState(key, 'sending')
    setSendFailed(null)
    sendReviewTap(context, card, tap, message).then(
      () => {
        // The note and Send go with the answer: the card itself keeps the keyboard.
        if (root.current?.contains(document.activeElement)) root.current.focus({ preventScroll: true })
        setTapState(key, 'sent')
        setJustSent(true)
        forgetReviewRound(ref)
        reload()
      },
      error => {
        setTapState(key, null)
        setSendFailed(error instanceof TapNotSent && error.reached ? 'unsent' : 'unreached')
      }
    )
  }

  return (
    <div className="shown-review" ref={root} role="group" tabIndex={-1} aria-label={card.title || t('Review')}>
      <ReviewHeader review={review} />
      {quick && decision ? (
        <div className="shown-review-quick">
          {decision.text ? <p className="shown-review-text">{decision.text}</p> : null}
          <div className="shown-review-tiles">
            {decision.options.map(option => {
              const selected = shownPick === option.id
              const html = reviewPage(round, decision.id, option.id)
              return (
                <div key={option.id} className={`shown-review-tile${selected ? ' on' : ''}`}>
                  <div className="shown-review-tile-preview">
                    <ReviewPreview option={option} html={html} width={WIDTHS.phone} height={110} />
                    <button
                      type="button"
                      className="shown-review-pick"
                      aria-label={optionName(option)}
                      aria-pressed={selected}
                      disabled={!canPick}
                      onClick={() => canPick && setPicked(option.id)}
                    />
                    <button
                      type="button"
                      className="shown-review-expand"
                      aria-label={`${t('Open full screen')}, ${optionName(option)}`}
                      onClick={() => setFullScreen({ option, html })}
                    >
                      <span aria-hidden="true">⤢</span>
                    </button>
                  </div>
                  <div className="shown-review-tile-label">
                    <strong>{optionName(option)}</strong>
                    {option.recommended ? <span className="shown-composed-badge accent">{t('Recommended')}</span> : null}
                    {selected ? (
                      <span className="shown-review-check" aria-hidden="true">
                        <Icon name="check" />
                      </span>
                    ) : null}
                  </div>
                  {option.text ? <div className="meta shown-review-option-text">{option.text}</div> : null}
                </div>
              )
            })}
          </div>
          {!sent && known && canPick && context ? (
            <div className="shown-review-quick-send">
              <input
                type="text"
                className="shown-review-note"
                aria-label={t('Add a note (optional)')}
                placeholder={t('Add a note (optional)')}
                value={note}
                onChange={event => setNote(typingNote(event.target.value))}
              />
              <HeldButton type="button" className="primary" held={picked === null || state !== null || !context.canSend} onClick={sendPick}>
                {state === 'sending' ? '…' : t('Send')}
              </HeldButton>
            </div>
          ) : null}
        </div>
      ) : (
        <div className="shown-review-decisions">
          {review.decisions.map(each => {
            const mark = round?.marks[each.id]
            return (
              <div key={each.id} className="shown-review-row">
                <strong className="shown-review-row-title">{each.title}</strong>
                {mark ? <MarkBadge mark={mark} decision={each} /> : <span className="meta">{each.options.map(option => option.id).join(' · ')}</span>}
              </div>
            )
          })}
        </div>
      )}
      <SettledLines settled={review.settled} />
      {failed ? (
        <div className="meta shown-review-error">
          <span role={retried ? 'alert' : undefined}>{t("The options couldn't be loaded.")}</span>{' '}
          <button type="button" className="link" onClick={retry}>
            {t('Try again')}
          </button>
        </div>
      ) : stale ? (
        <button type="button" className="link" onClick={retry}>
          {t('Try again')}
        </button>
      ) : null}
      {sendFailed ? (
        <div className="meta bad" role="alert">
          {sendFailed === 'unsent' ? t("The tap's message didn't go, so Hermes didn't hear it. Try again.") : t("The tap didn't reach Hermes. Try again.")}
        </div>
      ) : null}
      <span className="sr-only" role="status">
        {justSent ? t('Sent') : ''}
      </span>
      {!quick || sent ? (
        <div className="shown-review-foot">
          {sent ? (
            <span className="shown-review-sent">
              <span aria-hidden="true">✓</span> {t('Sent')}
            </span>
          ) : null}
          <span className="spacer" />
          {!quick && context ? (
            <button type="button" className="primary" aria-haspopup="dialog" onClick={() => setReviewing(true)}>
              {t('Review')}
            </button>
          ) : null}
        </div>
      ) : null}
      {reviewing && context ? (
        <ReviewSheet
          card={card}
          review={review}
          context={context}
          profile={profile}
          host={host}
          onClose={() => setReviewing(false)}
          onSent={() => {
            setJustSent(true)
            forgetReviewRound(ref)
            reload()
            setReviewing(false)
          }}
        />
      ) : null}
      {fullScreen ? <ReviewFull option={fullScreen.option} html={fullScreen.html} onClose={() => setFullScreen(null)} /> : null}
    </div>
  )
}

/** The review sheet: each decision marked Approve, Change or Skip with a note, then Send. */
function ReviewSheet({
  card,
  review,
  context,
  profile,
  host,
  onClose,
  onSent
}: {
  card: Card
  review: Review
  context: CardChat
  profile: string | undefined
  host: string | undefined
  onClose: () => void
  onSent: () => void
}) {
  const done = useRef<HTMLButtonElement>(null)
  const [shownRound, setShownRound] = useState<number | null>(null)
  const roundNumber = shownRound ?? review.round
  const ref = useMemo<ReviewRoundRef>(() => ({ id: review.id, round: roundNumber, host, profile }), [review.id, roundNumber, host, profile])
  const { round, known, failed, stale, reload } = useReviewRound(ref, review, 'sheet')
  useTapStates()
  const key = tapKey(card, REVIEW_ACTION, context.chat)
  const state = tapState(key)
  const [decisionIndex, setDecisionIndex] = useState(0)
  // Closed with marks on it (Escape, a click outside), the sheet opens on them again.
  const [choices, setChoices] = useState<Record<string, string>>(() => keptReviewDraft(key)?.choices ?? {})
  const [marks, setMarks] = useState<Record<string, ReviewMark>>(() => keptReviewDraft(key)?.marks ?? {})
  const [note, setNote] = useState(() => keptReviewDraft(key)?.note ?? '')
  useEffect(() => {
    keepReviewDraft(key, state === 'sent' || (!note && !Object.keys(marks).length) ? null : { picked: null, note, marks, choices })
  }, [key, state, note, marks, choices])
  const [width, setWidth] = useState<WidthKind>('phone')
  const [appearance, setAppearance] = useState<'auto' | 'light' | 'dark'>('auto')
  const [fullScreen, setFullScreen] = useState<{ option: ReviewOption; html: string | undefined } | null>(null)
  const [sendFailed, setSendFailed] = useState<'unsent' | 'unreached' | null>(null)
  // Focus once on open: a rerender with a new close callback must not pull focus back.
  useEffect(() => {
    done.current?.focus()
  }, [])
  // An option over the whole window takes Escape itself, and the sheet stays under it.
  const covered = fullScreen !== null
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
  }, [covered, onClose])
  const light = appearance === 'auto' ? undefined : appearance === 'light'
  const own = roundNumber === review.round
  const current = round && round.round === roundNumber ? round : null
  const decisions = own ? review.decisions : (current?.decisions ?? [])
  const at = decisions.length ? Math.min(decisionIndex, decisions.length - 1) : -1
  const decision = at >= 0 ? decisions[at]! : null
  const editable = own && known && current?.wasSent !== true && state !== 'sent' && !!context.taps
  const shownMark = (each: ReviewDecision): ReviewMark | undefined => (editable ? marks[each.id] : current?.marks[each.id])

  const choiceKey = (each: ReviewDecision) => `${roundNumber}/${each.id}`
  const choice = (each: ReviewDecision): string => {
    const chosen = choices[choiceKey(each)]
    if (chosen && each.options.some(option => option.id === chosen)) return chosen
    if (!editable) {
      const marked = shownMark(each)?.option
      if (marked && each.options.some(option => option.id === marked)) return marked
    }
    return each.options.find(option => option.recommended)?.id ?? each.options[0]!.id
  }
  const choose = (option: string, each: ReviewDecision) => {
    if (state === 'sending') return
    setChoices(previous => ({ ...previous, [choiceKey(each)]: option }))
    // An approval or a change follows the option shown, on the round being marked.
    if (!editable) return
    setMarks(previous => {
      const existing = previous[each.id]
      if (!existing || existing.kind === 'skip') return previous
      return { ...previous, [each.id]: { ...existing, option } }
    })
  }
  const setMark = (kind: MarkKind, each: ReviewDecision) => {
    if (state === 'sending') return
    setMarks(previous => {
      const existing = previous[each.id]
      // Tapping the same mark again, with no note, takes it off.
      if (existing && existing.kind === kind && !existing.note) {
        const { [each.id]: _dropped, ...rest } = previous
        return rest
      }
      const next: ReviewMark = { kind, note: existing?.note ?? '', ...(kind === 'skip' ? {} : { option: choice(each) }) }
      return { ...previous, [each.id]: next }
    })
    // On to the next decision not marked yet, as on the phone.
    if (kind !== 'change') {
      const next = decisions.findIndex((each, index) => index > at && !marks[each.id])
      if (next >= 0) setDecisionIndex(next)
    }
  }
  const send = () => {
    const label = reviewLabel(review)
    const tap = reviewTap(review, marks, note, label)
    const message = reviewMessage(review, marks, label, card.title)
    setTapState(key, 'sending')
    setSendFailed(null)
    sendReviewTap(context, card, tap, message).then(
      () => {
        setTapState(key, 'sent')
        forgetReviewRound(ref)
        onSent()
      },
      error => {
        setTapState(key, null)
        setSendFailed(error instanceof TapNotSent && error.reached ? 'unsent' : 'unreached')
      }
    )
  }

  return (
    <OverWindow>
      <div className="shortcuts-backdrop" onClick={onClose}>
        <div
          className="shortcuts-sheet shown-review-sheet"
          role="dialog"
          aria-modal="true"
          aria-label={card.title || t('Review')}
          onClick={event => event.stopPropagation()}
        >
          <header>
            <h2>{card.title || t('Review')}</h2>
            <span className="spacer" />
            <button ref={done} type="button" className="link" onClick={onClose}>
              {t('Close')}
            </button>
          </header>
          <div className="shown-review-tools">
            <label className="meta">
              {t('Width')}
              <select value={width} onChange={event => setWidth(event.target.value as WidthKind)}>
                <option value="phone">{t('Phone')}</option>
                <option value="tablet">{t('Tablet')}</option>
                <option value="desktop">{t('Desktop')}</option>
              </select>
            </label>
            <label className="meta">
              {t('Appearance')}
              <select value={appearance} onChange={event => setAppearance(event.target.value as 'auto' | 'light' | 'dark')}>
                <option value="auto">{t('Automatic')}</option>
                <option value="light">{t('Light')}</option>
                <option value="dark">{t('Dark')}</option>
              </select>
            </label>
            {review.round > 1 ? (
              <label className="meta">
                {t('Round')}
                <select
                  value={roundNumber}
                  onChange={event => {
                    setShownRound(Number(event.target.value))
                    setDecisionIndex(0)
                  }}
                >
                  {Array.from({ length: review.round }, (_, index) => review.round - index).map(number => (
                    <option key={number} value={number}>
                      {number}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
          </div>
          <div className="shown-review-strip" role="group" aria-label={t('Review')}>
            {decisions.map((each, index) => {
              const marked = shownMark(each)
              return (
                <button key={each.id} type="button" className={index === at ? 'chip on' : 'chip'} aria-pressed={index === at} onClick={() => setDecisionIndex(index)}>
                  {marked ? (
                    <span className={`shown-review-mark ${marked.kind}`} aria-hidden="true">
                      {markSymbol(marked.kind)}
                    </span>
                  ) : null}
                  {each.title}
                </button>
              )
            })}
          </div>
          <div className="shown-review-body">
            {decision ? (
              <>
                {decision.text ? <p className="shown-review-text">{decision.text}</p> : null}
                {decision.layout === 'side' ? (
                  <div className="shown-review-side">
                    {decision.options.map(option => (
                      <div key={option.id} className="shown-review-side-cell">
                        <OptionPanel
                          option={option}
                          chosen={choice(decision) === option.id}
                          editable={editable}
                          html={reviewPage(current, decision.id, option.id)}
                          width={WIDTHS[width]}
                          light={light}
                          onChoose={() => choose(option.id, decision)}
                          onFull={() => setFullScreen({ option, html: reviewPage(current, decision.id, option.id) })}
                        />
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="shown-review-switch">
                    <div className="shown-review-segmented" role="group" aria-label={decision.title}>
                      {decision.options.map((option, index) => {
                        const label = decision.layout === 'before_after' && decision.options.length === 2 ? (index === 0 ? t('Before') : t('After')) : option.id
                        return (
                          <button
                            key={option.id}
                            type="button"
                            className={choice(decision) === option.id ? 'on' : undefined}
                            aria-pressed={choice(decision) === option.id}
                            onClick={() => choose(option.id, decision)}
                          >
                            {label}
                          </button>
                        )
                      })}
                    </div>
                    {(() => {
                      const option = decision.options.find(each => each.id === choice(decision))
                      if (!option) return null
                      return (
                        <OptionPanel
                          option={option}
                          chosen
                          editable={editable}
                          html={reviewPage(current, decision.id, option.id)}
                          width={WIDTHS[width]}
                          light={light}
                          onChoose={() => choose(option.id, decision)}
                          onFull={() => setFullScreen({ option, html: reviewPage(current, decision.id, option.id) })}
                        />
                      )
                    })()}
                  </div>
                )}
                {editable ? (
                  <div className="shown-review-marks">
                    <div className="shown-review-mark-buttons" role="group" aria-label={decision.title}>
                      {MARK_KINDS.map(kind => {
                        const currentMark = marks[decision.id]
                        const on = currentMark?.kind === kind
                        const markedOption = currentMark && currentMark.kind !== 'skip' ? decision.options.find(each => each.id === currentMark.option) : undefined
                        return (
                          <button
                            key={kind}
                            type="button"
                            className={`shown-review-mark-button ${kind}${on ? ' on' : ''}`}
                            aria-pressed={on}
                            aria-label={kind === 'skip' || !markedOption ? markWord(kind) : `${markWord(kind)} · ${optionName(markedOption)}`}
                            onClick={() => setMark(kind, decision)}
                          >
                            <span aria-hidden="true">{markSymbol(kind)}</span> {markWord(kind)}
                          </button>
                        )
                      })}
                    </div>
                    {marks[decision.id] && marks[decision.id]!.kind !== 'skip' ? (
                      (() => {
                        const option = decision.options.find(each => each.id === marks[decision.id]!.option)
                        return option ? <div className="meta">{optionName(option)}</div> : null
                      })()
                    ) : null}
                    {marks[decision.id] ? (
                      <input
                        type="text"
                        className="shown-review-note"
                        aria-label={t('Add a note (optional)')}
                        placeholder={t('Add a note (optional)')}
                        value={marks[decision.id]!.note}
                        onChange={event => {
                          const value = typingNote(event.target.value)
                          setMarks(previous => {
                            const existing = previous[decision.id]
                            if (!existing) return previous
                            return { ...previous, [decision.id]: { ...existing, note: value } }
                          })
                        }}
                      />
                    ) : null}
                  </div>
                ) : shownMark(decision) ? (
                  <div className="shown-review-mark-view">
                    <MarkBadge mark={shownMark(decision)!} decision={decision} />
                    {shownMark(decision)!.note ? <div className="meta">{shownMark(decision)!.note}</div> : null}
                  </div>
                ) : !own || current?.wasSent === true ? (
                  <div className="meta">{t('Not marked')}</div>
                ) : null}
              </>
            ) : !failed ? (
              <div className="meta">{t('Loading…')}</div>
            ) : null}
            {failed ? (
              <div className="meta shown-review-error">
                <span role="alert">{t("The options couldn't be loaded.")}</span>{' '}
                <button type="button" className="link" onClick={reload}>
                  {t('Try again')}
                </button>
              </div>
            ) : stale ? (
              <button type="button" className="link" onClick={reload}>
                {t('Try again')}
              </button>
            ) : null}
            {own ? <SettledLines settled={review.settled} /> : null}
            {editable ? (
              <textarea
                className="shown-review-round-note"
                rows={2}
                aria-label={t('Note on this round (optional)')}
                placeholder={t('Note on this round (optional)')}
                value={note}
                onChange={event => setNote(typingNote(event.target.value))}
              />
            ) : current?.note ? (
              <div className="meta shown-review-round-note">{current.note}</div>
            ) : null}
          </div>
          {editable ? (
            <div className="shown-review-sendbar">
              {sendFailed ? (
                <div className="meta bad" role="alert">
                  {sendFailed === 'unsent' ? t("The tap's message didn't go, so Hermes didn't hear it. Try again.") : t("The tap didn't reach Hermes. Try again.")}
                </div>
              ) : null}
              <HeldButton type="button" className="primary shown-review-send" held={!anyMarkComplete(marks) || state !== null || !context.canSend} onClick={send}>
                {state === 'sending' ? '…' : t('Send')}
              </HeldButton>
            </div>
          ) : null}
        </div>
      </div>
      {fullScreen ? <ReviewFull option={fullScreen.option} html={fullScreen.html} light={light} onClose={() => setFullScreen(null)} /> : null}
    </OverWindow>
  )
}
