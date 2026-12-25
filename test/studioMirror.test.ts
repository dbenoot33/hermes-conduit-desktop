import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { STUDIO_PHONE_FILE_PATH, STUDIO_PREVIEW_PATH } from '../src/main/connection'
import { HermesRelay, type HermesLink } from '../src/main/studio/hermes'
import { proxyArgs } from '../src/main/studio/media'
import { actRefusal, CATCH_UP_DAYS, catchUpFilms, FilmMirror, mirrorView, pageIsLocal, phoneFileName, previewWants, pruneProxies, PUSH_EVERY_MS, readMirror, relOf, RETRY_MS, writeMirror, type MirrorFilm } from '../src/main/studio/mirror'
import type { StudioView } from '../src/shared/studio'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

function folder(): string {
  const d = mkdtempSync(join(tmpdir(), 'studio-mirror-'))
  dirs.push(d)
  return d
}

function viewOf(root: string, extra: Partial<StudioView> = {}): StudioView {
  const data = join(root, '.conduit-studio')
  return {
    id: 'a1b2c3d4e5',
    title: 'Anime',
    folder: root,
    sceneUrl: 'http://127.0.0.1:4100/p/a1b2c3d4e5/scene',
    page: 'http://127.0.0.1:4100/p/a1b2c3d4e5/page',
    stageScene: null,
    scenes: {
      S1: { id: 'S1', hash: 'h2', version: 2, approved: 'h1', error: null, versionAt: 1, renders: [
        { hash: 'h1', version: 1, file: join(data, 'renders', 'S1-h1.mp4'), frames: 48, fps: 24, at: 1 },
        { hash: 'h2', version: 2, file: join(data, 'renders', 'S1-h2.mp4'), frames: 60, at: 2 }
      ] }
    },
    plan: { scenes: [] } as unknown as StudioView['plan'],
    cuts: { working: { file: join(data, 'cuts', 'working-3f.mp4'), items: [], missing: [], at: 1 }, approved: { items: [], missing: [], at: 0 } },
    passes: [],
    notes: [],
    changes: [],
    shelf: [
      { id: 'A-1', sha: 's1', slot: 'Card', title: 'Card', kind: 'image', note: '', by: 'Nahida', version: 1, approved: false, created: 1, file: join(data, 'shelf', 's1.png'), bytes: 4 },
      { id: 'A-2', sha: 's2', slot: 'Old', title: 'Old', kind: 'video', note: '', by: 'Nahida', version: 1, approved: false, created: 1, file: join(data, 'shelf', 's2.mp4'), bytes: 4, declined: true },
      { id: 'A-3', sha: 's3', slot: 'Hum', title: 'Hum', kind: 'audio', note: '', by: 'You', version: 1, approved: true, created: 1, file: join(data, 'shelf', 's3.wav'), bytes: 4 }
    ],
    needs: [],
    sources: [{ file: join(root, 'footage', 'take 1.mov'), name: 'take 1.mov', kind: 'video', seconds: 3, uses: [], unused: [], transcript: false }],
    board: [],
    idea: '',
    pages: [],
    facts: [],
    agents: [],
    log: [{ t: 1, m: `rendered ${join(data, 'renders', 'S1-h2.mp4')}` }],
    queue: [],
    rendering: null,
    files: 'http://127.0.0.1:4100/p/a1b2c3d4e5/file?k=secret',
    problem: null,
    commands: [],
    ...extra
  } as StudioView
}

