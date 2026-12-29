import { describe, expect, it } from 'vitest'
import { queuedWords, resendWords } from '../src/renderer/src/state/chatQueue'
import { adding } from '../src/renderer/src/state/askFirst'
import { cleanTitle, cleanUserText, previewText, removeVoiceText } from '../src/renderer/src/state/text'
import { REQUEST_WORDS_MARKER } from '../src/renderer/src/state/requestWords'
import { applyEvent, emptyTranscript, fromHistory } from '../src/renderer/src/state/transcript'

const VOICE_BRIEF =
  '[Background job started from a Conduit voice conversation. Nobody is watching this chat live, so work on it on your own. When you are done, end your final message with a plain-language summary that can be read aloud: what you found or did, with the key details.]'

describe('cleanUserText', () => {
  it("drops the turn's recalled memory a picture turn stored with the words", () => {
    // Eric's message to Nahida, 2026-11-27: Hermes kept the turn's context after the picture's line.
    const stored =
      'new reference sheet for conduit chan. also did i give you the one for nori chan?\n\n[screenshot]\n<memory-context>\n' +
      '[System note: The following is recalled memory context, NOT new user input.]\n\n- The conduit-chan comics project is live.\n</memory-context>\n\nA plugin note.'
    expect(cleanUserText(stored).text).toBe('new reference sheet for conduit chan. also did i give you the one for nori chan?')
    expect(cleanUserText('Before\n<memory-context>\nrecalled, cut off').text).toBe('Before')
    expect(cleanUserText('[screenshot] is what Hermes writes').text).toBe('[screenshot] is what Hermes writes')
    // A picture sent with no words still draws its turn.
    expect(cleanUserText('[screenshot]\n<memory-context>\nrecalled\n</memory-context>').text).toBe('[screenshot]')
  })

  it("drops the turn's context after a stored row's `[image]` lines like after `[screenshot]` ones", () => {
    const note = '[Conduit: A plugin note.]\n\n<details><summary>More</summary>x</details>'
    expect(cleanUserText(`Look at these\n[image]\n[image]\n${note}`, true).text).toBe('Look at these')
    expect(cleanUserText('Look\n[Image attached at: /tmp/x.png]\n[screenshot]\n[Conduit: A note.]')).toEqual({
      text: 'Look',
      attachments: [{ kind: 'image', value: '/tmp/x.png' }]
    })
    expect(cleanUserText('The [image] above is blurry, and [image] again').text).toBe('The [image] above is blurry, and [image] again')
  })

  it('drops the context Hermes joins straight onto the last `[image]`', () => {
    const context = '<memory-context>m</memory-context>\n\n[Conduit: A plugin note.]'
    expect(cleanUserText(`Look at this\n[image]${context}`, true).text).toBe('Look at this')
    expect(cleanUserText(`Look at these\n[image]\n[image]${context}`, true).text).toBe('Look at these')
    expect(cleanUserText(`\n[image]${context}`, true).text).toBe('[image]')
    expect(cleanUserText('Look\n[image] of my cat', true).text).toBe('Look\n[image] of my cat')
    expect(cleanUserText('Look\n[image]: a diagram', true).text).toBe('Look\n[image]: a diagram')
    expect(cleanUserText('Look\n[image], see below', true).text).toBe('Look\n[image], see below')
    for (const typed of ["Look\n[image]'s colors", 'Look\n[image](see above)', 'Look\n[image]—a sketch', 'Look\n[image]… again', 'Look\n[image]"quoted"', 'Look\n[image]“quoted”', 'Look\n[image]‘quoted’', 'Look\n[image]-ish']) {
      expect(cleanUserText(typed, true).text).toBe(typed)
    }
  })

  it('keeps an `[image]` line the person wrote, outside a stored row', () => {
    // A live message, a pending send, a resend and Hermes' typed_ask are the person's own words.
    expect(cleanUserText('Explain this:\n[image]\nKeep this sentence.').text).toBe('Explain this:\n[image]\nKeep this sentence.')
    expect(resendWords('Explain this:\n[image]\nKeep this sentence.')).toBe('Explain this:\n[image]\nKeep this sentence.')
    expect(cleanUserText('Look\n[image]<memory-context>m</memory-context>').text).toBe('Look\n[image]')
  })

  it("doesn't let a marker quoted inside recalled memory move the cut", () => {
    const raw = 'Look\n[screenshot]\n[Conduit: A private note.]\n<memory-context>\n[image]\n</memory-context>'
    expect(cleanUserText(raw).text).toBe('Look')
    expect(cleanUserText(raw, true).text).toBe('Look')
    expect(cleanUserText('Look\n[image]\n[Conduit: A note.]\n<memory-context>\n[screenshot]\n</memory-context>', true).text).toBe('Look')
  })

  it("previews a chat's last row without a compaction's summary", () => {
    const prior = '[PRIOR CONTEXT \u2014 for reference only; not a new message]'
    const delimiter = '[END OF PRIOR CONTEXT \u2014 COMPACTION SUMMARY BELOW]'
    expect(previewText(`${prior}\nWiring all three now.\n\n${delimiter}\n\n[CONTEXT COMPACTION] Earlier.`)).toBe('Wiring all three now.')
    expect(previewText(`${prior}\nWiring all three now. And then`)).toBe('Wiring all three now. And then')
    expect(previewText('[CONTEXT COMPACTION \u2014 REFERENCE ONLY] Earlier turns were compacted.')).toBe('')
    expect(previewText('new sheet\n\n[screenshot]\n<memory-context>\nrecalled')).toBe('new sheet')
    expect(previewText(`${prior}\nWiring all three now.\n\n[END OF PRIOR CON`)).toBe('Wiring all three now.')
    expect(previewText('[PRIOR CONTEXT \u2014 for refer')).toBe('')
    expect(previewText('[screenshot]\n<memory-context>\nrecalled')).toBe('')
  })

  it('keeps a picture Hermes 0.23 noted below the attached context', () => {
    const raw =
      '@file:attachments/note.txt\n\nWhat colour is the square?\n\n--- Attached Context ---\n\n📄 @file:attachments/note.txt (16 tokens)\n```\nThe secret word is pineapple. @image:/not/this.png\n```\n\n[Image attached at: /root/.hermes/images/upload_npp8jbz1.png]\n[screenshot]\n[Current Time: Wednesday]'
    expect(cleanUserText(raw)).toEqual({
      text: 'What colour is the square?',
      attachments: [
        { kind: 'file', value: 'attachments/note.txt' },
        { kind: 'image', value: '/root/.hermes/images/upload_npp8jbz1.png' }
      ]
    })
  })

  it('takes off the voice background-job brief', () => {
    expect(cleanUserText(`${VOICE_BRIEF}\n\nFind me a flight to Tokyo`)).toEqual({ text: 'Find me a flight to Tokyo', attachments: [] })
  })

  it('splits leading @file: lines into attachments, in every quoting', () => {
    const raw = '@file:`/home/me/My Docs/report.pdf`\n@file:"/tmp/a b.png"\n@file:/tmp/c.txt\n\nSummarize these'
    expect(cleanUserText(raw)).toEqual({
      text: 'Summarize these',
      attachments: [
        { kind: 'file', value: '/home/me/My Docs/report.pdf' },
        { kind: 'file', value: '/tmp/a b.png' },
        { kind: 'file', value: '/tmp/c.txt' }
      ]
    })
  })

  it('cuts the attached context Hermes stores after a reference', () => {
    const raw = '@url:https://example.com\nWhat does this say?\n\n--- Attached Context ---\n\n# Example Domain\nlots of page text'
    expect(cleanUserText(raw)).toEqual({ text: 'What does this say?', attachments: [{ kind: 'url', value: 'https://example.com' }] })
  })

  it('leaves a footer-looking line alone when the message names no reference', () => {
    const raw = 'Please keep this:\n--- Attached Context ---\nas is'
    expect(cleanUserText(raw).text).toBe(raw)
  })

  it('keeps an @ mid-message as words', () => {
    expect(cleanUserText('email me at a@b.com').text).toBe('email me at a@b.com')
  })
})

