import type { IpcMainInvokeEvent } from 'electron'
import type { GuestRevokedNotice } from '../shared/guestTypes'
import { IPC } from '../shared/ipc'
import { isGuestUrl } from '../shared/linkUrls'

/** A wake-up can arrive before the main page subscribes. Keep the actual links until it asks. */
export class LinkInbox {
  private readonly invites: string[] = []
  private readonly links: string[] = []

  enqueue(url: string): string {
    if (isGuestUrl(url)) {
      this.invites.push(url)
      return IPC.guestInvite
    }
    this.links.push(url)
    return IPC.linkUrl
  }

  register(
    ipc: { handle(channel: string, listener: (event: IpcMainInvokeEvent) => unknown): void },
    fromMain: (event: IpcMainInvokeEvent) => boolean,
    takeRevoked: () => GuestRevokedNotice[]
  ): void {
    ipc.handle(IPC.guestTakeInvite, event => fromMain(event) ? this.invites.splice(0) : [])
    ipc.handle(IPC.takeLinkUrl, event => fromMain(event) ? this.links.splice(0) : [])
    ipc.handle(IPC.guestTakeRevoked, event => fromMain(event) ? takeRevoked() : [])
  }
}
