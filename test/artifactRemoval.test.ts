// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { changeKeptLists, changeRemoved, checkFiles, deleteFiles, goneIn, keptPathsOf, undoRemoved } from '../src/renderer/src/state/artifactRemoval'
import { feedItems, listPath, nextStore, parseItem, parsePage, parsePins, pinsPath, withoutRows, type ArtifactItem } from '../src/renderer/src/state/artifacts'
import { setPictureHost } from '../src/renderer/src/state/gatewayPictures'
import { answerKeeper, answerOut, keptAnswer, setKeptAnswersHost } from '../src/renderer/src/state/keptAnswers'
import { expectAccessible } from './axe'
import { settle } from './hookHarness'

const http = vi.fn()
const keptHttp = vi.fn()
vi.mock('../src/renderer/src/gateway', () => ({
  gateway: { http: (...args: unknown[]) => http(...args) },
  GatewayError: class extends Error {}
}))

const HERE = 'https://here.example'
const FAR = 'https://far.example'
const PLUGIN = '/api/plugins/conduit_push/artifacts'
type Row = Record<string, unknown>
const file = (path: string, seconds: number, extra: Row = {}): Row => ({
  kind: 'document',
  source: 'written',
  session_id: 's1',
  session_title: 'Chat',
  message_id: seconds,
  timestamp: seconds,
  path,
  exists: true,
  size: 10,
  ...extra
})
const link = (url: string, seconds: number): Row => ({ kind: 'link', source: 'link', session_id: 's1', session_title: 'Chat', message_id: seconds, timestamp: seconds, url })
const item = (row: Row) => parseItem(row) as ArtifactItem

/** A host with files, lists by profile, and what each request asked of it. */
let lists: Record<string, Row[]>
let removed: Record<string, Set<string>>
let pins: Row[]
let disk: Map<string, string>
/** The files of a profile that works on a machine of its own; the others share `disk`. */
let machines: Record<string, Map<string, string>>
let capabilities: string[]
let sent: { path: string; profile: string; body: Record<string, unknown>; host: unknown }[]
let refuse: (path: string, profile: string) => unknown

const answer = async (method: string, address: string, body: Record<string, unknown>, _ms?: number, _signal?: unknown, host?: unknown) => {
  const url = new URL(address, 'https://x')
  const profile = url.searchParams.get('profile') ?? 'default'
  const files = machines[profile] ?? disk
  if (address.includes('/capabilities')) return { ok: true, version: '0.350.0', capabilities }
  if (method === 'GET' && url.pathname === `${PLUGIN}/pins`) return { ok: true, pins: profile === 'default' ? pins.map(pin => ({ ...pin, exists: disk.has(pin.path as string) })) : [] }
  if (method === 'GET') {
    const gone = removed[profile] ?? new Set()
    const show = url.searchParams.get('removed') === 'show'
    const rows = (lists[profile] ?? [])
      .map((row): Row => ({ ...row, ...(row.path ? { exists: files.has(row.path as string) } : {}), ...(gone.has((row.path ?? row.url) as string) ? { removed: true } : {}) }))
      .filter(row => (show || !row.removed) && (url.searchParams.get('missing') !== 'hide' || row.exists !== false))
    return { ok: true, items: rows, next_before: null }
  }
  const path = url.pathname.slice(PLUGIN.length)
  sent.push({ path, profile, body, host })
  const failure = refuse(path, profile)
  if (failure) throw failure
  if (path === '/removed') {
    const set = (removed[profile] ??= new Set())
    const was = Object.fromEntries(((body.remove as string[]) ?? []).filter(id => set.has(id)).map(id => [id, 100]))
    for (const id of (body.remove as string[]) ?? []) set.add(id)
    for (const id of (body.restore as string[]) ?? []) if (!(body.was as Row | undefined)?.[id]) set.delete(id)
    return { ok: true, changed: 1, ...(Object.keys(was).length ? { was } : {}) }
  }
  if (path === '/files/check')
    return {
      ok: true,
      files: (body.ids as string[]).map(id =>
        id.endsWith('.env') ? { id, refused: 'protected' } : files.has(id) ? { id, path: `/real${id}`, size: 10, link: id.includes('link'), version: files.get(id) } : { id, refused: 'gone' }
      )
    }
  return {
    ok: true,
    results: (body.files as { id: string; version: string }[]).map(({ id, version }) => {
      if (files.get(id) !== version) return { id, status: files.has(id) ? 'changed' : 'gone' }
      files.delete(id)
      return { id, status: 'deleted' }
    })
  }
}

