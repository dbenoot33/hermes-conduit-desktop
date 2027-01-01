import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { describe, expect, it } from 'vitest'

const renderer = join(__dirname, '../src/renderer/src')

function files(dir: string, ext: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return files(path, ext)
    return path.endsWith(ext) ? [path] : []
  })
}

// The main window's stylesheets (main.tsx, TerminalTabs.tsx and the guest screens'); the Studio window styles every button itself (studio/studio.css).
const css = ['theme.css', 'app.css', 'plugins.css', 'terminalTabs.css', 'guest.css'].map(name => readFileSync(join(renderer, 'styles', name), 'utf8')).join('\n')
const mainWindow = files(renderer, '.tsx').filter(path => !path.startsWith(join(renderer, 'studio') + sep))
const named = (path: string) => relative(renderer, path).split(sep).join('/')
// A class that leads a compound selector (.link of .link.danger) or qualifies a button (button.ghost), not one that only qualifies another class (the danger of .link.danger) or is ruled out (:not(.on)).
const defined = new Set([...css.matchAll(/(?:^|[\s,>+~]|:(?:is|where)\(|(?<![\w-])button)\.([A-Za-z_][\w-]*)/gm)].map(match => match[1]))

function rule(selector: string): string {
  const at = css.indexOf(`\n${selector} {`)
  expect(at, selector).toBeGreaterThan(-1)
  return css.slice(at, css.indexOf('}', at))
}

describe('buttons draw in the app’s styles', () => {
  it('keeps Live Pages card backgrounds on the plugin palette in either system appearance', () => {
    // A single-palette plugin can supply white text even in light mode.
    // Include overrides nested in media queries as well as the base rule.
    const backgrounds = [...css.matchAll(/[^{}]*\.live-page-row\b[^{}]*\{([^{}]*)\}/g)]
      .flatMap(([, body]) => [...body!.matchAll(/\bbackground(?:-color)?:\s*([^;}]+)/g)].map(match => match[1]!.trim()))
    expect(backgrounds).toContain('var(--surface)')
    for (const color of backgrounds) expect(color).toMatch(/^(?:transparent|var\(--[\w-]+\))$/)
  })

  // Inbox, its feeds and Live Pages once used iconbtn and btn, which no stylesheet defined, so Chromium drew grey boxes.
  it('gives every button with a written class list at least one class a stylesheet defines', () => {
    const bare: string[] = []
    for (const path of mainWindow) {
      const source = readFileSync(path, 'utf8')
      for (const match of source.matchAll(/<(?:button|HeldButton)\b(?:[^>]|=>)*?\sclassName="([^"]+)"/gs)) {
        const classes = match[1].split(/\s+/).filter(Boolean)
        if (!classes.some(name => defined.has(name))) bare.push(`${named(path)}: ${match[1]}`)
      }
    }
    expect(bare).toEqual([])
  })

  it('gives a button whose classes are worked out a defined class in what it can be', () => {
    const bare: string[] = []
    for (const path of mainWindow) {
      const source = readFileSync(path, 'utf8')
      for (const match of source.matchAll(/<(?:button|HeldButton)\b(?:[^>]|=>)*?\sclassName=\{((?:[^{}]|\{[^{}]*\})*)\}/gs)) {
        // A class passed in from outside (className={className}) is the caller's to check.
        if (/\bclassName\b/.test(match[1])) continue
        const written = [...match[1].matchAll(/'([^']*)'|"([^"]*)"|`((?:[^`$]|\$\{[^}]*\})*)`/g)].flatMap(literal =>
          (literal[1] ?? literal[2] ?? literal[3].replace(/\$\{[^}]*\}/g, ' ')).split(/\s+/)
        )
        if (!written.some(Boolean)) continue
        if (!written.some(name => defined.has(name))) bare.push(`${named(path)}: ${match[1]}`)
      }
    }
    expect(bare).toEqual([])
  })

  // A button with no class draws as Chromium's grey box unless a rule styles it through its parent:
  // a menu's items, a segmented control's or a tab strip's (role or aria-pressed), and these, each styled by its parent.
  const styledByParent: Record<string, number> = {
    'App.tsx': 2, // .banner button
    'components/AskDashboard.tsx': 2, // .dashboard-choice li button
    'components/BoardView.tsx': 5, // .shown-table, .shown-person-actions button
    'components/CallCards.tsx': 1, // .screen-card button
    'components/DeviceReports.tsx': 3, // .banner button
    'components/HeldButton.tsx': 1, // takes its class from where it's drawn, checked there
    'components/KanbanBoard.tsx': 1, // .lane-folded button
    'components/ModelVisibilityEditor.tsx': 2 // .visibility-all button
  }

  it('gives a button with no class one only where its parent styles it', () => {
    const counts: Record<string, number> = {}
    for (const path of mainWindow) {
      const source = readFileSync(path, 'utf8')
      for (const match of source.matchAll(/<(?:button|HeldButton)\b((?:[^>]|=>)*?)>/gs)) {
        if (/className|role=|aria-pressed|aria-selected/.test(match[1])) continue
        const name = named(path)
        counts[name] = (counts[name] ?? 0) + 1
      }
    }
    expect(counts).toEqual(styledByParent)
  })

  it('makes a filled button the size of the pill beside it, so a Save matches its Cancel', () => {
    const primary = rule('.primary')
    const secondary = rule('.secondary')
    for (const property of ['height', 'padding', 'border-radius', 'font-size']) {
      const value = (block: string) => block.match(new RegExp(`\\n\\s*${property}:\\s*([^;]+);`))?.[1]
      expect(value(primary), property).toBe(value(secondary))
    }
  })

  it('dims a disabled round or pill button', () => {
    // One held while its answer is sent (HeldButton) keeps the keyboard and looks the same.
    for (const held of [':disabled,', "[aria-disabled='true']"]) {
      expect(css).toContain(`\n.round${held}`)
      expect(css).toContain(`\n.secondary${held}`)
    }
    expect(rule(".round[aria-disabled='true']")).toContain('opacity: 0.5')
    expect(rule(".secondary[aria-disabled='true']")).toContain('opacity: 0.5')
  })
})
