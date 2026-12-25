// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  readBotBackgrounds,
  BACKGROUND_KEY,
  BLUR_MAX,
  DEFAULT_BACKGROUND,
  DIM_MAX,
  DIM_MIN,
  applyAnyway,
  applySaferShade,
  applyStoredBackground,
  backgroundReadability,
  backgroundStyle,
  dropMissingPicture,
  forgetBotBackground,
  isApplied,
  normalizeBackground,
  readBackground,
  readBotBackground,
  saferPick,
  saveBackground,
  saveBotBackground,
  setGradient,
  showBackgroundOf,
  setKind,
  setPicture,
  setSolid,
  swapGradient,
  TRANSLUCENT_FILLS,
  withoutPicture,
  type Background
} from '../src/renderer/src/state/background'

const solid = (color: string, mode: 'dark' | 'light' = 'dark'): Background => setKind(setSolid(DEFAULT_BACKGROUND, mode, color), 'solid')

beforeEach(() => {
  localStorage.clear()
  document.head.innerHTML = ''
})

describe('what is read from storage', () => {
  it('is the default for nothing, for text that is not JSON and for the wrong shape', () => {
    expect(readBackground()).toEqual(DEFAULT_BACKGROUND)
    localStorage.setItem(BACKGROUND_KEY, '{nope')
    expect(readBackground()).toEqual(DEFAULT_BACKGROUND)
    for (const wrong of ['null', '7', '[]', '"solid"']) expect(normalizeBackground(JSON.parse(wrong))).toEqual(DEFAULT_BACKGROUND)
  })

  it('keeps a good pick, and writes a hex in capitals', () => {
    const background = normalizeBackground({ kind: 'solid', solid: { dark: { color: '#1a2b3c' }, light: { color: '#ffffff' } } })
    expect(background.kind).toBe('solid')
    expect(background.solid.dark.color).toBe('#1A2B3C')
    expect(background.solid.light.color).toBe('#FFFFFF')
  })

  it('takes the default for a bad hex, a bad kind and values of the wrong type', () => {
    const background = normalizeBackground({
      kind: 'wallpaper',
      solid: { dark: { color: 'red' }, light: { color: '#12345' } },
      gradient: { dark: { from: '#GGGGGG', to: 42, angle: 'steep' } }
    })
    expect(background.kind).toBe('glow')
    expect(background.solid.dark.color).toBe(DEFAULT_BACKGROUND.solid.dark.color)
    expect(background.solid.light.color).toBe(DEFAULT_BACKGROUND.solid.light.color)
    expect(background.gradient.dark).toEqual(DEFAULT_BACKGROUND.gradient.dark)
  })

  it('holds numbers to their ranges', () => {
    const low = normalizeBackground({ gradient: { dark: { angle: -50 } }, picture: { dim: 5, blur: -3, v: -1, width: -4 } })
    expect(low.gradient.dark.angle).toBe(0)
    expect(low.picture).toMatchObject({ dim: DIM_MIN, blur: 0, v: 0, width: 0 })
    const high = normalizeBackground({ gradient: { dark: { angle: 999 } }, picture: { dim: 100, blur: 500 } })
    expect(high.gradient.dark.angle).toBe(360)
    expect(high.picture).toMatchObject({ dim: DIM_MAX, blur: BLUR_MAX })
    expect(normalizeBackground({ picture: { dim: Infinity, blur: NaN } }).picture).toMatchObject({ dim: 70, blur: 8 })
    expect(normalizeBackground({ picture: { dim: 41.6 } }).picture.dim).toBe(42)
  })

  it('takes "Apply anyway" only as true, and drops it from a pick that reads', () => {
    const bad = { color: '#5A6AC9', acceptedLowContrast: 'yes' }
    expect(normalizeBackground({ solid: { dark: bad } }).solid.dark.acceptedLowContrast).toBe(false)
    expect(normalizeBackground({ solid: { dark: { ...bad, acceptedLowContrast: true } } }).solid.dark.acceptedLowContrast).toBe(true)
    expect(normalizeBackground({ solid: { dark: { color: '#1D2540', acceptedLowContrast: true } } }).solid.dark.acceptedLowContrast).toBe(false)
  })

  it('writes nothing for the default and the choice for anything else, and reads it back', () => {
    saveBackground(DEFAULT_BACKGROUND)
    expect(localStorage.getItem(BACKGROUND_KEY)).toBeNull()
    const picked = solid('#0B0D12')
    saveBackground(picked)
    expect(JSON.parse(localStorage.getItem(BACKGROUND_KEY)!).kind).toBe('solid')
    expect(readBackground()).toEqual(picked)
  })
})

