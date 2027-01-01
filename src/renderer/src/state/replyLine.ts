/**
 * A finished reply on a notification's line, as the phone's push says it (the plugin's events.media_free): its words,
 * a file it sends by name and never by the host's path, and a card or a page as what it is.
 */
import { withoutDesktopCards } from './desktopCards'
import { fileName, splitReply, withoutBoardLines } from './media'
import { replyCardTitle } from './replyCardBlocks'
import { cardSaid, plainLine } from './text'
import { t } from '../../../shared/i18n'

/** Hermes' caches name a file `img_<12 hex>.png`, or `doc_<12 hex>_<its own name>` (events._CACHE_NAME). */
const CACHED = /^(?:img|audio|video|doc)_[0-9a-f]{12}(?:_(.+)|\.[^.]*)?$/i
const HASH = /^[0-9a-f-]{16,}$/i

/** A sent file: a paperclip and its name, or its type when the name is only a hash (the hash itself when it has no type). */
export function fileSaid(path: string): string {
  const name = fileName(path)
  const dot = name.lastIndexOf('.')
  const type = dot > 0 ? name.slice(dot + 1).toUpperCase() : ''
  const cached = CACHED.exec(name)
  const said = cached ? (cached[1] ?? type) : HASH.test(dot > 0 ? name.slice(0, dot) : name) ? type : name
  return `📎 ${said || name}`
}

export function replyLine(text: string, max?: number): string {
  let cards = false
  const words = (of: string) => {
    const kept = withoutDesktopCards(withoutBoardLines(of))
    cards ||= kept.trim() !== of.trim()
    return kept
  }
  const said = splitReply(text)
    .map(block => {
      switch (block.kind) {
        case 'markdown':
          // A picture with no words of its own goes by its file.
          return words(block.text).replace(/!\[\s*\]\(\s*<?([^)\s>?#]+)[^)]*\)/g, (_all, path: string) => fileSaid(path))
        case 'media':
        case 'preview':
          return fileSaid(block.path)
        case 'card':
          return cardSaid(replyCardTitle(block.markup))
        case 'board':
          return cardSaid(null)
        case 'page':
        case 'livePage':
          return `🗂 ${t('Page')}`
      }
    })
    .join('\n')
  // Only code: its own lines. Only a card's line: that a card came.
  return plainLine(said, max) || plainLine(said.replace(/^\s*(?:```|~~~).*$/gm, ' '), max) || (cards ? cardSaid(null) : '')
}
