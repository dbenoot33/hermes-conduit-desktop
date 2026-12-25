// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { settle } from './hookHarness'

const calls: unknown[][] = []
vi.mock('../src/renderer/src/gateway', () => ({
  gateway: {
    http: async (...args: unknown[]) => {
      calls.push(['http', ...args])
      return { dataUrl: 'data:text/plain;base64,c3RvcmVk' }
    },
    rpc: async (...args: unknown[]) => {
      calls.push(['rpc', ...args])
      return { data_base64: 'aGVybWVz' }
    }
  }
}))

beforeEach(() => {
  calls.length = 0
  document.body.replaceChildren()
  ;(window as unknown as { conduit: unknown }).conduit = {}
})

const PASTE = 'pasted_content_2026-12-09_03-00-00-000_00ab12.txt'

async function chip(attachment: unknown) {
  const path = '../src/renderer/src/components/Transcript'
  const { FileChip } = (await import(/* @vite-ignore */ path)) as { FileChip: unknown }
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  act(() => root.render(createElement(FileChip as never, { attachment } as never)))
  await settle()
  return { host, root }
}

describe('a sent message’s file chip opens what was sent', () => {
  it('opens a paste this window just sent from the bytes still here, with no read from the host', async () => {
    const { host, root } = await chip({ kind: 'file', value: PASTE, staged: { name: PASTE, mime: 'text/plain', base64: btoa('what I pasted') } })
    const button = host.querySelector<HTMLButtonElement>('button.chip')!
    expect(button.textContent).toBe('Pasted text')
    act(() => button.click())
    await settle()
    const viewer = document.body.querySelector('.file-viewer')!
    expect(viewer.querySelector('.file-viewer-paste')?.textContent).toBe('what I pasted')
    // The person's own bytes: nothing to download.
    expect([...viewer.querySelectorAll('button')].map(b => b.textContent)).toEqual(['Done'])
    expect(calls).toEqual([])
    act(() => root.unmount())
  })

  it('reads one stored on the host by its path, and leaves a bare name unopenable', async () => {
    const stored = await chip({ kind: 'file', value: `/home/me/.hermes/uploads/${PASTE}` })
    act(() => stored.host.querySelector<HTMLButtonElement>('button.chip')!.click())
    await settle()
    // The words by its path, and the plugin's capabilities read that decides the header's Edit (issue 1627).
    const paths = calls.map(call => String(call[2]))
    expect(calls).toHaveLength(2)
    const read = paths.filter(path => path.includes('/api/fs/read-text'))
    expect(read).toHaveLength(1)
    expect(read[0]).toContain(encodeURIComponent(`/home/me/.hermes/uploads/${PASTE}`))
    expect(paths.filter(path => path.startsWith('/api/plugins/conduit_push/capabilities'))).toHaveLength(1)
    // That answer serves no `workspace-files`, so no Edit.
    expect([...document.body.querySelectorAll('.file-viewer button')].map(b => b.textContent)).toEqual(['Download', 'Done'])
    act(() => stored.root.unmount())
    const bare = await chip({ kind: 'file', value: 'notes.txt' })
    expect(bare.host.querySelector('button')).toBeNull()
    expect(bare.host.querySelector('span.chip')?.textContent).toBe('notes.txt')
    act(() => bare.root.unmount())
  })
})