describe('previewText', () => {
  it('drops a voice brief cut off before its closing bracket', () => {
    expect(previewText(VOICE_BRIEF.slice(0, 80))).toBe('')
  })

  it('falls back to the first attachment’s name', () => {
    expect(previewText('@file:/Users/me/Desktop/notes.md')).toBe('notes.md')
  })

  it('folds lines', () => {
    expect(previewText('one\ntwo\n\nthree')).toBe('one two three')
  })
})

describe('user messages in the transcript', () => {
  it('cleans stored rows', () => {
    const items = fromHistory([{ role: 'user', text: `${VOICE_BRIEF}\n\n@file:/tmp/x.pdf\nRead it`, row_id: 1 }])
    expect(items).toEqual([{ kind: 'user', key: 'row-1', rowId: 1, text: 'Read it', at: undefined, attachments: [{ kind: 'file', value: '/tmp/x.pdf' }] }])
  })

  it('cleans a message sent from the phone', () => {
    const state = applyEvent(emptyTranscript, { type: 'user.message', payload: { text: '@file:/tmp/y.png' } })
    expect(state.items[0]).toMatchObject({ kind: 'user', text: '', attachments: [{ kind: 'file', value: '/tmp/y.png' }] })
  })
})

describe('folded previews', () => {
  it('takes references off a preview the dashboard put on one line', () => {
    expect(previewText('@file:/tmp/notes/plan.md @url:https://x.dev Send the media please')).toBe('Send the media please')
    expect(previewText('@file:/tmp/notes/plan.md Send it --- Context Warnings --- ⚠️ @file:/tmp/notes/plan.md: not found')).toBe('Send it')
  })

  it('shows a pending message cleaned', async () => {
    const { addPendingUser } = await import('../src/renderer/src/state/transcript')
    const state = addPendingUser(emptyTranscript, '@file:/tmp/a.md\nhello')
    expect(state.items[0]).toMatchObject({ text: 'hello', pending: true, attachments: [{ kind: 'file', value: '/tmp/a.md' }] })
  })
})

