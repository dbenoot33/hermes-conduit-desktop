import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { t } from '@shared/i18n'
import { gateway } from '../gateway'
import {
  WORK,
  actionTitle,
  answerRequest,
  canAnswerInOwnWords,
  canDismiss,
  goingAheadText,
  questionButtons,
  questionHeadline,
  doing,
  doneCount,
  isActive,
  isForItsBot,
  handOverCaption,
  manageTitle,
  needsYou,
  workMenuItems,
  workTone,
  capacityText,
  parseWork,
  sections,
  shownTitle,
  statusText,
  workPath,
  workRefusal,
  type QuestionAnswer,
  type WorkAction,
  type WorkItem,
  type WorkQuestion,
  type WorkManage,
  type WorkSnapshot
} from '../state/work'
import { CoordinationList } from './CoordinationList'
import { Markdown } from './Markdown'
import { HeldButton } from './HeldButton'
import { Icon } from './icons'
import { timeLabel } from '../state/chats'
import { answeredAsking } from '../state/lockAnswer'
import { askedInOf, type AskedIn, type OpenChat } from '../state/expiredQuestions'
import { useFittedMenu } from '../state/menuFit'
import { useScrollReach } from '../state/scrollReach'
import type { WaitingRow } from '../state/needsYou'
import { useListMotion } from '../state/listMotion'
import { Orb } from './Orb'
import { HelperModelTip } from './Tips'
import { $petsShown, usePet, useStore } from '../state/pets'
import { PetSprite } from './PetSprite'
import { Unfold } from './Unfold'

interface Props {
  profile?: string
  /** A workstream is open in the panel's place: the list stays, out of sight, as it was left (expanded cards, a typed reply, Resolved, its scroll). */
  hidden?: boolean
  botName: string
  snapshot: WorkSnapshot | null
  error: string | null
  onReload: () => void
  /** A question answered here, or work put away or reopened: Needs you reads its list again, so its row goes now. */
  onAnswered?: () => void
  onOpenChat: (item: WorkItem) => void
  /** Reads a row's chat ahead as the pointer or focus reaches it, so opening it draws it at once (desktop#612). */
  onReadAhead?: (item: WorkItem) => void
  onClose: () => void
  /** The dashboard the work is on. */
  host?: string | null
  /** Opens the bot's helper model list; left out where Edit Bot can't open (a chat's own window), which shows no tip on it. */
  onChooseHelper?: () => void
  /** The side panel's tabs, atop it. */
  tabs?: ReactNode
  /** The chat the panel sits beside, so a dismissed question's kept card leaves the chat that asked and no other. */
  openChat?: OpenChat
}

/** What a card just did for the user, shown on it for a moment. */
type WorkDone = 'sent' | 'copied' | 'notified'
const DONE_MS = 2500

type WorkCardAction = WorkAction | WorkManage | 'approve' | 'deny' | 'retry_notification'
const nativeMenuTarget = 'input, textarea, a[href]'

/** A link, a field or text selected in the card keeps the system's own menu, by mouse or keyboard. */
function keepsNativeMenu(card: Element, target: Element): boolean {
  if (target.closest(nativeMenuTarget)) return true
  const sel = window.getSelection()
  return (
    !!sel?.toString().trim() &&
    ((!!sel.anchorNode && card.contains(sel.anchorNode)) || (!!sel.focusNode && card.contains(sel.focusNode)))
  )
}

/** What a refusal on a card was about: once a refresh changes any of it, the refusal is stale. */
const workStamp = (item: WorkItem) => `${item.status}|${item.updatedAt}|${item.closed}|${item.pinned}`

/** A working card's mark: the bot's pet running, when it has one and pets are shown, else the working orb. */
function WorkingMark({ profile }: { profile?: string }) {
  const shown = useStore($petsShown)
  const pet = usePet(profile ?? 'default', undefined, shown)
  return pet ? <PetSprite info={pet} state="run" height={22} /> : <Orb state="working" />
}

/** Tells the Bot Chat again of a saved report whose notice it refused. */
function RetryNotice({ name, notice, busy, onRetry }: { name: string; notice: string; busy: boolean; onRetry: (id: string) => Promise<boolean> }) {
  // The one that went out: until the list is read again its button is still here, and does nothing.
  const [sent, setSent] = useState('')
  const box = useRef<HTMLDivElement>(null)
  // It goes when no notice is left to send, after a refusal too: the keyboard stays on its card.
  useLayoutEffect(() => {
    const here = box.current
    return () => {
      if (here?.contains(document.activeElement)) here.closest('.work-card')?.querySelector<HTMLElement>('.work-card-head')?.focus()
    }
  }, [])
  return (
    <div className="work-notice" ref={box}>
      <span className="meta">{t('Access to the Agent Chat was denied. Once it’s back, send the notice again. The work won’t run again.')}</span>
      <HeldButton
        className="secondary"
        held={busy || sent === notice}
        aria-label={`${t('Retry notification')}, ${name}`}
        onClick={() => void onRetry(notice).then(ok => ok && setSent(notice))}
      >
        {t('Retry notification')}
      </HeldButton>
    </div>
  )
}

