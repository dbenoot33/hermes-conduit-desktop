import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({}))

const { quickAskBounds, quickAskHeight } = await import('../src/main/quickAsk')

describe('the quick ask window', () => {
  it('is the field alone, the full height for a reply, or as tall as staged files need', () => {
    expect(quickAskHeight(false)).toBe(128)
    expect(quickAskHeight(true)).toBe(460)
    expect(quickAskHeight(190.2)).toBe(191)
    expect(quickAskHeight(40)).toBe(128)
    expect(quickAskHeight(900)).toBe(460)
    expect(quickAskHeight(Number.NaN)).toBe(128)
  })

  it('takes the room its page needs at the Interface size, its foot staying put as it grows', () => {
    const area = { x: 0, y: 0, width: 1440, height: 900 }
    expect(quickAskBounds(area, 128, 1)).toEqual({ x: 380, y: 557, width: 680, height: 128 })
    const field = quickAskBounds(area, 128, 1.5)
    const reply = quickAskBounds(area, 460, 1.5)
    expect(field).toEqual({ x: 210, y: 708, width: 1020, height: 192 })
    expect(reply).toEqual({ x: 210, y: 210, width: 1020, height: 690 })
    // A small screen: all of it stays on.
    expect(quickAskBounds({ x: 0, y: 25, width: 1000, height: 600 }, 460, 1.5)).toEqual({ x: 0, y: 25, width: 1000, height: 600 })
  })
})
