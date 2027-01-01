import { inflateSync, deflateSync } from 'node:zlib'

const MAGIC = Buffer.from([137,80,78,71,13,10,26,10])
export const MAX_SLIDES = 50
export const MAX_PDF_BYTES = 64 * 1024 * 1024
const MAX_PIXELS = 2560 * 1440

/** Only opaque 8-bit RGB/RGBA PNGs from our own Chromium capture enter this helper.
 * Preserve their compressed pixels as PDF PNG-predictor image streams. */
export function rgbPng(png: Buffer, width: number, height: number): Buffer {
  if (!Buffer.isBuffer(png) || png.length < 33 || png.length > MAX_PDF_BYTES ||
      !png.subarray(0,8).equals(MAGIC)) throw Error('bad PNG')
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
      width * height > MAX_PIXELS) throw Error('bad size')
  let offset = 8, header = false, ended = false, contiguous = true, channels = 3
  const parts: Buffer[] = []
  while (offset < png.length) {
    if (offset + 12 > png.length) throw Error('bad chunk')
    const n = png.readUInt32BE(offset), kind = png.toString('ascii',offset+4,offset+8), at = offset+8
    if (n > png.length - offset - 12) throw Error('bad length')
    if (!header && kind !== 'IHDR') throw Error('no header')
    if (kind === 'IHDR') {
      if (header || n !== 13 || png.readUInt32BE(at) !== width ||
          png.readUInt32BE(at+4) !== height || png[at+8] !== 8 || ![2,6].includes(png[at+9]) ||
          png[at+10] !== 0 || png[at+11] !== 0 || png[at+12] !== 0) throw Error('not opaque RGB PNG')
      channels = png[at+9] === 6 ? 4 : 3
      header = true
    } else if (kind === 'IDAT') {
      if (!contiguous || ended) throw Error('bad IDAT order')
      parts.push(png.subarray(at,at+n))
    } else if (kind === 'IEND') {
      if (n !== 0 || !parts.length || ended || offset + 12 !== png.length) throw Error('bad end')
      ended = true
    } else {
      if (parts.length) contiguous = false
      // tRNS changes opacity; unknown critical chunks (uppercase first byte) cannot be ignored.
      if (kind === 'tRNS' || kind === 'iCCP' || kind === 'acTL' || kind === 'fcTL' || kind === 'fdAT' || /[A-Z]/.test(kind[0])) throw Error('unsupported PNG feature')
    }
    offset += n + 12
  }
  if (!ended) throw Error('missing end')
  const idat = Buffer.concat(parts)
  const row = 1 + width * channels, expected = height * row
  const decoded = inflateSync(idat,{maxOutputLength:expected})
  if (decoded.length !== expected) throw Error('bad raster length')
  for(let o=0;o<decoded.length;o+=row) if(decoded[o] > 4) throw Error('bad predictor')
  return channels === 3 ? idat : opaqueRgb(decoded, width, height)
}
// An offscreen Chromium screenshot can be opaque RGBA. Strip only a fully opaque alpha channel;
// otherwise refuse instead of compositing over a different background or losing intended opacity.
function opaqueRgb(filtered: Buffer, width: number, height: number): Buffer {
  const stride = width * 4
  const rgb = Buffer.alloc((width * 3 + 1) * height)
  let previous = Buffer.alloc(stride), current = Buffer.alloc(stride)
  const paeth = (a: number, b: number, c: number) => {
    const p = a + b - c
    const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c)
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c
  }
  for (let y = 0; y < height; y++) {
    const start = y * (stride + 1)
    const filter = filtered[start]
    for (let x = 0; x < stride; x++) {
      const a = x >= 4 ? current[x - 4] : 0
      const b = previous[x]
      const c = x >= 4 ? previous[x - 4] : 0
      const predictor = filter === 0 ? 0 : filter === 1 ? a : filter === 2 ? b : filter === 3 ? (a + b) >> 1 : paeth(a, b, c)
      current[x] = filtered[start + 1 + x] + predictor
    }
    const offset = y * (width * 3 + 1) + 1
    for (let pixel = 0; pixel < width; pixel++) {
      const at = pixel * 4
      if (current[at + 3] !== 255) throw Error('nonopaque PNG')
      rgb[offset + pixel * 3] = current[at]
      rgb[offset + pixel * 3 + 1] = current[at + 1]
      rgb[offset + pixel * 3 + 2] = current[at + 2]
    }
    ;[previous, current] = [current, previous]
  }
  return deflateSync(rgb)
}

export function slidePdf(pngs: readonly Buffer[], width = 2560, height = 1440): Buffer {
  if (!Array.isArray(pngs) || !pngs.length || pngs.length>MAX_SLIDES) throw Error('bad slide count')
  // Canonical portrait-free 16:9 PDF page. Raster at 192dpi for 2× 1280x720 capture.
  if (width * 9 !== height * 16) throw Error('wrong aspect')
  let total=0
  for(const png of pngs) {
    if (!Buffer.isBuffer(png)) throw Error('bad PNG')
    total += png.length
    if(total > MAX_PDF_BYTES) throw Error('PDF too large')
  }
  const text = (s: string) => Buffer.from(s,'ascii')
  const pieces: Buffer[] = [], offsets = [0]
  let length=0
  function put(...parts: (string | Buffer)[]) { for(const part of parts) { const bytes=typeof part==='string'?text(part):part; length+=bytes.length; if(length>MAX_PDF_BYTES) throw Error('PDF too large'); pieces.push(bytes) } }
  function object(n: number, ...body: (string | Buffer)[]) { if(n!==offsets.length) throw Error('bad object order'); offsets.push(length); put(n+' 0 obj\n',...body,'\nendobj\n') }
  put('%PDF-1.4\n',Buffer.from([37,0xe2,0xe3,0xcf,0xd3,10]))
  object(1,'<< /Type /Catalog /Pages 2 0 R >>')
  object(2,'<< /Type /Pages /Count '+pngs.length+' /Kids ['+pngs.map((_,i)=>(3+3*i)+' 0 R').join(' ')+'] >>')
  for(let i=0;i<pngs.length;i++) {
    const id=3+3*i, compressed=rgbPng(pngs[i],width,height)
    object(id,'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 960 540] /Resources << /XObject << /Slide '+(id+1)+' 0 R >> >> /Contents '+(id+2)+' 0 R >>')
    object(id+1,'<< /Type /XObject /Subtype /Image /Width '+width+' /Height '+height+' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /DecodeParms << /Predictor 15 /Colors 3 /BitsPerComponent 8 /Columns '+width+' >> /Length '+compressed.length+' >>\nstream\n',compressed,'\nendstream')
    const draw=text('q\n960 0 0 540 0 0 cm\n/Slide Do\nQ\n')
    object(id+2,'<< /Length '+draw.length+' >>\nstream\n',draw,'\nendstream')
  }
  const xref=length
  put('xref\n0 '+offsets.length+'\n0000000000 65535 f \n',offsets.slice(1).map(o=>String(o).padStart(10,'0')+' 00000 n \n').join(''),'trailer\n<< /Size '+offsets.length+' /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF\n')
  return Buffer.concat(pieces,length)
}
