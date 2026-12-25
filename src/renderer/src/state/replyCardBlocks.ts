/** The `ui` blocks of a reply, each a card written as markup: where they are and what they're called (replyCards.ts draws them). */

/** A fence's opening line, when it opens a `ui` block, after the plugin's card_markup.blocks. */
const OPENS = /^ {0,3}(`{3,}|~{3,})[ \t]*ui[ \t]*\r?$/i

/** The fence a line opens a `ui` block with, or null. */
export const opensReplyCard = (line: string): string | null => OPENS.exec(line)?.[1] ?? null

/** Whether a line closes the fence `opened`. */
export function closesFence(line: string, opened: string): boolean {
  const fence = /^ {0,3}(`{3,}|~{3,})[ \t]*\r?$/.exec(line)?.[1]
  return !!fence && fence[0] === opened[0] && fence.length >= opened.length
}

/** Whether a reply may hold a `ui` block, before its lines are read. */
export const mayHoldReplyCard = (text: string): boolean => /^ {0,3}(?:`{3,}|~{3,})[ \t]*ui[ \t]*\r?$/im.test(text)

/** A block's markup in a fence no line of it closes, as Copy puts it and as it shows when its card can't be drawn. */
export function fencedCard(markup: string): string {
  const fence = '`'.repeat(Math.max(2, ...(markup.match(/`+/g) ?? []).map(run => run.length)) + 1)
  return `${fence}ui\n${markup}\n${fence}`
}

/** The title a block gives its card, for where a card can only be named. */
export function replyCardTitle(markup: string): string | null {
  const match = /<Card\b[^>]*?\btitle=(?:"([^"\n]{1,120})"|'([^'\n]{1,120})')/i.exec(markup)
  return match ? (match[1] ?? match[2] ?? null) : null
}

/** A reply with each `ui` block as `said` names it (the chat list, a notification, speech); the rest as written. */
export function withReplyCardsSaid(text: string, said: (title: string | null) => string): string {
  if (!mayHoldReplyCard(text)) return text
  const lines = text.split('\n')
  const out: string[] = []
  let fence: string | null = null
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!
    if (fence) {
      if (closesFence(line, fence)) fence = null
      out.push(line)
      continue
    }
    const opened = opensReplyCard(line)
    if (!opened) {
      fence = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1] ?? null
      out.push(line)
      continue
    }
    const markup: string[] = []
    while (++index < lines.length && !closesFence(lines[index]!, opened)) markup.push(lines[index]!)
    out.push(said(replyCardTitle(markup.join('\n'))))
  }
  return out.join('\n')
}
