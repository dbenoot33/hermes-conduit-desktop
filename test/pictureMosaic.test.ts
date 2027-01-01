// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, describe, expect, it } from 'vitest'

// Paths the node typecheck doesn't follow: the renderer's, checked by tsconfig.web.json.
const picture = '../src/renderer/src/components/Picture.tsx'
const media = '../src/renderer/src/state/media.ts'
const markdown = '../src/renderer/src/components/Markdown.tsx'
const chatPicturesPath = '../src/renderer/src/state/chatPictures.ts'

type Source = { key: string; name: string; kept: () => string | null | undefined }
type PictureModule = {
  PictureViewerHost: (p: { children: unknown }) => null
  PictureMosaic: (p: { pictures: Source[] }) => null
  pictureFrom: (src: string, name: string) => Source
}

beforeEach(() => {
  Object.assign(window, { conduit: new Proxy({ platform: 'linux' } as Record<string, unknown>, { get: (t, k: string) => (k in t ? t[k] : () => () => {}) }) })
  document.body.innerHTML = ''
})

const pictures = (count: number, from: PictureModule['pictureFrom']) =>
  Array.from({ length: count }, (_, i) => from(`data:image/png;base64,${btoa(String(i))}`, `screen-0${i + 1}.png`))

async function mount(count: number) {
  const module = (await import(/* @vite-ignore */ picture)) as PictureModule
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  act(() => root.render(createElement(module.PictureViewerHost, null, createElement(module.PictureMosaic, { pictures: pictures(count, module.pictureFrom) }))))
  const key = (key: string) => act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })))
  return {
    host,
    tiles: () => [...host.querySelectorAll<HTMLButtonElement>('.picture-tile')],
    shown: () => host.querySelector('.picture-viewer-stage img')?.getAttribute('alt'),
    caption: () => host.querySelector('.picture-viewer-caption')?.textContent,
    grid: () => host.querySelector('.picture-grid'),
    key,
    unmount: () => act(() => root.unmount())
  }
}

describe("a message's pictures as a mosaic", () => {
  it('draws two, three and four as that many tiles in one group', async () => {
    for (const count of [2, 3, 4]) {
      const view = await mount(count)
      const mosaic = view.host.querySelector('.picture-mosaic')!
      expect(mosaic.getAttribute('data-count')).toBe(String(count))
      expect(mosaic.getAttribute('role')).toBe('group')
      expect(mosaic.getAttribute('aria-label')).toBe(`${count} pictures`)
      expect(view.tiles()).toHaveLength(count)
      expect(view.host.querySelector('.picture-tile-more')).toBeNull()
      view.unmount()
    }
  })

  it('past four shows 2 x 2, the fourth saying +N for itself and the rest, which opens the grid', async () => {
    const view = await mount(7)
    expect(view.tiles()).toHaveLength(4)
    expect(view.host.querySelector('.picture-tile-more')?.textContent).toBe('+4')
    expect(view.tiles()[3]!.getAttribute('aria-label')).toBe('screen-04.png, 4 more pictures')
    act(() => view.tiles()[3]!.click())
    expect(view.grid()?.getAttribute('aria-label')).toBe('7 pictures')
    expect(view.host.querySelectorAll('.picture-grid-tile')).toHaveLength(7)
    expect(view.host.querySelector('.picture-viewer')).toBeNull()
    // A picture in the grid opens the viewer there.
    act(() => view.host.querySelectorAll<HTMLButtonElement>('.picture-grid-tile')[5]!.click())
    expect(view.grid()).toBeNull()
    expect(view.shown()).toBe('screen-06.png')
    expect(view.caption()).toBe('screen-06.png · 6 of 7')
    view.unmount()
  })

  it('opens the viewer at a tile, paged with the arrows, the keys and the strip', async () => {
    const view = await mount(3)
    act(() => view.tiles()[1]!.click())
    expect(view.caption()).toBe('screen-02.png · 2 of 3')
    expect(view.host.querySelectorAll('.picture-thumb')).toHaveLength(3)
    expect(view.host.querySelector('.picture-thumb.current')?.getAttribute('aria-label')).toBe('screen-02.png')
    view.key('ArrowRight')
    expect(view.shown()).toBe('screen-03.png')
    // The last picture goes no further.
    view.key('ArrowRight')
    expect(view.shown()).toBe('screen-03.png')
    expect(view.host.querySelector('.picture-viewer-step.next')!.getAttribute('aria-disabled')).toBe('true')
    act(() => view.host.querySelector<HTMLButtonElement>('.picture-viewer-step.previous')!.click())
    expect(view.shown()).toBe('screen-02.png')
    act(() => view.host.querySelectorAll<HTMLButtonElement>('.picture-thumb')[0]!.click())
    expect(view.shown()).toBe('screen-01.png')
    expect(view.host.querySelector('.picture-viewer')).not.toBeNull()
    view.key('ArrowLeft')
    expect(view.shown()).toBe('screen-01.png')
    view.key('Escape')
    expect(view.host.querySelector('.picture-viewer')).toBeNull()
    view.unmount()
  })

  it("opens the grid from the viewer's All; Esc closes the grid, then the viewer", async () => {
    const view = await mount(5)
    act(() => view.tiles()[2]!.click())
    const all = view.host.querySelector<HTMLButtonElement>('.picture-viewer-all')!
    expect(all.textContent).toBe('All 5')
    act(() => all.click())
    expect(view.host.querySelectorAll('.picture-grid-tile')).toHaveLength(5)
    expect(view.host.querySelector('.picture-grid-tile.current')?.getAttribute('aria-label')).toBe('screen-03.png')
    // The arrows don't page the picture under the grid.
    view.key('ArrowRight')
    expect(view.shown()).toBe('screen-03.png')
    view.key('Escape')
    expect(view.grid()).toBeNull()
    expect(view.shown()).toBe('screen-03.png')
    view.key('Escape')
    expect(view.host.querySelector('.picture-viewer')).toBeNull()
    view.unmount()
  })
})

