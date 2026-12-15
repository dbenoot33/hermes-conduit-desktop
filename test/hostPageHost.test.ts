import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ session: {}, protocol: {}, app: {} }))

const { hostPageHost, hostPageKey } = await import('../src/main/hostPages')

describe('which Hermes serves a host page (issue 1823)', () => {
  const y = 'https://y.example'
  const x = 'https://x.example'

  it("serves a dashboard window's tab by that window's own Hermes, not the one on screen", () => {
    expect(hostPageHost(hostPageKey(x), y, [x])).toBe(x)
    expect(hostPageHost(hostPageKey(y), y, [x])).toBe(y)
  })

  it('serves no Hermes a window does not show', () => {
    expect(hostPageHost(hostPageKey('https://z.example'), y, [x])).toBeNull()
    expect(hostPageHost(hostPageKey(x), null, [])).toBeNull()
  })
})
