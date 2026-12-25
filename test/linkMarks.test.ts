// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { faviconFailed, faviconUrl, fileType, forgetFailedFavicons } from '../src/renderer/src/state/linkMarks'

const testGlobals = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
testGlobals.IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root | undefined

beforeEach(() => {
  forgetFailedFavicons()
  host = document.createElement('div')
  document.body.append(host)
})

afterEach(() => {
  if (root) act(() => root!.unmount())
  root = undefined
  host.remove()
})

async function render(text: string, openFile?: (path: string) => void, menu: (path: string, at?: { x: number; y: number }) => void = () => undefined) {
  // The node typecheck cannot follow renderer JSX and aliases; Vite resolves this renderer boundary.
  const path = '../src/renderer/src/components/Markdown.tsx'
  const { Markdown, FileLinks } = (await import(/* @vite-ignore */ path)) as { Markdown: unknown; FileLinks: { Provider: unknown } }
  root = createRoot(host)
  act(() => root!.render(createElement(FileLinks.Provider as never, { value: openFile ? { open: openFile, menu } : null } as never, createElement(Markdown as never, { text } as never))))
}

describe('a site’s icon for a link', () => {
  it('is the favicon at the site’s own root, for an https link to a named host', () => {
    expect(faviconUrl('https://example.com/a/b?c=1#d')).toBe('https://example.com/favicon.ico')
    expect(faviconUrl('https://docs.example.com:8443/x')).toBe('https://docs.example.com:8443/favicon.ico')
  })

  it('is none for anything else', () => {
    for (const href of [
      undefined,
      '',
      'not a link',
      'http://example.com/',
      'mailto:a@example.com',
      'conduit://session/abc',
      'https://localhost/x',
      'https://192.168.1.4/x',
      'https://[::1]/x',
      'https://nas.local/x',
      'https://nas.local./x',
      'https://localhost./x',
      'https://hermes.internal/x',
      'https://user:secret@example.com/x'
    ])
      expect([href, faviconUrl(href)]).toEqual([href, null])
  })

  it('is not asked again of a host whose icon failed', () => {
    faviconFailed('https://example.com/a')
    expect(faviconUrl('https://example.com/other')).toBeNull()
    expect(faviconUrl('https://example.com./other')).toBeNull()
    expect(faviconUrl('https://example.org/')).toBe('https://example.org/favicon.ico')
  })
})

describe('a file’s type from its name', () => {
  it('is its extension in capitals, with the type’s name where it has one', () => {
    expect(fileType('src/app.ts')).toEqual({ label: 'TS', name: 'TypeScript' })
    expect(fileType('C:\\site\\Index.HTML')).toEqual({ label: 'HTML', name: 'HTML' })
    expect(fileType('~/notes.md')).toEqual({ label: 'MD', name: 'Markdown' })
    expect(fileType('data.parquet')).toBeNull()
    expect(fileType('build.zig')).toEqual({ label: 'ZIG', name: 'ZIG' })
    expect(fileType('archive.tar.gz')).toEqual({ label: 'GZ', name: 'GZ' })
  })

  it('is none for a folder, a name without a type, a dotfile and a version', () => {
    for (const path of ['docs/', 'a/b/c', 'Makefile', '.env', '/etc/hosts', 'release-1.2', '', 'a.b c']) expect([path, fileType(path)]).toEqual([path, null])
  })
})

