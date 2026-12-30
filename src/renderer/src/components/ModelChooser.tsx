import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { t } from '@shared/i18n'
import { groupModels, listedProviderRow, offeredLevels, reasoningLabel, reasoningWord, shownLevels, typedModelId, typedModelProviders, type ModelProviderRow } from '../state/models'
import { ModelCard, PickRow, ProviderHeader, QuickPickTiles, ReasoningSteps, TypedIdRow } from './ModelSheet'
import { isPinned, pinnedRows, recentRows, type ModelPick } from '../state/modelQuickPicks'
import { chooserLines, chooserListed, chooserPick, chooserValue, providerStartsOpen } from '../state/modelChooser'
import { useModelQuickPicks, useModelVisibility } from './ModelOptions'
import { modelHidden, visibleProviders } from '../state/modelVisibility'
import { EditModelsButton, ModelVisibilityEditor } from './ModelVisibilityEditor'
import { Icon } from './icons'
import { inSelectMenu } from './Select'

interface Props {
  /** "provider\nmodel", or '' for the setting's default. */
  value: string
  onChange: (value: string) => void
  providers: ModelProviderRow[] | null
  /** The setting's own default, first in the list ("Same as chats", "Profile default"); null when the setting has none. */
  defaultLabel: string | null
  /** The row's name when nothing is picked and there's no default to name. */
  emptyLabel?: string
  label: string
  disabled?: boolean
  className?: string
  /** The setting's reasoning, set in the page's top card with its own levels and inherit choice. */
  reasoning?: ChooserReasoning
  /** Models that suit this setting, over the rest, under their own names. */
  recommended?: ChooserSuggestion[]
  /** Open from the start, telling this so: something else led here to pick. */
  onStartsOpen?: () => void
}

export interface ChooserSuggestion {
  title: string
  picks: ModelPick[]
}

export interface ChooserReasoning {
  value: string
  levels: readonly string[]
  /** What no level is called ("Same as chats"); left out where the setting always has one (the chat model, a bot's). */
  inheritLabel?: string
  /** The level isn't read yet. */
  disabled?: boolean
  onChange: (value: string) => void
}

/**
 * A model setting's row, naming its model and provider, which opens the
 * Model page: the pick on top, the setting's default first, then search,
 * Pinned and recent and every provider, closed (the phone's ModelChooserPage,
 * Eric 2026-11-08: no drop-down menus). The setting keeps its own saves;
 * this only hands back a pick.
 *
 * Models hidden with Edit (the page has its own) leave its lists, as in the
 * Model panel; the pick stays on top marked Hidden, and search finds hidden
 * models marked Hidden, so a setting can still be put on one.
 */
export function ModelChooser({ value, onChange, providers, defaultLabel, emptyLabel, label, disabled, className, reasoning, recommended, onStartsOpen }: Props) {
  const [open, setOpen] = useState(!!onStartsOpen)
  const { visibility } = useModelVisibility()
  useEffect(() => onStartsOpen?.(), [])
  const lines = chooserLines(value, providers, defaultLabel ?? emptyLabel ?? t('Not set'), visibility)
  // The tooltip keeps the model's id, whatever name the row shows.
  const id = chooserPick(value).model
  const detail = [lines.detail, reasoningLabel(reasoning?.value)].filter(Boolean).join(' · ')
  return (
    <>
      <button
        type="button"
        className={`model-chooser-row${className ? ` ${className}` : ''}`}
        aria-label={label}
        aria-haspopup="dialog"
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        <span className="model-chooser-title" title={id || lines.title}>
          {lines.title}
        </span>
        {detail ? (
          <span className="meta model-chooser-detail" title={detail}>
            {detail}
          </span>
        ) : null}
        <Icon name="chevron" />
      </button>
      {open ? (
        <ModelChooserPage
          value={value}
          providers={providers}
          defaultLabel={defaultLabel}
          emptyLabel={emptyLabel}
          label={label}
          reasoning={reasoning}
          recommended={recommended}
          onClose={() => setOpen(false)}
          onPick={next => {
            // A save still running takes no second pick: two writes could land out of order.
            if (disabled) return
            // The page closes on a pick unless it has reasoning to set, as on the phone.
            if (!reasoning) setOpen(false)
            if (next !== value) onChange(next)
          }}
        />
      ) : null}
    </>
  )
}