describe('pictures joined into one group', () => {
  it("joins a reply's MEDIA: pictures one after another, never across words or a file", async () => {
    const { joinReplyPictures, splitReply } = (await import(/* @vite-ignore */ media)) as {
      splitReply: (text: string) => unknown[]
      joinReplyPictures: (blocks: unknown[]) => { kind: string; paths?: { path: string; name: string }[] }[]
    }
    const parts = joinReplyPictures(
      splitReply('Both renders:\nMEDIA:/tmp/a.png\nMEDIA:/tmp/b.png\nAnd the log:\nMEDIA:/tmp/run.log\nMEDIA:/tmp/c.png')
    )
    expect(parts.map(p => p.kind)).toEqual(['markdown', 'pictures', 'markdown', 'media', 'media'])
    expect(parts[1]!.paths).toEqual([
      { path: '/tmp/a.png', name: 'a.png' },
      { path: '/tmp/b.png', name: 'b.png' }
    ])
  })

  it('takes a Markdown paragraph of pictures alone, two or more, and nothing else', async () => {
    const { paragraphPictures } = (await import(/* @vite-ignore */ markdown)) as {
      paragraphPictures: (node: unknown) => { src: string; name: string }[] | null
    }
    const img = (src: string, alt?: string) => ({ type: 'element', tagName: 'img', properties: { src, alt } })
    const br = { type: 'element', tagName: 'br' }
    const space = { type: 'text', value: '\n' }
    expect(paragraphPictures({ children: [img('https://a/1.png', 'one'), br, space, img('https://a/2.png')] })).toEqual([
      { src: 'https://a/1.png', name: 'one' },
      { src: 'https://a/2.png', name: 'Image' }
    ])
    expect(paragraphPictures({ children: [img('https://a/1.png')] })).toBeNull()
    expect(paragraphPictures({ children: [img('https://a/1.png'), { type: 'text', value: ' and ' }, img('https://a/2.png')] })).toBeNull()
    expect(paragraphPictures({ children: [img('https://a/1.png'), img('javascript:alert(1)')] })).toBeNull()
  })
})

