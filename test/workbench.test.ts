import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { BENCH_COLUMN, CHAT_BESIDE_BENCH, benchHold, benchPlace, chatBelongs, codeFolder, DRAWER_DEFAULT, readBenchOpen, readDrawer, shownBenchWidth, shownView, writeBenchOpen, writeDrawer } from '../src/renderer/src/state/workbench'
import { RAIL_WIDTH } from '../src/renderer/src/state/columnWidths'

const store = new Map<string, string>()
beforeEach(() => {
  store.clear()
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) }
  })
})

describe('workbench', () => {
  it('takes its share of the room, always leaving the chat its column', () => {
    const room = 1600 - RAIL_WIDTH - 300
    expect(shownBenchWidth(null, 1600, 300)).toBe(Math.round(room * 0.6))
    expect(shownBenchWidth(5000, 1600, 300)).toBe(room - CHAT_BESIDE_BENCH)
    expect(shownBenchWidth(500, 1600, 300)).toBe(500)
    // A narrow window: the chat keeps its column, and the bench gives up its least width for it.
    expect(shownBenchWidth(null, 900, 0)).toBe(900 - RAIL_WIDTH - CHAT_BESIDE_BENCH)
    expect(shownBenchWidth(null, 700, 0)).toBeLessThan(BENCH_COLUMN.min)
  })

  it('remembers whether it was open', () => {
    expect(readBenchOpen()).toBe(false)
    writeBenchOpen(true)
    expect(readBenchOpen()).toBe(true)
  })

  it('remembers the drawer, within bounds', () => {
    expect(readDrawer()).toEqual(DRAWER_DEFAULT)
    writeDrawer({ height: 50, folded: true })
    expect(readDrawer()).toEqual({ height: 120, folded: true })
    store.set('conduit.benchDrawer', 'not json')
    expect(readDrawer()).toEqual(DRAWER_DEFAULT)
  })
})

describe('the view the bench shows', () => {
  it('falls back to Changes for a Browser tab the strip doesn’t have', () => {
    const pages = [{ id: 'a', url: null, nav: 0 }]
    expect(shownView('page:a', pages)).toBe('page:a')
    expect(shownView('page:b', pages)).toBe('changes')
    expect(shownView('files', [])).toBe('files')
  })
})

describe('the folder the workbench shows while another chat opens', () => {
  it("keeps the bench's place while the chat's folder is read, and closes for a chat with none", () => {
    expect(benchPlace('/srv/b', true, '/srv/a')).toEqual({ root: '/srv/b', waiting: false })
    expect(benchPlace(undefined, true, '/srv/a')).toEqual({ root: '/srv/a', waiting: true })
    expect(benchPlace(undefined, false, '/srv/a')).toEqual({ root: null, waiting: false })
    expect(benchPlace(undefined, true, null)).toEqual({ root: null, waiting: false })
  })
})

describe('the bench place held through an open (#648)', () => {
  it('holds the shown folder, keeps it through an open off screen, and lets go once nothing opens', () => {
    expect(benchHold('/srv/a', true, false, null)).toBe('/srv/a')
    // Off the Chats screen mid-open: still held.
    expect(benchHold(null, false, true, '/srv/a')).toBe('/srv/a')
    expect(benchHold(null, false, false, '/srv/a')).toBeNull()
    // The next open waits in that place, then takes its own folder.
    const held = benchHold('/srv/a', true, false, null)
    expect(benchPlace(undefined, true, held)).toEqual({ root: '/srv/a', waiting: true })
  })
})

