// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { FunctionComponent } from 'react'
import { describe, expect, it, vi, afterEach } from 'vitest'
import { settle } from './hookHarness'
import type { PageStore } from '../src/renderer/src/state/livePages'
const DECK = '<!doctype html><!-- conduit:slides-v1 --><main data-conduit-deck><section data-conduit-slide>One</section><section data-conduit-slide>Two</section></main>'
afterEach(() => { document.body.innerHTML = '' })

type Full = FunctionComponent<{ store: PageStore; id: string; title: string; onClose: () => void }>
async function opened(html = DECK) {
  const reads: string[] = []
  const api = {
    httpOutcome: async (_method: string, path: string) => {
      reads.push(path)
      return {ok:true,result: path.split('?')[0].endsWith('/html') ? html : {ok:true,page:{id:'deck',title:'Deck',current:1,versions:[{n:1}]}}}
    },
    pageUrl: async () => 'about:blank#deck',
    pageServed: async () => true,
    prepareSlidePdf: vi.fn(async (_source: unknown) => ({kind:'ready',count:2})),
    previewSlidePdf: vi.fn(async (_id: string, at: number) => 'data:image/png;base64,' + at),
    saveSlidePdf: vi.fn(async (_id: string) => 'saved'),
    cancelSlidePdf: vi.fn(async (_id: string) => undefined)
  }
  ;(window as unknown as { conduit: unknown }).conduit = api
  const path = '../src/renderer/src/components/LivePages.tsx'
  const { LivePageFull } = (await import(/* @vite-ignore */ path)) as { LivePageFull: Full }
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  const closed = vi.fn()
  await act(async () => root.render(createElement(LivePageFull,{store:{host:null,profile:'default'},id:'deck',title:'Deck',onClose:closed})))
  await settle()
  const button = (name: string) => [...document.querySelectorAll('button')].find(b => b.textContent === name || b.getAttribute('aria-label') === name)
  const press = (name: string) => act(async () => void button(name)!.click())
  return {api,reads,root,closed,button,press}
}
describe('slide PDF through LivePageFull', () => {
  it('offers a PDF only for marked slides', async () => {
    const page = await opened('<p>ordinary page</p>')
    expect(page.button('Export PDF…')).toBeUndefined()
    await act(async()=>page.root.unmount())
  })
  it('captures exact loaded HTML once and previews the held pages while keeping reader mounted', async () => {
    const page = await opened()
    const frame = document.querySelector('iframe')
    const initialReads = page.reads.length
    await page.press('Export PDF…')
    await settle()
    expect(page.api.prepareSlidePdf).toHaveBeenCalledWith(expect.objectContaining({html:DECK}))
    const first = page.api.prepareSlidePdf.mock.calls[0][0] as {id:string}
    expect(page.api.previewSlidePdf).toHaveBeenCalledWith(first.id,0)
    expect(document.querySelector('.slide-pdf-image img')?.getAttribute('src')).toBe('data:image/png;base64,0')
    expect(document.querySelector('iframe')).toBe(frame)
    await page.press('Next slide')
    await settle()
    expect(page.api.previewSlidePdf).toHaveBeenCalledWith(first.id,1)
    expect(document.querySelector('.slide-pdf-image img')?.getAttribute('src')).toBe('data:image/png;base64,1')
    expect(page.reads.length).toBe(initialReads)
    await page.press('Save a copy…')
    await settle()
    expect(page.api.saveSlidePdf).toHaveBeenCalledOnce()
    expect(page.api.saveSlidePdf).toHaveBeenCalledWith(first.id)
    expect(page.closed).not.toHaveBeenCalled()
    expect(document.querySelector('iframe')).toBe(frame)
    await act(async()=>page.root.unmount())
  })
  it('cancels unfinished preparation on unmount and does not save a late result', async () => {
    const page = await opened()
    let resolve!: (value: {kind:'ready';count:number})=>void
    page.api.prepareSlidePdf.mockImplementationOnce(()=>new Promise(r=>{resolve=r}))
    await page.press('Export PDF…')
    const source = page.api.prepareSlidePdf.mock.calls[0][0] as {id:string}
    await act(async()=>page.root.unmount())
    resolve({kind:'ready',count:2})
    await settle()
    expect(page.api.cancelSlidePdf).toHaveBeenCalledWith(source.id)
    expect(page.api.previewSlidePdf).not.toHaveBeenCalled()
    expect(page.api.saveSlidePdf).not.toHaveBeenCalled()
  })
  it('says a gone preview is gone, without its slide', async () => {
    const page = await opened()
    page.api.saveSlidePdf.mockResolvedValueOnce('expired')
    await page.press('Export PDF…')
    await settle()
    await page.press('Save a copy…')
    await settle()
    expect(document.querySelector('.slide-pdf-preview [role=alert]')?.textContent).toBe('This preview is gone. Close it and export the PDF again.')
    expect(document.querySelector('.slide-pdf-image img')).toBeNull()
    await act(async()=>page.root.unmount())
  })
  it('says another export is running', async () => {
    const page = await opened()
    page.api.prepareSlidePdf.mockResolvedValueOnce({kind:'busy'} as never)
    await page.press('Export PDF…')
    await settle()
    expect(document.querySelector('.slide-pdf-preview [role=alert]')?.textContent).toBe('Another PDF is being exported. Try again when it finishes.')
    await act(async()=>page.root.unmount())
  })
})
