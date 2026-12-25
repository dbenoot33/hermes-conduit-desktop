// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { renderHook, settle } from './hookHarness'
import { usePetSaid } from '../src/renderer/src/state/petSaid'

type Props = { host: string; active?: boolean }
// What each far dashboard's Furina is saying, by its address.
let saying: Record<string, { id: string; text: string } | undefined> = {}
let hang: Record<string, boolean> = {}

beforeEach(() => {
  saying = {}
  hang = {}
  ;(window as unknown as { conduit: unknown }).conduit = {
    platform: 'darwin',
    keptHttp: (host: string) => {
      if (hang[host]) return new Promise(() => {})
      const said = saying[host]
      const at = Date.now() / 1000
      return Promise.resolve({ ok: true, result: { said: said ? { ...said, at, until: at + 60 } : null } })
    }
  }
})

afterEach(() => {
  ;(window as unknown as { conduit?: unknown }).conduit = undefined
})

const BOTS = ['furina']
// Every render's answer, with the dashboard it rendered for, so a line shown for even one frame is seen.
let rendered: { host: string; text?: string }[] = []
const hook = (props: Props) => {
  rendered = []
  return renderHook((p: Props) => {
    const lines = usePetSaid(p.host, BOTS, p.active ?? true, true)
    rendered.push({ host: p.host, text: lines.get('furina')?.text })
    return lines
  }, props)
}

describe("a far pet's lines", () => {
  it("never shows one dashboard's line for the same-named bot on the next", async () => {
    saying['https://a.test'] = { id: 'a1', text: 'From A' }
    hang['https://b.test'] = true
    const h = hook({ host: 'https://a.test' })
    await settle()
    expect(h.result().get('furina')?.text).toBe('From A')

    // Docked chat moves to B, whose read hangs: A's line is gone from the first render on B.
    h.rerender({ host: 'https://b.test' })
    await settle()
    expect(h.result().get('furina')).toBeUndefined()
    expect(rendered.filter(r => r.host === 'https://b.test').map(r => r.text)).not.toContain('From A')
    h.unmount()
  })

  it("shows the next dashboard's own line once it's read", async () => {
    saying['https://a.test'] = { id: 'a1', text: 'From A' }
    saying['https://b.test'] = { id: 'b1', text: 'From B' }
    const h = hook({ host: 'https://a.test' })
    await settle()
    h.rerender({ host: 'https://b.test' })
    await settle()
    expect(h.result().get('furina')?.text).toBe('From B')
    // Back on A: A's line again, not B's.
    h.rerender({ host: 'https://a.test' })
    await settle()
    expect(h.result().get('furina')?.text).toBe('From A')
    expect(rendered.filter(r => r.host === 'https://a.test').map(r => r.text)).not.toContain('From B')
    h.unmount()
  })

  it("doesn't show a line kept from an earlier visit before this visit's first answer", async () => {
    saying['https://a.test'] = { id: 'a1', text: 'From A' }
    hang['https://b.test'] = true
    const h = hook({ host: 'https://a.test' })
    await settle()
    expect(h.result().get('furina')?.text).toBe('From A')
    // Over to B, whose read hangs, then back to A, whose read now hangs too (its line may have run out meanwhile).
    h.rerender({ host: 'https://b.test' })
    await settle()
    hang['https://a.test'] = true
    rendered = []
    h.rerender({ host: 'https://a.test' })
    await settle()
    expect(rendered.map(r => r.text)).not.toContain('From A')
    h.unmount()
  })

  it('shows nothing while inactive', async () => {
    saying['https://a.test'] = { id: 'a1', text: 'From A' }
    const h = hook({ host: 'https://a.test' })
    await settle()
    h.rerender({ host: 'https://a.test', active: false })
    await settle()
    expect(h.result().size).toBe(0)
    h.unmount()
  })
})
