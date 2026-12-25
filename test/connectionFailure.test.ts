import { describe, expect, it } from 'vitest'
import { connectionFailureKind, connectionFailureMessage, isLocalNetworkAddress, troubleshootingTopic } from '../src/main/connectionFailure'
import { trustSystemRoots } from '../src/main/systemRoots'

const failed = (code: string) => new TypeError('fetch failed', { cause: Object.assign(new Error(code), { code }) })

describe('connection failures', () => {
  it('names each failure by the check that failed, the most specific first', () => {
    expect(connectionFailureKind(failed('CERT_NOT_YET_VALID'))).toBe('tlsBadDate')
    expect(connectionFailureKind(failed('ERR_TLS_CERT_ALTNAME_INVALID'))).toBe('tlsHostnameMismatch')
    expect(connectionFailureKind(failed('UNABLE_TO_GET_ISSUER_CERT_LOCALLY'))).toBe('tlsUntrusted')
    expect(connectionFailureKind(failed('DEPTH_ZERO_SELF_SIGNED_CERT'))).toBe('tlsUntrusted')
    expect(connectionFailureKind(failed('ERR_SSL_WRONG_VERSION_NUMBER'))).toBe('tlsFailure')
    expect(connectionFailureKind(failed('EAI_AGAIN'))).toBe('hostNotFound')
    expect(connectionFailureKind(failed('EHOSTUNREACH'))).toBe('unreachable')
    expect(connectionFailureKind(Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }))).toBe('timedOut')
    // A host with several addresses fails each.
    expect(connectionFailureKind(new TypeError('fetch failed', { cause: new AggregateError([Object.assign(new Error('x'), { code: 'ECONNREFUSED' })]) }))).toBe('unreachable')
    expect(connectionFailureKind(new Error('something else'))).toBeNull()
  })

  it('names a Mac’s blocked local network only for a local address (issue 902)', () => {
    const unreachable = (address: string) => new TypeError('fetch failed', { cause: Object.assign(new Error('connect EHOSTUNREACH'), { code: 'EHOSTUNREACH', address }) })
    expect(connectionFailureKind(unreachable('192.168.1.20'), 'darwin')).toBe('localNetworkBlocked')
    expect(connectionFailureKind(unreachable('fe80::1'), 'darwin')).toBe('localNetworkBlocked')
    expect(connectionFailureKind(new TypeError('fetch failed', { cause: new AggregateError([Object.assign(new Error('x'), { code: 'EHOSTUNREACH', address: '10.0.0.5' })]) }), 'darwin')).toBe('localNetworkBlocked')
    expect(connectionFailureMessage('localNetworkBlocked')).toMatch(/Local Network \(add CollaborativeIA there if it isn’t listed\)/)
    // Not a Mac, not a local address, or not a host unreachable: the plain message.
    expect(connectionFailureKind(unreachable('192.168.1.20'), 'win32')).toBe('unreachable')
    expect(connectionFailureKind(unreachable('100.101.102.103'), 'darwin')).toBe('unreachable')
    expect(connectionFailureKind(unreachable('8.8.8.8'), 'darwin')).toBe('unreachable')
    expect(connectionFailureKind(failed('ECONNREFUSED'), 'darwin')).toBe('unreachable')
    expect(troubleshootingTopic('localNetworkBlocked')).toBe('network')
    for (const address of ['10.1.2.3', '172.16.0.1', '172.31.255.1', '169.254.3.4', '::ffff:192.168.0.2', 'fd12::1']) expect(isLocalNetworkAddress(address)).toBe(true)
    for (const address of ['172.32.0.1', '100.64.0.1', 'fd7a:115c:a1e0::1', '127.0.0.1', '2001:db8::1']) expect(isLocalNetworkAddress(address)).toBe(false)
  })

  it('adds the computer’s own roots to Node’s, or leaves them when it can’t', () => {
    let set: string[] = []
    const api = { getCACertificates: (type?: string) => (type === 'system' ? ['sys', 'both'] : ['node', 'both']), setDefaultCACertificates: (certs: string[]) => (set = certs) }
    expect(trustSystemRoots(api as never)).toBe(true)
    expect(set).toEqual(['node', 'both', 'sys'])
    expect(trustSystemRoots({ getCACertificates: () => [], setDefaultCACertificates: () => undefined } as never)).toBe(false)
    expect(trustSystemRoots({} as never)).toBe(false)
  })
})
