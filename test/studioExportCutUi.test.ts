// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { settle } from './hookHarness'

const no = () => undefined
const cut = (key: string, frames: number) => ({
  key, file: `/fake/.conduit-studio/cuts/cut-${key}.mp4`, items: [{ id: 'shot', hash: 'one', version: 1, in: 0, out: frames, xfadeIn: 0 }],
  starts: [0], frames, missing: [], at: 0
})

it('Save video sends the visible held Cut key, before a newer Working Cut is loaded', async () => {
  const path = '../src/renderer/src/studio/Cut'
  const { Cut } = await import(/* @vite-ignore */ path) as { Cut: (props: Record<string, unknown>) => null }
  const calls: Array<Record<string, unknown>> = []
  ;(window as unknown as { studio: unknown }).studio = { act: async (_id: string, a: Record<string, unknown>) => (calls.push(a), { ok: {} }) }
  const div = document.createElement('div')
  document.body.append(div)
  const root = createRoot(div)
  const fixture = { id: 'fixture', files: 'http://127.0.0.1:1/p/fixture/file?k=x', passes: [], scenes: {}, queue: [], plan: { scenes: [{ id: 'shot' }] }, sources: [], board: [], changes: [], notes: [] }
  const draw = (working: ReturnType<typeof cut>) => act(() => root.render(createElement(Cut, {
    v: { ...fixture, cuts: { working } }, detail: false, onDetail: no, focus: null, onStage: no
  })))
  const button = (name: string) => [...div.querySelectorAll('button')].find(b => b.textContent?.trim() === name) as HTMLButtonElement
  const errors = vi.spyOn(console, 'error')
  try {
    draw(cut('shown', 24))
    await settle()
    const clip = div.querySelector('video')!
    act(() => {
      clip.currentTime = 0.4
      clip.dispatchEvent(new Event('timeupdate'))
    })
    draw(cut('hidden', 48))
    await settle()
    expect(div.textContent).toContain('Load')
    act(() => button('Save video').click())
    act(() => button('Export full quality…').click())
    await settle()
    expect(calls.find(x => x.op === 'export-cut')).toEqual({ op: 'export-cut', cut: 'working', key: 'shown' })
    expect(errors.mock.calls.map(args => args.join(' ')).filter(message => /NaN/.test(message) && /width/.test(message))).toEqual([])
  } finally {
    errors.mockRestore()
    act(() => root.unmount())
    div.remove()
  }
})

it('unloads the previous video when the selected Cut is empty', async () => {
  const path = '../src/renderer/src/studio/Cut'
  const { Cut } = await import(/* @vite-ignore */ path) as { Cut: (props: Record<string, unknown>) => null }
  ;(window as unknown as { studio: unknown }).studio = { act: async () => ({ ok: {} }) }
  const div = document.createElement('div')
  document.body.append(div)
  const root = createRoot(div)
  const fixture = {
    id: 'fixture', files: 'http://127.0.0.1:1/p/fixture/file?k=x', passes: [], scenes: {}, queue: [],
    plan: { scenes: [{ id: 'shot' }] }, sources: [], board: [], changes: [], notes: [],
    cuts: {
      working: cut('working', 96),
      approved: { items: [], missing: [], at: 0 }
    }
  }
  try {
    act(() => root.render(createElement(Cut, { v: fixture, detail: false, onDetail: no, focus: null, onStage: no })))
    const player = div.querySelector('video')!
    expect(player.src).toContain('cut-working.mp4')
    await act(async () => {
      await player.play()
      player.currentTime = 1.25
      player.dispatchEvent(new Event('timeupdate'))
    })
    expect(player.paused).toBe(false)
    const tab = (label: string) => [...div.querySelectorAll<HTMLButtonElement>('button[role=tab]')].find(b => b.textContent?.startsWith(label))!
    act(() => tab('Approved').click())
    expect(div.textContent).toContain('Nothing approved yet')
    expect(player.getAttribute('src')).toBeNull()
    expect(player.paused).toBe(true)
    const seek = div.querySelector<HTMLButtonElement>('button[aria-label="Next frame"]')!
    expect(seek.disabled).toBe(true)
    act(() => {
      // Old media can still have an event queued when the cut selector changes.
      player.dispatchEvent(new Event('timeupdate'))
      player.dispatchEvent(new Event('seeked'))
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }))
    })
    expect(div.querySelector('.timecode')?.getAttribute('title')).toBe('0.000 s · frame 0')
    expect(player.paused).toBe(true)
    act(() => tab('Working').click())
    expect(player.src).toContain('cut-working.mp4')
    expect(seek.disabled).toBe(false)
  } finally {
    act(() => root.unmount())
    div.remove()
  }
})

