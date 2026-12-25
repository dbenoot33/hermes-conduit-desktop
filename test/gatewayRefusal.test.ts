import { afterEach, expect, it, vi } from 'vitest'
import { gateway, GatewayError } from '../src/renderer/src/gateway'

afterEach(() => vi.unstubAllGlobals())

const refuse = async (error: string, reason?: string) => {
  vi.stubGlobal('window', { conduit: { rpcOutcome: async () => ({ ok: false, error, code: 4001, reason }) } })
  return (await gateway.rpc('session.resume').catch((e: unknown) => e)) as GatewayError
}

// hermes-conduit issue 5233: a gateway per profile answered every other profile with the bare token.
it('says what to do about a profile the gateway does not serve', async () => {
  const refused = await refuse('profile_mismatch', 'profile_mismatch')
  expect(refused.message).toContain('hermes gateway migrate --multiplex')
  expect(refused.reason).toBe('profile_mismatch')
})

it('keeps every other refusal as Hermes wrote it', async () => {
  expect((await refuse('permission_denied', 'permission_denied')).message).toBe('permission_denied')
  expect((await refuse('session not found')).message).toBe('session not found')
})
