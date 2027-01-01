// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { renderHook, settle } from './hookHarness'
import { forgetPets, petKey, readPet, usePet, usePetHosts } from '../src/renderer/src/state/pets'

interface Shown {
  url?: string
  hosts?: string
}

const A = 'https://a.example'
const B = 'https://b.example'

/** The main window's order: the pet on screen starts its read, then the window's own effects run. */
const usePetOn = ({ url, hosts }: Shown) => {
  const pet = usePet('default')
  usePetHosts(url, hosts)
  return pet
}

/** Each dashboard's bot has its own pet, named after it. `down`: no answer until Hermes is reached. */
function stubGateway(hermes: { shown: string; down?: boolean }, calls: string[]) {
  ;(window as unknown as { conduit: unknown }).conduit = {
    rpcOutcome: async (method: string) => {
      calls.push(method)
      const slug = hermes.shown
      if (hermes.down) return { ok: false, error: { message: 'Not connected' } }
      await Promise.resolve()
      return { ok: true, result: { enabled: true, slug, spritesheetRevision: 'r1', ...(method === 'pet.info' ? { spritesheetBase64: `sheet ${slug}` } : {}) } }
    }
  }
}

describe('the pets on screen and the dashboards the window knows', () => {
  afterEach(() => forgetPets())

  it('downloads a pet once at a launch, whenever the dashboard and the saved ones become known', async () => {
    for (const first of [{ url: A, hosts: A }, {}, { url: A }]) {
      const calls: string[] = []
      stubGateway({ shown: 'a' }, calls)
      const hook = renderHook(usePetOn, first as Shown)
      try {
        hook.rerender({ url: A, hosts: A })
        await settle()
        expect(hook.result()?.slug).toBe('a')
        expect(calls).toEqual(['pet.info.meta', 'pet.info'])
      } finally {
        hook.unmount()
        forgetPets()
      }
    }
  })

  it('asks again once the dashboard is known, for a pet asked for before it was', async () => {
    const calls: string[] = []
    const hermes = { shown: 'a', down: true }
    stubGateway(hermes, calls)
    const hook = renderHook(usePetOn, {} as Shown)
    try {
      await settle()
      expect(hook.result()).toBeNull()
      hermes.down = false
      hook.rerender({ url: A, hosts: A })
      await settle()
      expect(hook.result()?.slug).toBe('a')
    } finally {
      hook.unmount()
    }
  })

  it('reads another dashboard’s pets once when it’s shown, saved in the same step or before', async () => {
    for (const before of [A, `${A}\n${B}`]) {
      const calls: string[] = []
      const hermes = { shown: 'a' }
      stubGateway(hermes, calls)
      const hook = renderHook(usePetOn, { url: A, hosts: before } as Shown)
      try {
        await settle()
        calls.length = 0
        hermes.shown = 'b'
        hook.rerender({ url: B, hosts: `${A}\n${B}` })
        await settle()
        expect(hook.result()?.slug).toBe('b')
        expect(calls).toEqual(['pet.info.meta', 'pet.info'])
      } finally {
        hook.unmount()
        forgetPets()
      }
    }
  })

  it('forgets every dashboard’s pets when a saved one goes', async () => {
    const calls: string[] = []
    stubGateway({ shown: 'a' }, calls)
    const hook = renderHook(usePetOn, { url: A, hosts: `${A}\n${B}` } as Shown)
    try {
      await settle()
      calls.length = 0
      hook.rerender({ url: A, hosts: A })
      await settle()
      expect(calls).toEqual(['pet.info.meta', 'pet.info'])
      await readPet(petKey(undefined, 'default'))
      expect(calls).toEqual(['pet.info.meta', 'pet.info', 'pet.info.meta'])
    } finally {
      hook.unmount()
    }
  })
})
