import { describe, expect, it } from 'vitest'
import { keptWritable } from '../src/main/keptHosts'
import { farPcBots } from '../src/renderer/src/state/pcControl'
import type { PcControlState } from '../src/shared/ipc'

describe('Control from Hermes on another combined dashboard (#3280 audit)', () => {
  it('lists only the far host’s ticked bots, named as its roster names them', () => {
    const state = { bots: ['https://vps\natlas', 'https://vps\nnova', 'https://mac\natlas', 'bare'] } as unknown as PcControlState
    expect(farPcBots(state, 'https://vps', [{ name: 'atlas', title: 'Atlas' }])).toEqual([
      { name: 'atlas', title: 'Atlas' },
      { name: 'nova', title: 'nova' }
    ])
    expect(farPcBots(state, 'https://other', [])).toEqual([])
    expect(farPcBots(null, 'https://vps', [])).toEqual([])
  })

  it('lets its answers go to the far host, and nothing beside them', () => {
    expect(keptWritable('/api/plugins/conduit_push/pc/result?profile=atlas')).toBe(true)
    expect(keptWritable('/api/plugins/conduit_push/pc/ask')).toBe(true)
    expect(keptWritable('/api/plugins/conduit_push/pc/stop')).toBe(true)
    expect(keptWritable('/api/plugins/conduit_push/pc/computer?computer=x')).toBe(true)
    expect(keptWritable('/api/plugins/conduit_push/pcx')).toBe(false)
    expect(keptWritable('/api/plugins/conduit_push/pc/../self/token')).toBe(false)
  })
})