describe('a sent message’s file named from the chat’s folder (hermes-conduit 5111)', () => {
  const NAMED = `.hermes/attachments/${PASTE}`

  async function openedIn(cwd: string | null, answer: { serves: boolean; path?: string | null }) {
    calls.length = 0
    const { gateway } = await import('../src/renderer/src/gateway')
    const http = vi.spyOn(gateway, 'http').mockImplementation((async (_method: string, path: string) => {
      calls.push(['http', _method, path])
      if (path.startsWith('/api/plugins/conduit_push/capabilities') || path.includes('/status')) {
        return { installed: true, capabilities: answer.serves ? ['workspace-resolve-folders'] : [] }
      }
      if (path.includes('/workspace/resolve')) return { path: answer.path ?? null, isDirectory: false }
      return { text: 'stored', dataUrl: 'data:text/plain;base64,c3RvcmVk' }
    }) as never)
    const components = '../src/renderer/src/components'
    const { FileChip } = (await import(/* @vite-ignore */ `${components}/Transcript`)) as { FileChip: never }
    const { FileLinks } = (await import(/* @vite-ignore */ `${components}/Markdown`)) as { FileLinks: { Provider: never } }
    const { useLinkOpener } = await import('../src/renderer/src/state/linkOpener')
    const Chat = () => {
      const links = useLinkOpener({ cwd, dashboard: 'h', profile: 'default', sessionIds: ['s1'], reveal: () => undefined, notice: () => undefined })
      return createElement(FileLinks.Provider, { value: links }, createElement(FileChip, { attachment: { kind: 'file', value: NAMED } } as never))
    }
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    act(() => root.render(createElement(Chat)))
    act(() => host.querySelector<HTMLButtonElement>('button.chip')!.click())
    await settle()
    await settle()
    const read = calls.map(call => String(call[2])).find(path => path.includes('/api/fs/read-text')) ?? ''
    act(() => root.unmount())
    http.mockRestore()
    return new URLSearchParams(read.split('?')[1]).get('path')
  }

  it('opens where the plugin finds it for the chat', async () => {
    expect(await openedIn('/srv/work', { serves: true, path: `/srv/work/${NAMED}` })).toBe(`/srv/work/${NAMED}`)
  })

  it('is joined to the chat’s folder when the plugin can’t say, and read from the home folder otherwise', async () => {
    expect(await openedIn('/home/me', { serves: false })).toBe(`/home/me/${NAMED}`)
    expect(await openedIn('/srv/work', { serves: true, path: null })).toBe(`~/${NAMED}`)
    expect(await openedIn(null, { serves: false })).toBe(`~/${NAMED}`)
  })
})