describe('the second Asuka round', () => {
  it('reads a reference mid-sentence as its value', () => {
    expect(cleanUserText('can we update the plugin with main + @url:`https://github.com/a/b/pull/1`?').text).toBe(
      'can we update the plugin with main + https://github.com/a/b/pull/1?'
    )
    expect(previewText('how can we adapt this skill? @url:`https://github.com/Leonxl/skills/tree/main/x')).toBe(
      'how can we adapt this skill? github.com/Leonxl/skills/tree/main/x'
    )
  })

  it('leaves no footer stub in a preview cut inside the marker', () => {
    expect(previewText('@url:`https://example.com/a` --- Attached Co')).toBe('example.com/a')
    expect(previewText('Relay update @url:`https://x.dev/y` --- Attached Context --- lots')).toBe('Relay update x.dev/y')
  })

  it('takes a reference cut off inside its quotes as the whole preview', () => {
    expect(previewText('@url:`https://github.com/kaishi00/hermes-conduit-notifier/pull/86')).toBe('github.com/kaishi00/hermes-conduit-notifier/pull/86')
  })

  it('cuts the recent voice conversation a delegation appends', () => {
    const raw =
      'Where am I\n\n[Recent voice conversation, for context only. Do just the request above: earlier requests marked "handled separately" were passed on before.]\nAssistant: Hi\nUser: Where am I'
    expect(cleanUserText(raw).text).toBe('Where am I')
    expect(previewText(raw.replace(/\n+/g, ' ').slice(0, 60))).toBe('Where am I')
  })
})

