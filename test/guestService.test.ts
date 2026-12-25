import { existsSync, mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { GuestAccessStore, memoryVault } from '../src/main/guestAccess'
import type { GuestInvite } from '../src/main/guestInvite'
import { GuestService, outcome, type GuestServiceOptions } from '../src/main/guestService'
import type { GuestRevokedNotice, GuestTurnEvent } from '../src/shared/guestTypes'
import { b64u, FakeOwnerMailbox, OWNER, START, TestClock, testInvite, welcomeFor } from './guestFakes'

const until = async (check: () => boolean, ms = 2000) => {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 5))
  }
}

const inviteText = (invite: GuestInvite = testInvite()) => {
  const { owner, ...rest } = invite
  return `Join me on Conduit: conduit://guest#${b64u(Buffer.from(JSON.stringify({ v: 1, owner: owner ?? '', ...rest })))} see you`
}

function fixture(vault = memoryVault(), roots: { uploadsRoot?: string; filesRoot?: string } = {}, extra: Partial<GuestServiceOptions> = {}) {
  const clock = new TestClock()
  const store = new GuestAccessStore(vault)
  const mailbox = new FakeOwnerMailbox(clock)
  mailbox.respond = welcomeFor
  const turns: GuestTurnEvent[] = []
  const notices: GuestRevokedNotice[] = []
  let ownersChanged = 0
  const service = new GuestService({
    store, mailboxFor: () => mailbox, deviceName: () => 'Mei’s Mac', clock, requestWait: 0.05,
    onTurn: (e) => turns.push(e), onRevoked: (n) => notices.push(n), onOwners: () => { ownersChanged += 1 }, ...roots, ...extra,
  })
  return { clock, store, mailbox, service, turns, notices, owners: () => ownersChanged }
}

