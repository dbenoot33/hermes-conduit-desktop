// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setLanguage } from '../src/shared/i18n'
import { settle } from './hookHarness'

const BOT = {
  name: 'worker',
  title: 'Worker',
  description: 'Helps out',
  face: 1,
  color: '#ffd54a',
  meta: { title: 'Worker' },
  metaRevision: 1,
  hasAvatar: false,
  isDefault: false
} as never

const AMONG = [
  BOT,
  {
    name: 'planner',
    title: 'Planner',
    description: '',
    face: 2,
    color: '#6194fa',
    category: { id: 'sec-work', name: 'Work' },
    meta: { title: 'Planner', sectionId: 'sec-work', sectionName: 'Work' },
    metaRevision: 1,
    hasAvatar: false,
    isDefault: false
  }
] as never

beforeEach(() => {
  setLanguage('en')
  localStorage.clear()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  ;(window as unknown as { conduit: unknown }).conduit = {
    rpcOutcome: async (method: string) => {
      if (method === 'profiles.describe') {
        return {
          ok: true,
          result: { description: 'Helps out', soul: 'SOUL', model: { provider: 'openai', default: 'gpt-4' }, skills: [], toolsets: [], mcp_servers: [] }
        }
      }
      if (method === 'model.options') return { ok: true, result: { providers: [] } }
      return { ok: true, result: {} }
    },
    httpOutcome: async (method: string, path: string) => {
      if (method === 'GET' && path.startsWith('/api/config')) return { ok: true, result: { agent: { reasoning_effort: 'low' } } }
      return { ok: false, code: 404, error: 'no route' }
    }
  }
})

afterEach(() => {
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

const click = async (el: Element) => {
  await act(async () => {
    ;(el as HTMLElement).click()
    for (let i = 0; i < 4; i++) await settle()
  })
}

const typeInto = async (el: Element, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(el, value)
    el.dispatchEvent(new window.Event('input', { bubbles: true }))
    el.dispatchEvent(new window.Event('change', { bubbles: true }))
    await settle()
  })
}

