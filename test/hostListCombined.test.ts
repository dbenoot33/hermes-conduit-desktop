import { describe, expect, it } from 'vitest'
import { createHostList } from '../src/main/hosts'
import type { SavedConnection } from '../src/main/connection'

const host = (url: string, combined?: boolean): SavedConnection => ({ url, method: 'password', ...(combined ? { combined: true } : {}) })
const combined = (list: SavedConnection[]) => list.filter(h => h.combined).map(h => h.url)

describe('removing a combined host (hermes-conduit#4707)', () => {
  it('takes the other of a group of two out of it, on remove and on sign-out', () => {
    let written: SavedConnection[] = []
    const store = createHostList(hosts => (written = hosts), {
      hosts: [host('https://a.example', true), host('https://b.example', true), host('https://c.example')],
      active: 'https://a.example'
    })
    store.remove?.('https://b.example')
    expect(combined(written)).toEqual([])
    expect(store.list?.().find(h => h.url === 'https://a.example')?.combined).toBeFalsy()
    // The open host's connection still holds its old copy: a cookie refresh
    // saving it doesn't turn the switch back on.
    store.update?.({ ...host('https://a.example', true), username: 'renewed' })
    store.save({ ...host('https://a.example', true) })
    expect(combined(written)).toEqual([])
    // Combining another later makes a lone switch, not a group with the one left.
    store.setCombined?.('https://c.example', true)
    expect(combined(written)).toEqual(['https://c.example'])

    const second = createHostList(hosts => (written = hosts), {
      hosts: [host('https://a.example', true), host('https://b.example', true)],
      active: 'https://a.example'
    })
    second.clear()
    expect(written.map(h => h.url)).toEqual(['https://b.example'])
    expect(combined(written)).toEqual([])
  })

  it('keeps a larger group, and a switch turned on alone', () => {
    let written: SavedConnection[] = []
    const store = createHostList(hosts => (written = hosts), {
      hosts: [host('https://a.example', true), host('https://b.example', true), host('https://c.example', true)],
      active: 'https://a.example'
    })
    store.remove?.('https://b.example')
    expect(combined(written)).toEqual(['https://a.example', 'https://c.example'])

    const lone = createHostList(hosts => (written = hosts), {
      hosts: [host('https://a.example', true), host('https://b.example')],
      active: 'https://a.example'
    })
    lone.remove?.('https://b.example')
    expect(combined(written)).toEqual(['https://a.example'])
  })
})
