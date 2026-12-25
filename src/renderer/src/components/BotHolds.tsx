import { useContext, useEffect, useMemo, useRef, useState } from 'react'
import { language, t } from '@shared/i18n'
import { gateway, shownHostHttp } from '../gateway'
import { ask } from '../state/dialogs'
import { relativeTime } from '../state/pulseLook'
import { SummaryHost } from '../state/useStepSummaries'
import {
  botNames,
  categoryTitle,
  levelTitle,
  readHolds,
  relationTitle,
  removeHold,
  setHoldVisibility,
  type Hold,
  type Holds,
  type OwnLevel
} from '../state/botDirectory'
import { Select } from './Select'

const when = (at: number) => relativeTime(new Date(at), new Date(), language())

/**
 * Edit Bot > Holds, after the phone's Bot Overview Holds: what the bot told
 * the bot directory it has, keeps or can get, who finds each entry and how
 * current it is, with Remove and Found by. The user may widen; a bot only
 * narrows. Hidden where the plugin keeps no directory.
 */
export function BotHolds({ bot, botName, host }: { bot: string; botName: string; host?: string }) {
  const contextHost = useContext(SummaryHost)
  const pageHost = host ?? (contextHost || undefined)
  const http = useMemo(() => {
    const send = pageHost ? shownHostHttp(pageHost) : gateway.http
    return (method: string, path: string, body?: unknown) => send(method as 'GET' | 'POST', path, body)
  }, [pageHost])
  const leaving = useRef<AbortController | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    leaving.current = controller
    return () => controller.abort()
  }, [])
  const [holds, setHolds] = useState<Holds | null>(null)
  const [missing, setMissing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [picking, setPicking] = useState<string | null>(null)
  const [picked, setPicked] = useState<string[]>([])
  // Another bot opened in the editor, or a change made while a read was out: that read is dropped.
  const generation = useRef(0)

  const load = async () => {
    const mine = ++generation.current
    setError(null)
    try {
      const read = await readHolds(http, bot)
      if (generation.current === mine) setHolds(read)
    } catch (e) {
      if (generation.current !== mine) return
      if ((e as { code?: unknown }).code === 404) setMissing(true)
      else setError(t('Couldn’t read the agent directory.'))
    }
  }

  useEffect(() => {
    setHolds(null)
    setMissing(false)
    setPicking(null)
    void load()
  }, [bot])

  const replace = (saved: Hold) => setHolds(current => (current ? { ...current, entries: current.entries.map(h => (h.id === saved.id ? saved : h)) } : current))

  const setVisibility = async (hold: Hold, own: OwnLevel, bots: string[] = []) => {
    setBusy(hold.id)
    setError(null)
    try {
      const saved = await setHoldVisibility(http, bot, hold.id, own, bots)
      generation.current++
      replace(saved)
      setPicking(null)
    } catch {
      setError(t('Couldn’t change who can find it. Try again.'))
    } finally {
      setBusy(null)
    }
  }

  const remove = async (hold: Hold) => {
    const sure = await ask(
      `${t('Remove from the directory?')}\n\n${t('Your other agents stop finding “{title}”. {agent} keeps whatever it is; it can register it again.', { title: hold.title, agent: botName })}`,
      { confirm: t('Remove'), destructive: true, signal: leaving.current?.signal }
    )
    if (!sure || leaving.current?.signal.aborted) return
    setBusy(hold.id)
    setError(null)
    try {
      await removeHold(http, bot, hold.id)
      generation.current++
      setHolds(current => (current ? { ...current, entries: current.entries.filter(h => h.id !== hold.id) } : current))
    } catch {
      setError(t('Couldn’t remove it. Try again.'))
    } finally {
      setBusy(null)
    }
  }

  if (missing) return null
  const others = (holds?.bots ?? []).filter(b => b.profile !== bot)

  return (
    <section className="pset-section bot-holds">
      <h2>{t('Holds')}</h2>
      <p className="meta">
        {t('What {agent} told the agent directory it has, keeps or can get, so your other agents know to ask it. Only titles, short descriptions and where things are, never their contents.', {
          agent: botName
        })}
      </p>
      {error ? <p className="error-text">{error}</p> : null}
      {!holds ? (
        error ? (
          <button className="secondary" onClick={() => void load()}>
            {t('Try Again')}
          </button>
        ) : (
          <p className="meta">{t('Loading…')}</p>
        )
      ) : holds.entries.length === 0 ? (
        <p className="meta">{t('Nothing registered yet. {agent} adds what it holds when another agent may need it.', { agent: botName })}</p>
      ) : (
        <>
          <ul className="bot-holds-list">
            {holds.entries.map(hold => (
              <li key={hold.id} className="bot-hold">
                <div className="bot-hold-head">
                  <strong>{hold.title}</strong>
                  <button className="secondary" disabled={busy === hold.id} onClick={() => void remove(hold)}>
                    {t('Remove')}
                  </button>
                </div>
                <span className="meta">
                  {relationTitle(hold.relation)} · {categoryTitle(hold.category)}
                </span>
                {hold.summary ? <p>{hold.summary}</p> : null}
                <span className={`meta bot-hold-standing ${hold.standing.kind === 'confirmed' ? 'ok' : 'warn'}`}>
                  {hold.standing.kind === 'confirmed'
                    ? t('Confirmed {when}', { when: when(hold.standing.at) })
                    : hold.standing.kind === 'needsConfirmation'
                      ? t('Needs confirmation, last confirmed {when}', { when: when(hold.standing.since) })
                      : hold.standing.kind === 'noLongerHeld'
                        ? t('{agent} said it no longer has this', { agent: botName })
                        : hold.standing.to
                          ? t('{agent} said it moved to {place}', { agent: botName, place: hold.standing.to })
                          : t('{agent} said it moved', { agent: botName })}
                </span>
                {hold.fileCheck ? (
                  <span className={`meta${hold.fileCheck.present ? '' : ' agent-hold-standing warn'}`}>
                    {hold.fileCheck.present ? t('File there {when}', { when: when(hold.fileCheck.at) }) : t('File missing {when}', { when: when(hold.fileCheck.at) })}
                  </span>
                ) : null}
                <div className="pset-row">
                  <span>{t('Found by')}</span>
                  <Select
                    className="language-select"
                    value={hold.own}
                    disabled={busy === hold.id}
                    onChange={value => {
                      if (value === 'selected') {
                        setPicking(hold.id)
                        setPicked(hold.level === 'selected' ? hold.levelBots.filter(p => p !== bot) : [])
                      } else void setVisibility(hold, value as OwnLevel)
                    }}
                  >
                    <option value="category">{t('As its category')}</option>
                    <option value="private">{levelTitle('private')}</option>
                    <option value="selected">{levelTitle('selected')}</option>
                    <option value="my_bots">{levelTitle('my_bots')}</option>
                  </Select>
                </div>
                <span className="meta">
                  {hold.level === 'selected' && hold.levelBots.length ? botNames(hold.levelBots, holds.bots) : levelTitle(hold.level)}
                </span>
                {hold.own === 'selected' && picking !== hold.id ? (
                  // The menu doesn't answer a pick of what it already shows, so the list opens from here.
                  <button
                    className="secondary"
                    aria-label={`${t('Change')}: ${hold.title}`}
                    disabled={busy === hold.id}
                    onClick={() => {
                      setPicking(hold.id)
                      setPicked(hold.levelBots.filter(p => p !== bot))
                    }}
                  >
                    {t('Change')}
                  </button>
                ) : null}
                {picking === hold.id ? (
                  <div className="bot-hold-pick">
                    {others.map(other => (
                      <label key={other.profile} className="bot-hold-check">
                        <input
                          type="checkbox"
                          checked={picked.includes(other.profile)}
                          onChange={e => setPicked(all => (e.target.checked ? [...all, other.profile] : all.filter(p => p !== other.profile)))}
                        />
                        {other.name}
                      </label>
                    ))}
                    <p className="meta">{t('These agents can find it in the directory. Finding it doesn’t give them what it is: they still have to ask.')}</p>
                    <div className="bot-hold-head">
                      <button className="secondary" onClick={() => setPicking(null)}>
                        {t('Cancel')}
                      </button>
                      <button className="primary" disabled={!picked.length || busy === hold.id} onClick={() => void setVisibility(hold, 'selected', picked)}>
                        {t('Save')}
                      </button>
                    </div>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
          <p className="meta">{t('{count} of {limit}', { count: String(holds.entries.length), limit: String(holds.limit) })}</p>
        </>
      )}
    </section>
  )
}
