// @vitest-environment happy-dom
/**
 * A pet hatch shown from another Hermes than the one it was started on (issue 1957): its note names that Hermes and
 * its actions are disabled, so nothing is sent to the Hermes shown now; on its own Hermes they stay live.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setLanguage } from '../src/shared/i18n'
import { HOST_NOT_SHOWN } from '../src/shared/ipc'
import { pinnedHostMatches } from '../src/main/keptHosts'
import { $petHatch, letGo } from '../src/renderer/src/state/petHatch'
import type { PetHatch as PetHatchState } from '../src/renderer/src/state/petHatch'

const HOST_A = 'https://a.example'
const HOST_B = 'https://b.example'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// Keep the component import out of the Node typecheck, as other renderer tests do.
const components = '../src/renderer/src/components/'
const load = async (name: string) => ((await import(/* @vite-ignore */ `${components}${name}.tsx`)) as Record<string, unknown>)[name]!

const IDLE = { ...$petHatch.get() }

let host: HTMLElement
let root: Root
let shown = HOST_A
let refused: string[] = []

beforeEach(() => {
  setLanguage('en')
  localStorage.clear()
  shown = HOST_A
  refused = []
  $petHatch.set(IDLE)
  ;(window as unknown as { conduit: unknown }).conduit = {
    rpcOutcome: async (method: string, _params?: Record<string, unknown>, pinnedHost?: string) => {
      if (!pinnedHostMatches(pinnedHost, shown)) {
        refused.push(method)
        return { ok: false, error: 'That Hermes is no longer shown.', reason: 'host_not_shown' }
      }
      if (method === 'pet.generate.status') return { ok: true, result: { available: true } }
      return { ok: true, result: {} }
    }
  }
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  $petHatch.set(IDLE)
})

const hatchedOn = (owner: string) => {
  const state: PetHatchState = {
    ...IDLE,
    step: 'hatched',
    profile: 'default',
    botTitle: 'Hermes',
    host: owner,
    pet: { enabled: true, slug: 'owl', displayName: 'Owl' }
  }
  $petHatch.set(state)
}

const draw = async (hostUrl: string) => {
  const PetHatch = await load('PetHatch')
  await act(async () => {
    root.render(createElement(PetHatch as never, { profile: 'default', botTitle: 'Hermes', host: hostUrl, onKept: () => {} } as never))
    for (let i = 0; i < 5; i++) await Promise.resolve()
  })
}

const buttonNamed = (name: string) => [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === name)

describe('a pet hatch viewed from another Hermes', () => {
  it('says the hatch belongs to another Hermes and disables Let It Go and Keep there', async () => {
    shown = HOST_B
    hatchedOn(HOST_A)
    await draw(HOST_B)

    expect(host.textContent).toContain('Hatching a pet for Hermes on another Hermes. Switch back to that Hermes to continue.')
    expect(buttonNamed('Let It Go')?.disabled).toBe(true)
    expect(buttonNamed('Keep for Hermes')?.disabled).toBe(true)

    // The disabled actions cannot send anything from here.
    await act(async () => {
      buttonNamed('Let It Go')?.click()
      buttonNamed('Keep for Hermes')?.click()
      for (let i = 0; i < 5; i++) await Promise.resolve()
    })
    expect(refused).toEqual([])
    expect($petHatch.get()).toMatchObject({ step: 'hatched', pet: { slug: 'owl' } })
  })

  it('keeps Let It Go and Keep live on the Hermes the hatch was started on', async () => {
    shown = HOST_A
    hatchedOn(HOST_A)
    await draw(HOST_A)

    expect(host.textContent).not.toContain('on another Hermes')
    expect(buttonNamed('Let It Go')?.disabled).toBe(false)
    expect(buttonNamed('Keep for Hermes')?.disabled).toBe(false)
  })

  it('hides a refusal while away and clears it once the hatch’s own Hermes is shown again', async () => {
    shown = HOST_B
    hatchedOn(HOST_A)
    await draw(HOST_B)

    // A call refused while another Hermes is shown (e.g. one already on its way when the switch happened).
    await act(async () => {
      await letGo()
      for (let i = 0; i < 5; i++) await Promise.resolve()
    })
    expect($petHatch.get()).toMatchObject({ step: 'hatched', host: HOST_A, error: HOST_NOT_SHOWN })
    expect(host.textContent).toContain('Hatching a pet for Hermes on another Hermes. Switch back to that Hermes to continue.')
    expect(host.textContent).not.toContain('That Hermes is no longer shown.')

    shown = HOST_A
    await draw(HOST_A)
    await act(async () => {
      for (let i = 0; i < 5; i++) await Promise.resolve()
    })
    expect($petHatch.get().error).toBeNull()
    expect(host.textContent).not.toContain('That Hermes is no longer shown.')
    expect(buttonNamed('Let It Go')?.disabled).toBe(false)
  })

  it('tells a refusal by its reason code, not its message, so a rewording still hides it', async () => {
    shown = HOST_B
    hatchedOn(HOST_A)
    ;(window as unknown as { conduit: { rpcOutcome: unknown } }).conduit.rpcOutcome = async () => ({
      ok: false,
      error: 'Another Hermes is shown now.',
      reason: 'host_not_shown'
    })
    await act(async () => {
      await letGo()
      for (let i = 0; i < 5; i++) await Promise.resolve()
    })
    expect($petHatch.get().error).toBe(HOST_NOT_SHOWN)
    await draw(HOST_B)
    expect(host.textContent).not.toContain('Another Hermes is shown now.')
    await act(async () => {
      for (let i = 0; i < 5; i++) await Promise.resolve()
    })
  })

  it('keeps a genuine failure shown on its own Hermes, hiding it only while away', async () => {
    shown = HOST_A
    hatchedOn(HOST_A)
    $petHatch.set({ ...$petHatch.get(), error: 'gone away' })
    await draw(HOST_A)
    expect(host.textContent).toContain('gone away')

    shown = HOST_B
    await draw(HOST_B)
    expect(host.textContent).not.toContain('gone away')

    shown = HOST_A
    await draw(HOST_A)
    expect(host.textContent).toContain('gone away')
    expect($petHatch.get().error).toBe('gone away')
  })
})