describe('a reply’s marks', () => {
  it('draws a link’s icon before its words, and drops it when it fails', async () => {
    await render('See [the docs](https://example.com/docs) and [here](http://plain.example/).')
    const links = [...host.querySelectorAll('a')]
    const icon = links[0]!.querySelector<HTMLImageElement>('img.link-favicon')
    expect(icon?.getAttribute('src')).toBe('https://example.com/favicon.ico')
    expect(icon?.getAttribute('referrerpolicy')).toBe('no-referrer')
    expect(icon?.getAttribute('alt')).toBe('')
    expect(links[0]!.textContent).toBe('the docs')
    expect(links[1]!.querySelector('img')).toBeNull()
    act(() => icon!.dispatchEvent(new Event('error')))
    expect(host.querySelector('img.link-favicon')).toBeNull()
    expect(faviconUrl('https://example.com/elsewhere')).toBeNull()
  })

  it('shows a link’s own icon’s alt text when the icon won’t load (issue 3485)', async () => {
    await render('[![T3](https://app.t3.codes/favicon-32x32.png) Open in T3](https://app.t3.codes/threads/abc)')
    const icon = host.querySelector<HTMLImageElement>('a img.link-icon')
    expect(icon?.getAttribute('loading')).toBe('lazy')
    expect(host.querySelector('img.link-favicon')).toBeNull()
    act(() => icon!.dispatchEvent(new Event('error')))
    expect(host.querySelector('a img')).toBeNull()
    expect(host.querySelector('a')!.textContent).toBe('T3 Open in T3')
  })

  it('keeps the site’s icon when the link’s own picture is refused', async () => {
    await render('[![](javascript:alert(1)) Open in T3](https://example.com/t3)')
    expect(host.querySelector('img.link-favicon')?.getAttribute('src')).toBe('https://example.com/favicon.ico')
    expect(host.querySelector('img.link-icon')).toBeNull()
  })

  it('draws a file’s type beside its name, whether or not it opens', async () => {
    await render('Edit `src/app.ts`, not `owner/repo` or `docs/`.')
    const codes = [...host.querySelectorAll('code')]
    expect(codes.map(code => code.querySelector('.file-type')?.textContent ?? null)).toEqual(['TS', null, null])
    expect(codes[0]!.querySelector('.file-type')?.getAttribute('title')).toBe('TypeScript')
    expect(codes[0]!.className).toBe('')
    act(() => root!.unmount())
    root = undefined
    const opened: string[] = []
    await render('Edit `src/app.ts`.', path => opened.push(path))
    const link = host.querySelector<HTMLElement>('code.file-link')!
    expect(link.querySelector('.file-type')?.textContent).toBe('TS')
    expect(link.getAttribute('title')).toBe('src/app.ts')
    act(() => link.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    expect(opened).toEqual(['src/app.ts'])
  })

  it('opens a path link’s menu on a right-click and from the keyboard (desktop issue 686)', async () => {
    const menus: { path: string; at?: { x: number; y: number } }[] = []
    await render('See `.agents/skills/x/`.', () => undefined, (path, at) => menus.push({ path, at }))
    const link = host.querySelector<HTMLElement>('code.file-link')!
    const right = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
    act(() => link.dispatchEvent(right))
    expect(right.defaultPrevented).toBe(true)
    act(() => link.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true })))
    act(() => link.dispatchEvent(new KeyboardEvent('keydown', { key: 'ContextMenu', bubbles: true })))
    expect(menus.map(m => [m.path, m.at === undefined])).toEqual([
      ['.agents/skills/x/', true],
      ['.agents/skills/x/', false],
      ['.agents/skills/x/', false]
    ])
  })

  it('leaves a code block’s code alone', async () => {
    await render('```\nsrc/app.ts\n```')
    expect(host.querySelector('.file-type')).toBeNull()
  })
})