function ModelChooserPage({
  value,
  providers,
  defaultLabel,
  emptyLabel,
  label,
  reasoning,
  recommended,
  onClose,
  onPick
}: {
  value: string
  providers: ModelProviderRow[] | null
  defaultLabel: string | null
  emptyLabel?: string
  label: string
  reasoning?: ChooserReasoning
  recommended?: ChooserSuggestion[]
  onClose: () => void
  onPick: (value: string) => void
}) {
  const [query, setQuery] = useState('')
  const [toggled, setToggled] = useState<Record<string, boolean>>({})
  const [editing, setEditing] = useState(false)
  const search = useRef<HTMLInputElement>(null)
  useEffect(() => {
    search.current?.focus()
  }, [editing])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || inSelectMenu(e)) return
      e.preventDefault()
      e.stopPropagation()
      // Esc leaves Edit first.
      if (editing) setEditing(false)
      else onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose, editing])

  const { visibility } = useModelVisibility()
  const shownProviders = useMemo(() => (providers ? visibleProviders(visibility, providers) : []), [providers, visibility])
  const listed = useMemo(() => groupModels(providers ?? [], ''), [providers])
  const all = useMemo(() => groupModels(shownProviders, ''), [shownProviders])
  const quick = useModelQuickPicks()
  const searching = !!query.trim()
  const current = value ? chooserPick(value) : null
  // Every match names its provider, as on the phone; ↑ ↓ move a highlight and Return picks it.
  const matches = useMemo(
    () => (searching ? groupModels(providers ?? [], query).flatMap(group => group.models.map(model => ({ model, provider: group.slug }))) : []),
    [providers, query, searching]
  )
  const [highlight, setHighlight] = useState(0)
  const highlighted = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    setHighlight(0)
  }, [query])
  useEffect(() => {
    highlighted.current?.scrollIntoView({ block: 'nearest' })
  }, [highlight])
  const pinned = searching ? [] : pinnedRows(quick.picks, shownProviders)
  const suggested = searching ? [] : (recommended ?? []).filter(group => group.picks.length)
  const recent = searching ? [] : recentRows(quick.picks, shownProviders, current)
  const typedId = typedModelId(query)
  const typedProviders = typedId && providers ? typedModelProviders(providers, typedId, current?.provider) : []
  const lines = chooserLines(value, providers, defaultLabel ?? emptyLabel ?? t('Not set'), visibility)

  function row(model: string, provider: string, withProvider: boolean, index?: number, tile?: boolean) {
    const v = chooserValue(provider, model)
    const lit = index !== undefined && index === highlight
    return (
      <PickRow
        key={v}
        model={model}
        provider={provider}
        providers={providers}
        visibility={visibility}
        withProvider={withProvider}
        on={v === value}
        highlighted={lit}
        pinned={isPinned(quick.picks, { model, provider })}
        hidden={modelHidden(visibility, provider, model)}
        onPick={() => onPick(v)}
        onPin={() => quick.toggle({ model, provider })}
        rowRef={lit ? node => (highlighted.current = node) : undefined}
        tile={tile}
      />
    )
  }

  // On the body, so a settings sheet's transform or overflow never clips it; its clicks stay its own.
  return createPortal(
    <div
      className="shortcuts-backdrop"
      onClick={e => e.stopPropagation()}
      onMouseDown={e => {
        e.stopPropagation()
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="model-picker model-sheet model-chooser" role="dialog" aria-modal="true" aria-label={label}>
        {editing ? (
          <ModelVisibilityEditor providers={providers} openProvider={current?.provider} onDone={() => setEditing(false)} />
        ) : (
          <>
            <ModelCard
              title={label}
              model={current?.model || lines.title}
              provider={current?.model ? current.provider : null}
              providers={providers}
              visibility={visibility}
              note={value && !chooserListed(value, listed) ? t('Saved') : current?.model && modelHidden(visibility, current.provider, current.model) ? t('Hidden') : undefined}
              actions={
                <>
                  <EditModelsButton onClick={() => setEditing(true)} />
                  <button className="staged-remove" aria-label={t('Close')} onClick={onClose}>
                    <Icon name="close" />
                  </button>
                </>
              }
            >
              {reasoning ? <ReasoningChoice reasoning={reasoning} row={listedProviderRow(providers ?? [], current?.provider)} model={current?.model} /> : null}
            </ModelCard>
            <label className="model-search-field">
              <Icon name="search" />
              <input
                ref={search}
                type="search"
                placeholder={t('Search providers or models')}
                aria-label={t('Search providers or models')}
                value={query}
                onChange={e => setQuery(e.target.value)}
                onKeyDown={e => {
                  if (!matches.length) return
                  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                    e.preventDefault()
                    setHighlight(h => Math.min(matches.length - 1, Math.max(0, h + (e.key === 'ArrowDown' ? 1 : -1))))
                  } else if (e.key === 'Enter') {
                    // Return picks the highlighted match, as on the phone.
                    e.preventDefault()
                    const match = matches[Math.min(highlight, matches.length - 1)]
                    if (match) onPick(chooserValue(match.provider, match.model))
                  }
                }}
              />
            </label>
            <div className="model-list">
              {defaultLabel !== null && !searching ? (
                <section className="model-group-card">
                  <div className={`pick-row-wrap${!value ? ' on' : ''}`}>
                    <button className="pick-row" aria-pressed={!value} onClick={() => onPick('')}>
                      <span className="pick-row-text">
                        <span className="pick-row-name">{defaultLabel}</span>
                      </span>
                      {!value ? <Icon name="check" className="pick-row-check" /> : null}
                    </button>
                  </div>
                </section>
              ) : null}
              {searching ? (
                <>
                  {providers && !matches.length ? <div className="model-note">{t('Nothing matches “{query}”.', { query: query.trim() })}</div> : null}
                  {matches.length ? <section className="model-group-card">{matches.map((m, i) => row(m.model, m.provider, true, i))}</section> : null}
                  {typedId && typedProviders.length ? (
                    <TypedIdRow key={typedId} id={typedId}>{typedProviders.map(provider => row(typedId, provider.slug, true))}</TypedIdRow>
                  ) : null}
                </>
              ) : (
                <>
                  {suggested.length ? (
                    <section className="model-group-card model-suggested" aria-label={t('Recommended')}>
                      <h3>{t('Recommended')}</h3>
                      {suggested.map(group => (
                        <div key={group.title} role="group" aria-label={group.title}>
                          <p className="meta">{group.title}</p>
                          {group.picks.map(p => row(p.model, p.provider, true))}
                        </div>
                      ))}
                    </section>
                  ) : null}
                  {pinned.length || recent.length ? (
                    <QuickPickTiles>
                      {pinned.map(p => row(p.model, p.provider, true, undefined, true))}
                      {recent.map(p => row(p.model, p.provider, true, undefined, true))}
                    </QuickPickTiles>
                  ) : null}
                  {!!providers?.length && !all.length ? <div className="model-note">{t('All providers are hidden. Click Edit to restore one.')}</div> : null}
                  {all.map(group => {
                    const opened = toggled[group.slug] ?? providerStartsOpen(group.slug, value, '')
                    return (
                      <section key={group.slug} className="provider-section">
                        <ProviderHeader
                          provider={group.slug}
                          name={group.name}
                          row={providers?.find(p => p.slug === group.slug)}
                          count={group.models.length}
                          open={opened}
                          holdsPick={current?.provider === group.slug}
                          onToggle={() => setToggled(s => ({ ...s, [group.slug]: !opened }))}
                        />
                        {opened ? group.models.map(model => row(model, group.slug, false)) : null}
                      </section>
                    )
                  })}
                </>
              )}
            </div>
          </>
        )}
      </div>
    </div>,
    document.body
  )
}

