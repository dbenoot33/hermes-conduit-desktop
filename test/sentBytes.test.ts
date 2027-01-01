import { describe, expect, it } from 'vitest'
import { sentBytes } from '../src/main/hostFiles'

describe('bytes a window sent', () => {
  it('are a view’s own, never the rest of its buffer (desktop issue 2516)', () => {
    const whole = new Uint8Array([1, 2, 3, 4, 5, 6])
    expect([...sentBytes(whole.subarray(2, 5))]).toEqual([3, 4, 5])
    expect([...sentBytes(new DataView(whole.buffer, 4))]).toEqual([5, 6])
    expect([...sentBytes(whole.buffer)]).toEqual([1, 2, 3, 4, 5, 6])
  })
})
