import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

const temp = mkdtempSync(join(tmpdir(), 'conduit-view-'))
let handler: ((request: Request) => Promise<Response>) | null = null
vi.mock('electron', () => ({
  app: { getPath: () => temp, on: () => undefined },
  protocol: { handle: (_scheme: string, h: (request: Request) => Promise<Response>) => (handler = h) },
  shell: {}
}))

import { viewHostFile, viewStagedFile, serveViewedFiles, watched, releaseView } from '../src/main/viewFiles'
import { KEPT_VIEWS, rangeTotal, streamsType } from '../src/shared/viewFileRules'

const FILM = Buffer.from('0123456789abcdefghij')

/** A host that answers ranges as Hermes' FileResponse does, counting what it sent. */
function rangedHost(ranges = true) {
  const asked: (string | undefined)[] = []
  let sent = 0
  const download = async (_signal: AbortSignal, range?: string) => {
    asked.push(range)
    const m = range && ranges ? /^bytes=(\d+)-(\d+)$/.exec(range) : null
    if (!m) {
      sent += FILM.length
      return new Response(FILM, { status: 200, headers: { 'content-type': 'video/mp4' } })
    }
    const [a, b] = [Number(m[1]), Math.min(Number(m[2]), FILM.length - 1)]
    sent += b - a + 1
    return new Response(FILM.subarray(a, b + 1), { status: 206, headers: { 'content-type': 'video/mp4', 'content-range': `bytes ${a}-${b}/${FILM.length}` } })
  }
  return { download, asked, sent: () => sent }
}

