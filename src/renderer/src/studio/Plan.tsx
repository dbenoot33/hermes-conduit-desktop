/**
 * The Plan: the film written down, beside its shot list. Pages (Start here, Script, Characters and look, Decisions,
 * and any the person or an agent adds) are Markdown files in the production's Plan folder; Start here is what every
 * agent that joins reads first, with where the film stands kept on top by Studio. Each page reads as a page, edits as
 * Markdown, and keeps its earlier versions, any of which can come back. Beside them, the shot list (the Board, shot by
 * shot, Shots.tsx) and the prompts waiting on the person.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { PlanPage, StudioView } from '@shared/studio'
import { PAGE_STARTERS, START_HERE } from '@shared/studio'
import { formatDate, t } from '@shared/i18n'
import { host } from './api'
import { ForYou, ShotDetail, ShotList, shotRows } from './Shots'

/** What each starter page is for, shown while it isn't written yet (page names stay as their files are named). */
const starterWords = (name: string): string | undefined =>
  ({
    [START_HERE]: t('What the film is, where it stands, what’s next and the rules anyone working on it must keep. Every agent that joins reads it first.'),
    Script: t('Dialogue, narration, lyrics with their times and on-screen text, each under the shot it belongs to.'),
    'Characters and look': t('Who is in the film and how they look, the palette, the style and the references to follow.'),
    Decisions: t('What was chosen, what was turned down and why, so nobody undoes a decision without knowing it was made.')
  })[name]