describe('mirrorView', () => {
  it('names Studio files by their path in the film and leaves this computer out', () => {
    const root = folder()
    const v = viewOf(root)
    const m = mirrorView(v, join(root, '.conduit-studio'))
    for (const k of ['log', 'commands', 'files', 'folder', 'page', 'sceneUrl']) expect(m).not.toHaveProperty(k)
    const cuts = m.cuts as StudioView['cuts']
    expect(cuts.working?.file).toBe('cuts/working-3f.mp4')
    expect((m.scenes as StudioView['scenes']).S1.renders[1].file).toBe('renders/S1-h2.mp4')
    expect((m.shelf as StudioView['shelf'])[0].file).toBe('shelf/s1.png')
    // a file outside Studio's folder keeps its name only
    expect((m.sources as StudioView['sources'])[0].file).toBe('take 1.mov')
    expect(JSON.stringify(m)).not.toContain(root)
    expect(JSON.stringify(m)).not.toContain('127.0.0.1')
  })

  it('leaves out the scene page’s address the plan names, even on the local network', () => {
    const root = folder()
    const v = viewOf(root)
    const m = mirrorView({ ...v, plan: { ...v.plan, page: 'http://192.168.1.10:5173/' } }, join(root, '.conduit-studio'))
    expect(m.plan).not.toHaveProperty('page')
    expect(JSON.stringify(m)).not.toContain('192.168.1.10')
  })

  it('keeps a Plan page’s words whole, hiding only this computer’s folders, and marks a page that named one', () => {
    const root = folder()
    const v = viewOf(root, {
      pages: [
        { name: 'Start here', text: '/remind the cast: dusk only', edited: 1, versions: [] },
        { name: 'Look', text: `Grade like ${root}/refs/dusk.png`, edited: 2, versions: [] },
        { name: 'Notes', text: 'http://127.0.0.1:4100 is where the scene runs', edited: 3, versions: [] }
      ]
    })
    const pages = mirrorView(v, join(root, '.conduit-studio')).pages as Array<{ name: string; text: string; local?: boolean }>
    // a page that starts like a path or a loopback page is still the page, not a file name or nothing
    expect(pages[0]).toMatchObject({ name: 'Start here', text: '/remind the cast: dusk only' })
    expect(pages[0].local).toBeUndefined()
    expect(pages[2].text).toBe('http://127.0.0.1:4100 is where the scene runs')
    // the folder is hidden, and the phone is told it can't change that page
    expect(pages[1]).toMatchObject({ text: 'Grade like …/refs/dusk.png', local: true })
    expect(JSON.stringify(pages)).not.toContain(root)
  })

  it('knows a page the phone sees with folders hidden, so a save from the phone is refused', () => {
    const root = folder()
    const v = viewOf(root, { pages: [{ name: 'Look', text: `Grade like ${root}/refs`, edited: 2, versions: [] }, { name: 'Cast', text: 'Two', edited: 1, versions: [] }] })
    const film = { folder: root, view: () => v }
    expect(pageIsLocal(film, 'Look', [])).toBe(true)
    expect(pageIsLocal(film, 'Cast', [])).toBe(false)
    expect(pageIsLocal(film, 'Gone', [])).toBe(false)
    // named however the save would still find it
    expect(pageIsLocal(film, ' look.MD', [])).toBe(true)
  })

  it('never names a path that leaves Studio’s folder', () => {
    const data = join(folder(), '.conduit-studio')
    expect(relOf(data, join(data, 'cuts', 'a.mp4'))).toBe('cuts/a.mp4')
    expect(relOf(data, join(data, '..', 'x.mp4'))).toBeNull()
    expect(relOf(data, data + '-other/x.mp4')).toBeNull()
    expect(relOf(data, null)).toBeNull()
  })
})

describe('previewWants', () => {
  it('asks for both Cuts, a poster of each shot’s shown render and the Shelf files not turned down', () => {
    const root = folder()
    const wants = previewWants(viewOf(root), join(root, '.conduit-studio'))
    expect(wants.map(w => [w.key, w.kind])).toEqual([
      ['cuts/working-3f.mp4', 'video'],
      ['posters/renders/S1-h1.mp4.jpg', 'poster'],
      ['shelf/s1.png', 'image'],
      ['shelf/s3.wav', 'audio']
    ])
    // the approved render's middle frame, at its own rate
    expect(wants[1]).toMatchObject({ frame: 24, fps: 24 })
  })
})

describe('proxyArgs', () => {
  it('makes small copies, never touching the master', () => {
    const clip = proxyArgs('video', 'in.mov', 'out.mp4')
    expect(clip).toEqual(expect.arrayContaining(['-crf', '28', '-b:a', '96k', '+faststart']))
    expect(clip.join(' ')).toContain("scale='min(960,iw)':-2")
    expect(proxyArgs('image', 'in.png', 'out.jpg').join(' ')).toContain("scale='min(1600,iw)':-2")
    expect(proxyArgs('audio', 'in.wav', 'out.m4a')).toEqual(expect.arrayContaining(['-vn', 'aac']))
    for (const kind of ['video', 'image', 'audio'] as const) expect(proxyArgs(kind, 'in', 'out').at(-1)).toBe('out')
  })
})

interface Sent {
  method: string
  path: string
  body?: unknown
}

function hostLink(o: { entries?: unknown[]; refuse?: number; settleFails?: number; file?: string } = {}) {
  const sent: Sent[] = []
  let settleFails = o.settleFails ?? 0
  const link = {
    isOpen: () => true,
    http: async (method: string, path: string, body?: unknown) => {
      sent.push({ method, path, body })
      if (method === 'PUT' && o.refuse) throw Object.assign(new Error('refused'), { code: o.refuse })
      if (path.includes('/inbox?')) return { entries: o.entries ?? [] }
      if (path.includes('/previews?')) return { previews: {} }
      if (method === 'POST' && path.includes('/inbox/') && settleFails > 0) {
        settleFails--
        throw new Error('dropped')
      }
      return { ok: true }
    },
    rpc: async () => ({}),
    studioFile: async (path: string) => {
      sent.push({ method: 'GET', path })
      return new Response(o.file ?? 'bytes')
    },
    upload: async (path: string) => {
      sent.push({ method: 'PUT', path })
      return {}
    }
  } as unknown as HermesLink
  return { link, sent }
}

function film(root: string, o: { hosts?: string[]; fail?: string; pages?: StudioView['pages'] } = {}) {
  const acts: Record<string, unknown>[] = []
  const f: MirrorFilm = {
    id: 'a1b2c3d4e5',
    title: 'Anime',
    folder: root,
    data: join(root, '.conduit-studio'),
    view: () => viewOf(root, o.pages ? { pages: o.pages } : {}),
    botHosts: () => o.hosts ?? [],
    act: async a => {
      if (a.op === 'add-own') {
        const paths = a.paths as string[]
        acts.push({ ...a, read: readFileSync(paths[0], 'utf8'), name: paths[0].split(/[\\/]/).pop() })
      } else acts.push(a)
      if (o.fail) throw new Error(o.fail)
      return null
    }
  }
  return { f, acts }
}

