// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { applyProfileSwitch, readProfileSwitch } from '../src/renderer/src/state/profileColumn'
import { LEFT_OUT_KEY } from '../src/renderer/src/state/profileGroups'
import { settle } from './hookHarness'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const bot = (name: string, isDefault = false) => ({ name, title: name.toUpperCase(), hasAvatar: false, face: 0, pinned: false, hidden: false, isDefault, meta: {} })
const here = [bot('ayaka', true), bot('bennett')]
const own = here.map(b => ({ key: b.name, host: 'http://a', bot: b, own: true }))
const far = { key: 'http://b|ayaka', host: 'http://b', bot: bot('ayaka', true), own: false }

beforeEach(() => {
  localStorage.clear()
  document.body.innerHTML = ''
  ;(window as unknown as { conduit: unknown }).conduit = new Proxy({ platform: 'linux' } as Record<string, unknown>, { get: (t, k: string) => (k in t ? t[k] : () => () => {}) })
})

async function drawList(props: Record<string, unknown> = {}) {
  const path = '../src/renderer/src/components/ChatList.tsx'
  const settingPath = '../src/renderer/src/components/ProfileMenu.tsx'
  const { ChatList } = (await import(/* @vite-ignore */ path)) as { ChatList: unknown }
  const { ProfileSwitchSetting } = (await import(/* @vite-ignore */ settingPath)) as { ProfileSwitchSetting: unknown }
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const onProfile = vi.fn()
  const onOtherProfile = vi.fn()
  act(() =>
    root.render(
      createElement('div', null, [
        createElement(ProfileSwitchSetting as never, { key: 's' }),
        createElement(ChatList as never, {
          key: 'l', rows: [], bots: here, profileTiles: [...own, far], profile: null, error: null, selectedId: null, runningIds: new Set<string>(),
          onSelect: () => {}, onProfile, onOtherProfile, ...props
        } as never)
      ])
    )
  )
  await settle()
  const field = () => host.querySelector<HTMLButtonElement>('.profile-menu-select')
  const open = () => act(() => field()!.click())
  const options = () => [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')]
  const pick = (at: number) => act(() => options()[at].click())
  const segment = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('.pset-section [role="radio"]')].find(b => b.textContent === label)!
  return { host, field, open, options, pick, segment, onProfile, onOtherProfile, done: () => act(() => root.unmount()) }
}

describe('Profiles in Chats (desktop#2341)', () => {
  it('shows the column until Menu is chosen, then one field in its place, and back', async () => {
    const { host, field, segment, done } = await drawList()
    expect(host.querySelector('.profile-column')).not.toBeNull()
    expect(field()).toBeNull()
    act(() => segment('Menu').click())
    expect(readProfileSwitch()).toBe('menu')
    expect(host.querySelector('.profile-column')).toBeNull()
    expect(host.querySelector('.has-column')).toBeNull()
    expect(field()?.textContent).toBe('All')
    act(() => segment('Column').click())
    expect(host.querySelector('.profile-column')).not.toBeNull()
    expect(field()).toBeNull()
    done()
  })

  it('holds All, every dashboard’s profiles and Show in All, each doing what its face does', async () => {
    applyProfileSwitch('menu')
    const { host, open, options, pick, onProfile, onOtherProfile, done } = await drawList()
    open()
    expect(options().map(o => o.textContent)).toEqual(['All', expect.stringContaining('AYAKA'), expect.stringContaining('BENNETT'), expect.stringContaining('AYAKA'), 'Show in All…'])
    pick(2)
    expect(onProfile).toHaveBeenLastCalledWith('bennett')
    open()
    pick(3)
    expect(onOtherProfile).toHaveBeenCalledWith(expect.objectContaining({ host: 'http://b' }))
    open()
    pick(4)
    expect(host.querySelector('.show-in-all')).not.toBeNull()
    done()
  })

  it('goes back to All from one profile, and says when another waits on you', async () => {
    applyProfileSwitch('menu')
    const { host, field, open, pick, onProfile, done } = await drawList({ profile: 'bennett', otherWaits: () => 2 })
    expect(field()?.textContent).toContain('BENNETT')
    expect(host.querySelector('.profile-menu > .profile-menu-waits')?.textContent).toBe('2')
    open()
    pick(0)
    expect(onProfile).toHaveBeenCalledWith(null)
    done()
  })

  it('says on All when a profile left out of it waits on you', async () => {
    applyProfileSwitch('menu')
    const mark = '.profile-menu > .profile-menu-waits'
    const rows = [{ id: 'c1', title: 'Trip', preview: '', profile: 'bennett', source: 'desktop', lastActive: 1 }]
    const waiting = { rows, waitingIds: new Set(['c1']) }
    const all = await drawList(waiting)
    expect(all.host.querySelector(mark)).toBeNull()
    all.done()
    localStorage.setItem(LEFT_OUT_KEY, JSON.stringify(['bennett']))
    const { host, done } = await drawList(waiting)
    expect(host.querySelector(mark)?.textContent).toBe('1')
    done()
  })

  it('names a profile its dashboard no longer has while the list still shows it', async () => {
    applyProfileSwitch('menu')
    const { field, open, pick, onProfile, done } = await drawList({ profile: 'gone' })
    expect(field()?.textContent).toBe('gone')
    open()
    pick(0)
    expect(onProfile).toHaveBeenCalledWith(null)
    done()
  })

  it('draws neither with one profile', async () => {
    applyProfileSwitch('menu')
    const { host, field, done } = await drawList({ bots: [here[0]], profileTiles: [own[0]] })
    expect(field()).toBeNull()
    expect(host.querySelector('.profile-column')).toBeNull()
    done()
  })
})
