// @vitest-environment happy-dom
/**
 * P18 guest privacy notices on the real acceptance screens: the Join card
 * (pasted invite, Conduit deep link, QR/join-page https link, a retried join
 * and another invite) and the owner's Share sheet, guest editor and Invite
 * another device. Synthetic fixtures only: no real invite, credential or guest.
 */
import { act, createElement, type ReactElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { b64u, testInvite } from './guestFakes'
import { settle } from './hookHarness'
import type { OwnerClient } from '../src/renderer/src/state/guestReadiness'
import type { OwnerGuest } from '../src/renderer/src/state/guests'
import catalog from '../src/shared/strings.json'
import { LANGUAGES, setLanguage } from '../src/shared/i18n'
import { joinTrustNote, privacyNote } from '../src/renderer/src/state/guestCopy'
import { shareRiskNote } from '../src/renderer/src/state/guests'

const TRUST = 'Only join if you trust who runs Hermes.'
const JOIN_PRIVACY = "Guest Access is for family members who trust each other. Private keeps your chats out of the host's chat list in CollaborativeIA. The host administrator can still read messages and files their machine processes. If the host uses a hosted AI model, its provider may also process what you send."
const SHARE_RISK = 'Guest Access is for family members who trust each other. You can still read messages and files your Hermes processes, even in Private chats. If your Hermes uses a hosted AI model, its provider may also process what Mei sends.'
const SHARED_WARNING = 'One Furina for both of you. Mei sees all your chats with Furina, including every past one, and you see theirs.'
const SHARED_MANY = 'Mei can see all your chats with these agents, including past ones. You can see theirs too.'
const PRIVATE_WARNING = "Mei starts fresh with their own chats. Your chats with Furina stay yours, and you don't see theirs in CollaborativeIA."
const PERMISSIONS = "Mei can do what Furina's permissions allow, on your Hermes and your keys."
const PERMISSIONS_MANY = "Mei can do what these agents' permissions allow, on your Hermes and your keys."

/** A synthetic invite link: the test vectors' fake owner and keys, never a real invite. */
const inviteLink = (prefix: string) => {
  const { owner, ...rest } = testInvite()
  return `${prefix}${b64u(Buffer.from(JSON.stringify({ v: 1, owner: owner ?? '', ...rest })))}`
}
const CONDUIT_LINK = inviteLink('conduit://guest#')
const WEB_LINK = inviteLink('https://hermesconduit.app/join#')

const GUEST_JOIN = '../src/renderer/src/components/guest/GuestJoin.tsx'
const OWNER_GUESTS = '../src/renderer/src/components/OwnerGuests.tsx'

const joinedOwner = { inbox: 'i_eric', ownerName: 'Eric', bots: [], joined: true }

let joins: string[] = []
let reads: string[] = []
let joinOutcome: () => Promise<unknown> = async () => ({ ok: true, value: joinedOwner })
const preview = { ownerName: 'Eric', bots: [{ id: 'furina', name: 'Furina' }], expired: false, alreadyJoined: false }

beforeEach(() => {
  joins = []
  reads = []
  joinOutcome = async () => ({ ok: true, value: joinedOwner })
  ;(window as unknown as { conduit: unknown }).conduit = {
    guest: {
      available: async () => true,
      readInvite: async (text: string) => { reads.push(text); return preview },
      join: (text: string) => { joins.push(text); return joinOutcome() },
      resetUnreadable: async () => false,
    },
  }
})

const mounted: (() => void)[] = []
afterEach(() => {
  for (const close of mounted.splice(0)) close()
  for (const el of [...document.body.querySelectorAll('.guest-owner-backdrop')]) el.remove()
})

async function mount(element: ReactElement): Promise<HTMLElement> {
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  mounted.push(() => { act(() => root.unmount()); host.remove() })
  await act(async () => root.render(element))
  await settle()
  return host
}

const button = (root: ParentNode, text: string) =>
  [...root.querySelectorAll('button')].find((b) => b.textContent === text) as HTMLButtonElement | undefined

async function typeInto(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(element, value)
    element.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await settle()
}

const following = (before: Node, after: Node) => !!(before.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING)

describe('guest join disclosures', () => {
  it.each([
    ['Conduit deep link', CONDUIT_LINK],
    ['QR / join-page https link', WEB_LINK],
  ])('shows the trust and privacy notices before accepting a %s', async (_name, link) => {
    const { GuestJoin } = await import(/* @vite-ignore */ GUEST_JOIN) as { GuestJoin: never }
    const host = await mount(createElement(GuestJoin, { initialText: link, onJoined: () => undefined } as never))
    expect(reads).toEqual([link])
    expect(joins).toEqual([])
    const card = host.querySelector('.guest-invite-card')!
    expect(card.textContent).toContain(TRUST)
    expect(card.textContent).toContain(JOIN_PRIVACY)
    const join = button(host, 'Join')!
    expect(join).toBeTruthy()
    expect(following(card, join)).toBe(true)
    expect(host.textContent).not.toContain('read anything you send them')
    expect(host.textContent).not.toContain('stays on your computer')
    await act(async () => join.click())
    await settle()
    expect(joins).toEqual([link])
  })

  it('shows the notices before accepting a pasted invite', async () => {
    const { GuestJoin } = await import(/* @vite-ignore */ GUEST_JOIN) as { GuestJoin: never }
    const host = await mount(createElement(GuestJoin, { initialText: '', onJoined: () => undefined } as never))
    expect(host.querySelector('.guest-invite-card')).toBeNull()
    await typeInto(host.querySelector('textarea')!, CONDUIT_LINK)
    const card = host.querySelector('.guest-invite-card')!
    expect(card.textContent).toContain(TRUST)
    expect(card.textContent).toContain(JOIN_PRIVACY)
    expect(joins).toEqual([])
    expect(following(card, button(host, 'Join')!)).toBe(true)
    await act(async () => button(host, 'Join')!.click())
    await settle()
    expect(joins).toEqual([CONDUIT_LINK])
  })

  it('keeps the notices on a failed join and its retry', async () => {
    const { GuestJoin } = await import(/* @vite-ignore */ GUEST_JOIN) as { GuestJoin: never }
    let fail = true
    joinOutcome = async () => (fail ? { ok: false, code: 'timed_out' } : { ok: true, value: joinedOwner })
    const host = await mount(createElement(GuestJoin, { initialText: CONDUIT_LINK, onJoined: () => undefined } as never))
    await act(async () => button(host, 'Join')!.click())
    await settle()
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Couldn't reach Eric's Hermes")
    const card = host.querySelector('.guest-invite-card')!
    expect(card.textContent).toContain(TRUST)
    expect(card.textContent).toContain(JOIN_PRIVACY)
    const retry = button(host, 'Join')!
    expect(retry.disabled).toBe(false)
    expect(following(card, retry)).toBe(true)
    fail = false
    await act(async () => retry.click())
    await settle()
    expect(joins).toEqual([CONDUIT_LINK, CONDUIT_LINK])
  })

  it('shows the notices again for another invite and never joins without a click', async () => {
    const { GuestJoin } = await import(/* @vite-ignore */ GUEST_JOIN) as { GuestJoin: never }
    const host = await mount(createElement(GuestJoin, { initialText: WEB_LINK, onJoined: () => undefined } as never))
    await act(async () => button(host, 'Paste another invite')!.click())
    await settle()
    expect(host.querySelector('.guest-invite-card')).toBeNull()
    expect(joins).toEqual([])
    await typeInto(host.querySelector('textarea')!, CONDUIT_LINK)
    const card = host.querySelector('.guest-invite-card')!
    expect(card.textContent).toContain(TRUST)
    expect(card.textContent).toContain(JOIN_PRIVACY)
    expect(joins).toEqual([])
  })
})

const guestRow = (over: Partial<OwnerGuest> = {}): OwnerGuest => ({
  id: 'g_mei', name: 'Mei', mode: 'shared', bots: ['furina'], staleBots: null, grantRevision: 'r1',
  capPerDay: null, commands: false, devices: [{ id: 'd1', name: 'Mei’s Mac', lastSeen: 1_797_600_000 }],
  turnsToday: 0, turnsThisMonth: 0, allowed: [], revoked: false, ...over,
})

function ownerClient(guest: OwnerGuest = guestRow()) {
  const invite = vi.fn(async (..._args: unknown[]) => ({ url: 'https://hermesconduit.app/join#FAKE', id: 'inv_1', name: 'Mei', expiresAt: 1_797_686_400 }))
  const update = vi.fn(async (id: string, change: Partial<OwnerGuest>) => ({ ...guestRow(), ...change, id }))
  const client = {
    host: 'host-a',
    setup: { state: async () => ({ ready: true, blockers: [] }), setUp: async () => ({ ok: true }) },
    list: async () => ({ guests: [guest], privateSessions: new Set<string>() }),
    invite,
    update,
    revoke: async () => undefined,
    removeDevice: async () => undefined,
    clearAllowed: async () => guest,
  } as unknown as OwnerClient
  return { client, invite, update }
}

const bots = [{ id: 'furina', name: 'Furina' }]
const twoBots = [{ id: 'furina', name: 'Furina' }, { id: 'zhongli', name: 'Zhongli' }]

async function shareSheet(client: OwnerClient, list = bots, guest?: OwnerGuest) {
  const { ShareWithGuestSheet } = await import(/* @vite-ignore */ OWNER_GUESTS) as { ShareWithGuestSheet: never }
  await mount(createElement(ShareWithGuestSheet, { bots: list, owner: 'Eric', client, guest, onClose: () => undefined } as never))
  const sheet = document.querySelector('.guest-owner-sheet')!
  if (!guest) await typeInto(sheet.querySelector('form input')!, 'Mei')
  return sheet
}

describe('owner Share disclosures', () => {
  it('shows risk, permissions and the Shared history warning before the invite code', async () => {
    const { client, invite } = ownerClient()
    const host = await shareSheet(client)
    const form = host.querySelector('form')!
    expect(form.textContent).toContain(SHARED_WARNING)
    expect(form.textContent).toContain(PERMISSIONS)
    expect(form.textContent).toContain(SHARE_RISK)
    expect(form.textContent).not.toContain('stays on your computer')
    expect(form.textContent).not.toContain('everything stays')
    const submit = form.querySelector<HTMLButtonElement>('button[type=submit]')!
    for (const text of [SHARED_WARNING, PERMISSIONS, SHARE_RISK]) {
      const note = [...form.querySelectorAll('p')].find((p) => p.textContent === text)
      expect(note, text).toBeTruthy()
      expect(following(note!, submit), text).toBe(true)
    }
    expect(invite).not.toHaveBeenCalled()
  })

  it('keeps the risk and conditional hosted-model notice in Private and makes the invite code on submit', async () => {
    const { client, invite } = ownerClient()
    const host = await shareSheet(client)
    const form = host.querySelector('form')!
    await act(async () => button(form, 'Private')!.click())
    expect(form.textContent).toContain(PRIVATE_WARNING)
    expect(form.textContent).toContain(PERMISSIONS)
    expect(form.textContent).toContain(SHARE_RISK)
    expect(form.textContent).not.toContain(SHARED_WARNING)
    expect(invite).not.toHaveBeenCalled()
    await act(async () => form.querySelector<HTMLButtonElement>('button[type=submit]')!.click())
    await settle()
    expect(invite.mock.calls[0]?.slice(0, 4)).toEqual(['Mei', 'private', ['furina'], 'Eric'])
    expect(host.textContent).toContain('Invite code')
  })

  it('uses plural wording and keeps the conditional hosted-model notice for several bots', async () => {
    const { client } = ownerClient()
    const host = await shareSheet(client, twoBots)
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Add another agent"]')!.click())
    await settle()
    const picker = host.querySelector<HTMLButtonElement>('button[aria-label="Add another agent"]')!
    const menu = document.getElementById(picker.getAttribute('aria-controls')!)!
    const option = [...menu.querySelectorAll<HTMLElement>('[role=option]')].find((o) => o.textContent?.trim() === 'Zhongli')!
    await act(async () => option.click())
    await settle()
    const form = host.querySelector('form')!
    expect(form.textContent).toContain(SHARED_MANY)
    expect(form.textContent).toContain(PERMISSIONS_MANY)
    expect(form.textContent).toContain(SHARE_RISK)
    expect(form.textContent).not.toContain('these agents\'s')
  })

  it('shows the lowercase fallback in the risk note before a name is typed', async () => {
    const { client } = ownerClient()
    const { ShareWithGuestSheet } = await import(/* @vite-ignore */ OWNER_GUESTS) as { ShareWithGuestSheet: never }
    await mount(createElement(ShareWithGuestSheet, { bots, owner: 'Eric', client, onClose: () => undefined } as never))
    const form = document.querySelector('.guest-owner-sheet form')!
    expect(form.textContent).toContain('its provider may also process what your guest sends.')
    expect(form.textContent).not.toContain('what Your guest sends')
    await typeInto(form.querySelector('input')!, 'Mei')
    expect(form.textContent).toContain(SHARE_RISK)
  })

  it('keeps the notices when inviting another device for an existing guest', async () => {
    const { client } = ownerClient()
    const host = await shareSheet(client, bots, guestRow({ mode: 'private' }))
    expect(host.textContent).toContain(PRIVATE_WARNING)
    expect(host.textContent).toContain(PERMISSIONS)
    expect(host.textContent).toContain(SHARE_RISK)
    expect(host.textContent).not.toContain('stays on your computer')
    expect([...host.querySelectorAll('.segmented button')].every((b) => (b as HTMLButtonElement).disabled)).toBe(true)
  })

  it('refuses to invite another device from a partially decoded roster with a retry message', async () => {
    const { client, invite } = ownerClient()
    client.list = async () => ({ guests: [], privateSessions: new Set<string>(), complete: false, starters: new Map() })
    const host = await shareSheet(client, bots, guestRow())
    await settle()
    await act(async () => host.querySelector<HTMLButtonElement>('button[type=submit]')!.click())
    await settle()
    expect(invite).not.toHaveBeenCalled()
    expect(host.querySelector('.error-text')?.textContent).toBe("Couldn't read the guest list. Try again.")
    expect(host.textContent).not.toContain('changed somewhere else')
  })

  it.each([[1, 1], [2, 0]])('from a list with an unreadable row and this guest named %i time(s), makes %i device invite(s)', async (named, made) => {
    const { client, invite } = ownerClient()
    client.list = async () => ({ guests: Array.from({ length: named }, () => guestRow()), privateSessions: new Set<string>(), complete: false, starters: new Map() })
    const host = await shareSheet(client, bots, guestRow())
    await settle()
    await act(async () => host.querySelector<HTMLButtonElement>('button[type=submit]')!.click())
    await settle()
    expect(invite).toHaveBeenCalledTimes(made)
  })
})

describe('guest editor disclosures', () => {
  it('shows the Shared history warning on the mode edit and keeps it when inviting another device', async () => {
    const { client } = ownerClient()
    const { GuestsSection } = await import(/* @vite-ignore */ OWNER_GUESTS) as { GuestsSection: never }
    const host = await mount(createElement(GuestsSection, { bots, owner: 'Eric', client } as never))
    await act(async () => host.querySelector<HTMLButtonElement>('.guest-owner-row')!.click())
    await settle()
    const sheet = document.querySelector('.guest-owner-sheet')!
    expect(sheet.textContent).toContain("Applies to Mei's new chats.")
    expect(sheet.textContent).toContain(SHARED_WARNING)
    await act(async () => button(sheet, 'Private')!.click())
    await settle()
    expect(sheet.textContent).toContain(PRIVATE_WARNING)
    expect(sheet.textContent).not.toContain(SHARED_WARNING)
    await act(async () => button(sheet, 'Invite another device')!.click())
    await settle()
    const inviteSheet = document.querySelector('.guest-owner-sheet')!
    expect(inviteSheet.textContent).toContain('Share with a guest')
    expect(inviteSheet.textContent).toContain(PRIVATE_WARNING)
    expect(inviteSheet.textContent).toContain(PERMISSIONS)
    expect(inviteSheet.textContent).toContain(SHARE_RISK)
    expect(inviteSheet.textContent).not.toContain('stays on your computer')
  })

  it('uses the plural Shared history warning when the guest has several bots', async () => {
    const { client } = ownerClient(guestRow({ bots: ['furina', 'zhongli'] }))
    const { GuestsSection } = await import(/* @vite-ignore */ OWNER_GUESTS) as { GuestsSection: never }
    const host = await mount(createElement(GuestsSection, { bots: twoBots, owner: 'Eric', client } as never))
    await act(async () => host.querySelector<HTMLButtonElement>('.guest-owner-row')!.click())
    await settle()
    expect(document.querySelector('.guest-owner-sheet')!.textContent).toContain(SHARED_MANY)
  })
})


describe('guest disclosure translations', () => {
  const conditional = {
    de: /Nutzt/, es: /Si /, fr: /Si /, id: /Jika/, it: /Se /, ja: /場合/, ko: /경우/,
    pl: /Jeśli/, 'pt-BR': /Se /, ru: /Если/, tr: /kullanıyorsa/, 'zh-Hans': /如果/, 'zh-Hant': /如果/,
  } as const

  it('keeps the hosted-model processing explicitly conditional in every language, on Join and Share', () => {
    const strings = catalog as Record<string, Record<string, string>>
    const join = "Private keeps your chats out of the host's chat list in CollaborativeIA. The host administrator can still read messages and files their machine processes. If the host uses a hosted AI model, its provider may also process what you send."
    const share = 'You can still read messages and files your Hermes processes, even in Private chats. If your Hermes uses a hosted AI model, its provider may also process what {guest} sends.'
    const trust = 'Guest Access is for family members who trust each other.'
    expect(strings[join]!.en).toBeUndefined()
    expect(strings[share]!.en).toBeUndefined()
    expect(strings[trust]!.en).toBeUndefined()
    expect(joinTrustNote()).toBe(TRUST)
    expect(privacyNote()).toBe(JOIN_PRIVACY)
    expect(shareRiskNote('Mei')).toBe(SHARE_RISK)
    expect(JSON.stringify(catalog)).not.toContain('stays on your computer')
    expect(Object.keys(strings)).not.toContain("These bots run on {owner}'s computer, so {owner} can read anything you send them, even in a private chat.")
    for (const language of LANGUAGES.filter((l) => l !== 'en')) {
      expect(strings[join]![language], `${language}: Join disclosure`).toMatch(conditional[language])
      expect(strings[share]![language], `${language}: Share disclosure`).toMatch(conditional[language])
      expect(strings[trust]![language], `${language}: family trust sentence`).toBeTruthy()
      expect(strings[TRUST]![language], `${language}: trust line`).toBeTruthy()
    }
    try {
      for (const language of LANGUAGES.filter((l) => l !== 'en')) {
        setLanguage(language)
        expect(privacyNote(), `${language}: Join disclosure renders translated`).not.toBe(JOIN_PRIVACY)
        expect(privacyNote(), `${language}: Join opens with the shared trust sentence`).toContain(strings[trust]![language]!)
        expect(joinTrustNote(), `${language}: trust line renders translated`).not.toBe(TRUST)
        expect(shareRiskNote('Mei'), `${language}: Share disclosure renders translated`).not.toBe(SHARE_RISK)
        expect(shareRiskNote('Mei'), `${language}: Share opens with the shared trust sentence`).toContain(strings[trust]![language]!)
        expect(shareRiskNote('Mei')).toContain('Mei')
      }
    } finally { setLanguage('en') }
  })

  it('keeps the family trust sentence in one catalog key both disclosures open with', () => {
    const strings = catalog as Record<string, Record<string, string>>
    const trust = 'Guest Access is for family members who trust each other.'
    for (const language of LANGUAGES.filter((l) => l !== 'en')) {
      const sentence = strings[trust]![language]!
      expect(sentence, `${language}: family trust sentence`).toBeTruthy()
      const repeats = Object.entries(strings).filter(([key, entry]) => key !== trust && (entry[language] ?? '').startsWith(sentence))
      expect(repeats.map(([key]) => key), `${language}: keys repeating the family trust sentence`).toEqual([])
    }
    try {
      setLanguage('en')
      expect(privacyNote()).toBe(`${trust} ${JOIN_PRIVACY.slice(trust.length + 1)}`)
      expect(shareRiskNote('Mei')).toBe(`${trust} ${SHARE_RISK.slice(trust.length + 1)}`)
    } finally { setLanguage('en') }
  })

  it('keeps the unnamed guest lowercase in the risk note in every language', () => {
    const strings = catalog as Record<string, Record<string, string>>
    const empty = 'Guest Access is for family members who trust each other. You can still read messages and files your Hermes processes, even in Private chats. If your Hermes uses a hosted AI model, its provider may also process what your guest sends.'
    expect(strings['your guest']!.en).toBeUndefined()
    expect(shareRiskNote('')).toBe(empty)
    try {
      for (const language of LANGUAGES.filter((l) => l !== 'en')) {
        setLanguage(language)
        const lower = strings['your guest']![language]!
        const capital = strings['Your guest']![language]!
        expect(lower, `${language}: lowercase fallback`).toBeTruthy()
        expect(shareRiskNote(''), `${language}: risk note takes the lowercase fallback`).toContain(lower)
        if (lower !== capital) expect(shareRiskNote(''), `${language}: risk note has no capitalized fallback`).not.toContain(capital)
      }
    } finally { setLanguage('en') }
  })

  it('renders the localized notices on the real Join card', async () => {
    const { GuestJoin } = await import(/* @vite-ignore */ GUEST_JOIN) as { GuestJoin: never }
    setLanguage('de')
    try {
      const host = await mount(createElement(GuestJoin, { initialText: CONDUIT_LINK, onJoined: () => undefined } as never))
      const card = host.querySelector('.guest-invite-card')!
      expect(card.textContent).toContain('Tritt nur bei, wenn du der Person vertraust, die Hermes betreibt.')
      expect(card.textContent).toContain('Der Gastzugang ist für Familienmitglieder, die einander vertrauen.')
      expect(card.textContent).toContain('Nutzt der Host ein gehostetes KI-Modell')
      expect(joins).toEqual([])
    } finally { setLanguage('en') }
  })
})
