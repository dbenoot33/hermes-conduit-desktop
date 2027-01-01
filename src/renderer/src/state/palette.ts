/**
 * The command palette's rows and its search: one flat list of things to run
 * or open (a command, a section, a chat, a bot, a setting, a plugin's
 * command), ranked by what was typed. No React here, so the tests read it
 * directly (as plugins/commands.ts).
 */
import { t } from '../../../shared/i18n'

/** The headings a palette row can sit under, in the order the palette shows them. */
export type PaletteGroup = 'commands' | 'go' | 'chats' | 'bots' | 'settings' | 'plugins'

export const PALETTE_GROUPS: readonly PaletteGroup[] = ['commands', 'go', 'chats', 'bots', 'settings', 'plugins']

export function paletteGroupTitle(group: PaletteGroup): string {
  switch (group) {
    case 'commands':
      return t('Commands')
    case 'go':
      return t('Go to')
    case 'chats':
      return t('Chats')
    case 'bots':
      return t('Agents')
    case 'settings':
      return t('Settings')
    case 'plugins':
      return t('Plugins')
  }
}

export interface PaletteItem {
  /** Stable key for the list row. */
  key: string
  group: PaletteGroup
  title: string
  subtitle?: string
  /** Extra words to match, never shown. */
  keywords?: string
  /** The key that runs it too, as a shortcut shows it (⌘N). */
  glyph?: string
  run: () => void
}

export interface PaletteSection {
  group: PaletteGroup
  title: string
  items: PaletteItem[]
}

/** Lowercase with accents dropped, so "resume" finds "Résumé". */
export const foldPalette = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

const WORD_START = /[\s\-/·,.(]/

const inOrder = (text: string, token: string): boolean => {
  let at = 0
  for (const char of text) {
    if (char === token[at]) at += 1
    if (at === token.length) return true
  }
  return false
}

/** Whether the token starts a word anywhere in the title, not just at its first occurrence. */
const startsWord = (title: string, token: string): boolean => {
  let from = 0
  while (from < title.length) {
    const at = title.indexOf(token, from)
    if (at < 0) return false
    if (at > 0 && WORD_START.test(title[at - 1]!)) return true
    from = at + 1
  }
  return false
}

const scoreItem = (item: PaletteItem, tokens: readonly string[]): { score: number; loose: boolean } | null => {
  const title = foldPalette(item.title)
  const rest = foldPalette([item.subtitle ?? '', item.keywords ?? ''].join(' '))
  let total = 0
  let loose = false
  for (const token of tokens) {
    let score: number
    const at = title.indexOf(token)
    if (at === 0) score = 100
    else if (startsWord(title, token)) score = 72
    else if (at > 0) score = 46
    else if (rest.includes(token)) score = 30
    else if (inOrder(title, token)) {
      score = 14
      loose = true
    }
    else return null
    total += score
  }
  return { score: total, loose }
}

const groupRank = (group: PaletteGroup): number => {
  const at = PALETTE_GROUPS.indexOf(group)
  return at < 0 ? PALETTE_GROUPS.length : at
}

/**
 * The rows a query matches: every row in its group's order when the query is
 * empty; otherwise the matching rows grouped, best first inside each group.
 * Every token has to match the title, the subtitle or the keywords; its
 * letters in order in the title count only when no row has the word itself.
 */
export function searchPalette(items: readonly PaletteItem[], query: string): PaletteItem[] {
  const tokens = foldPalette(query).trim().split(/\s+/).filter(Boolean)
  if (!tokens.length) return [...items]
  let scored: { item: PaletteItem; score: number; at: number; loose: boolean }[] = []
  items.forEach((item, at) => {
    const found = scoreItem(item, tokens)
    if (found) scored.push({ item, at, ...found })
  })
  // Letters merely in order count only when nothing has the word: else a loose command would sit above the chat named.
  if (scored.some(entry => !entry.loose)) scored = scored.filter(entry => !entry.loose)
  scored.sort((a, b) => groupRank(a.item.group) - groupRank(b.item.group) || b.score - a.score || a.at - b.at)
  return scored.map(entry => entry.item)
}

/** The rows as the palette draws them: consecutive rows of one group under its heading. */
export function paletteSections(items: readonly PaletteItem[]): PaletteSection[] {
  const sections: PaletteSection[] = []
  for (const item of items) {
    const last = sections[sections.length - 1]
    if (last && last.group === item.group) last.items.push(item)
    else sections.push({ group: item.group, title: paletteGroupTitle(item.group), items: [item] })
  }
  return sections
}

/** The parts of `text` a query matched, whole tokens marked, for drawing. */
export function paletteMarks(text: string, query: string): { text: string; mark: boolean }[] {
  const tokens = foldPalette(query).trim().split(/\s+/).filter(Boolean).sort((a, b) => b.length - a.length)
  if (!tokens.length) return [{ text, mark: false }]
  const folded = foldPalette(text)
  if (folded.length !== text.length) {
    // An accent mark dropped or re-encoded changed the indexes: mark nothing rather than the wrong letters.
    return [{ text, mark: false }]
  }
  const marks = new Array<boolean>(text.length).fill(false)
  for (const token of tokens) {
    let from = 0
    while (from <= folded.length - token.length) {
      const at = folded.indexOf(token, from)
      if (at < 0) break
      for (let i = at; i < at + token.length; i++) marks[i] = true
      from = at + token.length
    }
  }
  const parts: { text: string; mark: boolean }[] = []
  for (let i = 0; i < text.length; i++) {
    const last = parts[parts.length - 1]
    if (last && last.mark === marks[i]) last.text += text[i]
    else parts.push({ text: text[i]!, mark: marks[i]! })
  }
  return parts
}
