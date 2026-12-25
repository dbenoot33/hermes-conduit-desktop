/**
 * Tailwind's utility classes for what Hermes Desktop plugins draw. Hermes
 * Desktop is built with Tailwind, and a plugin (loaded uncompiled) styles
 * itself with its class names; Conduit has no Tailwind, so the classes a
 * plugin's elements carry are compiled here as they appear, and kept inside
 * the plugin's own surface (`@scope`): Conduit's elements never match them.
 *
 * Loaded only once a plugin is on, since the compiler is not small.
 */
import { compile } from 'tailwindcss'
import bundledPreflight from 'tailwindcss/preflight.css?raw'
import bundledTheme from 'tailwindcss/theme.css?raw'

/** Where a plugin draws: its page, and any other place a plugin's piece is mounted. */
export const SURFACES = ".hp-page, .hp-surface, [data-radix-popper-content-wrapper], [data-slot='dialog-overlay'], [data-slot='dialog-content']"

/**
 * Hermes Desktop's semantic colours (its shadcn names), standing for
 * Conduit's. `inline`, so a utility reads Conduit's variable where it is
 * used and follows the theme and the accent.
 */
const INPUT = `
@layer theme, base, utilities;
@import "tailwindcss/theme.css" layer(theme);
@import "tailwindcss/preflight.css" layer(base);
/* A bare \`border\` draws a hairline, as in Hermes Desktop, not a line in the text colour. */
@layer base {
  *, ::after, ::before, ::backdrop, ::file-selector-button {
    border-color: var(--color-border, currentColor);
  }
}
@layer utilities {
  @tailwind utilities;
}
@theme inline {
  --color-background: var(--menu);
  --color-foreground: var(--text);
  --color-card: var(--surface);
  --color-card-foreground: var(--text);
  --color-popover: var(--menu);
  --color-popover-foreground: var(--text);
  --color-primary: var(--accent-fill);
  --color-primary-foreground: var(--accent-ink);
  --color-secondary: var(--surface-hover);
  --color-secondary-foreground: var(--text);
  --color-muted: var(--surface);
  --color-muted-foreground: var(--text-3);
  --color-accent: var(--surface-hover);
  --color-accent-foreground: var(--text);
  --color-destructive: var(--danger);
  --color-border: var(--line-strong);
  --color-input: var(--line-strong);
  --color-ring: var(--accent);
  --font-sans: var(--font);
  --font-mono: var(--mono);
  --color-destructive-foreground: var(--accent-ink);
  --color-midground: var(--accent);
  --color-midground-foreground: var(--accent-ink);
  /* Hermes Desktop's own shadows, which its controls name (src/vendor/hermes-ui). */
  --shadow-nous:
    0 0.125rem 0.25rem -0.125rem color-mix(in srgb, #000 7%, transparent),
    0 0.5rem 0.75rem -0.375rem color-mix(in srgb, #000 6%, transparent),
    0 1.25rem 1.75rem -0.875rem color-mix(in srgb, #000 6%, transparent);
  --stroke-nous: color-mix(in srgb, currentColor 8%, transparent);
}
@theme {
  /* Tailwind's loops, stepped on Conduit's beat like its own (state/motionBeat.ts): a step between keyframes is a 30th of a second. */
  --animate-spin: spin 1s steps(30) infinite;
  --animate-ping: ping 0.8s steps(18) infinite;
  --animate-pulse: pulse 2s steps(30) infinite;
  --animate-bounce: bounce 1s steps(15) infinite;
  /* Tailwind's own bounce eases inside its keyframes, which would undo the steps. */
  @keyframes bounce {
    0%, 100% { transform: translateY(-25%); }
    50% { transform: none; }
  }
}
/* As Hermes Desktop sets them: hover without the pointer media query, and its short-window variant. */
@custom-variant hover (&:hover);
@custom-variant compact (@media (max-height: 768px));
@utility row-hover {
  cursor: pointer;
  transition: color 100ms ease-out, background-color 100ms ease-out;
  &:hover {
    background-color: var(--ui-row-hover-background);
    transition: none;
  }
}
/* FadeScroll's edge fade, without Hermes' scroll-driven progress: the edges stay sharp, the list scrolls the same. */
@utility scroll-fade-y {
  --scroll-fade-size: 1.25rem;
  --scroll-fade-pad: 0px;
}
`

