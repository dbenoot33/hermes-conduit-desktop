import { replacesPage } from './liveOwners'

/** A page as this needs it: a window's webContents, or a stand-in in a test. */
export interface CallingPage {
  readonly id: number
  on(event: 'did-start-navigation', listener: (navigation: { isMainFrame: boolean; isSameDocument: boolean }) => void): unknown
  once(event: 'destroyed', listener: () => void): unknown
}

/** The pages with a guest call, whose microphone Voice Control leaves alone. A page that reloads or closes has none left. */
export class PagesInCall {
  private readonly calling = new Set<number>()
  private readonly watched = new Set<number>()

  /** `started` runs as a call begins, so what was listening lets the microphone go. */
  constructor(private readonly started: () => void) {}

  note(page: CallingPage, calling: boolean): void {
    if (!calling) return void this.calling.delete(page.id)
    if (!this.watched.has(page.id)) {
      this.watched.add(page.id)
      page.on('did-start-navigation', navigation => {
        if (replacesPage(navigation)) this.calling.delete(page.id)
      })
      page.once('destroyed', () => {
        this.calling.delete(page.id)
        this.watched.delete(page.id)
      })
    }
    if (this.calling.has(page.id)) return
    this.calling.add(page.id)
    this.started()
  }

  get any(): boolean {
    return this.calling.size > 0
  }
}
