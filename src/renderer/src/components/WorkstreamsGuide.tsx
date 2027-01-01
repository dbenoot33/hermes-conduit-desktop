/**
 * The Workstreams guide on the desktop (Eric's pick, 2026-12-25: Orbit, its
 * names landing in the Bots list; the phone's is the bar over its composer).
 * What it's good for, only the setup that's missing, then a first try the
 * person sends themselves: one longer job, another while it runs, and back
 * into one of them. state/discovery.ts has the rules, and says when.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { t } from '@shared/i18n'
import { gateway } from '../gateway'
import { keepProgress, neverUsed, onGuideAsked, readProgress, readinessOf, resumeStep, startedSince, stepFor, withWork, type GuideProgress, type WorkReadiness, type WorkstreamsStep } from '../state/discovery'
import { exampleWork, setExampleWork } from '../state/exampleWork'
import { OrbitStory, STORY_END, STORY_LEAVES, storyJobs, type StoryPlace } from '../state/orbitStory'
import { motionStill } from '../state/panelMotion'
import { atEnd } from '../state/scrollEnd'
import { doneTips, holdTips, retireTip, useTip } from '../state/tips'
import { WORK, isWorking, noteWorkLimits, shownTitle, workPath, type WorkItem, type WorkSnapshot } from '../state/work'
import { shortName } from '../state/workSide'
import { parseWorkSettings } from '../state/workSettings'
import { focusIfNowhere } from '../state/sectionFocus'
import { DiscoverySpace } from './Discovery'
import { Icon } from './icons'

/** How long a chat has been at rest before the guide offers itself in it. */
export const OFFER_AFTER_MS = 1500
/** The least of a chat it offers itself in: its messages keep more than half. */
export const OFFER_LEAST_HEIGHT = 600
const PLUGIN_AGAIN_MS = 5000
/** Words typed over the guide are gone and no turn started: they weren't sent. */
const UNSENT_AFTER_MS = 1500

export interface WorkstreamsGuideProps {
  /** The chat's pane: what's typed there puts the guide away. */
  pane: RefObject<HTMLElement | null>
  host: string
  bot: { profile: string; title: string; face: ReactNode }
  /** The bot's Bot Chat, where work starts, or a session of its. */
  place: 'botChat' | 'session'
  /** The bot's work, as the host last answered; null before that, or without the plugin. */
  snapshot: WorkSnapshot | null
  /** Nothing going on in the chat: no turn, call, question, queue or draft. */
  atRest: boolean
  running: boolean
  drafting: boolean
  /** One of its workstreams is open beside the chat. */
  workBeside: boolean
  /** Puts words in the empty message box; never sends them. */
  onDraft: (text: string) => void
  onOpenBotChat: () => void
  onOpenPlugin: () => void
}

/** The bot's chat hears of it when a session's guide leads there, with what that one had read. */
let leadsTo: { bot: string; readiness: WorkReadiness } | null = null