describe('a video the chat’s file card opens plays as it arrives (Eric 2026-12-16)', () => {
  it('reads a ranged answer’s whole size, and only a ranged one', () => {
    expect(rangeTotal(206, 'bytes 0-1/52428800')).toBe(52428800)
    expect(rangeTotal(200, 'bytes 0-1/10')).toBeNull()
    expect(rangeTotal(206, 'bytes 0-1/*')).toBeNull()
    expect(rangeTotal(206, null)).toBeNull()
    expect(streamsType('video/mp4')).toBe(true)
    expect(streamsType('audio/ogg')).toBe(true)
    expect(streamsType('application/pdf')).toBe(false)
  })

  it('asks the host for each stretch the player wants, never copying the file down', async () => {
    serveViewedFiles()
    const host = rangedHost()
    const url = await viewHostFile('/srv/out/clip.mp4', host.download, async () => null)
    expect(url).toMatch(/^conduit-file:\/\//)
    const answer = await handler!(new Request(url!, { headers: { range: 'bytes=10-14' } }))
    expect(answer.status).toBe(206)
    expect(answer.headers.get('content-range')).toBe('bytes 10-14/20')
    expect(answer.headers.get('content-length')).toBe('5')
    expect(Buffer.from(await answer.arrayBuffer()).toString()).toBe('abcde')
    // the probe's two bytes and the stretch: nothing more came down
    expect(host.asked).toEqual(['bytes=0-1', 'bytes=10-14'])
    const whole = await handler!(new Request(url!))
    expect(whole.status).toBe(200)
    expect(Buffer.from(await whole.arrayBuffer()).toString()).toBe(FILM.toString())
  })

  it('copies the file down as before when the host sends it only whole', async () => {
    serveViewedFiles()
    const host = rangedHost(false)
    const url = await viewHostFile('/srv/out/clip.mp4', host.download, async () => null)
    const answer = await handler!(new Request(url!, { headers: { range: 'bytes=10-14' } }))
    expect(answer.status).toBe(206)
    expect(Buffer.from(await answer.arrayBuffer()).toString()).toBe('abcde')
    // the probe found no ranges, then one whole copy
    expect(host.asked).toEqual(['bytes=0-1', undefined])
  })

  it('copies a PDF down without asking for a range', async () => {
    serveViewedFiles()
    const host = rangedHost()
    await viewHostFile('/srv/out/report.pdf', host.download, async () => null)
    expect(host.asked).toEqual([undefined])
  })
})

describe('the copies kept at once (desktop#2532)', () => {
  const stretch = (url: string) => handler!(new Request(url, { headers: { range: 'bytes=10-14' } })).then(answer => answer.status)
  const openOther = async (count: number) => {
    const opened: string[] = []
    for (let i = 0; i < count; i++) opened.push((await viewStagedFile(`note-${i}.png`, 'image/png', 'AAAA'))!)
    return opened
  }

  it('keeps a streamed video left paused, which has no copy to remove, however many open', async () => {
    serveViewedFiles()
    const url = await viewHostFile('/srv/out/clip.mp4', rangedHost().download, async () => null)
    await openOther(KEPT_VIEWS + 1)
    expect(await stretch(url!)).toBe(206)
  })

  it('keeps a copied video that is still playing while others open', async () => {
    serveViewedFiles()
    const url = await viewHostFile('/srv/out/clip.mp4', rangedHost(false).download, async () => null)
    for (let i = 0; i < KEPT_VIEWS + 1; i++) {
      await openOther(1)
      expect(await stretch(url!)).toBe(206)
    }
  })

  it('removes the one asked for longest ago past the six', async () => {
    serveViewedFiles()
    const [first, second] = await openOther(KEPT_VIEWS)
    expect((await handler!(new Request(first))).status).toBe(200)
    await openOther(1)
    expect((await handler!(new Request(first))).status).toBe(200)
    expect((await handler!(new Request(second))).status).toBe(404)
  })
})

describe('a copy a viewer still shows is kept (desktop#2546)', () => {
  const stretch = (url: string) => handler!(new Request(url, { headers: { range: 'bytes=10-14' } })).then(answer => answer.status)
  const openOther = async (count: number) => {
    for (let i = 0; i < count; i++) await viewStagedFile(`other-${i}.png`, 'image/png', 'AAAA')
  }

  it('keeps an idle copied PDF a viewer has open, however many files open after it', async () => {
    serveViewedFiles()
    await openOther(KEPT_VIEWS)
    // Every PDF is a copy, and a viewer scrolled to a page asks for nothing while the six later opens arrive.
    const url = (await viewHostFile('/srv/out/report.pdf', rangedHost().download, async () => null, undefined, 'pdf-ticket'))!
    await openOther(KEPT_VIEWS + 1)
    expect(await stretch(url)).toBe(206)
    releaseView('pdf-ticket')
  })

  it('keeps a copied video left idle inside its viewer past six later opens', async () => {
    serveViewedFiles()
    await openOther(KEPT_VIEWS)
    // The host answers no ranges, so the clip is copied down, and a paused player asks for nothing.
    const url = (await viewHostFile('/srv/out/clip.mp4', rangedHost(false).download, async () => null, undefined, 'clip-ticket'))!
    await openOther(KEPT_VIEWS + 1)
    expect(await stretch(url)).toBe(206)
    releaseView('clip-ticket')
  })

  it('keeps a staged preview a viewer has open', async () => {
    serveViewedFiles()
    await openOther(KEPT_VIEWS)
    const url = (await viewStagedFile('shot.png', 'image/png', 'AAAA', 'staged-ticket'))!
    await openOther(KEPT_VIEWS + 1)
    expect((await handler!(new Request(url))).status).toBe(200)
    releaseView('staged-ticket')
  })

  it('lets a copy go when its viewer closes: the next opens remove it with the oldest', async () => {
    serveViewedFiles()
    await openOther(KEPT_VIEWS)
    const url = (await viewHostFile('/srv/out/report.pdf', rangedHost().download, async () => null, undefined, 'closing-ticket'))!
    await openOther(KEPT_VIEWS + 1)
    expect(await stretch(url)).toBe(206)
    releaseView('closing-ticket')
    await openOther(KEPT_VIEWS)
    expect(await stretch(url)).toBe(404)
  })

  it('removes a closed viewer’s copy at once when the open viewers held more than the six kept', async () => {
    serveViewedFiles()
    await openOther(KEPT_VIEWS)
    const held: string[] = []
    for (let i = 0; i < KEPT_VIEWS; i++) held.push((await viewStagedFile(`held-${i}.png`, 'image/png', 'AAAA', `held-${i}`))!)
    const seventh = (await viewStagedFile('seventh.png', 'image/png', 'AAAA', 'seventh'))!
    expect((await handler!(new Request(seventh))).status).toBe(200)
    releaseView('seventh')
    expect((await handler!(new Request(seventh))).status).toBe(404)
    expect((await handler!(new Request(held[0]!))).status).toBe(200)
    for (let i = 0; i < KEPT_VIEWS; i++) releaseView(`held-${i}`)
  })

  it('does not pin a staged copy whose viewer let go while its bytes were still being written', async () => {
    serveViewedFiles()
    // The viewer closes (or moves to another file) before the copy is done: no viewer will ever let this ticket go again.
    const pending = viewStagedFile('late.png', 'image/png', 'AAAA', 'late-staged')
    releaseView('late-staged')
    const url = (await pending)!
    await openOther(KEPT_VIEWS)
    expect((await handler!(new Request(url))).status).toBe(404)
  })

  it('does not pin a host copy whose viewer let go while it was still copying down', async () => {
    serveViewedFiles()
    let copied!: () => void
    const copy = new Promise<void>(resolve => (copied = resolve))
    const download = async () => {
      await copy
      return new Response(FILM, { status: 200, headers: { 'content-type': 'application/pdf' } })
    }
    const pending = viewHostFile('/srv/out/late.pdf', download, async () => null, undefined, 'late-host')
    await new Promise(resolve => setTimeout(resolve, 0))
    releaseView('late-host')
    copied()
    const url = (await pending)!
    await openOther(KEPT_VIEWS)
    expect(await stretch(url)).toBe(404)
  })
})

describe('a streamed stretch the host answers oddly', () => {
  it('passes a stretch the host sent whole, and a 416 as a 416', async () => {
    serveViewedFiles()
    let mode: 'probe' | 'whole' | 'gone' = 'probe'
    const download = async (_signal: AbortSignal, range?: string) => {
      if (mode === 'probe') {
        mode = 'whole'
        return new Response(FILM.subarray(0, 2), { status: 206, headers: { 'content-range': `bytes 0-1/${FILM.length}` } })
      }
      if (mode === 'gone') return new Response(null, { status: 416, headers: { 'content-range': 'bytes */12' } })
      expect(range).toBe('bytes=10-14')
      return new Response(FILM, { status: 200, headers: { 'content-length': String(FILM.length) } })
    }
    const url = await viewHostFile('/srv/out/clip.mp4', download, async () => null)
    const whole = await handler!(new Request(url!, { headers: { range: 'bytes=10-14' } }))
    expect(whole.status).toBe(200)
    expect(whole.headers.get('content-range')).toBeNull()
    expect(Buffer.from(await whole.arrayBuffer()).toString()).toBe(FILM.toString())
    mode = 'gone'
    const gone = await handler!(new Request(url!, { headers: { range: 'bytes=10-14' } }))
    expect(gone.status).toBe(416)
    expect(gone.headers.get('content-range')).toBe('bytes */12')
  })

  it('gives the host’s own Content-Range for the stretch it sent', async () => {
    serveViewedFiles()
    let probed = false
    const download = async () => {
      if (!probed) {
        probed = true
        return new Response(FILM.subarray(0, 2), { status: 206, headers: { 'content-range': `bytes 0-1/${FILM.length}` } })
      }
      // no length of its own: the one its Content-Range says
      return new Response(FILM.subarray(10, 13), { status: 206, headers: { 'content-range': `bytes 10-12/${FILM.length}` } })
    }
    const url = await viewHostFile('/srv/out/clip.mp4', download, async () => null)
    const answer = await handler!(new Request(url!, { headers: { range: 'bytes=10-14' } }))
    expect(answer.headers.get('content-range')).toBe('bytes 10-12/20')
    expect(answer.headers.get('content-length')).toBe('3')
  })

  it('ends a stretch with an error when the host goes quiet while the player waits, not as a finished one', async () => {
    const stop = new AbortController()
    let sentOne = false
    const stalled = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (!sentOne) {
          sentOne = true
          controller.enqueue(new Uint8Array([1]))
        }
        // then nothing more ever comes
        return new Promise(() => undefined)
      }
    })
    const reader = watched(stalled, stop, 30).getReader()
    expect((await reader.read()).value).toEqual(new Uint8Array([1]))
    await expect(reader.read()).rejects.toThrow(/stopped sending/)
    expect(stop.signal.aborted).toBe(true)
  })
})
