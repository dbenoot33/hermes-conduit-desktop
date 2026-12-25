import { describe, expect, it } from 'vitest'
import { floorY, onFloor, restUntil, STROLL, strollStep, walkTarget } from '../src/shared/petStroll'

const area = { x: 0, y: 0, width: 1440, height: 860 }
const pet = (x: number, y: number) => ({ x, y, width: 80, height: 90 })

describe('a desktop pet’s stroll along the screen’s bottom', () => {
  it('is on the floor only near the work area’s bottom', () => {
    expect(floorY(pet(0, 0), area)).toBe(770)
    expect(onFloor(pet(0, 770), area)).toBe(true)
    expect(onFloor(pet(0, 770 - STROLL.floorSnapPx), area)).toBe(true)
    expect(onFloor(pet(0, 770 - STROLL.floorSnapPx - 1), area)).toBe(false)
  })

  it('falls to the floor before it walks', () => {
    const move = strollStep(pet(100, 700), 400, area, 33)
    expect(move).toEqual({ x: 100, y: 730, dir: 0, arrived: false })
    expect(strollStep(pet(100, 760), 400, area, 33).y).toBe(770)
  })

  it('walks toward its stretch’s end at its pace, and says when it got there', () => {
    expect(strollStep(pet(100, 770), 400, area, 500)).toEqual({ x: 132, y: 770, dir: 1, arrived: false })
    expect(strollStep(pet(300, 770), 100, area, 500)).toEqual({ x: 268, y: 770, dir: -1, arrived: false })
    expect(strollStep(pet(390, 770), 400, area, 500)).toEqual({ x: 400, y: 770, dir: 0, arrived: true })
    expect(strollStep(pet(390, 770), null, area, 500)).toEqual({ x: 390, y: 770, dir: 0, arrived: false })
  })

  it('picks a stretch that stays on the screen, the other way when one side has no room', () => {
    const left = walkTarget(10, 80, area, () => 0.1)
    expect(left).toBe(10 + STROLL.stepMinPx + Math.round(0.1 * (STROLL.stepMaxPx - STROLL.stepMinPx)))
    // Wants to go right from the right edge: goes left instead.
    const back = walkTarget(1360, 80, area, () => 0.9)!
    expect(back).toBeLessThan(1360 - STROLL.stepMinPx + 1)
    expect(back).toBeGreaterThanOrEqual(0)
    expect(walkTarget(0, 80, { ...area, width: 120 }, () => 0.5)).toBeNull()
  })

  it('rests between walks', () => {
    expect(restUntil(1000, () => 0)).toBe(1000 + STROLL.restMinMs)
    expect(restUntil(1000, () => 1)).toBe(1000 + STROLL.restMaxMs)
  })
})
