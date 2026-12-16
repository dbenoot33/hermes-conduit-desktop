/**
 * Studio's Home: the production last worked on, large, with what is happening
 * in it now and the way back to the Stage; the ways to start one; and every
 * production the person opened, each with a still from its film.
 */
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import type { ProductionCard } from '@shared/studio'
import { t } from '@shared/i18n'
import { host } from './api'
import { Ic } from './icons'
import { agoOf, mmss } from './layout'

/** Posters by production, kept while their file stays the same. */
const posters = new Map<string, { m: number; url: string | null }>()

function usePoster(id: string, m: number | null | undefined): string | null {
  const had = posters.get(id)
  const [url, setUrl] = useState<string | null>(had && had.m === m ? had.url : null)
  useEffect(() => {
    if (m == null) return setUrl(null)
    const kept = posters.get(id)
    if (kept && kept.m === m) return setUrl(kept.url)
    let on = true
    void host()
      .poster(id)
      .then(u => {
        posters.set(id, { m, url: u })
        if (on) setUrl(u)
      })
    return () => {
      on = false
    }
  }, [id, m])
  return url
}

const ago = (ms: number): string => {
  const [n, unit] = agoOf(ms, Date.now())
  return unit === 'now' ? t('edited just now') : unit === 'min' ? t('edited {n} min ago', { n }) : unit === 'h' ? t('edited {n} h ago', { n }) : n === 1 ? t('edited yesterday') : t('edited {n} days ago', { n })
}

function Poster({ p, className }: { p: ProductionCard; className: string }) {
  const url = usePoster(p.id, p.glance?.poster)
  const title = p.glance?.title ?? p.title
  return (
    <div className={className} aria-hidden="true">
      {url ? <img src={url} alt="" draggable={false} /> : <span className="h-letter">{Array.from(title.trim())[0]?.toUpperCase() ?? '·'}</span>}
    </div>
  )
}

/** "80 shots · 4:04", or that nothing is cut yet. */
const sizeOf = (p: ProductionCard): string =>
  p.glance?.shots ? [t('{n} shots', { n: p.glance.shots }), p.glance.seconds ? mmss(p.glance.seconds) : ''].filter(Boolean).join(' · ') : t('Nothing cut yet')

const HOME_REFRESH_MS = 400

