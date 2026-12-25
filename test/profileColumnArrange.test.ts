// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import { settle } from './hookHarness'
import { drag, place } from './pointerDrag'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const bot = (name: string, model?: string) => ({ name, title: name.toUpperCase(), hasAvatar: false, face: 0, pinned: false, hidden: false, isDefault: false, meta: {}, ...(model ? { model } : {}) })
const tile = (name: string, model?: string) => ({ key: name, host: 'http://a', bot: bot(name, model), own: true })

/**
 * Issue 3524: the profile column's faces drag to another place, and a face's
 * right-click names it and its model, with Edit profile, Move Earlier and Move
 * Later, as the phone's strip's touch and hold.
 */
async function drawColumn(props: Record<string, unknown> = {}) {
  ;(window as unknown as { conduit: unknown }).conduit = new Proxy({ platform: 'linux' } as Record<string, unknown>, { get: (t, k: string) => (k in t ? t[k] : () => () => {}) })
  const path = '../src/renderer/src/components/ProfileColumn.tsx'
  const { ProfileColumn } = (await import(/* @vite-ignore */ path)) as { ProfileColumn: unknown }
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const onMove = vi.fn()
  const onProfile = vi.fn()
  const onEditProfile = vi.fn()
  act(() =>
    root.render(
      createElement(ProfileColumn as never, {
        tiles: [tile('ayaka', 'claude-opus'), tile('bennett'), tile('chongyun')],
        profile: 'ayaka',
        onProfile,
        unread: () => false,
        waits: () => 0,
        onEditProfile,
        onMove,
        ...props
      } as never)
    )
  )
  await settle()
  // A column of faces, each 38 px with 8 px between.
  const faces = [...host.querySelectorAll<HTMLElement>('.profile-column-face')]
  faces.forEach((el, i) => place(el, { left: 7, top: 60 + i * 46, width: 38, height: 38 }))
  const face = (title: string) => faces.find(el => el.getAttribute('aria-label') === title)!
  const menuItem = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(el => el.textContent === label)
  const rightClick = (el: Element) => act(() => void el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 80 })))
  return { host, face, menuItem, rightClick, onMove, onProfile, onEditProfile, done: () => (act(() => root.unmount()), host.remove()) }
}

describe('arranging the profile column', () => {
  it('moves a face dropped on another, and picks nothing', async () => {
    const { face, onMove, onProfile, done } = await drawColumn()
    await drag(face('CHONGYUN'), 26, 79)
    await settle()
    expect(onMove).toHaveBeenCalledWith('chongyun', 'ayaka', ['ayaka', 'bennett', 'chongyun'])
    expect(onProfile).not.toHaveBeenCalled()
    done()
  })

  it("names a face and its model on a right-click, with Edit profile and the moves, none past an end", async () => {
    const { face, menuItem, rightClick, onMove, onEditProfile, done } = await drawColumn()
    rightClick(face('AYAKA'))
    const head = document.querySelector('.profile-column-menu-head')
    expect(head?.textContent).toContain('AYAKA')
    expect(head?.textContent).toContain('claude-opus')
    expect(menuItem('Move Earlier')?.disabled).toBe(true)
    act(() => menuItem('Move Later')!.click())
    expect(onMove).toHaveBeenCalledWith('ayaka', 'bennett', ['ayaka', 'bennett', 'chongyun'])
    rightClick(face('BENNETT'))
    act(() => menuItem('Edit profile')!.click())
    expect(onEditProfile).toHaveBeenCalledWith(expect.objectContaining({ name: 'bennett' }), undefined)
    done()
  })

  it("offers Edit profile on another combined dashboard's face too, naming its host", async () => {
    const far = { key: 'https://far\u001ffurina', host: 'https://far', bot: bot('furina'), own: false }
    const { menuItem, rightClick, onEditProfile, done } = await drawColumn({
      tiles: [tile('ayaka', 'claude-opus'), far],
      onMove: undefined,
    })
    rightClick(document.querySelectorAll<HTMLElement>('.profile-column-face')[1]!)
    act(() => menuItem('Edit profile')!.click())
    expect(onEditProfile).toHaveBeenCalledWith(expect.objectContaining({ name: 'furina' }), 'https://far')
    done()
  })

  it('closes on another right-click, and opens beside the face from the keyboard', async () => {
    const { face, menuItem, rightClick, done } = await drawColumn()
    rightClick(face('AYAKA'))
    expect(menuItem('Move Later')).toBeTruthy()
    // Another menu's opener that stops the event, as WorkPanel's cards do.
    const card = document.createElement('div')
    card.addEventListener('contextmenu', e => e.stopPropagation())
    document.body.append(card)
    act(() => void card.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 400, clientY: 300 })))
    expect(menuItem('Move Later')).toBeUndefined()
    card.remove()
    // One face's menu to another's.
    rightClick(face('AYAKA'))
    rightClick(face('CHONGYUN'))
    expect(document.querySelectorAll('[role="menu"]').length).toBe(1)
    expect(document.querySelector('.profile-column-menu-head')?.textContent).toContain('CHONGYUN')
    rightClick(document.body)
    expect(menuItem('Move Later')).toBeUndefined()
    act(() => void face('BENNETT').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 0, clientY: 0 })))
    const menu = document.querySelector<HTMLElement>('[role="menu"]')!
    expect(menu.style.left).toBe('51px')
    expect(menu.style.top).toBe('106px')
    done()
  })

  it('offers no moves, and no drag, without a place to keep the order', async () => {
    const { face, menuItem, rightClick, onProfile, done } = await drawColumn({ onMove: undefined })
    rightClick(face('BENNETT'))
    expect(menuItem('Edit profile')).toBeTruthy()
    expect(menuItem('Move Later')).toBeUndefined()
    act(() => face('BENNETT').click())
    expect(onProfile).toHaveBeenCalledWith('bennett')
    done()
  })
})
