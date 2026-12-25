/**
 * JSON that was cut off by length, closed where the cut fell so what came before it still reads. The phone's twin is
 * CutJSON.swift, with the same rules and test cases (hermes-conduit#5357).
 */

/** One token: an opening or closing bracket, a separator, a whole string, a word or a number. */
const TOKEN = /\s*(?:([{[])|([}\]])|([,:])|"(?:[^"\\]|\\.)*"|true|false|null|(-?\d[\d.eE+-]*))/sy
/** What a cut leaves of a token at the end: nothing, a string (its whole characters first, then half an emoji or escape), a word or a minus. */
const CUT_STRING = /^\s*("(?:[^"\\]|\\u[\da-f]{4}|\\[^u])*?)(?:\\u[d][89ab][\da-f]{2})?(?:\\(?:u[\da-f]{0,3})?)?$/is
const CUT_WORD = /^\s*(?:-|t|tr|tru|f|fa|fal|fals|n|nu|nul)?$/

/**
 * `text` with its open string, objects and lists closed, or undefined when it isn't JSON that was cut (it's whole, or
 * broken before its end). A key without its value goes, and so does a number at the very end, which may have gone on.
 */
export function closedCutJson(text: string): string | undefined {
  /** What closes each object and list still open. */
  const open: string[] = []
  const closed = (upTo: string) => upTo + [...open].reverse().join('')
  let at = 0
  /** Whether a value may stand here, rather than a key. */
  let value = true
  let reads: string | undefined
  while (at < text.length) {
    TOKEN.lastIndex = at
    const token = TOKEN.exec(text)
    if (!token) {
      const rest = text.slice(at)
      const string = CUT_STRING.exec(rest)?.[1]
      if (string !== undefined) return value ? closed(`${text.slice(0, at)}${string}"`) : reads
      return CUT_WORD.test(rest) ? reads : undefined
    }
    at = TOKEN.lastIndex
    const [, opens, closes, separates, number] = token
    if (separates) {
      value = separates === ':' || open.at(-1) === ']'
      continue
    }
    if (opens) {
      open.push(opens === '{' ? '}' : ']')
      value = opens === '['
    } else if (closes) {
      // The wrong bracket, or the end of the whole: broken, or not cut.
      if (open.pop() !== closes || !open.length) return undefined
    } else if (!value || (number !== undefined && at === text.length)) continue
    reads = closed(text.slice(0, at))
  }
  return reads
}
