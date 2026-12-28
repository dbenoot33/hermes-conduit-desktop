import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:https'
import tls from 'node:tls'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import WebSocket, { WebSocketServer } from 'ws'
import {
  certificateFetch,
  certificateSocketOptions,
  checkClientCertificate,
  leafFirst,
  presentsCertificate,
  readClientCertificate,
  secureOptions,
  storedCertificate,
  type ClientCertificate
} from '../src/main/clientCertificates'
import { connectionFailureKind, troubleshootingTopic } from '../src/main/connectionFailure'
import { Connection } from '../src/main/connection'
import { createHostList } from '../src/main/hosts'
import { sameCertificateAddress, type Fetch } from '../src/main/auth'
import type { WebSocketLike } from '../src/vendor/hermes-shared/json-rpc-gateway'

/** Test certificates made here with openssl, so no key is kept in the repository. */
function makeCertificates(dir: string) {
  const ssl = (...args: string[]) => execFileSync('openssl', args, { cwd: dir, stdio: 'ignore' })
  const ec = ['-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes']
  ssl('req', '-x509', ...ec, '-keyout', 'ca.key', '-out', 'ca.crt', '-days', '2', '-subj', '/CN=Test Root')
  ssl('req', ...ec, '-keyout', 'server.key', '-out', 'server.csr', '-subj', '/CN=127.0.0.1')
  writeFileSync(join(dir, 'ext'), 'subjectAltName=IP:127.0.0.1')
  ssl('x509', '-req', '-in', 'server.csr', '-CA', 'ca.crt', '-CAkey', 'ca.key', '-CAcreateserial', '-out', 'server.crt', '-days', '2', '-extfile', 'ext')
  ssl('req', '-utf8', ...ec, '-keyout', 'client.key', '-out', 'client.csr', '-subj', '/CN=Eric’s laptop/O=Conduit')
  ssl('x509', '-req', '-in', 'client.csr', '-CA', 'ca.crt', '-CAkey', 'ca.key', '-CAcreateserial', '-out', 'client.crt', '-days', '2')
  ssl('pkcs12', '-export', '-inkey', 'client.key', '-in', 'client.crt', '-certfile', 'ca.crt', '-out', 'client.p12', '-passout', 'pass:secret')
  ssl('pkcs12', '-export', '-inkey', 'client.key', '-in', 'client.crt', '-out', 'open.p12', '-passout', 'pass:')
  ssl('pkey', '-in', 'client.key', '-aes256', '-passout', 'pass:keypass', '-out', 'client-encrypted.key')
  ssl('req', ...ec, '-keyout', 'other.key', '-out', 'other.csr', '-subj', '/CN=Other')
  const text = (name: string) => readFileSync(join(dir, name), 'utf8')
  const b64 = (name: string) => readFileSync(join(dir, name)).toString('base64')
  return {
    ca: text('ca.crt'),
    serverCert: text('server.crt'),
    serverKey: text('server.key'),
    clientCert: text('client.crt'),
    clientKey: text('client.key'),
    encryptedKey: text('client-encrypted.key'),
    otherKey: text('other.key'),
    p12: b64('client.p12'),
    openP12: b64('open.p12')
  }
}

const file = (name: string, text: string) => ({ name, data: Buffer.from(text).toString('base64') })

let hasOpenssl = true
try {
  execFileSync('openssl', ['version'], { stdio: 'ignore' })
} catch {
  hasOpenssl = false
}