function mirrorWith(links: Record<string, HermesLink>, f: MirrorFilm | undefined, o: { serves?: string[] } = {}) {
  const incoming = folder()
  return new FilmMirror({
    hosts: () => Object.keys(links),
    link: h => links[h] ?? null,
    computer: () => ({ id: 'asuka-computer-1' }),
    serves: h => (o.serves ?? Object.keys(links)).includes(h),
    film: id => (f && id === f.id ? f : undefined),
    tools: () => null,
    incoming: () => incoming
  })
}

describe('FilmMirror', () => {
  it('sends the record to the host of the film’s bot and keeps it there', async () => {
    const root = folder()
    const main = hostLink()
    const bots = hostLink()
    const { f } = film(root, { hosts: ['https://bots'] })
    const m = mirrorWith({ 'https://main': main.link, 'https://bots': bots.link }, f)
    await m.push(f.id)
    expect(main.sent).toEqual([])
    const put = bots.sent.find(s => s.method === 'PUT')!
    expect(put.path).toBe('/api/plugins/conduit_push/studio/films/a1b2c3d4e5?computer=asuka-computer-1')
    expect((put.body as { title: string; view: Record<string, unknown> }).title).toBe('Anime')
    expect((put.body as { view: Record<string, unknown> }).view).not.toHaveProperty('log')
    expect(readMirror(f.data).host).toBe('https://bots')
    // the bot later works from another Hermes: the copy stays where it is
    const later = film(root, { hosts: ['https://main'] }).f
    const m2 = mirrorWith({ 'https://main': main.link, 'https://bots': bots.link }, later)
    await m2.push(later.id)
    expect(main.sent).toEqual([])
  })

  it('without a bot, uses the first Hermes that keeps films', async () => {
    const root = folder()
    const old = hostLink()
    const keeps = hostLink()
    const { f } = film(root)
    await mirrorWith({ 'https://old': old.link, 'https://keeps': keeps.link }, f, { serves: ['https://keeps'] }).push(f.id)
    expect(old.sent).toEqual([])
    expect(keeps.sent.some(s => s.method === 'PUT')).toBe(true)
  })

  it.each([403, 404, 501])('a hosted Hermes that refuses films (%i) is left alone for a while', async code => {
    const root = folder()
    const hosted = hostLink({ refuse: code })
    const { f } = film(root)
    const m = mirrorWith({ 'https://hosted': hosted.link }, f)
    await expect(m.push(f.id)).rejects.toThrow('refused')
    await m.push(f.id)
    expect(hosted.sent.filter(s => s.method === 'PUT')).toHaveLength(1)
  })

  it('does each phone entry once, in order, and the host hears how each went', async () => {
    const root = folder()
    const entries = [
      { id: 'entry-0001', at: 1, act: { op: 'change', where: 'cut', cut: 'working', frame: 48, text: 'Hold' }, state: 'waiting' },
      { id: 'entry-0002', at: 2, act: { op: 'export-cut', cut: 'working' }, state: 'waiting' }
    ]
    const host = hostLink({ entries, settleFails: 1 })
    const { f, acts } = film(root)
    const m = mirrorWith({ 'https://h': host.link }, f)
    await m.inbox('https://h', [f.id])
    // the first answer didn't reach the host: done once anyway
    expect(acts).toEqual([entries[0].act])
    expect(readMirror(f.data).done.map(d => d.id)).toEqual(['entry-0001'])
    await m.inbox('https://h', [f.id])
    expect(acts).toHaveLength(1)
    const settled = host.sent.filter(s => s.method === 'POST')
    expect(settled.map(s => [s.path.split('/inbox/')[1].split('?')[0], s.body])).toEqual([
      ['entry-0001', { ok: true }],
      ['entry-0001', { ok: true }],
      ['entry-0002', { ok: false, why: 'Studio on the computer doesn’t take that from the phone.' }]
    ])
  })

  it('refuses a phone save of a page whose folders the phone never saw, once, and leaves the page alone', async () => {
    const root = folder()
    const host = hostLink({ entries: [{ id: 'entry-0005', at: 1, act: { op: 'page-save', name: 'look', text: 'Grade like …/refs', base: 'Grade like …/refs' }, state: 'waiting' }] })
    const { f, acts } = film(root, { pages: [{ name: 'Look', text: `Grade like ${root}/refs`, edited: 1, versions: [] }] })
    const m = mirrorWith({ 'https://h': host.link }, f)
    await m.inbox('https://h', [f.id])
    await m.inbox('https://h', [f.id])
    expect(acts).toEqual([])
    // done once; a host still listing it hears the same answer again
    expect(readMirror(f.data).done.map(d => d.id)).toEqual(['entry-0005'])
    const settled = host.sent.filter(s => s.method === 'POST').map(s => s.body)
    // one answer per poll
    expect(settled).toHaveLength(2)
    for (const body of settled) expect(body).toEqual({ ok: false, why: 'That page names folders on this computer, so it’s changed in Studio there.' })
  })

  it('says why Studio refused an entry, without this computer’s paths', async () => {
    const root = folder()
    const host = hostLink({ entries: [{ id: 'entry-0003', at: 1, act: { op: 'approve-cut', key: 'old' }, state: 'waiting' }] })
    const { f } = film(root, { fail: `That cut is gone now (${join(root, '.conduit-studio', 'cuts', 'x.mp4')})` })
    await mirrorWith({ 'https://h': host.link }, f).inbox('https://h', [f.id])
    const why = (host.sent.find(s => s.method === 'POST')!.body as { why: string }).why
    expect(why).toContain('That cut is gone now')
    expect(why).not.toContain(root)
  })

  it('puts a file from the phone on the Shelf under its own name, for the shot it fills', async () => {
    const root = folder()
    const host = hostLink({ entries: [{ id: 'entry-0004', at: 1, act: { op: 'add-own', name: 'IMG_0042.mov', bytes: 4, need: 'N-3' }, state: 'waiting', upload: 'entry-0004.mov' }], file: 'clip' })
    const { f, acts } = film(root)
    await mirrorWith({ 'https://h': host.link }, f).inbox('https://h', [f.id])
    expect(host.sent.find(s => s.path.includes('/upload/'))!.path).toBe('/api/plugins/conduit_push/studio/films/a1b2c3d4e5/upload/entry-0004?computer=asuka-computer-1')
    expect(acts).toEqual([expect.objectContaining({ op: 'add-own', need: 'N-3', read: 'clip', name: 'IMG_0042.mov' })])
    expect(host.sent.find(s => s.method === 'POST')!.body).toEqual({ ok: true })
  })

  it('refuses what waits for a film no longer in Studio, so it doesn’t wait forever', async () => {
    const host = hostLink({ entries: [{ id: 'entry-0005', at: 1, act: { op: 'approve-cut' }, state: 'waiting' }] })
    await mirrorWith({ 'https://h': host.link }, undefined).inbox('https://h', ['a1b2c3d4e5'])
    expect(host.sent.find(s => s.method === 'POST')!.body).toEqual({ ok: false, why: 'That film isn’t in Studio on the computer any more.' })
  })

  it('tells an act Studio answered without doing from one it did', () => {
    expect(actRefusal('chat-say', { ok: false, why: 'That agent has no conversation in the Room.' })).toBe('That agent has no conversation in the Room.')
    expect(actRefusal('chat-say', { ok: true })).toBeNull()
    expect(actRefusal('answer', null)).toBe('That’s no longer in the film.')
    expect(actRefusal('decline-asset', null)).toBe('That’s no longer in the film.')
    expect(actRefusal('submit', null)).toBe('Nothing was waiting to be sent.')
    expect(actRefusal('approve-cut', 0)).toBe('Nothing in the Working Cut was left to approve.')
    expect(actRefusal('approve-cut', 3)).toBeNull()
    expect(actRefusal('approve-asset', false)).toBe('That’s no longer in the film.')
    expect(actRefusal('approve-asset', true)).toBeNull()
    expect(actRefusal('change-remove', undefined)).toBeNull()
  })

  it('says when no Hermes takes the record yet, so it is sent again', async () => {
    const root = folder()
    const { f } = film(root)
    expect(await mirrorWith({}, f).push(f.id)).toBe(false)
    expect(await mirrorWith({ 'https://h': hostLink().link }, f).push(f.id)).toBe(true)
  })

  it('removes the small copies no file of the film has now', () => {
    const dir = join(folder(), 'proxies')
    mkdirSync(dir, { recursive: true })
    for (const n of ['keep.mp4', 'old.mp4', 'old.jpg']) writeFileSync(join(dir, n), 'x')
    pruneProxies(dir, new Set(['keep.mp4']))
    expect(existsSync(join(dir, 'keep.mp4'))).toBe(true)
    expect(existsSync(join(dir, 'old.mp4')) || existsSync(join(dir, 'old.jpg'))).toBe(false)
    pruneProxies(join(dir, 'missing'), new Set())
  })

  it('keeps its notes beside the film', () => {
    const data = join(folder(), '.conduit-studio')
    expect(readMirror(data)).toEqual({ done: [], previews: {} })
    writeMirror(data, { host: 'https://h', done: Array.from({ length: 1005 }, (_, i) => ({ id: `e${i}`, ok: true })), previews: { 'cuts/a.mp4': '4:1' } })
    const back = readMirror(data)
    expect(back.host).toBe('https://h')
    expect(back.done).toHaveLength(1000)
    expect(back.done[0].id).toBe('e5')
    expect(back.previews).toEqual({ 'cuts/a.mp4': '4:1' })
    mkdirSync(data, { recursive: true })
    writeFileSync(join(data, 'mirror.json'), 'not json')
    expect(readMirror(data)).toEqual({ done: [], previews: {} })
    expect(existsSync(join(data, 'mirror.json'))).toBe(true)
  })
})

