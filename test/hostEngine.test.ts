import { afterEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { PassThrough } from 'node:stream'
import { HOST_COMPUTER, HostEngine, hostRenderer, platformWord } from '../src/host/engine'
import { writeMirror } from '../src/main/studio/mirror'
import { StdioLink, WIRE_VERSION } from '../src/host/stdioLink'

const dirs: string[] = []
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'studio-host-'))
  dirs.push(d)
  return d
}
const stops: (() => void)[] = []
afterEach(() => {
  for (const s of stops.splice(0)) s()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

type Ask = { id?: number; t: string; method?: string; path?: string; body?: unknown; params?: Record<string, unknown>; file?: string; v?: number }

/** The plugin's end of the wire: `answer` replies to each ask (undefined leaves it waiting), and every line is kept. */
function plugin(answer: (a: Ask) => unknown | Promise<unknown>, opts: { authority?: boolean } = {}) {
  const toEngine = new PassThrough()
  const fromEngine = new PassThrough()
  const heard: Ask[] = []
  const exchange = tmp()
  createInterface({ input: fromEngine }).on('line', async line => {
    const a = JSON.parse(line) as Ask
    heard.push(a)
    if (typeof a.id !== 'number') return
    const r = await answer(a)
    if (r !== undefined && !toEngine.writableEnded) toEngine.write(JSON.stringify({ id: a.id, ...(r as object) }) + '\n')
  })
  const link = new StdioLink({ input: toEngine, output: fromEngine, exchange, authority: opts.authority })
  stops.push(() => toEngine.end())
  return { link, heard, exchange, toEngine }
}

const settle = (ms = 30) => new Promise(r => setTimeout(r, ms))
async function until(check: () => boolean, ms = 3_000): Promise<void> {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out')
    await settle(10)
  }
}

describe('StdioLink', () => {
  it('asks the plugin by id and reads its answers, a refusal with its status as the code', async () => {
    const hp = plugin(a =>
      a.path === '/ok' ? { ok: true, value: { fine: 1 } } : a.t === 'rpc' ? { ok: true, value: { echoed: a.params } } : { ok: false, status: 404, error: 'Not Found' }
    )
    expect(await hp.link.http('GET', '/ok')).toEqual({ fine: 1 })
    await expect(hp.link.http('POST', '/missing', { a: 1 })).rejects.toMatchObject({ message: 'Not Found', code: 404 })
    expect(await hp.link.rpc('prompt.submit', { session_id: 's', text: 'hi' })).toEqual({ echoed: { session_id: 's', text: 'hi' } })
    expect(hp.heard.find(a => a.path === '/missing')).toMatchObject({ t: 'http', method: 'POST', body: { a: 1 } })
    expect(hp.link.current()).toEqual({ sessionAuthority: false })
  })

  it('passes files through the exchange folder both ways, never in the lines, and leaves none behind', async () => {
    let sent: Buffer | null = null
    const hp = plugin(a => {
      if (a.t === 'send') {
        sent = readFileSync(a.file!)
        return { ok: true, value: { stored: true } }
      }
      if (a.t === 'get') {
        writeFileSync(a.file!, 'clip bytes')
        return { ok: true, type: 'video/mp4', size: 10 }
      }
      return { ok: false, error: 'no' }
    })
    expect(await hp.link.upload('/api/plugins/conduit_push/studio/blob?id=1', new Uint8Array(Buffer.from('preview')) as Uint8Array<ArrayBuffer>)).toEqual({ stored: true })
    expect(String(sent)).toBe('preview')
    const r = await hp.link.studioFile('/api/plugins/conduit_push/studio/blob?id=2')
    expect(r.headers.get('content-type')).toBe('video/mp4')
    expect(r.headers.get('content-length')).toBe('10')
    expect(await r.text()).toBe('clip bytes')
    await until(() => readdir(hp.exchange).length === 0)
    expect(hp.heard.every(a => !JSON.stringify(a).includes('clip bytes') && !JSON.stringify(a).includes('preview"'))).toBe(true)
  })

  it('fails what is still asked when the plugin goes, and asks nothing after', async () => {
    const hp = plugin(() => undefined)
    const waiting = hp.link.http('GET', '/slow')
    await settle()
    hp.toEngine.end()
    await expect(waiting).rejects.toThrow('stopped Studio’s engine')
    expect(hp.link.isOpen()).toBe(false)
    await expect(hp.link.rpc('session.steer')).rejects.toThrow('stopped')
  })

  it('stops waiting on an abort, and the late answer finds nobody', async () => {
    const hp = plugin(() => undefined)
    const ac = new AbortController()
    const waiting = hp.link.http('GET', '/slow', undefined, 60_000, ac.signal)
    ac.abort()
    await expect(waiting).rejects.toMatchObject({ name: 'AbortError' })
    hp.toEngine.write(JSON.stringify({ id: 1, ok: true, value: 1 }) + '\n')
    await settle()
  })

  it('names its platform in the plugin’s words', () => {
    expect([platformWord('win32'), platformWord('darwin'), platformWord('linux'), platformWord('freebsd')]).toEqual(['windows', 'mac', 'linux', 'linux'])
  })

  it('says which wire it speaks first', async () => {
    const hp = plugin(() => undefined)
    hp.link.hello({ computer: 'hermes-host' })
    await until(() => hp.heard.length > 0)
    expect(hp.heard[0]).toMatchObject({ t: 'hello', v: WIRE_VERSION, computer: 'hermes-host' })
  })
})

function readdir(d: string): string[] {
  try {
    return readdirSync(d)
  } catch {
    return []
  }
}

describe('HostEngine', () => {
  it('is a computer of its own to the plugin: a bot starts a film there, in Studio’s folder of the Hermes home, and the film’s copy goes up', async () => {
    const root = tmp()
    const results: { id: string; result: Record<string, unknown> }[] = []
    const puts: { path: string; body: Record<string, unknown> }[] = []
    let gave = false
    const hp = plugin(a => {
      if (a.t !== 'http') return { ok: false, error: 'no' }
      const path = a.path ?? ''
      if (path.endsWith('/capabilities')) return { ok: true, value: { capabilities: ['studio', 'studio-films'] } }
      if (path.includes('/studio/next?')) {
        if (gave) return undefined
        gave = true
        return { ok: true, value: { requests: [{ id: 'r1', profile: 'nahida', bot: 'Nahida', session: 's-1', tool: 'join', args: { start: true, title: 'Bike repair' } }] } }
      }
      if (path.endsWith('/studio/result')) {
        results.push(a.body as { id: string; result: Record<string, unknown> })
        return { ok: true, value: {} }
      }
      if (a.method === 'PUT' && path.includes('/studio/films/')) {
        puts.push({ path, body: a.body as Record<string, unknown> })
        return { ok: true, value: { ok: true } }
      }
      return { ok: true, value: {} }
    })
    const engine = new HostEngine({ root, link: hp.link, tools: null, watch: false })
    stops.push(() => engine.stop())
    engine.start()
    await until(() => results.length > 0)
    const r = results[0]
    expect(r).toMatchObject({ computer: HOST_COMPUTER.id, id: 'r1', result: { ok: true, production: 'Bike repair' } })
    // the bot reads where its film is
    expect(String((r.result.data as { brief?: string }).brief)).toContain("on the person directing's Hermes host")
    // the poll names the engine as the computer it is
    const next = hp.heard.find(a => a.path?.includes('/studio/next?'))!
    expect(new URLSearchParams(next.path!.split('?')[1]).get('computer')).toBe('hermes-host')
    expect(new URLSearchParams(next.path!.split('?')[1]).get('name')).toBe('Hermes host')
    // the film is in Studio's folder of the Hermes home, and Home's list there has it
    const film = engine.films.list()[0]
    expect(film).toMatchObject({ title: 'Bike repair', folder: join(root, 'films', 'Bike repair') })
    expect(existsSync(join(root, 'films', 'Bike repair', '.conduit-studio'))).toBe(true)
    // and its copy for the phone goes up under this computer
    await until(() => puts.some(p => p.path.includes(`/studio/films/${film.id}`)), 6_000)
    expect(puts.find(p => p.path.includes(`/studio/films/${film.id}`))!.path).toContain('computer=hermes-host')
  })

  it('takes a sent film whose earlier folder here is gone, instead of saying it has it', () => {
    const root = tmp()
    // Home's list still names the film, its folder removed outside Studio
    writeFileSync(join(root, 'registry.json'), JSON.stringify([{ id: 'a1b2c3d4e5', title: 'Duel', folder: join(root, 'films', 'Duel'), opened: 1 }]))
    const move = join(root, 'engine', 'moves', '0123456789abcdef0123')
    mkdirSync(join(move, 'staging', '.conduit-studio'), { recursive: true })
    writeFileSync(join(move, 'staging', '.conduit-studio', 'state.json'), JSON.stringify({ id: 'a1b2c3d4e5', title: 'Duel' }))
    writeFileSync(join(move, 'manifest.json'), JSON.stringify({ film: 'a1b2c3d4e5', folder: 'Duel' }))
    writeFileSync(join(move, 'ready.json'), JSON.stringify({ from: '/pc/Duel' }))
    const engine = new HostEngine({ root, link: plugin(() => ({ ok: true, value: {} })).link, tools: null, watch: false })
    stops.push(() => engine.stop())
    engine.moves()
    expect(existsSync(join(move, 'failed.json'))).toBe(false)
    expect(existsSync(join(move, 'adopted.json'))).toBe(true)
  })

  it('takes a sent film whose open folder here was removed, and serves the one sent', () => {
    const root = tmp()
    const engine = new HostEngine({ root, link: plugin(() => ({ ok: true, value: {} })).link, tools: null, watch: false })
    stops.push(() => engine.stop())
    const folder = join(root, 'films', 'Duel')
    mkdirSync(join(folder, '.conduit-studio'), { recursive: true })
    writeFileSync(join(folder, '.conduit-studio', 'state.json'), JSON.stringify({ id: 'a1b2c3d4e5', title: 'Duel' }))
    const old = engine.films.openFolder(folder)
    expect(old.id).toBe('a1b2c3d4e5')
    // a change of its own still waiting to be saved, then the folder removed outside Studio while it was open
    old.changed()
    rmSync(folder, { recursive: true, force: true })
    const move = join(root, 'engine', 'moves', '0123456789abcdef0123')
    mkdirSync(join(move, 'staging', '.conduit-studio'), { recursive: true })
    writeFileSync(join(move, 'staging', '.conduit-studio', 'state.json'), JSON.stringify({ id: 'a1b2c3d4e5', title: 'Duel sent' }))
    writeFileSync(join(move, 'manifest.json'), JSON.stringify({ film: 'a1b2c3d4e5', folder: 'Duel' }))
    writeFileSync(join(move, 'ready.json'), JSON.stringify({ from: '/pc/Duel' }))
    engine.moves()
    expect(existsSync(join(move, 'adopted.json'))).toBe(true)
    const served = engine.films.byId('a1b2c3d4e5')!
    expect(served).not.toBe(old)
    expect(served.title).toBe('Duel sent')
    // and nothing of the old one was written over the record sent
    expect(JSON.parse(readFileSync(join(served.folder, '.conduit-studio', 'state.json'), 'utf8')).title).toBe('Duel sent')
  })

  it('lets a film whose folder was removed go, with no save into the folder that went', async () => {
    const root = tmp()
    const engine = new HostEngine({ root, link: plugin(() => ({ ok: true, value: {} })).link, tools: null, watch: false })
    stops.push(() => engine.stop())
    const folder = join(root, 'films', 'Gone')
    mkdirSync(join(folder, '.conduit-studio'), { recursive: true })
    writeFileSync(join(folder, '.conduit-studio', 'state.json'), JSON.stringify({ id: 'c1c2c3c4c5', title: 'Gone' }))
    const p = engine.films.openFolder(folder)
    rmSync(folder, { recursive: true, force: true })
    // a change after the folder went: its save, from a timer, is skipped rather than thrown, and nothing is told of
    // it (a copy for the phone written then would make the folder again)
    let told = 0
    p.on('change', () => told++)
    p.changed()
    await new Promise(r => setTimeout(r, 80))
    expect(told).toBe(0)
    expect(existsSync(folder)).toBe(false)
    writeMirror(join(folder, '.conduit-studio'), { done: [], previews: {} })
    expect(existsSync(folder)).toBe(false)
    // and after a few passes that still find it gone, it is let go, with no move waiting
    engine.moves()
    engine.moves()
    expect(engine.films.open.has('c1c2c3c4c5')).toBe(true)
    engine.moves()
    expect(engine.films.open.has('c1c2c3c4c5')).toBe(false)
    expect(engine.films.list().some(e => e.id === 'c1c2c3c4c5')).toBe(false)
  })

  it('keeps a film whose folder is gone for only one pass, and lets it go after several gone passes', () => {
    const root = tmp()
    const engine = new HostEngine({ root, link: plugin(() => ({ ok: true, value: {} })).link, tools: null, watch: false })
    stops.push(() => engine.stop())
    const folder = join(root, 'films', 'Back')
    mkdirSync(join(folder, '.conduit-studio'), { recursive: true })
    writeFileSync(join(folder, '.conduit-studio', 'state.json'), JSON.stringify({ id: 'b1b2b3b4b5', title: 'Back' }))
    engine.films.openFolder(folder)
    // a folder missing for one pass (unmounted or renamed for a moment) comes back: the film stays
    rmSync(folder, { recursive: true, force: true })
    engine.moves()
    mkdirSync(join(folder, '.conduit-studio'), { recursive: true })
    writeFileSync(join(folder, '.conduit-studio', 'state.json'), JSON.stringify({ id: 'b1b2b3b4b5', title: 'Back' }))
    engine.moves()
    rmSync(folder, { recursive: true, force: true })
    engine.moves()
    engine.moves()
    expect(engine.films.open.has('b1b2b3b4b5')).toBe(true)
    expect(engine.films.list().some(e => e.id === 'b1b2b3b4b5')).toBe(true)
    // three gone passes in a row: let go
    engine.moves()
    expect(engine.films.open.has('b1b2b3b4b5')).toBe(false)
    expect(engine.films.list().some(e => e.id === 'b1b2b3b4b5')).toBe(false)
  })

  it('lets a listed film go whose folder was removed while the engine was stopped', () => {
    const root = tmp()
    // Home's list names it, its folder gone before this engine started: it never opens
    writeFileSync(join(root, 'registry.json'), JSON.stringify([{ id: 'd1d2d3d4d5', title: 'Away', folder: join(root, 'films', 'Away'), opened: 1 }]))
    mkdirSync(join(root, 'engine'), { recursive: true })
    const engine = new HostEngine({ root, link: plugin(() => ({ ok: true, value: {} })).link, tools: null, watch: false })
    stops.push(() => engine.stop())
    // listed films get the same grace as open ones: one missing pass is not enough to let it go
    engine.moves()
    engine.moves()
    expect(engine.films.list().map(e => e.id)).toEqual(['d1d2d3d4d5'])
    engine.moves()
    expect(engine.films.list()).toEqual([])
    // and its copy for the phone is asked off, as an open film's is
    const forgotten = JSON.parse(readFileSync(join(root, 'engine', 'forgotten-films.json'), 'utf8')) as { id: string }[]
    expect(forgotten.map(f => f.id)).toContain('d1d2d3d4d5')
  })

  it('keeps a listed film whose folder is briefly missing, and starts the count again when it is back', () => {
    const root = tmp()
    const away = join(root, 'films', 'Away')
    writeFileSync(join(root, 'registry.json'), JSON.stringify([{ id: 'd1d2d3d4d5', title: 'Away', folder: away, opened: 1 }]))
    mkdirSync(join(root, 'engine'), { recursive: true })
    const engine = new HostEngine({ root, link: plugin(() => ({ ok: true, value: {} })).link, tools: null, watch: false })
    stops.push(() => engine.stop())
    // a folder on a volume that mounts late: one pass finds it missing, the next finds it there again
    engine.moves()
    mkdirSync(join(away, '.conduit-studio'), { recursive: true })
    writeFileSync(join(away, '.conduit-studio', 'state.json'), JSON.stringify({ id: 'd1d2d3d4d5', title: 'Away' }))
    engine.moves()
    expect(engine.films.list().map(e => e.id)).toEqual(['d1d2d3d4d5'])
    expect(existsSync(join(root, 'engine', 'forgotten-films.json'))).toBe(false)
    // gone again: the count starts over, so two more misses do not let it go
    rmSync(away, { recursive: true, force: true })
    engine.moves()
    engine.moves()
    expect(engine.films.list().map(e => e.id)).toEqual(['d1d2d3d4d5'])
    engine.moves()
    expect(engine.films.list()).toEqual([])
  })

  it('steps a listed gone film aside for a sent film in its folder name, asking its copy for the phone off', () => {
    const root = tmp()
    const filmsDir = join(root, 'films')
    const gone = join(filmsDir, 'Duel')
    writeFileSync(join(root, 'registry.json'), JSON.stringify([{ id: 'd1d2d3d4d5', title: 'Duel', folder: gone, opened: 1 }]))
    mkdirSync(join(root, 'engine'), { recursive: true })
    const engine = new HostEngine({ root, link: plugin(() => ({ ok: true, value: {} })).link, tools: null, watch: false })
    stops.push(() => engine.stop())
    // the old film's folder is gone; a different film staged under the same folder name waits at engine start
    const move = join(root, 'engine', 'moves', 'fedcba9876543210fedc')
    mkdirSync(join(move, 'staging', '.conduit-studio'), { recursive: true })
    writeFileSync(join(move, 'staging', '.conduit-studio', 'state.json'), JSON.stringify({ id: 'f6e5d4c3b2', title: 'Other duel' }))
    writeFileSync(join(move, 'manifest.json'), JSON.stringify({ film: 'f6e5d4c3b2', folder: 'Duel' }))
    writeFileSync(join(move, 'ready.json'), JSON.stringify({ from: '/pc/Duel' }))
    // the first pass finds the folder missing and steps the listed film aside before the arrival lands
    engine.moves()
    expect(JSON.parse(readFileSync(join(move, 'adopted.json'), 'utf8'))).toEqual({ film: 'f6e5d4c3b2' })
    expect(engine.films.list().map(e => e.id)).toEqual(['f6e5d4c3b2'])
    expect(engine.films.byId('d1d2d3d4d5')).toBeUndefined()
    // and the old film's copy for the phone is asked off, not left as a ghost
    const forgotten = JSON.parse(readFileSync(join(root, 'engine', 'forgotten-films.json'), 'utf8')) as { id: string }[]
    expect(forgotten.map(f => f.id)).toContain('d1d2d3d4d5')
  })

  it('serves the one sent for a film whose open folder was removed, when an engine took the send and stopped before answering', () => {
    const root = tmp()
    const engine = new HostEngine({ root, link: plugin(() => ({ ok: true, value: {} })).link, tools: null, watch: false })
    stops.push(() => engine.stop())
    const folder = join(root, 'films', 'Duel')
    mkdirSync(join(folder, '.conduit-studio'), { recursive: true })
    writeFileSync(join(folder, '.conduit-studio', 'state.json'), JSON.stringify({ id: 'a1b2c3d4e5', title: 'Duel' }))
    const old = engine.films.openFolder(folder)
    old.changed()
    rmSync(folder, { recursive: true, force: true })
    // claimed (taken.json, not ready.json) by an engine that stopped before it moved the folder
    const move = join(root, 'engine', 'moves', '0123456789abcdef0123')
    mkdirSync(join(move, 'staging', '.conduit-studio'), { recursive: true })
    writeFileSync(join(move, 'staging', '.conduit-studio', 'state.json'), JSON.stringify({ id: 'a1b2c3d4e5', title: 'Duel sent' }))
    writeFileSync(join(move, 'manifest.json'), JSON.stringify({ film: 'a1b2c3d4e5', folder: 'Duel' }))
    writeFileSync(join(move, 'taken.json'), JSON.stringify({ from: '/pc/Duel' }))
    engine.moves()
    expect(existsSync(join(move, 'adopted.json'))).toBe(true)
    const served = engine.films.byId('a1b2c3d4e5')!
    expect(served).not.toBe(old)
    expect(served.title).toBe('Duel sent')
    expect(JSON.parse(readFileSync(join(served.folder, '.conduit-studio', 'state.json'), 'utf8')).title).toBe('Duel sent')
  })

  it('steps a listed gone film aside when the sent film’s folder name differs only in case', () => {
    const root = tmp()
    const filmsDir = join(root, 'films')
    const gone = join(filmsDir, 'Duel')
    writeFileSync(join(root, 'registry.json'), JSON.stringify([{ id: 'd1d2d3d4d5', title: 'Duel', folder: gone, opened: 1 }]))
    mkdirSync(join(root, 'engine'), { recursive: true })
    const engine = new HostEngine({ root, link: plugin(() => ({ ok: true, value: {} })).link, tools: null, watch: false, foldCase: true })
    stops.push(() => engine.stop())
    const move = join(root, 'engine', 'moves', 'fedcba9876543210fedc')
    mkdirSync(join(move, 'staging', '.conduit-studio'), { recursive: true })
    writeFileSync(join(move, 'staging', '.conduit-studio', 'state.json'), JSON.stringify({ id: 'f6e5d4c3b2', title: 'Other duel' }))
    writeFileSync(join(move, 'manifest.json'), JSON.stringify({ film: 'f6e5d4c3b2', folder: 'duel' }))
    writeFileSync(join(move, 'ready.json'), JSON.stringify({ from: '/pc/duel' }))
    engine.moves()
    expect(engine.films.list().map(e => e.id)).toEqual(['f6e5d4c3b2'])
    const forgotten = JSON.parse(readFileSync(join(root, 'engine', 'forgotten-films.json'), 'utf8')) as { id: string }[]
    expect(forgotten.map(f => f.id)).toContain('d1d2d3d4d5')
  })

  it('passes over a hand-edited registry entry with no folder instead of stopping every pass', () => {
    const root = tmp()
    const kept = join(root, 'films', 'Kept')
    mkdirSync(join(kept, '.conduit-studio'), { recursive: true })
    writeFileSync(join(root, 'registry.json'), JSON.stringify([{ id: 'e1e2e3e4e5', title: 'Broken' }, { id: 'a9a8a7a6a5', folder: kept }]))
    const engine = new HostEngine({ root, link: plugin(() => ({ ok: true, value: {} })).link, tools: null, watch: false })
    stops.push(() => engine.stop())
    expect(() => engine.moves()).not.toThrow()
    // one with no title or time is kept, with empty ones a title search can read
    expect(engine.films.list()).toEqual([{ id: 'a9a8a7a6a5', folder: kept, title: '', opened: 0 }])
    expect(engine.films.byTitle('Anything')).toBeUndefined()
  })

  it('gives another film sent into a gone film’s folder name its own record, not the gone one', () => {
    const root = tmp()
    const engine = new HostEngine({ root, link: plugin(() => ({ ok: true, value: {} })).link, tools: null, watch: false })
    stops.push(() => engine.stop())
    const folder = join(root, 'films', 'Duel')
    mkdirSync(join(folder, '.conduit-studio'), { recursive: true })
    writeFileSync(join(folder, '.conduit-studio', 'state.json'), JSON.stringify({ id: 'a1b2c3d4e5', title: 'Duel' }))
    const old = engine.films.openFolder(folder)
    old.changed()
    rmSync(folder, { recursive: true, force: true })
    // a different film, under the same folder name
    const move = join(root, 'engine', 'moves', 'fedcba9876543210fedc')
    mkdirSync(join(move, 'staging', '.conduit-studio'), { recursive: true })
    writeFileSync(join(move, 'staging', '.conduit-studio', 'state.json'), JSON.stringify({ id: 'f6e5d4c3b2', title: 'Other duel' }))
    writeFileSync(join(move, 'manifest.json'), JSON.stringify({ film: 'f6e5d4c3b2', folder: 'Duel' }))
    writeFileSync(join(move, 'ready.json'), JSON.stringify({ from: '/pc/Duel' }))
    engine.moves()
    expect(JSON.parse(readFileSync(join(move, 'adopted.json'), 'utf8'))).toEqual({ film: 'f6e5d4c3b2' })
    expect(engine.films.byId('f6e5d4c3b2')?.title).toBe('Other duel')
    expect(engine.films.byId('a1b2c3d4e5')).toBeUndefined()
    expect(JSON.parse(readFileSync(join(folder, '.conduit-studio', 'state.json'), 'utf8')).title).toBe('Other duel')
  })

  it('steps a gone film aside for an arrival whose folder name differs only in case, where the file system ignores case', () => {
    const root = tmp()
    const engine = new HostEngine({ root, link: plugin(() => ({ ok: true, value: {} })).link, tools: null, watch: false, foldCase: true })
    stops.push(() => engine.stop())
    const folder = join(root, 'films', 'Duel')
    mkdirSync(join(folder, '.conduit-studio'), { recursive: true })
    writeFileSync(join(folder, '.conduit-studio', 'state.json'), JSON.stringify({ id: 'a1b2c3d4e5', title: 'Duel' }))
    const old = engine.films.openFolder(folder)
    old.changed()
    rmSync(folder, { recursive: true, force: true })
    // a different film, whose folder name reads as the same folder on a case-insensitive host
    const move = join(root, 'engine', 'moves', 'fedcba9876543210fedc')
    mkdirSync(join(move, 'staging', '.conduit-studio'), { recursive: true })
    writeFileSync(join(move, 'staging', '.conduit-studio', 'state.json'), JSON.stringify({ id: 'f6e5d4c3b2', title: 'Other duel' }))
    writeFileSync(join(move, 'manifest.json'), JSON.stringify({ film: 'f6e5d4c3b2', folder: 'duel' }))
    writeFileSync(join(move, 'ready.json'), JSON.stringify({ from: '/pc/duel' }))
    engine.moves()
    expect(existsSync(join(move, 'adopted.json'))).toBe(true)
    expect(engine.films.byId('f6e5d4c3b2')?.title).toBe('Other duel')
    expect(engine.films.byId('a1b2c3d4e5')).toBeUndefined()
    expect(engine.films.open.has('a1b2c3d4e5')).toBe(false)
  })

  it('refuses what only Studio’s window on a computer does, and a scene page says it waits for one', async () => {
    const root = tmp()
    const hp = plugin(() => ({ ok: false, status: 404, error: 'Not Found' }))
    const engine = new HostEngine({ root, link: hp.link, tools: null, watch: false })
    stops.push(() => engine.stop())
    const p = engine.films.startRemote('Duel')
    await expect(engine.act(p, { op: 'reveal' } as never)).rejects.toThrow('Only Studio on a computer does that (reveal).')
    await engine.act(p, { op: 'configure', title: 'Duel 2' } as never)
    expect(engine.films.list()[0].title).toBe('Duel 2')
    await expect(hostRenderer.render('about:blank', join(root, 'x.mp4'), {} as never)).rejects.toThrow('renders only on a computer with CollaborativeIA Studio open')
  })
})