/** Why a page name won't do as a file name, as main refuses it (pages.ts). */
export function pageNameProblem(name: string): string | null {
  if (!name) return t('Name the page')
  if (name.length > 60) return t('A page name is at most 60 characters')
  if (/[<>:"/\\|?*\u0000-\u001f]/.test(name) || /^\.|\.$/.test(name)) return t('A page name can’t hold < > : " / \\ | ? * or start or end with a dot or a space')
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(name)) return t('That name can’t be a file name on Windows')
  return null
}

// pages are written by agents: their links and pictures never load or navigate the Studio window
const md: Components = {
  a: ({ children }) => <span className="pg-link">{children}</span>,
  img: ({ alt }) => (alt ? <span className="pg-img">[{alt}]</span> : null)
}

export const whoWord = (by?: string) => (!by ? '' : by === 'you' ? t('You') : by === 'edited in the folder' ? t('Edited in the folder') : by)
const when = (at: number) => formatDate(at, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

type Place = { page: string } | 'shots' | { shot: string } | 'generate'

export function Plan({ v, to, focus, onFocused, onScene }: { v: StudioView; to?: string; focus?: { seq: number; beat: string } | null; onFocused?: () => void; onScene: (scene: string) => void }) {
  const has = (name: string) => v.pages.some(p => p.name.toLowerCase() === name.toLowerCase())
  const [place, setPlace] = useState<Place>(() => (has(START_HERE) || !v.board.length ? { page: START_HERE } : 'shots'))
  const [naming, setNaming] = useState<string | null>(null)
  // a note on a beat, followed from elsewhere, opens that shot (the shot list, if it's gone), once: the next visit to
  // the Plan opens where it always does
  useEffect(() => {
    if (!focus) return
    setPlace(v.board.some(b => b.id === focus.beat) ? { shot: focus.beat } : 'shots')
    onFocused?.()
  }, [focus]) // eslint-disable-line react-hooks/exhaustive-deps
  const others = v.pages.filter(p => !PAGE_STARTERS.some(s => s.toLowerCase() === p.name.toLowerCase()))
  const onPage = (name: string) => typeof place === 'object' && 'page' in place && place.page.toLowerCase() === name.toLowerCase()
  // as many as the shot list has rows (a film's shots before the first beat are a row of their own)
  const shots = useMemo(() => shotRows(v).length, [v])
  const waiting = v.needs.filter(n => !n.filled && !n.dropped).length
  const inShots = place === 'shots' || (typeof place === 'object' && 'shot' in place)
  const newProblem = naming !== null ? pageNameProblem(naming.trim()) : null
  const startNew = () => {
    const name = (naming ?? '').trim()
    if (pageNameProblem(name)) return
    setNaming(null)
    setPlace({ page: name })
  }

  return (
    <section className="plan">
      <div className="pl-wrap">
      <nav className="pl-nav" aria-label={t('The Plan')}>
        <span className="pl-cap">{t('Pages')}</span>
        {PAGE_STARTERS.map(name => (
          <button key={name} className={'pl-item' + (onPage(name) ? ' on' : '') + (has(name) ? '' : ' unwritten')} aria-current={onPage(name) ? 'page' : undefined} onClick={() => setPlace({ page: name })}>
            <span className="grow">{name}</span>
            {name === START_HERE ? <span className="pl-hint">{t('every agent reads')}</span> : !has(name) ? <span className="pl-hint">{t('not written')}</span> : null}
          </button>
        ))}
        {others.map(p => (
          <button key={p.name} className={'pl-item' + (onPage(p.name) ? ' on' : '')} aria-current={onPage(p.name) ? 'page' : undefined} onClick={() => setPlace({ page: p.name })}>
            <span className="grow">{p.name}</span>
          </button>
        ))}
        {naming === null ? (
          <button className="pl-item add" onClick={() => setNaming('')}>
            {t('+ New page')}
          </button>
        ) : (
          <div className="pl-new">
            <input
              autoFocus
              value={naming}
              placeholder={t('Page name, e.g. Song timing')}
              aria-invalid={!!naming.trim() && !!newProblem}
              onChange={e => setNaming(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter') startNew()
                if (e.key === 'Escape') setNaming(null)
              }}
              onBlur={() => !naming.trim() && setNaming(null)}
            />
            {naming.trim() && newProblem ? <span className="pl-error">{newProblem}</span> : null}
          </div>
        )}
        <span className="pl-cap">{t('Shots')}</span>
        <button className={'pl-item' + (inShots ? ' on' : '')} aria-current={inShots ? 'page' : undefined} onClick={() => setPlace('shots')}>
          <span className="grow">{t('Shot list')}</span>
          <span className="pl-count">{shots}</span>
        </button>
        <button className={'pl-item' + (place === 'generate' ? ' on' : '')} aria-current={place === 'generate' ? 'page' : undefined} onClick={() => setPlace('generate')}>
          <span className="grow">{t('For you to generate')}</span>
          {waiting ? <span className="pl-count due">{waiting}</span> : null}
        </button>
        <span className="grow" />
        {v.home ? null : (
          <button className="pl-item folder" title={v.folder} onClick={() => void host().act(v.id, { op: 'page-folder' })}>
            {t('Open the Plan folder')}
          </button>
        )}
      </nav>
      {place === 'shots' ? (
        <ShotList v={v} onOpen={shot => setPlace({ shot })} />
      ) : place === 'generate' ? (
        <ForYou v={v} onShot={shot => setPlace({ shot })} />
      ) : 'shot' in place ? (
        <ShotDetail key={place.shot} v={v} shot={place.shot} to={to} onBack={() => setPlace('shots')} onShot={shot => setPlace({ shot })} onScene={onScene} />
      ) : (
        <PageView key={place.page.toLowerCase()} v={v} name={place.page} to={to} />
      )}
      </div>
    </section>
  )
}

function PageView({ v, name, to }: { v: StudioView; name: string; to?: string }) {
  const page: PlanPage | undefined = v.pages.find(p => p.name.toLowerCase() === name.toLowerCase())
  const start = name.toLowerCase() === START_HERE.toLowerCase()
  const shown = page?.name ?? name
  // editing: the words being written, and the page's text when editing began (a page changed since is refused)
  const [draft, setDraft] = useState<{ text: string; base: string } | null>(null)
  const pending = useRef<typeof draft>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [said, setSaid] = useState('')
  const [old, setOld] = useState<{ at: number; by: string; text: string } | null>(null)
  const [versions, setVersions] = useState(false)
  const box = useRef<HTMLTextAreaElement>(null)
  const agent = v.agents.find(a => a.id === to && a.state !== 'gone')

  useEffect(() => {
    if (draft) box.current?.focus()
  }, [draft !== null]) // eslint-disable-line react-hooks/exhaustive-deps

  const edit = () => {
    setError('')
    setOld(null)
    setDraft({ text: page?.text ?? `# ${shown}\n\n`, base: page?.text ?? '' })
  }
  const cancel = () => {
    pending.current = null
    setSaving(false)
    setDraft(null)
    setError('')
  }
  const save = async () => {
    if (!draft || pending.current) return
    pending.current = draft
    setSaving(true)
    let failure: string | undefined
    try {
      const result = await host().act(v.id, { op: 'page-save', name: shown, text: draft.text, base: draft.base })
      failure = result.error
    } catch (reason) {
      failure = reason instanceof Error && reason.message ? reason.message : t('Couldn’t save that change. Try again.')
    }
    // Cancel can start a new edit of this same page before the reply arrives.
    if (pending.current !== draft) return
    pending.current = null
    setSaving(false)
    if (failure) return setError(failure.includes('changed while you were editing') ? t('Someone changed this page while you were editing. Your words are still here: copy them, press Cancel to see the page as it is now, then edit again.') : failure)
    // Typing stays enabled. Only the sent text was saved, so keep any later edits.
    setDraft(current => current && current.text !== draft.text ? { ...current, base: draft.text } : null)
    setError('')
  }
  const ask = async () => {
    if (!agent) return
    const words = starterWords(shown)
    const text = page ? t('Please bring the {page} page of the Plan up to date.', { page: shown }) : `${t('Please write the {page} page of the Plan.', { page: shown })}${words ? ` ${words}` : ''}`
    const r = await host().act(v.id, { op: 'change', where: 'film', kind: 'change', text, now: true, to: agent.id })
    if (r.error) return setError(r.error)
    setSaid(t('Asked {name}', { name: agent.name }))
  }
  const look = async (at: number, by: string) => {
    const r = await host().act(v.id, { op: 'page-version', name: shown, at })
    if (typeof r.ok === 'string') setOld({ at, by, text: r.ok })
    else setError(t('That version is no longer kept.'))
  }
  const bringBack = async () => {
    if (!old) return
    const r = await host().act(v.id, { op: 'page-restore', name: shown, at: old.at })
    if (r.error) return setError(r.error)
    setOld(null)
  }
  const facts = useMemo(() => (start ? v.facts : []), [start, v.facts])

  return (
    <div className="page-view studio-view">
      <div className="pg-head">
        <h1>{shown}</h1>
        {page ? <span className="dim">{`${whoWord(page.by) || t('Edited in the folder')} · ${when(page.edited)}`}</span> : <span className="dim">{t('Not written yet')}</span>}
        <span className="grow" />
        {draft ? (
          <>
            <button onClick={cancel}>{t('Cancel')}</button>
            <button className="on" disabled={saving} onClick={() => void save()}>
              {t('Save')}
            </button>
          </>
        ) : (
          <>
            {agent ? <button onClick={() => void ask()}>{page ? t('Ask {name} to update it', { name: agent.name }) : t('Ask {name} to write it', { name: agent.name })}</button> : null}
            {page?.versions.length && !v.home ? (
              <button aria-pressed={versions} onClick={() => setVersions(!versions)}>
                {t('Versions')}
              </button>
            ) : null}
            <button className="on" onClick={edit}>
              {page ? t('Edit') : t('Start writing')}
            </button>
          </>
        )}
      </div>
      {error ? (
        <div className="pg-error" role="alert">
          {error}
        </div>
      ) : said ? (
        <div className="pg-said" role="status">
          {said}
        </div>
      ) : null}
      <div className="pg-body">
        <article className="pg-page">
          {facts.length && !old ? (
            <div className="pg-facts">
              <div className="pg-facts-head">
                <b>{t('Where it stands')}</b>
                <span className="pg-tag">{t('filled in by Studio')}</span>
              </div>
              <ul>
                {facts.map(f => (
                  <li key={f}>{f}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {old ? (
            <div className="pg-old">
              <span className="grow">{t('The version {who} wrote on {when}', { who: whoWord(old.by), when: when(old.at) })}</span>
              <button onClick={() => setOld(null)}>{t('Back to now')}</button>
              <button className="on" onClick={() => void bringBack()}>
                {t('Bring this version back')}
              </button>
            </div>
          ) : null}
          {draft ? (
            <textarea
              ref={box}
              className="pg-edit"
              value={draft.text}
              spellCheck
              aria-label={t('{page} in Markdown', { page: shown })}
              onChange={e => setDraft({ ...draft, text: e.target.value })}
              onKeyDown={e => {
                if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') (e.preventDefault(), void save())
                if (e.key === 'Escape' && draft.text === (page?.text ?? `# ${shown}\n\n`)) cancel()
              }}
            />
          ) : old || page?.text.trim() ? (
            <div className="pg-text">
              <ReactMarkdown remarkPlugins={[remarkGfm]} components={md} skipHtml>
                {old ? old.text : (page?.text ?? '')}
              </ReactMarkdown>
            </div>
          ) : (
            <div className="pg-empty">
              <p>{starterWords(shown) ?? t('A page of the Plan. Write it here, or ask an agent to.')}</p>
              <p className="dim">{t('It is a Markdown file in the Plan folder, so you can also open it in any editor.')}</p>
            </div>
          )}
        </article>
        {versions && page && !draft ? (
          <aside className="pg-versions" aria-label={t('Versions')}>
            <b>{t('Versions')}</b>
            {page.versions.map((x, i) => (
              <button key={x.at} className={old?.at === x.at || (!old && i === 0) ? 'on' : ''} onClick={() => (i === 0 ? setOld(null) : void look(x.at, x.by))}>
                <span>{i === 0 ? t('Now') : when(x.at)}</span>
                <span className="dim">{whoWord(x.by)}</span>
              </button>
            ))}
          </aside>
        ) : null}
      </div>
    </div>
  )
}
