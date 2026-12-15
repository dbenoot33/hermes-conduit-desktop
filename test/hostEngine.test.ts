import { afterEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { PassThrough } from 'node:stream'
import { HOST_COMPUTER, HostEngine, hostRenderer, platformWord } from '../src/host/engine'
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
    expect(existsSync(join(move, 'failed.json')) ? readFileSync(join(move, 'failed.json'), 'utf8') : '').toBe('')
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

  it('refuses what only Studio’s window on a computer does, and a scene page says it waits for one', async () => {
    const root = tmp()
    const hp = plugin(() => ({ ok: false, status: 404, error: 'Not Found' }))
    const engine = new HostEngine({ root, link: hp.link, tools: null, watch: false })
    stops.push(() => engine.stop())
    const p = engine.films.startRemote('Duel')
    await expect(engine.act(p, { op: 'reveal' } as never)).rejects.toThrow('Only Studio on a computer does that (reveal).')
    await engine.act(p, { op: 'configure', title: 'Duel 2' } as never)
    expect(engine.films.list()[0].title).toBe('Duel 2')
    await expect(hostRenderer.render('about:blank', join(root, 'x.mp4'), {} as never)).rejects.toThrow('renders only on a computer with Conduit Studio open')
  })
})
