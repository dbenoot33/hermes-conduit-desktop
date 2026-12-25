import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * The queue dock's words-coming-back handling is set in the surfaces that draw a chat (the dashboard's chat column
 * and `ChatScreen`: a chat window and the side panel's chat), which mounted Composer tests cannot reach: they call
 * the state directly. This pin keeps every surface handing the words back to the composer draft key it gives its
 * own Composer, so words from a chat the user just left never land in the new chat's composer and never replace a
 * typed draft (issue 2052).
 */
const sources = ['../src/renderer/src/App.tsx', '../src/renderer/src/components/ChatScreen.tsx']

describe('every queue dock surface hands unsent words back by its own composer draft key (issue 2052)', () => {
  for (const rel of sources) {
    const name = rel.split('/').pop()
    it(`${name} gives its Composer and the dock’s three word-returning actions the same captured draft key`, () => {
      const source = readFileSync(join(__dirname, rel), 'utf8')
      // No surface still replaces the composer with prefillRequest words (the replacing arm this issue fixes).
      expect(source).not.toContain('setQuote(prefillRequest(words')
      // Steer, Interrupt and Resend all go through the giveBack helper with the captured key.
      const calls = source.split('\n').filter(line => line.includes('giveBackQueueWords('))
      expect(calls).toHaveLength(3)
      for (const line of calls) expect(line).toContain('giveBackQueueWords(composerDraftKey, ')
      expect(source).toContain('const composerDraft = chatDraft(')
      expect(source).toContain("const composerDraftKey = draftStoreKey(")
      expect(source).toContain('draftKey={composerDraft}')
    })
  }
})
