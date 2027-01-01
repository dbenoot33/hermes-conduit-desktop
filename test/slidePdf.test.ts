// @vitest-environment happy-dom
import { describe, expect, it, beforeEach } from 'vitest'
import { deflateSync } from 'node:zlib'
import { rgbPng, slidePdf } from '../src/main/slidePdfRaster'
import { inspectSlideDeck, showSlide } from '../src/main/slidePdfDocument'
import { slidePdfSource } from '../src/shared/slidePdf'

const ID = '12345678-1234-1234-1234-123456789abc'
const marker = '<!doctype html><!-- conduit:slides-v1 -->'
const deck = '<main data-conduit-deck><section data-conduit-slide>One</section><section data-conduit-slide>Two</section></main>'
const goodMagic = () => Buffer.from([137,80,78,71,13,10,26,10])
function chunk(name: string, bytes: Buffer) {
  const prefix = Buffer.alloc(8)
  prefix.writeUInt32BE(bytes.length)
  prefix.write(name, 4)
  return Buffer.concat([prefix, bytes, Buffer.alloc(4)]) // the trusted raster helper doesn't verify PNG CRC
}
function png(width: number, height: number, color = 2, filter = 0, extra = Buffer.alloc(0)) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = color
  const channels = color === 6 ? 4 : 3
  const bytes = Buffer.alloc(height * (width * channels + 1))
  for (let y = 0; y < height; y++) {
    const start = y * (width * channels + 1)
    bytes[start] = filter
    bytes.fill(180, start + 1, start + 1 + width * channels)
  }
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), chunk('IHDR', header), extra, chunk('IDAT', deflateSync(bytes)), chunk('IEND', Buffer.alloc(0))])
}