function WorkCard({
  item,
  movingFocus,
  botName,
  profile,
  busy,
  problem,
  opened,
  onExpand,
  done,
  onAct,
  onCopyBranch,
  onOpenChat,
  onReadAhead,
  onOpenMenu
}: {
  item: WorkItem
  movingFocus: RefObject<string | null>
  botName: string
  /** The bot's profile: a working card shows its pet at work, when it has one, in the orb's place. */
  profile?: string
  busy: boolean
  problem: string | null
  /** Opened or folded by the user, kept by the panel: a card that changes section is drawn anew there. */
  opened?: boolean
  onExpand: (ref: string, open: boolean) => void
  done: WorkDone | null
  onAct: (ref: string, action: WorkCardAction, body?: Record<string, unknown>) => Promise<boolean>
  onCopyBranch: (item: WorkItem) => Promise<void>
  onOpenChat: (item: WorkItem) => void
  onReadAhead?: (item: WorkItem) => void
  onOpenMenu: (item: WorkItem, x: number, y: number, opener: HTMLElement | null) => void
}) {
  const [opens] = useState(needsYou(item))
  const expanded = opened ?? opens
  const setExpanded = (open: boolean) => onExpand(item.ref, open)
  const [reply, setReply] = useState('')
  const cardRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const card = cardRef.current
    return () => {
      if (card?.contains(document.activeElement)) movingFocus.current = item.ref
    }
  }, [item.ref, movingFocus])
  const now = doing(item)
  const detailActivity = now && !item.checklist.some(step => step.text === now) ? now : null
  // A reason taller than its box scrolls; a keyboard reaches it only while it does (issue 1746).
  const approvalText = useScrollReach<HTMLDivElement>(t('Approval details'), item.approval?.description)

  const act = async (action: WorkCardAction, body: Record<string, unknown> = {}) => {
    const ok = await onAct(item.ref, action, body)
    if (ok && action === 'send') setReply('')
  }

  // A workstream with a chat opens it on one click (Eric 2026-11-21); the chevron opens the card in place.
  const opensChat = item.kind === 'workstream' && !!item.sessionId
  const hasMenu = workMenuItems(item, botName).length > 0
  const handOver = item.manage.find(manage => manage === 'leave_alone' || manage === 'coordinate')
  // Putting it away (or taking it back) shows on every card that allows it, opened or not: one tap, no status to pick.
  const file = item.manage.find(manage => manage === 'resolve' || manage === 'reopen')
  const rowManage = item.manage.filter(manage => manage !== handOver && manage !== file)
  const tone = workTone(item)
  // The mark follows the status, as the phone's BotWorkLook.symbol: a stopped card is grey with a stop mark, not a check.
  const mark =
    tone === 'needs' ? 'bell' : tone === 'working' ? 'orb' : tone === 'failed' ? 'close' : !item.closed && item.status === 'stopped' ? 'stop' : 'check'

  return (
    <div
      ref={cardRef}
      data-motion-key={item.ref}
      className={`work-card tone-${tone}`}
      onContextMenu={e => {
        if (!hasMenu) return
        const target = e.target as Element
        if (keepsNativeMenu(e.currentTarget, target)) return
        e.preventDefault()
        e.stopPropagation()
        const opener = target.closest('button') ?? e.currentTarget.querySelector('button')
        const box = (opener ?? e.currentTarget).getBoundingClientRect()
        // A keyboard-made contextmenu event comes at (0, 0): place it under the card's button instead.
        const fromPointer = e.clientX !== 0 || e.clientY !== 0
        const x = fromPointer ? e.clientX : Math.round(box.left + 12)
        const y = fromPointer ? e.clientY : Math.round(box.bottom)
        onOpenMenu(item, x, y, opener)
      }}
      onKeyDown={e => {
        if (!hasMenu) return
        if (e.key !== 'ContextMenu' && !(e.shiftKey && e.key === 'F10')) return
        const target = e.target as Element
        if (keepsNativeMenu(e.currentTarget, target)) return
        e.preventDefault()
        e.stopPropagation()
        const opener = target.closest('button') ?? e.currentTarget.querySelector('button')
        const box = (opener ?? e.currentTarget).getBoundingClientRect()
        onOpenMenu(item, Math.round(box.left + 12), Math.round(box.bottom), opener)
      }}
    >
      <div className="work-card-top">
        <span className={`status-mark tone-${tone}`} aria-hidden="true">
          {mark === 'orb' ? <WorkingMark profile={profile} /> : <Icon name={mark} />}
        </span>
        <button
          className="work-card-head"
          data-work-ref={item.ref}
          aria-expanded={opensChat ? undefined : expanded}
          title={opensChat ? t('Open {ref}’s chat', { ref: item.ref }) : undefined}
          onPointerEnter={opensChat ? () => onReadAhead?.(item) : undefined}
          onFocus={opensChat ? () => onReadAhead?.(item) : undefined}
          onClick={() => (opensChat ? onOpenChat(item) : setExpanded(!expanded))}
        >
          <span className="work-card-line">
            <span className="work-ref">{item.ref}</span>
            {now ? (
              <span className="meta work-card-activity" title={now}>
                {now}
              </span>
            ) : null}
            {item.pinned ? (
              <span className="meta" aria-label={t('Pinned')}>
                <Icon name="pin" />
              </span>
            ) : null}
            <span className={`status-chip tone-${tone}`} title={statusText(item)}>
              <span className="status-chip-text">{statusText(item)}</span>
            </span>
          </span>
          <span className="work-card-title">{shownTitle(item)}</span>
          {opensChat && isForItsBot(item) && item.reportDeliveryUnconfirmed && !item.screenAsk ? (
            <span className="meta">{t('Report saved. Open this chat to review it.')}</span>
          ) : null}
        </button>
        {opensChat ? (
          <button
            className="work-card-more"
            aria-expanded={expanded}
            aria-label={`${item.ref}: ${t('Details')}`}
            aria-controls={expanded ? `work-details-${item.ref}` : undefined}
            title={t('Details')}
            onClick={() => setExpanded(!expanded)}
          >
            <Icon name="chevronDown" style={expanded ? { transform: 'rotate(180deg)' } : undefined} />
          </button>
        ) : null}
      </div>
      {item.model ? <div className="meta work-model">{t('Runs on {model}', { model: item.model })}</div> : null}
      {item.processes > 0 ? <div className="meta work-processes">{t('Background processes running: {count}', { count: item.processes })}</div> : null}
      {item.checklist.length ? (
        <div className="work-progress" aria-label={t('{done} of {all}', { done: String(doneCount(item)), all: String(item.checklist.length) })}>
          <span className="usage-meter">
            <span style={{ width: `${(doneCount(item) / item.checklist.length) * 100}%` }} />
          </span>
          <span className="meta">{t('{done} of {all}', { done: String(doneCount(item)), all: String(item.checklist.length) })}</span>
        </div>
      ) : null}
      {item.approval ? (
        <div className="work-approval">
          {item.approval.description ? (
            <div className="work-approval-text" ref={approvalText.ref} {...approvalText.reach}>
              {item.approval.description}
            </div>
          ) : null}
          {item.approval.command ? <code>{item.approval.command}</code> : null}
          {!item.approval.approvable ? <div className="meta">{t('This card can’t show all of it. Approve it in its chat, or deny it here.')}</div> : null}
          <div className="pset-actions">
            {item.approval.approvable ? (
              <HeldButton className="primary" held={busy} aria-label={`${t('Approve')}, ${item.ref} ${shownTitle(item)}`} onClick={() => void act('approve', { request_id: item.approval!.requestId })}>
                {t('Approve')}
              </HeldButton>
            ) : null}
            <HeldButton className="secondary" held={busy} aria-label={`${t('Deny')}, ${item.ref} ${shownTitle(item)}`} onClick={() => void act('deny', { request_id: item.approval!.requestId })}>
              {t('Deny')}
            </HeldButton>
          </div>
        </div>
      ) : null}
      {item.retryNotice && !item.closed ? (
        <RetryNotice name={`${item.ref} ${shownTitle(item)}`} busy={busy} notice={item.retryNotice} onRetry={id => onAct(item.ref, 'retry_notification', { notification_id: id })} />
      ) : null}
      <Unfold open={expanded} gap={10}>
        <div id={`work-details-${item.ref}`} className="work-details">
          {detailActivity ? (
            <div>
              <div className="meta">{t('Activity')}</div>
              <div className="work-activity-full">{detailActivity}</div>
            </div>
          ) : null}
          {item.checklist.length ? (
            <ul className="work-checklist">
              {item.checklist.map((step, index) => (
                <li key={index} className={`step-${step.state}`}>
                  {step.text}
                </li>
              ))}
            </ul>
          ) : null}
          {item.result ? (
            <div className="work-result">
              <Markdown text={item.result} />
            </div>
          ) : null}
          {item.error ? <div className="meta">{item.error}</div> : null}
          {item.branch ? (
            <div className="meta work-branch">
              {t('Branch {name}', { name: item.branch })}{' '}
              <button className="link" onClick={() => void onCopyBranch(item)}>
                {done === 'copied' ? t('Copied') : t('Copy Branch')}
              </button>
            </div>
          ) : null}
          {item.actions.includes('send') ? (
            <form
              className="work-reply"
              onSubmit={e => {
                e.preventDefault()
                if (reply.trim()) void act('send', { text: reply.trim() })
              }}
            >
              <input
                value={reply}
                onChange={e => setReply(e.target.value)}
                placeholder={done === 'sent' ? t('Sent') : t('Reply to {ref}…', { ref: item.ref })}
                aria-label={t('Reply to {ref}…', { ref: item.ref })}
                readOnly={busy}
              />
              <HeldButton
                type="submit"
                className={`round send${done === 'sent' && !reply ? ' sent' : ''}`}
                aria-label={t('Send to {ref}', { ref: item.ref })}
                held={busy || !reply.trim()}
              >
                <Icon name={done === 'sent' && !reply ? 'check' : 'send'} />
              </HeldButton>
            </form>
          ) : null}
          <div className="work-buttons">
            {item.sessionId && item.kind === 'workstream' ? (
              <button className="secondary" aria-label={t('Open {ref}’s chat', { ref: item.ref })} onClick={() => onOpenChat(item)}>
                <Icon name="chats" />
                {t('Open chat')}
              </button>
            ) : null}
            {item.actions
              .filter(action => action !== 'send')
              .map(action => (
                <HeldButton key={action} className="secondary" held={busy} onClick={() => void act(action)}>
                  {actionTitle(action)}
                </HeldButton>
              ))}
            {rowManage.length ? (
              <span className="work-manage">
                {rowManage.map(manage => (
                  <HeldButton key={manage} className="ghost" held={busy} onClick={() => void act(manage)}>
                    {manageTitle(manage, botName)}
                  </HeldButton>
                ))}
              </span>
            ) : null}
          </div>
          {handOver ? (
            // Its own row, saying who is kept out and what that means (Eric 2026-11-21: "Leave Alone" was vague).
            <div className="work-hand-over">
              <HeldButton className="secondary" held={busy} onClick={() => void act(handOver)}>
                {manageTitle(handOver, botName)}
              </HeldButton>
              <span className="meta">{handOverCaption(handOver, botName)}</span>
            </div>
          ) : null}
        </div>
      </Unfold>
      <span className="sr-only" role="status">
        {done === 'sent' || done === 'notified' ? t('Sent') : done === 'copied' ? t('Copied') : ''}
      </span>
      {file ? (
        <HeldButton className="secondary work-file" held={busy} onClick={() => void act(file)}>
          <Icon name={file === 'resolve' ? 'check' : 'undo'} />
          {manageTitle(file, botName)}
        </HeldButton>
      ) : null}
      {problem ? <div className="error-text" role="alert">{problem}</div> : null}
    </div>
  )
}