describe('HermesRelay films', () => {
  it('hands the films the host names to the mirror, and knows which hosts keep films', async () => {
    const named: [string, string[]][] = []
    let polls = 0
    const link = {
      isOpen: () => true,
      http: async (_m: string, path: string) => {
        if (path.endsWith('/capabilities')) return { capabilities: ['studio', 'studio-films'] }
        polls++
        if (polls === 1) return { requests: [], films: ['a1b2c3d4e5', 7] }
        await new Promise(r => setTimeout(r, 50))
        return { requests: [], films: [] }
      },
      rpc: async () => ({}),
      studioFile: async () => new Response(''),
      upload: async () => ({})
    } as unknown as HermesLink
    const relay = new HermesRelay({
      hosts: () => ['https://h'],
      link: () => link,
      computer: () => ({ id: 'asuka-computer-1', name: 'Asuka', platform: 'windows' }),
      call: async () => ({ production: { title: 'x' }, out: {} }),
      incoming: () => folder(),
      films: (host, ids) => named.push([host, ids])
    })
    relay.start()
    await new Promise(r => setTimeout(r, 100))
    expect(named).toEqual([['https://h', ['a1b2c3d4e5']]])
    expect(relay.has('https://h', 'studio-films')).toBe(true)
    expect(relay.has('https://other', 'studio-films')).toBe(false)
    relay.stop()
  })
})