describe('cleanTitle', () => {
  it('cuts a voice delegation’s conversation from a title', () => {
    expect(cleanTitle('Where am I [Recent voice conv')).toBe('Where am I')
    expect(cleanTitle('Relay/Plugin Update')).toBe('Relay/Plugin Update')
    expect(cleanTitle("What's the weather today in Virginia Beach [Recent voice…")).toBe("What's the weather today in Virginia Beach")
    expect(cleanTitle('@url:`https://www.reddit.com/r/vibecoding/commen…')).toBe('reddit.com/r/vibecoding/commen…')
    expect(cleanTitle('@file:`.hermes/attachments/Pasted content (3.0…')).toBe('Pasted content (3.0…')
  })
})

/** What a live call adds to a request for Hermes never shows as the user's words (the phone's VoicePromptTextTests). */
describe('what a live call adds for Hermes', () => {
  const RECENT = '\n\n[Recent voice conversation, for context only. Do just the request above: earlier requests marked "handled separately" were passed on before.]\n'
  const SIDE = '\n\n[This call started in the chat "Trip [2027]", which is long, so its requests run here. Its latest messages, for context only:]\nUser: hi\nAssistant: Hello.'
  const RUN = "\n\n[This call was placed by a scheduled job's run, whose chat takes no messages, so its requests run here. The run's latest messages, for context only:]\nAssistant: Report"
  const NEXT = '[The next request from the same Conduit voice conversation. As before, end your final message with a plain-language summary that can be read aloud.]\n\n'
  const lines = 'User (handled separately): อืม ตอบไปแล้ว\nAssistant: รับครับ\n\nอีกย่อหน้า\nUser: แคปเฉพาะแอปนี้นะ'

  it('leaves the request alone in the bubble', () => {
    expect(cleanUserText(`(voice) แคปเฉพาะแอปนี้นะ${RECENT}${lines}`).text).toBe('(voice) แคปเฉพาะแอปนี้นะ')
    expect(cleanUserText(`(voice) Post them.${REQUEST_WORDS_MARKER}Brand only.\nThe new ones`).text).toBe('(voice) Post them.')
    // Their answer to "send this?", before the blocks or alone.
    const answered = adding('Yes, make it "four"', 'Book a table')
    expect(cleanUserText(answered).text).toBe('Book a table')
    expect(cleanUserText(`${answered}${REQUEST_WORDS_MARKER}a table`).text).toBe('Book a table')
    expect(cleanUserText(`${answered}${RECENT}${lines}\n\nby the window`).text).toBe('Book a table\n\nby the window')
    expect(cleanTitle(answered.split(/\s+/).join(' '))).toBe('Book a table')
    expect(cleanUserText(`${VOICE_BRIEF}\n\nBook the dentist${RECENT}${lines}${SIDE}`).text).toBe('Book the dentist')
    expect(cleanUserText(`${NEXT}And the NAS${RECENT}${lines}`).text).toBe('And the NAS')
    expect(cleanUserText(`What failed?${RUN}`).text).toBe('What failed?')
    // A shared screenshot's stand-in comes after the lines.
    expect(cleanUserText(`(voice) look${RECENT}${lines}\n[screenshot]`, true).text).toBe('(voice) look')
  })

  it('keeps the words after a block', () => {
    expect(cleanUserText(`(voice) do it${RECENT}${lines}\n\nmake it the blue one`).text).toBe('(voice) do it\n\nmake it the blue one')
    expect(cleanUserText(`Do it.${REQUEST_WORDS_MARKER}do that\n\nand hurry${SIDE}`).text).toBe('Do it.\n\nand hurry')
    expect(cleanUserText(`(voice) one${RECENT}${lines}\n\ntyped\n\n(voice) two${RECENT}${lines}`).text).toBe('(voice) one\n\ntyped\n\n(voice) two')
  })

  it('takes a chat’s last reply whole, its paragraphs too', () => {
    const block = SIDE + '\n\nA second paragraph.'
    expect(cleanUserText(`Book it${block}`).text).toBe('Book it')
    expect(cleanUserText(`Book it${block}\n\n(voice) and hurry`).text).toBe('Book it\n\n(voice) and hurry')
  })

  it('shows no brief in requests Hermes joined', () => {
    expect(cleanUserText(`${VOICE_BRIEF}\n\none${RECENT}${lines}\n\n${NEXT}two${RECENT}${lines}`).text).toBe('one\n\ntwo')
  })

  it('leaves ordinary messages, and a quoted first line, as written', () => {
    for (const text of ['Hello', '  padded\n\n[a note]\nUser: x ', '', `What is this?${RECENT}It shows in my chat`, `${RECENT.trim()}\nUser: hi`, `What is this?${RECENT.trimEnd()}`, `${VOICE_BRIEF}\n\n`]) {
      expect(removeVoiceText(text)).toBe(text)
    }
  })

  it('leaves the list and a title whole wherever Hermes cut them', () => {
    const folded = `(voice) look${RECENT}${lines}`.split(/\s+/).join(' ')
    for (let length = 21; length <= folded.length; length++) {
      expect(previewText(`${folded.slice(0, length)}...`)).toBe('(voice) look')
      expect(cleanTitle(`${folded.slice(0, length)}…`)).toBe('(voice) look')
    }
    expect(cleanTitle("Post them. [The user's own words on the call since…")).toBe('Post them.')
    expect(cleanTitle(`${NEXT}And the NAS`)).toBe('And the NAS')
    expect(cleanTitle(`First ${NEXT.trim()} and the NAS`)).toBe('First and the NAS')
    expect(cleanTitle('First [Background job started from a Conduit voice conversation. Nob…')).toBe('First')
    expect(cleanTitle('Book a table When asked whether to send this, the user sa…')).toBe('Book a table')
    for (const title of ['He was silent When asked whether to go…', 'see [1]', '[SILENT] The build', 'a [draft…', 'a [Rec…']) expect(cleanTitle(title)).toBe(title)
  })

  it('shows a waiting message without it, and sends it again with it', () => {
    const text = `(voice) Post them.${REQUEST_WORDS_MARKER}Brand only.`
    expect(queuedWords({ text })).toBe('(voice) Post them.')
    expect(resendWords(`@file:/tmp/a.pdf\n${text}`)).toBe(text)
  })
})