/**
 * The setting's reasoning in the top card: the named steps at its own levels,
 * its inherit choice, where it has one, under them. A saved level the page
 * doesn't list stays, in its place among the levels (Off before Min, not
 * after Ultra), so the step's place line reads true; one Conduit doesn't know
 * goes last. Of those, only the ones the pick takes are steps; a saved level
 * it doesn't take is named above them. The setting's default choice keeps them
 * all: which model that runs on isn't the page's to know.
 */
function ReasoningChoice({ reasoning, row, model }: { reasoning: ChooserReasoning; row?: ModelProviderRow; model?: string }) {
  const value = reasoningWord(reasoning.value)
  const levels = offeredLevels(shownLevels(reasoning.levels, value), row, model)
  return (
    <>
      <ReasoningSteps levels={levels} value={value} disabled={reasoning.disabled} unsetTitle={value ? undefined : reasoning.inheritLabel} onPick={reasoning.onChange} />
      {reasoning.inheritLabel ? (
        <button
          className={`model-inherit${!reasoning.value ? ' on' : ''}`}
          aria-pressed={!reasoning.value}
          disabled={reasoning.disabled}
          onClick={() => reasoning.onChange('')}
        >
          <Icon name={!reasoning.value ? 'check' : 'chevron'} />
          {reasoning.inheritLabel}
        </button>
      ) : null}
    </>
  )
}