describe('HermesRelay capabilities', () => {
  it('says what a host lists, and reads it again from nothing once the link comes back', async () => {
    const listed: [string[], string[]][] = []
    let open = true
    let caps = ['studio']
    const link = {
      isOpen: () => open,
      http: async (_m: string, path: string) => {
        if (path.endsWith('/capabilities')) return { capabilities: caps }
        await new Promise(r => setTimeout(r, 20))
        return { requests: [], films: [] }
      },
      rpc: async () => ({}),
      studioFile: async () => new Response(''),
      upload: async () => ({})
    } as unknown as HermesLink
    const relay = new HermesRelay({
      hosts: () => ['https://h'],
      link: () => link,
      computer: () => ({ id: 'asuka-computer-1', name: 'Asuka', platform: 'windows' }),
      call: async () => ({ production: { title: 'x' }, out: {} }),
      incoming: () => folder(),
      listed: (_h, now, before) => listed.push([now, before])
    })
    vi.useFakeTimers()
    try {
      relay.start()
      await vi.advanceTimersByTimeAsync(60)
      expect(listed).toEqual([[['studio'], []]])
      expect(relay.has('https://h', 'studio-films')).toBe(false)
      // Hermes restarted with a newer plugin: lost, then back, it's read again and the gain shows
      open = false
      caps = ['studio', 'studio-films']
      await vi.advanceTimersByTimeAsync(100)
      expect(relay.has('https://h', 'studio-films')).toBe(false)
      open = true
      await vi.advanceTimersByTimeAsync(5_200)
      expect(listed.at(-1)).toEqual([['studio', 'studio-films'], []])
      expect(relay.has('https://h', 'studio-films')).toBe(true)
      // a plugin updated in place, the link never lost: the next read lists what it gained
      caps = ['studio', 'studio-films', 'later']
      await vi.advanceTimersByTimeAsync(10 * 60_000 + 100)
      expect(listed.at(-1)).toEqual([['studio', 'studio-films', 'later'], ['studio', 'studio-films']])
      relay.stop()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('HermesRelay listener', () => {
  it('keeps a host that keeps films when what it does with the list throws', async () => {
    const link = {
      isOpen: () => true,
      http: async (_m: string, path: string) => {
        if (path.endsWith('/capabilities')) return { capabilities: ['studio', 'studio-films'] }
        await new Promise(r => setTimeout(r, 20))
        return { requests: [], films: [] }
      },
      rpc: async () => ({}),
      studioFile: async () => new Response(''),
      upload: async () => ({})
    } as unknown as HermesLink
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const relay = new HermesRelay({
      hosts: () => ['https://h'],
      link: () => link,
      computer: () => ({ id: 'asuka-computer-1', name: 'Asuka', platform: 'windows' }),
      call: async () => ({ production: { title: 'x' }, out: {} }),
      incoming: () => folder(),
      listed: () => {
        throw new Error('EPERM')
      }
    })
    relay.start()
    await new Promise(r => setTimeout(r, 60))
    expect(relay.has('https://h', 'studio-films')).toBe(true)
    expect(warn).toHaveBeenCalled()
    relay.stop()
    warn.mockRestore()
  })
})

describe('HermesRelay hosts', () => {
  it('reads a dashboard that left and came back from nothing', async () => {
    const listed: string[][] = []
    let hosts = ['https://h']
    const link = {
      isOpen: () => true,
      http: async (_m: string, path: string, _b?: unknown, _t?: number, signal?: AbortSignal) => {
        if (path.endsWith('/capabilities')) return { capabilities: ['studio', 'studio-films'] }
        // the long poll is still waiting when the dashboard goes
        await new Promise((r, no) => {
          const t = setTimeout(r, 1_000)
          signal?.addEventListener('abort', () => (clearTimeout(t), no(new Error('aborted'))))
        })
        return { requests: [], films: [] }
      },
      rpc: async () => ({}),
      studioFile: async () => new Response(''),
      upload: async () => ({})
    } as unknown as HermesLink
    const relay = new HermesRelay({
      hosts: () => hosts,
      link: () => link,
      computer: () => ({ id: 'asuka-computer-1', name: 'Asuka', platform: 'windows' }),
      call: async () => ({ production: { title: 'x' }, out: {} }),
      incoming: () => folder(),
      listed: (_h, _now, before) => listed.push(before)
    })
    relay.start()
    await new Promise(r => setTimeout(r, 30))
    hosts = []
    relay.sync()
    hosts = ['https://h']
    relay.sync()
    await new Promise(r => setTimeout(r, 30))
    expect(listed).toEqual([[], []])
    relay.stop()
  })
})

describe('HermesRelay stopped mid-read', () => {
  it('keeps nothing from a capabilities read that ends after the dashboard left', async () => {
    const listed: string[][] = []
    let hosts = ['https://h']
    let reads = 0
    const link = {
      isOpen: () => true,
      http: async (_m: string, path: string, _b?: unknown, _t?: number, signal?: AbortSignal) => {
        if (path.endsWith('/capabilities')) {
          reads++
          // the first read is still out when the dashboard goes; it answers anyway
          if (reads === 1) await new Promise(r => setTimeout(r, 40))
          return { capabilities: ['studio', 'studio-films'] }
        }
        await new Promise((r, no) => {
          const t = setTimeout(r, 1_000)
          signal?.addEventListener('abort', () => (clearTimeout(t), no(new Error('aborted'))))
        })
        return { requests: [], films: [] }
      },
      rpc: async () => ({}),
      studioFile: async () => new Response(''),
      upload: async () => ({})
    } as unknown as HermesLink
    const relay = new HermesRelay({
      hosts: () => hosts,
      link: () => link,
      computer: () => ({ id: 'asuka-computer-1', name: 'Asuka', platform: 'windows' }),
      call: async () => ({ production: { title: 'x' }, out: {} }),
      incoming: () => folder(),
      listed: (_h, _now, before) => listed.push(before)
    })
    relay.start()
    await new Promise(r => setTimeout(r, 10))
    hosts = []
    relay.sync()
    await new Promise(r => setTimeout(r, 60))
    expect(listed).toEqual([])
    expect(relay.has('https://h', 'studio-films')).toBe(false)
    hosts = ['https://h']
    relay.sync()
    await new Promise(r => setTimeout(r, 30))
    expect(listed).toEqual([[]])
    expect(relay.has('https://h', 'studio-films')).toBe(true)
    relay.stop()
  })
})

describe('catchUpFilms', () => {
  it('takes the films opened lately, newest first, five at most', () => {
    const day = 24 * 60 * 60_000
    const now = 100 * day
    const list = Array.from({ length: 8 }, (_, i) => ({ id: `f${i}`, title: `F${i}`, folder: `/f${i}`, opened: now - i * day }))
    list.push({ id: 'old', title: 'Old', folder: '/old', opened: now - (CATCH_UP_DAYS + 1) * day })
    const picked = catchUpFilms([...list].reverse(), now)
    expect(picked.map(e => e.id)).toEqual(['f0', 'f1', 'f2', 'f3', 'f4'])
    expect(catchUpFilms([list[8]], now)).toEqual([])
  })
})

describe('FilmMirror forget', () => {
  it('takes a forgotten film’s copy off its host, again later when the host was away, and sends nothing more of it', async () => {
    const dir = folder()
    const data = join(dir, '.conduit-studio')
    writeMirror(data, { host: 'https://h', done: [], previews: {} })
    const calls: string[] = []
    let open = false
    let code: number | undefined
    const link = {
      isOpen: () => open,
      http: async (m: string, path: string) => {
        calls.push(`${m} ${path}`)
        if (code) throw Object.assign(new Error('no'), { code })
        return {}
      }
    } as unknown as HermesLink
    const file = join(dir, 'forgotten-films.json')
    const deps = {
      hosts: () => ['https://h'],
      link: () => link,
      computer: () => ({ id: 'asuka-computer-1' }),
      serves: () => true,
      film: (id: string) => ({ id, view: () => ({}) }) as unknown as MirrorFilm,
      tools: () => null,
      incoming: () => dir,
      forgottenFile: () => file
    }
    const mirror = new FilmMirror(deps)
    const push = vi.spyOn(mirror, 'push')
    // the host is away: the film waits in the list, and nothing of it goes up
    await mirror.forget('f1', data)
    expect(calls).toEqual([])
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual([{ id: 'f1', host: 'https://h' }])
    mirror.changed('f1')
    expect(await mirror.push('f1')).toBe(true)
    expect(calls).toEqual([])
    // after a restart it's still forgotten, and goes once the host is back
    const again = new FilmMirror(deps)
    open = true
    await again.tryForgotten()
    expect(calls).toEqual(['DELETE /api/plugins/conduit_push/studio/films/f1?computer=asuka-computer-1'])
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual([])
    // a copy the host doesn't have is as good as gone
    code = 404
    await again.forget('f2', join(dir, 'none'))
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual([])
    // opened again in Studio, it goes up as before
    again.unforget('f1')
    const up = vi.spyOn(again, 'push').mockResolvedValue(true)
    vi.useFakeTimers()
    try {
      again.changed('f1')
      await vi.advanceTimersByTimeAsync(PUSH_EVERY_MS + 10)
    } finally {
      vi.useRealTimers()
    }
    expect(up).toHaveBeenCalledWith('f1')
    push.mockRestore()
    mirror.stop()
    again.stop()
  })
})

describe('FilmMirror forget, then opened again', () => {
  it('doesn’t put back a film opened again while its copy was being asked off, nor ask the host again', async () => {
    const dir = folder()
    const data = join(dir, '.conduit-studio')
    writeMirror(data, { host: 'https://h', done: [], previews: {} })
    const calls: string[] = []
    let fail: (e: Error) => void = () => {}
    const link = {
      isOpen: () => true,
      http: async (m: string, path: string) => {
        calls.push(`${m} ${path.split('?')[0]}`)
        await new Promise<void>((_, no) => (fail = no))
      }
    } as unknown as HermesLink
    const file = join(dir, 'forgotten-films.json')
    const mirror = new FilmMirror({
      hosts: () => ['https://h'],
      link: () => link,
      computer: () => ({ id: 'asuka-computer-1' }),
      serves: () => true,
      film: (id: string) => ({ id, view: () => ({}) }) as unknown as MirrorFilm,
      tools: () => null,
      incoming: () => dir,
      forgottenFile: () => file
    })
    const forgetting = mirror.forget('f1', data)
    await new Promise(r => setTimeout(r, 10))
    // sent back and adopted in the same pass: open again before the host answered
    mirror.unforget('f1')
    // the host then fails for a moment (a 5xx), which would keep a forgotten film for a retry
    fail(Object.assign(new Error('busy'), { code: 503 }))
    await forgetting
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual([])
    // a pass after that asks nothing off
    await mirror.tryForgotten()
    expect(calls).toEqual(['DELETE /api/plugins/conduit_push/studio/films/f1'])
    mirror.stop()
  })
})

describe('FilmMirror forget during a push', () => {
  it('takes the copy a PUT still out made when the film was forgotten', async () => {
    const dir = folder()
    const data = join(dir, '.conduit-studio')
    writeMirror(data, { host: 'https://h', done: [], previews: {} })
    const calls: string[] = []
    let release: () => void = () => {}
    const link = {
      isOpen: () => true,
      http: async (m: string, path: string) => {
        calls.push(`${m} ${path.split('?')[0]}`)
        if (m === 'PUT') await new Promise<void>(r => (release = r))
        return {}
      }
    } as unknown as HermesLink
    const mirror = new FilmMirror({
      hosts: () => ['https://h'],
      link: () => link,
      computer: () => ({ id: 'asuka-computer-1' }),
      serves: () => true,
      film: (id: string) => ({ id, title: 'T', folder: dir, data, view: () => ({ plan: {}, cuts: {}, scenes: {} }) }) as unknown as MirrorFilm,
      tools: () => null,
      incoming: () => dir,
      forgottenFile: () => join(dir, 'forgotten-films.json')
    })
    const pushing = mirror.push('f1')
    await new Promise(r => setTimeout(r, 10))
    await mirror.forget('f1', data)
    release()
    await pushing
    expect(calls).toEqual(['PUT /api/plugins/conduit_push/studio/films/f1', 'DELETE /api/plugins/conduit_push/studio/films/f1', 'DELETE /api/plugins/conduit_push/studio/films/f1'])
    mirror.stop()
  })
})

describe('FilmMirror pacing', () => {
  it('lets a change go up a couple of seconds after it, not after a waiting retry', async () => {
    vi.useFakeTimers()
    try {
      const mirror = new FilmMirror({
        hosts: () => [],
        link: () => null,
        computer: () => ({ id: 'asuka-computer-1' }),
        serves: () => false,
        film: id => ({ id }) as unknown as MirrorFilm,
        tools: () => null,
        incoming: () => tmpdir()
      })
      const push = vi.spyOn(mirror, 'push').mockResolvedValueOnce(false).mockResolvedValue(true)
      mirror.changed('f1')
      await vi.advanceTimersByTimeAsync(PUSH_EVERY_MS)
      expect(push).toHaveBeenCalledTimes(1)
      // no Hermes took it, so a retry waits; a change meanwhile goes up on its own pace
      mirror.changed('f1')
      await vi.advanceTimersByTimeAsync(PUSH_EVERY_MS)
      expect(push).toHaveBeenCalledTimes(2)
      await vi.advanceTimersByTimeAsync(RETRY_MS)
      expect(push).toHaveBeenCalledTimes(2)
      mirror.stop()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('a film a host refuses for itself', () => {
  it('is sent again after a while, not every 30 s, and not on each change meanwhile', async () => {
    vi.useFakeTimers()
    try {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const mirror = new FilmMirror({
        hosts: () => [],
        link: () => null,
        computer: () => ({ id: 'asuka-computer-1' }),
        serves: () => false,
        film: id => ({ id }) as unknown as MirrorFilm,
        tools: () => null,
        incoming: () => tmpdir()
      })
      // another computer keeps it there (409): the host won't say otherwise in 30 s
      const push = vi.spyOn(mirror, 'push').mockRejectedValue(Object.assign(new Error('Another computer keeps this film'), { code: 409 }))
      mirror.changed('f1')
      await vi.advanceTimersByTimeAsync(PUSH_EVERY_MS)
      expect(push).toHaveBeenCalledTimes(1)
      mirror.changed('f1')
      await vi.advanceTimersByTimeAsync(RETRY_MS * 4)
      expect(push).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(10 * 60_000)
      expect(push).toHaveBeenCalledTimes(2)
      // said once, not on every try
      expect(warn).toHaveBeenCalledTimes(1)
      mirror.stop()
      warn.mockRestore()
    } finally {
      vi.useRealTimers()
    }
  })

  it('waits too when the film changed while the refused PUT was out, and says a new reason', async () => {
    vi.useFakeTimers()
    try {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const mirror = new FilmMirror({
        hosts: () => [],
        link: () => null,
        computer: () => ({ id: 'asuka-computer-1' }),
        serves: () => false,
        film: id => ({ id }) as unknown as MirrorFilm,
        tools: () => null,
        incoming: () => tmpdir()
      })
      // a rendering film changes all the time: one change lands inside every PUT
      let code = 409
      const push = vi.spyOn(mirror, 'push').mockImplementation(async () => {
        mirror.changed('f1')
        throw Object.assign(new Error(`refused ${code}`), { code })
      })
      mirror.changed('f1')
      await vi.advanceTimersByTimeAsync(PUSH_EVERY_MS)
      expect(push).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(RETRY_MS * 4)
      expect(push).toHaveBeenCalledTimes(1)
      // after the wait it goes up with what changed; the same reason isn't said again, a new one is
      await vi.advanceTimersByTimeAsync(10 * 60_000)
      expect(push).toHaveBeenCalledTimes(2)
      expect(warn).toHaveBeenCalledTimes(1)
      code = 413
      await vi.advanceTimersByTimeAsync(10 * 60_000)
      expect(push).toHaveBeenCalledTimes(3)
      expect(warn).toHaveBeenCalledTimes(2)
      // a try that ends another way (the link dropped) starts over: the same refusal after it is said again, once
      code = 0
      await vi.advanceTimersToNextTimerAsync()
      expect(push).toHaveBeenCalledTimes(4)
      expect(warn).toHaveBeenCalledTimes(3)
      code = 413
      await vi.advanceTimersToNextTimerAsync()
      expect(push).toHaveBeenCalledTimes(5)
      expect(warn).toHaveBeenCalledTimes(4)
      await vi.advanceTimersByTimeAsync(10 * 60_000 - 1)
      expect(push).toHaveBeenCalledTimes(5)
      await vi.advanceTimersToNextTimerAsync()
      expect(push).toHaveBeenCalledTimes(6)
      expect(warn).toHaveBeenCalledTimes(4)
      mirror.stop()
      warn.mockRestore()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('phoneFileName', () => {
  it('keeps the phone’s own name, less what a folder can’t hold', () => {
    expect(phoneFileName('IMG_0001.MOV')).toBe('IMG_0001.MOV')
    expect(phoneFileName('..\\..\\evil:name?.png')).toBe('evil-name-.png')
    expect(phoneFileName('take. ')).toBe('take')
    expect(phoneFileName('动画 café.mp4')).toBe('动画 café.mp4')
    // an accent sent as a separate mark (e + U+0301) is kept, composed
    expect(phoneFileName('cafe\u0301.mov')).toBe('caf\u00e9.mov')
    // a mark that composes with nothing stays too, never a dash
    expect(phoneFileName('\u0915\u094d\u0937.png')).toBe('\u0915\u094d\u0937.png')
    expect(phoneFileName('')).toBe('From the phone')
  })

  it('gives a Windows device name a word after it', () => {
    expect(phoneFileName('CON.mov')).toBe('CON file.mov')
    expect(phoneFileName('nul')).toBe('nul file')
    expect(phoneFileName('com1.txt')).toBe('com1 file.txt')
    expect(phoneFileName('console.mov')).toBe('console.mov')
  })
})

describe('Studio file routes', () => {
  const base = '/api/plugins/conduit_push/studio/films'
  it('lets only a film’s preview and the phone’s files through', () => {
    expect(STUDIO_PREVIEW_PATH.test(`${base}/a1b2c3d4e5/preview?computer=pc&f=cuts%2Fa.mp4`)).toBe(true)
    expect(STUDIO_PHONE_FILE_PATH.test(`${base}/a1b2c3d4e5/upload/e1e2e3e4e5?computer=pc`)).toBe(true)
    for (const near of [`${base}/a1b2/preview?f=x`, `${base}/a1b2c3d4e5/x/preview?f=x`, `${base}/a1b2c3d4e5/preview`, `${base}/../a1b2c3d4e5/preview?f=x`, `/api/plugins/other/studio/films/a1b2c3d4e5/preview?f=x`]) {
      expect(STUDIO_PREVIEW_PATH.test(near)).toBe(false)
    }
    for (const near of [`${base}/a1b2c3d4e5/upload/e1?computer=pc`, `${base}/a1b2c3d4e5/upload/e1e2e3e4e5/x?computer=pc`, `${base}/a1b2c3d4e5/act?x`, `${base}/a1b2c3d4e5/upload/e1e2e3e4e5`]) {
      expect(STUDIO_PHONE_FILE_PATH.test(near)).toBe(false)
    }
  })
})