let host: HTMLElement
let unmount: () => void
const draw = async (props: Record<string, unknown> = {}) => {
  const path = '../src/renderer/src/components/ArtifactsPanel.tsx'
  const { ArtifactsPanel } = (await import(/* @vite-ignore */ path)) as { ArtifactsPanel: unknown }
  host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  const render = (more: Record<string, unknown>) => act(() => root.render(createElement(ArtifactsPanel as never, { page: true, sessionIds: [], ...props, ...more } as never)))
  render({})
  unmount = () => act(() => root.unmount())
  await settle()
  return render
}
const names = () => [...host.querySelectorAll('.artifact-name')].map(n => n.textContent)
const button = (text: string, within: Element = host) => [...within.querySelectorAll('button')].find(b => (b.textContent || b.getAttribute('aria-label')) === text)
const press = async (text: string, within?: Element) => {
  const found = button(text, within)
  if (!found) throw new Error(`No "${text}" among ${[...(within ?? host).querySelectorAll('button')].map(b => b.textContent || b.getAttribute('aria-label')).join(' | ')}`)
  act(() => found.click())
  await settle()
}
const rowOf = (name: string) => [...host.querySelectorAll('.artifact-row')].find(r => r.querySelector('.artifact-name')?.textContent === name)!
/** What a list would open on from its kept answer: names, a missing file's in brackets. */
const opensOn = (options: Parameters<typeof listPath>[0]) =>
  parsePage(keptAnswer(listPath(options)), options.showMissing, options.showRemoved).items.map(i => (i.exists ? i.name : `(${i.name})`) + (i.removed ? ' removed' : ''))
const keepRows = (options: Parameters<typeof listPath>[0], rows: Row[]) => answerKeeper(listPath(options))({ ok: true, items: rows, next_before: null })
const pick = (name: string) => act(() => rowOf(name).querySelector<HTMLInputElement>('.artifact-pick')!.click())
const sheet = () => host.querySelector('.artifact-delete-sheet')!
const sentTo = (path: string) => sent.filter(one => one.path === path)

beforeEach(() => {
  localStorage.clear()
  setPictureHost(HERE)
  setKeptAnswersHost(HERE)
  lists = { default: [file('/w/a.pdf', 9), file('/w/b.pdf', 8), link('https://example.com', 7)] }
  removed = {}
  pins = []
  machines = {}
  disk = new Map([
    ['/w/a.pdf', 'v:a'],
    ['/w/b.pdf', 'v:b']
  ])
  capabilities = ['artifacts', 'artifact-pins', 'artifact-remove', 'artifact-delete']
  sent = []
  refuse = () => null
  http.mockReset()
  http.mockImplementation(answer)
  keptHttp.mockReset()
  keptHttp.mockImplementation(async (_url: string, path: string) =>
    path === '/api/profiles' ? { ok: true, result: { profiles: [{ name: 'default' }] } } : { ok: true, result: { ok: true, items: [file('/far/c.pdf', 6)], next_before: null } }
  )
  ;(window as unknown as { conduit: unknown }).conduit = { keptHttp }
})
afterEach(() => {
  unmount?.()
  host?.remove()
  setPictureHost('')
  setKeptAnswersHost('')
  vi.restoreAllMocks()
})