describe('a preview cut just past a long link', () => {
  it('shows the link instead of the letter after it', () => {
    expect(previewText('@url:`https://github.com/kaishi00/hermes-conduit-notifier/pull/86` g…')).toBe('github.com/kaishi00/hermes-conduit-notifier/pull/86')
    expect(previewText('ok')).toBe('ok')
  })
})

describe('a message’s pictures', () => {
  it('come out of the words wherever they stand', () => {
    expect(cleanUserText('Look at this\n@image:/home/h/images/upload_t1.png')).toEqual({
      text: 'Look at this',
      attachments: [{ kind: 'image', value: '/home/h/images/upload_t1.png' }]
    })
    expect(cleanUserText('@file:/up/a.pdf\n\nboth @image:`/x/my pic.png` please')).toEqual({
      text: 'both please',
      attachments: [
        { kind: 'file', value: '/up/a.pdf' },
        { kind: 'image', value: '/x/my pic.png' }
      ]
    })
    expect(cleanUserText('[Image attached at: /tmp/a.jpg]\nhi').attachments).toEqual([{ kind: 'image', value: '/tmp/a.jpg' }])
    expect(
      cleanUserText('[The user attached an image:\nA cat on a mat.]\n[You can examine it with vision_analyze using image_url: /c/cat.png]\n\nWhat breed?')
    ).toEqual({ text: 'What breed?', attachments: [{ kind: 'image', value: '/c/cat.png' }] })
  })
})

describe('a list preview with a picture', () => {
  it('shows the words without the picture’s path', () => {
    expect(previewText('Look at this @image:/tmp/claude-0/-home-user/23727ba9-0ca2-5...')).toBe('Look at this')
    expect(previewText('@image:/h/images/upload_t1.png')).toBe('upload_t1.png')
  })
})

