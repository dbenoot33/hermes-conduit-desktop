import { describe, expect, it } from 'vitest'
import { GuestAccessStore, type GuestAccess, type GuestVault } from '../src/main/guestAccess'

const record = (ownerInbox: string): GuestAccess => ({
  ownerInbox, ownerName: 'Eric', mailbox: 'https://rooms.milim.dev', ownerSign: 's', ownerSeal: 'e',
  keys: { signSecret: 'a', signPublic: 'b', sealSecret: 'c', sealPublic: 'd', inbox: 'g' } as never,
  deviceId: 'd1', laneToken: 'l', pendingJoin: null, sendToken: 't', guestId: 'g_mei', guestName: 'Mei',
  bots: [{ id: 'furina', name: 'Furina' }], cursor: 0, openTurns: [],
})

/** A system keychain that answers only once the app is ready, as safeStorage does on Windows and Linux. */
function lateVault(saved: GuestAccess[]): GuestVault & { ready: boolean; text: string | null } {
  return {
    ready: false,
    text: JSON.stringify(saved),
    available() { return this.ready },
    read() { return this.ready ? this.text : null },
    write(text) { if (!this.ready) return false; this.text = text; return true },
    clear() { this.text = null; return true },
  }
}

describe('guest access store', () => {
  it('reads the saved records once the keychain is ready, not when it is made', () => {
    const vault = lateVault([record('i_eric'), record('i_ana')])
    const store = new GuestAccessStore(vault)
    vault.ready = true
    expect(store.list().map((r) => r.ownerInbox)).toEqual(['i_eric', 'i_ana'])
  })

  it('a save after a late keychain keeps the records already saved', () => {
    const vault = lateVault([record('i_eric')])
    const store = new GuestAccessStore(vault)
    vault.ready = true
    store.save(record('i_ana'))
    expect((JSON.parse(vault.text!) as GuestAccess[]).map((r) => r.ownerInbox)).toEqual(['i_eric', 'i_ana'])
  })

  it('a save while the keychain is unavailable is refused and changes nothing', () => {
    const vault = lateVault([record('i_eric')])
    const store = new GuestAccessStore(vault)
    expect(store.save(record('i_ana'))).toBe(false)
    vault.ready = true
    expect(store.list().map((r) => r.ownerInbox)).toEqual(['i_eric'])
  })

  it('a read that fails keeps nothing, refuses saves over the file, and reads again next time', () => {
    const vault = lateVault([record('i_eric')])
    vault.ready = true
    let fails = true
    const read = vault.read.bind(vault)
    vault.read = () => { if (fails) throw new Error('keychain locked'); return read() }
    const store = new GuestAccessStore(vault)
    expect(store.list()).toEqual([])
    expect(store.save(record('i_ana'))).toBe(false)
    store.remove('i_eric')
    fails = false
    expect(store.list().map((r) => r.ownerInbox)).toEqual(['i_eric'])
  })

  it('a removal whose delete fails says it failed and keeps the record', () => {
    const vault = lateVault([record('i_eric')])
    vault.ready = true
    vault.clear = () => false
    const store = new GuestAccessStore(vault)
    expect(store.list()).toHaveLength(1)
    expect(store.remove('i_eric')).toBe(false)
    expect(store.list()).toHaveLength(1)
  })

  it('an unreadable file is reported as unreadable, not as no records', () => {
    const vault = lateVault([record('i_eric')])
    vault.ready = true
    vault.read = () => { throw new Error('bad decrypt') }
    const store = new GuestAccessStore(vault)
    expect(store.unreadable).toBe(true)
    expect(store.save(record('i_ana'))).toBe(false)
    vault.read = () => vault.text
    expect(store.unreadable).toBe(false)
    expect(store.list().map((r) => r.ownerInbox)).toEqual(['i_eric'])
  })

  it('a removal while the keychain is unavailable says it failed and keeps the record', () => {
    const vault = lateVault([record('i_eric')])
    vault.ready = true
    const store = new GuestAccessStore(vault)
    expect(store.list()).toHaveLength(1)
    vault.ready = false
    expect(store.remove('i_eric')).toBe(false)
    vault.ready = true
    expect(store.remove('i_eric')).toBe(true)
    expect(vault.text).toBeNull()
  })

  it('an explicit reset clears an unreadable file so a join or save works again', () => {
    const vault = lateVault([record('i_eric')])
    vault.ready = true
    vault.read = () => { throw new Error('bad decrypt') }
    const store = new GuestAccessStore(vault)
    expect(store.unreadable).toBe(true)
    expect(store.resetUnreadable()).toBe(true)
    expect(store.unreadable).toBe(false)
    expect(store.list()).toEqual([])
    expect(vault.text).toBeNull()
    expect(store.save(record('i_ana'))).toBe(true)
    expect(store.list().map((r) => r.ownerInbox)).toEqual(['i_ana'])
  })

  it('a reset whose clear fails keeps the store unreadable and returns false', () => {
    const vault = lateVault([record('i_eric')])
    vault.ready = true
    vault.read = () => { throw new Error('bad decrypt') }
    vault.clear = () => false
    const store = new GuestAccessStore(vault)
    expect(store.unreadable).toBe(true)
    expect(store.resetUnreadable()).toBe(false)
    expect(store.unreadable).toBe(true)
  })

  it('a reset is refused while the saved records are readable', () => {
    const vault = lateVault([record('i_eric')])
    vault.ready = true
    const store = new GuestAccessStore(vault)
    expect(store.unreadable).toBe(false)
    expect(store.resetUnreadable()).toBe(false)
    expect(store.list().map((r) => r.ownerInbox)).toEqual(['i_eric'])
    expect(vault.text).not.toBeNull()
  })
})