describe('Remove from Artifacts', () => {
  it('takes one out of the lists without asking the host to touch a file, and Undo puts it back', async () => {
    await draw()
    await press('More', rowOf('a.pdf'))
    await press('Remove from Artifacts', host.querySelector('[role="menu"]')!)
    expect(names()).toEqual(['b.pdf', 'example.com'])
    expect(sent.map(one => [one.path, one.body, one.host])).toEqual([['/removed', { remove: ['/w/a.pdf'] }, HERE]])
    expect(disk.has('/w/a.pdf')).toBe(true)
    expect(host.textContent).toContain('Nothing on your Hermes host was deleted.')
    await press('Undo')
    expect(names()).toEqual(['a.pdf', 'b.pdf', 'example.com'])
    expect(host.querySelector('.artifact-removed-note')).toBeNull()
  })

  it('stays out when the list opens again on what it kept, before Hermes answers', async () => {
    await draw()
    await press('More', rowOf('a.pdf'))
    await press('Remove from Artifacts', host.querySelector('[role="menu"]')!)
    unmount()
    http.mockImplementation(() => new Promise(() => undefined))
    await draw()
    expect(names()).toEqual(['b.pdf', 'example.com'])
  })

  it('stays out when a refresh asked before the removal answers after it', async () => {
    await draw()
    const before = await answer('GET', `${PLUGIN}?missing=hide`, {})
    let release = () => undefined as void
    let held = false
    http.mockImplementation((...args: Parameters<typeof answer>) => {
      if (held || args[0] !== 'GET' || !/artifacts\?/.test(args[1])) return answer(...args)
      held = true
      return new Promise(done => (release = () => done(before)))
    })
    await press('↻')
    expect(held).toBe(true)
    await press('More', rowOf('a.pdf'))
    await press('Remove from Artifacts', host.querySelector('[role="menu"]')!)
    release()
    await settle()
    expect(names()).toEqual(['b.pdf', 'example.com'])
  })

  it('removes several at once in every profile the list reads, a link by the address the host gave', async () => {
    lists.atlas = [file('/w/a.pdf', 5)]
    await draw({ otherStores: [{ profile: 'atlas', ids: [], label: 'Atlas' }] })
    await press('Select')
    pick('a.pdf')
    pick('example.com')
    await press('Remove from Artifacts (2)')
    expect(sent.map(one => [one.profile, one.body])).toEqual([
      ['default', { remove: ['/w/a.pdf', 'https://example.com'] }],
      ['atlas', { remove: ['/w/a.pdf', 'https://example.com'] }]
    ])
    expect(names()).toEqual(['b.pdf'])
    expect(host.querySelector('.artifact-pick')).toBeNull()
  })

  it('lists what was removed with Show Removed, to put back', async () => {
    removed.default = new Set(['/w/b.pdf'])
    await draw()
    expect(names()).toEqual(['a.pdf', 'example.com'])
    await press('Show Removed')
    expect(names()).toEqual(['a.pdf', 'b.pdf', 'example.com'])
    expect(rowOf('b.pdf').textContent).toContain('Removed from Artifacts')
    await press('Put Back', rowOf('b.pdf'))
    expect(sent[0]!.body).toEqual({ restore: ['/w/b.pdf'] })
    expect(button('Put Back')).toBeUndefined()
  })

  it('says so and lists again when a profile refuses', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    refuse = path => (path === '/removed' ? new Error('busy') : null)
    await draw()
    await press('More', rowOf('a.pdf'))
    await press('Remove from Artifacts', host.querySelector('[role="menu"]')!)
    expect(host.textContent).toContain('Couldn’t remove from Artifacts')
    expect(names()).toContain('a.pdf')
    expect(button('Undo')).toBeUndefined()
  })

  it('says when only some profiles took it, and undoes it in those alone', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    lists.atlas = [file('/w/a.pdf', 5)]
    refuse = (path, profile) => (path === '/removed' && profile === 'atlas' ? new Error('busy') : null)
    await draw({ otherStores: [{ profile: 'atlas', ids: [], label: 'Atlas' }] })
    await press('More', rowOf('a.pdf'))
    await press('Remove from Artifacts', host.querySelector('[role="menu"]')!)
    expect(host.textContent).toContain('Not everything was taken out, so some may still be listed.')
    expect(names()).toContain('a.pdf')
    sent = []
    await press('Undo')
    expect(sent.map(one => [one.profile, one.body])).toEqual([['default', { restore: ['/w/a.pdf'] }]])
    expect(removed.default!.size).toBe(0)
  })

  it('leaves what an earlier removal took out of another profile out after an Undo', async () => {
    lists.atlas = [file('/w/a.pdf', 5)]
    removed.atlas = new Set(['/w/a.pdf'])
    await draw({ otherStores: [{ profile: 'atlas', ids: [], label: 'Atlas' }] })
    await press('More', rowOf('a.pdf'))
    await press('Remove from Artifacts', host.querySelector('[role="menu"]')!)
    await press('Undo')
    expect([removed.default!.has('/w/a.pdf'), removed.atlas.has('/w/a.pdf')]).toEqual([false, true])
    expect(names()).toContain('a.pdf')
  })

  it('stays out of every list kept for its profile, a chat’s own too, and of no other’s', async () => {
    const lists = [{ sessionIds: ['s1'], showMissing: false }, { sessionIds: ['s1'], showMissing: true }, { showMissing: true, showRemoved: true }, { profile: 'atlas' }]
    for (const options of lists) keepRows(options, [file('/w/a.pdf', 9), file('/w/b.pdf', 8)])
    await draw()
    await press('More', rowOf('a.pdf'))
    await press('Remove from Artifacts', host.querySelector('[role="menu"]')!)
    expect(lists.map(opensOn)).toEqual([['b.pdf'], ['b.pdf'], ['a.pdf removed', 'b.pdf'], ['a.pdf', 'b.pdf']])
    // A delete leaves the row in a list that shows missing files, as missing.
    await press('More', rowOf('b.pdf'))
    await press('Delete from Host…', host.querySelector('[role="menu"]')!)
    await press('Delete from Host', sheet())
    expect(lists.map(opensOn)).toEqual([[], ['(b.pdf)'], ['a.pdf removed', '(b.pdf)'], ['a.pdf', 'b.pdf']])
  })

  it('is back in every kept list after an Undo, and after a Put Back', async () => {
    const chat = { sessionIds: ['s1'], showMissing: false }
    keepRows(chat, [file('/w/a.pdf', 9), file('/w/b.pdf', 8)])
    keepRows({ profile: 'atlas' }, [file('/w/a.pdf', 9)])
    await draw()
    for (const back of ['Undo', 'Put Back']) {
      await press('More', rowOf('a.pdf'))
      await press('Remove from Artifacts', host.querySelector('[role="menu"]')!)
      expect(opensOn(chat)).toEqual(['b.pdf'])
      if (back === 'Put Back') await press('Show Removed')
      await press(back, back === 'Undo' ? host : rowOf('a.pdf'))
      expect(opensOn(chat)).toEqual(['a.pdf', 'b.pdf'])
      expect(opensOn({ profile: 'atlas' })).toEqual(['a.pdf'])
    }
  })

  it('keeps an Undo that failed to try again, for the part that failed and as that removal found it', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    lists.atlas = [file('/w/a.pdf', 5)]
    removed.atlas = new Set(['/w/a.pdf'])
    await draw({ otherStores: [{ profile: 'atlas', ids: [], label: 'Atlas' }] })
    await press('More', rowOf('a.pdf'))
    await press('Remove from Artifacts', host.querySelector('[role="menu"]')!)
    refuse = (path, profile) => (path === '/removed' && profile === 'atlas' ? new Error('busy') : null)
    await press('Undo')
    expect(host.textContent).toContain('Not everything was put back in Artifacts.')
    refuse = () => null
    sent = []
    await press('Try Again')
    expect(sent.map(one => [one.profile, one.body])).toEqual([['atlas', { restore: ['/w/a.pdf'], was: { '/w/a.pdf': 100 } }]])
    expect([removed.default!.has('/w/a.pdf'), removed.atlas.has('/w/a.pdf')]).toEqual([false, true])
    expect(button('Try Again')).toBeUndefined()
  })

  it('offers a Put Back that failed again', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    removed.default = new Set(['/w/a.pdf'])
    await draw()
    await press('Show Removed')
    refuse = path => (path === '/removed' ? new Error('busy') : null)
    await press('Put Back', rowOf('a.pdf'))
    expect(host.querySelector('.artifact-removed-note')!.textContent).toContain('Couldn’t put back in Artifacts')
    refuse = () => null
    await press('Try Again')
    expect(removed.default.size).toBe(0)
    expect(host.querySelector('.artifact-removed-note')).toBeNull()
  })

  it('keeps the keyboard somewhere real through a removal, a refused Undo and a Put Back', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const at = () => (document.activeElement as HTMLElement | null)?.textContent
    const later = () => act(async () => void (await new Promise(done => setTimeout(done, 5))))
    const use = async (name: string, within?: Element) => {
      button(name, within)!.focus()
      await press(name, within)
      await later()
    }
    await draw()
    await press('More', rowOf('a.pdf'))
    await use('Remove from Artifacts', host.querySelector('[role="menu"]')!)
    expect(at()).toBe('Undo')
    // Held while it's asked, in its place.
    let answered = () => {}
    const waiting = new Promise<void>(done => (answered = done))
    http.mockImplementation(async (...args: Parameters<typeof answer>) => {
      if (args[1].includes('/removed')) {
        await waiting
        throw new Error('busy')
      }
      return answer(...args)
    })
    await use('Undo')
    expect([at(), document.activeElement!.getAttribute('aria-disabled')]).toEqual(['Undo', 'true'])
    answered()
    await settle()
    await later()
    expect([at(), document.activeElement!.getAttribute('aria-disabled')]).toEqual(['Try Again', null])
    http.mockImplementation(answer)
    await use('Try Again')
    expect(document.activeElement!.classList).toContain('artifact-list')
    // And from a row, where Put Back goes as it works.
    removed.default = new Set(['/w/b.pdf'])
    await press('Show Removed')
    refuse = path => (path === '/removed' ? new Error('busy') : null)
    await use('Put Back', rowOf('b.pdf'))
    expect(['Put Back', 'Try Again']).toContain(at())
    refuse = () => null
    await use('Put Back', rowOf('b.pdf'))
    expect(document.activeElement!.classList).toContain('artifact-list')
  })

  it('goes to the open file’s Back when its Undo works from there, the list not being on screen', async () => {
    const later = () => act(async () => void (await new Promise(done => setTimeout(done, 5))))
    await draw()
    await press('More', rowOf('a.pdf'))
    await press('Remove from Artifacts', host.querySelector('[role="menu"]')!)
    act(() => rowOf('b.pdf').querySelector<HTMLButtonElement>('.artifact-open, button')!.click())
    await settle()
    expect(host.querySelector('.artifact-list')).toBeNull()
    button('Undo')!.focus()
    await press('Undo')
    await later()
    expect(document.activeElement!.getAttribute('aria-label')).toBe('Back')
  })

  it('changes the kept lists of the dashboard it was made on, though another one shows by then', async () => {
    const chat = { sessionIds: ['s1'] }
    keepRows(chat, [file('/w/a.pdf', 9)])
    setKeptAnswersHost(FAR)
    keepRows(chat, [file('/w/a.pdf', 9)])
    setKeptAnswersHost(HERE)
    await draw()
    const other = answer
    http.mockImplementation(async (...args: Parameters<typeof answer>) => {
      const reply = await other(...args)
      if (args[1].includes('/removed')) setKeptAnswersHost(FAR)
      return reply
    })
    await press('More', rowOf('a.pdf'))
    await press('Remove from Artifacts', host.querySelector('[role="menu"]')!)
    expect(opensOn(chat)).toEqual(['a.pdf'])
    setKeptAnswersHost(HERE)
    expect(opensOn(chat)).toEqual([])
  })
})

