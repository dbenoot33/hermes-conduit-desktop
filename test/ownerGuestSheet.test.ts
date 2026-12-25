// @vitest-environment happy-dom
import { act, createElement, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it } from 'vitest'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

it('keeps keyboard focus in the front guest sheet and restores both openers', async () => {
  const path = '../src/renderer/src/components/OwnerGuestSheet.tsx'
  const { OwnerGuestSheet: Sheet } = await import(/* @vite-ignore */ path)
  function Demo() {
    const [open, show] = useState(false)
    const [device, add] = useState(false)
    return createElement('div', null,
      createElement('button', { onClick: () => show(true) }, 'Open'),
      open && createElement(Sheet, { title: 'Edit', working: false, done: true, onClose: () => show(false) },
        createElement('button', { onClick: () => add(true) }, 'Device'),
        device && createElement(Sheet, { title: 'Invite', working: false, done: false, onClose: () => add(false) },
          createElement('form', null, createElement('input', { className: 'input-ask-field' }))))
    )
  }
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const press = (key: string, shiftKey = false) => act(() => {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true }))
  })
  try {
    act(() => root.render(createElement(Demo)))
    const opener = host.querySelector('button')!
    opener.focus()
    act(() => opener.click())
    const first = document.querySelector('.guest-owner-sheet header button')!
    expect(document.activeElement).toBe(first)
    press('Tab', true)
    const device = document.querySelector<HTMLButtonElement>('.guest-owner-body button')!
    expect(document.activeElement).toBe(device)
    press('Tab')
    expect(document.activeElement).toBe(first)
    device.focus()
    act(() => device.click())
    expect(document.activeElement).toBe(document.querySelector('.guest-owner-sheet input'))
    press('Escape')
    expect(document.querySelectorAll('.guest-owner-sheet')).toHaveLength(1)
    expect(document.activeElement).toBe(device)
    press('Escape')
    expect(document.activeElement).toBe(opener)
  } finally {
    act(() => root.unmount())
    host.remove()
  }
})
