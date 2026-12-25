// @vitest-environment happy-dom
import { act, createElement, useEffect, useRef, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BotsAutoOpenHold } from '../src/renderer/src/state/keptHosts'

/**
 * The two effects App.tsx runs on Bots, in its order: an Edit Bot carried across a switch opens its editor in
 * the commit, then the page's auto-open reads `editingBot` from that same commit (still null) and would open
 * a bot chat over it. The carry's hold keeps the auto-open out of that commit and lets go once the editor is up.
 */
function Bots({ carry, close, log }: { carry?: string; close?: boolean; log: string[] }) {
  const [editingBot, setEditingBot] = useState<string | null>(null)
  const hold = useRef(new BotsAutoOpenHold())
  useEffect(() => {
    if (!carry) return
    hold.current.hold()
    setEditingBot(carry)
  }, [carry])
  useEffect(() => {
    if (!close) return
    setEditingBot(null)
  }, [close])
  useEffect(() => {
    if (editingBot) log.push(`editor:${editingBot}`)
  }, [editingBot, log])
  useEffect(() => {
    if (editingBot) {
      hold.current.release()
      return
    }
    if (hold.current.blocks()) return
    log.push('auto-open')
  }, [editingBot, close, carry, log])
  return null
}

type Props = { carry?: string; close?: boolean; log: string[] }
let root: Root
let host: HTMLElement
let log: string[]

const render = (props: Props) =>
  act(() => {
    root.render(createElement(Bots, props))
  })

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  log = []
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe("the Bots page's auto-open around a carried Edit Bot", () => {
  it('does not open a bot chat over the editor a switch carried, and opens one once the editor closes', async () => {
    await render({ log })
    expect(log).toEqual(['auto-open'])

    await render({ carry: 'furina', log })
    expect(log).toEqual(['auto-open', 'editor:furina'])

    await render({ close: true, log })
    expect(log).toEqual(['auto-open', 'editor:furina', 'auto-open'])
  })
})

describe('BotsAutoOpenHold', () => {
  it('blocks the auto-open from the carry until Bots shows its editor or is left', () => {
    const hold = new BotsAutoOpenHold()
    expect(hold.blocks()).toBe(false)
    hold.hold()
    expect(hold.blocks()).toBe(true)
    hold.release()
    expect(hold.blocks()).toBe(false)
  })
})
