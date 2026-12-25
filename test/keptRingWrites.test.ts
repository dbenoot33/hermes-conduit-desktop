import { describe, expect, it } from 'vitest'
import { keptWritable } from '../src/main/keptHosts'

/** A ring on another combined dashboard is answered and declined through its own kept connection (desktop#1237). */
describe('call ring writes on another dashboard', () => {
  it('allows answering and declining on the ring’s own host and profile', () => {
    expect(keptWritable('/api/plugins/conduit_push/calls/presence')).toBe(true)
    expect(keptWritable('/api/plugins/conduit_push/calls/presence?profile=work')).toBe(true)
    expect(keptWritable('/api/plugins/conduit_push/calls/outcomes')).toBe(true)
    expect(keptWritable('/api/plugins/conduit_push/calls/outcomes?profile=work')).toBe(true)
  })

  it('keeps the allowlist to those two exact call paths', () => {
    expect(keptWritable('/api/plugins/conduit_push/calls/rings')).toBe(false)
    expect(keptWritable('/api/plugins/conduit_push/calls/presence/../rings')).toBe(false)
    expect(keptWritable('/api/plugins/conduit_push/calls/outcomes/../rings')).toBe(false)
    expect(keptWritable('/api/plugins/conduit_push/calls/presencex')).toBe(false)
    expect(keptWritable('/api/plugins/conduit_push/calls/outcomesx')).toBe(false)
  })
})