export function WorkstreamsGuide({ pane, host, bot, place, snapshot, atRest, running, drafting, workBeside, onDraft, onOpenBotChat, onOpenPlugin }: WorkstreamsGuideProps) {
  const [step, setStep] = useState<WorkstreamsStep | null>(null)
  /** Typed over: the step is gone and its room stays. */
  const [away, setAway] = useState(false)
  const [readiness, setReadiness] = useState<WorkReadiness>('checking')
  const [why, setWhy] = useState('')
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const [says, setSays] = useState<string | null>(null)
  const [asked, setAsked] = useState(0)
  const [offers, setOffers] = useState(false)
  const now = useRef({ step, drafting, readiness })
  now.current = { step, drafting, readiness }
  /** The try with this bot, as kept: another window, or opening one of its workstreams, may have moved it on. */
  const mine = useCallback(() => {
    const left = readProgress()
    return left && left.host === host && left.bot === bot.profile ? left : null
  }, [host, bot.profile])
  /** A try kept from before comes up once this chat can show it. */
  const resumes = useRef(false)
  const here = useRef(true)
  useEffect(() => {
    here.current = true
    return () => void (here.current = false)
  }, [])

  const read = useCallback(async (): Promise<WorkReadiness> => {
    try {
      const settings = parseWorkSettings(await gateway.http('GET', workPath(`${WORK}/settings`, bot.profile)))
      setWhy(settings.unavailable ?? '')
      return readinessOf(settings)
    } catch (e) {
      // 404: a host without the plugin, or with one from before workstreams.
      return (e as { code?: unknown })?.code === 404 ? 'plugin' : 'unknown'
    }
  }, [bot.profile])
  /** Only the newest answer counts: a slow one says what was so before the switch was pressed. */
  const reads = useRef(0)
  const check = useCallback(async () => {
    const turn = ++reads.current
    const answer = await read()
    if (turn === reads.current) setReadiness(answer)
    return answer
  }, [read])

  const keep = useCallback(
    (next: WorkstreamsStep, change: Partial<GuideProgress> = {}) => {
      const before = mine()
      keepProgress({ step: next, host, bot: bot.profile, known: before?.known ?? [], tried: before?.tried, unread: before?.unread, active: true, at: before?.at ?? Date.now(), ...change })
    },
    [host, bot.profile, mine]
  )

  /** `goesOn`: the try as it was kept, not a new one. */
  const open = useCallback(
    (next: WorkstreamsStep, goesOn = false) => {
      setSays(null)
      setFailed(false)
      setAway(false)
      setStep(next)
      if (next === 'teaser' || next === 'where') return
      keep(next, next === 'ask' && !goesOn ? { known: (snapshot?.items ?? []).map(item => item.ref), tried: [], unread: snapshot ? undefined : true, at: Date.now() } : {})
    },
    [keep, snapshot]
  )

  /** Out of the chat, its room too. */
  const close = useCallback(() => {
    setStep(null)
    setAway(false)
    setSays(null)
  }, [])
  const putAway = () => {
    retireTip('workstreams')
    // Back at the same step from the chat's menu.
    const left = mine()
    if (left) keepProgress({ ...left, active: false })
    setExampleWork(null)
    setSays(t('It’s in the chat’s ••• menu, as Discover Workstreams.'))
  }
  // "It's in the menu" stays long enough to read.
  const said = says !== null && step === null
  // The guide's button went with it: back to the message box.
  const toMessageBox = () => focusIfNowhere(() => pane.current?.querySelector<HTMLElement>('.composer-wrap textarea'))
  const farewell = () => {
    putAway()
    setStep(null)
    toMessageBox()
  }
  useEffect(() => {
    if (!said) return
    const timer = window.setTimeout(() => setSays(null), 3600)
    return () => window.clearTimeout(timer)
  }, [said])

  // Asked for by name: from the start, or where it was left.
  useEffect(
    () =>
      onGuideAsked(() => {
        const left = place === 'botChat' ? mine() : null
        void check()
        const next = left ? resumeStep(left, snapshot?.items ?? null) : 'teaser'
        if (left && next === 'teaser') keepProgress(null)
        open(next, !!left?.active && left.step === next)
        setAsked(n => n + 1)
      }),
    [place, mine, open, check, snapshot]
  )
  // Led here from a session, or a try under way in this bot's chat: as the chat opens, and as a workstream beside it closes.
  useEffect(() => {
    if (workBeside) return close()
    if (place !== 'botChat') return
    if (leadsTo?.bot === bot.profile) {
      setReadiness(leadsTo.readiness)
      leadsTo = null
      void check()
      open('where')
      return
    }
    const left = mine()
    if (!left?.active) return
    if (left.step === 'setup') void check()
    if (left.step === 'setup' || left.step === 'done') open(left.step)
    // Back where it was left, or further, once its work is known (below).
    else resumes.current = true
  }, [workBeside, place, host, bot.profile])

  // Offered once: to someone whose bot has never run one, in a chat at rest, read at its end.
  const eligible = atRest && step === null && !said && neverUsed(snapshot)
  useEffect(() => {
    if (!eligible || doneTips().has('workstreams')) {
      setOffers(false)
      return
    }
    const el = pane.current
    if (!el) return
    let left = false
    let timer = 0
    let answer: WorkReadiness | null = null
    const fits = () => {
      const scroller = el.querySelector('.transcript')
      return el.clientHeight >= OFFER_LEAST_HEIGHT && (!scroller || atEnd(scroller)) && document.visibilityState !== 'hidden'
    }
    const look = async () => {
      if (!fits()) return
      // Asked once, unless the host couldn't be reached.
      if (answer === null || answer === 'unknown') {
        answer = await read()
        if (left) return
        setReadiness(answer)
      }
      setOffers(answer === 'ready' && fits())
    }
    // At rest again after each move: a reader who left the end isn't interrupted, and one who comes back is asked then.
    const again = () => {
      if (!fits()) setOffers(false)
      window.clearTimeout(timer)
      timer = window.setTimeout(() => void look(), OFFER_AFTER_MS)
    }
    again()
    el.addEventListener('scroll', again, { capture: true, passive: true })
    window.addEventListener('resize', again)
    document.addEventListener('visibilitychange', again)
    return () => {
      left = true
      window.clearTimeout(timer)
      el.removeEventListener('scroll', again, { capture: true })
      window.removeEventListener('resize', again)
      document.removeEventListener('visibilitychange', again)
    }
  }, [eligible, read, pane])
  const turn = useTip('workstreams', offers && eligible)
  useEffect(() => {
    if (turn) open('teaser')
  }, [turn, open])
  // One introduction at a time: the tips wait while it's open.
  const showing = step !== null && !away
  useEffect(() => (showing ? holdTips() : undefined), [showing])

  // Typing puts it away, and nothing moves. The first try goes on from what the bot then starts.
  useEffect(() => {
    const el = pane.current
    if (!el || step === null || away) return
    const typed = (event: Event) => {
      if (!(event.target as HTMLElement | null)?.closest?.('.composer')) return
      retireTip('workstreams')
      setExampleWork(null)
      setAway(true)
    }
    el.addEventListener('input', typed)
    return () => el.removeEventListener('input', typed)
  }, [pane, step, away])
  // A message is on its way: the chat has its room back.
  useEffect(() => {
    if (!running) return
    setExampleWork(null)
    close()
  }, [running, close])
  // The words are gone and nothing was sent: no empty room stays for them.
  const inTry = step === 'ask' || step === 'askAgain'
  useEffect(() => {
    if (!away || drafting || running) return
    const timer = window.setTimeout(() => (inTry ? setAway(false) : close()), UNSENT_AFTER_MS)
    return () => window.clearTimeout(timer)
  }, [away, drafting, running, inTry, close])

  // The first try, by the work the bot really started.
  const items = snapshot?.items
  useEffect(() => {
    const left = place === 'botChat' ? mine() : null
    if (!items || !left?.active) return
    const known = withWork(left, items)
    if (known !== left) keepProgress(known)
    if (running || drafting || workBeside) return
    const back = resumes.current && step === null
    resumes.current = false
    const next = stepFor(known, items)
    // Every one it started was put away: there's none to open.
    if (next === 'open' && !startedSince(items, known.known).length) return step === 'open' ? close() : undefined
    if (next !== known.step || back) open(next, next === known.step)
  }, [items, place, running, drafting, workBeside, open])

  // The setup page was open over the chat, or in another window: look again.
  const setup = step === 'setup'
  useEffect(() => {
    if (!setup) return
    const again = () => void check()
    window.addEventListener('focus', again)
    // Shown again, from Settings.
    const back = pane.current && typeof IntersectionObserver === 'function' ? new IntersectionObserver(seen => seen.at(-1)?.isIntersecting && again()) : null
    if (pane.current) back?.observe(pane.current)
    const timer = readiness === 'plugin' || readiness === 'unknown' ? window.setInterval(again, PLUGIN_AGAIN_MS) : 0
    return () => {
      window.removeEventListener('focus', again)
      back?.disconnect()
      window.clearInterval(timer)
    }
  }, [setup, readiness, check, pane])
  useEffect(() => {
    if (setup && readiness === 'ready') open('ask')
  }, [setup, readiness, open])

  const go = async () => {
    retireTip('workstreams')
    const from = now.current.step
    const answer = now.current.readiness === 'ready' ? 'ready' : await check()
    // Put away, or left, while the host was asked.
    if (!here.current || now.current.step !== from) return
    setExampleWork(null)
    open(answer === 'ready' ? 'ask' : 'setup')
  }
  const turnOn = async () => {
    setSaving(true)
    setFailed(false)
    try {
      reads.current++
      const answer = readinessOf(parseWorkSettings(await gateway.http('POST', workPath(`${WORK}/settings`, bot.profile), { policy: 'lookups' })))
      reads.current++
      setReadiness(answer)
      setFailed(answer !== 'ready')
    } catch {
      setFailed(true)
    } finally {
      setSaving(false)
      noteWorkLimits(host, bot.profile)
    }
  }
  const pick = (text: string) => {
    if (now.current.drafting) return setSays(t('Your draft is still in the message box. Send or clear it first.'))
    onDraft(text)
    setSays(t('Nothing starts until you send it.'))
  }

  // The try's own work that's still there, as it is now.
  const there = inTry || step === 'open' ? startedSince(items ?? [], mine()?.known ?? []) : []
  const newest = there.at(-1)
  const goesOn = there.find(item => isWorking(item) && (step !== 'open' || item !== newest))
  const nameOf = (item: WorkItem) => shortName(shownTitle(item))
  const later = step === 'askAgain'
  const starters = later
    ? [t('Also, help me draft a toast for my sister’s wedding.'), t('Also, write to my landlord about the cold radiators.')]
    : [t('Compare home internet plans for my address.'), t('Plan a weekend at a lake for under $300.')]
  const notNow = (
    <button className="link discovery-quiet" onClick={farewell}>
      {t('Not now')}
    </button>
  )
  const body = (() => {
    if (step === null) return says ? <p className="discovery-say">{says}</p> : null
    switch (step) {
      case 'teaser':
      case 'where':
        return (
          <StoryStep key={step} step={step} place={place} bot={bot} pane={pane} snapshot={snapshot} away={away} onPlayed={() => retireTip('workstreams')}>
            {place === 'session' ? (
              <button
                className="link discovery-go"
                onClick={() => {
                  retireTip('workstreams')
                  leadsTo = { bot: bot.profile, readiness }
                  onOpenBotChat()
                }}
              >
                {t('Open {bot}’s Chat', { bot: bot.title })}
              </button>
            ) : (
              <button className="link discovery-go" onClick={() => void go()}>
                {readiness === 'ready' || readiness === 'checking' ? t('Try it') : t('Set It Up')}
              </button>
            )}
            {notNow}
          </StoryStep>
        )
      case 'setup':
        return (
          <div className="discovery-words">
            {readiness === 'plugin' ? (
              <>
                <h2>{t('Install the CollaborativeIA plugin')}</h2>
                <p>{t('{bot} needs it on its Hermes to run work in the background.', { bot: bot.title })}</p>
              </>
            ) : readiness === 'unavailable' ? (
              <>
                <h2>{t('Workstreams can’t run on this Hermes.')}</h2>
                <p>{why}</p>
              </>
            ) : readiness === 'unknown' ? (
              <h2>{t('Couldn’t load the work settings.')}</h2>
            ) : (
              <>
                <h2>{t('Let {bot} start workstreams', { bot: bot.title })}</h2>
                <label className="toggle discovery-toggle">
                  <input type="checkbox" role="switch" checked={readiness === 'ready'} disabled={saving || readiness !== 'off'} onChange={() => void turnOn()} />
                  {t('Coordinate Work')}
                </label>
                <p>{t('{agent} starts a chat of its own for longer tasks, works on them in the background, and tells you in its Agent Chat when they’re done.', { agent: bot.title })}</p>
                {failed ? <p className="error-text" role="alert">{t('Couldn’t save that change. Try again.')}</p> : null}
              </>
            )}
            <div className="discovery-acts">
              {readiness === 'plugin' ? (
                <button className="link discovery-go" onClick={onOpenPlugin}>
                  {t('Open CollaborativeIA Plugin')}
                </button>
              ) : readiness === 'unknown' ? (
                <button className="link discovery-go" onClick={() => void check()}>
                  {t('Try Again')}
                </button>
              ) : null}
              {notNow}
            </div>
          </div>
        )
      case 'ask':
      case 'askAgain':
        return (
          <div className="discovery-words">
            <h2>{later ? t('Now ask for something else') : t('Start one thing that takes a while')}</h2>
            <p>{later ? (goesOn ? t('{name} keeps going. This is still the same chat.', { name: nameOf(goesOn) }) : t('This is still the same chat.')) : t('Pick one to put it in the message box, or write your own.')}</p>
            <div className="discovery-starters">
              {starters.map(text => (
                <button key={text} className="discovery-starter" onClick={() => pick(text)}>
                  {text}
                </button>
              ))}
            </div>
            <p className="discovery-say" role="status">{says}</p>
            <div className="discovery-acts">{notNow}</div>
          </div>
        )
      case 'open':
        return !newest ? null : (
          <div className="discovery-words">
            <h2>{t('Open {name} to change it', { name: nameOf(newest) })}</h2>
            <p>{goesOn ? t('{name} keeps going meanwhile. Each one tells you here when it’s done.', { name: nameOf(goesOn) }) : t('Each one tells you here when it’s done.')}</p>
            <div className="discovery-acts">{notNow}</div>
          </div>
        )
      case 'done':
        return (
          <div className="discovery-words">
            <h2>{t('One chat, two threads')}</h2>
            <p>{t('Open one again any time. Quick questions, {bot} still answers right here.', { bot: bot.title })}</p>
            <div className="discovery-acts">
              <button
                className="link discovery-go"
                onClick={() => {
                  retireTip('workstreams')
                  keepProgress(null)
                  close()
                  toMessageBox()
                }}
              >
                {t('Done')}
              </button>
            </div>
          </div>
        )
    }
  })()
  return (
    <>
      <DiscoverySpace open={step !== null || said} away={away} stepKey={step ?? (said ? 'said' : 'none')} asked={asked}>
        {body}
      </DiscoverySpace>
      {/* Drawn from the start, so its words are heard: where the guide went. */}
      <span className="sr-only" role="status">
        {said ? says : ''}
      </span>
    </>
  )
}

