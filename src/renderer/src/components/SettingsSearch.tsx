import { type KeyboardEvent, type RefObject } from 'react'
import { t } from '@shared/i18n'
import { settingPlace, type IndexedSetting } from '../state/settingsIndex'
import { Icon } from './icons'

/** Settings' search field: in the sidebar under the title and the profile, always there. */
export function SettingsSearchField({
  query,
  onQuery,
  onFirst,
  onFocus,
  field,
  resultsShown = query.trim() !== ''
}: {
  query: string
  onQuery: (query: string) => void
  /** The field taken: a search that holds words shows its results again. */
  onFocus?: () => void
  /** Whether the results list is drawn (not while a found page is open). */
  resultsShown?: boolean
  /** Enter, or Down to the list: the first result. */
  onFirst: (open: boolean) => void
  field: RefObject<HTMLInputElement | null>
}) {
  const keyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape' && query) {
      e.preventDefault()
      e.stopPropagation()
      onQuery('')
    } else if (e.key === 'Enter' && query.trim()) {
      e.preventDefault()
      onFirst(true)
    } else if (e.key === 'ArrowDown' && query.trim()) {
      e.preventDefault()
      onFirst(false)
    }
  }
  return (
    <div className="settings-search model-search-field" role="search">
      <Icon name="search" />
      <input
        ref={field}
        type="search"
        value={query}
        placeholder={t('Search settings')}
        aria-label={t('Search settings')}
        // The results while a search shows them: a list that isn't drawn can't be pointed at.
        aria-controls={resultsShown ? 'settings-search-results' : undefined}
        onChange={e => onQuery(e.target.value)}
        onFocus={onFocus}
        onKeyDown={keyDown}
      />
      {query ? (
        <button className="settings-search-clear" aria-label={t('Clear search')} title={t('Clear search')} onClick={() => (onQuery(''), field.current?.focus())}>
          <Icon name="close" />
        </button>
      ) : null}
    </div>
  )
}

/**
 * What a Settings search found: each setting with where it is, a button
 * that opens its page on it. Up and Down walk the list, Up from the first
 * goes back to the field, Escape clears the search there. The count is read
 * out as it changes.
 */
export function SettingsSearchResults({
  results,
  query,
  unavailable,
  scopeOf,
  onOpen,
  onClear,
  field,
  list
}: {
  results: readonly IndexedSetting[]
  query: string
  /** Why a result can't be opened now (its page needs Hermes), or null. */
  unavailable: (entry: IndexedSetting) => string | null
  /** Who the setting is for (state/settingsScope.ts), or null where it says nothing. */
  scopeOf: (entry: IndexedSetting) => string | null
  onOpen: (entry: IndexedSetting) => void
  onClear: () => void
  field: RefObject<HTMLInputElement | null>
  list: RefObject<HTMLUListElement | null>
}) {
  const keyDown = (e: KeyboardEvent<HTMLUListElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      onClear()
      field.current?.focus()
      return
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    const buttons = [...(list.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])]
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement)
    if (at < 0) return
    e.preventDefault()
    const next = e.key === 'ArrowDown' ? Math.min(at + 1, buttons.length - 1) : at - 1
    if (next < 0) field.current?.focus()
    else buttons[next]!.focus()
  }
  return (
    <section id="settings-search-results" className="settings-group settings-search-results" aria-label={t('Results')}>
      <p className="meta" role="status" aria-live="polite">
        {results.length ? t('Matching settings: {count}', { count: String(results.length) }) : t('No matching settings for “{query}”', { query: query.trim() })}
      </p>
      {results.length ? (
        <ul className="settings-card settings-search-list" ref={list} onKeyDown={keyDown}>
          {results.map(entry => {
            const why = unavailable(entry)
            const place = settingPlace(entry).join(' › ')
            const scope = scopeOf(entry)
            return (
              <li key={entry.id}>
                <button className="settings-link" data-result={entry.id} disabled={why !== null} onClick={() => onOpen(entry)}>
                  <span className="settings-link-label">{entry.label}</span>
                  <span className="settings-link-detail">
                    <span>
                      {why ?? place}
                      {scope ? <span className="setting-scope">{scope}</span> : null}
                    </span>
                    <Icon name="chevron" />
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
      ) : null}
    </section>
  )
}