/** The top-level rules of a stylesheet, each whole: split at depth 0, with strings, comments and escapes stepped over. */
export function topLevelRules(css: string): string[] {
  const rules: string[] = []
  let depth = 0
  let from = 0
  for (let at = 0; at < css.length; at++) {
    const char = css[at]
    // An escaped character in a class name (`.\[\&_svg\:not\(\[class\*\=\'size-\'\]\)\]`) opens no string and no block.
    if (char === '\\') at++
    else if (char === '/' && css[at + 1] === '*') {
      const close = css.indexOf('*/', at + 2)
      at = close < 0 ? css.length : close + 1
    } else if (char === '"' || char === "'") {
      at++
      while (at < css.length && css[at] !== char) at += css[at] === '\\' ? 2 : 1
    } else if (char === '{') depth++
    else if (char === '}') {
      depth--
      if (depth === 0) {
        rules.push(css.slice(from, at + 1).trim())
        from = at + 1
      }
    } else if (char === ';' && depth === 0) {
      rules.push(css.slice(from, at + 1).trim())
      from = at + 1
    }
  }
  const rest = css.slice(from).trim()
  if (rest) rules.push(rest)
  return rules.filter(Boolean)
}

/**
 * Tailwind's output, kept to the plugin surfaces. `@property` and
 * `@keyframes` can only stand at the top, so they stay there: a property's
 * name is Tailwind's own (`--tw-…`), and a keyframes' name (`pulse`, `spin`)
 * is given a prefix here, since Conduit has animations of those names and
 * the later sheet would win everywhere. Everything else goes inside
 * `@scope`, with the theme's variables set on the surface in place of the
 * document.
 *
 * Tailwind's layers are taken off. Conduit's own rules are in no layer, and
 * a rule in no layer beats every layered one, so `button { font: inherit }`
 * would undo a plugin's `text-xs`. Without them the usual order holds: a
 * class beats an element, and this sheet is the later one.
 *
 * A rule inside `@scope` reaches what is under the surface, never the
 * surface itself, and some surfaces carry classes of their own (a dialog's
 * panel is one). So each rule is written a second time for the surface.
 */
/** Put before the name of each of Tailwind's keyframes, so none replaces one of Conduit's. */
export const KEYFRAMES_PREFIX = 'hp-tw-'

