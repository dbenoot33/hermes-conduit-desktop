import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeAll, describe, expect, it } from 'vitest'
import { frontModel } from '../src/renderer/src/state/localLive'

let settings: unknown

beforeAll(async () => {
  // Agent mode on, so the fast model's fields show.
  Object.assign(globalThis, { localStorage: { getItem: (k: string) => (k === 'conduit.localLiveAgent' ? 'true' : null), setItem() {}, removeItem() {} } })
  // A path the node typecheck doesn't follow: the component is the renderer's, checked by tsconfig.web.json.
  const path = '../src/renderer/src/components/LocalLiveAgentSettings.tsx'
  settings = ((await import(/* @vite-ignore */ path)) as { LocalLiveAgentSettings: unknown }).LocalLiveAgentSettings
})

/** The Thinking row as drawn, or null when it isn't. */
const thinking = (row: Record<string, unknown>): string | null => {
  const front = frontModel({ front_model: { configured: true, available: true, base_url: 'http://h/v1', model: 'm', ...row } })
  const html = renderToStaticMarkup(createElement(settings as never, { front, ownModel: null, onSaved: () => {} } as never))
  expect(html).toContain('Server address')
  return /<span class="meta">Thinking<\/span>(.*?)<\/label>/s.exec(html)?.[1] ?? null
}

describe('Your fast model settings', () => {
  it('offers Thinking only on a plugin that has it', () => {
    expect(thinking({})).toBeNull()
    expect(thinking({ reasoning_effort: null })).toContain('Model default')
  })

  it('shows the level the host has, one set by hand too', () => {
    expect(thinking({ reasoning_effort: 'none' })).toContain('Off')
    expect(thinking({ reasoning_effort: 'minimal' })).toContain('Minimal')
  })
})
