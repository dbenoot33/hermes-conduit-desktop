import { useState, type ReactNode } from 'react'
import { t } from '@shared/i18n'
import { REASONING_LEVELS, modelName, reasoningLabel, reasoningShortTitle, reasoningTitle, steppedIndex, type ModelProviderRow } from '../state/models'
import { modelHidden, type ModelVisibility } from '../state/modelVisibility'
import { providerQuotaLine } from '../state/usage'
import { ProviderLogo } from './ProviderLogo'
import { Icon } from './icons'
import { Spinner } from './Spinner'

/**
 * The parts the Model panel and every setting's Model page share, after the
 * phone's Model sheet (Eric 2026-11-20, option A): the model in use as a card
 * with its provider's logo, the reasoning as a row of named steps, rows that name their
 * provider with its logo, and the providers closed, each with its logo,
 * count and quota.
 */

const providerRow = (providers: ModelProviderRow[] | null, slug: string) => providers?.find(p => p.slug === slug)
/** A model's name as its provider's row says it, or its id; the same whether the lists or the whole catalog are asked. */
export const shownModel = (providers: ModelProviderRow[] | null, slug: string, model: string, visibility: ModelVisibility) =>
  modelName(providerRow(providers, slug), model, other => modelHidden(visibility, slug, other))
export const providerName = (providers: ModelProviderRow[] | null, slug: string) => providerRow(providers, slug)?.name || slug

/**
 * The model in use (desktop issue 1158, layout A): a title bar with the
 * panel's buttons, then its provider's logo, its name and provider across the
 * card's whole width, so a long provider name has room; one that still
 * doesn't fit ends in an ellipsis and says itself whole in a tooltip.
 */
export function ModelCard({
  title,
  model,
  provider,
  providers,
  visibility,
  note,
  busy,
  actions,
  children
}: {
  /** The panel's name in the title bar (Model, or the setting's). */
  title: string
  model: string
  provider?: string | null
  providers: ModelProviderRow[] | null
  visibility: ModelVisibility
  /** A word after the provider (Saved, Hidden). */
  note?: string
  busy?: boolean
  actions?: ReactNode
  children?: ReactNode
}) {
  const name = provider ? providerName(providers, provider) : ''
  const shown = provider ? shownModel(providers, provider, model, visibility) : model
  const providerLine = [name, note].filter(Boolean).join(' · ')
  return (
    <div className="model-card">
      <div className="model-card-bar">
        <span className="model-card-title">{title}</span>
        {busy ? <Spinner className="model-card-busy" /> : null}
        {actions}
      </div>
      <div className="model-card-head">
        <span className="model-card-logo" aria-hidden="true">
          {provider ? <ProviderLogo slug={provider} title={name} size={22} /> : <Icon name="server" />}
        </span>
        <span className="model-card-text">
          <span className="model-card-name" title={model}>
            {shown}
          </span>
          {providerLine ? (
            <span className="model-card-provider" title={providerLine}>
              {providerLine}
            </span>
          ) : null}
        </span>
      </div>
      {children}
    </div>
  )
}

/**
 * The reasoning as a row of named steps, Off to the highest level the setting
 * offers, the level picked in the accent colour and named with its place above
 * the row (layout B of desktop issue 1158, Eric 2026-12-05). A click picks a
 * step; the arrow keys, Home and End move along the row.
 */
