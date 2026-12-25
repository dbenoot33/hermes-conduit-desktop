// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { settle } from './hookHarness'
import { onOpenRoomPeopleRefresh } from '../src/renderer/src/state/roomPeopleRefresh'

const calls = vi.hoisted(() => ({ handler: (async () => ({})) as (method: string, path: string, body?: unknown) => Promise<unknown> }))
vi.mock('../src/renderer/src/gateway', () => ({ gateway: { http: (method: string, path: string, body?: unknown) => calls.handler(method, path, body) } }))

// Loaded by path, as the other page tests do: the test project's tsc has no JSX.
const SECTION = '../src/renderer/src/components/OwnPeersSection.tsx'
const { OwnPeersSection } = (await import(/* @vite-ignore */ SECTION)) as { OwnPeersSection: (props: { host: string }) => null }

const peers = (id: string, own = false) => ({ ok: true, peers: [{ peer_id: id, handles: [id], rooms: [], own }] })

let refreshed: string[] = []
let stopRefreshes: Array<() => void> = []
/** A room screen on `host` reading its room's people, as useRoom registers one. */
const hearRefreshes = (host: string) => {
  stopRefreshes.push(
    onOpenRoomPeopleRefresh(host, () => {
      refreshed.push(host)
    })
  )
}
beforeEach(() => {
  refreshed = []
  stopRefreshes = []
})
afterEach(() => {
  for (const stop of stopRefreshes) stop()
  stopRefreshes = []
})

describe('Your other Hermes', () => {
  let shown = 'a'
  let release: Array<(value: unknown) => void> = []
  beforeEach(() => {
    shown = 'a'
    release = []
    calls.handler = async (method, _path, body) => {
      if (method === 'GET' && shown === 'b') return new Promise(resolve => release.push(() => resolve(peers('peer-b'))))
      if (method === 'GET') return peers(`peer-${shown}`)
      if (method === 'PUT' && shown === 'a') return new Promise(resolve => release.push(resolve))
      return { ok: true, peer: { peer_id: (body as { peer_id: string }).peer_id, own: true } }
    }
  })

  it("shows the new Hermes' peers when the last one's save lands after the switch", async () => {
    hearRefreshes('a')
    hearRefreshes('b')
    const host = document.createElement('div')
    const root = createRoot(host)
    await act(async () => root.render(createElement(OwnPeersSection, { host: 'a' })))
    await act(settle)
    const toggle = host.querySelector('input[role="switch"]') as HTMLInputElement
    expect(host.textContent).toContain('@peer-a')
    await act(async () => toggle.click())
    expect(host.textContent).toContain('Working…')
    shown = 'b'
    await act(async () => root.render(createElement(OwnPeersSection, { host: 'b' })))
    await act(settle)
    // A's save lands while B's read is still out, then B's read answers.
    await act(async () => release[0]({ ok: true, peer: { peer_id: 'peer-a', own: true } }))
    await act(settle)
    await act(async () => release[1](undefined))
    await act(settle)
    expect(host.textContent).toContain('@peer-b')
    expect(host.textContent).not.toContain('Loading…')
    expect(host.textContent).not.toContain('Working…')
    expect((host.querySelector('input[role="switch"]') as HTMLInputElement).disabled).toBe(false)
    expect(refreshed).toEqual([])
    act(() => root.unmount())
  })

  it('clears the error when the re-read shows the mark was saved, and refreshes the room’s people', async () => {
    let own = false
    shown = 'b'
    hearRefreshes('b')
    calls.handler = async method => {
      if (method === 'GET') return peers('peer-b', own)
      own = true // saved, but the answer is lost
      throw new Error('lost')
    }
    const host = document.createElement('div')
    const root = createRoot(host)
    await act(async () => root.render(createElement(OwnPeersSection, { host: 'b' })))
    await act(settle)
    await act(async () => (host.querySelector('input[role="switch"]') as HTMLInputElement).click())
    await act(settle)
    expect(host.textContent).not.toContain('Could not change')
    expect((host.querySelector('input[role="switch"]') as HTMLInputElement).checked).toBe(true)
    expect(refreshed).toEqual(['b'])
    act(() => root.unmount())
  })

  it('keeps the error when the re-read still shows the mark unsaved', async () => {
    shown = 'b'
    hearRefreshes('b')
    calls.handler = async method => {
      if (method === 'GET') return peers('peer-b', false)
      throw new Error('refused')
    }
    const host = document.createElement('div')
    const root = createRoot(host)
    await act(async () => root.render(createElement(OwnPeersSection, { host: 'b' })))
    await act(settle)
    await act(async () => (host.querySelector('input[role="switch"]') as HTMLInputElement).click())
    await act(settle)
    expect(host.textContent).toContain('Could not change')
    expect((host.querySelector('input[role="switch"]') as HTMLInputElement).checked).toBe(false)
    expect(refreshed).toEqual([])
    act(() => root.unmount())
  })

  it('refreshes the room’s people when a mark is saved', async () => {
    shown = 'b'
    hearRefreshes('b')
    calls.handler = async method => {
      if (method === 'GET') return peers('peer-b', false)
      return { ok: true, peer: { peer_id: 'peer-b', own: true } }
    }
    const host = document.createElement('div')
    const root = createRoot(host)
    await act(async () => root.render(createElement(OwnPeersSection, { host: 'b' })))
    await act(settle)
    await act(async () => (host.querySelector('input[role="switch"]') as HTMLInputElement).click())
    await act(settle)
    expect((host.querySelector('input[role="switch"]') as HTMLInputElement).checked).toBe(true)
    expect(refreshed).toEqual(['b'])
    act(() => root.unmount())
  })
})

