// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'

let owners: unknown[] | null = []
let turnRows: unknown[] = []
;(window as unknown as { conduit: unknown }).conduit = {
  guest: {
    onTurn: () => () => undefined,
    onOwners: () => () => undefined,
    owners: async () => owners,
    turns: async () => turnRows,
  },
}

describe('guest state', () => {
  it("an owner who's gone takes its turns, so joining again starts clean", async () => {
    const { guestState } = await import('../src/renderer/src/state/guestApp')
    const owner = { inbox: 'i_eric', ownerName: 'Eric', guestName: 'Mei', guestId: 'g', bots: [], joined: true }
    owners = [owner]
    await guestState.refresh()
    guestState.take({ owner: 'i_eric', chat: 'c_1', bot: 'furina', text: 'Hi', sentAt: 1, retryOf: null, gone: false,
      snapshot: { turn: 't1', text: '', tools: [], prompts: [], openPrompt: null, lastContiguous: -1, state: { kind: 'arriving' }, files: [], cards: null } })
    expect(guestState.turnsOf('i_eric').size).toBe(1)
    owners = []
    await guestState.refresh()
    expect(guestState.turnsOf('i_eric').size).toBe(0)
  })

  it('a read that answers no list (the website demo) keeps what was known', async () => {
    const { guestState } = await import('../src/renderer/src/state/guestApp')
    owners = []
    await guestState.refresh()
    owners = null
    await expect(guestState.refresh()).resolves.toBeUndefined()
    expect(guestState.owners).toEqual([])
  })

  it('a gone turn is not brought back by a hydration read that predates it', async () => {
    const { guestState } = await import('../src/renderer/src/state/guestApp')
    owners = [{ inbox: 'i_gone', ownerName: 'Eric', guestName: 'Mei', guestId: 'g', bots: [], joined: true }]
    await guestState.refresh()
    const row = (turn: string) => ({ chat: 'c_1', bot: 'furina', text: 'Hi', sentAt: 1, retryOf: null, gone: false,
      snapshot: { turn, text: '', tools: [], prompts: [], openPrompt: null, lastContiguous: -1, state: { kind: 'arriving' }, files: [], cards: null } })
    guestState.take({ owner: 'i_gone', ...row('t_gone'), gone: true } as never)
    turnRows = [row('t_gone'), row('t_kept')]
    guestState.turnsOf('i_gone')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect([...guestState.turnsOf('i_gone').keys()]).toEqual(['t_kept'])
    turnRows = []
  })

  it('hydrating turns from the main process redraws once, not once per turn', async () => {
    const { guestState } = await import('../src/renderer/src/state/guestApp')
    owners = [{ inbox: 'i_hyd', ownerName: 'Eric', guestName: 'Mei', guestId: 'g', bots: [], joined: true }]
    await guestState.refresh()
    const row = (turn: string) => ({ chat: 'c_1', bot: 'furina', text: 'Hi', sentAt: 1, retryOf: null, gone: false,
      snapshot: { turn, text: '', tools: [], prompts: [], openPrompt: null, lastContiguous: -1, state: { kind: 'arriving' }, files: [], cards: null } })
    turnRows = [row('t1'), row('t2'), row('t3')]
    let redraws = 0
    const unsubscribe = guestState.subscribe(() => { redraws += 1 })
    await new Promise((resolve) => setTimeout(resolve, 0))
    redraws = 0
    guestState.turnsOf('i_hyd')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(guestState.turnsOf('i_hyd').size).toBe(3)
    expect(redraws).toBe(1)
    unsubscribe()
    turnRows = []
  })
})
