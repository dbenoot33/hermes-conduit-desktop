import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ BrowserWindow: class {} }))

import { pictureScale } from '../src/main/cardPicture'
import { keptWritable } from '../src/main/keptHosts'

describe('a card drawn as a picture', () => {
  it('is drawn whole: a very tall one smaller, and none too small to read', () => {
    expect(pictureScale(900)).toBe(2)
    expect(pictureScale(8_192)).toBe(2)
    expect(pictureScale(16_384)).toBe(1)
    expect(pictureScale(40_000)).toBeNull()
    expect(pictureScale(0)).toBeNull()
    expect(pictureScale(NaN)).toBeNull()
  })

  it("has its words written out by another combined dashboard, whose boards' own writes stay closed", () => {
    expect(keptWritable('/api/plugins/conduit_push/boards/export?profile=atlas')).toBe(true)
    expect(keptWritable('/api/plugins/conduit_push/boards/card-state')).toBe(false)
  })
})