describe.skipIf(!hasOpenssl)('client certificates (mTLS)', () => {
  let dir = ''
  let certs: ReturnType<typeof makeCertificates>
  let defaults: string[] = []
  const servers: Server[] = []
  /** An HTTPS server that asks for a client certificate; `require` turns away a connection without one it trusts. */
  const serve = async (require: boolean, handler?: (path: string, cn: string | null) => { status: number; headers?: Record<string, string>; body?: string }) => {
    const seen: (string | null)[] = []
    const server = createServer({ cert: certs.serverCert, key: certs.serverKey, ca: certs.ca, requestCert: true, rejectUnauthorized: require }, (request, response) => {
      const peer = (request.socket as tls.TLSSocket).getPeerCertificate()
      const cn = peer && 'subject' in peer && peer.subject ? String((peer.subject as unknown as Record<string, string>).CN) : null
      seen.push(cn)
      const answer = handler?.(request.url ?? '/', cn) ?? { status: 200, body: JSON.stringify({ cn }) }
      response.writeHead(answer.status, { 'Content-Type': 'application/json', ...answer.headers })
      response.end(answer.body ?? '')
    })
    servers.push(server)
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    return { url: `https://127.0.0.1:${(server.address() as AddressInfo).port}`, seen, server }
  }

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'client-cert-'))
    certs = makeCertificates(dir)
    // This computer trusts the test root, as it would a dashboard's own (systemRoots.ts).
    defaults = tls.getCACertificates('default')
    tls.setDefaultCACertificates([...defaults, certs.ca])
  })
  afterAll(() => {
    for (const server of servers) server.close()
    tls.setDefaultCACertificates(defaults)
    rmSync(dir, { recursive: true, force: true })
  })

  describe('reading the files chosen', () => {
    it('opens a PKCS #12 file with its password and says who it names, who issued it and until when', () => {
      const read = readClientCertificate([{ name: 'client.p12', data: certs.p12 }], 'secret')
      expect(read).toMatchObject({ ok: true, certificate: { pfx: certs.p12, passphrase: 'secret', subject: 'Eric’s laptop', issuer: 'Test Root' } })
      if (!read.ok) return
      expect(Date.parse(read.certificate.expires)).toBeGreaterThan(Date.now())
      expect(read.certificate.fingerprint).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/)
    })

    it('asks for the password, and says when the one given is wrong', () => {
      expect(readClientCertificate([{ name: 'client.p12', data: certs.p12 }])).toMatchObject({ ok: false, reason: 'passphrase', error: 'Enter the certificate’s password.' })
      expect(readClientCertificate([{ name: 'client.p12', data: certs.p12 }], 'nope')).toMatchObject({
        ok: false,
        reason: 'passphrase',
        error: 'That password doesn’t open this certificate.'
      })
    })

    it('opens a PKCS #12 file with an empty password without asking', () => {
      expect(readClientCertificate([{ name: 'open.p12', data: certs.openP12 }])).toMatchObject({ ok: true, certificate: { subject: 'Eric’s laptop' } })
    })

    it('takes a PEM certificate and key in one file or two, the leaf first', () => {
      const one = readClientCertificate([file('both.pem', certs.clientCert + certs.clientKey)])
      const two = readClientCertificate([file('client.key', certs.clientKey), file('client.crt', certs.clientCert)])
      for (const read of [one, two]) {
        expect(read).toMatchObject({ ok: true, certificate: { subject: 'Eric’s laptop' } })
        if (read.ok) expect(read.certificate.pfx).toBeUndefined()
      }
    })

    it('keeps the empty password a file opens with, so presenting it works too', () => {
      const read = readClientCertificate([{ name: 'open.p12', data: certs.openP12 }])
      if (!read.ok) throw new Error(read.error)
      const again = checkClientCertificate(read.certificate)
      expect(again).toBeTruthy()
      for (const certificate of [read.certificate, again!]) expect(() => tls.createSecureContext(secureOptions(certificate))).not.toThrow()
    })

    it('lets the probe reuse a saved certificate only on the saved host and port, over HTTPS', () => {
      const saved = 'https://hermes.example:8443'
      expect(sameCertificateAddress('https://hermes.example:8443/', saved)).toBe(true)
      expect(sameCertificateAddress('HERMES.example:8443', saved)).toBe(true)
      expect(sameCertificateAddress('https://hermes.example', saved)).toBe(false)
      expect(sameCertificateAddress('https://other.example:8443', saved)).toBe(false)
      expect(sameCertificateAddress('http://hermes.example:8443', saved)).toBe(false)
      expect(sameCertificateAddress('not a url', saved)).toBe(false)
    })

    it('puts the leaf first by issuer when the key can’t say', () => {
      const ordered = leafFirst([certs.ca, certs.clientCert], 'not a key')
      expect(ordered[0]).toBe(certs.clientCert)
      expect(leafFirst([certs.clientCert, certs.ca], 'not a key')[0]).toBe(certs.clientCert)
    })

    it('puts the leaf first when the CA and the key come in any order', () => {
      const read = readClientCertificate([file('ca.crt', certs.ca), file('client.crt', certs.clientCert), file('client.key', certs.encryptedKey)], 'keypass')
      expect(read).toMatchObject({ ok: true, certificate: { subject: 'Eric’s laptop' } })
    })

    it('puts the leaf first when the CA comes before it', () => {
      const read = readClientCertificate([file('ca.crt', certs.ca), file('client.crt', certs.clientCert), file('client.key', certs.clientKey)])
      expect(read).toMatchObject({ ok: true, certificate: { subject: 'Eric’s laptop' } })
      if (read.ok) expect(read.certificate.cert?.indexOf(certs.clientCert.trim())).toBe(0)
    })

    it('needs the password of an encrypted key', () => {
      expect(readClientCertificate([file('c.crt', certs.clientCert), file('c.key', certs.encryptedKey)])).toMatchObject({ ok: false, reason: 'passphrase' })
      expect(readClientCertificate([file('c.crt', certs.clientCert), file('c.key', certs.encryptedKey)], 'keypass')).toMatchObject({ ok: true, certificate: { passphrase: 'keypass' } })
    })

    it('says what is missing or wrong', () => {
      expect(readClientCertificate([file('c.crt', certs.clientCert)])).toMatchObject({ ok: false, reason: 'noKey' })
      expect(readClientCertificate([file('c.key', certs.clientKey)])).toMatchObject({ ok: false, reason: 'noCertificate' })
      expect(readClientCertificate([file('c.crt', certs.clientCert), file('o.key', certs.otherKey)])).toMatchObject({ ok: false, reason: 'mismatch' })
      expect(readClientCertificate([file('junk.p12', 'not a certificate')])).toMatchObject({ ok: false })
      expect(readClientCertificate([])).toMatchObject({ ok: false, reason: 'unreadable' })
    })

    it('reads a stored one again only when it still opens', () => {
      const read = readClientCertificate([{ name: 'client.p12', data: certs.p12 }], 'secret')
      if (!read.ok) throw new Error('unreadable')
      expect(checkClientCertificate(read.certificate)).toEqual(read.certificate)
      expect(checkClientCertificate({ ...read.certificate, passphrase: 'wrong' })).toBeUndefined()
      expect(storedCertificate({ subject: 'x' })).toBeUndefined()
      expect(checkClientCertificate(null)).toBeUndefined()
    })
  })

  describe('where it is presented', () => {
    it('goes to the dashboard’s host and port only, over HTTPS or WSS', () => {
      const base = 'https://hermes.example:8443'
      expect(presentsCertificate('https://hermes.example:8443/api/status', base)).toBe(true)
      expect(presentsCertificate('wss://HERMES.example:8443/api/ws', base)).toBe(true)
      expect(presentsCertificate('https://hermes.example/api/status', base)).toBe(false)
      expect(presentsCertificate('https://relay.example:8443/', base)).toBe(false)
      expect(presentsCertificate('http://hermes.example:8443/', base)).toBe(false)
      expect(presentsCertificate('https://hermes.example/', 'http://hermes.example')).toBe(false)
      expect(presentsCertificate('https://hermes.example/x', 'https://hermes.example:443')).toBe(true)
    })

    it('passes a proxy that requires it, and is turned away without it', async () => {
      const { url, seen } = await serve(true)
      const read = readClientCertificate([{ name: 'client.p12', data: certs.p12 }], 'secret')
      if (!read.ok) throw new Error('unreadable')
      const fetchImpl = certificateFetch(globalThis.fetch.bind(globalThis), url, read.certificate)
      const response = await fetchImpl(`${url}/api/status`)
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({ cn: 'Eric’s laptop' })
      expect(seen).toEqual(['Eric’s laptop'])
      await expect(globalThis.fetch(`${url}/api/status`)).rejects.toThrow()
    })

    it('presents a PEM certificate and key as well', async () => {
      const { url } = await serve(true)
      const read = readClientCertificate([file('both.pem', certs.clientCert + certs.clientKey)])
      if (!read.ok) throw new Error('unreadable')
      const response = await certificateFetch(globalThis.fetch.bind(globalThis), url, read.certificate)(`${url}/`)
      expect(await response.json()).toEqual({ cn: 'Eric’s laptop' })
    })

    it('never goes to another host, nor to one a redirect leads to', async () => {
      const other = await serve(false)
      const dashboard = await serve(false, path => (path === '/away' ? { status: 302, headers: { Location: `${other.url}/landed` } } : { status: 200, body: '{}' }))
      const read = readClientCertificate([{ name: 'client.p12', data: certs.p12 }], 'secret')
      if (!read.ok) throw new Error('unreadable')
      const fetchImpl = certificateFetch(globalThis.fetch.bind(globalThis), dashboard.url, read.certificate)
      await fetchImpl(`${other.url}/direct`)
      const followed = await fetchImpl(`${dashboard.url}/away`)
      expect(followed.status).toBe(200)
      expect(dashboard.seen).toEqual(['Eric’s laptop'])
      expect(other.seen).toEqual([null, null])
    })

    // desktop#2653: undici 7.30.2 threw where nothing catches it, and Windows showed that as an error box again and again.
    it('reads a reply whole when the server closes before it is read, and says when it was cut short', async () => {
      const bytes = 64 * 1024
      const server = tls.createServer({ cert: certs.serverCert, key: certs.serverKey, ca: certs.ca, requestCert: true, rejectUnauthorized: true }, socket => {
        socket.on('error', () => {})
        socket.once('data', head => {
          const length = { '/whole': `Content-Length: ${bytes}\r\n`, '/short': `Content-Length: ${bytes + 1}\r\n` }[String(head).split(' ')[1]] ?? ''
          socket.write(`HTTP/1.1 200 OK\r\n${length}Connection: close\r\n\r\n`)
          socket.end(Buffer.alloc(bytes, 'a'))
        })
      })
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
      try {
        const url = `https://127.0.0.1:${(server.address() as AddressInfo).port}`
        const read = readClientCertificate([{ name: 'client.p12', data: certs.p12 }], 'secret')
        if (!read.ok) throw new Error('unreadable')
        const fetchImpl = certificateFetch(globalThis.fetch.bind(globalThis), url, read.certificate)
        const late = async (path: string) => {
          const response = await fetchImpl(url + path)
          await new Promise(resolve => setTimeout(resolve, 150))
          return Promise.race([response.arrayBuffer().then(body => body.byteLength, () => 'refused'), new Promise(resolve => setTimeout(resolve, 3000, 'never answered'))])
        }
        expect(await late('/whole')).toBe(bytes)
        expect(await late('/until-close')).toBe(bytes)
        expect(await late('/short')).toBe('refused')
      } finally {
        server.close()
      }
    })

    it('opens a socket past a proxy that requires it', async () => {
      const { url, server } = await serve(true)
      const sockets = new WebSocketServer({ server })
      sockets.on('connection', (socket, request) => {
        const peer = (request.socket as tls.TLSSocket).getPeerCertificate()
        socket.send(String((peer.subject as unknown as Record<string, string>).CN))
      })
      const read = readClientCertificate([{ name: 'client.p12', data: certs.p12 }], 'secret')
      if (!read.ok) throw new Error('unreadable')
      const wss = url.replace('https:', 'wss:') + '/api/ws'
      const socket = new WebSocket(wss, { ...certificateSocketOptions(wss, url, read.certificate) })
      const message = await new Promise<string>((resolve, reject) => {
        socket.on('message', data => resolve(String(data)))
        socket.on('error', reject)
      })
      socket.close()
      sockets.close()
      expect(message).toBe('Eric’s laptop')
      expect(certificateSocketOptions('wss://elsewhere.example/api/ws', url, read.certificate)).toEqual({})
    })
  })

  describe('a saved dashboard', () => {
    const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
      new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } })

    function harness() {
      const dispatchers: unknown[] = []
      const socketOptions: unknown[] = []
      const fetchImpl: Fetch = async (input, init = {}) => {
        dispatchers.push((init as { dispatcher?: unknown }).dispatcher)
        const url = new URL(String(input))
        if (url.pathname === '/auth/password-login') return json({ ok: true }, 200, { 'Set-Cookie': 'hermes_session=s; Path=/' })
        if (url.pathname === '/api/auth/ws-ticket') return json({ ticket: 'T' })
        return json({ detail: 'Not Found' }, 404)
      }
      const hostList = createHostList(() => undefined, { hosts: [], active: null })
      const connection = new Connection({
        fetch: fetchImpl,
        store: hostList,
        createSocket: (url, _headers, options) => {
          socketOptions.push(options)
          const socket = new EventTarget() as EventTarget & { readyState: number; send(): void; close(): void; url: string }
          Object.assign(socket, { url, readyState: 0, send() {}, close() {} })
          setTimeout(() => {
            socket.readyState = 1
            socket.dispatchEvent(new Event('open'))
            socket.dispatchEvent(Object.assign(new Event('message'), { data: JSON.stringify({ jsonrpc: '2.0', method: 'event', params: { type: 'gateway.ready', payload: {} } }) }))
          }, 0)
          return socket as unknown as WebSocketLike
        },
        onStatus: () => undefined,
        onEvent: () => undefined,
        onRequests: () => undefined,
        setTimeout: () => undefined,
        clearTimeout: () => undefined
      })
      return { connection, hostList, dispatchers, socketOptions }
    }

    const certificate = (): ClientCertificate => {
      const read = readClientCertificate([{ name: 'client.p12', data: certs.p12 }], 'secret')
      if (!read.ok) throw new Error('unreadable')
      return read.certificate
    }

    it('signs in with it, keeps it, and presents it on its requests and its socket', async () => {
      const h = harness()
      const chosen = certificate()
      expect(await h.connection.signIn({ url: 'https://a.example', method: 'password', username: 'eric', password: 'pw', certificate: chosen })).toMatchObject({ ok: true })
      expect(h.hostList.load()).toMatchObject({ url: 'https://a.example', certificate: { fingerprint: chosen.fingerprint } })
      expect(h.hostList.list!()[0].certificate).toEqual({ subject: 'Eric’s laptop', issuer: 'Test Root', expires: chosen.expires, fingerprint: chosen.fingerprint })
      expect(h.hostList.list!()[0].certificate).not.toHaveProperty('pfx')
      expect(h.dispatchers.length).toBeGreaterThan(0)
      expect(h.dispatchers.every(Boolean)).toBe(true)
      await vi.waitFor(() => expect(h.socketOptions.length).toBeGreaterThan(0))
      expect(h.socketOptions[0]).toMatchObject({ passphrase: 'secret' })
    })

    it('keeps it through Connection Setup when none is given, and takes it off for null', async () => {
      const h = harness()
      await h.connection.signIn({ url: 'https://a.example', method: 'password', username: 'eric', password: 'pw', certificate: certificate() })
      expect(await h.connection.editHost('https://a.example', { url: 'https://a.example', method: 'password', username: 'other', password: 'pw' })).toMatchObject({ ok: true })
      expect(h.hostList.load()).toMatchObject({ username: 'other', certificate: { subject: 'Eric’s laptop' } })
      expect(await h.connection.editHost('https://a.example', { url: 'https://a.example', method: 'password', username: 'other', password: 'pw', certificate: null })).toMatchObject({ ok: true })
      expect(h.hostList.load()?.certificate).toBeUndefined()
    })

    it('is refused over plain HTTP, and when it no longer opens', async () => {
      const h = harness()
      expect(await h.connection.signIn({ url: 'http://a.example', method: 'password', username: 'eric', password: 'pw', certificate: certificate() })).toMatchObject({
        ok: false,
        error: 'A client certificate is only presented over HTTPS. Enter an https:// server address first.'
      })
      expect(await h.connection.signIn({ url: 'https://a.example', method: 'password', username: 'eric', password: 'pw', certificate: { ...certificate(), passphrase: 'x' } })).toMatchObject({ ok: false })
    })
  })

  it('names a server’s certificate alerts as asking for a client certificate', () => {
    const alert = (code: string) => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('alert'), { code }) })
    for (const code of ['ERR_SSL_TLSV13_ALERT_CERTIFICATE_REQUIRED', 'ERR_SSL_TLSV1_ALERT_CERTIFICATE_REQUIRED', 'ERR_SSL_SSLV3_ALERT_BAD_CERTIFICATE', 'ERR_SSL_TLSV1_ALERT_UNKNOWN_CA']) {
      expect(connectionFailureKind(alert(code))).toBe('tlsClientCertificate')
    }
    expect(connectionFailureKind(alert('ERR_SSL_WRONG_VERSION_NUMBER'))).toBe('tlsFailure')
    expect(connectionFailureKind(alert('SELF_SIGNED_CERT_IN_CHAIN'))).toBe('tlsUntrusted')
    expect(troubleshootingTopic('tlsClientCertificate')).toBe('tls')
  })
})
describe('ordinary requests', () => {
  // Loaded before anything uses fetch, as in the app, the undici package serves the requests that have no certificate too.
  it('outlive a server that closes before its reply is read (desktop#2653)', () => {
    const script = `
      require('undici')
      const server = require('node:net').createServer(socket => socket.once('data', () => {
        socket.write('HTTP/1.1 200 OK\\r\\nContent-Length: 65536\\r\\nConnection: close\\r\\n\\r\\n')
        socket.end(Buffer.alloc(65536, 'a'))
      })).listen(0, '127.0.0.1', async () => {
        const response = await fetch('http://127.0.0.1:' + server.address().port)
        await new Promise(resolve => setTimeout(resolve, 150))
        console.log((await response.arrayBuffer()).byteLength)
        server.close()
      })`
    expect(execFileSync(process.execPath, ['-e', script], { cwd: join(__dirname, '..'), encoding: 'utf8', stdio: 'pipe', timeout: 10_000 }).trim()).toBe('65536')
  })
})