/** The drawing with its words, its names landing where the app keeps the bot's work. */
function StoryStep({ step, place, bot, pane, snapshot, away, onPlayed, children }: { step: 'teaser' | 'where'; place: WorkstreamsGuideProps['place']; bot: WorkstreamsGuideProps['bot']; pane: WorkstreamsGuideProps['pane']; snapshot: WorkSnapshot | null; away: boolean; onPlayed: () => void; children: ReactNode }) {
  const stage = useRef<HTMLDivElement>(null)
  const [lands, setLands] = useState<'list' | 'pinned' | 'panel' | null>(null)
  const jobs = useRef(storyJobs()).current
  const played = useRef(onPlayed)
  played.current = onPlayed
  const own = place === 'botChat'
  const busy = !!snapshot?.items.length
  // A bot with work of its own keeps its rows: the names go to those.
  useLayoutEffect(() => {
    if (!own || busy) return
    setExampleWork({ bot: bot.profile, open: null })
    return () => setExampleWork(null)
  }, [own, busy, bot.profile])
  useEffect(() => {
    const el = stage.current
    const chat = pane.current
    // Typed over: it stops where it is, and nothing flies on over the chat.
    if (!el || !chat || away) return
    let story: OrbitStory | null = null
    let over = false
    const all = (name: string) => [...el.querySelectorAll<HTMLElement>(name)]
    const begin = (from: number | null) => {
      if (over) return
      const found = own ? findPlace(chat) : null
      setLands(found?.lands ?? null)
      story = new OrbitStory(
        { stage: el, canvas: el.querySelector('canvas')!, hub: all('.story-hub')[0]!, example: all('.story-example')[0]!, asks: all('.story-ask'), times: all('.story-time'), lanes: all('.story-lane'), answers: all('.story-answer'), steer: all('.story-steer')[0]! },
        jobs,
        found?.place ?? null,
        chat,
        () => played.current()
      )
      if (from !== null) story.seek(from)
      if (from === null || from < STORY_END) story.play(motionStill())
    }
    // Once the room and the rows are drawn, their places can be measured.
    const frame = requestAnimationFrame(() => begin(step === 'where' ? STORY_LEAVES : null))
    // Another width, or the list hidden: drawn again for where things are now, from the same moment.
    let size = `${el.clientWidth}`
    const again = () => {
      const next = `${el.clientWidth}`
      if (!story || next === size) return
      size = next
      const at = story.t
      story.stop()
      begin(at)
    }
    const watch = typeof ResizeObserver === 'function' ? new ResizeObserver(again) : null
    watch?.observe(el)
    const theme = window.matchMedia?.('(prefers-color-scheme: dark)')
    const recolor = () => story && (story.layout(), story.draw(story.t))
    theme?.addEventListener?.('change', recolor)
    window.addEventListener('conduit:accent-changed', recolor)
    return () => {
      over = true
      cancelAnimationFrame(frame)
      watch?.disconnect()
      theme?.removeEventListener?.('change', recolor)
      window.removeEventListener('conduit:accent-changed', recolor)
      story?.stop()
    }
  }, [own, pane, jobs, step, away])
  const line =
    place === 'session'
      ? t('In a agent’s chat, bigger jobs each get their own workstream. Go back into one to change it, and hear from each when it’s done.')
      : lands === 'pinned'
        ? t('Bigger jobs each get their own workstream, listed below your pinned agents. Click one to go back into it, and hear from each when it’s done.')
        : lands === 'panel'
          ? t('Bigger jobs each get their own workstream, kept in the Work panel. Open one to go back into it, and hear from each when it’s done.')
          : t('Bigger jobs each get their own workstream, listed under {bot}. Click one to go back into it, and hear from each when it’s done.', { bot: bot.title })
  return (
    <>
      <div ref={stage} className="story">
        <canvas role="img" aria-label={t('Example: you ask {bot} to compare internet plans. While that runs, you send another message about a wedding toast, which gets its own workstream. You go back into it to keep it under a minute, and each one reports by itself.', { bot: bot.title })} />
        <span className="story-example" aria-hidden="true">{t('Example')}</span>
        {jobs.map(job => (
          <span key={job.ask} className="story-ask" aria-hidden="true">{job.ask}</span>
        ))}
        {jobs.map(job => (
          <span key={job.time} className="story-time" aria-hidden="true">{job.time}</span>
        ))}
        {jobs.map((job, n) => (
          // Only where there's an example to open; the drawing says when it can be reached.
          <button key={job.name} className="story-lane" tabIndex={-1} disabled={!own || busy} aria-label={`${t('Example')}: ${job.name}`} onClick={() => exampleWork() && setExampleWork({ bot: bot.profile, open: n })}>
            <span className="story-mark">
              <Icon name="check" />
            </span>
            <b>{job.name}</b>
            <small />
          </button>
        ))}
        {jobs.map(job => (
          <span key={job.back} className="story-answer" aria-hidden="true">
            {job.answer} <small>{job.back}</small>
          </span>
        ))}
        <span className="story-steer" aria-hidden="true">{t('Keep it under a minute')}</span>
        <span className="story-hub" aria-hidden="true">{bot.face}</span>
      </div>
      <div className="discovery-words">
        <h2>{step === 'where' ? t('Each one gets a name here') : t('Ask for the next thing while the first one runs')}</h2>
        <p>{step === 'where' ? t('Click one to go back into it. These two are an example.') : line}</p>
        <div className="discovery-acts">{children}</div>
      </div>
    </>
  )
}

