// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { renderHook, settle } from './hookHarness'

type Pet = { enabled: boolean; slug?: string } | null
type Hook = (props: { host?: string; profile: string }) => { pet: Pet; read: boolean }

async function load(): Promise<Hook> {
  const pets = await import('../src/renderer/src/state/pets')
  const path = '../src/renderer/src/components/PetWindow.tsx'
  const mod = (await import(/* @vite-ignore */ path)) as { usePetWindowHost: (host: string | undefined) => void }
  return ({ host, profile }) => {
    mod.usePetWindowHost(host)
    return { pet: pets.usePet(profile), read: pets.usePetRead(profile) }
  }
}

/** `shown()`: 'a' and 'b' are dashboards with a pet, 'off' is a dashboard where the bot has no pet turned on. */
function stubGateway(shown: () => string, calls: string[]) {
  ;(window as unknown as { conduit: unknown }).conduit = {
    rpcOutcome: async (method: string) => {
      calls.push(method)
      const dashboard = shown()
      if (dashboard === 'off') return { ok: true, result: { enabled: false } }
      const slug = dashboard === 'a' ? 'cat-a' : 'cat-b'
      return { ok: true, result: { enabled: true, slug, spritesheetRevision: 'r1', spritesheetBase64: `sheet-${slug}`, frameW: 32, frameH: 32 } }
    }
  }
}

describe('a popped-out pet window when another dashboard is shown', () => {
  afterEach(async () => {
    const { forgetPets } = await import('../src/renderer/src/state/pets')
    forgetPets()
  })

  it('forgets the shown host’s pet and reads the new dashboard’s at once, without the 2-minute recheck', async () => {
    let shown = 'a'
    const calls: string[] = []
    stubGateway(() => shown, calls)
    const usePetOn = await load()
    const hook = renderHook(usePetOn, { host: 'https://a.example', profile: 'default' })
    try {
      await settle()
      expect(hook.result().pet?.slug).toBe('cat-a')
      shown = 'b'
      hook.rerender({ host: 'https://b.example', profile: 'default' })
      await settle()
      expect(hook.result().pet?.slug).toBe('cat-b')
    } finally {
      hook.unmount()
    }
  })

  it('reads no pet on the new dashboard at once, so its bot docks without the 2-minute recheck', async () => {
    let shown = 'a'
    const calls: string[] = []
    stubGateway(() => shown, calls)
    const usePetOn = await load()
    const hook = renderHook(usePetOn, { host: 'https://a.example', profile: 'default' })
    try {
      await settle()
      expect(hook.result().pet?.slug).toBe('cat-a')
      expect(hook.result().read).toBe(true)
      shown = 'off'
      hook.rerender({ host: 'https://b.example', profile: 'default' })
      await settle()
      expect(hook.result().read).toBe(true)
      expect(hook.result().pet).toBeNull()
    } finally {
      hook.unmount()
    }
  })

  it('keeps its pet when the same dashboard is named again', async () => {
    const calls: string[] = []
    stubGateway(() => 'a', calls)
    const usePetOn = await load()
    const hook = renderHook(usePetOn, { host: 'https://a.example', profile: 'default' })
    try {
      await settle()
      expect(hook.result().pet?.slug).toBe('cat-a')
      const readSoFar = calls.length
      hook.rerender({ host: 'https://a.example', profile: 'default' })
      await settle()
      expect(hook.result().pet?.slug).toBe('cat-a')
      expect(calls.length).toBe(readSoFar)
    } finally {
      hook.unmount()
    }
  })
})

describe('a popped-out pet at the next launch', () => {
  it('draws the sheet the main window kept on this computer, and downloads it only once it changed', async () => {
    const { forgetPets } = await import('../src/renderer/src/state/pets')
    const { memoryLargeStore, setLargeStore } = await import('../src/renderer/src/state/keptLarge')
    const { setKeptAnswersHost } = await import('../src/renderer/src/state/keptAnswers')
    const path = '../src/renderer/src/components/PetWindow.tsx'
    const { PetWindow } = (await import(/* @vite-ignore */ path)) as { PetWindow: (props: { profile: string }) => unknown }
    const calls: string[] = []
    stubGateway(() => 'a', calls)
    Object.assign((window as unknown as { conduit: Record<string, unknown> }).conduit, {
      petWindowState: async () => ({ profile: 'default', botTitle: 'Hermes', host: 'https://a.example', activity: {}, needs: 0, roams: false })
    })
    setLargeStore(memoryLargeStore())
    setKeptAnswersHost('')
    try {
      for (const asked of [['pet.info.meta', 'pet.info'], ['pet.info.meta']]) {
        const hook = renderHook(() => PetWindow({ profile: 'default' }), {})
        await settle()
        hook.unmount()
        expect(calls).toEqual(asked)
        // The app quits: a page's memory goes, the disk stays.
        forgetPets()
        setKeptAnswersHost('')
        calls.length = 0
      }
    } finally {
      setLargeStore(null)
      setKeptAnswersHost('')
    }
  })
})

describe('the popped-out pet windows when the shell goes or is merely remounted', () => {
  afterEach(async () => {
    const { forgetPets } = await import('../src/renderer/src/state/pets')
    forgetPets()
  })

  it('closes them when the shell is gone (signed out, locked, failed), not on a dashboard switch', async () => {
    const sent: unknown[] = []
    ;(window as unknown as { conduit: unknown }).conduit = { setPetsOut: (pets: unknown) => sent.push(pets) }
    const { usePetsOutWhileShellGone } = await import('../src/renderer/src/state/petsOutShell')
    const hook = renderHook(({ inShell }: { inShell: boolean }) => usePetsOutWhileShellGone(inShell), { inShell: true })
    try {
      expect(sent).toEqual([])
      hook.rerender({ inShell: false })
      expect(sent).toEqual([[]])
      hook.rerender({ inShell: true })
      expect(sent).toEqual([[]])
      hook.rerender({ inShell: false })
      expect(sent).toEqual([[], []])
    } finally {
      hook.unmount()
    }
  })

  it('sends nothing when a freshly mounted window’s status has not arrived yet (inShell false at launch)', async () => {
    const sent: unknown[] = []
    ;(window as unknown as { conduit: unknown }).conduit = { setPetsOut: (pets: unknown) => sent.push(pets) }
    const { usePetsOutWhileShellGone } = await import('../src/renderer/src/state/petsOutShell')
    const hook = renderHook(({ inShell }: { inShell: boolean }) => usePetsOutWhileShellGone(inShell), { inShell: false })
    try {
      // A new dashboard window mounts with status still null: it must not clear pets another window popped out.
      expect(sent).toEqual([])
      hook.rerender({ inShell: true })
      expect(sent).toEqual([])
      hook.rerender({ inShell: false })
      expect(sent).toEqual([[]])
    } finally {
      hook.unmount()
    }
  })
})
