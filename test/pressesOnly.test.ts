import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ globalShortcut: { register: () => true, unregister: () => undefined } }))
const { PressesOnly } = await import('../src/main/hotkey')

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

const pressed = () => {
  const action = vi.fn()
  return { action, presses: new PressesOnly(action, () => Date.now()) }
}

it('counts a key held down once, however long, at slow and fast repeat settings', async () => {
  for (const [delay, every] of [[250, 33], [500, 33], [1000, 100]] as const) {
    const { action, presses } = pressed()
    presses.report()
    await vi.advanceTimersByTimeAsync(delay)
    for (let i = 0; i < 60; i++) {
      presses.report()
      await vi.advanceTimersByTimeAsync(every)
    }
    await vi.advanceTimersByTimeAsync(2000)
    expect(action, `${delay}/${every}`).toHaveBeenCalledTimes(1)
    presses.report()
    expect(action).toHaveBeenCalledTimes(2)
  }
})

it('counts two quick presses twice, and the next one at once', async () => {
  const { action, presses } = pressed()
  presses.report()
  expect(action).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(400)
  presses.report()
  await vi.advanceTimersByTimeAsync(200)
  expect(action).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(3000)
  presses.report()
  expect(action).toHaveBeenCalledTimes(3)
})