describe('the folder Code shows for the chat on screen (#1873)', () => {
  const kept = (map: Record<string, string>) => (id: string | null) => (id ? map[id] : undefined)
  it('uses the chat’s own folder, or the one kept from its last open while the resume is still out', () => {
    expect(codeFolder('c1', { storedId: 'c1', cwd: '/srv/a' }, false, kept({}))).toBe('/srv/a')
    // Just opened again: the chat state is reset while its resume runs, its folder already known.
    expect(codeFolder('c1', { storedId: 'c1' }, true, kept({ c1: '/srv/a' }))).toBe('/srv/a')
    expect(codeFolder('c1', { storedId: 'c1' }, true, kept({}))).toBeUndefined()
    // A resume that answered without a folder falls back to the one kept for it.
    expect(codeFolder('c1', { storedId: 'c1' }, false, kept({ c1: '/srv/a' }))).toBe('/srv/a')
  })

  it('never shows the folder of the chat before it', () => {
    // The frame before the open effect resets the chat state still holds the previous chat and its folder.
    expect(codeFolder('c2', { storedId: 'c1', cwd: '/srv/a' }, true, kept({ c1: '/srv/a' }))).toBeUndefined()
    expect(codeFolder('c2', { storedId: 'c1', cwd: '/srv/a' }, true, kept({ c1: '/srv/a', c2: '/srv/b' }))).toBe('/srv/b')
  })

  it('follows a resume that lands under another stored id than the selection', () => {
    // openRow can have another id than selected.id when a resume took a different stored id.
    expect(codeFolder('c2', { storedId: 'b2', cwd: '/srv/b' }, false, kept({}))).toBe('/srv/b')
    expect(codeFolder('c2', { storedId: 'b2' }, false, kept({ b2: '/srv/b' }))).toBe('/srv/b')
  })

  it('starts a new chat draft at the folder picked for it, and never lends it the previous chat’s', () => {
    expect(codeFolder(null, { storedId: null, cwd: '/srv/draft' }, false, kept({ c1: '/srv/a' }))).toBe('/srv/draft')
    expect(codeFolder(null, { storedId: 'c1', cwd: '/srv/a' }, false, kept({ c1: '/srv/a' }))).toBeUndefined()
  })

  it('offline never trusts a mismatched chat state, and the known-folder write checks the same rule', () => {
    // Host down: the frame before the open effect resets the state still holds the previous chat and its folder.
    expect(codeFolder('c3', { storedId: 'c2', cwd: '/srv/a' }, false, kept({ c2: '/srv/a', c3: '/srv/b' }), false)).toBe('/srv/b')
    expect(codeFolder('c3', { storedId: 'c2', cwd: '/srv/a' }, false, kept({ c2: '/srv/a' }), false)).toBeUndefined()
    // Offline a matched state, or the draft, still counts.
    expect(codeFolder('c2', { storedId: 'c2', cwd: '/srv/a' }, false, kept({}), false)).toBe('/srv/a')
    expect(codeFolder(null, { storedId: null, cwd: '/srv/draft' }, false, kept({}), false)).toBe('/srv/draft')
    // The write's own condition: a matched state, or a divergence that landed while connected.
    expect(chatBelongs('c3', null, false, false)).toBe(false) // a draft's state offline, the selection is a stored chat
    expect(chatBelongs('c3', 'c2', false, false)).toBe(false) // the previous chat offline
    expect(chatBelongs('c2', 'b2', false, true)).toBe(true) // a resume landed another stored id while connected
    expect(chatBelongs('c2', 'b2', false, false)).toBe(false)
    expect(chatBelongs(null, 'c1', false, true)).toBe(false) // a draft never takes a state that carries a stored id
    expect(chatBelongs('c1', 'c1', true, true)).toBe(false) // opening: the state is the previous chat's
  })

  it('is what the Code screen and the Workbench read, and the unmount gate the terminal round trip relies on', () => {
    const app = readFileSync(join(__dirname, '../src/renderer/src/App.tsx'), 'utf8')
    expect(app).toContain('const openFolderKey = chatBelongs(selected.id, chat.storedId, chatOpening, connected) ? folderKeyFor(chat.storedId ?? selected.id) : null')
    // A resume under another stored id than the selection records the folder under the selection's key too.
    expect(app).toContain('if (selectedKey && selectedKey !== openFolderKey) knownFolders.current.set(selectedKey, chat.cwd)')
    expect(app).toContain('const chatFolder = codeFolder(selected.id, chat, chatOpening, id => {')
    // Code's existing chat view yields to the shared session picker without changing the chat's folder.
    expect(app).toContain("const codeRoot = workbenchOn && section === 'code' && !dockedChat && !resumeCode && !codeBot ? (chatFolder ?? null) : null")
    expect(app).toContain('onResumeTerminal={codeRoot && resumeHost ? () => setResumeCode(true) : undefined}')
    expect(app).toContain("connected || status.phase === 'connecting' || status.phase === 'reconnecting'")
    expect(app).toContain("key={JSON.stringify([resumeHost, status.username, codeBot ?? selected.profile ?? 'default'])}")
    // Leaving Code for Chats with the bench closed lets the Workbench unmount (and its sockets close); the drawer
    // test pins the round trip.
    expect(app).toContain('const workspaceRoot = codeRoot || (benchShown ? benchRoot : null)')
  })
})