describe('visual PDF raster assembler', () => {
  it('keeps ordered images and one 16:9 PDF page each', () => {
    const first = png(16, 9), second = png(16, 9, 2, 1)
    const pdf = slidePdf([first, second], 16, 9)
    const text = pdf.toString('latin1')
    expect(text).toMatch(/\/Type \/Pages \/Count 2 \/Kids \[3 0 R 6 0 R\]/)
    expect(text.match(/\/MediaBox \[0 0 960 540\]/g)).toHaveLength(2)
    expect(text.match(/\/Subtype \/Image/g)).toHaveLength(2)
    expect(pdf.indexOf(rgbPng(first, 16, 9))).toBeLessThan(pdf.indexOf(rgbPng(second, 16, 9)))
    const offset = Number(/startxref\n(\d+)/.exec(text)?.[1])
    expect(text.slice(offset, offset + 4)).toBe('xref')
    const rgbaHeader = Buffer.alloc(13); rgbaHeader.writeUInt32BE(16); rgbaHeader.writeUInt32BE(9,4); rgbaHeader[8]=8; rgbaHeader[9]=6
    const rgba = Buffer.alloc(9*(16*4+1),255); for(let i=0;i<9;i++) rgba[i*(16*4+1)]=0
    const opaque = Buffer.concat([goodMagic(), chunk('IHDR',rgbaHeader), chunk('IDAT',deflateSync(rgba)), chunk('IEND',Buffer.alloc(0))])
    expect(slidePdf([opaque],16,9).toString('latin1')).toContain('/Subtype /Image')
  })
  it('refuses malformed, unsupported or over-limit captures', () => {
    const good = png(16, 9)
    expect(() => slidePdf([], 16, 9)).toThrow()
    expect(() => slidePdf(Array(51).fill(good), 16, 9)).toThrow()
    expect(() => slidePdf([good], 16, 10)).toThrow()
    expect(() => slidePdf([good], 32, 18)).toThrow()
    expect(() => slidePdf([png(16,9,6)], 16, 9)).toThrow()
    expect(() => slidePdf([png(16,9,2,5)], 16, 9)).toThrow()
    expect(() => slidePdf([png(16,9,2,0,chunk('tRNS',Buffer.alloc(6)))], 16, 9)).toThrow()
    expect(() => slidePdf([png(16,9,2,0,chunk('iCCP',Buffer.alloc(8)))], 16, 9)).toThrow()
    expect(() => slidePdf([good.subarray(0,-1)], 16, 9)).toThrow()
    expect(() => slidePdf([Buffer.concat([good, Buffer.from('tail')])], 16, 9)).toThrow()
  })
})
describe('static source and fixed capture code', () => {
  it('preflights the frozen snapshot without inserting it into the live document', () => {
    document.body.innerHTML = '<h1>Unchanged frame</h1>'
    const before = document.body.innerHTML
    const pre = (html: string) => Function('return ' + inspectSlideDeck(50, html))()
    expect(pre(marker+deck)).toEqual({kind:'ready',count:2})
    expect(pre(marker+'<head><link rel="preconnect" href="https://example.invalid"></head>'+deck)).toEqual({kind:'unsupported'})
    expect(pre(marker+deck.replace('One','<script>document.body.remove()</script>'))).toEqual({kind:'unsupported'})
    expect(document.body.innerHTML).toBe(before)
  })
  it('restores authored display and hides only sibling slides in the fixed capture code', async () => {
    document.body.innerHTML = deck
    const slides=[...document.querySelectorAll<HTMLElement>('section')]
    slides[0].style.display='grid'; slides[1].style.display='flex'
    Object.defineProperties(document.documentElement,{scrollHeight:{configurable:true,value:720},scrollWidth:{configurable:true,value:1280}})
    Object.defineProperties(document.body,{scrollHeight:{configurable:true,value:720},scrollWidth:{configurable:true,value:1280}})
    Object.defineProperty(window,'innerWidth',{configurable:true,value:1280})
    Object.defineProperty(window,'innerHeight',{configurable:true,value:720})
    Object.defineProperty(document,'images',{configurable:true,value:[]})
    Object.defineProperty(document,'fonts',{configurable:true,value:Object.assign([],{ready:Promise.resolve()})})
    Object.defineProperty(document,'getAnimations',{configurable:true,value:()=>[]})
    for (const slide of slides) {
      slide.getBoundingClientRect=()=>new DOMRect(0,0,1280,720)
      slide.getClientRects=()=> (slide.hidden ? [] : [new DOMRect(0,0,1280,720)]) as unknown as DOMRectList
    }
    expect(await Function('return ' + showSlide(0))()).toEqual({kind:'ready'})
    expect(slides.map(slide=>[slide.hidden,slide.style.display])).toEqual([[false,'grid'],[true,'none']])
    expect(await Function('return ' + showSlide(1))()).toEqual({kind:'ready'})
    expect(slides.map(slide=>[slide.hidden,slide.style.display])).toEqual([[true,'none'],[false,'flex']])
    expect(await Function('return ' + showSlide(0))()).toEqual({kind:'ready'})
    expect(slides.map(slide=>[slide.hidden,slide.style.display])).toEqual([[false,'grid'],[true,'none']])
  })
  beforeEach(() => { document.head.innerHTML = ''; document.body.innerHTML = deck })
  const read = () => Function('return ' + inspectSlideDeck(50))()
  it('only accepts a bounded marked source and validates theme syntax', () => {
    expect(slidePdfSource({id:ID,html:marker+deck,theme:null})).not.toBeNull()
    expect(slidePdfSource({id:ID,html:deck,theme:null})).toBeNull()
    expect(slidePdfSource({id:'../../',html:marker+deck,theme:null})).toBeNull()
    expect(slidePdfSource({id:ID,html:marker+deck,theme:{light:true,foreground:'</style><script>',mutedForeground:'#fff',accent:'#fff',border:'#fff',card:'#fff',background:'#fff'}})?.theme?.foreground).toBe('')
  })
  it('keeps just direct marked slide children, and permits inline images', () => {
    document.querySelector('main')!.insertAdjacentHTML('beforeend','<div><section data-conduit-slide>Nested</section></div>')
    document.querySelector('section')!.insertAdjacentHTML('beforeend','<img src="data:image/png;base64,aaaa">')
    expect(read()).toEqual({ kind: 'ready', count: 2 })
  })
  it.each([
    '<script>bad()</script>',
    '<iframe src="https://example.invalid"></iframe>',
    '<img src="https://example.invalid/a.png">',
    '<div style="background-image:url(https://example.invalid/p.png)"></div>',
    '<img srcset="https://example.invalid/p.png 1x">',
    '<p onclick="bad()">Text</p>',
    '<canvas></canvas>',
    '<svg><image href="https://example.invalid/x.svg"/></svg>',
    '<meta http-equiv="refresh" content="0; url=https://example.invalid">',
    '<link rel="preconnect" href="https://example.invalid">'
  ])('refuses unsupported active/external markup %s', html => {
    document.querySelector('section')!.insertAdjacentHTML('beforeend',html)
    expect(read()).toEqual({ kind: 'unsupported' })
  })
  it('checks inside an embedded SVG image rather than silently dropping external content', () => {
    const img=document.createElement('img')
    document.querySelector('section')!.append(img)
    img.setAttribute('src','data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>'))
    expect(read()).toEqual({kind:'ready',count:2})
    img.setAttribute('src','data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"><image href="https://example.invalid/a.png"/></svg>'))
    expect(read()).toEqual({kind:'unsupported'})
  })
  it('refuses too many slides, missing deck and multiple decks', () => {
    document.body.innerHTML = '<main data-conduit-deck>' + '<section data-conduit-slide>x</section>'.repeat(51) + '</main>'
    expect(read()).toEqual({ kind: 'too-large' })
    document.body.innerHTML = '<main></main>'
    expect(read()).toEqual({ kind: 'unsupported' })
    document.body.innerHTML = deck + deck
    expect(read()).toEqual({ kind: 'unsupported' })
  })
})