describe('guest service', () => {
  it('joins from pasted text and lists the owner', async () => {
    const { service, mailbox, owners } = fixture()
    const owner = await service.join(inviteText())
    try {
      expect(owner).toMatchObject({ inbox: OWNER.inbox, ownerName: 'Eric' })
      expect(service.owners().map((o) => o.bots.map((b) => b.name))).toEqual([['Furina', 'Zhongli']])
      expect(owners()).toBe(1)
      expect(mailbox.sent[0].opened!.body.device).toEqual({ name: 'Mei’s Mac' })
    } finally { service.stopAll() }
  })

  it('reads an invite for the join card', async () => {
    const { service, clock } = fixture()
    expect(service.readInvite('no invite here')).toBeNull()
    expect(service.readInvite(inviteText())).toEqual({ ownerName: 'Eric', bots: [{ id: 'furina', name: 'Furina' }], expired: false, alreadyJoined: false })
    clock.advance(86_400)
    expect(service.readInvite(inviteText())!.expired).toBe(true)
    clock.seconds = START
    await service.join(inviteText())
    try {
      expect(service.readInvite(inviteText())!.alreadyJoined).toBe(true)
    } finally { service.stopAll() }
  })

  it('no safe storage refuses join with its code', async () => {
    const { service } = fixture(memoryVault(false))
    expect(service.available).toBe(false)
    expect(await outcome(() => service.join(inviteText()))).toEqual({ ok: false, code: 'no_safe_storage' })
  })

  it('an unreadable saved file refuses join with store_unreadable', async () => {
    const vault = memoryVault()
    vault.read = () => { throw new Error('bad decrypt') }
    const { service } = fixture(vault)
    expect(await outcome(() => service.join(inviteText()))).toEqual({ ok: false, code: 'store_unreadable' })
  })

  it('an explicit reset clears an unreadable store, and a failed clear says so', async () => {
    const vault = memoryVault()
    vault.read = () => { throw new Error('bad decrypt') }
    const { service, store } = fixture(vault)
    vault.clear = () => false
    expect(service.resetUnreadable()).toBe(false)
    expect(store.unreadable).toBe(true)
    vault.clear = () => { vault.text = null; return true }
    expect(service.resetUnreadable()).toBe(true)
    expect(store.unreadable).toBe(false)
    expect(store.list()).toEqual([])
  })

  it('a join already on its way is refused with joining, not a network failure', async () => {
    const { service } = fixture()
    const first = service.join(inviteText())
    try {
      expect(await outcome(() => service.join(inviteText()))).toEqual({ ok: false, code: 'joining' })
      await first
    } finally { service.stopAll() }
  })

  it('Classic never substitutes owner access for an unavailable guest store', async () => {
    const { service, mailbox } = fixture(memoryVault(false))
    service.start()
    expect(await outcome(() => service.classicGrant(OWNER.inbox, 'furina'))).toEqual({ ok: false, code: 'revoked' })
    expect(await outcome(() => service.classicSend(OWNER.inbox, 'new', 'furina', 'Hello', 'a'.repeat(64))))
      .toEqual({ ok: false, code: 'revoked' })
    expect(mailbox.sent).toHaveLength(0)
  })

  it('a call for an owner that is gone answers revoked', async () => {
    const { service } = fixture()
    expect(await outcome(() => service.bots(OWNER.inbox))).toEqual({ ok: false, code: 'revoked' })
  })

  it('a transient bots refresh failure answers unavailable and keeps the saved bots', async () => {
    const { service, mailbox } = fixture()
    await service.join(inviteText())
    try {
      mailbox.respond = (o) => o.kind === 'guest.bots'
        ? [['guest.reply', { req: o.body.req, ok: false, code: 'unavailable' }]] : []
      expect(await outcome(() => service.bots(OWNER.inbox))).toEqual({ ok: false, code: 'unavailable' })
      expect(service.owners()[0]!.bots.map((b) => b.name)).toEqual(['Furina', 'Zhongli'])
    } finally { service.stopAll() }
  })

  it('revoked tells every window once and keeps the notice for a late one', async () => {
    const { service, mailbox, notices } = fixture()
    await service.join(inviteText())
    mailbox.deliver('guest.revoked', {}, 'any')
    await until(() => notices.length > 0)
    expect(notices).toEqual([{ owner: OWNER.inbox, ownerName: 'Eric', bots: ['Furina', 'Zhongli'] }])
    expect(service.owners()).toEqual([])
    expect(service.takeRevoked()).toHaveLength(1)
    expect(service.takeRevoked()).toEqual([])
  })

  it('turns reach the renderer with their chat', async () => {
    const { service, mailbox, turns } = fixture()
    await service.join(inviteText())
    mailbox.respond = (o) => o.kind === 'guest.send'
      ? [['guest.reply', { req: o.body.req, ok: true, data: { turn: o.body.turn, chat: 'c_new' } }], ['guest.done', { turn: o.body.turn, n: 0, part: 0, parts: 1, text: 'Hello', usage: {} }]]
      : []
    try {
      const sent = await service.send(OWNER.inbox, 'new', 'furina', 'Hi')
      expect(sent.chat).toBe('c_new')
      await until(() => turns.some((t) => t.snapshot.text === 'Hello'))
      expect(turns.at(-1)).toMatchObject({ owner: OWNER.inbox, chat: 'c_new' })
      expect(service.turns(OWNER.inbox).map((t) => t.chat)).toEqual(['c_new'])
    } finally { service.stopAll() }
  })

  it('leave forgets the owner', async () => {
    const { service, store, clock, mailbox } = fixture()
    await service.join(inviteText())
    mailbox.advancesOnEmptyPoll = true
    void clock
    await service.leave(OWNER.inbox)
    expect(store.list()).toEqual([])
    expect(service.owners()).toEqual([])
  })

  it('leave reports storage_unavailable when a pending join cannot be removed', async () => {
    const vault = memoryVault()
    const { service, store, mailbox } = fixture(vault)
    mailbox.respond = () => []
    mailbox.advancesOnEmptyPoll = true
    expect(await outcome(() => service.join(inviteText()))).toEqual({ ok: false, code: 'timed_out' })
    expect(store.list()).toHaveLength(1)
    vault.clear = () => false
    expect(await outcome(() => service.leave(OWNER.inbox))).toEqual({ ok: false, code: 'storage_unavailable' })
    expect(service.owners()).toHaveLength(1)
  })

  it('leave reports storage_unavailable when a joined owner cannot be removed', async () => {
    const vault = memoryVault()
    const { service, mailbox } = fixture(vault)
    await service.join(inviteText())
    mailbox.advancesOnEmptyPoll = true
    vault.clear = () => false
    expect(await outcome(() => service.leave(OWNER.inbox))).toEqual({ ok: false, code: 'storage_unavailable' })
    expect(service.owners()).toHaveLength(1)
  })

  it('a relaunch finishes a join a quit cut short', async () => {
    const first = fixture()
    first.mailbox.respond = () => []
    first.mailbox.advancesOnEmptyPoll = true
    expect(await outcome(() => first.service.join(inviteText()))).toEqual({ ok: false, code: 'timed_out' })
    expect(first.store.list()[0].pendingJoin).not.toBeNull()
    first.mailbox.respond = welcomeFor
    first.service.start()
    try {
      expect(first.service.owners()[0].joined).toBe(false)
      await until(() => first.service.owners()[0]?.joined === true)
      expect(first.owners()).toBe(1)
    } finally { first.service.stopAll() }
  })

  it('a send with files stores them first, then sends, then drops the staged copies', async () => {
    const roots = { uploadsRoot: mkdtempSync(join(tmpdir(), 'gsu-')), filesRoot: mkdtempSync(join(tmpdir(), 'gsf-')) }
    const { service, mailbox } = fixture(memoryVault(), roots)
    const held = new Set<string>()
    mailbox.respond = (o) => {
      if (o.kind === 'guest.join') return welcomeFor(o)
      if (o.kind === 'guest.upload') { held.add(o.body.upload as string); return [] }
      if (o.kind === 'guest.attach') return [['guest.reply', { req: o.body.req, ok: true, data: held.has(o.body.upload as string) ? { stored: true, size: 4, name: 'menu.jpg' } : { missing: [0] } }]]
      if (o.kind === 'guest.send') return [['guest.reply', { req: o.body.req, ok: true, data: { turn: o.body.turn, chat: 'c_1' } }]]
      return []
    }
    await service.join(inviteText())
    try {
      const staged = service.stage(OWNER.inbox, 'menu.jpg', 'image/jpeg', Buffer.from('menu').toString('base64'))
      await service.send(OWNER.inbox, 'c_1', 'furina', '', null, [staged.upload])
      expect(mailbox.kinds.filter((k) => k !== 'guest.join')).toEqual(['guest.upload', 'guest.attach', 'guest.send'])
      expect(mailbox.sent.at(-1)!.opened!.body.files).toEqual([{ upload: staged.upload, name: 'menu.jpg' }])
      expect(readdirSync(join(roots.uploadsRoot, OWNER.inbox))).toEqual([])
    } finally { service.stopAll() }
  })

  it('a send whose file the owner refuses sends nothing and keeps the file', async () => {
    const roots = { uploadsRoot: mkdtempSync(join(tmpdir(), 'gsu-')) }
    const { service, mailbox } = fixture(memoryVault(), roots)
    mailbox.respond = (o) => {
      if (o.kind === 'guest.join') return welcomeFor(o)
      if (o.kind === 'guest.upload') return [['guest.reply', { req: o.body.req, ok: false, code: 'upload_budget' }]]
      if (o.kind === 'guest.attach') return [['guest.reply', { req: o.body.req, ok: true, data: { missing: [0] } }]]
      return []
    }
    await service.join(inviteText())
    try {
      const staged = service.stage(OWNER.inbox, 'menu.jpg', 'image/jpeg', Buffer.from('menu').toString('base64'))
      expect(await outcome(() => service.send(OWNER.inbox, 'c_1', 'furina', 'Look', null, [staged.upload]))).toEqual({ ok: false, code: 'upload_budget' })
      expect(mailbox.kinds).not.toContain('guest.send')
      expect(readdirSync(join(roots.uploadsRoot, OWNER.inbox))).toEqual([staged.upload])
    } finally { service.stopAll() }
  })

  it('a send with files reports progress and a cancelled one keeps its files', async () => {
    const roots = { uploadsRoot: mkdtempSync(join(tmpdir(), 'gsu-')) }
    const progress: { owner: string; sendId: string; done: number; total: number; name: string }[] = []
    let serviceRef: GuestService | null = null
    let cancelNext = false
    const { service, mailbox } = fixture(memoryVault(), roots, {
      onSendProgress: (owner, p) => {
        progress.push({ owner, ...p })
        if (cancelNext && p.done >= 1) serviceRef?.cancelSend(owner, p.sendId)
      },
    })
    serviceRef = service
    mailbox.respond = (o) => {
      if (o.kind === 'guest.join') return welcomeFor(o)
      if (o.kind === 'guest.upload') return []
      if (o.kind === 'guest.attach') return [['guest.reply', { req: o.body.req, ok: true, data: { stored: true, size: 4, name: 'menu.jpg' } }]]
      if (o.kind === 'guest.send') return [['guest.reply', { req: o.body.req, ok: true, data: { turn: o.body.turn, chat: 'c_1' } }]]
      return []
    }
    await service.join(inviteText())
    try {
      const staged = service.stage(OWNER.inbox, 'menu.jpg', 'image/jpeg', Buffer.from('menu').toString('base64'))
      await service.send(OWNER.inbox, 'c_1', 'furina', '', null, [staged.upload])
      expect(progress[0]).toMatchObject({ owner: OWNER.inbox, done: 0, total: 1, name: 'menu.jpg' })
      expect(progress[0].sendId).toEqual(expect.any(String))
      expect(progress.at(-1)).toMatchObject({ owner: OWNER.inbox, done: 1, total: 1, name: 'menu.jpg' })
      const big = service.stage(OWNER.inbox, 'big.bin', 'application/octet-stream', Buffer.alloc(1_000_000, 1).toString('base64'))
      progress.length = 0
      cancelNext = true
      const sendsBefore = mailbox.kinds.filter((k) => k === 'guest.send').length
      expect(await outcome(() => service.send(OWNER.inbox, 'c_1', 'furina', 'Look', null, [big.upload]))).toEqual({ ok: false, code: 'cancelled' })
      expect(mailbox.kinds.filter((k) => k === 'guest.send')).toHaveLength(sendsBefore)
      expect(readdirSync(join(roots.uploadsRoot, OWNER.inbox))).toContain(big.upload)
    } finally { service.stopAll() }
  })

  it("leaving removes the owner's staged and fetched files", async () => {
    const roots = { uploadsRoot: mkdtempSync(join(tmpdir(), 'gsu-')), filesRoot: mkdtempSync(join(tmpdir(), 'gsf-')) }
    const { service, mailbox, clock } = fixture(memoryVault(), roots)
    mailbox.advancesOnEmptyPoll = true
    await service.join(inviteText())
    service.stage(OWNER.inbox, 'menu.jpg', 'image/jpeg', Buffer.from('menu').toString('base64'))
    clock.advance(0)
    await service.leave(OWNER.inbox)
    expect(existsSync(join(roots.uploadsRoot, OWNER.inbox))).toBe(false)
  })

  it('never touches files for an owner id that is not an owner inbox', async () => {
    // Deep in a sandbox: even '../..' from a root stays inside it, so a run without the check deletes nothing else.
    const sandbox = mkdtempSync(join(tmpdir(), 'gsp-'))
    const roots = { uploadsRoot: join(sandbox, 'a', 'b', 'uploads'), filesRoot: join(sandbox, 'a', 'b', 'files') }
    const { service, mailbox } = fixture(memoryVault(), roots)
    mailbox.advancesOnEmptyPoll = true
    await service.join(inviteText())
    service.stage(OWNER.inbox, 'menu.jpg', 'image/jpeg', Buffer.from('menu').toString('base64'))
    try {
      for (const owner of ['', '..', '../..', `${OWNER.inbox}/..`]) {
        await expect(service.leave(owner)).rejects.toThrow()
        expect(() => service.unstage(owner, 'x')).toThrow()
        await expect(service.fetchFile(owner, { file: `f.${'a'.repeat(32)}`, name: 'a.png', size: 1, mime: 'image/png', kind: 'image' })).rejects.toThrow()
      }
      expect(readdirSync(join(roots.uploadsRoot, OWNER.inbox))).toHaveLength(1)
    } finally { service.stopAll() }
  })
})