export function ReasoningSteps({
  levels,
  value,
  disabled,
  onPick,
  unsetTitle
}: {
  levels: readonly string[]
  value: string
  disabled?: boolean
  onPick: (level: string) => void
  /** What no level reads as (a setting that follows another's), shown in place of a level. */
  unsetTitle?: string
}) {
  const index = levels.indexOf(value)
  const title = index >= 0
    ? t('{level} · step {n} of {count}', { level: reasoningTitle(levels[index]!), n: index + 1, count: levels.length })
    : (unsetTitle ?? reasoningLabel(value))
  const step = (to: number) => {
    const next = Math.min(levels.length - 1, Math.max(0, to))
    if (next !== index) onPick(levels[next]!)
  }
  return (
    <div className="reasoning-steps">
      <div className="reasoning-steps-head">
        <span>{t('Reasoning')}</span>
        <b>{title}</b>
      </div>
      <div
        className={`reasoning-steps-row${disabled ? ' disabled' : ''}`}
        role="radiogroup"
        tabIndex={disabled ? -1 : 0}
        aria-label={t('Reasoning')}
        aria-disabled={disabled || undefined}
        onKeyDown={e => {
          if (disabled) return
          const down = steppedIndex(levels, value, -1)
          const up = steppedIndex(levels, value, 1)
          const moves: Record<string, number> = { ArrowLeft: down, ArrowDown: down, ArrowRight: up, ArrowUp: up, Home: 0, End: levels.length - 1 }
          if (!(e.key in moves)) return
          e.preventDefault()
          // From no level, a step up picks the first and End the last; the rest leave it unset.
          // One the model doesn't take steps to the nearest it does.
          if (index < 0 && !(REASONING_LEVELS as readonly string[]).includes(value)) {
            if (e.key === 'ArrowRight' || e.key === 'ArrowUp') step(0)
            else if (e.key === 'End') step(levels.length - 1)
            return
          }
          const to = moves[e.key]!
          // With none offered on that side it stays: a step up never lowers it.
          if (index < 0 && (to < 0 || to >= levels.length)) return
          step(to)
        }}
      >
        {levels.map((level, i) => (
          <button
            key={level}
            type="button"
            role="radio"
            tabIndex={-1}
            aria-checked={i === index}
            className={`reasoning-step${i === index ? ' on' : ''}`}
            title={reasoningTitle(level)}
            disabled={disabled}
            onClick={() => step(i)}
          >
            {reasoningShortTitle(level)}
          </button>
        ))}
      </div>
    </div>
  )
}

/** A model row: where the row names its provider, the provider's logo first and its name under the model's (desktop issue 1158); and Hidden for one hidden with Edit; checked, switching, highlighted; Pin beside it. */
export function PickRow({
  model,
  provider,
  providers,
  visibility,
  withProvider,
  on,
  busy,
  highlighted,
  disabled,
  pinned,
  hidden,
  onPick,
  onPin,
  rowRef,
  tile
}: {
  model: string
  provider: string
  providers: ModelProviderRow[] | null
  visibility: ModelVisibility
  withProvider: boolean
  on: boolean
  busy?: boolean
  highlighted?: boolean
  disabled?: boolean
  pinned: boolean
  /** Hidden with Edit, found by a setting's search all the same. */
  hidden?: boolean
  onPick: () => void
  onPin: () => void
  rowRef?: (node: HTMLDivElement | null) => void
  /** Drawn as a tile of the Pinned and recent grid (desktop issue 1158, layout B): logo and Pin on top, the model over its provider. */
  tile?: boolean
}) {
  const name = providerName(providers, provider)
  // Several providers serve one model, so Pin names both.
  const title = shownModel(providers, provider, model, visibility)
  const label = withProvider ? `${title}, ${name}` : title
  const pin = (
    <button
      className={`pick-row-pin${pinned ? ' pinned' : ''}`}
      aria-label={pinned ? t('Unpin {name}', { name: label }) : t('Pin {name}', { name: label })}
      title={pinned ? t('Unpin') : t('Pin')}
      aria-pressed={pinned}
      onClick={onPin}
    >
      <Icon name="pin" />
    </button>
  )
  if (tile) {
    return (
      <div ref={rowRef} className={`pick-tile-wrap${on ? ' on' : ''}${highlighted ? ' highlighted' : ''}`}>
        <button className="pick-tile" aria-pressed={on} disabled={disabled} onClick={onPick}>
          <span className="pick-row-logo" aria-hidden="true">
            <ProviderLogo slug={provider} title={name} size={16} />
          </span>
          <span className="pick-tile-name" title={model}>
            {title}
          </span>
          <span className="pick-tile-provider" title={name}>
            {name}
          </span>
        </button>
        <span className="pick-tile-corner">
          {busy ? <Spinner /> : on ? <Icon name="check" className="pick-row-check" /> : null}
          {pin}
        </span>
      </div>
    )
  }
  return (
    <div ref={rowRef} className={`pick-row-wrap${on ? ' on' : ''}${highlighted ? ' highlighted' : ''}`}>
      <button className="pick-row" aria-pressed={on} disabled={disabled} onClick={onPick}>
        {withProvider ? (
          <span className="pick-row-logo" aria-hidden="true">
            <ProviderLogo slug={provider} title={name} size={18} />
          </span>
        ) : null}
        <span className="pick-row-text">
          <span className="pick-row-name" title={model}>
            {title}
          </span>
          {withProvider || hidden ? (
            <span className="pick-row-provider" title={withProvider ? name : undefined}>
              {withProvider ? name : null}
              {hidden ? <span className="pick-row-hidden">{withProvider ? ` · ${t('Hidden')}` : t('Hidden')}</span> : null}
            </span>
          ) : null}
        </span>
        {busy ? <Spinner /> : on ? <Icon name="check" className="pick-row-check" /> : null}
      </button>
      {pin}
    </div>
  )
}

