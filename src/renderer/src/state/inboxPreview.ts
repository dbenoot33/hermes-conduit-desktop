/**
 * A scheduled job's report as its Inbox row draws it. The phone's twin is
 * HermesInboxItem.plainPreview (hermes-conduit: Hermes scheduled-job Inbox),
 * with the same rules and test cases.
 */

/**
 * `text`, on one line, with `change` made to its prose only: what's in code is the
 * report's own text (`2**3`), a backtick in it too, so just the ones around it go, or its fence and language.
 */
export function outsideCode(text: string, change: (prose: string) => string): string {
  const code: string[] = []
  const putBack = (held: string) => held.replace(/\uE000(\d+)\uE001/g, (_all, index: string) => code[Number(index)]!)
  // Code held inside other code comes back as written with it (hermes-conduit#5350).
  const hold = (inside: string) => `\uE000${code.push(putBack(inside)) - 1}\uE001`
  const prose = text
    .replace(/[\uE000\uE001]/g, '')
    // Closed by a fence at least as long (hermes-conduit#5350); a block the preview cut short runs to the end.
    .replace(/(?<!\S)((`|~)\2{2,})[^ `]*(?!\S) *(.*?) *(?:(?<!\S)\1\2*(?!\S)|$)/g, (_all, _fence, _mark, inside: string) => hold(inside))
    // Closed by as many backticks as opened it, so fewer inside are its text.
    .replace(/(?<!`)(`+)(?!`)(.*?)(?<!`)\1(?!`)/g, (_all, _ticks, inside: string) => hold(inside))
    .replace(/`/g, '')
  return putBack(change(prose))
}

const TABLE_DASHES = /\|(?: ?(?::-+:?|-+:|-{2,}) ?\|)+/g

/**
 * Hermes sends the start of the report's Markdown with every run of whitespace, line
 * breaks too, turned into one space (cron/inbox.py), so block markers sit mid-line.
 */
export const inboxPreview = (raw: string): string =>
  outsideCode(raw.trim(), prose => {
    let text = prose
      // Headings: any at the start, "##" and deeper further in ("# 4" stays).
      .replace(/^ *(?:#{1,6} |> |[-*+] )+/, '')
      .replace(/(?<!\S)#{2,6} /g, '')
      .replace(/!?\[([^\]]*)\]\([^()\s]*\)/g, '$1')
    // A table, known by its dashed row: its pipes become separators.
    const cells = text.replace(TABLE_DASHES, '')
    if (cells !== text) text = cells.replace(/ *\|(?: *\|)* */g, ' · ').replace(/^[ ·]+|[ ·]+$/g, '')
    return text
      .replace(/\*\*(?=\S)(.+?)(?<=\S)\*\*/g, '$1')
      .replace(/(?<![\p{L}\p{N}_])__(?=\S)(.+?)(?<=\S)__(?![\p{L}\p{N}_])/gu, '$1')
      .replace(/ {2,}/g, ' ')
  }).trim()