/** The rules of a sheet with each `@layer name { … }` opened up, in order; a bare `@layer a, b;` is dropped. */
export function withoutLayers(css: string): string[] {
  return topLevelRules(css).flatMap(whole => {
    // Tailwind's banner comment stands before the first rule.
    const rule = whole.replace(/^(?:\/\*[^]*?\*\/\s*)+/, '')
    if (!rule) return []
    if (/^@layer\s+[\w\s,.-]+;$/.test(rule)) return []
    const block = /^@layer\s+[\w.-]+\s*\{/.exec(rule)
    return block ? withoutLayers(rule.slice(block[0].length, rule.lastIndexOf('}'))) : [rule]
  })
}

/** The same rule for the surface itself: `.flex { … }` as `&:is(.flex) { … }`, to stand inside `:where(:scope)`. */
function forTheSurface(rule: string): string | null {
  if (rule.startsWith('@')) return null
  const open = rule.indexOf('{')
  if (open < 0) return null
  const selector = rule.slice(0, open).trim()
  // The theme's variables are already set on the surface, and a pseudo-element can't stand in `:is()`.
  if (!selector || selector.includes(':scope')) return null
  return `&:is(${selector}) ${rule.slice(open)}`
}

export function scopeToSurfaces(css: string, surfaces = SURFACES): string {
  const top: string[] = []
  const inside: string[] = []
  const rules = withoutLayers(css)
  const frames = rules.map(rule => /^@keyframes\s+([\w-]+)/.exec(rule)?.[1]).filter((name): name is string => !!name)
  // Where an animation is named: `animation`, `animation-name`, and the theme's `--animate-*` values.
  // The declaration is taken whole, so every name in `animation: pulse 1s, spin 2s` is prefixed, not just the first.
  const declarations = frames.length ? new RegExp(`((?:animation(?:-name)?|--animate-[\\w-]+)\\s*:)([^;{}]*)`, 'g') : null
  const names = frames.length ? new RegExp(`(?<![\\w-])(${frames.join('|')})(?![\\w-])`, 'g') : null
  for (const rule of rules) {
    if (/^@keyframes\b/.test(rule)) top.push(rule.replace(/^@keyframes\s+/, `$&${KEYFRAMES_PREFIX}`))
    else if (/^@(property|font-face)\b/.test(rule)) top.push(rule)
    else {
      const scoped = rule.replace(/:root,\s*:host/g, ':scope').replace(/(^|[\s,{])(?::root|:host)(?=[\s,{])/g, '$1:scope')
      inside.push(
        declarations && names
          ? scoped.replace(declarations, (_whole, head: string, value: string) => `${head}${value.replace(names, `${KEYFRAMES_PREFIX}$1`)}`)
          : scoped
      )
    }
  }
  const onSurface = inside.map(forTheSurface).filter((rule): rule is string => !!rule)
  const scope = `@scope (${surfaces.split(',').map(each => each.trim()).join(', ')})`
  return `${top.join('\n')}\n${scope} {\n${inside.join('\n')}\n:where(:scope) {\n${onSurface.join('\n')}\n}\n}\n`
}

type Compiler = { build(candidates: string[]): string }

/** A compiler over Tailwind's default theme and its reset (the texts of tailwindcss/theme.css and preflight.css). */
export function createCompiler(theme: string, preflight = ''): Promise<Compiler> {
  return compile(INPUT, {
    base: '/',
    loadStylesheet: async id => ({ path: id, base: '/', content: id.includes('preflight') ? preflight : theme })
  })
}

let compiler: Promise<Compiler> | null = null

/** The stylesheet for these class names, scoped to the plugin surfaces. */
export async function stylesFor(classes: Iterable<string>, using?: Promise<Compiler>): Promise<string> {
  const built = using ?? (compiler ??= createCompiler(bundledTheme, bundledPreflight))
  return scopeToSurfaces((await built).build([...classes]))
}

const seen = new Set<string>()
let sheet: HTMLStyleElement | null = null
let observer: MutationObserver | null = null
let pending = false
/** Goes up at each stop, so a build that was out when plugins stopped writes nothing. */
let runs = 0

function collect(root: ParentNode): boolean {
  let grew = false
  const take = (element: Element) => {
    for (const name of element.classList) {
      if (!seen.has(name)) {
        seen.add(name)
        grew = true
      }
    }
  }
  for (const surface of root.querySelectorAll(SURFACES)) {
    take(surface)
    for (const element of surface.querySelectorAll('[class]')) take(element)
  }
  return grew
}

function schedule(): void {
  if (pending) return
  pending = true
  queueMicrotask(() => {
    pending = false
    if (!collect(document)) return
    const run = runs
    void stylesFor(seen).then(
      css => {
        // Stopped while this was building: the styles are not wanted any more.
        if (run !== runs || !observer) return
        if (!sheet) {
          sheet = document.createElement('style')
          sheet.dataset.hermesPlugins = 'tailwind'
          document.head.append(sheet)
        }
        sheet.textContent = css
      },
      error => console.error('[plugins] Tailwind could not build the plugin styles', error)
    )
  })
}

/** Starts styling what plugins draw. Called once a plugin is on; calling it again does nothing. */
export function startPluginStyles(): void {
  if (observer || typeof document === 'undefined') return
  observer = new MutationObserver(schedule)
  observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] })
  schedule()
}

/** Stops, and drops the styles: the last plugin was turned off. */
export function stopPluginStyles(): void {
  runs++
  observer?.disconnect()
  observer = null
  sheet?.remove()
  sheet = null
  seen.clear()
}