/** Pinned and recent models as one grid of tiles, two to a row (desktop issue 1158, layout B). */
export function QuickPickTiles({ children }: { children: ReactNode }) {
  return (
    <section className="model-quick-tiles" aria-label={t('Quick picks')}>
      <div className="model-group-name">{t('Pinned and recent')}</div>
      <div className="model-quick-grid">{children}</div>
    </section>
  )
}

/** A provider's row: its logo, name and quota left, how many models it lists, open or closed. Sticks to the top while its models scroll under it. */
export function ProviderHeader({
  provider,
  name,
  row,
  count,
  open,
  holdsPick,
  onToggle
}: {
  provider: string
  name: string
  row?: ModelProviderRow
  count: number
  open: boolean
  holdsPick: boolean
  onToggle: () => void
}) {
  const quota = providerQuotaLine(row)
  return (
    <button className={`provider-header${open ? ' open' : ''}`} aria-expanded={open} onClick={onToggle}>
      <ProviderLogo slug={provider} title={name} size={22} />
      <span className="provider-header-text">
        <span className="provider-header-name">{name}</span>
        {quota ? <span className={`provider-header-quota ${quota.tone}`}>{quota.text}</span> : null}
      </span>
      {holdsPick && !open ? <Icon name="check" className="pick-row-check" /> : null}
      <span className="provider-header-count">{count}</span>
      <Icon name={open ? 'chevronDown' : 'chevron'} />
    </button>
  )
}

/** "Use “…” as a model ID", one row under the matches, opening to the providers it can go on. */
export function TypedIdRow({ id, children }: { id: string; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <section className="model-typed" aria-label={t('Use “{id}” as a model ID', { id })}>
      <button className="provider-header typed" aria-expanded={open} onClick={() => setOpen(o => !o)}>
        <Icon name="code" />
        <span className="provider-header-text">
          <span className="provider-header-name">{t('Use “{id}” as a model ID', { id })}</span>
        </span>
        <Icon name={open ? 'chevronDown' : 'chevron'} />
      </button>
      {open ? children : null}
    </section>
  )
}

/** A switch, as Settings draws one: the whole row toggles it. */
export function SwitchRow({ label, checked, disabled, title, onChange }: { label: string; checked: boolean; disabled?: boolean; title?: string; onChange: (on: boolean) => void }) {
  return (
    <label className="model-switch" title={title}>
      <span>{label}</span>
      <input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={e => onChange(e.target.checked)} />
      <span className="model-switch-track" aria-hidden="true" />
    </label>
  )
}
