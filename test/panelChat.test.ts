import { describe, expect, it } from 'vitest'
import { holdPanelChat, panelChatDrawn } from '../src/renderer/src/state/panelChat'

describe('the chats a window’s side panel draws (state/panelChat.ts)', () => {
  it('marks a pane’s chat while the pane is mounted, and forgets it when the pane goes', () => {
    expect(panelChatDrawn('live-1', [])).toBe(false)
    const release = holdPanelChat(['live-1', 'stored-1', undefined])
    // By its session id, by its stored id, or by any stored id the window knows it by.
    expect(panelChatDrawn('live-1', [])).toBe(true)
    expect(panelChatDrawn('live-something-else', ['stored-1'])).toBe(true)
    expect(panelChatDrawn('live-2', ['stored-2'])).toBe(false)
    release()
    expect(panelChatDrawn('live-1', [])).toBe(false)
    expect(panelChatDrawn('live-something-else', ['stored-1'])).toBe(false)
  })

  it('holds a chat through a re-render that releases and claims it again', () => {
    const first = holdPanelChat(['live-3', 'stored-3'])
    first()
    const second = holdPanelChat(['live-3', 'stored-3'])
    expect(panelChatDrawn('live-3', [])).toBe(true)
    second()
    expect(panelChatDrawn('live-3', [])).toBe(false)
  })
})
