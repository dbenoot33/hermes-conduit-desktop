import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { NO_CHOICES, arranged, hide, listed, openOn, opener, readChoices, step, unhide, type RoomChoices } from '../src/shared/roomChoices'
import { ROOMS_KEY, RoomsKept, fitting, hostRooms } from '../src/main/studio/roomKept'

const a = (id: string, name = id) => ({ id, name })
const ids = (l: { id: string }[]) => l.map(x => x.id)

describe('a film’s Room as the person keeps it (the phone’s StudioRoomChoices)', () => {
  const agents = [a('a'), a('b'), a('c')]
  it('opens on the one chosen, also when it joined again under another id, never guessing between two', () => {
    const c = openOn(NO_CHOICES, a('old', 'Claude Code'))
    expect(opener(c, [a('x'), a('new', 'Claude Code')])?.id).toBe('new')
    expect(opener(c, [a('new', 'Claude Code'), a('other', 'Claude Code')])).toBeUndefined()
    expect(opener(c, [a('new', 'Claude Code'), a('old', 'Claude Code')])?.id).toBe('old')
    expect(opener(openOn(c, null), agents)).toBeUndefined()
  })
  it('hides and brings back in place, no longer opening on the hidden one', () => {
    const c = hide(openOn(NO_CHOICES, a('b')), a('b'), agents)
    expect(ids(listed(c, agents))).toEqual(['a', 'c'])
    expect(c.first).toBeUndefined()
    expect(ids(listed(unhide(c, a('b')), agents))).toEqual(['a', 'b', 'c'])
  })
  it('keeps the order, new agents last', () => {
    const c = step(hide(NO_CHOICES, a('a'), agents), a('c'), -1, agents)
    expect(ids(listed(c, agents))).toEqual(['c', 'b'])
    expect(ids(listed(unhide(c, a('a')), [a('new'), ...agents]))).toEqual(['c', 'b', 'a', 'new'])
    expect(step(c, a('c'), -1, agents)).toBe(c)
  })
  it('reads what the phone writes, and nothing else', () => {
    expect(readChoices({ first: a('a'), order: [a('a')], hidden: [], at: 5 })).toEqual({ first: a('a'), order: [a('a')], hidden: [], at: 5 })
    expect(readChoices({ at: 5, order: [{ id: 1 }] })).toEqual({ order: [], hidden: [], at: 5 })
    expect(readChoices('x')).toBeNull()
  })
})

describe('kept here and with the phone’s', () => {
  /** A host with a set of values per profile, as the plugin keeps them. */
  function setup(copies: Record<string, Record<string, RoomChoices>> = {}, clock = 1000) {
    const file = join(mkdtempSync(join(tmpdir(), 'rooms-')), 'rooms.json')
    const puts: string[] = []
    const link = {
      open: true,
      isOpen: () => link.open,
      http: async <T>(method: string, path: string, body?: unknown): Promise<T> => {
        const profile = new URL(path, 'http://x').searchParams.get('profile') ?? ''
        if (profile === 'gone') throw new Error('404')
        if (method === 'PUT') {
          puts.push(profile)
          copies[profile] = (body as { changes: Record<string, Record<string, RoomChoices>> }).changes[ROOMS_KEY]
        }
        return { values: copies[profile] ? { [ROOMS_KEY]: { value: copies[profile] } } : {} } as T
      }
    }
    const changed: string[] = []
    const make = () => new RoomsKept({ file: () => file, where: () => ({ host: 'h', profiles: ['nahida', 'nahida', 'gone', ''] }), link: () => link, computer: () => 'computer-1', changed: f => changed.push(f), now: () => clock * 1000 })
    return { kept: make(), make, copies, puts, link, changed, file }
  }
  const first = (id: string, at: number): RoomChoices => ({ first: a(id), order: [], hidden: [], at })

  it('takes the newest of the host’s copies and evens them out, leaving other films alone', async () => {
    const s = setup({ '': { film: first('main', 10), other: first('o', 7) }, nahida: { film: first('phone', 20) } })
    s.kept.seen('film')
    await s.kept.sync('film')
    expect(s.kept.of('film').first?.id).toBe('phone')
    expect(s.changed).toEqual(['film'])
    expect(s.puts).toEqual([''])
    expect(s.copies['']).toEqual({ film: first('phone', 20), other: first('o', 7) })
  })
  it('sends a change to every copy, later than what it replaced', async () => {
    const s = setup({ '': { film: first('phone', 5000) } })
    await s.kept.sync('film')
    s.kept.set('film', openOn(s.kept.of('film'), a('coordinator')))
    await s.kept.sync('film')
    expect(s.copies[''].film).toEqual(first('coordinator', 5001))
    expect(s.copies.nahida.film).toEqual(first('coordinator', 5001))
  })
  it('still sends to the others when one profile can’t be written', async () => {
    const s = setup()
    const http = s.link.http
    s.link.http = async (method, path, body) => {
      if (method === 'PUT' && !path.includes('profile=')) throw new Error('500')
      return http(method, path, body)
    }
    s.kept.set('film', openOn(NO_CHOICES, a('coordinator')))
    await s.kept.sync('film')
    expect(s.copies['']).toBeUndefined()
    expect(s.copies.nahida.film.first?.id).toBe('coordinator')
  })
  it('works with no Hermes, and sends what changed meanwhile once there is one', async () => {
    const s = setup()
    s.link.open = false
    s.kept.set('film', openOn(NO_CHOICES, a('coordinator')))
    await s.kept.sync('film')
    expect(s.puts).toEqual([])
    const again = s.make()
    expect(again.of('film').first?.id).toBe('coordinator')
    again.seen('film')
    s.link.open = true
    again.seen('film')
    await again.sync('film')
    expect(s.copies[''].film.first?.id).toBe('coordinator')
  })
  it('starts empty from a broken file, and refuses what isn’t choices', () => {
    const s = setup()
    writeFileSync(s.file, '{')
    expect(s.kept.of('film')).toEqual(NO_CHOICES)
    expect(() => s.kept.set('film', 'x')).toThrow()
    s.kept.set('film', NO_CHOICES)
    expect(JSON.parse(readFileSync(s.file, 'utf8')).film.at).toBe(1000)
  })
  it('stays under what the host takes, the newest films first', () => {
    const many = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`film-${i}`, { order: [a('エージェント'.repeat(5))], hidden: [], at: i } as RoomChoices]))
    const out = fitting(many)
    expect(Buffer.byteLength(JSON.stringify(out))).toBeLessThan(16 * 1024)
    expect(out['film-299']).toBeTruthy()
    expect(out['film-0']).toBeUndefined()
    expect(hostRooms({ values: { [ROOMS_KEY]: { value: [1] } } })).toEqual({})
  })
})

it('keeps a place for an agent that is away, and never guesses between two of the chosen one’s name', () => {
  const [one, two, away, back, twin] = [['one'], ['two'], ['away', 'Editor'], ['back', 'Editor'], ['twin', 'Editor']].map(([id, name]) => ({ id, name: name ?? id }))
  const c = openOn(step({ ...NO_CHOICES, order: [one, away, two] }, two, -1, [one, two]), away)
  expect(arranged(c, [one, two, back]).map(a => a.id)).toEqual(['two', 'one', 'back'])
  expect(opener(c, [one, back])?.id).toBe('back')
  expect(opener(c, [one, back, twin])).toBeUndefined()
  expect(opener(hide(c, twin, [one, back, twin]), [one, back, twin])).toBeUndefined()
})