describe('Delete from Host', () => {
  it('leaves another profile’s kept lists alone where the file is another machine’s, and changes them where it’s the same', async () => {
    const chat = { profile: 'atlas', sessionIds: ['s2'] }
    for (const own of [true, false]) {
      machines = own ? { atlas: new Map([['/w/a.pdf', 'v:theirs']]) } : {}
      disk.set('/w/a.pdf', 'v:a')
      keepRows(chat, [file('/w/a.pdf', 9)])
      await draw({ otherStores: [{ profile: 'atlas', ids: [], label: 'Atlas' }] })
      sent = []
      await press('More', rowOf('a.pdf'))
      await press('Delete from Host…', host.querySelector('[role="menu"]')!)
      await press('Delete from Host', sheet())
      expect(sentTo('/files/delete').map(one => one.profile)).toEqual(['default'])
      expect(sentTo('/files/check').map(one => one.profile)).toEqual(['default', 'atlas'])
      expect(opensOn(chat)).toEqual([own ? 'a.pdf' : '(a.pdf)'])
      expect(machines.atlas?.has('/w/a.pdf') ?? false).toBe(own)
      unmount()
      host.remove()
    }
  })

  it('changes another profile’s first list too when it was still on its way at the delete', async () => {
    const chat = { profile: 'atlas', sessionIds: ['s2'] }
    await draw({ otherStores: [{ profile: 'atlas', ids: [], label: 'Atlas' }] })
    const answered = answerOut(listPath(chat))
    const keep = answerKeeper(listPath(chat))
    sent = []
    await press('More', rowOf('a.pdf'))
    await press('Delete from Host…', host.querySelector('[role="menu"]')!)
    await press('Delete from Host', sheet())
    expect(sentTo('/files/check').map(one => one.profile)).toEqual(['default', 'atlas'])
    keep({ ok: true, items: [file('/w/a.pdf', 9)], next_before: null })
    answered()
    expect(opensOn(chat)).toEqual(['(a.pdf)'])
  })

  it('has Saved’s kept answer open the copy, also from a read asked before the delete', async () => {
    const saved = file('/w/a.pdf', 9, { pinned_at: 10, kept_path: '/kept/a.pdf' })
    const late = answerKeeper(pinsPath())
    answerKeeper(pinsPath())({ ok: true, pins: [saved] })
    changeKeptLists(HERE, { profile: 'default', ids: ['/w/a.pdf'] }, 'deleted')
    const opens = () => parsePins(keptAnswer(pinsPath())).map(i => [i.exists, i.keptPath])
    expect(opens()).toEqual([[false, '/kept/a.pdf']])
    late({ ok: true, pins: [saved] })
    expect(opens()).toEqual([[false, '/kept/a.pdf']])
  })

  it('names what the check kept back also when everything sent went, and leaves it picked', async () => {
    lists.default!.push(file('/w/.env', 6))
    disk.set('/w/.env', 'v:e')
    await draw()
    await press('Select')
    await press('Select All')
    await press('Delete from Host… (3)')
    await press('Delete from Host', sheet())
    expect([...disk.keys()]).toEqual(['/w/.env'])
    expect(sheet().querySelector('h2')!.textContent).toBe('Some files weren’t deleted')
    expect(sheet().textContent).toContain('Protected, because it can hold keys or passwords')
    expect(sheet().textContent).not.toContain('a.pdf')
    await press('OK', sheet())
    expect(host.querySelector('.artifact-delete-sheet')).toBeNull()
    expect(rowOf('.env').querySelector<HTMLInputElement>('.artifact-pick')!.checked).toBe(true)
  })

  it('asks Hermes again when another profile lists the same path, which may be another machine’s file', async () => {
    lists.atlas = [file('/w/a.pdf', 5)]
    await draw({ otherStores: [{ profile: 'atlas', ids: [], label: 'Atlas' }] })
    // Atlas works on a machine of its own, where the file still is.
    const other = answer
    http.mockImplementation(async (...args: Parameters<typeof answer>) => {
      const reply = (await other(...args)) as { items?: Row[] }
      return args[0] === 'GET' && args[1].includes('profile=atlas') && !args[1].includes('/pins') ? { ok: true, items: lists.atlas, next_before: null } : reply
    })
    await press('More', rowOf('a.pdf'))
    await press('Delete from Host…', host.querySelector('[role="menu"]')!)
    await press('Delete from Host', sheet())
    expect(disk.has('/w/a.pdf')).toBe(false)
    expect(names()).toContain('a.pdf')
  })

  it('shows each file’s real place first, deletes nothing on Cancel, and deletes only once agreed', async () => {
    pins = [file('/w/a.pdf', 9, { pinned_at: 10, kept_path: '/kept/a.pdf' })]
    await draw()
    await press('More', rowOf('a.pdf'))
    await press('Delete from Host…', host.querySelector('[role="menu"]')!)
    expect(sheet().textContent).toContain('/real/w/a.pdf')
    expect(sheet().textContent).toContain('Copies kept in Saved stay.')
    expect(document.activeElement?.textContent).toBe('Cancel')
    await expectAccessible(host)
    await press('Cancel', sheet())
    expect(host.querySelector('.artifact-delete-sheet')).toBeNull()
    expect(sentTo('/files/delete')).toEqual([])

    await press('More', rowOf('a.pdf'))
    await press('Delete from Host…', host.querySelector('[role="menu"]')!)
    await press('Delete from Host', sheet())
    expect(sentTo('/files/delete')).toEqual([{ path: '/files/delete', profile: 'default', host: HERE, body: { files: [{ id: '/w/a.pdf', version: 'v:a' }] } }])
    expect([...disk.keys()]).toEqual(['/w/b.pdf'])
    expect(names()).toEqual(['b.pdf', 'example.com'])
    // The saved copy still opens, from Saved.
    await press('Saved 1')
    expect(rowOf('a.pdf').textContent).toContain('Kept copy')
    expect(sentTo('/removed')).toEqual([])
  })

  it('says which picks stay and why, and what a link and a saved file without a copy lose', async () => {
    lists.default = [file('/w/a.pdf', 9), file('/w/link.pdf', 8), file('/w/.env', 7), link('https://example.com', 6)]
    disk.set('/w/link.pdf', 'v:l').set('/w/.env', 'v:e')
    pins = [file('/w/a.pdf', 9, { pinned_at: 10, not_kept: 'too_large' })]
    await draw()
    await press('Select')
    await press('Select All')
    expect(button('Remove from Artifacts (4)')).toBeTruthy()
    await press('Delete from Host… (3)')
    const [go, stay] = [...sheet().querySelectorAll('.artifact-delete-list')].map(list => list.textContent!)
    expect(go).toContain('Only the link goes, and the file it points to stays.')
    expect(go).toContain('Saved without a copy')
    expect(stay).toContain('Protected, because it can hold keys or passwords')
    expect(stay).toContain('A web link, with no file on the host')
    await press('Delete from Host', sheet())
    expect(disk.has('/w/.env')).toBe(true)
    expect(disk.has('/w/a.pdf') || disk.has('/w/link.pdf')).toBe(false)
  })

  it('keeps a file replaced after the check, says so, and leaves it picked', async () => {
    await draw()
    await press('Select')
    await press('Select All')
    await press('Delete from Host… (2)')
    disk.set('/w/a.pdf', 'v:another')
    await press('Delete from Host', sheet())
    expect(sheet().textContent).toContain('Some files weren’t deleted')
    expect(sheet().textContent).toContain('Changed since you looked')
    expect(sheet().textContent).not.toContain('b.pdf')
    await press('OK', sheet())
    expect(names()).toEqual(['a.pdf', 'example.com'])
    expect(button('Delete from Host… (1)')).toBeTruthy()
  })

  it('warns of a file saved without a copy from another chat, and says when Saved can’t be read', async () => {
    // The panel beside chat s1; the pin was saved from chat s2.
    pins = [file('/w/a.pdf', 3, { session_id: 's2', pinned_at: 10, not_kept: 'too_large' })]
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await draw({ page: false, sessionIds: ['s1'] })
    const ask = async () => {
      await press('More', rowOf('a.pdf'))
      await press('Delete from Host…', host.querySelector('[role="menu"]')!)
    }
    await ask()
    expect(sheet().textContent).toContain('Saved without a copy')
    await press('Cancel', sheet())
    http.mockImplementation((...args: Parameters<typeof answer>) => (args[1].includes('/pins') ? Promise.reject(new Error('away')) : answer(...args)))
    await ask()
    expect(sheet().textContent).toContain('Couldn’t check Saved.')
    expect(button('Delete from Host', sheet())!.disabled).toBe(false)
  })

  it('names all that stayed, and says so when the host never answered', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    lists.default!.push(file('/w/.env', 6))
    disk.set('/w/.env', 'v:e')
    refuse = path => (path === '/files/delete' ? new Error('lost') : null)
    await draw()
    await press('Select')
    await press('Select All')
    await press('Delete from Host… (3)')
    await press('Delete from Host', sheet())
    expect(sheet().querySelector('h2')!.textContent).toBe('Couldn’t confirm the deletion')
    expect(sheet().textContent).toContain('/real/w/a.pdf')
    expect(sheet().textContent).toContain('Protected, because it can hold keys or passwords')
    expect(sentTo('/files/delete')).toHaveLength(1)
  })

  it('never acts on a pick the search took off the screen', async () => {
    vi.useFakeTimers()
    try {
      await draw()
      await press('Select')
      await press('Select All')
      // Images holds none of them.
      await press('Images')
      expect(button('Delete from Host…')!.disabled).toBe(true)
      expect(button('Remove from Artifacts')!.disabled).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('deletes nothing when the check fails, and drops an answer that lands after the profile moved', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    refuse = path => (path === '/files/check' ? new Error('away') : null)
    const render = await draw()
    await press('More', rowOf('a.pdf'))
    await press('Delete from Host…', host.querySelector('[role="menu"]')!)
    expect(host.querySelector('.artifact-delete-sheet')).toBeNull()
    expect(host.textContent).toContain('Nothing was deleted.')

    refuse = () => null
    let release = () => undefined as void
    http.mockImplementation((...args: Parameters<typeof answer>) => (args[1].includes('/files/check') ? new Promise(done => (release = () => done(answer(...args)))) : answer(...args)))
    await press('More', rowOf('a.pdf'))
    await press('Delete from Host…', host.querySelector('[role="menu"]')!)
    expect(sheet().textContent).toContain('Checking which files would go…')
    render({ profile: 'atlas' })
    release()
    await settle()
    expect(host.querySelector('.artifact-delete-sheet')).toBeNull()
    expect(sentTo('/files/delete')).toEqual([])
  })
})

describe('where neither is offered', () => {
  it('hides both from a plugin that doesn’t serve them', async () => {
    capabilities = ['artifacts', 'artifact-pins']
    await draw()
    expect(button('Select')).toBeUndefined()
    expect(button('More', rowOf('a.pdf'))).toBeUndefined()
    expect(http.mock.calls.some(call => String(call[1]).includes('removed='))).toBe(false)
  })

  it('leaves another dashboard’s rows to that dashboard', async () => {
    await draw({
      kept: [{ url: FAR, state: 'live' }],
      dashboards: [
        { url: HERE, name: 'Here', badge: null },
        { url: FAR, name: 'Far', badge: null }
      ]
    })
    expect(button('More', rowOf('c.pdf'))).toBeUndefined()
    // Show Removed asks this dashboard alone: only there can one be put back.
    await press('Show Removed')
    const asked = [...http.mock.calls.map(call => call[1] as string), ...keptHttp.mock.calls.map(call => call[1] as string)].filter(path => path.includes('removed=show'))
    expect(asked.length).toBeGreaterThan(0)
    expect(keptHttp.mock.calls.some(call => (call[1] as string).includes('removed=show'))).toBe(false)
    await press('Show Removed')
    await press('Select')
    expect(rowOf('c.pdf').querySelector<HTMLInputElement>('.artifact-pick')!.disabled).toBe(true)
    await press('Select All')
    expect(button('Delete from Host… (2)')).toBeTruthy()
  })
})

describe('the list after a removal', () => {
  it('hides no other store’s rows when a store still paging loses its own, and pages on from where it was', () => {
    const paging = { read: [item(file('/w/new', 9)), item(file('/w/old', 5))], cursor: 40 }
    const whole = { read: [item(file('/x/a', 8)), item(file('/x/b', 6)), item(file('/x/c', 2))], cursor: null }
    const paths = (stores: Parameters<typeof feedItems>[0]) => feedItems(stores).map(one => one.path)
    expect(paths([paging, whole])).toEqual(['/w/new', '/x/a', '/x/b', '/w/old'])
    expect(paths([withoutRows(paging, new Set(['/w/old'])), whole])).toEqual(['/w/new', '/x/a', '/x/b'])
    const emptied = withoutRows(withoutRows(paging, new Set(['/w/old'])), new Set(['/w/new']))
    expect(paths([emptied, whole])).toEqual(['/x/a', '/x/b'])
    expect(nextStore([emptied, whole])).toBe(0)
    expect(paths([{ ...emptied, read: [item(file('/w/older', 1))], cursor: null }, whole])).toEqual(['/x/a', '/x/b', '/x/c', '/w/older'])
  })
})

describe('the requests', () => {
  it('asks each file in its own profile, a page at a time', async () => {
    const bodies: [string, number][] = []
    const send = async (path: string, body: unknown) => {
      const { ids } = body as { ids: string[] }
      bodies.push([path, ids.length])
      return { ok: true, files: ids.map(id => ({ id, path: id, link: false, version: '1' })) }
    }
    const items = Array.from({ length: 101 }, (_, n) => item(file(`/w/${n}`, n + 1)))
    const checked = await checkFiles(send, [...items, item(file('/a', 1))], one => (one.path === '/a' ? 'atlas' : 'default'))
    expect(bodies).toEqual([
      [`${PLUGIN}/files/check`, 100],
      [`${PLUGIN}/files/check`, 1],
      [`${PLUGIN}/files/check?profile=atlas`, 1]
    ])
    expect(checked.every(one => one.version === '1')).toBe(true)
  })

  it('calls a delete the host refused failed, and one with no answer unknown, sending neither again', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const checked = [{ item: item(file('/w/a', 1)), profile: 'default', version: '1' }]
    for (const [error, status] of [
      [Object.assign(new Error('no'), { code: 403 }), 'failed'],
      [Object.assign(new Error('slow'), { code: 504 }), 'unknown'],
      [new Error('lost'), 'unknown']
    ] as const) {
      const send = vi.fn(async () => {
        throw error
      })
      expect((await deleteFiles(send, checked)).map(one => one.status)).toEqual([status])
      expect(send).toHaveBeenCalledTimes(1)
    }
  })

  it('tries every profile before saying a removal failed', async () => {
    const asked: string[] = []
    const send = async (path: string) => {
      asked.push(path)
      if (!path.includes('profile=')) throw new Error('busy')
    }
    const change = await changeRemoved(send, 'remove', [item(file('/w/a', 1))], [undefined, 'default', 'atlas'])
    expect(change).toEqual({ taken: [{ profile: 'atlas', ids: ['/w/a'] }], rest: [{ profile: 'default', ids: ['/w/a'] }], failure: new Error('busy') })
    expect(asked).toEqual([`${PLUGIN}/removed`, `${PLUGIN}/removed?profile=atlas`])
  })

  it('sends each profile its own earlier removals back with an Undo', async () => {
    const bodies: unknown[] = []
    const send = async (path: string, body: unknown) => {
      bodies.push(body)
      return path.includes('atlas') ? { ok: true, changed: 0, was: { '/w/a': 100 } } : { ok: true, changed: 1 }
    }
    const { taken } = await changeRemoved(send, 'remove', [item(file('/w/a', 1))], [undefined, 'atlas'])
    bodies.length = 0
    expect((await undoRemoved(send, taken)).failure).toBeUndefined()
    expect(bodies).toEqual([{ restore: ['/w/a'] }, { restore: ['/w/a'], was: { '/w/a': 100 } }])
  })

  it('leaves the rows of a batch that wasn’t taken in the kept lists', async () => {
    const rows = Array.from({ length: 250 }, (_, i) => file(`/w/${i}.pdf`, 1000 - i))
    keepRows({}, rows)
    let sends = 0
    const send = async () => {
      if (++sends === 2) throw new Error('busy')
      return { ok: true }
    }
    const { taken, rest } = await changeRemoved(send, 'remove', rows.map(item), [undefined])
    expect([taken, rest].map(all => all.map(one => one.ids.length))).toEqual([[200], [50]])
    for (const one of taken) changeKeptLists(HERE, one, 'removed')
    expect(opensOn({})).toEqual(rows.slice(200).map(row => (row.path as string).slice(3)))
  })

  it('puts a row back in the kept lists only when the host lists it again', () => {
    // Out since 5: b came up again after that, a didn't.
    keepRows({}, [file('/w/b.pdf', 6), file('/w/a.pdf', 5)])
    changeKeptLists(HERE, { profile: 'default', ids: ['/w/a.pdf', '/w/b.pdf'] }, 'removed')
    changeKeptLists(HERE, { profile: 'default', ids: ['/w/a.pdf', '/w/b.pdf'], was: { '/w/a.pdf': 5, '/w/b.pdf': 5 } }, 'restored')
    expect(opensOn({})).toEqual(['b.pdf'])
  })

  it('changes an answer asked before a removal as it’s kept, and leaves one asked after it', () => {
    const rows = { ok: true, items: [file('/w/a.pdf', 9), file('/w/b.pdf', 8)], next_before: null }
    const chat = { sessionIds: ['s1'] }
    const before = answerKeeper(listPath(chat))
    const other = answerKeeper(listPath({ profile: 'atlas' }))
    const undone = answerKeeper(listPath({}))
    changeKeptLists(HERE, { profile: 'default', ids: ['/w/b.pdf'] }, 'removed')
    changeKeptLists(HERE, { profile: 'default', ids: ['/w/b.pdf'] }, 'restored')
    changeKeptLists(HERE, { profile: 'default', ids: ['/w/a.pdf'] }, 'removed')
    before(rows)
    other(rows)
    undone(rows)
    expect([chat, { profile: 'atlas' }, {}].map(opensOn)).toEqual([['b.pdf'], ['a.pdf', 'b.pdf'], ['b.pdf']])
    answerKeeper(listPath(chat))(rows)
    expect(opensOn(chat)).toEqual(['a.pdf', 'b.pdf'])
  })

  it('asks another profile’s host only about paths its own lists have, and keeps what each page of the answer said', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    keepRows({ profile: 'atlas', sessionIds: ['s2'] }, [file('/w/a.pdf', 9)])
    answerKeeper(pinsPath('atlas'))({ ok: true, pins: [file('/w/b.pdf', 8, { pinned_at: 1 })] })
    expect(keptPathsOf(HERE, ['/w/a.pdf', '/w/b.pdf', '/w/c.pdf'], 'atlas')).toEqual(['/w/a.pdf', '/w/b.pdf'])
    expect(keptPathsOf(HERE, ['/w/a.pdf'], 'work')).toEqual([])
    // A list of its own on its way may have any of them; another profile's, or another dashboard's, says nothing.
    const done = answerOut(listPath({ profile: 'work', sessionIds: ['s3'] }))
    expect([keptPathsOf(HERE, ['/w/z.pdf'], 'work'), keptPathsOf(HERE, ['/w/z.pdf'], 'atlas'), keptPathsOf(FAR, ['/w/z.pdf'], 'work')]).toEqual([['/w/z.pdf'], [], []])
    done()
    expect(keptPathsOf(HERE, ['/w/z.pdf'], 'work')).toEqual([])
    let pages = 0
    const send = async (_: string, body: Row) => {
      if (++pages === 2) throw new Error('busy')
      const files = (body.ids as string[]).map(id => ({ id, refused: 'gone' }))
      return pages === 3 ? { files } : { ok: true, files }
    }
    const paths = Array.from({ length: 201 }, (_, i) => `/w/${i}`)
    expect(await goneIn(send as never, 'atlas', paths)).toEqual(paths.slice(0, 100))
    expect(pages).toBe(3)
  })

  it('takes a check that isn’t an answer for no answer', async () => {
    const files = [{ id: '/w/a', path: '/w/a', version: '1:2:3:4:5' }]
    for (const reply of [{ ok: false, files }, { files }, null, 'busy']) await expect(checkFiles(async () => reply, [item(file('/w/a', 1))], () => 'default')).rejects.toThrow()
    expect((await checkFiles(async () => ({ ok: true, files }), [item(file('/w/a', 1))], () => 'default'))[0]).toMatchObject({ path: '/w/a', version: '1:2:3:4:5' })
  })

  it('asks for what was removed only when it’s shown', () => {
    expect(listPath({ showMissing: true, showRemoved: true })).toContain('&removed=show')
    expect(listPath({ showMissing: true })).not.toContain('removed')
    expect(item({ ...link('https://example.com', 1), removed: true })).toMatchObject({ removed: true, hostUrl: 'https://example.com', url: 'https://example.com/' })
  })
})