describe('Apply anyway', () => {
  const low = () => solid('#5A6AC9')

  it('keeps a low pick as it is and sets the flag for that mode only', () => {
    const background = applyAnyway(low(), 'dark')
    expect(background.solid.dark).toEqual({ color: '#5A6AC9', acceptedLowContrast: true })
    expect(background.solid.light.acceptedLowContrast).toBe(false)
  })

  it('sets nothing for a pick that already reads', () => {
    expect(applyAnyway(solid('#0B0D12'), 'dark').solid.dark.acceptedLowContrast).toBe(false)
  })

  it('is cleared by a change of color', () => {
    const accepted = applyAnyway(low(), 'dark')
    expect(setSolid(accepted, 'dark', '#5A6ACA').solid.dark.acceptedLowContrast).toBe(false)
  })

  it('is cleared when the pick reaches 4.5:1, by a safer shade or by choosing a safe color', () => {
    const accepted = applyAnyway(low(), 'dark')
    const safer = applySaferShade(accepted, 'dark')
    expect(backgroundReadability(safer, 'dark')!.worst).toBeGreaterThanOrEqual(4.5)
    expect(safer.solid.dark.acceptedLowContrast).toBe(false)
    expect(setSolid(accepted, 'dark', '#0B0D12').solid.dark.acceptedLowContrast).toBe(false)
  })

  it('is cleared for a gradient by a stop or by the angle', () => {
    let background = setKind(setGradient(DEFAULT_BACKGROUND, 'dark', { from: '#FFFFFF', to: '#EEEEEE' }), 'gradient')
    background = applyAnyway(background, 'dark')
    expect(background.gradient.dark.acceptedLowContrast).toBe(true)
    expect(setGradient(background, 'dark', { angle: 90 }).gradient.dark.acceptedLowContrast).toBe(false)
    expect(setGradient(background, 'dark', { to: '#EFEFEF' }).gradient.dark.acceptedLowContrast).toBe(false)
    expect(swapGradient(background, 'dark').gradient.dark.acceptedLowContrast).toBe(false)
    const swapped = swapGradient(setGradient(DEFAULT_BACKGROUND, 'dark', { from: '#101010', to: '#202020' }), 'dark')
    expect(swapped.gradient.dark).toMatchObject({ from: '#202020', to: '#101010' })
  })

  it('stays set when the same shade, preset or angle is picked again, and for a swap of equal stops', () => {
    const accepted = applyAnyway(low(), 'dark')
    const color = accepted.solid.dark.color
    expect(setSolid(accepted, 'dark', color.toLowerCase()).solid.dark.acceptedLowContrast).toBe(true)
    expect(isApplied(setSolid(accepted, 'dark', color), 'dark')).toBe(true)
    let gradient = setKind(setGradient(DEFAULT_BACKGROUND, 'dark', { from: '#FFFFFF', to: '#EEEEEE' }), 'gradient')
    gradient = applyAnyway(gradient, 'dark')
    const { from, to, angle } = gradient.gradient.dark
    expect(setGradient(gradient, 'dark', { from: from.toLowerCase(), to, angle }).gradient.dark.acceptedLowContrast).toBe(true)
    expect(setGradient(gradient, 'dark', { angle }).gradient.dark.acceptedLowContrast).toBe(true)
    expect(isApplied(setGradient(gradient, 'dark', { angle }), 'dark')).toBe(true)
    const flat = applyAnyway(setKind(setGradient(DEFAULT_BACKGROUND, 'dark', { from: '#FFFFFF', to: '#FFFFFF' }), 'gradient'), 'dark')
    expect(flat.gradient.dark.acceptedLowContrast).toBe(true)
    expect(swapGradient(flat, 'dark').gradient.dark.acceptedLowContrast).toBe(true)
  })

  it('stays set across a restart and a change of mode, and does not change the pick', () => {
    saveBackground(applyAnyway(low(), 'dark'))
    const after = readBackground()
    expect(after.solid.dark).toEqual({ color: '#5A6AC9', acceptedLowContrast: true })
    expect(isApplied(after, 'dark')).toBe(true)
  })
})