describe('a link that names a file on the host', () => {
  it('opens the Folder at it, as a path in code does, never the browser (issue 1809)', async () => {
    const opened: string[] = []
    await render('See [the design](docs/design.md) and [the site](https://example.com/docs).', path => opened.push(path))
    const links = [...host.querySelectorAll('a')]
    expect(links.map(a => a.getAttribute('target'))).toEqual([null, '_blank'])
    expect(links[0]!.className).toBe('file-link')
    expect(links[0]!.getAttribute('href')).toBe('docs/design.md')
    expect(links[0]!.getAttribute('title')).toBe('docs/design.md')
    expect(links[0]!.textContent).toBe('the design')
    act(() => links[0]!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })))
    expect(opened).toEqual(['docs/design.md'])
    // The site beside it keeps its own icon and opens as before.
    expect(links[1]!.querySelector('img.link-favicon')?.getAttribute('src')).toBe('https://example.com/favicon.ico')
  })

  it('reads a file:// URL of this computer as the path it holds', async () => {
    const opened: string[] = []
    await render('[the report](file:///Users/me/report.xlsx)', path => opened.push(path))
    const link = host.querySelector<HTMLElement>('a.file-link')!
    expect(link.getAttribute('href')).toBe('file:///Users/me/report.xlsx')
    expect(link.getAttribute('title')).toBe('/Users/me/report.xlsx')
    act(() => link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })))
    expect(opened).toEqual(['/Users/me/report.xlsx'])
  })

  it('offers the path’s menu on a right-click and from the keyboard', async () => {
    const menus: { path: string; at?: { x: number; y: number } }[] = []
    await render('See [the design](docs/design.md).', () => undefined, (path, at) => menus.push({ path, at }))
    const link = host.querySelector<HTMLElement>('a.file-link')!
    const right = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
    act(() => link.dispatchEvent(right))
    expect(right.defaultPrevented).toBe(true)
    act(() => link.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true })))
    expect(menus.map(m => [m.path, m.at === undefined])).toEqual([
      ['docs/design.md', true],
      ['docs/design.md', false]
    ])
  })

  it('stays the link it was where there is no Folder to open it in', async () => {
    await render('See [the design](docs/design.md).')
    const link = host.querySelector('a')!
    expect(link.className).toBe('')
    expect(link.getAttribute('target')).toBe('_blank')
  })

  it('draws a picture beside a file link’s words as its icon, not full size', async () => {
    await render('[![T3](https://example.com/favicon.png) Open the design](docs/design.md)', () => undefined)
    const link = host.querySelector('a.file-link')!
    expect(link.querySelector('img.link-icon')?.getAttribute('alt')).toBe('T3')
    expect(link.textContent).toBe(' Open the design')
  })

  it('reads a picture at a path on the host as its alt text, never from disk (issue 1809)', async () => {
    await render('![the shot](file:///Users/me/shot.png) and ![a web picture](https://example.com/a.png)')
    expect(host.querySelector('img')?.getAttribute('src')).toBe('https://example.com/a.png')
    expect(host.querySelector('.reply-picture img')?.getAttribute('src')).toBe('https://example.com/a.png')
    expect(host.textContent).toContain('the shot')
  })

  it('reads a relative picture with an unlisted type as its alt text too, never an image from this computer', async () => {
    await render('![the scan](scans/scan.bmp) and ![the other](shot.tiff) and ![decorated](scans/scan.bmp?v=2)')
    expect(host.querySelector('img')).toBeNull()
    expect(host.textContent).toContain('the scan')
    expect(host.textContent).toContain('the other')
    expect(host.textContent).toContain('decorated')
  })
})

describe('a site’s icon on the dark window', () => {
  const css = readFileSync(join(__dirname, '../src/renderer/src/styles/app.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const inMedia = (scheme: 'dark' | 'light') =>
    new RegExp(`@media \\(prefers-color-scheme: ${scheme}\\) \\{\\s*\\.link-favicon \\{([^}]*)\\}`).exec(css)?.[1] ?? ''

  it('gets a light halo on the dark window, so an icon drawn in its own near-black (GitHub’s octocat) reads, while a near-white one stays as it is', () => {
    const dark = inMedia('dark')
    expect(dark).toMatch(/filter: drop-shadow\(1px 0 0 rgba\(255, 255, 255, 0\.9\)\)/)
    expect(dark).toMatch(/drop-shadow\(0 -1px 0 rgba\(255, 255, 255, 0\.9\)\)/)
    // No chip, no size change: the icon keeps its 14 px and the text's line stays put.
    expect(dark).not.toMatch(/background:|width:|height:|padding:|border-radius:/)
  })

  it('gets a dark halo on the light window, so an icon drawn in near-white (PyPI’s cube) reads too', () => {
    const light = inMedia('light')
    expect(light).toMatch(/filter: drop-shadow\(0 0 0\.5px rgba\(0, 0, 0, 0\.7\)\)/)
    expect(light).toMatch(/drop-shadow\(0 0 2px rgba\(0, 0, 0, 0\.35\)\)/)
  })

  it('keeps its bare self in your own message’s gold bubble, where either ink reads, and not in a room’s person bubble on the window’s surface', () => {
    expect(css).toMatch(/\.user \.md-bubble \.link-favicon \{\s*filter: none;\s*\}/)
    // Nothing weaker resets the halo: a person bubble (`.md-bubble.person-bubble`, no `.user`) keeps it.
    expect(css).not.toMatch(/(?<!\.user )\.md-bubble \.link-favicon \{[^}]*filter: none/)
    expect(css).toMatch(/\.link-favicon \{[^}]*width: 14px;[^}]*height: 14px;[^}]*vertical-align: -2px;/)
  })
})
