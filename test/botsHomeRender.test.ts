import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeAll, describe, expect, it } from 'vitest'

beforeAll(() => {
  const store = new Map<string, string>()
  Object.assign(globalThis, {
    window: Object.assign(globalThis.window ?? {}, { conduit: new Proxy({ platform: 'linux' } as Record<string, unknown>, { get: (t, k: string) => (k in t ? t[k] : () => () => {}) }), addEventListener() {}, removeEventListener() {} }),
    localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) }
  })
})

const bot = (name: string) => ({ name, hasAvatar: false })

describe("Bots' group chats in a combined group (desktop#231)", () => {
  it("show this host's copies and another host's rooms while this host's rooms aren't read", async () => {
    // A path the node typecheck doesn't follow: the component is the renderer's, checked by tsconfig.web.json.
    const path = '../src/renderer/src/components/BotsHome.tsx'
    const { BotsHome } = (await import(/* @vite-ignore */ path)) as { BotsHome: unknown }
    const copy = {
      id: 'link1\u0000c1',
      roomId: 'c1',
      name: 'Copy room',
      link: 'link1',
      from: 'Sam',
      members: [{ memberId: 'nahida' }],
      yours: [{ memberId: 'nahida', profile: 'nahida' }],
      justMe: false,
      status: 'started',
      reason: null,
      working: false,
      activity: [],
      lastSeq: 1,
      updatedAt: 1,
      out: {}
    }
    const html = renderToStaticMarkup(
      createElement(BotsHome as never, {
        bots: [bot('nahida')],
        error: null,
        runningProfiles: new Set(),
        rooms: null,
        canStartRooms: true,
        onOpen: () => {},
        onOpenRoom: () => {},
        onCreateRoom: async () => ({}),
        copies: [copy],
        otherBots: [{ host: 'https://far', bot: bot('furina') }],
        otherRoomsAfter: [{ host: 'https://far', kind: 'room', room: { roomId: 'r9', name: 'Far room', members: [{ memberId: 'furina', profile: 'furina' }] } }],
        side: {}
      } as never)
    )
    expect(html).toContain('Copy room')
    expect(html).toContain('Far room')
    // The far room's tile draws its host's bot.
    const far = html.slice(html.indexOf('Far room') - 2000, html.indexOf('Far room'))
    expect(far).toMatch(/room-faces/)
    expect(far.slice(far.lastIndexOf('room-faces'))).toContain('bot-avatar')
  })

  it('draws the « (Hide Sidebar) only where it can hide', async () => {
    const path = '../src/renderer/src/components/BotsHome.tsx'
    const { BotsHome } = (await import(/* @vite-ignore */ path)) as { BotsHome: unknown }
    const props = { bots: [bot('nahida')], error: null, runningProfiles: new Set(), rooms: [], canStartRooms: true, onOpen: () => {}, onOpenRoom: () => {}, onCreateRoom: async () => ({}), side: { openRoomId: 'r1' } }
    expect(renderToStaticMarkup(createElement(BotsHome as never, { ...props, onHide: () => {} } as never))).toContain('hide-list')
    expect(renderToStaticMarkup(createElement(BotsHome as never, props as never))).not.toContain('hide-list')
  })

  it("draws the window's kept group chat draft, so leaving Bots and coming back keeps it (desktop#336)", async () => {
    const path = '../src/renderer/src/components/BotsHome.tsx'
    const { BotsHome } = (await import(/* @vite-ignore */ path)) as { BotsHome: unknown }
    const props = { bots: [bot('nahida'), bot('furina')], error: null, runningProfiles: new Set(), rooms: [], canStartRooms: true, onOpen: () => {}, onOpenRoom: () => {}, onCreateRoom: async () => ({}), side: {} }
    const draft = { roomId: 'r1', members: ['nahida'], name: 'Trip planning', busy: false }
    const kept = renderToStaticMarkup(createElement(BotsHome as never, { ...props, draft, onDraft: () => {} } as never))
    expect(kept).toContain('room-draft')
    expect(kept).toContain('Trip planning')
    // No draft kept: none drawn, and without the window's, the list starts with none of its own.
    expect(renderToStaticMarkup(createElement(BotsHome as never, { ...props, draft: null, onDraft: () => {} } as never))).not.toContain('room-draft')
    expect(renderToStaticMarkup(createElement(BotsHome as never, props as never))).not.toContain('room-draft')
  })
})


describe('the Bots screen search', () => {
  it('draws a search field in the header', async () => {
    const path = '../src/renderer/src/components/BotsHome.tsx'
    const { BotsHome } = (await import(/* @vite-ignore */ path)) as { BotsHome: unknown }
    const html = renderToStaticMarkup(createElement(BotsHome as never, {
      bots: [bot('nahida')], error: null, runningProfiles: new Set(), rooms: [], canStartRooms: true,
      onOpen: () => {}, onOpenRoom: () => {}, onCreateRoom: async () => ({}), side: {}
    } as never))
    expect(html).toContain('bot-side-search')
    expect(html).toContain('Search agents')
  })
})


