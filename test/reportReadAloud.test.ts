// @vitest-environment happy-dom
import { act, createElement, type ComponentType } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { settle } from './hookHarness'
import type { FeedStore } from '../src/renderer/src/state/feeds'

// Read Aloud on a scheduled job's card and on an Inbox report (desktop#2599), through the real components and the
// real readAloud state: only Hermes' speech request and the audio element are stood in for.
const said: { path: string; text: string }[] = []
let refuse = false
const REPORT = {
  id: 'r_0123456789abcdef',
  feed: 'f_0123456789ab',
  feed_name: 'Backups',
  at: 1_760_000_000,
  title: 'Backup failed',
  body: 'The **disk** is full.\n\n*Run it again after cleaning up.*\n\n*Filed by Hermes*',
  by: 'hermes',
  links: [{ title: 'The log', url: 'https://example.com/log' }],
  read: true
}
vi.mock('../src/renderer/src/gateway', async original => ({
  ...(await original<object>()),
  dashboardHttp: () => async () => ({ ok: true, report: REPORT }),
  gateway: {
    http: async (_method: string, path: string, body: { text: string }) => {
      said.push({ path, text: body.text })
      if (refuse) throw new Error('no voice set up')
      return { data_url: 'data:audio/mp3;base64,AAAA' }
    }
  }
}))

// A variable path keeps the node typecheck off the components' JSX.
const load = async <T>(path: string) => (await import(/* @vite-ignore */ `../src/renderer/src/${path}`)) as T
const { FeedReportSheet } = await load<{ FeedReportSheet: ComponentType<{ store: FeedStore; reportId: string; onAsk: () => void; onClose: () => void }> }>('components/Feeds')
const { ReportVoice } = await load<{ ReportVoice: { Provider: ComponentType<{ value?: string | null }> } }>('components/ReportReadButton')
const { CronReportCard } = await load<{ CronReportCard: ComponentType<{ rowKey: string; job: string; report: string; acted?: boolean }> }>('components/Transcript')
const { PictureProfile } = await load<{ PictureProfile: { Provider: ComponentType<{ value?: string }> } }>('components/Picture')
const { stopReading } = await load<{ stopReading: () => void }>('state/readAloud')

let unmount = () => {}
beforeEach(() => {
  said.length = 0
  refuse = false
  vi.stubGlobal('Audio', class {
    play = async () => {}
    pause = () => {}
  })
})
afterEach(() => {
  act(() => stopReading())
  unmount()
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

async function draw(element: ReturnType<typeof createElement>) {
  const box = document.body.appendChild(document.createElement('div'))
  const root = createRoot(box)
  act(() => root.render(element))
  await settle()
  unmount = () => act(() => root.unmount())
  const button = (name: string) => box.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)
  const click = async (name: string) => {
    act(() => button(name)!.click())
    await settle()
  }
  return { box, button, click }
}

describe('Read Aloud on reports', () => {
  it("reads an Inbox report's title and text, not its links, in the profile in use's voice, and stops", async () => {
    const page = await draw(
      createElement(ReportVoice.Provider, { value: 'work' }, createElement(FeedReportSheet, { store: { host: null, profile: 'other' }, reportId: REPORT.id, onAsk: () => {}, onClose: () => {} }))
    )
    expect(said).toEqual([])
    await page.click('Read Aloud')
    expect(said).toEqual([{ path: '/api/audio/speak?profile=work', text: 'Backup failed\n\nThe disk is full.\n\nRun it again after cleaning up.' }])
    await page.click('Stop reading aloud')
    expect(page.button('Read Aloud')).not.toBeNull()
    expect(said).toHaveLength(1)
  })

  it("reads a scheduled job's whole report from its folded card, in the chat's voice, without a delivered file's path", async () => {
    const lines = Array.from({ length: 12 }, (_, i) => `Line ${i + 1}.`).join('\n')
    const card = await draw(
      createElement(PictureProfile.Provider, { value: 'atlas' }, createElement(CronReportCard, { rowKey: 'note-1', job: 'Morning news', report: `${lines}\n@file:/cards/map.pdf\n@file:output/results.bin` }))
    )
    await card.click('Read Aloud')
    expect(said[0]!.path).toBe('/api/audio/speak?profile=atlas')
    expect(said[0]!.text).toBe(`Morning news\n\n${lines}`)
    expect(card.button('Stop reading aloud')).not.toBeNull()
  })

  it('offers nothing on a report folded to one line or with no text', async () => {
    const acted = await draw(createElement(CronReportCard, { rowKey: 'a', job: 'News', report: 'Rain.', acted: true }))
    expect(acted.button('Read Aloud')).toBeNull()
    unmount()
    const empty = await draw(createElement(CronReportCard, { rowKey: 'b', job: 'News', report: '' }))
    expect(empty.button('Read Aloud')).toBeNull()
  })

  it('stops an Inbox report when its page closes, which takes the Stop with it', async () => {
    const pause = vi.fn()
    vi.stubGlobal('Audio', class {
      play = async () => {}
      pause = pause
    })
    // In another dashboard's Pulse frame no profile is in use: the report's own reads it.
    const page = await draw(createElement(FeedReportSheet, { store: { host: null, profile: 'other' }, reportId: REPORT.id, onAsk: () => {}, onClose: () => {} }))
    await page.click('Read Aloud')
    expect(said[0]!.path).toBe('/api/audio/speak?profile=other')
    expect(pause).not.toHaveBeenCalled()
    unmount()
    unmount = () => {}
    expect(pause).toHaveBeenCalledOnce()
  })

  it('stops a report folded to one line, which has no Stop', async () => {
    const card = await draw(createElement(CronReportCard, { rowKey: 'a', job: 'News', report: 'Rain.', acted: true }))
    const fold = () => act(() => card.box.querySelector<HTMLButtonElement>('button[aria-expanded]')!.click())
    fold()
    await card.click('Read Aloud')
    expect(card.button('Stop reading aloud')).not.toBeNull()
    fold()
    fold()
    expect(card.button('Stop reading aloud')).toBeNull()
    expect(card.button('Read Aloud')).not.toBeNull()
  })

  it('says why a report could not be read', async () => {
    refuse = true
    const card = await draw(createElement(CronReportCard, { rowKey: 'note-1', job: 'News', report: 'Rain.' }))
    await card.click('Read Aloud')
    expect(card.box.querySelector('.read-problem')!.textContent).toContain('no voice set up')
    expect(card.button('Read Aloud')).not.toBeNull()
  })
})
