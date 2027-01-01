/**
 * The wake listener window's preload: only its model's address, its phrases and what
 * it reports. That page allows eval for the speech engine's worker, so it
 * gets nothing else of Conduit's.
 */
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'

// IPC's wake channels, written out: a sandboxed preload can't load a chunk it would share with the main one (test/wakeChannels.test.ts).
const IPC = { wakeModelUrl: 'conduit:wake-model-url', wakePhrases: 'conduit:wake-phrases', wakeReport: 'conduit:wake-report', wakeFinish: 'conduit:wake-finish' }

export type WakeReport = { kind: 'words'; text: string } | { kind: 'heard'; index: number } | { kind: 'listening' } | { kind: 'failed'; error: string }

contextBridge.exposeInMainWorld('wakeHost', {
  modelUrl: (): Promise<string> => ipcRenderer.invoke(IPC.wakeModelUrl),
  onPhrases: (listener: (phrases: string[]) => void) => {
    const handler = (_event: IpcRendererEvent, phrases: string[]) => listener(phrases)
    ipcRenderer.on(IPC.wakePhrases, handler)
    return () => ipcRenderer.removeListener(IPC.wakePhrases, handler)
  },
  onFinish: (listener: () => void) => {
    ipcRenderer.on(IPC.wakeFinish, () => listener())
  },
  report: (report: WakeReport) => ipcRenderer.send(IPC.wakeReport, report)
})