export function Home({ onOpen, onAgents, tip }: { onOpen: (id: string) => void; onAgents: () => void; tip: ReactNode }) {
  const [list, setList] = useState<ProductionCard[] | null>(null)
  const load = useCallback(() => void host().list().then(setList), [])
  useEffect(() => {
    load()
    // a render's progress changes a film many times a second: Home asks again at most every HOME_REFRESH_MS, and not
    // at all while the window is hidden, until it shows again
    let timer: ReturnType<typeof setTimeout> | null = null
    let missed = false
    const soon = () => {
      if (document.hidden) {
        missed = true
        return
      }
      timer ??= setTimeout(() => {
        timer = null
        // hidden since the change: asked once it shows again
        if (document.hidden) missed = true
        else load()
      }, HOME_REFRESH_MS)
    }
    const shown = () => {
      if (!document.hidden && missed) {
        missed = false
        load()
      }
    }
    document.addEventListener('visibilitychange', shown)
    const off = host().onChanged(soon)
    return () => {
      off()
      document.removeEventListener('visibilitychange', shown)
      if (timer) clearTimeout(timer)
    }
  }, [load])
  const open = (id: string) => void host().open(id).then(got => got && onOpen(got))
  const openFolder = () => void host().openFolder().then(id => id && onOpen(id))
  // the production last opened that has a film leads; one with nothing cut yet only when none has. A film on the
  // Hermes host stays in its own section, where it says so
  const hero = list?.find(p => !p.missing && !p.home && p.glance?.shots) ?? list?.find(p => !p.missing && !p.home && p.glance)
  const rest = (list ?? []).filter(p => p !== hero && !p.home)
  // the films whose home is the Hermes host, where a bot made them: opened the same way, never forgotten from here
  const hosted = (list ?? []).filter(p => p !== hero && !!p.home)

  return (
    <div className="home">
      <header>
        <div className="h-name">
          <b>{t('Studio')}</b>
          <span className="dim">{list ? t('{n} productions', { n: list.length }) : ''}</span>
        </div>
        <span className="grow" />
        <button className="ghost" onClick={onAgents}>
          {t('Bring in an agent')}
        </button>
        <button className="on" onClick={openFolder}>
          <Ic n="plus" s={14} /> {t('Open folder…')}
        </button>
      </header>
      <main>
        {tip}
        <section className={'h-top' + (hero ? '' : ' alone')}>
          {hero ? <Hero p={hero} onOpen={() => open(hero.id)} /> : null}
          <div className="h-start">
            <h2>{t('What are we making?')}</h2>
            <p className="dim">{t('A production is a folder: the footage or the scene project your agents build the video in. You watch what they make on the Stage as they make it, and tell them what you want on exact frames.')}</p>
            <button className="h-way" onClick={openFolder}>
              <span className="h-ic">
                <Ic n="folder" />
              </span>
              <span>
                <b>{t('Start from footage')}</b>
                <span className="dim">{t('Open a folder of clips or a scene project. Studio reads what is there, and the agent you bring in works from it.')}</span>
              </span>
            </button>
            <button className="h-way" onClick={onAgents}>
              <span className="h-ic">
                <Ic n="people" />
              </span>
              <span>
                <b>{t('Start from a chat')}</b>
                <span className="dim">{t('Connect Claude, Codex or a Hermes agent. It opens the production here, and you direct it from the Stage.')}</span>
              </span>
            </button>
          </div>
        </section>
        {list && !list.length ? <div className="dim empty">{t('No productions yet. Open the folder your agent builds the video in.')}</div> : null}
        {rest.length ? (
          <section className="h-list">
            <div className="h-head">
              <span>{t('Your productions')}</span>
              <span className="dim">{t('On this computer')}</span>
            </div>
            <div className="h-grid">
              {rest.map(p => (
                <div
                  key={p.id}
                  className={'h-card' + (p.missing ? ' missing' : '')}
                  role="button"
                  tabIndex={p.missing ? -1 : 0}
                  aria-disabled={p.missing}
                  title={p.folder}
                  onClick={() => !p.missing && open(p.id)}
                  onKeyDown={e => e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ') && !p.missing && (e.preventDefault(), open(p.id))}
                >
                  <Poster p={p} className="h-pic" />
                  <div className="h-words">
                    <b>{p.glance?.title ?? p.title}</b>
                    <Tag p={p} />
                  </div>
                  <div className="dim h-meta">{p.missing ? t('folder not found') : [sizeOf(p), p.glance ? ago(p.glance.edited) : ''].filter(Boolean).join(' · ')}</div>
                  <button
                    className="x h-forget"
                    title={t('Remove from this list (the folder stays)')}
                    aria-label={t('Remove from this list (the folder stays)')}
                    onClick={e => {
                      e.stopPropagation()
                      posters.delete(p.id)
                      // again once it's gone: a poster still on its way would put it back
                      void host()
                        .forget(p.id)
                        .then(() => (posters.delete(p.id), load()))
                    }}
                  >
                    <Ic n="x" s={14} />
                  </button>
                </div>
              ))}
            </div>
          </section>
        ) : null}
        {hosted.length ? (
          <section className="h-list">
            <div className="h-head">
              <span>{t('Your productions')}</span>
              <span className="dim">{t('On your Hermes host')}</span>
            </div>
            <div className="h-grid">
              {hosted.map(p => (
                <div
                  key={p.id}
                  className="h-card"
                  role="button"
                  tabIndex={0}
                  onClick={() => open(p.id)}
                  onKeyDown={e => e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), open(p.id))}
                >
                  <Poster p={p} className="h-pic" />
                  <div className="h-words">
                    <b>{p.glance?.title ?? p.title}</b>
                    <Tag p={p} />
                  </div>
                  <div className="dim h-meta">{[sizeOf(p), p.glance ? ago(p.glance.edited) : ''].filter(Boolean).join(' · ')}</div>
                </div>
              ))}
            </div>
          </section>
        ) : null}
      </main>
    </div>
  )
}

/** One word on where a production stands: an agent in it now, every shot approved, or its passes. */
function Tag({ p }: { p: ProductionCard }) {
  const g = p.glance
  if (p.working?.length) return <span className="h-tag aura">{t('Agent working')}</span>
  if (g?.shots && g.approved === g.shots) return <span className="h-tag done">{t('All approved')}</span>
  if (g?.passes) return <span className="h-tag">{t('{n} passes', { n: g.passes })}</span>
  return null
}

function Hero({ p, onOpen }: { p: ProductionCard; onOpen: () => void }) {
  const g = p.glance!
  const who = p.working ?? []
  return (
    <div className="h-hero">
      <Poster p={p} className="h-hero-pic" />
      <div className="h-hero-words">
        <div className="h-chips">
          {who.map(a => (
            <span key={a.id} className="h-chip aura" title={a.doing}>
              <i />
              {a.doing ? t('{name}: {doing}', { name: a.name, doing: a.doing }) : t('{name} is working', { name: a.name })}
            </span>
          ))}
          {p.rendering ? (
            <span className="h-chip aura">
              <i />
              {t('Rendering {pct}%', { pct: Math.round(p.rendering.progress * 100) })}
            </span>
          ) : null}
          {g.drafts ? <span className="h-chip gold">{t('{n} changes waiting to send', { n: g.drafts })}</span> : null}
        </div>
        <h1>{g.title}</h1>
        <div className="h-go">
          <button className="h-continue" onClick={onOpen}>
            <Ic n="play" s={14} /> {g.shots ? t('Continue on the Stage') : t('Open')}
          </button>
          <span className="h-meta">{[g.shots ? t('{a} of {n} shots approved', { a: g.approved, n: g.shots }) : t('Nothing cut yet'), g.seconds ? mmss(g.seconds) : '', ago(g.edited)].filter(Boolean).join(' · ')}</span>
        </div>
      </div>
    </div>
  )
}
