/**
 * The look a page Hermes drew is told, after the phone's HTMLPreviewBlock
 * prelude: light or dark, and a few of Conduit's colors as CSS variables
 * (`--foreground`, `--muted-foreground`, `--accent`, `--border`, `--card`),
 * on a transparent background in a message. A page can follow
 * `prefers-color-scheme`, or use the variables to match Conduit.
 *
 * GenUI boards read Hermes Desktop's names for the same colors (`--ui-accent`
 * and the rest, hermes-genui#105), so those are given too, pointing at ours:
 * a board drawn here takes Conduit's colors rather than its fallbacks.
 *
 * The chat asks for a page with its look in the address's query; the main
 * process adds the prelude when it serves the page, so a theme or accent
 * change draws the page again, as on the phone.
 */

export type PageTheme = {
  light: boolean
  foreground: string
  mutedForeground: string
  accent: string
  border: string
  card: string
  /** Behind a page shown on its own (full screen, a viewer); a page in a message is transparent. */
  background: string
}

const COLORS = ['foreground', 'mutedForeground', 'accent', 'border', 'card', 'background'] as const

/** The variables a page is given, by the theme's color each holds. */
const VARIABLES: [string, (typeof COLORS)[number]][] = [
  ['--foreground', 'foreground'],
  ['--muted-foreground', 'mutedForeground'],
  ['--accent', 'accent'],
  ['--border', 'border'],
  ['--card', 'card']
]

/** Hermes Desktop's names (read by GenUI's boards) for the same colors. */
const HERMES_NAMES: Record<string, string> = {
  '--muted-foreground': '--ui-text-tertiary',
  '--accent': '--ui-accent',
  '--border': '--ui-stroke-tertiary',
  '--card': '--ui-bg-card'
}

const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI Variable','Segoe UI',system-ui,sans-serif"

