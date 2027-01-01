// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest'
import { handedNext, keepQuickAskPlace, keptQuickAskPlace, placeStillThere } from '../src/renderer/src/state/quickAskPlace'

const bots = [
  { name: 'default', isDefault: true },
  { name: 'furina', isDefault: false }
]

describe('Quick Ask place', () => {
  beforeEach(() => localStorage.clear())

  it('keeps the last bot and project per dashboard', () => {
    keepQuickAskPlace('https://a', { profile: 'furina', folder: '/srv/docs' })
    expect(keptQuickAskPlace('https://a')).toEqual({ profile: 'furina', folder: '/srv/docs' })
    expect(keptQuickAskPlace('https://b')).toEqual({})
    keepQuickAskPlace('https://a', {})
    expect(keptQuickAskPlace('https://a')).toEqual({})
  })

  it('reads nothing from a broken entry', () => {
    localStorage.setItem('conduit.quickAsk.place\nhttps://a', '{"profile": 3}')
    expect(keptQuickAskPlace('https://a')).toEqual({})
    localStorage.setItem('conduit.quickAsk.place\nhttps://a', 'nope')
    expect(keptQuickAskPlace('https://a')).toEqual({})
  })

  it('falls back when the bot or the project is gone', () => {
    const place = { profile: 'furina', folder: '/srv/docs/' }
    expect(placeStillThere(place, null, null)).toBe(place)
    expect(placeStillThere(place, bots, ['/SRV/docs'])).toBe(place)
    expect(placeStillThere(place, bots, ['/srv/other'])).toEqual({ profile: 'furina' })
    expect(placeStillThere(place, [bots[0]], null)).toEqual({})
    expect(placeStillThere({ profile: 'default' }, bots, null)).toEqual({})
  })
})

describe('a question said to Voice Control', () => {
  it('goes to the bot it was asked for, or stays in the field', () => {
    expect(handedNext({}, {}, false)).toBe('send')
    expect(handedNext({ profile: 'furina' }, {}, false)).toBe('pick')
    expect(handedNext({ profile: 'furina' }, { profile: 'furina' }, true)).toBe('send')
    expect(handedNext({ profile: 'furina' }, {}, true)).toBe('keep')
    expect(handedNext({ folder: '/srv/a' }, { folder: '/srv/b' }, true)).toBe('keep')
  })
})