describe("the chat's pictures, oldest first", () => {
  it('pages every picture of the chat from any of them, the opened one shown and ringed', async () => {
    const module = (await import(/* @vite-ignore */ picture)) as PictureModule & {
      PictureGallery: { Provider: unknown }
      PictureImage: (p: { src: string; name: string }) => null
    }
    const all = pictures(7, module.pictureFrom)
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    // A lone picture, then a message of six: the gallery lists all seven.
    act(() =>
      root.render(
        createElement(
          module.PictureViewerHost,
          null,
          createElement(
            module.PictureGallery.Provider as never,
            { value: () => all },
            createElement(module.PictureImage, { src: all[0]!.key, name: all[0]!.name }),
            createElement(module.PictureMosaic, { pictures: all.slice(1) })
          )
        )
      )
    )
    act(() => host.querySelectorAll<HTMLButtonElement>('.picture-tile')[1]!.click())
    expect(host.querySelector('.picture-viewer-caption')?.textContent).toBe('screen-03.png · 3 of 7')
    expect(host.querySelectorAll('.picture-thumb')).toHaveLength(7)
    act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })))
    act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })))
    expect(host.querySelector('.picture-viewer-stage img')?.getAttribute('alt')).toBe('screen-01.png')
    act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    // The "+N" opens the grid of all seven, its own picture ringed.
    act(() => host.querySelectorAll<HTMLButtonElement>('.picture-tile')[3]!.click())
    expect(host.querySelectorAll('.picture-grid-tile')).toHaveLength(7)
    expect(host.querySelector('.picture-grid-tile.current')?.getAttribute('aria-label')).toBe('screen-05.png')
    act(() => root.unmount())
  })

  it('lists attached pictures, MEDIA: pictures and Markdown pictures in the order the chat draws them', async () => {
    const { chatPictures } = (await import(/* @vite-ignore */ chatPicturesPath)) as {
      chatPictures: (items: unknown[]) => unknown[]
    }
    expect(
      chatPictures([
        { kind: 'user', key: 'u1', text: 'look', attachments: [{ kind: 'image', value: '/up/a.png' }, { kind: 'file', value: '/up/notes.txt' }] },
        { kind: 'assistant', key: 'a1', streaming: false, text: 'Here:\n![chart](https://x.test/c.png)\nMEDIA:/tmp/b.png\nMEDIA:/tmp/run.log' },
        { kind: 'tool', key: 't1' },
        { kind: 'user', key: 'u2', text: '', attachments: [{ kind: 'image', value: 'd.png', preview: 'data:image/png;base64,AQ' }] }
      ])
    ).toEqual([
      { kind: 'host', path: '/up/a.png', name: 'a.png' },
      { kind: 'here', src: 'https://x.test/c.png', name: 'chart' },
      { kind: 'host', path: '/tmp/b.png', name: 'b.png' },
      { kind: 'here', src: 'data:image/png;base64,AQ', name: 'd.png' }
    ])
  })

  it("leaves out code, a link's own picture, and reads a report's @image: lines", async () => {
    const { chatPictures } = (await import(/* @vite-ignore */ chatPicturesPath)) as { chatPictures: (items: unknown[]) => unknown[] }
    const reply = [
      'Write `![x](https://x.test/inline.png)` for a picture:',
      '```md',
      '![fenced](https://x.test/fenced.png)',
      '```',
      '[![T3](https://x.test/icon.png) Open in T3](https://x.test/t3)',
      '[![badge](https://x.test/badge.png)](https://x.test/ci)',
      '[See ![chart](https://x.test/linked.png) here](https://x.test/report)',
      '```',
      '``` not a closer',
      '![inside](https://x.test/inside.png)',
      '```',
      '> ```',
      '> ![quoted](https://x.test/quoted.png)',
      '> ```',
      '![kept](https://x.test/kept.png)'
    ].join('\n')
    expect(
      chatPictures([
        { kind: 'assistant', key: 'a1', streaming: false, text: reply },
        { kind: 'cron', key: 'c1', report: 'Done.\n@image:/tmp/chart.png' }
      ])
    ).toEqual([
      { kind: 'here', src: 'https://x.test/kept.png', name: 'kept' },
      { kind: 'host', path: '/tmp/chart.png', name: 'chart.png' }
    ])
  })

  it("includes a handoff note's pictures in the chat gallery, in the order the chat draws them", async () => {
    const { chatPictures } = (await import(/* @vite-ignore */ chatPicturesPath)) as { chatPictures: (items: unknown[]) => unknown[] }
    expect(
      chatPictures([
        { kind: 'assistant', key: 'a1', streaming: false, text: 'First:\nMEDIA:/tmp/first.png' },
        {
          kind: 'handoff',
          key: 'h1',
          title: 'Conduit handoff from Nahida · one-way, no reply asked for',
          body: 'Look:\n\n![handoff chart](https://x.test/h.png)\n\n@image:/tmp/hand-off.png',
          isReceipt: false
        },
        { kind: 'result', key: 'r1', ref: 'W1', body: 'Done:\n\n![result chart](https://x.test/r.png)\n\nMEDIA:/tmp/result.png' },
        { kind: 'cron', key: 'c1', report: '@image:/tmp/report.png' }
      ])
    ).toEqual([
      { kind: 'host', path: '/tmp/first.png', name: 'first.png' },
      { kind: 'here', src: 'https://x.test/h.png', name: 'handoff chart' },
      { kind: 'host', path: '/tmp/hand-off.png', name: 'hand-off.png' },
      { kind: 'here', src: 'https://x.test/r.png', name: 'result chart' },
      { kind: 'host', path: '/tmp/result.png', name: 'result.png' },
      { kind: 'host', path: '/tmp/report.png', name: 'report.png' }
    ])
  })

  it('reads a strip thumbnail only once it comes into view', async () => {
    const watched: { element: Element; fire: () => void }[] = []
    class Observer {
      constructor(private callback: IntersectionObserverCallback) {}
      observe(element: Element) {
        watched.push({ element, fire: () => this.callback([{ isIntersecting: true } as IntersectionObserverEntry], this as never) })
      }
      disconnect() {}
    }
    const was = (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver
    Object.assign(globalThis, { IntersectionObserver: Observer })
    try {
      const module = (await import(/* @vite-ignore */ picture)) as PictureModule
      let reads = 0
      const lazy = Array.from({ length: 5 }, (_, i) => ({
        key: `host:${i}`,
        name: `p${i}.png`,
        kept: () => undefined,
        read: () => {
          reads++
          return Promise.resolve(`data:image/png;base64,${i}`)
        }
      }))
      const host = document.createElement('div')
      document.body.append(host)
      const root = createRoot(host)
      act(() => root.render(createElement(module.PictureViewerHost, null, createElement(module.PictureMosaic, { pictures: lazy }))))
      await act(async () => host.querySelectorAll<HTMLButtonElement>('.picture-tile')[0]!.click())
      const before = reads
      const thumb = watched.find(w => w.element.getAttribute('aria-label') === 'p4.png')!
      await act(async () => thumb.fire())
      expect(reads).toBe(before + 1)
      act(() => root.unmount())
    } finally {
      Object.assign(globalThis, { IntersectionObserver: was })
    }
  })

  it('does not collect progress notes as reply pictures', async () => {
    const { chatPictures } = (await import(/* @vite-ignore */ chatPicturesPath)) as { chatPictures: (items: unknown[]) => unknown[] }
    expect(chatPictures([{ kind: 'assistant', key: 'note', commentaryOf: 'row-2', text: '![draft](https://x.test/draft.png)' }])).toEqual([])
  })

  it('reads a stray bracket in the paragraph as text, not as an open link', async () => {
    const { chatPictures } = (await import(/* @vite-ignore */ chatPicturesPath)) as { chatPictures: (items: unknown[]) => unknown[] }
    const reply = 'See [note and ![stray](https://x.test/stray.png) beside a ] bracket.'
    expect(chatPictures([{ kind: 'assistant', key: 'a1', streaming: false, text: reply }])).toEqual([
      { kind: 'here', src: 'https://x.test/stray.png', name: 'stray' }
    ])
  })

  it('reads escaped brackets as text, so a picture between them is not taken for a link', async () => {
    const { chatPictures } = (await import(/* @vite-ignore */ chatPicturesPath)) as { chatPictures: (items: unknown[]) => unknown[] }
    const reply = '\\[![escaped](https://x.test/escaped.png)\\](not a link)'
    expect(chatPictures([{ kind: 'assistant', key: 'a1', streaming: false, text: reply }])).toEqual([
      { kind: 'here', src: 'https://x.test/escaped.png', name: 'escaped' }
    ])
  })

  it('keeps a quoted fence line inside a top-level fence, where the transcript draws code', async () => {
    const { chatPictures } = (await import(/* @vite-ignore */ chatPicturesPath)) as { chatPictures: (items: unknown[]) => unknown[] }
    const reply = ['```', '> ```', '![inside](https://x.test/inside.png)', '```', '![last](https://x.test/last.png)'].join('\n')
    expect(chatPictures([{ kind: 'assistant', key: 'a1', streaming: false, text: reply }])).toEqual([
      { kind: 'here', src: 'https://x.test/last.png', name: 'last' }
    ])
  })

  it('reads a picture written as a reference, which the transcript draws as a picture', async () => {
    const { chatPictures } = (await import(/* @vite-ignore */ chatPicturesPath)) as { chatPictures: (items: unknown[]) => unknown[] }
    expect(
      chatPictures([{ kind: 'assistant', key: 'a1', streaming: false, text: 'A chart:\n\n![chart][c]\n\n[c]: https://x.test/ref.png' }])
    ).toEqual([{ kind: 'here', src: 'https://x.test/ref.png', name: 'chart' }])
  })

  it('resolves a repeated definition to the first address, the one the transcript draws', async () => {
    const { chatPictures } = (await import(/* @vite-ignore */ chatPicturesPath)) as { chatPictures: (items: unknown[]) => unknown[] }
    const reply = ['![chart][c]', '', '[c]: https://x.test/first.png', '[c]: https://x.test/second.png'].join('\n')
    expect(chatPictures([{ kind: 'assistant', key: 'a1', streaming: false, text: reply }])).toEqual([
      { kind: 'here', src: 'https://x.test/first.png', name: 'chart' }
    ])
  })

  it('draws no <img> for a web address thumbnail until it comes into view', async () => {
    const watched: { element: Element; fire: () => void }[] = []
    class Observer {
      constructor(private callback: IntersectionObserverCallback) {}
      observe(element: Element) {
        watched.push({ element, fire: () => this.callback([{ isIntersecting: true } as IntersectionObserverEntry], this as never) })
      }
      disconnect() {}
    }
    const was = (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver
    Object.assign(globalThis, { IntersectionObserver: Observer })
    try {
      const module = (await import(/* @vite-ignore */ picture)) as PictureModule
      // A web address is already here (`kept`), unlike a host file read through the dashboard.
      const web = ['one', 'two', 'three'].map((name, i) => ({
        key: `https://x.test/${i + 1}.png`,
        name,
        kept: () => `https://x.test/${i + 1}.png`
      }))
      const host = document.createElement('div')
      document.body.append(host)
      const root = createRoot(host)
      act(() => root.render(createElement(module.PictureViewerHost, null, createElement(module.PictureMosaic, { pictures: web }))))
      await act(async () => host.querySelectorAll<HTMLButtonElement>('.picture-tile')[0]!.click())
      const thumb = watched.find(w => w.element.getAttribute('aria-label') === 'three')!.element
      expect(thumb.querySelector('img')).toBeNull()
      await act(async () => watched.find(w => w.element === thumb)!.fire())
      expect(thumb.querySelector('img')?.getAttribute('src')).toBe('https://x.test/3.png')
      act(() => root.unmount())
    } finally {
      Object.assign(globalThis, { IntersectionObserver: was })
    }
  })

  it('opens a picture its gallery lacks (a reply still streaming) with its own message', async () => {
    const { placePicture, pictureFrom } = (await import(/* @vite-ignore */ picture)) as PictureModule & {
      placePicture: (g: Source[], i: number, all?: Source[]) => { pictures: Source[]; index: number }
    }
    const group = [pictureFrom('data:a', 'a'), pictureFrom('data:b', 'b')]
    expect(placePicture(group, 1, [pictureFrom('data:z', 'z')])).toEqual({ pictures: group, index: 1 })
    const placed = placePicture(group, 1, [pictureFrom('data:z', 'z'), ...group, pictureFrom('data:b', 'b again')])
    expect(placed.index).toBe(2)
    // Each picture once, where it first shows.
    expect(placed.pictures.map(p => p.name)).toEqual(['z', 'a', 'b'])
  })
})