describe('a sent picture, or a bare name, from the chat’s folder (hermes-conduit 5366)', () => {
  const PICTURE = 'data:image/png;base64,iVBORw0KGgo='
  /** Draws a sent message's attachments in a chat whose plugin finds `found`, and answers what was read from the host. */
  async function sent(cwd: string | null, attachments: { kind: string; value: string }[], found: Record<string, string> = {}) {
    calls.length = 0
    const { gateway } = await import('../src/renderer/src/gateway')
    const reads: (string | null)[] = []
    const http = vi.spyOn(gateway, 'http').mockImplementation((async (_method: string, path: string) => {
      const query = new URLSearchParams(path.split('?')[1])
      if (path.startsWith('/api/plugins/conduit_push/capabilities') || path.includes('/status')) return { installed: true, capabilities: ['workspace-resolve-folders'] }
      if (path.includes('/workspace/resolve')) return { path: found[query.get('path') ?? ''] ?? null, isDirectory: false }
      if (path.includes('/api/fs/read-')) reads.push(query.get('path'))
      if (path.includes('/api/fs/read-data-url') && !Object.values(found).includes(query.get('path') ?? '')) throw Object.assign(new Error('no such file'), { code: 404 })
      return { text: 'stored', dataUrl: PICTURE }
    }) as never)
    const components = '../src/renderer/src/components'
    const { AttachmentChips } = (await import(/* @vite-ignore */ `${components}/Transcript`)) as { AttachmentChips: never }
    const { FileLinks } = (await import(/* @vite-ignore */ `${components}/Markdown`)) as { FileLinks: { Provider: never } }
    const { useLinkOpener } = await import('../src/renderer/src/state/linkOpener')
    const Chat = () => {
      const links = useLinkOpener({ cwd, dashboard: 'h', profile: 'default', sessionIds: ['s1'], reveal: () => undefined, notice: () => undefined })
      return createElement(FileLinks.Provider, { value: links }, createElement(AttachmentChips, { attachments } as never))
    }
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    act(() => root.render(createElement(Chat)))
    for (let i = 0; i < 4; i++) await settle()
    return { host, reads, done: () => (act(() => root.unmount()), http.mockRestore()) }
  }

  it('draws the picture where the plugin finds it, one alone or several as a mosaic', async () => {
    const one = '.hermes/attachments/still.png'
    const alone = await sent('/srv/one', [{ kind: 'image', value: one }], { [one]: `/srv/one/${one}` })
    expect(alone.reads).toEqual([`/srv/one/${one}`])
    expect(alone.host.querySelector('img')?.getAttribute('src')).toBe(PICTURE)
    alone.done()
    const two = await sent('/srv/two', [{ kind: 'image', value: one }, { kind: 'image', value: 'plan.png' }], { [one]: `/srv/two/${one}`, 'plan.png': '/srv/two/plan.png' })
    // The same name in another chat's folder is another picture: it's read there.
    expect(two.reads).toEqual([`/srv/two/${one}`, '/srv/two/plan.png'])
    expect(two.host.querySelectorAll('.sent-mosaic img')).toHaveLength(2)
    two.done()
  })

  it('keeps its name for one the host doesn’t have', async () => {
    const gone = await sent('/srv/gone', [{ kind: 'image', value: 'gone.png' }])
    expect(gone.host.querySelector('img')).toBeNull()
    expect(gone.host.querySelector('span.chip')?.textContent).toBe('gone.png')
    gone.done()
  })

  it('reads a full path as it is', async () => {
    const full = await sent('/srv/full', [{ kind: 'image', value: '/tmp/still.png' }], { full: '/tmp/still.png' })
    expect(full.reads).toEqual(['/tmp/still.png'])
    full.done()
  })

  it('opens a file by its bare name from the chat’s folder', async () => {
    const bare = await sent('/srv/bare', [{ kind: 'file', value: 'notes.txt' }], { 'notes.txt': '/srv/bare/docs/notes.txt' })
    act(() => bare.host.querySelector<HTMLButtonElement>('button.chip')!.click())
    for (let i = 0; i < 3; i++) await settle()
    expect(bare.reads).toEqual(['/srv/bare/docs/notes.txt'])
    bare.done()
  })
})

describe('a room message’s file is read from where it is kept', () => {
  it('reads a stored file through the plugin only when it reads any type, else Hermes’ attachment, else nothing', async () => {
    const { roomFileReader } = await import('../src/renderer/src/state/roomPictures')
    const path = '/h/conduit/room-files/20261209-ab/notes.txt'
    const stored = roomFileReader({ name: 'notes.txt', path }, 'r1', 'e1', true)!
    expect(await stored()).toEqual({ name: 'notes.txt', mime: 'text/plain', base64: 'c3RvcmVk' })
    expect(calls[0].slice(0, 3)).toEqual(['http', 'GET', `/api/plugins/conduit_push/room-files/data-url?path=${encodeURIComponent(path)}`])
    // A plugin that reads only pictures back (no `room-file-reads`) isn't asked for a file.
    expect(roomFileReader({ name: 'notes.txt', path }, 'r1', 'e1', false)).toBeNull()
    // A path the route doesn't store isn't asked for either.
    expect(roomFileReader({ name: 'notes.txt', path: '/etc/passwd' }, 'r1', 'e1', true)).toBeNull()
    calls.length = 0
    const kept = roomFileReader({ name: 'a.txt', attachmentId: 'att1' }, 'r1', 'e1', false)!
    expect(await kept()).toEqual({ name: 'a.txt', mime: 'application/octet-stream', base64: 'aGVybWVz' })
    expect(calls).toEqual([['rpc', 'groups.attachment.download', { room_id: 'r1', event_id: 'e1', attachment_id: 'att1' }]])
    expect(roomFileReader({ name: 'a.txt', attachmentId: 'att1' }, 'r1', undefined, true)).toBeNull()
  })
})