/** The bot's rows on screen: the examples', or its own; else the side panel's button, else the list's. */
function findPlace(chat: HTMLElement): { place: StoryPlace; lands: 'list' | 'pinned' | 'panel' } | null {
  const inView = (el: HTMLElement) => {
    const box = el.getBoundingClientRect()
    const list = el.closest('.bot-side')?.getBoundingClientRect()
    return !!list && list.width > 0 && box.top >= list.top && box.top < list.bottom - 40
  }
  const example = document.querySelector<HTMLElement>('[data-example-work]')
  if (example && inView(example)) {
    const rows = [...example.querySelectorAll<HTMLElement>('[data-example]')].sort((a, b) => Number(a.dataset.example) - Number(b.dataset.example))
    if (rows.length === 2) return { place: { kind: 'rows', box: example, rows }, lands: example.dataset.exampleWork === 'pinned' ? 'pinned' : 'list' }
  }
  const real = document.querySelector<HTMLElement>('.bot-side [data-open-bot-work] .bot-side-kid')
  if (real && inView(real)) return { place: { kind: 'spot', el: real, from: 'start' }, lands: real.closest('.with-face') ? 'pinned' : 'list' }
  const button = chat.querySelector<HTMLElement>('[data-side-panel]')
  return button ? { place: { kind: 'spot', el: button, from: 'end' }, lands: 'panel' } : null
}
