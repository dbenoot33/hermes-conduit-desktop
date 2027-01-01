import { useEffect, useMemo, useRef, useState } from 'react'
import { ScrollPane, useBackScroll } from '../state/keptScroll'
import { locale, t } from '@shared/i18n'
import {
  DOWN_REASONS,
  PULSE_WIDE_MIN,
  restChoices,
  backReason,
  backText,
  inProgressText,
  withTapHere,
  canAct,
  canBeDone,
  canPutAwayForGood,
  clearedTitle,
  doItBots,
  doItMessage,
  doItOpensOwnChat,
  learnedDoItTarget,
  likeLastTimeText,
  canDoItInOwnChat,
  hasChat,
  heading,
  freshAfterRead,
  markSeenDue,
  SEEN_RETRY_MS,
  isCleared,
  isHeld,
  isRatable,
  isResting,
  groupOf,
  groups,
  layout,
  packColumns,
  sideBrief,
  briefFoldKey,
  foldBrief,
  foldsAway,
  isPutAwayByCalendar,
  readFoldedBriefs,
  lookedText,
  reasonTitle,
  refusalText,
  restTitle,
  stamp,
  tint,
  wasUpdated,
  proposalCanUndo,
  proposalInFlight,
  proposalStateText,
  type DoItTarget,
  type PulseCard
} from '../state/pulse'
import { askAction, drawsBody, extraActions, lookStyle, type LookAction } from '../state/pulseLook'
import { PulseBriefParts, PulseDateColumn, PulseLookBody } from './PulseLook'
import type { PulseState } from '../state/usePulse'
import { Icon } from './icons'
import type { PulseChip } from '../state/keptHosts'
import { HostBadgeMark } from './CombinedDashboards'
import { Markdown } from './Markdown'
import { PulseLearnedView, PulseLeftOutView } from './PulseLearned'
import { PulseSettings } from './PulseSettings'
import { ask } from '../state/dialogs'
import { PulseAsk } from './PulseAsk'
import { ASKS_CAPABILITY, PULSE, askUndoNote, lostAccessLine } from '../state/pulse'
import { gateway } from '../gateway'
import { STATUS_PATH, askPluginStatus, usePulseCapabilities } from '../state/plugin'
import { useFittedMenu } from '../state/menuFit'
import { savedDoItBot } from '../state/pulseDoItBot'
import { pulseReportTarget, type FeedStore } from '../state/feeds'
import { FeedReportSheet } from './Feeds'

interface Props {
  pulse: PulseState
  /** Opens a card's chat; with `draft`, left in its composer. A card from no chat gets a new chat in Pulse's profile. */
  onOpenChat: (target: { id: string | null; profile: string; title?: string; botChat?: boolean }, draft?: string) => void
  /** Opens Tasks > Board, for a card from a Kanban task's worker; none for another dashboard's feed, whose board isn't drawn here. */
  onOpenBoard?: () => void
  /** Combined dashboards: a chip per host, the one shown picked; another shows that host's feed in place (a docked frame on its kept connection). */
  chips?: PulseChip[]
  onPickHost?: (url: string) => void
  /** The host's bots, for Pulse's settings to name its profile, and Do it's menu to offer their Bot Chats. */
  bots?: readonly { name: string; title: string; botChatId?: string; hidden?: boolean }[] | null
  /** Reads the bots again, when Do it needs the saved bot and the last read failed. */
  onReloadBots?: () => void
  connected?: boolean
  /** The dashboard whose feed this is (its address), for what's kept per dashboard on this computer: a folded brief. */
  host?: string
  /** Ask Hermes about a report a card opened (plugin 0.260.0), in the profile that keeps it; none: no Open Report. */
  onAskReport?: (store: FeedStore, text: string) => void
}

type Menu = { kind: 'down' | 'later' | 'doit'; card: PulseCard; x: number; y: number; ask?: LookAction }

/**
 * The Pulse screen, after the phone's: what's new since the last look, the
 * earlier cards, and Done and cleared, each card with its Why?, Do it, Done,
 * Not now and thumbs. Opening it marks every card seen.
 */
