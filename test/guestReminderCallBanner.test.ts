// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const settle = async () => { for (let i = 0; i < 4; i++) await act(async () => { await new Promise((done) => setTimeout(done, 0)) }) }

it('keeps the keyboard on the banner from Answer to Done, then gives it to the page, and says why it was not read', async () => {
  const owner = { inbox: 'i', ownerName: 'Eric', guestName: 'Mei', guestId: 'g', bots: [{ id: 'furina', name: 'Furina' }], joined: true, features: ['reminders'], notify: true }
  let settled!: (value: unknown) => void
  const settleRing = vi.fn(() => new Promise((done) => { settled = done }))
  Object.assign(window, { AudioContext: undefined, conduit: {
    window: { show: () => undefined },
    callNotice: { show: () => undefined, close: () => undefined, onAction: () => () => undefined },
    guest: { settleRing, callOn: async () => false, dismissReminder: async () => undefined, onRingOver: () => () => undefined,
      onTurn: () => () => undefined, onOwners: () => () => undefined, onReminder: () => () => undefined, owners: async () => [owner] },
  } })
  const { guestRings } = await import('../src/renderer/src/state/guestRing')
  const path = '../src/renderer/src/components/guest/GuestReminderCall.tsx'
  const { GuestReminderCall } = await import(/* @vite-ignore */ path)
  const main = document.createElement('main'), host = document.createElement('div')
  document.body.append(main, host)
  const root = createRoot(host)
  await act(async () => root.render(createElement(GuestReminderCall)))
  expect(host.innerHTML).toBe('')
  const elsewhere = document.createElement('textarea')
  elsewhere.setAttribute('aria-label', 'Message')
  main.append(elsewhere)
  elsewhere.focus()
  await act(async () => { guestRings.offer({ owner: 'i', ring: Date.now() / 1000 + 60, reminder: { id: '0123456789abcdef.5', bot: 'furina', text: 'Pick up the kids', due: 5 } },
    owner as never, true) })
  await settle()
  expect(document.activeElement).toBe(elsewhere)
  const banner = host.querySelector('[role="alertdialog"]')!
  expect(banner.getAttribute('aria-label')).toBe('Reminder from Furina')

  const answer = host.querySelector<HTMLElement>('.incoming-call-answer')!
  answer.focus()
  await act(async () => answer.click())
  await settle()
  expect(host.querySelector('button')!.textContent).toBe('Stop')
  expect(document.activeElement).toBe(host.querySelector('button'))

  await act(async () => settled({ ok: false, code: 'taken' }))
  await settle()
  expect(host.querySelector('[role="status"]')!.textContent).toBe('Answered on another device')
  const done = host.querySelector('button')!
  expect(done.textContent).toBe('Done')
  expect(document.activeElement).toBe(done)
  await act(async () => done.click())
  await settle()
  expect(host.innerHTML).toBe('')
  expect(document.activeElement).toBe(main)

  // Over by itself, with the keyboard on Decline: it isn't left nowhere.
  await act(async () => { guestRings.offer({ owner: 'i', ring: Date.now() / 1000 + 60, reminder: { id: 'fedcba9876543210.5', bot: 'furina', text: 'Pick up the kids', due: 5 } },
    owner as never, true) })
  await settle()
  host.querySelector<HTMLElement>('.incoming-call-decline')!.focus()
  await act(async () => guestRings.over({ owner: 'i', id: 'fedcba9876543210.5', outcome: 'answered' } as never))
  await settle()
  expect(document.activeElement).toBe(host.querySelector('button'))
  expect(document.activeElement!.textContent).toBe('Done')

  // Taken back while they read the words of one that couldn't be answered: the words go, the keyboard stays.
  await act(async () => guestRings.close())
  await act(async () => { guestRings.offer({ owner: 'i', ring: Date.now() / 1000 + 60, reminder: { id: '00dcba9876543210.5', bot: 'furina', text: 'Pick up the kids', due: 5 } },
    owner as never, true) })
  await act(async () => host.querySelector<HTMLElement>('.incoming-call-answer')!.click())
  await act(async () => settled({ ok: false, code: 'unreachable' }))
  await settle()
  host.querySelector<HTMLElement>('.guest-ring-words')!.focus()
  await act(async () => guestRings.over({ owner: 'i', id: '00dcba9876543210.5', outcome: 'withdrawn' } as never))
  await settle()
  expect(host.querySelector('.guest-ring-words')).toBeNull()
  expect(document.activeElement).toBe(host.querySelector('button'))
  act(() => root.unmount())
})