describe('Edit Bot Category and translucent-field dropdowns', () => {
  it('draws Edit Bot Category with the app Select menu instead of a native <select>', async () => {
    const editorPath = '../src/renderer/src/components/BotEditor.tsx'
    const dialogsPath = '../src/renderer/src/components/Dialogs.tsx'
    const [{ BotEditor }, { DialogHost }] = (await Promise.all([
      import(/* @vite-ignore */ editorPath),
      import(/* @vite-ignore */ dialogsPath)
    ])) as [{ BotEditor: unknown }, { DialogHost: unknown }]

    const container = document.body.appendChild(document.createElement('div'))
    const dialogHost = document.body.appendChild(document.createElement('div'))
    const root = createRoot(container)
    const dialogRoot = createRoot(dialogHost)

    try {
      await act(async () => {
        dialogRoot.render(createElement(DialogHost as never))
        root.render(createElement(BotEditor as never, { bot: BOT, among: AMONG, onClose: () => undefined, onSaved: () => undefined }))
        for (let i = 0; i < 6; i++) await settle()
      })
      for (const input of Array.from(container.querySelectorAll('input[type="file"]'))) input.setAttribute('aria-label', 'Photo picker')

      // No native <select> whose Windows popup would render white-on-white over a translucent field.
      expect(container.querySelector('select')).toBeNull()

      const trigger = container.querySelector<HTMLButtonElement>('button.conduit-select.pset-note[aria-label="Category"]')
      expect(trigger).not.toBeNull()
      expect(trigger!.textContent).toContain('None')

      // Opening the field draws the app's themed listbox with None, existing categories and New Category….
      await click(trigger!)
      const options = Array.from(document.querySelectorAll<HTMLButtonElement>('.conduit-select-menu [role="option"]'))
      expect(options.map(o => o.textContent?.trim())).toEqual(['None', 'Work', 'New Category…'])

      // Picking an existing category updates the field and enables Save.
      await click(options[1]!)
      expect(document.querySelector('.conduit-select-menu')).toBeNull()
      expect(trigger!.textContent).toContain('Work')
      expect(container.querySelector<HTMLButtonElement>('button.primary')!.disabled).toBe(false)

      // Picking New Category… opens the text prompt and applies the entered category.
      await click(trigger!)
      const createRow = Array.from(document.querySelectorAll<HTMLButtonElement>('.conduit-select-menu [role="option"]')).find(
        o => o.textContent?.trim() === 'New Category…'
      )
      await click(createRow!)
      const input = dialogHost.querySelector('input')!
      await typeInto(input, 'Research')
      await click(dialogHost.querySelector('button.primary')!)
      expect(trigger!.textContent).toContain('Research')
    } finally {
      await act(async () => {
        root.unmount()
        dialogRoot.unmount()
      })
    }
  })

  it('uses the app Select menu for Add another agent in ShareWithGuestSheet and Add Agent in RoomSettings', async () => {
    const ownerPath = '../src/renderer/src/components/OwnerGuests.tsx'
    const roomPath = '../src/renderer/src/components/RoomSettings.tsx'
    const [{ ShareWithGuestSheet }, { RoomSettings }] = (await Promise.all([
      import(/* @vite-ignore */ ownerPath),
      import(/* @vite-ignore */ roomPath)
    ])) as [{ ShareWithGuestSheet: unknown }, { RoomSettings: unknown }]

    const host = document.body.appendChild(document.createElement('div'))
    const root = createRoot(host)

    try {
      await act(async () => {
        root.render(
          createElement(ShareWithGuestSheet as never, {
            client: { host: 'shown', setup: { state: async () => ({ ready: true }) } },
            bots: [
              { id: 'worker', name: 'Worker' },
              { id: 'planner', name: 'Planner' }
            ],
            owner: 'Eric',
            bot: { id: 'worker', name: 'Worker' },
            onClose: () => undefined
          })
        )
        await settle()
      })
      expect(document.body.querySelector('select')).toBeNull()
      const addAnother = document.body.querySelector<HTMLButtonElement>('button.conduit-select.input-ask-field[aria-label="Add another agent"]')
      expect(addAnother).not.toBeNull()
      await click(addAnother!)
      const guestOptions = Array.from(document.querySelectorAll<HTMLButtonElement>('.conduit-select-menu [role="option"]'))
      expect(guestOptions.map(o => o.textContent?.trim())).toEqual(['Add another agent', 'Planner'])
      await click(guestOptions[1]!)
      expect(document.body.textContent).toContain('Planner')

      const changed = vi.fn(async () => undefined)
      ;(window as unknown as { conduit: { rpcOutcome: (method: string) => Promise<unknown> } }).conduit.rpcOutcome = async (method: string) => {
        if (method === 'groups.capabilities') return { ok: true, result: { methods: ['groups.members.update'], seatable_profiles: ['worker', 'planner'] } }
        return { ok: true, result: {} }
      }
      await act(async () => {
        root.render(
          createElement(RoomSettings as never, {
            room: {
              roomId: 'r1',
              name: 'Room',
              members: [
                {
                  memberId: 'worker',
                  profile: 'worker',
                  handle: 'worker',
                  displayName: 'Worker',
                  peer: false,
                  row: { member_id: 'worker', profile: 'worker', handle: 'worker', display_name: 'Worker' }
                }
              ],
              disbanded: false,
              linked: false
            },
            context: { purpose: '', notes: '', routing: 'everyone', leadMemberId: '', newerRouting: '' },
            modes: ['everyone'],
            mainBot: 'Worker',
            bots: AMONG,
            onChangeMembers: changed,
            onSave: async () => undefined,
            onClose: () => undefined
          })
        )
        for (let i = 0; i < 6; i++) await settle()
      })
      expect(host.querySelector('select')).toBeNull()
      const addBot = host.querySelector<HTMLButtonElement>('button.conduit-select.input-ask-field[aria-label="Add Agent"]')
      expect(addBot).not.toBeNull()
      await click(addBot!)
      const roomOptions = Array.from(document.querySelectorAll<HTMLButtonElement>('.conduit-select-menu [role="option"]'))
      expect(roomOptions.map(o => o.textContent?.trim())).toEqual(['Add Agent', 'Planner'])
      await click(roomOptions[1]!)
      expect(changed).toHaveBeenCalledTimes(1)
    } finally {
      await act(async () => root.unmount())
    }
  })

  it('gives any remaining native <select> popup opaque theme colors in dark and light themes', () => {
    const theme = readFileSync(join(__dirname, '../src/renderer/src/styles/theme.css'), 'utf8')
    const app = readFileSync(join(__dirname, '../src/renderer/src/styles/app.css'), 'utf8')
    expect(theme).toMatch(/select\s+option[\s\S]*background-color:\s*var\(--menu\)/)
    expect(theme).toMatch(/select\s+option[\s\S]*color:\s*var\(--text\)/)
    expect(app).toMatch(/\.conduit-select\.pset-note\s*\{[^}]*height:\s*auto/)
  })
})