/**
 * A card taken out of Conduit (hermes-conduit: Cards Hermes shows): its words and its tables as the host writes
 * them (`POST /boards/export`, so the phone gives out the same), and its picture as this window draws it. Always
 * the card on screen, with what the user set on it.
 */
import { createContext, type RefObject } from 'react'
import type { Card } from './boards'

/** The plugin gives a card out as text and CSV. */
export const CARD_EXPORT_CAPABILITY = 'card-export'

export type ExportPost = (method: 'POST', path: string, body: unknown) => Promise<unknown>

export interface CardExport {
  markdown: string
  tables: { title: string | null; csv: string }[]
}

/** Holds the card a CardView draws now, for the menu under it. */
export const DrawnCardContext = createContext<RefObject<Card | null> | null>(null)

type Entry = Record<string, unknown>
const entries = (value: unknown): Entry[] => (Array.isArray(value) ? value.filter((each): each is Entry => !!each && typeof each === 'object') : [])

/** The card with what the user put in its fields as the fields' values. */
export function withFieldValues(card: Card, values: Record<string, string>): Card {
  return {
    ...card,
    sections: entries(card.sections).map(section => ({
      ...section,
      items: entries(section.items).map(item => (item.kind === 'field' && typeof item.id === 'string' && values[item.id] !== undefined ? { ...item, value: values[item.id] } : item))
    }))
  }
}

/** The card's tables and charts by name, in the order the host gives them out; null for one with no name. */
export function dataIn(card: Card): (string | null)[] {
  const elements = entries(card.sections).flatMap(section => entries(section.items))
  const name = (value: unknown) => (typeof value === 'string' && value ? value : null)
  return [...(card.table || card.chart ? [name(card.title)] : []), ...elements.filter(item => item.kind === 'table' || item.kind === 'chart').map(item => name(item.label))]
}

export async function exportCard(post: ExportPost, profile: string, card: Card): Promise<CardExport> {
  const answer = (await post('POST', `/api/plugins/conduit_push/boards/export?${new URLSearchParams({ profile })}`, { card })) as Partial<CardExport> | null
  if (typeof answer?.markdown !== 'string' || !Array.isArray(answer.tables)) throw new Error('not an export')
  return { markdown: answer.markdown, tables: answer.tables.filter(table => typeof table?.csv === 'string') }
}

/** Windows' device names, which can't start a file's name before its first dot. */
const RESERVED_NAME = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i

/** A file's name from a card's, which may hold anything. */
export const exportName = (title: string | null | undefined, extension: string): string => {
  // eslint-disable-next-line no-control-regex
  const name = [...(title ?? '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim()].slice(0, 80).join('').trim().replace(/^\.+/, '').trim() || 'Card'
  return `${RESERVED_NAME.test(name) ? name.replace(/^[^.]+/, device => `${device} card`) : name}.${extension}`
}

const PICTURE_STYLE = `html,body{height:auto!important;min-height:0!important;overflow:visible!important}
body{box-sizing:border-box;margin:0;padding:16px;background:var(--backdrop)}
.shown-table{overflow:visible!important;mask-image:none!important}
.shown-card-actions{display:none!important}
*,*::before,*::after{animation:none!important;transition:none!important}`

/** Every rule this window draws with, a theme's own among them. */
const styles = (): string =>
  [...document.styleSheets]
    .flatMap(sheet => {
      try {
        return [...sheet.cssRules].map(rule => rule.cssText)
      } catch {
        return []
      }
    })
    .join('\n')

/** The drawn card as a page of its own, and how wide to draw it: a table wider than its card is shown whole. */
export function picturePageOf(drawn: HTMLElement, title: string | undefined): { html: string; width: number } {
  const copy = drawn.cloneNode(true) as HTMLElement
  // Where it is on screen may give it other edges than a card on its own has.
  const { padding, border } = getComputedStyle(drawn)
  copy.style.padding = padding
  copy.style.border = border
  // What's typed or ticked is the element's, not its markup's.
  const typed = drawn.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea')
  copy.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea').forEach((field, index) => {
    const from = typed[index]!
    if (field instanceof HTMLTextAreaElement) field.textContent = from.value
    else {
      field.setAttribute('value', from.value)
      field.toggleAttribute('checked', (from as HTMLInputElement).checked)
    }
  })
  const picked = drawn.querySelectorAll('select')
  copy.querySelectorAll('select').forEach((choice, index) => {
    ;[...choice.options].forEach((option, at) => option.toggleAttribute('selected', at === picked[index]!.selectedIndex))
  })
  if (title && !copy.querySelector(':scope > h4')) {
    const heading = document.createElement('h4')
    heading.textContent = title
    copy.prepend(heading)
  }
  const hidden = Math.max(0, ...[...drawn.querySelectorAll<HTMLElement>('.shown-table')].map(table => table.scrollWidth - table.clientWidth))
  const root = document.documentElement.cloneNode(false) as HTMLElement
  const head = document.createElement('head')
  const style = document.createElement('style')
  style.textContent = `${styles()}\n${PICTURE_STYLE}`
  const body = document.createElement('body')
  const place = document.createElement('div')
  place.className = 'shown'
  place.append(copy)
  body.append(place)
  head.append(style)
  root.append(head, body)
  return { html: `<!doctype html>${root.outerHTML}`, width: drawn.offsetWidth + hidden + 32 }
}
