import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { deflateSync } from 'node:zlib'
import { describe, expect, it, vi, afterEach } from 'vitest'
import type { BrowserWindow } from 'electron'

const mock = vi.hoisted(() => ({
  shots: '', count: 2, request: undefined as undefined | ((details: {url:string;resourceType:string}, answer: (v:{cancel:boolean})=>void)=>void),
  handler: undefined as undefined | ((r:{url:string})=>Response), address: '', response: undefined as Response | undefined,
  choose: vi.fn(), wait: undefined as undefined | Promise<void>, network: '', read: 0,
  unhandle: vi.fn(), destroyed: vi.fn(), asked: [] as {url:string;cancel:boolean}[]
}))
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  return {
    session: { fromPartition: () => ({
      setPermissionRequestHandler: () => undefined, setPermissionCheckHandler: () => undefined,
      webRequest: { onBeforeRequest: (cb: typeof mock.request) => {mock.request = cb} },
      protocol: {
        handle: (_scheme:string,cb:typeof mock.handler)=>{mock.handler=cb},
        unhandle: mock.unhandle
      }
    }) },
    dialog: { showSaveDialog: mock.choose },
    BrowserWindow: class {
      gone = false
      webContents = Object.assign(new EventEmitter(), {
        setWindowOpenHandler: () => undefined,
        debugger: { attach: () => undefined, sendCommand: async (name:string) => name === 'Page.captureScreenshot' ? {data:mock.shots} : {} },
        loadURL: async (url:string) => {
          mock.address=url
          mock.response=mock.handler!({url})
          mock.read=0
          mock.request?.({url,resourceType:'mainFrame'},v=>mock.asked.push({url,cancel:v.cancel}))
          if(mock.network) mock.request?.({url:mock.network,resourceType:'image'},v=>mock.asked.push({url:mock.network,cancel:v.cancel}))
          if(mock.wait) await mock.wait
        },
        executeJavaScriptInIsolatedWorld: async () => mock.read++===0 ? {kind:'ready',count:mock.count} : {kind:'ready'}
      })
      isDestroyed(){return this.gone}
      destroy(){this.gone=true;mock.destroyed()}
    }
  }
})

import { prepareSlidePdf, previewSlidePdf, saveSlidePdf, cancelSlidePdf, writeSlidePdf } from '../src/main/slidePdf'
function owner(): BrowserWindow {
  return {isDestroyed:()=>false,webContents:new EventEmitter()} as unknown as BrowserWindow
}
const html='<!doctype html><!-- conduit:slides-v1 --><main data-conduit-deck><section data-conduit-slide>One</section></main>'
const ID='12345678-1234-1234-1234-123456789abc'
const source={id:ID,html,theme:null}
function chunk(name:string, data:Buffer) {
  const head=Buffer.alloc(8);head.writeUInt32BE(data.length);head.write(name,4)
  return Buffer.concat([head,data,Buffer.alloc(4)])
}
function screenshot(){
  const w=2560,h=1440, ihdr=Buffer.alloc(13)
  ihdr.writeUInt32BE(w);ihdr.writeUInt32BE(h,4);ihdr[8]=8;ihdr[9]=2
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',ihdr),chunk('IDAT',deflateSync(Buffer.alloc((w*3+1)*h))),chunk('IEND',Buffer.alloc(0))]).toString('base64')
}
mock.shots=screenshot()
let temp: string | undefined
afterEach(async()=>{
  mock.wait=undefined;mock.network='';mock.asked=[];mock.choose.mockReset();mock.count=2
  if(temp){await rm(temp,{recursive:true,force:true});temp=undefined}
})

