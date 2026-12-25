import { randomUUID } from 'node:crypto'
import type { IpcMain, IpcMainEvent, IpcMainInvokeEvent } from 'electron'
import { IPC } from '../shared/ipc'

/** Ask the originating frame for its current body after auth, on each
 * dispatch attempt. A queued IPC invocation holds no private voice data.
 * An absent renderer never authorizes a send. The HTTP deadline covers this
 * round trip too; a stale reply cannot answer another attempt. */
export function voiceBodyAtSend(
  ipc: IpcMain,
  request: IpcMainInvokeEvent,
  ticket: string,
  current: () => boolean
): (signal: AbortSignal) => Promise<unknown> {
  const sender = request.sender
  const frame = request.senderFrame
  return signal => new Promise((resolve, reject) => {
    const attempt = randomUUID()
    const cleanup = () => {
      ipc.removeListener(IPC.voiceHttpBody, receive)
      sender.removeListener('destroyed', cancel)
      signal.removeEventListener('abort', cancel)
    }
    const cancel = () => {
      cleanup()
      reject(new Error('Voice request no longer available.'))
    }
    const receive = (event: IpcMainEvent, id: unknown, body: unknown) => {
      if (id !== attempt || event.sender !== sender || event.senderFrame !== frame) return
      if (!body || typeof body !== 'object' || !current()) return cancel()
      cleanup()
      resolve(body)
    }
    if (!frame || sender.isDestroyed() || signal.aborted || !current()) return cancel()
    ipc.on(IPC.voiceHttpBody, receive)
    sender.once('destroyed', cancel)
    signal.addEventListener('abort', cancel, { once: true })
    try {
      frame.send(IPC.voiceHttpBody, { ticket, attempt })
    } catch {
      cancel()
    }
  })
}
