import { afterEach, describe, expect, it, vi } from 'vitest'
import { rpcTimeoutMs } from '../src/main/connection'
import { $petHatch, draftPet, hatchPet, hatchStageText, keepHatched, letGo, nameFromPrompt } from '../src/renderer/src/state/petHatch'
import { galleryWithout, petActions, petSmoothed, type PetGallery } from '../src/renderer/src/state/pets'

type Listener = (event: { type: string; payload?: unknown }) => void

/** A window whose gateway answers `answer(method, params)`, and whose events are sent by the test. */
function stubWindow(answer: (method: string, params: Record<string, unknown>, host?: string) => unknown) {
  const listeners = new Set<Listener>()
  const calls: { method: string; params: Record<string, unknown>; host?: string }[] = []
  vi.stubGlobal('window', {
    conduit: {
      rpcOutcome: async (method: string, params: Record<string, unknown>, host?: string) => {
        calls.push({ method, params, ...(host === undefined ? {} : { host }) })
        try {
          return { ok: true, result: await answer(method, params, host) }
        } catch (error) {
          return {
            ok: false,
            error: error instanceof Error ? error.message : String(error)
          }
        }
      },
      onEvent: (listener: Listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      }
    }
  })
  return {
    calls,
    send: (type: string, payload: unknown) => listeners.forEach(l => l({ type, payload })),
    listening: () => listeners.size
  }
}

/**
 * Two Hermites, A and B, behind main's fence (issue 1312): a call pinned to a host that isn't shown is refused with
 * main's message, and only calls that pass the fence reach the shown dashboard.
 */