/** A color as getComputedStyle gives a variable: a hex or an rgb()/rgba(), nothing that could close the style. */
export function pageColor(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const color = value.trim()
  if (/^#[0-9a-f]{3,8}$/i.test(color)) return color
  if (/^rgba?\(\s*[0-9.%\s,/]+\)$/i.test(color)) return color
  return null
}

/** The page's address with the look it's drawn in, `inline` for a page in a message. */
export function themedPageUrl(url: string, theme: PageTheme | null, inline: boolean): string {
  if (!theme) return url
  const query = new URLSearchParams({ scheme: theme.light ? 'light' : 'dark', inline: inline ? '1' : '0' })
  for (const name of COLORS) {
    const color = pageColor(theme[name])
    if (color) query.set(name, color)
  }
  const hash = url.indexOf('#')
  const base = (hash < 0 ? url : url.slice(0, hash)).split('?')[0]!
  return `${base}?${query}${hash < 0 ? '' : url.slice(hash)}`
}

/** The style the page's own goes after, from a themed address's query; empty when the address has no look. */
export function pagePrelude(query: URLSearchParams): string {
  const scheme = query.get('scheme')
  if (scheme !== 'light' && scheme !== 'dark') return ''
  const color = (name: (typeof COLORS)[number]) => pageColor(query.get(name))
  const variables = [`color-scheme:${scheme}`]
  for (const [name, key] of VARIABLES) {
    const value = color(key)
    if (!value) continue
    variables.push(`${name}:${value}`)
    if (HERMES_NAMES[name]) variables.push(`${HERMES_NAMES[name]}:var(${name})`)
  }
  const background = query.get('inline') === '1' ? 'transparent' : (color('background') ?? (scheme === 'light' ? '#ffffff' : '#000000'))
  const text = color('foreground') ? 'color:var(--foreground);' : ''
  return (
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    `<style>:root{${variables.join(';')}}html,body{margin:0;padding:0;background:${background};${text}font-family:${FONT}}</style>`
  )
}

/** The prelude placed as the phone places it: inside `<head>`, else `<html>`, else after the doctype, else first, so the page's own styles win. */
export function withPrelude(html: string, prelude: string): string {
  if (!prelude) return html
  const tags = scanTags(html)
  const at = tags.head ?? tags.html ?? doctypeEnd(html) ?? 0
  return html.slice(0, at) + prelude + html.slice(at)
}

/** Elements whose content is text up to their own closing tag. */
const RAW_TEXT = new Set(['script', 'style', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes', 'noscript'])
/** Elements whose content the parser reads as SVG or MathML, where a `title` or a `style` is no raw text. */
const FOREIGN = new Set(['svg', 'math'])
/** SVG elements whose content is HTML again (the parser's integration points). */
const SVG_INTEGRATION = new Set(['foreignobject', 'desc', 'title'])
/** MathML text integration points: HTML content, except `mglyph` and `malignmark` stay MathML. */
const MATH_TEXT_INTEGRATION = new Set(['mi', 'mo', 'mn', 'ms', 'mtext'])
/**
 * HTML tags that end SVG or MathML content where they stand (the parser's breakout tags). A start tag
 * always does. Of end tags, `</p>`, `</br>` and `</body>` always do; another does only when it closes an
 * HTML element of its name open outside the SVG, and the parser ignores one that closes nothing, so the
 * SVG stays open (phone issue 4973). Any open HTML element can be that ancestor, not only breakout names.
 */
const BREAKOUT = new Set(
  'b big blockquote body br center code dd div dl dt em embed h1 h2 h3 h4 h5 h6 head hr i img li listing menu meta nobr ol p pre ruby s small span strong strike sub sup table tt u ul var'.split(' ')
)
/** Breakout end tags the parser takes out of SVG whatever is open; in a template it ignores `</body>`. */
const ALWAYS_OPEN = new Set(['p', 'br', 'body'])
/** HTML elements that never stay open. */
const VOID = new Set('area base basefont bgsound br col embed frame hr img input keygen link meta param source track wbr'.split(' '))
/** Start tags allowed while the document's head is open; any other body content closes it. */
const HEAD_CONTENT = new Set('base basefont bgsound link meta noframes noscript script style template title'.split(' '))
/**
 * HTML start tags whose "in body" rules close an open `<p>` in button scope before they go in (a block start,
 * a heading). Tables are mode-dependent. `li` and `dd`/`dt` close their own predecessor too, in `closeImplied`.
 */
const P_CLOSE = new Set(
  'address article aside blockquote center details dialog dir div dl fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hgroup hr listing main menu nav ol p plaintext pre search section summary ul xmp'.split(' ')
)
/** HTML elements that stop the parser's "in scope" search for an open `<p>` (the list is "in scope" plus button). */
const BUTTON_SCOPE = new Set('applet button caption html marquee object table td th'.split(' '))
/** HTML "special" elements that stop a list item or term start's walk up the stack, minus address, div and p. */
const SPECIAL_STOP = new Set(
  'applet area article aside base basefont bgsound blockquote body br button caption center col colgroup dd details dir dl dt embed fieldset figcaption figure footer form frame frameset h1 h2 h3 h4 h5 h6 head header hgroup hr html iframe img input keygen li link listing main marquee menu meta nav noembed noframes noscript object ol param plaintext pre script search section select source style summary table tbody td template textarea tfoot th thead title tr track ul wbr xmp'.split(' ')
)
const SPACE = /[\t\n\f\r ]/

/** Whether the byte at `at` ends a tag name: HTML whitespace, `/`, `>` or the end. */
function endsName(html: string, at: number): boolean {
  return at >= html.length || SPACE.test(html[at]) || html[at] === '/' || html[at] === '>'
}

/** Whether `<name` (or `</name` when `closing`) starts at `at`, the name ending there. */
function tagAt(html: string, at: number, name: string, closing: boolean): boolean {
  const open = closing ? '</' : '<'
  const length = open.length + name.length
  return html.slice(at, at + length).toLowerCase() === open + name && endsName(html, at + length)
}

/** Whether an element in `space` is one of the parser's integration points. */
function integrationPoint(name: string, space: 'svg' | 'math' | 'html', attrs: Record<string, string>): boolean {
  if (space === 'svg') return SVG_INTEGRATION.has(name)
  if (space !== 'math') return false
  if (MATH_TEXT_INTEGRATION.has(name)) return true
  if (name !== 'annotation-xml') return false
  // Only numeric references and the two named punctuation marks can spell these ASCII MIME types.
  const encoding = attrs.encoding?.replace(/&(?:sol;|plus;|#(?:[xX]([0-9a-fA-F]+)|([0-9]+));?)/g, (ref, hex, decimal) => {
    if (ref === '&sol;') return '/'
    if (ref === '&plus;') return '+'
    const value = Number.parseInt(hex ?? decimal, hex ? 16 : 10)
    return value < 128 ? String.fromCharCode(value) : ref
  }).toLowerCase()
  return encoding === 'text/html' || encoding === 'application/xhtml+xml'
}

/**
 * A tag's attributes, from the end of its name (`from`) to past its `>` (`to`), read as the tokenizer
 * reads them: whitespace and `/` separate names, quotes open a value only after `=`, and the first of
 * duplicate names wins. Values are returned without lowercasing; names are lowercased.
 */
function tagAttributes(html: string, from: number, to: number): Record<string, string> {
  const attrs: Record<string, string> = {}
  let at = from
  const limit = Math.min(to, html.length)
  while (at < limit) {
    while (at < limit && (SPACE.test(html[at]) || html[at] === '/')) at++
    if (at >= limit || html[at] === '>') break
    const nameStart = at
    while (at < limit && !SPACE.test(html[at]) && html[at] !== '=' && html[at] !== '>' && html[at] !== '/') at++
    if (at === nameStart) {
      at++
      continue
    }
    const name = html.slice(nameStart, at).toLowerCase()
    while (at < limit && SPACE.test(html[at])) at++
    let value = ''
    if (at < limit && html[at] === '=') {
      at++
      while (at < limit && SPACE.test(html[at])) at++
      if (at < limit && (html[at] === '"' || html[at] === "'")) {
        const quote = html[at++]
        const valueStart = at
        while (at < limit && html[at] !== quote) at++
        value = html.slice(valueStart, at)
        if (at < limit) at++
      } else {
        const valueStart = at
        while (at < limit && !SPACE.test(html[at]) && html[at] !== '>') at++
        value = html.slice(valueStart, at)
      }
    }
    if (!(name in attrs)) attrs[name] = value
  }
  return attrs
}

/**
 * Where the first `<head>` and `<html>` tags end, as the HTML parser finds them: outside comments, raw
 * text (a script's or a style's source, a title's or a textarea's text), quoted attribute values and a
 * `<template>`'s content. A `<head>` written inside one of those is text, and a prelude put there would
 * land in the page's own script or show as text (phone issue 4902, `Conduit/Views/Components/HTMLTagScan.swift`).
 * A `<template>`'s content is its own scope, and the HTML elements a start tag implicitly closes (`<p>` by a
 * block start, `<li>`/`<dd>`/`<dt>` by the next item or term) are closed before the following tag is read.
 * Nothing after a `<plaintext>` is a tag.
 */
export function scanTags(html: string): { head: number | null; html: number | null } {
  return scanPageTags(html, null)
}

// Electron treats CDATA directly under an integration point as a bogus comment. If the
// spec scan crossed one, check its insertion point under that interpretation too: a tag
// after the CDATA terminator could actually be inside a script started within the section.
function scanPageTags(html: string, verifyFrom: number | null): { head: number | null; html: number | null } {
  let crossedAmbiguousCDATA = false
  const found: { head: number | null; html: number | null } = { head: null, html: null }
  const count = html.length
  // The leading doctype is our mode proxy; we do not classify legacy public/system identifiers.
  const tableClosesParagraph = doctypeEnd(html) !== null
  // Use source positions, not stack lengths: a foreign ancestor may close during a template,
  // shrinking openHTML below its old floor. New entries can reuse indices, never source positions.
  const templates: { depth: number; start: number }[] = []
  const templateFloor = () => (templates.length ? templates[templates.length - 1].start : 0)
  // the open SVG, MathML and integration-point elements, innermost last: the top says whether content is HTML
  const nesting: { name: string; space: 'svg' | 'math' | 'html' }[] = []
  // how many of each name are on it, so a closing tag that matches none never searches it
  const nested = new Map<string, number>()
  // where the SVG or MathML <template>s stand on it: a `</template>` that closes none of them leaves the
  // stack as it is, so a run of them must not search it each time
  const foreignTemplates: number[] = []
  // HTML elements open outside foreign content, oldest first, with the nesting depth they belong to
  // Same-name links avoid walking the whole stack on unmatched closes or repeated head checks.
  const openHTML: { name: string; start: number; depth: number; previous: number | undefined }[] = []
  const lastHTML = new Map<string, number>()
  const dropLastHTML = () => {
    const entry = openHTML.pop()!
    if (entry.previous === undefined) lastHTML.delete(entry.name)
    else lastHTML.set(entry.name, entry.previous)
  }
  const pop = (depth: number) => {
    for (const entry of nesting.slice(depth)) nested.set(entry.name, (nested.get(entry.name) ?? 1) - 1)
    nesting.length = depth
    while (foreignTemplates.length && foreignTemplates[foreignTemplates.length - 1] >= depth) foreignTemplates.pop()
    while (openHTML.length && openHTML[openHTML.length - 1].depth > depth) dropLastHTML()
  }
  const push = (name: string, space: 'svg' | 'math' | 'html') => {
    nesting.push({ name, space })
    nested.set(name, (nested.get(name) ?? 0) + 1)
  }
  const atForeignElement = () => nesting.length > 0 && openHTML.at(-1)?.depth !== nesting.length
  const innermostHTMLDepth = () => nesting.findLastIndex(entry => entry.space === 'html') + 1
  const closeHTML = (name: string, depth: number) => {
    const index = lastHTML.get(name)
    if (index !== undefined && openHTML[index].start >= templateFloor() && openHTML[index].depth === depth) {
      while (openHTML.length > index) dropLastHTML()
    }
  }
  const hasOpenHTML = (name: string) => {
    const index = lastHTML.get(name)
    return index !== undefined && openHTML[index].start >= templateFloor()
  }
  // the parser's implied closes: a start tag drops the open element it ends and everything inside it, unless a
  // scoping or special element stands in between (the walk stays inside the current template's content)
  const closeImplied = (names: string[], depth: number, stop: Set<string>) => {
    // Look up the nearest target and intervening boundaries by name. Walking every open ancestor
    // for each block start makes a run of unclosed divs quadratic on the page-serving thread.
    let target = -1
    for (const name of names) target = Math.max(target, lastHTML.get(name) ?? -1)
    if (target < 0 || openHTML[target].start < templateFloor() || openHTML[target].depth !== depth) return
    for (const boundary of stop) {
      if ((lastHTML.get(boundary) ?? -1) > target) return
    }
    while (openHTML.length > target) dropLastHTML()
  }
  const atMathTextPoint = () => {
    if (nesting.length === 0) return false
    const top = nesting[nesting.length - 1]
    if (top.space !== 'html' || !MATH_TEXT_INTEGRATION.has(top.name)) return false
    return atForeignElement()
  }
  let at = 0
  while (at < count) {
    at = html.indexOf('<', at)
    if (at < 0) break
    if (html.startsWith('<!--', at)) {
      const end = commentEnd(html, at)
      if (end === null) break
      at = end
      continue
    }
    // in SVG or MathML a CDATA section is text up to its ]]>
    const integration = nesting.length > 0 && nesting[nesting.length - 1].space === 'html'
    if (atForeignElement() && html.startsWith('<![CDATA[', at) && !(integration && verifyFrom !== null)) {
      if (integration) crossedAmbiguousCDATA = true
      const close = html.indexOf(']]>', at + 9)
      if (close < 0) break
      at = close + 3
      continue
    }
    if (html[at + 1] === '!' || html[at + 1] === '?') {
      const close = html.indexOf('>', at + 2)
      if (close < 0) break
      at = close + 1
      continue
    }
    let cursor = at + 1
    let closing = false
    if (html[cursor] === '/') {
      cursor++
      if (/[a-z]/i.test(html[cursor] ?? '')) closing = true
      else {
        // `</` not before a letter (or `</>`) is a bogus comment up to its `>`, not markup
        const close = html.indexOf('>', cursor)
        if (close < 0) break
        at = close + 1
        continue
      }
    } else if (!/[a-z]/i.test(html[cursor] ?? '')) {
      at++
      continue
    }
    const nameStart = cursor
    while (!endsName(html, cursor)) cursor++
    const name = html.slice(nameStart, cursor).toLowerCase()
    const tagged = tagEnd(html, cursor)
    if (tagged === null) break
    const { end, selfClosing } = tagged
    const spaceBefore = nesting.length ? nesting[nesting.length - 1].space : 'html'
    const foreignBefore = spaceBefore !== 'html'
    const attrs =
      !closing &&
      ((name === 'font' && foreignBefore) || (name === 'annotation-xml' && spaceBefore === 'math'))
        ? tagAttributes(html, cursor, end)
        : {}
    // `</template>` closes a <template> of the SVG or MathML's own when no HTML element opened since stands
    // between, as any foreign end tag does, and the HTML template around it stays open
    const foreignTemplate = closing && name === 'template' ? (foreignTemplates.at(-1) ?? -1) : -1
    const closesForeignTemplate =
      foreignTemplate >= 0 && foreignTemplate >= Math.max(openHTML.at(-1)?.depth ?? 0, templates.at(-1)?.depth ?? 0)
    if (name === 'template' && !closesForeignTemplate) {
      if (!closing) {
        // HTML ignores the self-closing flag on <template/>; a foreign <template> is not an HTML template
        if (!foreignBefore) templates.push({ depth: nesting.length, start: at })
      } else {
        // `</template>` closes the parser's template scope wherever it stands: everything opened inside the
        // template goes, including SVG/MathML ancestors and their HTML integration points
        const frame = templates.pop()
        if (frame) {
          while (openHTML.length && openHTML[openHTML.length - 1].start >= frame.start) dropLastHTML()
          // closure of a foreign ancestor while the template was open can leave the stack shallower than the
          // frame's entry depth; restoring must never extend `nesting` past its current length
          pop(Math.min(frame.depth, nesting.length))
        }
      }
    }
    // a breakout tag ends the SVG or MathML it stands in, an end tag that closes an open HTML element too
    // (<p><svg>…</p> leaves it at </p>, <svg></span> stays in it)
    const fontBreakout =
      !closing &&
      foreignBefore &&
      name === 'font' &&
      (Object.prototype.hasOwnProperty.call(attrs, 'color') ||
        Object.prototype.hasOwnProperty.call(attrs, 'face') ||
        Object.prototype.hasOwnProperty.call(attrs, 'size'))
    if (
      foreignBefore &&
      ((!closing && (BREAKOUT.has(name) || fontBreakout)) ||
        (closing && ((ALWAYS_OPEN.has(name) && (name !== 'body' || templates.length === 0)) || (name !== 'template' && hasOpenHTML(name)))))
    ) {
      pop(innermostHTMLDepth())
    }
    // the element's own space decides raw text; its content's goes on the stack
    const space = nesting.length ? nesting[nesting.length - 1].space : 'html'
    const foreign = space !== 'html'
    // mglyph and malignmark inside a MathML text integration point are MathML elements, not HTML
    const mathTextForeign =
      !closing && space === 'html' && atMathTextPoint() && (name === 'mglyph' || name === 'malignmark')
    if (!foreign && !mathTextForeign) {
      const depth = nesting.length
      if (closing) {
        if (name === 'body' || name === 'html' || name === 'br') closeHTML('head', depth)
        // `</template>` restored its own scope above; closing an outer template's element from inside is ignored
        if (name !== 'template') closeHTML(name, depth)
      } else {
        if (name !== 'head' && name !== 'html' && !HEAD_CONTENT.has(name)) closeHTML('head', depth)
        // implied closes the parser applies before inserting the new element: a list item or term ends its
        // predecessor, and a block start (or one of those) ends an open paragraph in button scope
        if (name === 'li') closeImplied(['li'], depth, SPECIAL_STOP)
        else if (name === 'dd' || name === 'dt') closeImplied(['dd', 'dt'], depth, SPECIAL_STOP)
        if (P_CLOSE.has(name) || (name === 'table' && tableClosesParagraph) || name === 'li' || name === 'dd' || name === 'dt') {
          closeImplied(['p'], depth, BUTTON_SCOPE)
        }
        if (!VOID.has(name) && !FOREIGN.has(name) && !RAW_TEXT.has(name)) {
          lastHTML.set(name, openHTML.push({ name, start: at, depth, previous: lastHTML.get(name) }) - 1)
        }
      }
    }
    if (closing) {
      if ((nested.get(name) ?? 0) > 0 && (name !== 'template' || closesForeignTemplate)) {
        const open = nesting.findLastIndex(entry => entry.name === name)
        if (open >= 0) pop(open)
      }
    } else if (!selfClosing) {
      if (mathTextForeign) push(name, 'math')
      else if (FOREIGN.has(name)) push(name, name as 'svg' | 'math')
      else if (foreign && integrationPoint(name, space, attrs)) push(name, 'html')
      else if (foreign && name === 'template') {
        foreignTemplates.push(nesting.length)
        push(name, space)
      }
    }
    if (!closing && templates.length === 0 && nesting.length === 0 && !foreign && end >= (verifyFrom ?? 0)) {
      if (name === 'head' && found.head === null) found.head = end
      if (name === 'html' && found.html === null) found.html = end
    }
    if (found.head !== null) break
    if (!closing && !foreign && !mathTextForeign && name === 'plaintext') break
    if (!closing && !foreign && !mathTextForeign && RAW_TEXT.has(name)) {
      const close = name === 'script' ? scriptEnd(html, end) : rawTextEnd(html, end, name)
      if (close === null) break
      at = close
      continue
    }
    at = end
  }
  const insertion = found.head ?? found.html
  if (crossedAmbiguousCDATA && verifyFrom === null && insertion !== null) return scanPageTags(html, insertion)
  return found
}

/**
 * Where a tag whose name ends at `from` ends, past its `>`, as the parser reads its attributes: a quote
 * opens a value only as the value's first character, so `a='` in an unquoted value is text. `null` when
 * the tag is never closed.
 */
function tagEnd(html: string, from: number): { end: number; selfClosing: boolean } | null {
  // 'tag': names and the space between; 'value': past an `=`, before the value; 'unquoted': inside one
  let state: 'tag' | 'value' | 'unquoted' = 'tag'
  for (let cursor = from; cursor < html.length; cursor++) {
    const char = html[cursor]
    if (state === 'value') {
      if (SPACE.test(char)) continue
      if (char === '"' || char === "'") {
        const close = html.indexOf(char, cursor + 1)
        if (close < 0) return null
        cursor = close
        state = 'tag'
        continue
      }
      if (char === '>') return { end: cursor + 1, selfClosing: false }
      state = 'unquoted'
      continue
    }
    // a / right before the > outside a value closes the tag itself (x=a/> doesn't)
    if (char === '>') return { end: cursor + 1, selfClosing: state === 'tag' && cursor > from && html[cursor - 1] === '/' }
    if (state === 'unquoted') {
      if (SPACE.test(char)) state = 'tag'
    } else if (char === '=') {
      state = 'value'
    }
  }
  return null
}

/** Where an element's raw text that starts at `from` ends: its own closing tag (`</style>`, not `</styles`). */
function rawTextEnd(html: string, from: number, name: string): number | null {
  for (let at = html.indexOf('<', from); at >= 0; at = html.indexOf('<', at + 1)) {
    if (tagAt(html, at, name, true)) return at
  }
  return null
}

/**
 * Where a script's text that starts at `from` ends, as the parser's script states read it: after a
 * `<!--`, a `<script` starts a stretch where `</script>` only ends that stretch, until `-->` ends the
 * escape (the old way of hiding a `document.write('<script>…</script>')` from browsers without scripts).
 */
function scriptEnd(html: string, from: number): number | null {
  let state: 'data' | 'escaped' | 'double' = 'data'
  let dashes = 0
  for (let at = from; at < html.length; at++) {
    const char = html[at]
    if (state === 'data') {
      if (char !== '<') continue
      if (tagAt(html, at, 'script', true)) return at
      if (html.startsWith('<!--', at)) {
        state = 'escaped'
        dashes = 2
        at += 3
      }
      continue
    }
    if (char === '-') {
      dashes++
      continue
    }
    if (char === '>' && dashes >= 2) {
      state = 'data'
      dashes = 0
      continue
    }
    dashes = 0
    if (char !== '<') continue
    if (state === 'escaped') {
      if (tagAt(html, at, 'script', true)) return at
      if (tagAt(html, at, 'script', false)) {
        state = 'double'
        at += 'script'.length
      }
    } else if (tagAt(html, at, 'script', true)) {
      state = 'escaped'
      at += '/script'.length
    }
  }
  return null
}

/** Where a comment opened at `start` ends, as the parser closes it: `<!-->` and `<!--->` at once, else at the first `-->` or `--!>`. */
function commentEnd(html: string, start: number): number | null {
  const at = start + 4
  if (html[at] === '>') return at + 1
  if (html.startsWith('->', at)) return at + 2
  const close = /--!?>/g
  close.lastIndex = at
  const match = close.exec(html)
  return match ? match.index + match[0].length : null
}

/**
 * Where a leading doctype ends. Only a byte order mark, HTML whitespace and comments (bogus ones such as
 * `<?xml …?>` too) may precede it, read as `scanTags` reads them; a doctype after them still leads, and a
 * prelude put before it would turn a standards-mode page into a quirks-mode one (phone issue 4903). The
 * doctype ends at its first `>`, as the parser ends it even inside a quoted identifier.
 */
function doctypeEnd(html: string): number | null {
  let at = html.startsWith('\uFEFF') ? 1 : 0
  while (at < html.length) {
    if (SPACE.test(html[at])) {
      at++
      continue
    }
    if (html[at] !== '<') return null
    if (html.slice(at, at + 9).toLowerCase() === '<!doctype') {
      const close = html.indexOf('>', at + 9)
      return close < 0 ? null : close + 1
    }
    if (html.startsWith('<!--', at)) {
      const end = commentEnd(html, at)
      if (end === null) return null
      at = end
      continue
    }
    if (html[at + 1] === '/') {
      const next = at + 2
      if (/[a-z]/i.test(html[next] ?? '')) return null
      const close = html.indexOf('>', next)
      if (close < 0) return null
      at = close + 1
      continue
    }
    if (html[at + 1] === '!' || html[at + 1] === '?') {
      const close = html.indexOf('>', at + 2)
      if (close < 0) return null
      at = close + 1
      continue
    }
    return null
  }
  return null
}