describe('a category holding only group chats', () => {
  it('keeps its rooms visible with no search', async () => {
    const path = '../src/renderer/src/components/BotsHome.tsx'
    const { BotsHome } = (await import(/* @vite-ignore */ path)) as { BotsHome: unknown }
    const room = { roomId: 'r1', name: 'Standup', members: [{ memberId: 'nahida', profile: 'nahida' }] }
    const html = renderToStaticMarkup(createElement(BotsHome as never, {
      bots: [], error: null, runningProfiles: new Set(), rooms: [room], canStartRooms: true,
      onOpen: () => {}, onOpenRoom: () => {}, onCreateRoom: async () => ({}), side: {},
      categories: { order: ['Meetings'], rooms: { r1: 'Meetings' }, setOrder: () => {}, file: async () => null }
    } as never))
    expect(html).toContain('Meetings')
    expect(html).toContain('Standup')
  })
})

it('uses one trimmed searching flag for the bot list', () => {
  const source = readFileSync(new URL('../src/renderer/src/components/BotsHome.tsx', import.meta.url), 'utf8')
  expect(source).toContain('const searching = !!botQuery.trim();')
  expect(source).not.toMatch(/!botQuery &&|\{botQuery &&|aria-expanded=\{showHidden \|\| !!botQuery\}/)
})

describe('Pinned bots band (hermes-conduit#3728, desktop#1088)', () => {
  const render = async (bots: { name: string; title: string; pinned: boolean; hasAvatar: boolean }[]) => {
    const path = '../src/renderer/src/components/BotsHome.tsx'
    const { BotsHome } = (await import(/* @vite-ignore */ path)) as { BotsHome: unknown }
    return renderToStaticMarkup(
      createElement(BotsHome as never, {
        bots,
        error: null,
        runningProfiles: new Set(),
        rooms: null,
        canStartRooms: true,
        onOpen: () => {},
        onOpenRoom: () => {},
        onCreateRoom: async () => ({}),
        side: {}
      } as never)
    )
  }
  const pinnedBot = (name: string, pinned: boolean) => ({ name, title: name, pinned, hasAvatar: false })

  it('draws the pinned bots as tiles in their own band, then All bots as rows', async () => {
    const html = await render([pinnedBot('atlas', true), pinnedBot('ledger', false), pinnedBot('quill', false)])
    const band = html.slice(html.indexOf('bot-side-pins'), html.indexOf('All agents'))
    expect(band).toContain('bot-side-bot bot-side-pin')
    expect(band).toContain('atlas')
    expect(band).not.toContain('ledger')
    expect(html.slice(html.indexOf('All agents'))).toContain('ledger')
    // Only a pinned face's middle starts a room, so a tile let go on the rest of it moves there.
    expect(band).toContain('bot-side-face-core')
    expect(html.slice(html.indexOf('All agents'))).not.toContain('bot-side-face-core')
  })

  it('steps Move Earlier and Move Later within a bot\'s own part, never across the band', () => {
    const source = readFileSync(new URL('../src/renderer/src/components/BotsHome.tsx', import.meta.url), 'utf8')
    expect(source).toContain('const part = band ? (pinnedKeys.has(key) ? band.pinned : band.rest).map((tile) => tile.key) : shownKeys;')
    expect(source).toContain('const among = stepLine(key, (sections ?? []).map((section) => section.items.map((tile) => tile.key)), part);')
    expect(source).toContain('const next = neighbour(among, key, by);')
  })

  it('draws no band with none pinned or every one', async () => {
    for (const pinned of [false, true]) {
      const html = await render([pinnedBot('atlas', pinned), pinnedBot('ledger', pinned)])
      expect(html).not.toContain('bot-side-pins')
      expect(html).not.toContain('All agents')
    }
  })
})

describe("Bots list rows' end (issue 3845)", () => {
  it('shows when a bot last talked and how many things wait on you', async () => {
    const path = '../src/renderer/src/components/BotsHome.tsx'
    const { BotsHome } = (await import(/* @vite-ignore */ path)) as { BotsHome: unknown }
    const html = renderToStaticMarkup(
      createElement(BotsHome as never, {
        bots: [{ ...bot('nahida'), lastActive: Date.now() - 60_000 }, bot('furina')],
        work: new Map([['nahida', { needsYou: 3, working: 0, items: [] }]]),
        error: null,
        runningProfiles: new Set(),
        rooms: [],
        canStartRooms: true,
        onOpen: () => {},
        onOpenRoom: () => {},
        onCreateRoom: async () => ({}),
        side: {}
      } as never)
    )
    const nahida = html.slice(html.indexOf('nahida'), html.indexOf('furina'))
    expect(nahida).toContain('bot-side-end')
    expect(nahida).toContain('row-time')
    expect(nahida).toMatch(/bot-side-count[^>]*>3</)
    // Nothing to say: no end at all.
    const furina = html.slice(html.indexOf('furina'))
    expect(furina.slice(0, furina.indexOf('</button>'))).not.toContain('bot-side-end')
  })
})
