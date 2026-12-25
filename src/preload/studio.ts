/**
 * The Studio window's preload: its productions and what it asks of them,
 * nothing else of Conduit's. The Stage shows an agent's scene page in a
 * frame of this window, so the window gets no more than Studio needs.
 */
import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron'

// Studio's channels, written out: a sandboxed preload can't load a chunk it would share (src/main/studio/index.ts, test/studioServer.test.ts).
const IPC = {
  list: 'conduit:studio-list',
  poster: 'conduit:studio-poster',
  openFolder: 'conduit:studio-open-folder',
  open: 'conduit:studio-open',
  forget: 'conduit:studio-forget',
  view: 'conduit:studio-view',
  act: 'conduit:studio-act',
  mcpConfig: 'conduit:studio-mcp-config',
  language: 'conduit:studio-language',
  changed: 'conduit:studio-changed',
  settings: 'conduit:studio-settings',
  show: 'conduit:studio-show'
}
/** The shared browser's channel for where a chat in a frame sits (src/shared/ipc.ts browserFrameAt): a film chat's browser lays its page beside it. */
const BROWSER_FRAME_AT = 'conduit:browser-frame-at'

contextBridge.exposeInMainWorld('studio', {
  list: () => ipcRenderer.invoke(IPC.list),
  poster: (id: string) => ipcRenderer.invoke(IPC.poster, id),
  openFolder: () => ipcRenderer.invoke(IPC.openFolder),
  open: (id: string) => ipcRenderer.invoke(IPC.open, id),
  forget: (id: string) => ipcRenderer.invoke(IPC.forget, id),
  view: (id: string) => ipcRenderer.invoke(IPC.view, id),
  act: (id: string, a: unknown) => ipcRenderer.invoke(IPC.act, id, a),
  // where a file dropped on the window is on disk ('' for one that isn't a file there)
  pathOf: (f: File) => webUtils.getPathForFile(f),
  mcpConfig: () => ipcRenderer.invoke(IPC.mcpConfig),
  language: () => ipcRenderer.invoke(IPC.language),
  openSettings: () => ipcRenderer.send(IPC.settings),
  frameAt: (frameId: number, at: unknown) => ipcRenderer.send(BROWSER_FRAME_AT, frameId, at),
  onChanged: (listener: (id: string) => void) => {
    const handler = (_e: IpcRendererEvent, id: string) => listener(id)
    ipcRenderer.on(IPC.changed, handler)
    return () => ipcRenderer.removeListener(IPC.changed, handler)
  },
  onShow: (listener: (id: string) => void) => {
    const handler = (_e: IpcRendererEvent, id: string) => listener(id)
    ipcRenderer.on(IPC.show, handler)
    return () => ipcRenderer.removeListener(IPC.show, handler)
  }
})