it('unloads a previous comparison when its selected Cut becomes empty', async () => {
  const path = '../src/renderer/src/studio/Cut'
  const { Cut } = await import(/* @vite-ignore */ path) as { Cut: (props: Record<string, unknown>) => null }
  ;(window as unknown as { studio: unknown }).studio = { act: async () => ({ ok: {} }) }
  const div = document.createElement('div')
  document.body.append(div)
  const root = createRoot(div)
  const working = cut('working', 96)
  const approved = cut('approved', 96)
  const fixture = {
    id: 'fixture', files: 'http://127.0.0.1:1/p/fixture/file?k=x', passes: [], scenes: {}, queue: [],
    plan: { scenes: [{ id: 'shot' }] }, sources: [], board: [], changes: [], notes: []
  }
  const draw = (compare: unknown) => act(() => root.render(createElement(Cut, {
    v: { ...fixture, cuts: { working, approved: compare } }, detail: false, onDetail: no, focus: null, onStage: no
  })))
  try {
    draw(approved)
    const select = div.querySelector<HTMLSelectElement>('select[aria-label="Compare with"]')!
    act(() => {
      select.value = 'approved'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    const [primary, comparison] = div.querySelectorAll('video')
    expect(comparison.src).toContain('cut-approved.mp4')
    await act(async () => { await primary.play(); await comparison.play() })
    expect(comparison.paused).toBe(false)
    draw({ items: [], missing: [], at: 0 })
    expect(comparison.getAttribute('src')).toBeNull()
    expect(comparison.paused).toBe(true)
    expect(primary.src).toContain('cut-working.mp4')
    expect(primary.paused).toBe(false)
    draw(approved)
    expect(comparison.src).toContain('cut-approved.mp4')
  } finally {
    act(() => root.unmount())
    div.remove()
  }
})

type Receipt = {
  cut: 'working' | 'approved'
  attempt: number
  progress: number
  done?: boolean
  file?: string
}
async function drawExportReceipts(
  test: (ui: {
    draw: (exporting?: Receipt) => Promise<void>
    select: (label: string) => Promise<void>
    menu: (label: string) => Promise<void>
    status: () => string
    calls: Record<string, unknown>[]
  }) => Promise<void>
) {
  const path = '../src/renderer/src/studio/Cut'
  const { Cut } = await import(/* @vite-ignore */ path) as { Cut: (props: Record<string, unknown>) => null }
  const div = document.createElement('div')
  document.body.append(div)
  const root = createRoot(div)
  const calls: Record<string, unknown>[] = []
  ;(window as unknown as { studio: unknown }).studio = {
    act: async (_id: string, a: Record<string, unknown>) => {
      calls.push(a)
      return { ok: a.op === 'save-cut' ? { saved: '/fake/working-preview.mp4' } : {} }
    }
  }
  const fixture = {
    id: 'fixture', files: 'http://127.0.0.1:1/p/fixture/file?k=x', passes: [], scenes: {}, queue: [],
    plan: { scenes: [{ id: 'shot' }] }, sources: [], board: [], changes: [], notes: [],
    cuts: {
      working: { ...cut('working-key', 96), file: '/fake/.conduit-studio/cuts/working.mp4' },
      approved: { ...cut('approved-key', 48), file: '/fake/.conduit-studio/cuts/approved.mp4' }
    }
  }
  const draw = (exporting?: Receipt) => act(async () => {
    root.render(createElement(Cut, { v: { ...fixture, exporting }, detail: false, onDetail: no, focus: null, onStage: no }))
  })
  const select = (label: string) => act(async () => {
    [...div.querySelectorAll<HTMLButtonElement>('button[role=tab]')].find(b => b.textContent?.startsWith(label))!.click()
  })
  const button = (name: string) => [...div.querySelectorAll('button')].find(b => b.textContent?.trim() === name)!
  const menu = async (label: string) => {
    act(() => button('Save video').click())
    await act(async () => button(label).click())
  }
  const status = () => div.querySelector<HTMLElement>('.export-note, .saved-note')?.textContent ?? ''
  try {
    await test({ draw, select, menu, status, calls })
  } finally {
    act(() => root.unmount())
    div.remove()
  }
}

it('labels the completed Working export after switching to Approved', async () => {
  await drawExportReceipts(async ({ draw, menu, select, status, calls }) => {
    await draw()
    await menu('Export full quality…')
    expect(calls.find(c => c.op === 'export-cut')).toMatchObject({ key: 'working-key', cut: 'working' })
    await draw({ cut: 'working', attempt: 1, progress: 0.4 })
    await select('Approved')
    expect(status()).toContain('Exporting the Working Cut')
    await draw({ cut: 'working', attempt: 1, progress: 1, done: true, file: '/fake/working.mp4' })
    expect(status()).toContain('Working Cut · Exported to /fake/working.mp4')
    expect(status()).not.toContain('Approved Cut')
  })
})

it('does not hide a new Approved export behind an earlier Working preview receipt', async () => {
  await drawExportReceipts(async ({ draw, menu, select, status, calls }) => {
    await draw()
    await menu('Save a copy…')
    expect(status()).toContain('Working Cut · Saved /fake/working-preview.mp4')
    await select('Approved')
    await menu('Export full quality…')
    expect(calls.find(c => c.op === 'export-cut')).toMatchObject({ key: 'approved-key', cut: 'approved' })
    await draw({ cut: 'approved', attempt: 1, progress: 0.5 })
    await select('Working')
    expect(status()).toContain('Exporting the Approved Cut')
    await draw({ cut: 'approved', attempt: 1, progress: 1, done: true, file: '/fake/approved.mp4' })
    expect(status()).toContain('Approved Cut · Exported to /fake/approved.mp4')
    expect(status()).not.toContain('working-preview.mp4')
  })
})

it('still shows a fresh preview receipt over an older finished export', async () => {
  await drawExportReceipts(async ({ draw, menu, select, status }) => {
    await draw({ cut: 'approved', attempt: 1, progress: 1, done: true, file: '/fake/older-approved.mp4' })
    await select('Working')
    await menu('Save a copy…')
    expect(status()).toContain('Working Cut · Saved /fake/working-preview.mp4')
    expect(status()).not.toContain('older-approved.mp4')
  })
})