/**
 * A question the bot asked and waits on past its turn, after the phone's
 * BotWorkQuestionCard: Approve and Decline, or one button per choice with the
 * recommended one filled; a kept clarify question with no choices is answered
 * in its chat in words. The answer wakes the chat that asked.
 */
export function QuestionCard({
  question,
  profile,
  onChanged,
  inChat = false,
  askedIn
}: {
  question: WorkQuestion
  profile?: string
  onChanged: () => void
  /** Drawn over the chat that asked, whose composer answers one with no buttons. */
  inChat?: boolean
  /** The chat that asked, where the caller knows it: an answer or dismissal takes the kept card out of that chat only. */
  askedIn?: AskedIn
}) {
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const going = goingAheadText(question)
  // No button to answer with (words only, or an action this app doesn't know): it's answered in its chat.
  const buttons = questionButtons(question)
  // The user's own words (issue 4965): Other… opens the field; one with nothing to tap shows it at once.
  const ownWords = canAnswerInOwnWords(question)
  const [wordsOpen, setWordsOpen] = useState(false)
  const [words, setWords] = useState('')
  const showWords = ownWords && (wordsOpen || buttons.length === 0)

  // Answered, the card goes with the keyboard on it: on to the next question or card beside it, else the chat's message box.
  const card = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const here = card.current
    return () => {
      const doc = here?.ownerDocument
      if (!here || !doc || !here.contains(doc.activeElement)) return
      const beside = [...(here.closest('.work-panel')?.querySelectorAll<HTMLElement>('.work-card') ?? [])]
      const at = beside.indexOf(here)
      const others = [...beside.slice(at + 1), ...beside.slice(0, at).reverse()]
      const composer = inChat ? here.closest('main, .beside-chat')?.querySelector<HTMLElement>('.composer-wrap textarea') : null
      // After the card has left the page; a draft or another card the user went to meanwhile keeps the keyboard.
      setTimeout(() => {
        if (doc.activeElement && doc.activeElement !== doc.body) return
        const next = others.find(other => other.isConnected)?.querySelector<HTMLElement>('button')
        ;(next ?? (composer?.isConnected ? composer : null))?.focus({ preventScroll: true })
      }, 0)
    }
  }, [])

  const answer = async (given: QuestionAnswer) => {
    const { action, body } = answerRequest(given)
    setBusy(true)
    setProblem(null)
    try {
      await gateway.http('POST', workPath(`${WORK}/${encodeURIComponent(question.id)}/${action}`, profile), body)
      // No live session known (a resume still pending or failed): the card's own saved id still names the asking chat.
      answeredAsking(question.text, [question.chat], askedIn ?? (question.chat ? { stored: question.chat } : undefined))
      onChanged()
    } catch (e) {
      setProblem(workRefusal(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div ref={card} className="work-card tone-needs work-question" data-motion-key={`question:${question.id}`}>
      <div className="work-question-top">
        <span className="work-question-head">{questionHeadline(question)}</span>
        {question.at ? <span className="meta row-time">{timeLabel(question.at)}</span> : null}
      </div>
      {question.title ? <div className="meta work-question-title">{question.title}</div> : null}
      {question.text ? (
        <div className="work-question-text">
          <Markdown text={question.text} />
        </div>
      ) : null}
      {going ? <div className="meta work-question-state">{going}</div> : null}
      {buttons.length === 0 && !ownWords ? (
        <div className="meta">{inChat ? t('Answer it below, in your own words.') : t('Answer it in its chat, in your own words.')}</div>
      ) : buttons.length ? (
        <div className="pset-actions work-question-answers">
          {buttons.map((button, index) => (
            <HeldButton
              key={index}
              className={button.recommended || button.answer.kind === 'approve' ? 'primary' : 'secondary'}
              title={button.recommended ? t('Recommended') : undefined}
              held={busy}
              onClick={() => void answer(button.answer)}
            >
              {button.label}
            </HeldButton>
          ))}
          {ownWords && !showWords ? (
            <HeldButton className="secondary" title={t('Answer in your own words')} held={busy} onClick={() => setWordsOpen(true)}>
              {t('Other…')}
            </HeldButton>
          ) : null}
        </div>
      ) : null}
      {showWords ? (
        <form
          className="work-reply work-question-words"
          onSubmit={e => {
            e.preventDefault()
            if (words.trim()) void answer({ kind: 'words', text: words.trim() })
          }}
        >
          <input
            value={words}
            onChange={e => setWords(e.target.value)}
            placeholder={t('Your answer…')}
            aria-label={t('Your answer…')}
            // Opened with Other…: the field takes the keyboard; one shown at once leaves it where it is.
            autoFocus={wordsOpen}
            readOnly={busy}
          />
          <HeldButton type="submit" className="round send" aria-label={t('Send your answer')} held={busy || !words.trim()}>
            <Icon name="send" />
          </HeldButton>
        </form>
      ) : null}
      {canDismiss(question) ? (
        <HeldButton
          className="link work-question-dismiss"
          title={t('Takes it off your list without answering')}
          held={busy}
          onClick={() => void answer({ kind: 'dismiss' })}
        >
          {t('Dismiss question')}
        </HeldButton>
      ) : null}
      {problem ? <div className="error-text" role="alert">{problem}</div> : null}
    </div>
  )
}

/**
 * The question the chat on screen's bot asked that waits past its turn, over
 * its transcript, after the phone's ChatAskedQuestionBar: the oldest first,
 * the next once it's answered.
 */
export function AskedQuestionBar({
  rows,
  onChanged,
  liveId
}: {
  rows: readonly WaitingRow[]
  onChanged: () => void
  /** The live session of the chat on screen, which asked these. */
  liveId?: string | null
}) {
  const first = rows[0]
  if (!first?.question) return null
  return (
    <div className="asked-question-bar">
      <QuestionCard
        key={first.id}
        question={first.question}
        profile={first.profile}
        onChanged={onChanged}
        inChat
        askedIn={liveId ? { live: liveId } : undefined}
      />
      {rows.length > 1 ? <div className="meta asked-question-more">{t('{count} more waiting', { count: rows.length - 1 })}</div> : null}
    </div>
  )
}

/**
 * The Work panel beside a Bot Chat, after the phone's: count chips, then
 * Pinned, Active (what needs you first) and Recent folded to three, and the
 * Resolved list. Each card shows where its workstream is, and takes the
 * user's own actions, which skip the Bot Chat's model.
 */
export function WorkPanel({ profile, hidden, botName, snapshot, error, onReload, onAnswered, onOpenChat, onReadAhead, onClose, host, onChooseHelper, tabs, openChat }: Props) {
  const [allRecent, setAllRecent] = useState(false)
  const [resolved, setResolved] = useState<WorkItem[] | null>(null)
  const [resolvedError, setResolvedError] = useState<string | null>(null)
  const [coordinating, setCoordinating] = useState(false)
  const panelRef = useRef<HTMLElement>(null)
  const movingFocus = useRef<string | null>(null)
  // Pinning moves the focused card between sections, replacing its DOM button.
  useLayoutEffect(() => {
    const ref = movingFocus.current
    movingFocus.current = null
    if (ref && document.activeElement === document.body) {
      Array.from(panelRef.current?.querySelectorAll<HTMLButtonElement>('.work-card-head') ?? [])
        .find(button => button.dataset.workRef === ref)?.focus({ preventScroll: true })
    }
  })
  const [busyByRef, setBusyByRef] = useState<Record<string, boolean>>({})
  // A refusal is kept with what its card looked like, and drops once a refresh changes the card.
  const [problemByRef, setProblemByRef] = useState<Record<string, { text: string; stamp: string | null }>>({})
  const busyRefs = useRef(new Set<string>())
  const [openByRef, setOpenByRef] = useState<Record<string, boolean>>({})
  const [doneByRef, setDoneByRef] = useState<Record<string, WorkDone>>({})
  const doneTimers = useRef(new Map<string, number>())
  useEffect(() => {
    const timers = doneTimers.current
    return () => timers.forEach(timer => window.clearTimeout(timer))
  }, [])
  const showDone = (ref: string, done: WorkDone) => {
    window.clearTimeout(doneTimers.current.get(ref))
    setDoneByRef(current => ({ ...current, [ref]: done }))
    doneTimers.current.set(
      ref,
      window.setTimeout(() => {
        doneTimers.current.delete(ref)
        setDoneByRef(({ [ref]: _shown, ...rest }) => rest)
      }, DONE_MS)
    )
  }
  const [menu, setMenu] = useState<{ ref: string; x: number; y: number } | null>(null)
  const menuFit = useFittedMenu<HTMLDivElement>(menu)
  const openerRef = useRef<HTMLElement | null>(null)
  const restoreFocusRef = useRef(false)
  const focusedMenuRef = useRef<{ ref: string; x: number; y: number } | null>(null)

  const showResolved = async () => {
    setMenu(null)
    setResolvedError(null)
    try {
      const answer = (await gateway.http('GET', workPath(`${WORK}?resolved=1`, profile))) as { work?: unknown }
      setResolved(parseWork(answer).items)
    } catch (e) {
      setResolvedError(workRefusal(e))
    }
  }

  /** The list on screen when the user last acted: how many are free is the next one's to say, whatever came of it. */
  const [actedOn, setActedOn] = useState<WorkSnapshot | null>(null)

  const changed = () => {
    onReload()
    if (resolved) void showResolved()
  }

  const clearProblem = (ref: string) => {
    setProblemByRef(current => {
      if (!(ref in current)) return current
      const next = { ...current }
      delete next[ref]
      return next
    })
  }

  // stamp null: a clipboard failure, which no refresh makes stale; it stays until the next try.
  const refuse = (ref: string, error: unknown, stamp: string | null) => {
    setProblemByRef(current => ({ ...current, [ref]: { text: workRefusal(error), stamp } }))
  }

  const problemOf = (item: WorkItem): string | null => {
    const problem = problemByRef[item.ref]
    return problem && (problem.stamp === null || problem.stamp === workStamp(item)) ? problem.text : null
  }

  // A card that leaves both lists takes its refusal with it.
  useEffect(() => {
    const refs = new Set([...(snapshot?.items ?? []), ...(resolved ?? [])].map(item => item.ref))
    setProblemByRef(current => {
      const gone = Object.keys(current).filter(ref => !refs.has(ref))
      if (!gone.length) return current
      const next = { ...current }
      for (const ref of gone) delete next[ref]
      return next
    })
  }, [snapshot, resolved])

  const copyBranch = async (item: WorkItem) => {
    clearProblem(item.ref)
    try {
      await navigator.clipboard.writeText(item.branch)
      showDone(item.ref, 'copied')
    } catch (e) {
      refuse(item.ref, e, null)
    }
  }

  const act = async (ref: string, action: WorkCardAction, body: Record<string, unknown> = {}): Promise<boolean> => {
    if (busyRefs.current.has(ref)) return false
    busyRefs.current.add(ref)
    setActedOn(snapshot)
    setBusyByRef(current => ({ ...current, [ref]: true }))
    clearProblem(ref)
    // What the card looked like when it was asked: a refusal is about that state.
    const asked = [...(resolved ?? []), ...(snapshot?.items ?? [])].find(row => row.ref === ref)
    const stamp = asked ? workStamp(asked) : ''
    try {
      await gateway.http('POST', workPath(`${WORK}/${encodeURIComponent(ref)}/${action}`, profile), body)
      changed()
      if (action === 'send') showDone(ref, 'sent')
      if (action === 'retry_notification') showDone(ref, 'notified')
      // One that needed the user isn't waiting on them any more, or is again.
      if (action === 'resolve' || action === 'reopen') onAnswered?.()
      return true
    } catch (e) {
      refuse(ref, e, stamp)
      // Each try spends the notice's id, sent or not: the card needs the next one, or no button.
      if (action === 'retry_notification') changed()
      return false
    } finally {
      busyRefs.current.delete(ref)
      setBusyByRef(current => {
        if (!(ref in current)) return current
        const next = { ...current }
        delete next[ref]
        return next
      })
    }
  }

  const lists = snapshot ? sections(snapshot.items) : null
  const recent = lists ? (allRecent ? lists.recent : lists.recent.slice(0, 3)) : []
  const visibleItems = resolved ?? (menu && lists ? [...lists.pinned, ...lists.active, ...recent] : [])
  const menuItem = menu ? (visibleItems.find(item => item.ref === menu.ref) ?? null) : null
  const menuEntries = menuItem ? workMenuItems(menuItem, botName) : []

  const closeMenu = (restoreFocus = false) => {
    restoreFocusRef.current = restoreFocus
    setMenu(null)
  }

  useEffect(() => {
    if (menu && menuEntries.length === 0) setMenu(null)
  }, [menu, menuEntries.length])

  useEffect(() => {
    if (!menu) {
      focusedMenuRef.current = null
      if (restoreFocusRef.current) {
        restoreFocusRef.current = false
        if (openerRef.current?.isConnected) openerRef.current.focus()
      }
      return
    }
    const close = () => setMenu(null)
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        closeMenu(true)
      }
    }
    window.addEventListener('click', close)
    window.addEventListener('contextmenu', close)
    window.addEventListener('blur', close)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('click', close)
      window.removeEventListener('contextmenu', close)
      window.removeEventListener('blur', close)
      window.removeEventListener('keydown', onKey)
    }
  }, [menu])

  const menuReady = !!menu && menuEntries.length > 0 && menuFit.style?.visibility !== 'hidden'
  useEffect(() => {
    if (!menuReady || !menu || focusedMenuRef.current === menu) return
    focusedMenuRef.current = menu
    menuFit.ref.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
  }, [menuReady, menu, menuFit.ref])

  const openMenu = (item: WorkItem, x: number, y: number, opener: HTMLElement | null) => {
    openerRef.current = opener
    restoreFocusRef.current = false
    setMenu({ ref: item.ref, x, y })
  }

  const card = (item: WorkItem) => (
    <WorkCard
      key={item.ref}
      item={item}
      movingFocus={movingFocus}
      botName={botName}
      profile={profile}
      busy={!!busyByRef[item.ref]}
      problem={problemOf(item)}
      opened={openByRef[item.ref]}
      onExpand={(ref, open) => setOpenByRef(current => ({ ...current, [ref]: open }))}
      done={doneByRef[item.ref] ?? null}
      onAct={act}
      onCopyBranch={copyBranch}
      onOpenChat={onOpenChat}
      onReadAhead={onReadAhead}
      onOpenMenu={openMenu}
    />
  )

  // A card glides to its new section; another list (Resolved, or the first one read) is drawn afresh, still.
  const body = useRef<HTMLDivElement>(null)
  useListMotion(body, { enter: true, exit: true, resizes: true })
  const view = resolved ? 'resolved' : coordinating ? 'coordination' : snapshot ? 'work' : 'unread'

  return (
    <aside ref={panelRef} className="ws-panel work-panel" style={hidden ? { display: 'none' } : undefined} aria-hidden={hidden || undefined} aria-label={t('{agent}’s work', { agent: botName })}>
      {tabs}
      <div className="ws-head">
        {resolved || coordinating ? (
          <button
            className="staged-remove"
            aria-label={t('Back')}
            title={t('Back')}
            onClick={() => {
              setMenu(null)
              setResolved(null)
              setCoordinating(false)
            }}
          >
            <Icon name="back" />
          </button>
        ) : null}
        <span className="ws-title">{resolved ? t('Resolved') : coordinating ? t('Coordination') : t('{bot}’s work', { bot: botName })}</span>
        <span className="spacer" />
        <button className="staged-remove" aria-label={t('Refresh')} title={t('Refresh')} onClick={changed}>
          ↻
        </button>
        <button className="staged-remove" aria-label={t('Close')} title={t('Close')} onClick={onClose}>
          <Icon name="close" />
        </button>
      </div>
      <div key={view} ref={body} className="work-body" onScroll={() => (menu ? setMenu(null) : undefined)}>
        {resolved ? (
          <>
            {resolvedError ? <p className="error-text">{resolvedError}</p> : null}
            {resolved.length ? resolved.map(card) : <p className="meta">{t('Nothing resolved yet.')}</p>}
          </>
        ) : coordinating && snapshot ? (
          <CoordinationList items={snapshot.coordination} botName={botName} />
        ) : !snapshot ? (
          error ? (
            <div className="work-empty">
              <p className="meta">{t("Couldn't reach this agent's work. Try again in a moment.")}</p>
              <button className="secondary" onClick={onReload}>
                {t('Try Again')}
              </button>
            </div>
          ) : (
            <p className="meta">{t('Loading…')}</p>
          )
        ) : (
          <>
            <div className="work-chips">
              <span className="work-chip tone-needs">
                {t('Needs you')} <strong>{snapshot.needsYou}</strong>
              </span>
              <span className="work-chip tone-working">
                {t('Working')} <strong>{snapshot.working}</strong>
              </span>
              {snapshot.waiting !== null ? (
                <span className="work-chip">
                  {t('Waiting')} <strong>{snapshot.waiting}</strong>
                </span>
              ) : null}
              <span className="work-chip tone-ready">
                {t('Ready')} <strong>{snapshot.ready}</strong>
              </span>
              {snapshot.background > 0 ? (
                // Processes the bot's chats left running (app issue 4125): only while some run.
                <span className="work-chip tone-background">
                  {t('Background')} <strong>{snapshot.background}</strong>
                </span>
              ) : null}
              {snapshot.capacity && snapshot.policy !== 'off' && !error && snapshot !== actedOn ? (
                // How many more it could start, by the count it starts one by; not off a list a failed read left up, nor one from before a tap.
                <span className="work-chip work-free" title={t('One waiting on its own background job counts too, since it carries on by itself.')}>
                  {capacityText(snapshot.capacity)}
                </span>
              ) : null}
            </div>
            {onChooseHelper ? (
              <HelperModelTip
                key={`${host ?? ''}\n${profile ?? 'default'}`}
                profile={profile}
                botName={botName}
                // Nor on the earlier list a failed read left up.
                openWork={hidden || error ? 0 : snapshot.items.filter(item => item.kind === 'workstream' && !item.fromCall && isActive(item)).length}
                onChoose={onChooseHelper}
              />
            ) : null}
            {!snapshot.items.length && !snapshot.questions.length && !snapshot.background ? (
              // Processes still running with no workstream (a Bot Chat can start one itself) aren't "No work yet".
              <p className="meta">
                {snapshot.policy === 'off'
                  ? t('{agent} does everything in its Agent Chat itself. Work that’s already running carries on.', { agent: botName })
                  : t('No work yet')}
              </p>
            ) : null}
            {snapshot.questions.length ? (
              // What the bot asked and waits on comes first: it holds the work up until the user answers.
              <section>
                <h3>{t('Asked you')}</h3>
                {snapshot.questions.map(question => (
                  <QuestionCard
                    key={question.id}
                    question={question}
                    profile={profile}
                    askedIn={askedInOf(question.chat, openChat)}
                    onChanged={() => {
                      changed()
                      onAnswered?.()
                    }}
                  />
                ))}
              </section>
            ) : null}
            {lists!.pinned.length ? (
              <section>
                <h3>{t('Pinned')}</h3>
                {lists!.pinned.map(card)}
              </section>
            ) : null}
            {lists!.active.length ? (
              <section>
                <h3>{t('Active')}</h3>
                {lists!.active.map(card)}
              </section>
            ) : null}
            {lists!.recent.length ? (
              <section>
                <h3>{t('Recent')}</h3>
                {recent.map(card)}
                {lists!.recent.length > 3 ? (
                  <button className="link" onClick={() => setAllRecent(!allRecent)}>
                    {allRecent ? t('Show less') : t('Show all {count}', { count: String(lists!.recent.length) })}
                  </button>
                ) : null}
              </section>
            ) : null}
            {snapshot.coordination.length ? (
              <button
                className="pset-link"
                onClick={() => {
                  setMenu(null)
                  setCoordinating(true)
                }}
              >
                <span>{t('Coordination')}</span>
                <span className="meta">{snapshot.coordination.length}</span>
                <Icon name="chevron" />
              </button>
            ) : null}
            {snapshot.resolvedCount > 0 ? (
              <button className="pset-link" onClick={() => void showResolved()}>
                <span>{t('Resolved')}</span>
                <span className="meta">{snapshot.resolvedCount}</span>
                <Icon name="chevron" />
              </button>
            ) : null}
          </>
        )}
      </div>
      {menu && menuItem && menuEntries.length ? (
        <div
          ref={menuFit.ref}
          className="host-menu row-menu"
          role="menu"
          aria-label={menuItem.ref}
          style={menuFit.style}
          onMouseDown={e => e.stopPropagation()}
          onContextMenu={e => e.preventDefault()}
          onBlur={e => {
            if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setMenu(null)
          }}
          onKeyDown={e => {
            if (e.key === 'Escape') {
              e.preventDefault()
              e.stopPropagation()
              closeMenu(true)
              return
            }
            if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
            e.preventDefault()
            e.stopPropagation()
            const items = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
            if (!items.length) return
            const index = items.indexOf(document.activeElement as HTMLButtonElement)
            // With nothing in the menu focused yet, Down starts at the first entry and Up at the last.
            const step = e.key === 'ArrowDown' ? 1 : -1
            const next =
              e.key === 'Home' ? 0 : e.key === 'End' || (index < 0 && step < 0) ? items.length - 1 : index + step
            items[(next + items.length) % items.length]?.focus()
          }}
        >
          {menuEntries.map(entry => {
            const key = entry.kind === 'manage' || entry.kind === 'action' ? `${entry.kind}:${entry.action}` : entry.kind
            const disabled = (entry.kind === 'manage' || entry.kind === 'action') && !!busyByRef[menuItem.ref]
            const hint =
              entry.kind === 'manage' && (entry.action === 'leave_alone' || entry.action === 'coordinate')
                ? handOverCaption(entry.action, botName)
                : undefined
            return (
              <button
                key={key}
                role="menuitem"
                title={hint}
                disabled={disabled}
                onClick={() => {
                  closeMenu(entry.kind !== 'open')
                  if (entry.kind === 'manage' || entry.kind === 'action') {
                    void act(menuItem.ref, entry.action)
                  } else if (entry.kind === 'open') {
                    onOpenChat(menuItem)
                  } else {
                    void copyBranch(menuItem)
                  }
                }}
              >
                {entry.label}
              </button>
            )
          })}
        </div>
      ) : null}
    </aside>
  )
}