describe('what is drawn', () => {
  it('is nothing for glow, so theme.css and the profile glow stay as they are', () => {
    expect(backgroundStyle(DEFAULT_BACKGROUND)).toBe('')
    applyStoredBackground()
    expect(document.getElementById('conduit-background')!.textContent).toBe('')
  })

  it('replaces the canvas, and so the glow, and makes the surfaces solid, in the mode it is picked for', () => {
    const css = backgroundStyle(solid('#1D2540'))
    expect(css).toMatch(/prefers-color-scheme: dark\) \{ :root \{ --canvas: #1D2540;/)
    expect(css).toContain('body { background: #1D2540; }')
    for (const token of ['--bar', '--rail', '--list', '--composer', '--glass', '--glass-strong']) expect(css, token).toMatch(new RegExp(`${token}: #[0-9a-f]{6};`))
    expect(css).not.toContain('rgba(')
    expect(css).not.toContain('--glow')
  })

  it('makes the card fills (--surface, --surface-hover, --field, --code-bg) solid too, as the tint laid over --backdrop', () => {
    const dark = backgroundStyle(solid('#1D2540'))
    // 255 over #0b0d12 at 5%: (11 + 244 * .05, 13 + 242 * .05, 18 + 237 * .05) = (23, 25, 30).
    expect(dark).toContain('--surface: #17191e;')
    expect(dark).toMatch(/--surface-hover: #[0-9a-f]{6};/)
    expect(dark).toMatch(/--field: #[0-9a-f]{6};/)
    expect(dark).toMatch(/--code-bg: #[0-9a-f]{6};/)
    const light = backgroundStyle(setKind(setSolid(DEFAULT_BACKGROUND, 'light', '#E9EDF7'), 'solid'))
    // Black over #f5f5f7 at 4%: (245 * .96, 245 * .96, 247 * .96) = (235, 235, 237).
    expect(light).toContain('--surface: #ebebed;')
    for (const css of [dark, light]) expect(css).not.toMatch(/--(surface|field|code-bg)[a-z-]*: rgba/)
    const gradient = backgroundStyle(setKind(DEFAULT_BACKGROUND, 'gradient'))
    expect(gradient).toContain('--surface: #17191e;')
    expect(backgroundStyle(setKind(setPicture(DEFAULT_BACKGROUND, { v: 5 }), 'picture'))).toContain('--surface: #17191e;')
  })

  it('keeps the translucent fills it flattens the same as theme.css has them', () => {
    const css = readFileSync(join(__dirname, '../src/renderer/src/styles/theme.css'), 'utf8')
    const [dark, light] = css.split('@media (prefers-color-scheme: light)') as [string, string]
    for (const [mode, block] of [['dark', dark], ['light', light]] as const)
      for (const [name, [r, g, b, a]] of Object.entries(TRANSLUCENT_FILLS[mode])) {
        const found = new RegExp(`${name}:\\s*rgba\\((\\d+),\\s*(\\d+),\\s*(\\d+),\\s*([\\d.]+)\\)`).exec(block)
        expect(found, `${mode} ${name}`).not.toBeNull()
        expect(found!.slice(1).map(Number), `${mode} ${name}`).toEqual([r, g, b, a])
      }
  })

  it('gives the quick window a solid as its color, which its background-image cannot take', () => {
    expect(backgroundStyle(solid('#1D2540'))).toContain("html[data-window='quick'] .quick.started { background-color: #1D2540; }")
    expect(backgroundStyle(setKind(DEFAULT_BACKGROUND, 'gradient'))).not.toContain('.quick.started')
  })

  it('gives each mode its own pick, and leaves a mode whose pick is only previewed to the glow', () => {
    const both = setSolid(solid('#1D2540'), 'light', '#E9EDF7')
    const css = backgroundStyle(both)
    expect(css).toMatch(/prefers-color-scheme: dark\) \{ :root \{ --canvas: #1D2540;/)
    expect(css).toMatch(/prefers-color-scheme: light\) \{ :root \{ --canvas: #E9EDF7;/)
    const lightOnly = backgroundStyle(applyAnyway(solid('#8899BB', 'light'), 'light'))
    expect(lightOnly).toMatch(/prefers-color-scheme: light\) \{ :root \{ --canvas: #8899BB;/)
    const previewed = backgroundStyle(setSolid(both, 'dark', '#5A6AC9'))
    expect(previewed).not.toContain('prefers-color-scheme: dark')
    expect(previewed).toContain('prefers-color-scheme: light')
  })

  it('only previews a pick that does not read, until it is applied anyway or made safe', () => {
    const low = solid('#5A6AC9')
    expect(isApplied(low, 'dark')).toBe(false)
    expect(backgroundStyle(low)).not.toContain('#5A6AC9')
    expect(backgroundStyle(applyAnyway(low, 'dark'))).toContain('--canvas: #5A6AC9;')
    expect(backgroundStyle(applySaferShade(low, 'dark'))).toContain('--canvas:')
  })

  it('draws a gradient at its angle', () => {
    const css = backgroundStyle(setKind(DEFAULT_BACKGROUND, 'gradient'))
    expect(css).toContain('--canvas: linear-gradient(135deg, #2A1F4D, #1C3D5A);')
  })

  it('draws a picture as a blurred layer under the page with the canvas clear, once one is chosen', () => {
    expect(backgroundStyle(setKind(DEFAULT_BACKGROUND, 'picture'))).toBe('')
    const picture = setKind(setPicture(DEFAULT_BACKGROUND, { v: 5, dim: 60, blur: 12, bright: '#202020', dark: '#101010' }), 'picture')
    const css = backgroundStyle(picture)
    expect(css).toContain('--canvas: transparent;')
    expect(css).toContain('url("conduit-file://background/wallpaper.png?v=5")')
    expect(css).toContain('filter: blur(12px)')
    expect(css).toContain('opacity: 0.6')
    expect(css).toContain("html:not([data-window='quick'])")
  })

  it('leaves the picture to the main window: not the quick window, and not a docked frame, which would draw its own misaligned copy', () => {
    const picture = setKind(setPicture(DEFAULT_BACKGROUND, { v: 5 }), 'picture')
    const css = backgroundStyle(picture)
    expect(css).toContain("html:not([data-window='quick']):not([data-window='docked']) body::before")
    expect(css).toContain("html:not([data-window='quick']):not([data-window='docked']) body::after")
    document.head.innerHTML = `<style>${css.replace(/@media[^{]*\{/, '').replace(/\}\s*$/, '')}</style>`
    for (const [window, drawn] of [['', true], ['chat', true], ['quick', false], ['docked', false]] as const) {
      if (window) document.documentElement.dataset.window = window
      else delete document.documentElement.dataset.window
      expect(document.documentElement.matches("html:not([data-window='quick']):not([data-window='docked'])"), window).toBe(drawn)
    }
    delete document.documentElement.dataset.window
  })

  it('applies to the page', () => {
    saveBackground(solid('#0B0D12'))
    applyStoredBackground()
    expect(document.getElementById('conduit-background')!.textContent).toContain('--canvas: #0B0D12;')
  })
})

describe('the safer pick offered', () => {
  it('is a swatch and the ratio it reaches, at 4.5:1 or more', () => {
    const safe = saferPick(solid('#5A6AC9'), 'dark')!
    expect(safe.colors).toHaveLength(1)
    expect(safe.read.worst).toBeGreaterThanOrEqual(4.5)
    const gradient = saferPick(setKind(setGradient(DEFAULT_BACKGROUND, 'light', { from: '#202020', to: '#303030' }), 'gradient'), 'light')!
    expect(gradient.colors).toHaveLength(2)
    expect(gradient.read.worst).toBeGreaterThanOrEqual(4.5)
  })

  it('is nothing for glow or a picture', () => {
    expect(saferPick(DEFAULT_BACKGROUND, 'dark')).toBeNull()
    expect(saferPick(setKind(DEFAULT_BACKGROUND, 'picture'), 'dark')).toBeNull()
  })
})

describe('a picture whose copy is gone', () => {
  const picture = () => setKind(setPicture(setSolid(DEFAULT_BACKGROUND, 'dark', '#5A6ACA'), { v: 7, name: 'a.png', width: 10, height: 10 }), 'picture')
  const bridge = (conduit: unknown) => ((window as unknown as { conduit: unknown }).conduit = conduit)
  afterEach(() => bridge(undefined))

  it('goes back to glow with the picture fields reset, and keeps the solid and gradient picks', () => {
    const dropped = withoutPicture(picture())
    expect(dropped.kind).toBe('glow')
    expect(dropped.picture).toEqual(DEFAULT_BACKGROUND.picture)
    expect(dropped.solid.dark.color).toBe('#5A6ACA')
    expect(withoutPicture(setKind(picture(), 'solid')).kind).toBe('solid')
  })

  it('is dropped from storage and from the page when main says the copy is not there', async () => {
    saveBackground(picture())
    expect(document.getElementById('conduit-background')!.textContent).toContain('wallpaper.png')
    const has = vi.fn(async () => false)
    bridge({ hasBackground: has })
    expect(await dropMissingPicture()).toBe(true)
    expect(has).toHaveBeenCalledOnce()
    expect(readBackground().kind).toBe('glow')
    expect(readBackground().picture.v).toBe(0)
    expect(document.getElementById('conduit-background')!.textContent).toBe('')
  })

  it('is kept when the copy is there, when none was set, when main cannot answer, and where there is no such question', async () => {
    saveBackground(picture())
    bridge({ hasBackground: async () => true })
    expect(await dropMissingPicture()).toBe(false)
    bridge({ hasBackground: async () => Promise.reject(new Error('gone')) })
    expect(await dropMissingPicture()).toBe(false)
    bridge({})
    expect(await dropMissingPicture()).toBe(false)
    expect(readBackground().picture.v).toBe(7)
    localStorage.clear()
    const has = vi.fn(async () => false)
    bridge({ hasBackground: has })
    expect(await dropMissingPicture()).toBe(false)
    expect(has).not.toHaveBeenCalled()
  })

  it('leaves a picture another window chose while main was answering', async () => {
    saveBackground(picture())
    bridge({
      hasBackground: async () => {
        saveBackground(setKind(setPicture(readBackground(), { v: 9 }), 'picture'))
        return false
      }
    })
    expect(await dropMissingPicture()).toBe(false)
    expect(readBackground().picture.v).toBe(9)
  })
})

describe('a bot’s own background (desktop#1265)', () => {
  const HOST = 'https://hermes.example'
  const sheet = () => document.getElementById('conduit-background')!.textContent ?? ''
  const picture = () => setKind(setPicture(DEFAULT_BACKGROUND, { v: 7, name: 'a.png', width: 10, height: 10 }), 'picture')
  const bridge = (conduit: unknown) => ((window as unknown as { conduit: unknown }).conduit = conduit)
  afterEach(() => {
    showBackgroundOf(null, null)
    bridge(undefined)
  })

  it('a window shows its bot’s own pick, and the Everywhere one for a bot without one, for a room, and on another dashboard', () => {
    saveBackground(setSolid(setKind(DEFAULT_BACKGROUND, 'solid'), 'dark', '#223344'))
    saveBotBackground(HOST, 'atlas', setSolid(setKind(DEFAULT_BACKGROUND, 'solid'), 'dark', '#112233'))
    showBackgroundOf(HOST, 'atlas')
    expect(sheet()).toContain('#112233')
    showBackgroundOf(HOST, 'orion')
    expect(sheet()).toContain('#223344')
    showBackgroundOf(HOST, null)
    expect(sheet()).toContain('#223344')
    showBackgroundOf('https://other.example', 'atlas')
    expect(sheet()).toContain('#223344')
  })

  it('a bot left on Glow keeps the glow even with an Everywhere picture', async () => {
    saveBackground(picture())
    saveBotBackground(HOST, 'atlas', DEFAULT_BACKGROUND)
    showBackgroundOf(HOST, 'atlas')
    expect(sheet()).toBe('')
    showBackgroundOf(HOST, 'nova')
    await vi.waitFor(() => expect(sheet()).toContain('wallpaper.png'))
  })

  it('draws a bot’s picture from its own copy', async () => {
    saveBotBackground(HOST, 'atlas', setPicture(picture(), { v: 1234 }))
    showBackgroundOf(HOST, 'atlas')
    await vi.waitFor(() => expect(sheet()).toContain('conduit-file://background/bot-1234.png'))
    expect(sheet()).not.toContain('wallpaper.png')
  })

  it('drops a bot’s picture whose copy is gone, asking main by its version', async () => {
    saveBotBackground(HOST, 'atlas', setPicture(picture(), { v: 55 }))
    const has = vi.fn(async (v?: number) => v !== 55)
    bridge({ hasBackground: has })
    expect(await dropMissingPicture()).toBe(true)
    expect(has).toHaveBeenCalledWith(55)
    // The picture was its whole pick, so it shows the Everywhere one again.
    expect(readBotBackground(HOST, 'atlas')).toBeNull()
  })

  it('a bot that only kept a picture beside another kind keeps that kind, and the sweep keeps every named copy', async () => {
    saveBotBackground(HOST, 'atlas', { ...setPicture(picture(), { v: 56 }), kind: 'solid' })
    saveBotBackground(HOST, 'nova', setPicture(picture(), { v: 77 }))
    const prune = vi.fn(async () => undefined)
    bridge({ hasBackground: async (v?: number) => v !== 56, pruneBackgrounds: prune })
    expect(await dropMissingPicture()).toBe(true)
    expect(readBotBackground(HOST, 'atlas')?.kind).toBe('solid')
    expect(readBotBackground(HOST, 'atlas')?.picture.v).toBe(0)
    expect(prune).toHaveBeenCalledWith([77])
  })

  it('forgetting a bot removes its copy first, and keeps the pick if that fails', async () => {
    saveBotBackground(HOST, 'atlas', setPicture(picture(), { v: 66 }))
    bridge({ removeBackground: async () => Promise.reject(new Error('EBUSY')) })
    expect(await forgetBotBackground(HOST, 'atlas')).toBe(false)
    expect(readBotBackground(HOST, 'atlas')).not.toBeNull()
    const remove = vi.fn(async () => undefined)
    bridge({ removeBackground: remove })
    expect(await forgetBotBackground(HOST, 'atlas')).toBe(true)
    expect(remove).toHaveBeenCalledWith(66)
    expect(readBotBackground(HOST, 'atlas')).toBeNull()
  })

  it('a deleted bot drops its pick even when its copy can’t go yet, so the sweep can take it', async () => {
    saveBotBackground(HOST, 'atlas', setPicture(picture(), { v: 67 }))
    bridge({ removeBackground: async () => Promise.reject(new Error('EBUSY')) })
    expect(await forgetBotBackground(HOST, 'atlas', { deleted: true })).toBe(true)
    expect(readBotBackground(HOST, 'atlas')).toBeNull()
  })

  it('a default profile saved as Default is drawn for a chat with no profile', async () => {
    saveBotBackground(HOST, 'Default', setPicture(picture(), { v: 68 }))
    showBackgroundOf(HOST, 'default')
    await vi.waitFor(() => expect(sheet()).toContain('bot-68.png'))
  })

  it('a pick kept under another case is reset and replaced, not shadowed', async () => {
    saveBotBackground(HOST, 'Default', setPicture(picture(), { v: 69 }))
    const remove = vi.fn(async () => undefined)
    bridge({ removeBackground: remove })
    expect(await forgetBotBackground(HOST, 'default')).toBe(true)
    expect(remove).toHaveBeenCalledWith(69)
    expect(readBotBackground(HOST, 'Default')).toBeNull()
    saveBotBackground(HOST, 'Default', setPicture(picture(), { v: 70 }))
    saveBotBackground(HOST, 'default', setPicture(picture(), { v: 71 }))
    expect(Object.keys(readBotBackgrounds()[HOST])).toEqual(['default'])
    expect(readBotBackground(HOST, 'Default')?.picture.v).toBe(71)
  })

  it('Reset clears every case of a bot’s pick, and a bot named like an Object method has none', () => {
    localStorage.setItem('conduit.background.bots', JSON.stringify({ [HOST]: { Default: picture(), default: picture() } }))
    saveBotBackground(HOST, 'default', null)
    expect(readBotBackground(HOST, 'Default')).toBeNull()
    expect(readBotBackground(HOST, 'toString')).toBeNull()
  })
})

describe('switching to a bot with its own picture', () => {
  const HOST = 'https://hermes.example'
  const sheet = () => document.getElementById('conduit-background')!.textContent ?? ''
  const own = (v: number) => setKind(setPicture(DEFAULT_BACKGROUND, { v, name: 'a.png', width: 10, height: 10 }), 'picture')
  /** Pictures asked for, each landing or failing when the test says. */
  let asked: { src: string; land: () => void; fail: () => void }[]
  const settle = () => new Promise(done => setTimeout(done, 0))

  beforeEach(() => {
    asked = []
    vi.stubGlobal(
      'Image',
      class {
        src = ''
        decode() {
          return new Promise<void>((land, fail) => asked.push({ src: this.src, land, fail: () => fail(new Error('EncodingError')) }))
        }
      }
    )
    saveBotBackground(HOST, 'atlas', own(1))
    saveBotBackground(HOST, 'nova', own(2))
    saveBotBackground(HOST, 'forge', solid('#112233'))
    // What a launch draws, before any bot is shown.
    applyStoredBackground()
  })
  afterEach(() => {
    showBackgroundOf(null, null)
    delete document.documentElement.dataset.window
    vi.unstubAllGlobals()
  })

  it('keeps what the window shows until the picture can be drawn, so nothing goes blank in between', async () => {
    showBackgroundOf(HOST, 'forge')
    const before = sheet()
    expect(before).toContain('#112233')
    showBackgroundOf(HOST, 'atlas')
    expect(asked.map(a => a.src)).toEqual(['conduit-file://background/bot-1.png'])
    expect(sheet()).toBe(before)
    asked[0]!.land()
    await settle()
    expect(sheet()).toContain('bot-1.png')
    expect(sheet()).not.toContain('#112233')
  })

  it('goes from one bot’s picture to another’s the same way', async () => {
    showBackgroundOf(HOST, 'atlas')
    asked[0]!.land()
    await settle()
    showBackgroundOf(HOST, 'nova')
    expect(sheet()).toContain('bot-1.png')
    asked[1]!.land()
    await settle()
    expect(sheet()).toContain('bot-2.png')
    expect(sheet()).not.toContain('bot-1.png')
  })

  it('a picture that lands after another bot was opened is left out', async () => {
    showBackgroundOf(HOST, 'atlas')
    showBackgroundOf(HOST, 'nova')
    asked[1]!.land()
    await settle()
    asked[0]!.land()
    await settle()
    expect(sheet()).toContain('bot-2.png')
    showBackgroundOf(HOST, 'atlas')
    showBackgroundOf(HOST, 'forge')
    asked[2]!.land()
    await settle()
    expect(sheet()).toContain('#112233')
    expect(sheet()).not.toContain('.png')
  })

  it('solids, gradients and the glow still change at once', () => {
    showBackgroundOf(HOST, 'forge')
    expect(sheet()).toContain('#112233')
    showBackgroundOf(HOST, 'orion')
    expect(sheet()).toBe('')
    expect(asked).toEqual([])
  })

  it('a change to the picture already drawn shows at once, and one made while it loads is in what lands', async () => {
    showBackgroundOf(HOST, 'atlas')
    saveBotBackground(HOST, 'atlas', setPicture(own(1), { dim: 80 }))
    expect(asked).toHaveLength(1)
    asked[0]!.land()
    await settle()
    expect(sheet()).toContain('opacity: 0.8')
    saveBotBackground(HOST, 'atlas', setPicture(own(1), { dim: 40 }))
    expect(sheet()).toContain('opacity: 0.4')
    expect(asked).toHaveLength(1)
  })

  it('a picture that can’t be read doesn’t leave the last bot’s background up', async () => {
    showBackgroundOf(HOST, 'forge')
    showBackgroundOf(HOST, 'atlas')
    asked[0]!.fail()
    await settle()
    expect(sheet()).not.toContain('#112233')
    expect(sheet()).toContain('bot-1.png')
  })

  it('the first paint waits for nothing, nor does a window that draws no picture', () => {
    document.head.innerHTML = ''
    saveBackground(own(5))
    applyStoredBackground()
    expect(sheet()).toContain('wallpaper.png?v=5')
    document.documentElement.dataset.window = 'quick'
    saveBackground(own(6))
    expect(sheet()).toContain('wallpaper.png?v=6')
    expect(asked).toEqual([])
  })
})
