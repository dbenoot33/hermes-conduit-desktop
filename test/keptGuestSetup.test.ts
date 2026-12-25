import { expect, it } from 'vitest'
import { keptGuestSetupWritable } from '../src/main/keptHosts'
import { SETUP_PATH } from '../src/renderer/src/state/roomSetup'

it('permits only a scoped setup POST and the room setup choices over a kept dashboard', () => {
  const body = { interrupt: false, ceiling: ['web'], mcp_servers: [] }
  for (const query of ['', '?profile=mei', '?conduit_profile=bot.2']) {
    expect(keptGuestSetupWritable('POST', SETUP_PATH + query, body)).toBe(true)
  }
  expect(keptGuestSetupWritable('POST', SETUP_PATH, { interrupt: true })).toBe(true)
  for (const suffix of ['/other', '/..', '?profile=..', '?profile=x&profile=y', '?x=1', '?profile=%2f']) {
    expect(keptGuestSetupWritable('POST', SETUP_PATH + suffix, body)).toBe(false)
  }
  for (const invalid of [null, [], {}, { interrupt: 1 }, { ...body, extra: true }, { ...body, ceiling: [{}] }]) {
    expect(keptGuestSetupWritable('POST', SETUP_PATH, invalid)).toBe(false)
  }
  expect(keptGuestSetupWritable('PATCH', SETUP_PATH, body)).toBe(false)
})