function twoHosts(
  shown: { url: string },
  answer: (method: string, params: Record<string, unknown>) => unknown = method => {
    if (method === 'pet.generate') return { ok: true, token: 'tok', drafts: [{ index: 0, dataUri: 'data:a' }] }
    if (method === 'pet.hatch') return { ok: true, slug: 'owl', displayName: 'Owl', pet: { enabled: true } }
    if (method === 'pet.generate.status') return { available: true }
    return { ok: true }
  }
) {
  const listeners = new Set<Listener>()
  const calls: { method: string; params: Record<string, unknown>; host?: string }[] = []
  /** Where calls that passed the fence landed: the shown host's URL, or `unpinned` for a call that named none. */
  const delivered: string[] = []
  vi.stubGlobal('window', {
    conduit: {
      rpcOutcome: async (method: string, params: Record<string, unknown>, host?: string) => {
        calls.push({ method, params, ...(host === undefined ? {} : { host }) })
        if (host !== undefined && host !== shown.url) {
          return { ok: false, error: 'That Hermes is no longer shown.' }
        }
        delivered.push(host ?? 'unpinned')
        try {
          return { ok: true, result: await answer(method, params) }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
      onEvent: (listener: Listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      }
    }
  })
  return {
    calls,
    delivered,
    send: (type: string, payload: unknown) => listeners.forEach(l => l({ type, payload }))
  }
}

afterEach(async () => {
  vi.unstubAllGlobals()
  stubWindow(() => ({ ok: true }))
  await letGo()
  await letGo()
  vi.unstubAllGlobals()
})

describe('a new pet’s name', () => {
  it('takes the prompt’s first few words that say something, capitalised', () => {
    expect(nameFromPrompt('a cute sleepy red panda in a scarf')).toBe('Sleepy Red Panda')
    expect(nameFromPrompt('the a of')).toBe('The A Of')
    expect(nameFromPrompt('🐉!!')).toBe('Pet')
    expect(nameFromPrompt('extraordinary magnificent creature')).toBe('Extraordinary Magnificent')
  })
})

describe('what Hermes is drawing', () => {
  it('names the row and how far it got, then putting it together and saving', () => {
    expect(hatchStageText({ event: 'row', state: 'waving', done: '3', total: '9' })).toBe('Drawing waving (3 of 9)')
    expect(hatchStageText({ event: 'row', state: 'idle' })).toBe('Drawing idle')
    expect(hatchStageText({ event: 'compose' })).toBe('Putting it together')
    expect(hatchStageText({ event: 'save' })).toBe('Saving')
    expect(hatchStageText({ event: 'start' })).toBeNull()
    expect(hatchStageText(undefined)).toBeNull()
  })
})

describe('a gallery pet’s actions', () => {
  it('renames, exports and deletes only what Hermes hatched; uninstalls an installed petdex pet', () => {
    expect(
      petActions({
        slug: 'a',
        displayName: 'A',
        installed: true,
        generated: true
      })
    ).toEqual({ rename: true, exports: true, remove: 'delete' })
    expect(petActions({ slug: 'b', displayName: 'B', installed: true })).toEqual({ rename: false, exports: false, remove: 'uninstall' })
    expect(petActions({ slug: 'c', displayName: 'C', installed: false })).toEqual({ rename: false, exports: false, remove: null })
  })

  it('drops a deleted hatched pet, marks a petdex one uninstalled, and puts away the bot’s own', () => {
    const gallery: PetGallery = {
      enabled: true,
      active: 'mine',
      pets: [
        { slug: 'mine', displayName: 'Mine', installed: true, generated: true },
        { slug: 'dex', displayName: 'Dex', installed: true }
      ]
    }
    expect(galleryWithout(gallery, 'mine')).toEqual({
      enabled: false,
      active: '',
      pets: [{ slug: 'dex', displayName: 'Dex', installed: true }]
    })
    expect(galleryWithout(gallery, 'dex')).toEqual({
      enabled: true,
      active: 'mine',
      pets: [gallery.pets[0], { slug: 'dex', displayName: 'Dex', installed: false }]
    })
  })
})

describe('the waits a pet’s hatching gets', () => {
  it('outlasts Hermes’ own retries', () => {
    expect(rpcTimeoutMs('pet.generate', {})).toBe(420_000)
    expect(rpcTimeoutMs('pet.hatch', {})).toBe(3_600_000)
    expect(rpcTimeoutMs('pet.select', {})).toBe(120_000)
  })
})

describe('hatching a pet', () => {
  it('draws looks, streams them in, hatches the picked one and keeps it for the bot', async () => {
    let finishDrafts: (value: unknown) => void = () => {}
    const gateway = stubWindow((method, params) => {
      if (method === 'pet.generate') return new Promise(resolve => (finishDrafts = resolve))
      if (method === 'pet.hatch')
        return {
          ok: true,
          slug: 'sleepy-panda',
          displayName: params.name,
          pet: { enabled: true, spritesheetBase64: 'x' }
        }
      return { ok: true }
    })
    const drafting = draftPet('furina', 'a sleepy panda', null, 'Furina')
    await Promise.resolve()
    expect($petHatch.get().step).toBe('drafting')
    expect($petHatch.get().botTitle).toBe('Furina')
    gateway.send('pet.generate.progress', { token: 'tok', count: 4 })
    gateway.send('pet.generate.progress', {
      token: 'tok',
      count: 4,
      index: 1,
      dataUri: 'data:b'
    })
    gateway.send('pet.generate.progress', {
      token: 'tok',
      count: 4,
      index: 0,
      dataUri: 'data:a'
    })
    expect($petHatch.get().drafts.map(d => d.index)).toEqual([0, 1])
    expect($petHatch.get().token).toBe('tok')
    finishDrafts({
      ok: true,
      token: 'tok',
      drafts: [
        { index: 0, dataUri: 'data:a' },
        { index: 1, dataUri: 'data:b' }
      ]
    })
    await drafting
    expect($petHatch.get()).toMatchObject({
      step: 'picking',
      picked: 0,
      name: 'Sleepy Panda',
      profile: 'furina'
    })
    expect(gateway.listening()).toBe(0)

    await hatchPet()
    const hatch = gateway.calls.find(c => c.method === 'pet.hatch')!
    expect(hatch.params).toMatchObject({
      profile: 'furina',
      token: 'tok',
      index: 0,
      name: 'Sleepy Panda'
    })
    expect(typeof hatch.params.cancelToken).toBe('string')
    expect($petHatch.get()).toMatchObject({
      step: 'hatched',
      pet: { slug: 'sleepy-panda' }
    })

    await keepHatched()
    expect(gateway.calls.at(-1)).toEqual({
      method: 'pet.select',
      params: { profile: 'furina', slug: 'sleepy-panda' }
    })
    expect($petHatch.get().step).toBe('idle')
  })

  it('keeps the looks that came when stopped mid-draw, and lets a hatched pet go by deleting it', async () => {
    const gateway = stubWindow(method => {
      if (method === 'pet.generate') return new Promise(() => {})
      if (method === 'pet.hatch') return { ok: true, slug: 'kept-not', pet: { enabled: true } }
      return { ok: true }
    })
    void draftPet('furina', 'owl', null)
    await Promise.resolve()
    gateway.send('pet.generate.progress', {
      token: 'tok',
      count: 4,
      index: 2,
      dataUri: 'data:c'
    })
    await letGo()
    expect(gateway.calls.some(c => c.method === 'pet.cancel' && c.params.token === 'tok')).toBe(true)
    expect($petHatch.get()).toMatchObject({
      step: 'picking',
      picked: 2,
      name: 'Owl'
    })

    await hatchPet()
    expect($petHatch.get().step).toBe('hatched')
    await letGo()
    expect(gateway.calls.at(-1)).toEqual({
      method: 'pet.remove',
      params: { profile: 'furina', slug: 'kept-not' }
    })
    expect($petHatch.get().step).toBe('idle')
  })

  it('keeps a hatched pet that couldn’t be deleted, saying so', async () => {
    const gateway = stubWindow(method => {
      if (method === 'pet.generate') return new Promise(() => {})
      if (method === 'pet.hatch') return { ok: true, slug: 'stuck', pet: { enabled: true } }
      if (method === 'pet.remove') throw new Error('gone away')
      return { ok: true }
    })
    void draftPet('furina', 'owl', null)
    await Promise.resolve()
    gateway.send('pet.generate.progress', { token: 'tok', count: 4, index: 0, dataUri: 'data:a' })
    await letGo()
    await hatchPet()
    await letGo()
    expect($petHatch.get()).toMatchObject({ step: 'hatched', error: 'gone away', pet: { slug: 'stuck' } })
    $petHatch.set({ ...$petHatch.get(), step: 'idle' })
  })

  it('says so when Hermes can’t draw, and lets the person try again', async () => {
    stubWindow(method => {
      if (method === 'pet.generate') throw new Error('no image backend')
      return { ok: true }
    })
    await draftPet('furina', 'owl', null)
    expect($petHatch.get()).toMatchObject({
      step: 'failed',
      error: 'no image backend'
    })
  })
})

describe('a hatch belongs to the Hermes it started on', () => {
  it('pins every call of a hatch to the host it was drawn on', async () => {
    const hosts = twoHosts({ url: 'https://a.example' })
    await draftPet('default', 'a sleepy owl', null, 'Hermes', 'https://a.example')
    expect($petHatch.get()).toMatchObject({ step: 'picking', host: 'https://a.example' })
    await hatchPet()
    expect($petHatch.get().step).toBe('hatched')
    await keepHatched()
    expect($petHatch.get().step).toBe('idle')
    expect(hosts.calls.map(c => `${c.method} ${c.host}`)).toEqual([
      'pet.generate https://a.example',
      'pet.hatch https://a.example',
      'pet.select https://a.example'
    ])
    expect(hosts.delivered).toEqual(['https://a.example', 'https://a.example', 'https://a.example'])
  })

  it('sends the stop of a draft still being drawn to its Hermes too', async () => {
    const hosts = twoHosts({ url: 'https://a.example' }, method =>
      method === 'pet.generate' ? new Promise(() => {}) : { ok: true }
    )
    void draftPet('default', 'a sleepy owl', null, 'Hermes', 'https://a.example')
    await Promise.resolve()
    await Promise.resolve()
    hosts.send('pet.generate.progress', { token: 'tok-draw', count: 4 })
    await letGo()
    expect(hosts.calls.find(c => c.method === 'pet.cancel')).toMatchObject({
      host: 'https://a.example',
      params: { profile: 'default', token: 'tok-draw' }
    })
  })

  it('refuses Hatch after a switch instead of sending A’s token to the newly shown Hermes', async () => {
    const shown = { url: 'https://a.example' }
    const hosts = twoHosts(shown)
    await draftPet('default', 'a sleepy owl', null, 'Hermes', 'https://a.example')
    const before = hosts.delivered.length
    shown.url = 'https://b.example'
    await hatchPet()
    expect($petHatch.get()).toMatchObject({
      step: 'picking',
      host: 'https://a.example',
      token: 'tok',
      error: 'That Hermes is no longer shown.'
    })
    expect(hosts.delivered.length).toBe(before)
    expect(hosts.calls.at(-1)).toMatchObject({ method: 'pet.hatch', host: 'https://a.example' })
  })

  it('refuses Let It Go and Keep after a switch: no false “let go”, A’s pet stays named as hatched', async () => {
    const shown = { url: 'https://a.example' }
    const hosts = twoHosts(shown)
    await draftPet('default', 'a sleepy owl', null, 'Hermes', 'https://a.example')
    await hatchPet()
    expect($petHatch.get()).toMatchObject({ step: 'hatched', pet: { slug: 'owl' } })
    const before = hosts.delivered.length
    shown.url = 'https://b.example'

    await letGo()
    expect(hosts.calls.at(-1)).toMatchObject({ method: 'pet.remove', host: 'https://a.example', params: { slug: 'owl' } })
    expect($petHatch.get()).toMatchObject({
      step: 'hatched',
      host: 'https://a.example',
      error: 'That Hermes is no longer shown.',
      pet: { slug: 'owl' }
    })

    await keepHatched()
    expect(hosts.calls.at(-1)).toMatchObject({ method: 'pet.select', host: 'https://a.example', params: { slug: 'owl' } })
    expect($petHatch.get()).toMatchObject({
      step: 'hatched',
      host: 'https://a.example',
      error: 'That Hermes is no longer shown.',
      pet: { slug: 'owl' }
    })
    expect(hosts.delivered.length).toBe(before)
    expect(hosts.delivered).not.toContain('unpinned')
  })
})

describe('a pet drawn small', () => {
  it('is smoothed only when shrunk below its frame', () => {
    expect(petSmoothed(68, 208)).toBe(true)
    expect(petSmoothed(208, 208)).toBe(false)
    expect(petSmoothed(416, 208)).toBe(false)
  })
})
