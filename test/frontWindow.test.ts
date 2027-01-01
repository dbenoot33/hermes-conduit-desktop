import { expect, it, vi } from 'vitest'

vi.mock('electron', () => ({}))
const { frontWindow, OWN_TITLES } = await import('../src/main/pcExecutor')

const win = (app: string, pid: number, title: string, z: number, minimized = false) => ({ app, pid, title, z, minimized, windowId: z })
const strip = win('Conduit', 7, OWN_TITLES[0]!, 9)
const pet = win('Conduit', 7, 'Furina’s pet', 8)
const conduit = win('Conduit', 7, 'Conduit', 5)
const safari = win('Safari', 20, 'News', 4)
const notes = win('Notes', 21, 'Notes', 3)

it('scrolls the app in front, not Conduit’s windows floating over it', () => {
  expect(frontWindow(7, null)([strip, pet, safari, notes])).toBe(safari)
  expect(frontWindow(7, null)([strip, pet, { ...safari, minimized: true }, notes])).toBe(notes)
  expect(frontWindow(7, null)([strip, pet])).toBeNull()
})

it('scrolls Conduit’s own window while the keyboard is in it, and no other when it can’t be found', () => {
  expect(frontWindow(7, 'Conduit')([strip, pet, conduit, safari])).toBe(conduit)
  expect(frontWindow(7, 'A window of its own')([strip, pet, conduit, safari])).toBeNull()
})
