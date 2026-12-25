import { describe, expect, it } from 'vitest'
import { keptTapDropWritable, keptWritable } from '../src/main/keptHosts'

describe("a card tap's drop through another dashboard's kept connection (desktop#2146)", () => {
  const drop = '/api/plugins/conduit_push/boards/taps?profile=default&id=0123456789abcdef0123456789abcdef'

  it('lets only DELETE /boards/taps?id= through', () => {
    expect(keptTapDropWritable('DELETE', drop)).toBe(true)
    expect(keptTapDropWritable('DELETE', '/api/plugins/conduit_push/boards/taps?conduit_profile=work&id=ab12')).toBe(true)
  })

  it('never lets a new tap, another route or a stray query through', () => {
    // A new tap goes only to the shown dashboard.
    expect(keptTapDropWritable('POST', drop)).toBe(false)
    expect(keptWritable('/api/plugins/conduit_push/boards/taps')).toBe(false)
    expect(keptTapDropWritable('DELETE', '/api/plugins/conduit_push/boards/taps')).toBe(false)
    expect(keptTapDropWritable('DELETE', '/api/plugins/conduit_push/boards/taps?id=../x')).toBe(false)
    expect(keptTapDropWritable('DELETE', '/api/plugins/conduit_push/boards/taps?id=ab12&all=1')).toBe(false)
    expect(keptTapDropWritable('DELETE', '/api/plugins/conduit_push/boards/taps?id=ab12&id=zz')).toBe(false)
    expect(keptTapDropWritable('DELETE', '/api/plugins/conduit_push/boards/taps?profile=a&id=ab12&profile=b')).toBe(false)
    expect(keptTapDropWritable('DELETE', '/api/plugins/conduit_push/boards/checklists?id=ab12')).toBe(false)
    expect(keptTapDropWritable('DELETE', '/api/plugins/conduit_push/boards/%2e%2e/taps?id=ab12')).toBe(false)
  })
})
