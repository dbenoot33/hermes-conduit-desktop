import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { t } from '@shared/i18n'
import { paletteMarks, paletteSections, searchPalette, type PaletteItem } from '../state/palette'

/** A sheet over the window: the palette doesn't open on top of it, or its commands would act behind it. */
export const sheetInFront = (): boolean =>
  [...document.querySelectorAll('[aria-modal="true"], dialog[open]')].some(el => !el.closest('[inert], [aria-hidden="true"]'))

/**
 * The command palette (⌘K): type to find a command, a chat, a bot or a
 * setting; ↑↓ pick a row and Enter runs it. Esc or a click outside closes it
 * before the chat's own Esc handlers see the key. The list stays as it was
 * when it opened, so a chat that moves up while you read never changes what
 * Enter runs; the row picked runs as the window is by then.
 */
export function CommandPalette({ items, onClose }: { items: readonly PaletteItem[]; onClose: () => void }) {
  const input = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState(0)
  // Focus once on open: a rerender with new items must not pull focus back.
  useEffect(() => {
    input.current?.focus()
  }, [])
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.isComposing) {
        event.preventDefault()
        event.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])

  const [opened] = useState(items)
  const results = useMemo(() => searchPalette(opened, query), [opened, query])
  const sections = useMemo(() => paletteSections(results), [results])

  useEffect(() => {
    document.getElementById(`palette-row-${selected}`)?.scrollIntoView({ block: 'nearest' })
  }, [selected])

  const run = (item: PaletteItem) => {
    onClose()
    const failed = (error: unknown) => console.error('[palette] a command threw', error)
    try {
      // A plugin's command can be async: its rejection is caught too.
      void Promise.resolve((items.find(now => now.key === item.key) ?? item).run()).catch(failed)
    } catch (error) {
      failed(error)
    }
  }

  const onInputKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      if (results.length) setSelected(current => (current + 1) % results.length)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      if (results.length) setSelected(current => (current - 1 + results.length) % results.length)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      const item = results[selected]
      if (item) run(item)
    }
  }

  let index = -1
  return (
    <div
      className="palette-backdrop"
      onClick={event => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="palette-dialog" role="dialog" aria-modal="true" aria-label={t('Command Palette')}>
        <div className="palette-field">
          <input
            ref={input}
            value={query}
            onChange={event => {
              setQuery(event.target.value)
              setSelected(0)
            }}
            onKeyDown={onInputKeyDown}
            placeholder={t('Type a command…')}
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-list"
            aria-activedescendant={results.length ? `palette-row-${selected}` : undefined}
            aria-autocomplete="list"
            autoComplete="off"
            spellCheck={false}
          />
        </div>
        {/* Always there, so a screen reader says it when the last match goes. */}
        <p className="palette-empty" role="status" aria-live="polite">
          {results.length === 0 ? t('No matching commands') : ''}
        </p>
        <div className="palette-list" id="palette-list" role="listbox" aria-label={t('Command Palette')}>
          {sections.map(section => (
            <div className="palette-group" key={section.group} role="group" aria-label={section.title}>
              <h3>{section.title}</h3>
              {section.items.map(item => {
                index += 1
                const at = index
                return (
                  <div
                    key={item.key}
                    id={`palette-row-${at}`}
                    role="option"
                    aria-selected={at === selected}
                    className={`palette-row${at === selected ? ' on' : ''}`}
                    onMouseMove={() => {
                      if (at !== selected) setSelected(at)
                    }}
                    onMouseDown={event => event.preventDefault()}
                    onClick={() => run(item)}
                  >
                    <span className="palette-main">
                      <span className="palette-title">
                        {paletteMarks(item.title, query).map((part, i) =>
                          part.mark ? <mark key={i}>{part.text}</mark> : <span key={i}>{part.text}</span>
                        )}
                      </span>
                      {item.subtitle ? <span className="palette-sub">{item.subtitle}</span> : null}
                    </span>
                    {item.glyph ? <kbd>{item.glyph}</kbd> : null}
                  </div>
                )
              })}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