export function PulsePage({ pulse, onOpenChat, onOpenBoard, chips = [], onPickHost, bots, onReloadBots, connected, host, onAskReport }: Props) {
  // The feed report a card opened (plugin 0.260.0), over the page, from this Pulse's own dashboard.
  const [report, setReport] = useState<{ profile: string; reportId: string } | null>(null)
  const { feed, error, availability } = pulse
  const language = locale()
  // The cards unseen when the screen opened stay New until it's left.
  const [fresh, setFresh] = useState<Set<number> | null>(null)
  const [why, setWhy] = useState<Set<number>>(new Set())
  const [showCleared, setShowCleared] = useState(false)
  // Morning briefs folded to their heading, kept on this computer (phone issue 4139).
  const [foldedBriefs, setFoldedBriefs] = useState<readonly string[]>(() => readFoldedBriefs())
  const [busy, setBusy] = useState<Set<number>>(new Set())
  /** Cards Do it was tapped on here, and when: in progress until the feed says so itself (notifier issue 1234). */
  const [actedHere, setActedHere] = useState<Map<number, number>>(new Map())
  const [note, setNote] = useState<string | null>(null)
  const [menu, setMenu] = useState<Menu | null>(null)
  const menuFit = useFittedMenu(menu)
  const [view, setView] = useState<'feed' | 'settings' | 'learned' | 'leftOut'>('feed')
  // Back from Pulse's pages lands where the briefs were.
  const pane = useRef<HTMLElement>(null)
  useBackScroll(view, pane)
  // A wide page lays the cards across it: the brief in a column, the rest in columns beside it (desktop issue 1060).
  const [wide, setWide] = useState(false)
  useEffect(() => {
    const el = pane.current
    if (!el) return
    const check = () => setWide(el.clientWidth >= PULSE_WIDE_MIN)
    check()
    const observer = new ResizeObserver(check)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  // The filter picked, by its key; All each time the page opens, so a filter never hides a new card.
  const [filter, setFilter] = useState<string | null>(null)
  // Add to Pulse (plugin 0.227.0): shown while the plugin takes it; the last one added, for its Undo.
  const capabilities = usePulseCapabilities(!!connected, () => askPluginStatus(() => gateway.http('GET', STATUS_PATH, undefined, 8_000)))
  const [asking, setAsking] = useState(false)
  const [asked, setAsked] = useState<{ id: number; at: number } | null>(null)
  const takesAsks = availability === 'on' && !!capabilities?.includes(ASKS_CAPABILITY)
  // The note stays until the forget goes through, so a failed Undo can be tried again.
  // One Undo per item at a time: a second click while its forget runs would
  // be refused (the item is already gone) and say so for an Undo that worked.
  // A newer ask's Undo isn't held up by an older one still running.
  const undoing = useRef<number | null>(null)
  const undoAsked = async (id: number) => {
    if (undoing.current === id) return
    undoing.current = id
    setNote(null)
    try {
      const answer = await gateway.http('POST', `${PULSE}/memory/forget`, { id })
      setAsked(current => (current?.id === id ? null : current))
      const said = askUndoNote(answer)
      if (said) setNote(said)
    } catch (e) {
      setNote(refusalText(e))
    } finally {
      if (undoing.current === id) undoing.current = null
    }
  }

  // A later read's unseen card (back from a rest, or just made) joins New too, and is marked seen (phone issue 4566).
  // A mark that failed is tried again on a read SEEN_RETRY_MS later, not on the reload its own failure brings.
  const seenRetryAt = useRef<number | null>(null)
  useEffect(() => {
    if (!feed) return
    const next = freshAfterRead(fresh, feed.cards)
    if (!markSeenDue(next !== fresh, seenRetryAt.current, Date.now())) return
    if (next !== fresh) setFresh(next)
    seenRetryAt.current = null
    if (feed.unseen > 0) void pulse.markSeen().catch(() => { seenRetryAt.current = Date.now() + SEEN_RETRY_MS })
  }, [feed, fresh, pulse])

  useEffect(() => {
    if (!menu) return
    const close = () => setMenu(null)
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close()
    window.addEventListener('mousedown', close)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', close)
      window.removeEventListener('keydown', onKey)
    }
  }, [menu])

  const sections = useMemo(() => (feed ? layout(feed.cards, fresh ?? new Set()) : null), [feed, fresh])
  // Done and cleared draws its cards as cleared, an older morning brief a newer one replaced among them.
  const clearedIds = useMemo(() => new Set(sections?.cleared.map(card => card.id)), [sections])
  const filters = useMemo(() => (sections ? groups([...sections.fresh, ...sections.earlier]) : []), [sections])
  // A filter whose last card went falls back to All, and stays there: a card under it coming back later doesn't pick it again.
  const picked = filter && filters.some(group => group.key === filter) ? filter : null
  useEffect(() => {
    if (filter && !picked && feed) setFilter(null)
  }, [filter, picked, feed])

  /** Runs a tap on a card; a refusal says why. */
  const act = async (card: PulseCard, action: () => Promise<unknown>) => {
    setBusy(current => new Set(current).add(card.id))
    setNote(null)
    try {
      await action()
    } catch (e) {
      setNote(refusalText(e))
    } finally {
      setBusy(current => {
        const next = new Set(current)
        next.delete(card.id)
        return next
      })
    }
  }

  // Do it's menu: the card's own chat (one from a chat that takes messages), a new chat and the bots' Bot Chats (issue 3827).
  const menuBots = useMemo(() => doItBots(bots), [bots])
  // Settings > Pulse's bot, read once a render for every card's like-last-time line.
  const savedBot = savedDoItBot()
  const hasDoItMenu = (card: PulseCard) => canDoItInOwnChat(card) || menuBots.length > 0

  const doIt = (card: PulseCard, ask?: LookAction, pick?: DoItTarget) => {
    setNote(null)
    const profile = card.profile || feed?.profile || 'default'
    // Where Do it last got a card of the kind done comes first (Eric, 2026-12-05), unless the menu picked.
    const learned = pick ? undefined : learnedDoItTarget(card, menuBots)
    // Settings > Pulse > Do it's bot, for a card that doesn't open its own chat, unless the menu picked or Do it learned.
    const savedName = (pick || learned || doItOpensOwnChat(card)) ? null : savedDoItBot()
    // Before the bot list is read, never a new chat in the saved or learned bot's place; a read that failed is tried again.
    const learnedBot = !pick && !bots && card.doItLike?.route === 'bot' ? card.doItLike.profile || 'Hermes' : null
    if ((savedName || learnedBot) && !bots) {
      onReloadBots?.()
      setNote(t("{name}'s Agent Chat is still loading. Try again in a moment.", { name: learnedBot ?? savedName ?? '' }))
      return
    }
    const saved = savedName ? menuBots.find(bot => bot.name === savedName) : undefined
    // A saved bot since renamed, deleted or hidden: say so here, where the note stays on screen, rather than open a
    // new chat in its place.
    if (savedName && !saved) {
      setNote(t("Couldn't find {name}'s Agent Chat on this dashboard. Pick another in Settings > Pulse > Do it, or right-click Do it.", { name: savedName }))
      return
    }
    const picked: DoItTarget | undefined =
      pick ?? learned ?? (saved ? { kind: 'bot', name: saved.name, chatId: saved.botChatId ?? '', title: saved.title } : undefined)
    // A pick's Ask leaves its own words in the composer (0.150.0).
    const words = doItMessage(card, ask?.value, picked)
    // A card whose chat is a messaging platform's or gone quiet gets a new chat (issue 3827),
    // unless its menu picks it; the menu can pick a bot's Bot Chat too.
    const ownChat = doItOpensOwnChat(card, picked)
    let where: { chat?: { profile: string; id: string }; newChat?: boolean } = {}
    if (ownChat) onOpenChat({ id: card.chatId, profile, title: card.chatTitle || undefined }, words)
    else if (picked?.kind === 'bot') {
      onOpenChat({ id: picked.chatId, profile: picked.name, title: picked.title, botChat: true }, words)
      where = { chat: { profile: picked.name, id: picked.chatId } }
    } else {
      onOpenChat({ id: null, profile: feed?.profile ?? profile }, words)
      where = { newChat: hasChat(card) }
    }
    void pulse
      .acted(card.id, where)
      .then(() => setActedHere(current => new Map(current).set(card.id, Date.now())))
      .catch(() => undefined)
  }

  const cardView = (fed: PulseCard) => {
    // Do it tapped here shows at once, before the feed is read again; not
    // once the card came back as new since (a rest that ended).
    const card = withTapHere(fed, actedHere.get(fed.id))
    // An older morning brief a newer one replaced: under Done and cleared, though not done or swiped away.
    const replaced = !isCleared(card) && clearedIds.has(card.id)
    const cleared = isCleared(card) || replaced
    const isBusy = busy.has(card.id)
    const progress = cleared ? null : inProgressText(card, Date.now(), language)
    // Do it goes where it last got a card like this done (notifier 0.235.0).
    const reason = backReason(card, Date.now(), language) ?? card.why
    const looked = lookedText(card, language)
    const explains = !!(reason || looked)
    const look = card.kind === 'proposal' ? null : card.look
    const style = look ? lookStyle(look.body) : null
    const place = look && drawsBody(look) ? style!.place : 'none'
    const shape = look ? <PulseLookBody body={look.body} framed /> : null
    const brief = look?.body.shape === 'brief' && (look.body.summary || look.body.today.length || look.body.open.length || look.body.held) ? look.body : null
    const ask = !cleared ? askAction(look) : undefined
    // Do it goes where it last got a card like this done (notifier 0.235.0): said on any card that shows Do it.
    const likeLine = cleared || !(ask || canAct(card)) ? null : likeLastTimeText(card, learnedDoItTarget(card, menuBots), savedBot)
    const reportTarget = pulseReportTarget(card.subject)
    // Apple's Maps, Calendar and Reminders links open only on a Mac.
    const extras = extraActions(look).filter(
      a => a.does !== 'open' || window.conduit.platform === 'darwin' || !/^(maps:|calshow:|x-apple-reminderkit:)/i.test(a.value)
    )
    if (foldsAway(card) && !cleared && foldedBriefs.includes(briefFoldKey(card, host)))
      // Read it, folded it: one row until it's opened again, here and after a relaunch.
      return (
        <article key={card.id} className="pulse-card folded">
          <div className="pulse-topic">
            <span className="pulse-dot" style={{ background: tint(card) }} />
            <span className="pulse-heading" style={{ color: tint(card) }}>
              {heading(card)}
            </span>
            {card.createdAt ? <span className="meta">· {stamp(card.createdAt, Date.now(), language)}</span> : null}
            <span className="spacer" />
            <button className="link-button" aria-expanded={false} onClick={() => setFoldedBriefs(foldBrief(briefFoldKey(card, host), false))}>
              {t('Show')}
            </button>
          </div>
        </article>
      )
    const article = (
      <article
        key={card.id}
        className={`pulse-card${cleared ? ' cleared' : ''}${progress ? ' in-progress' : ''}${look ? ' framed' : ''}${look?.body.shape === 'status' ? ' washed' : ''}`}
        style={style ? ({ '--look': style.tint } as React.CSSProperties) : undefined}
      >
        {place === 'band' ? <div className="look-band">{shape}</div> : null}
        <div className="pulse-topic">
          <span className="pulse-dot" style={{ background: tint(card) }} />
          <span className="pulse-heading" style={{ color: tint(card) }}>
            {heading(card)}
          </span>
          {wasUpdated(card) ? (
            <span className="meta">· {t('Updated {time}', { time: stamp(card.updatedAt!, Date.now(), language) })}</span>
          ) : card.createdAt ? (
            <span className="meta">· {stamp(card.createdAt, Date.now(), language)}</span>
          ) : null}
          {isHeld(card) ? <span className="meta">{t('For the morning brief')}</span> : null}
          <span className="spacer" />
          {explains ? (
            <button
              className="link-button"
              aria-expanded={why.has(card.id)}
              onClick={() =>
                setWhy(current => {
                  const next = new Set(current)
                  if (next.has(card.id)) next.delete(card.id)
                  else next.add(card.id)
                  return next
                })
              }
            >
              {t('Why?')}
            </button>
          ) : null}
        </div>
        {place === 'lead' ? shape : null}
        {brief ? (
          <PulseBriefParts
            summary={brief.summary}
            today={brief.today}
            open={brief.open}
            held={brief.held}
            busy={isBusy}
            onMark={cleared ? undefined : (item, mark) => void act(card, () => pulse.briefLine(card.id, item, mark))}
          />
        ) : (
          <div className={`pulse-news${card.doneAt ? ' done' : ''}${look?.line ? ' headline' : ''}${place === 'lead' ? ' quiet' : ''}`}>
            {card.kind === 'proposal' ? (
              // What Add puts on the phone, in the plugin's words from the change itself.
              <p>{card.proposal?.line || card.title}</p>
            ) : card.kind === 'followup' ? (
              <p>{look?.line || card.news || card.title}</p>
            ) : (
              <Markdown text={look?.line || card.news || card.title} />
            )}
          </div>
        )}
        {look?.detail ? <div className="pulse-detail">{card.kind === 'followup' ? <p>{look.detail}</p> : <Markdown text={look.detail} />}</div> : null}
        {place === 'under' || place === 'side' ? shape : null}
        {card.quote && !cleared && look?.body.shape !== 'promise' ? <p className="pulse-quote">“{card.quote}”</p> : null}
        {progress ? <p className="pulse-progress">{progress}</p> : null}
        {likeLine ? <p className="meta pulse-like">{likeLine}</p> : null}
        {reportTarget && onAskReport ? (
          <button className="pulse-source" onClick={() => setReport({ profile: reportTarget.profile, reportId: reportTarget.reportId })}>
            <Icon name="envelope" />
            <span>{t('Open Report')}</span>
          </button>
        ) : null}
        {hasChat(card) ? (
          <button
            className="pulse-source"
            onClick={() =>
              onOpenChat({
                id: card.chatId,
                profile: card.profile || 'default',
                title: card.chatTitle || undefined
              })
            }
          >
            <Icon name="chats" />
            <span>{card.chatTitle || t('Open the chat')}</span>
          </button>
        ) : card.kanbanTask !== undefined && onOpenBoard ? (
          <button className="pulse-source" onClick={onOpenBoard}>
            <Icon name="tasks" />
            <span>{card.kanbanTask ? t('Kanban task {task}', { task: card.kanbanTask }) : t('Tasks')}</span>
          </button>
        ) : null}
        {why.has(card.id) ? (
          <div className="pulse-why">
            {reason ? <p>{reason}</p> : null}
            {looked ? <p>{looked}</p> : null}
          </div>
        ) : null}
        {card.kind === 'proposal' ? (
          proposalRow(card)
        ) : cleared ? (
          <div className="pulse-actions">
            <span className={`pulse-cleared${isResting(card) || isPutAwayByCalendar(card) ? '' : ' done'}`}>
              <Icon name={isResting(card) || isPutAwayByCalendar(card) ? 'clock' : 'check'} />
              {replaced ? t('Replaced by a newer brief') : clearedTitle(card, Date.now(), language)}
            </span>
            <span className="spacer" />
            {isResting(card) ? (
              <button className="secondary" disabled={isBusy} onClick={() => void act(card, () => pulse.dismiss(card.id, false))}>
                {t('Put back')}
              </button>
            ) : card.doneAt && canBeDone(card) ? (
              <button className="secondary" disabled={isBusy} onClick={() => void act(card, () => pulse.done(card.id, false))}>
                {isPutAwayByCalendar(card) ? t('Put back') : t('Undo Done')}
              </button>
            ) : null}
          </div>
        ) : (
          <div className="pulse-actions">
            {ask || canAct(card) ? (
              <button
                className="primary"
                disabled={isBusy}
                title={hasDoItMenu(card) ? t('Right-click to pick where it goes') : undefined}
                onClick={() => doIt(card, ask)}
                onContextMenu={e => {
                  if (!hasDoItMenu(card)) return
                  e.preventDefault()
                  setMenu({ kind: 'doit', card, ask, x: e.clientX, y: e.clientY })
                }}
              >
                {ask ? ask.label : t('Do it')}
              </button>
            ) : null}
            {canBeDone(card) ? (
              <button className="secondary" disabled={isBusy} onClick={() => void act(card, () => pulse.done(card.id, true))}>
                {t('Done')}
              </button>
            ) : null}
            {extras.map(extra => (
              <button key={extra.does} className="secondary" onClick={() => runExtra(extra)}>
                {extra.label}
              </button>
            ))}
            {foldsAway(card) ? (
              // The brief folds, as on the phone: a rest only hid it until the next brief replaced it (phone issue 4139).
              <button className="secondary" title={t('Fold the morning brief')} aria-expanded onClick={() => setFoldedBriefs(foldBrief(briefFoldKey(card, host), true))}>
                {t('Fold')}
              </button>
            ) : (
              <button className="secondary" disabled={isBusy} onClick={e => setMenu({ kind: 'later', card, x: e.clientX, y: e.clientY })}>
                {t('Not now')}
              </button>
            )}
            <span className="spacer" />
            {isRatable(card) ? (
              <>
                <button
                  className={`thumb${card.rating === 'up' ? ' on' : ''}`}
                  aria-label={t('Useful')}
                  title={t('Useful')}
                  aria-pressed={card.rating === 'up'}
                  disabled={isBusy}
                  onClick={() => void act(card, () => pulse.rate(card.id, 'up'))}
                >
                  👍
                </button>
                <button
                  className={`thumb${card.rating === 'down' ? ' on' : ''}`}
                  aria-label={t('Not useful')}
                  title={t('Not useful')}
                  aria-pressed={card.rating === 'down'}
                  disabled={isBusy}
                  onClick={e => setMenu({ kind: 'down', card, x: e.clientX, y: e.clientY })}
                >
                  👎
                </button>
              </>
            ) : null}
          </div>
        )}
        {card.rating === 'down' && card.reason && !cleared ? <span className="meta pulse-reason">{reasonTitle(card.reason)}</span> : null}
      </article>
    )
    if (place !== 'side' || look?.body.shape !== 'date') return article
    // A date stands as its day down the card's edge.
    return (
      <div key={card.id} className={`pulse-card-row${cleared ? ' cleared' : ''}`} style={{ '--look': style!.tint } as React.CSSProperties}>
        <PulseDateColumn day={look.body.day} />
        {article}
      </div>
    )
  }

  // A suggestion's Add and Not now while it waits, then where it stands, with Undo once added.
  const proposalRow = (card: PulseCard) => {
    const proposal = card.proposal
    if (!proposal) return null
    const isBusy = busy.has(card.id)
    if (proposal.state === 'waiting')
      return (
        <div className="pulse-actions">
          <button className="primary" disabled={isBusy} onClick={() => void act(card, () => pulse.proposal(proposal.id, 'add'))}>
            {t('Add')}
          </button>
          <button
            className="secondary"
            disabled={isBusy}
            title={t("Pulse won't add it")}
            onClick={() => void act(card, () => pulse.proposal(proposal.id, 'dismiss'))}
          >
            {t('Not now')}
          </button>
        </div>
      )
    const undo = async () => {
      const question = proposal.kind === 'add_event' ? t('Remove it from your calendar?') : t('Remove it from your reminders?')
      if (await ask(`${question}\n\n${proposal.line || card.title}`)) void act(card, () => pulse.proposal(proposal.id, 'undo'))
    }
    return (
      <div className="pulse-proposal-state">
        <div className="pulse-actions">
          <span className={`pulse-cleared${proposalCanUndo(proposal) ? ' done' : ''}`}>
            {proposalInFlight(proposal) ? <span className="running" /> : <Icon name={proposalCanUndo(proposal) ? 'check' : 'clock'} />}
            {proposalStateText(proposal)}
          </span>
          <span className="spacer" />
          {proposalCanUndo(proposal) ? (
            <button className="link-button" disabled={isBusy} onClick={undo}>
              {t('Undo')}
            </button>
          ) : null}
        </div>
        {proposal.note && (proposal.state === 'failed' || proposal.state === 'changed') ? <p className="meta">{proposal.note}</p> : null}
      </div>
    )
  }

  // A pick's own buttons: a link opens, a message to send someone is copied for you to paste.
  const runExtra = (extra: LookAction) => {
    if (extra.does === 'open') window.open(extra.value, '_blank', 'noopener')
    else {
      void navigator.clipboard.writeText(extra.value).then(() => setNote(t('Copied')))
    }
  }

  let body: React.ReactNode
  if (availability === 'missing') {
    body = (
      <div className="needs-empty">
        <Icon name="pulse" />
        <p>{t('Update the CollaborativeIA plugin on this host to use Pulse.')}</p>
      </div>
    )
  } else if (availability === 'off' && !feed?.cards.length) {
    body = (
      <div className="needs-empty">
        <Icon name="pulse" />
        <strong>{t('Pulse is off')}</strong>
        <button className="secondary" onClick={() => setView('settings')}>
          {t('Turn on Pulse')}
        </button>
      </div>
    )
  } else if (!feed) {
    body = error ? (
      <div className="needs-empty">
        <strong>{t("Couldn't read Pulse")}</strong>
        <p>{error}</p>
        <button className="secondary" onClick={() => void pulse.reload()}>
          {t('Try again')}
        </button>
      </div>
    ) : (
      <p className="meta">{t('Loading…')}</p>
    )
  } else if (!feed.cards.length) {
    body = (
      <div className="needs-empty">
        <Icon name="pulse" />
        <strong>{t('Nothing yet')}</strong>
        <p>{t('Your reports, your morning brief and the news on what Hermes promised to check land here.')}</p>
      </div>
    )
  } else if (sections) {
    const shown = (card: PulseCard) => !picked || groupOf(card).key === picked
    // Under a filter, only the new cards it shows.
    const newCount = sections.fresh.filter(shown).length
    // On a wide page the open brief takes a column of its own, and the cards fill two columns beside it, or three without it.
    const side = wide ? sideBrief(sections) : undefined
    const sideShown = side && shown(side) ? side : undefined
    const fresh = sections.fresh.filter(card => card !== side && shown(card))
    const earlier = sections.earlier.filter(card => card !== side && shown(card))
    const cleared = picked ? [] : sections.cleared
    const count = sideShown ? 2 : 3
    const list = (cards: PulseCard[]) => (wide ? <PulseColumns key={count} cards={cards} count={count} render={cardView} /> : cards.map(cardView))
    const cards = (
      <>
        {fresh.length ? (
          <>
            <h2 className="pulse-section">{t('New')}</h2>
            {list(fresh)}
          </>
        ) : null}
        {earlier.length ? (
          <>
            {fresh.length ? <h2 className="pulse-section">{t('Earlier')}</h2> : null}
            {list(earlier)}
          </>
        ) : null}
        {cleared.length ? (
          <>
            <button className="pulse-cleared-toggle" aria-expanded={showCleared} onClick={() => setShowCleared(open => !open)}>
              {t('Done and cleared')} · {cleared.length}
            </button>
            {showCleared ? list(cleared) : null}
          </>
        ) : null}
      </>
    )
    body = (
      <>
        <p className="needs-sub">
          {newCount ? t('{count} new since you last looked', { count: newCount }) : !sections.earlier.length ? t("You're all caught up") : null}
        </p>
        {wide ? (
          <div className={`pulse-board${sideShown ? ' with-side' : ''}`}>
            {sideShown ? <div className="pulse-board-side">{cardView(sideShown)}</div> : null}
            <div className="pulse-board-cards">{cards}</div>
          </div>
        ) : (
          cards
        )}
      </>
    )
  }

  const filterRow = filters.length ? (
    <div className="pulse-filters" role="group" aria-label={t('Pulse')}>
      <button aria-pressed={!picked} className={!picked ? 'on' : undefined} onClick={() => setFilter(null)}>
        {t('All')}
        <span className="pulse-filter-count">{filters.reduce((sum, group) => sum + group.count, 0)}</span>
      </button>
      {filters.map(group => (
        <button
          key={group.key}
          aria-pressed={picked === group.key}
          className={`${picked === group.key ? 'on' : ''}${group.tone ? ` tone-${group.tone}` : ''}` || undefined}
          onClick={() => setFilter(group.key)}
        >
          {group.title}
          <span className="pulse-filter-count">{group.count}</span>
        </button>
      ))}
    </div>
  ) : null

  return (
    <ScrollPane.Provider value={pane}>
      <main aria-label={t('Pulse')} className="needs pulse-page" ref={pane}>
        {view !== 'feed' ? (
          <div className="needs-inner">
            {view === 'settings' ? (
              <PulseSettings
                onBack={() => setView('feed')}
                onChanged={() => void pulse.reload()}
                bots={bots}
                connected={connected}
                // The page's own ask, so the settings don't open a second watcher on the same host (desktop issue 1845).
                capabilities={capabilities}
              />
            ) : view === 'learned' ? (
              <PulseLearnedView onBack={() => setView('feed')} onChanged={() => void pulse.reload()} />
            ) : (
              <PulseLeftOutView onBack={() => setView('feed')} onBroughtUp={() => void pulse.reload()} />
            )}
          </div>
        ) : (
          <div className={`needs-inner${wide ? ' pulse-wide' : ''}`}>
            <PulseHostChips chips={chips} onPick={onPickHost} />
            <div className="pulse-head">
              <h1>{t('Pulse')}</h1>
              {wide ? filterRow : null}
              <span className="spacer" />
              {availability === 'on' ? (
                <>
                  <button className="link-button pulse-head-link" onClick={() => setView('leftOut')}>
                    {t('What Pulse left out')}
                  </button>
                  <button className="link-button pulse-head-link" onClick={() => setView('learned')}>
                    {t('What Pulse learned')}
                  </button>
                </>
              ) : null}
              {takesAsks ? (
                <button className="secondary" aria-expanded={asking} onClick={() => setAsking(open => !open)}>
                  {t('Add to Pulse')}
                </button>
              ) : null}
              {availability === 'on' && feed && !feed.quietNow ? (
                <button className="secondary" onClick={() => void pulse.quiet(true).catch(e => setNote(refusalText(e)))}>
                  {t('Quiet for today')}
                </button>
              ) : null}
              {availability !== 'missing' ? (
                <button
                  className="staged-remove pulse-settings-button"
                  aria-label={t('Pulse settings')}
                  title={t('Pulse settings')}
                  onClick={() => setView('settings')}
                >
                  <Icon name="settings" />
                </button>
              ) : null}
            </div>
            {!wide ? filterRow : null}
            {asking && takesAsks ? (
              <PulseAsk
                onCancel={() => setAsking(false)}
                onAdded={(id, at) => {
                  setAsking(false)
                  setAsked({ id, at })
                }}
              />
            ) : null}
            {asked ? (
              <div className="model-note" role="status">
                {t('Pulse will bring it up {when}', {
                  when: new Date(asked.at * 1000).toLocaleString(language, { weekday: 'long', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
                })}{' '}
                <button className="link-button" onClick={() => void undoAsked(asked.id)}>
                  {t('Undo')}
                </button>
                <button className="staged-remove" aria-label={t('Close')} onClick={() => setAsked(null)}>
                  <Icon name="close" />
                </button>
              </div>
            ) : null}
            {feed?.trouble ? (
              // Its turns keep failing (plugin 0.225.0): said here, not only in
              // Settings, since reports and briefs just stop arriving otherwise.
              <p className="pset-warn pulse-trouble" role="status">
                {feed.trouble}
              </p>
            ) : null}
            {(feed?.lostAccess ?? []).map(lost => (
              // A source shared with Pulse that stopped syncing (plugin 0.293.0).
              <p key={`${lost.source}:${lost.device}:${lost.since}`} className="pset-warn pulse-trouble" role="status">
                {lostAccessLine(lost, language)}
              </p>
            ))}
            {feed?.quietNow ? (
              <div className="pulse-quiet">
                <div>
                  <strong>{t('Pulse is quiet')}</strong>
                  {feed.quietEndsAt ? <span className="meta">{backText(feed.quietEndsAt, Date.now(), language)}</span> : null}
                </div>
                {feed.quietNow === 'until' ? (
                  <button className="secondary" onClick={() => void pulse.quiet(false).catch(e => setNote(refusalText(e)))}>
                    {t('End quiet time')}
                  </button>
                ) : null}
              </div>
            ) : null}
            {note ? (
              <div className="model-note" role="status">
                {note}
                <button className="staged-remove" aria-label={t('Close')} onClick={() => setNote(null)}>
                  <Icon name="close" />
                </button>
              </div>
            ) : null}
            {body}
          </div>
        )}
        {menu ? (
          <div
            ref={menuFit.ref}
            className="host-menu row-menu"
            role="menu"
            style={menuFit.style}
            onMouseDown={e => e.stopPropagation()}
          >
            <div className="menu-title">
              {menu.kind === 'down' ? t('What was wrong with it?') : menu.kind === 'doit' ? t('Do it in') : t('Not now, until when?')}
            </div>
            {menu.kind === 'doit' ? (
              <>
                {canDoItInOwnChat(menu.card) ? (
                  <button
                    role="menuitem"
                    onClick={() => {
                      const { card, ask } = menu
                      setMenu(null)
                      doIt(card, ask, { kind: 'own' })
                    }}
                  >
                    {menu.card.chatTitle || t('Its chat')}
                  </button>
                ) : null}
                <button
                  role="menuitem"
                  onClick={() => {
                    const { card, ask } = menu
                    setMenu(null)
                    doIt(card, ask, { kind: 'new' })
                  }}
                >
                  {t('New chat')}
                </button>
                {menuBots.map(bot => (
                  <button
                    key={bot.name}
                    role="menuitem"
                    onClick={() => {
                      const { card, ask } = menu
                      setMenu(null)
                      doIt(card, ask, { kind: 'bot', name: bot.name, chatId: bot.botChatId ?? '', title: bot.title })
                    }}
                  >
                    {bot.title}
                  </button>
                ))}
              </>
            ) : menu.kind === 'down' ? (
              <>
                {DOWN_REASONS.map(reason => (
                  <button
                    key={reason}
                    role="menuitem"
                    onClick={() => {
                      const card = menu.card
                      setMenu(null)
                      void act(card, () => pulse.rate(card.id, 'down', reason))
                    }}
                  >
                    {reasonTitle(reason)}
                  </button>
                ))}
                <button
                  role="menuitem"
                  onClick={() => {
                    const card = menu.card
                    setMenu(null)
                    void act(card, () => pulse.rate(card.id, 'down'))
                  }}
                >
                  {t('Just thumbs down')}
                </button>
              </>
            ) : (
              <>
                {restChoices(capabilities).map(rest => (
                  <button
                    key={rest}
                    role="menuitem"
                    onClick={() => {
                      const card = menu.card
                      setMenu(null)
                      void act(card, () => pulse.dismiss(card.id, true, rest))
                    }}
                  >
                    {restTitle(rest)}
                  </button>
                ))}
                {canPutAwayForGood(menu.card) ? (
                  <button
                    role="menuitem"
                    onClick={() => {
                      const card = menu.card
                      setMenu(null)
                      void act(card, () => pulse.dismiss(card.id, true))
                    }}
                  >
                    {t('Skip')} · {t("Don't bring it back")}
                  </button>
                ) : null}
              </>
            )}
          </div>
        ) : null}
      </main>
      {report && onAskReport ? (
        <FeedReportSheet store={{ host: null, profile: report.profile }} reportId={report.reportId} onAsk={onAskReport} onClose={() => setReport(null)} />
      ) : null}
    </ScrollPane.Provider>
  )
}

/** Pulse's chip per combined host, the one shown picked; on the feed's page, and over another host's docked feed. */
export function PulseHostChips({ chips, onPick }: { chips: readonly PulseChip[]; onPick?: (url: string) => void }) {
  if (!chips.length) return null
  return (
    <div className="pulse-hosts" role="tablist" aria-label={t('Combine Dashboards')}>
      {chips.map(chip => (
        <button
          key={chip.url}
          role="tab"
          aria-selected={chip.current}
          className={chip.current ? 'on' : undefined}
          onClick={() => !chip.current && onPick?.(chip.url)}
        >
          <HostBadgeMark badge={chip.badge} />
          {chip.badge.name}
          {chip.count ? <span className="pulse-host-count">{chip.count > 99 ? '99+' : chip.count}</span> : null}
        </button>
      ))}
    </div>
  )
}

/**
 * Cards in columns on a wide Pulse page, each into the shortest column so far
 * in their order. Where each goes is settled when the cards change or one is
 * first measured, so opening a card's Why? never moves the cards after it.
 * The parent keys it by its column count, so a new width measures afresh.
 */
function PulseColumns({ cards, count, render }: { cards: PulseCard[]; count: number; render: (card: PulseCard) => React.ReactNode }) {
  const heights = useRef(new Map<number, number>())
  const [measured, setMeasured] = useState(0)
  const observer = useRef<ResizeObserver | null>(null)
  const nodes = useRef(new Map<Element, number>())
  useEffect(() => {
    observer.current = new ResizeObserver(entries => {
      let first = false
      for (const entry of entries) {
        const id = nodes.current.get(entry.target)
        if (id === undefined) continue
        if (!heights.current.has(id)) first = true
        heights.current.set(id, (entry.target as HTMLElement).offsetHeight)
      }
      if (first) setMeasured(n => n + 1)
    })
    for (const node of nodes.current.keys()) observer.current.observe(node)
    return () => observer.current?.disconnect()
  }, [])
  const key = cards.map(card => card.id).join(',')
  // Holds the cards as they were when packed: render them through byId, by id, so each shows as it is now.
  const columns = useMemo(() => packColumns(cards, heights.current, count), [key, count, measured])
  // One ref per card, kept across renders, so a cell is observed once while it's up.
  const refs = useRef(new Map<number, (node: HTMLDivElement | null) => void>())
  const hold = (id: number) => {
    let ref = refs.current.get(id)
    if (!ref) {
      let held: HTMLDivElement | null = null
      ref = node => {
        if (held === node) return
        if (held) {
          observer.current?.unobserve(held)
          nodes.current.delete(held)
        }
        held = node
        if (node) {
          nodes.current.set(node, id)
          observer.current?.observe(node)
        }
      }
      refs.current.set(id, ref)
    }
    return ref
  }
  const byId = new Map(cards.map(card => [card.id, card]))
  return (
    <div className="pulse-columns" style={{ '--pulse-columns': count } as React.CSSProperties}>
      {columns.map((column, i) => (
        <div key={i} className="pulse-column">
          {column.map(card => (
            <div key={card.id} ref={hold(card.id)} className="pulse-column-cell">
              {render(byId.get(card.id) ?? card)}
            </div>
          ))}
        </div>
      ))}
    </div>
  )
}