describe('Your other Hermes after a lost save', () => {
  it('holds the switches until the re-read lands', async () => {
    let reads = 0
    let release: (() => void) | null = null
    calls.handler = async method => {
      if (method === 'GET') {
        reads++
        if (reads === 1) return peers('peer-b')
        return new Promise(resolve => (release = () => resolve(peers('peer-b', true))))
      }
      throw new Error('lost')
    }
    const host = document.createElement('div')
    const root = createRoot(host)
    await act(async () => root.render(createElement(OwnPeersSection, { host: 'b' })))
    await act(settle)
    const toggle = () => host.querySelector('input[role="switch"]') as HTMLInputElement
    await act(async () => toggle().click())
    await act(settle)
    expect(reads).toBe(2)
    expect(toggle().disabled).toBe(true)
    await act(async () => release?.())
    await act(settle)
    expect(toggle().disabled).toBe(false)
    expect(toggle().checked).toBe(true)
    act(() => root.unmount())
  })
})

describe('Your other Hermes after a dashboard switch let go of a save', () => {
  for (const outcome of ['saved', 'failed'] as const) {
    it(`a ${outcome} old save neither frees a newer save’s hold${outcome === 'failed' ? ' nor writes its error' : ' nor writes its mark'}, and re-reads instead`, async () => {
      let gets = 0
      const puts: Array<{ resolve: (value: unknown) => void; reject: (reason: unknown) => void }> = []
      hearRefreshes('a')
      hearRefreshes('b')
      calls.handler = method => {
        if (method === 'GET') {
          gets++
          return Promise.resolve(peers('peer-a', false))
        }
        return new Promise((resolve, reject) => puts.push({ resolve, reject }))
      }
      const host = document.createElement('div')
      const root = createRoot(host)
      const toggle = () => host.querySelector('input[role="switch"]') as HTMLInputElement
      await act(async () => root.render(createElement(OwnPeersSection, { host: 'a' })))
      await act(settle)
      await act(async () => toggle().click())
      expect(host.textContent).toContain('Working…')
      await act(async () => root.render(createElement(OwnPeersSection, { host: 'b' })))
      await act(settle)
      // Back to the first Hermes while its first save is still out, then a newer save starts there.
      await act(async () => root.render(createElement(OwnPeersSection, { host: 'a' })))
      await act(settle)
      expect(host.textContent).not.toContain('Working…')
      await act(async () => toggle().click())
      expect(host.textContent).toContain('Working…')
      expect(puts).toHaveLength(2)
      const reads = gets
      await act(async () => {
        if (outcome === 'saved') puts[0]!.resolve({ ok: true, peer: { peer_id: 'peer-a', own: true } })
        else puts[0]!.reject(new Error('lost'))
        await settle()
      })
      // The old save re-reads what the plugin keeps, frees nothing and writes nothing: the newer save still holds.
      expect(gets).toBe(reads + 1)
      expect(host.textContent).toContain('Working…')
      expect(host.textContent).not.toContain('Could not change')
      expect(toggle().disabled).toBe(true)
      if (outcome === 'saved') expect(toggle().checked).toBe(false)
      expect(refreshed).toEqual([])
      await act(async () => {
        puts[1]!.resolve({ ok: true, peer: { peer_id: 'peer-a', own: true } })
        await settle()
      })
      expect(host.textContent).not.toContain('Working…')
      expect(toggle().disabled).toBe(false)
      expect(toggle().checked).toBe(true)
      expect(refreshed).toEqual(['a'])
      act(() => root.unmount())
    })
  }

  it('does not refresh a room on the other Hermes when a save lands after its section unmounted', async () => {
    const puts: Array<(value: unknown) => void> = []
    calls.handler = method => {
      if (method === 'GET') return Promise.resolve(peers('peer-a', false))
      return new Promise(resolve => puts.push(resolve))
    }
    const first = document.createElement('div')
    const firstRoot = createRoot(first)
    await act(async () => firstRoot.render(createElement(OwnPeersSection, { host: 'a' })))
    await act(settle)
    await act(async () => (first.querySelector('input[role="switch"]') as HTMLInputElement).click())
    await act(async () => firstRoot.unmount())
    // The other Hermes is shown now, with a room open on it.
    hearRefreshes('b')
    const second = document.createElement('div')
    const secondRoot = createRoot(second)
    await act(async () => secondRoot.render(createElement(OwnPeersSection, { host: 'b' })))
    await act(settle)
    await act(async () => {
      puts[0]?.({ ok: true, peer: { peer_id: 'peer-a', own: true } })
      await settle()
    })
    expect(refreshed).toEqual([])
    act(() => secondRoot.unmount())
  })

  it('refreshes a room that opened on the saved host after its section unmounted', async () => {
    const puts: Array<(value: unknown) => void> = []
    calls.handler = method => {
      if (method === 'GET') return Promise.resolve(peers('peer-a', false))
      return new Promise(resolve => puts.push(resolve))
    }
    const host = document.createElement('div')
    const root = createRoot(host)
    await act(async () => root.render(createElement(OwnPeersSection, { host: 'a' })))
    await act(settle)
    await act(async () => (host.querySelector('input[role="switch"]') as HTMLInputElement).click())
    await act(async () => root.unmount())
    // The user left Settings and opened a room on the same Hermes while the save was still out.
    hearRefreshes('a')
    await act(async () => {
      puts[0]?.({ ok: true, peer: { peer_id: 'peer-a', own: true } })
      await settle()
    })
    expect(refreshed).toEqual(['a'])
  })
})