describe('clips Hermes 1.0.4 sent natively', () => {
  it('shows the words and the clips as files, never the hints or a video\'s frames', () => {
    const raw = [
      'What happens here?',
      '[Audio attached at: /root/.hermes/cache/images/clip_song.mp3 | 3.1s]',
      '[Video attached at: /root/.hermes/cache/images/clip_walk.mov | 2m05s]',
      '[Video frames from /root/.hermes/cache/images/clip_walk.mov | 32 frames; soundtrack]',
      '[screenshot]',
      '[screenshot]',
      '[audio omitted: not kept in saved history]'
    ].join('\n')
    expect(cleanUserText(raw)).toEqual({
      text: 'What happens here?',
      attachments: [
        { kind: 'file', value: '/root/.hermes/cache/images/clip_song.mp3' },
        { kind: 'file', value: '/root/.hermes/cache/images/clip_walk.mov' }
      ]
    })
  })

  it('drops Hermes\' caption on a clip sent alone, and lifts a text-mode note', () => {
    expect(cleanUserText("What's in this attachment?\n[The user attached an audio file at: /tmp/memo.m4a]")).toEqual({
      text: '',
      attachments: [{ kind: 'file', value: '/tmp/memo.m4a' }]
    })
    expect(cleanUserText('Nothing attached at: all').text).toBe('Nothing attached at: all')
  })

  it('previews a clip turn the dashboard folded onto one line by its words, else the clip', () => {
    expect(previewText('[Audio attached at: /root/.hermes/cache/images/clip_song.mp3 | 3.1s] What is this song?')).toBe('What is this song?')
    expect(
      previewText(
        '[Video attached at: /c/clip_walk.mov | 2m05s] [Video frames from /c/clip_walk.mov | 2 frames; soundtrack] [screenshot] [screenshot] [audio omitted: not kept in saved history] Where was this?'
      )
    ).toBe('Where was this?')
    expect(previewText("[The user attached an audio file at: /tmp/memo.m4a] What's in this attachment?")).toBe('memo.m4a')
    expect(previewText('[Audio attached at: /c/clip_song.mp3 | 3.1s]')).toBe('clip_song.mp3')
    expect(previewText('[Video attached at: /c/w.mov | 4s] [Video frames from /c/w.mov | 1 frames] [screenshot detail=high] Here')).toBe('Here')
    expect(
      previewText("[The user sent an audio file attachment: 'memo.m4a'. It is saved at: /tmp/memo.m4a. Its content is not inlined here. Ask for it.] What's in this attachment?")
    ).toBe('memo.m4a')
    // Cut off inside a hint: never the markup, the chat's name instead (or a whole clip before it).
    expect(previewText('[Audio attached at: /root/.hermes/cache/images/clip_s')).toBe('')
    expect(previewText('[Audio attached at: /c/a.mp3 | 1s] [Video attached at: /c/clip_w')).toBe('a.mp3')
    // Cut off inside a frame marker, a clip line's head or Hermes' caption: no fragment of it survives.
    expect(previewText('[Video frames from /c/w.mov | 2 frames] [image] [image] Here')).toBe('Here')
    expect(previewText('[Video frames from /c/w.mov | 2 frames] [screenshot det')).toBe('')
    expect(previewText('[Video frames from /c/w.mov | 2 frames] [screenshot detail=high] [image')).toBe('')
    expect(previewText('[Audio att')).toBe('')
    expect(previewText('[The user att')).toBe('')
    expect(previewText('[Video frames fr')).toBe('')
    expect(previewText("[Audio attached at: /c/a.mp3 | 1s] What's in this a")).toBe('a.mp3')
    expect(
      previewText(
        "[The user sent an audio file attachment: 'memo.m4a'. It is saved at: /tmp/memo.m4a. Its content is not inlined here. Ask for it.] What's in this"
      )
    ).toBe('memo.m4a')
  })

  it('lifts the inbound clip note on its own line, as stored rows carry it', () => {
    const raw = [
      "What's in this attachment?",
      "[The user sent an audio file attachment: 'memo.m4a'. It is saved at: /tmp/memo.m4a. Its content is not inlined here. Ask for it.]"
    ].join('\n')
    expect(cleanUserText(raw)).toEqual({ text: '', attachments: [{ kind: 'file', value: '/tmp/memo.m4a' }] })
  })
})
