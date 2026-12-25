import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { contrast, parseHex, type RGB } from '../src/renderer/src/state/appearance'

const read = (path: string) => readFileSync(join(__dirname, '../src/renderer/src', path), 'utf8')
const app = read('styles/app.css')
const theme = read('styles/theme.css')
const [dark, light] = theme.split('@media (prefers-color-scheme: light)') as [string, string]

type RGBA = [number, number, number, number]

// A theme.css custom property as a color: hex or rgba().
function token(block: string, name: string): RGBA {
  const value = new RegExp(`--${name}:\\s*([^;]+);`).exec(block)?.[1]?.trim()
  expect(value, `--${name}`).toBeDefined()
  const hex = /^#([0-9a-f]{6})$/i.exec(value!)
  if (hex) return [...parseHex(`#${hex[1]}`), 1] as RGBA
  const rgba = /^rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)$/.exec(value!)
  expect(rgba, `--${name} = ${value}`).not.toBeNull()
  return [Number(rgba![1]) / 255, Number(rgba![2]) / 255, Number(rgba![3]) / 255, Number(rgba![4])]
}

// A rule's declarations, by property.
function rule(selector: string): Record<string, string> {
  const at = app.indexOf(`\n${selector} {`)
  expect(at, selector).toBeGreaterThan(-1)
  const block = app.slice(at, app.indexOf('}', at))
  return Object.fromEntries([...block.matchAll(/([a-z-]+):\s*([^;]+);/g)].map(match => [match[1], match[2]!.trim()]))
}

// The value an element paints for one property: var(--name) in the theme, composited over what is already painted.
function paint(block: string, value: string, under: RGB): RGB {
  const name = /^var\(--([\w-]+)\)$/.exec(value)?.[1]
  expect(name, value).toBeDefined()
  const [r, g, b, a] = token(block, name!)
  return [r * a + under[0] * (1 - a), g * a + under[1] * (1 - a), b * a + under[2] * (1 - a)]
}

describe('a call’s round buttons', () => {
  // The muted microphone and the Ask before sending switch get `voice-call-round on`.
  // --surface is a translucent fill wash: as the on state's ink the icon vanished into
  // the button's own background in both themes (about 1:1).
  it('keep the on state’s icon readable on the button in dark and light', () => {
    const on = rule('.voice-call-round.on')
    expect(on.background).toBeDefined()
    expect(on.color).toBeDefined()
    for (const [mode, block] of [['dark', dark], ['light', light]] as const) {
      const page = token(block, 'backdrop')
      const background = paint(block, on.background!, [page[0], page[1], page[2]])
      const ink = paint(block, on.color!, background)
      expect(contrast(ink, background), mode).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('keep the unmuted button’s icon readable in dark and light', () => {
    const base = rule('.voice-call-round')
    for (const [mode, block] of [['dark', dark], ['light', light]] as const) {
      const page = token(block, 'backdrop')
      const card = [page[0], page[1], page[2]] as RGB
      const background = paint(block, base.background!, card)
      const ink = paint(block, base.color!, background)
      expect(contrast(ink, background), mode).toBeGreaterThanOrEqual(4.5)
    }
  })
})