describe('private visual PDF ownership and no-overwrite save', ()=>{
  it('keeps captured bytes under the requesting owner and does not reread or overwrite',async()=>{
    const a=owner(),b=owner(); temp=await mkdtemp(join(tmpdir(),'slide-pdf-test-'))
    try {
      expect(await prepareSlidePdf(a,source)).toEqual({kind:'ready',count:2})
      expect(mock.response?.headers.get('Content-Security-Policy')).toContain("script-src 'none'")
      expect(mock.response?.headers.get('Content-Security-Policy')).toContain('sandbox')
      expect(await mock.response?.text()).toContain(html)
      expect(mock.asked).toEqual([{url:mock.address+'/preflight',cancel:false},{url:mock.address,cancel:false}])
      expect(previewSlidePdf(a,ID,0)).toBe('data:image/png;base64,'+mock.shots)
      expect(previewSlidePdf(a,ID,1)).toBe('data:image/png;base64,'+mock.shots)
      expect(previewSlidePdf(a,ID,2)).toBeNull()
      expect(previewSlidePdf(b,ID,0)).toBeNull()
      expect(await saveSlidePdf(b,ID)).toBe('expired')
      cancelSlidePdf(b,ID)
      expect(previewSlidePdf(a,ID,0)).not.toBeNull()
      expect(await prepareSlidePdf(b,source)).toEqual({kind:'busy'})

      mock.choose.mockResolvedValueOnce({canceled:true})
      expect(await saveSlidePdf(a,ID)).toBe('cancelled')
      expect(previewSlidePdf(a,ID,0)).not.toBeNull()
      // The picker asked before replacing it.
      const fresh=join(temp,'existing.pdf')
      await writeFile(fresh,'old')
      mock.choose.mockResolvedValueOnce({canceled:false,filePath:fresh})
      expect(await saveSlidePdf(a,ID)).toBe('saved')
      expect((await readFile(fresh)).toString('ascii',0,8)).toBe('%PDF-1.4')
      expect(previewSlidePdf(a,ID,0)).toBeNull()
    }finally{cancelSlidePdf(a,ID)}
  })
  it('saves the file picked however long the picker was open, and says when the capture is gone',async()=>{
    const a=owner(); temp=await mkdtemp(join(tmpdir(),'slide-pdf-test-'))
    const path=join(temp,'late.pdf')
    vi.useFakeTimers({toFake:['setTimeout','clearTimeout']})
    try {
      expect(await prepareSlidePdf(a,source)).toEqual({kind:'ready',count:2})
      mock.choose.mockImplementationOnce(async()=>{vi.advanceTimersByTime(10*60_000);return {canceled:true}})
      expect(await saveSlidePdf(a,ID)).toBe('cancelled')
      expect(previewSlidePdf(a,ID,0)).not.toBeNull()
      mock.choose.mockImplementationOnce(async()=>{vi.advanceTimersByTime(10*60_000);return {canceled:false,filePath:path}})
      expect(await saveSlidePdf(a,ID)).toBe('saved')
      expect((await readFile(path)).toString('ascii',0,8)).toBe('%PDF-1.4')

      expect(await prepareSlidePdf(a,source)).toEqual({kind:'ready',count:2})
      vi.advanceTimersByTime(5*60_000)
      expect(previewSlidePdf(a,ID,0)).toBeNull()
      expect(await saveSlidePdf(a,ID)).toBe('expired')
    }finally{cancelSlidePdf(a,ID);vi.useRealTimers()}
  })
  it('cancels work that has not finished and prevents stale capture after it returns',async()=>{
    const a=owner()
    let resolve!:()=>void
    mock.wait=new Promise(r=>{resolve=r})
    const running=prepareSlidePdf(a,source)
    await Promise.resolve()
    cancelSlidePdf(a,ID)
    expect(await running).toEqual({kind:'cancelled'})
    resolve()
    expect(previewSlidePdf(a,ID,0)).toBeNull()
    mock.wait=undefined
    expect(await prepareSlidePdf(a,source)).toEqual({kind:'ready',count:2})
    cancelSlidePdf(a,ID)
  })
  it.each(['https://example.invalid/secret','file:///etc/hosts','conduit-file://private/fixture'])('denies an external request %s and refuses export',async url=>{
    const a=owner();mock.network=url
    expect(await prepareSlidePdf(a,source)).toEqual({kind:'unsupported'})
    expect(mock.asked.at(-1)).toEqual({url,cancel:true})
    expect(previewSlidePdf(a,ID,0)).toBeNull()
  })
  it('does not publish a staged file after the owner is gone',async()=>{
    temp=await mkdtemp(join(tmpdir(),'slide-pdf-test-'))
    const path=join(temp,'new.pdf')
    expect(await writeSlidePdf(path,Buffer.from('test'),()=>false)).toBe('cancelled')
    await expect(readFile(path)).rejects.toMatchObject({code:'ENOENT'})
  })
})
