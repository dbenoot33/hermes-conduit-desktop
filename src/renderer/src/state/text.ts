/**
 * What Hermes stores around a person's words, taken off before the window
 * shows them, the way the phone does (HermesClient's `removingContextFooter`,
 * `splitLeadingFileReferences`, and the voice background-job brief).
 */
import { withReplyCardsSaid } from './replyCardBlocks'
import { inbound } from './teammateMessages'
import { t } from '../../../shared/i18n'
import { withPagesSaid, withoutTags } from './htmlInReplies'
import { withPulseAddedSaid, withoutPulseAddedLines } from './pulseAdded'

/** The brief a Conduit voice conversation puts before a background job's instructions, and before a Watch call's later requests (the plugin's WATCH_JOB_NEXT_PROMPT). */
// A list preview can end inside it, before its closing bracket.
const VOICE_JOB_PREFIX = /^\s*\[(?:Background job started from a|The next request from the same) Conduit voice conversation\.(?:[^\]]*\]\s*|[^\]]*$)/

/** The same before a message Hermes joined to another in one row. */
const VOICE_JOINED_BRIEF = /\n\n\[(?:Background job started from a|The next request from the same) Conduit voice conversation\.[^\]]*\]\s*/g
/** And folded onto a list line, where a cut can leave it open. */
const VOICE_JOINED_BRIEF_IN_LINE = / \[(?:Background job started from a|The next request from the same) Conduit voice conversation\.[^\]]*(?:\]|$)/g

/**
 * The line each block a call adds for Hermes opens with, after a blank one, as the phone's VoicePromptText reads it.
 * Group 1 is the user's words beside a request the voice model wrote (`REQUEST_WORDS_MARKER`), a line for each thing they
 * said; the others hold speakers' lines: the call's recent ones (GPTLive's `delegationContextMarker`), or, in group 2, the
 * latest turns of the chat a side chat's call started in (`sideChatContextBlock`).
 */
const VOICE_BLOCK =
  /\n\n\[(?:(The user's own words on the call since their last request, as transcribed\.[^\]\n]*)|Recent voice conversation, for context only\.[^\]\n]*|(This call (?:started in|was placed by) [^\n]*, for context only:))\](?:\n|$)/
const VOICE_SPEAKER = /^(?:User|User \(handled separately\)|Assistant): /
const VOICE_SPEAKER_LINE = new RegExp(VOICE_SPEAKER.source, 'm')

/** The user's answer to "send this?" beside the request (`ASKED_ANSWER_LEAD`), up to the quote that ends the text or a paragraph. */
const VOICE_ASKED_LEAD = 'When asked whether to send this, the user said: "'
/** The least of it, plain words, that a cut line's end must hold. */
const VOICE_ASKED_OPENING = 'When asked whether'
const VOICE_ASKED = new RegExp(`\\n\\n${VOICE_ASKED_LEAD}[\\s\\S]*?"(?=\\n\\n|$)`, 'g')

/** The first words of each of those, for a line that can be cut anywhere. */
const VOICE_BLOCK_OPENINGS = [
  '[Recent voice conversation, for context only.',
  "[The user's own words on the call since their last request, as transcribed.",
  '[This call started in the chat',
  '[This call was placed by '
]
const VOICE_OPENINGS = [
  '[Background job started from a Conduit voice conversation.',
  '[The next request from the same Conduit voice conversation.',
  ...VOICE_BLOCK_OPENINGS
]
/** Fewer letters than this of an opening at a cut line's end are left: they could be anything the user wrote. */
const VOICE_OPENING_MINIMUM = 7

/** An `@kind:value` context reference, as Hermes expands them. */
const CONTEXT_REFERENCE = /(?<![\w/])@(?:diff\b|staged\b|[A-Za-z][A-Za-z0-9_-]*:\S)/

/** Where Hermes appends the expanded references to the message it stores. */
const CONTEXT_FOOTER = /(?:^|\n)--- (?:Context Warnings|Attached Context) ---[ \t]*(?:\r?\n|$)/

/** A leading attachment line: `@file:path`, with the path bare, backticked or quoted. */
const LEADING_REFERENCE = /^@(file|url|folder|image):(?:`([^`\r\n]+)`|"([^"\r\n]+)"|'([^'\r\n]+)'|([^\s`"']\S*))$/

export interface Attachment {
  kind: 'file' | 'url' | 'folder' | 'image'
  value: string
  /** A picture's bytes already here, as a data URL (one being sent from this window). */
  preview?: string
  /** A file's bytes already here (one being sent from this window), so its chip opens it before the chat is read again. */
  staged?: { name: string; mime: string; base64: string }
}

/** Whether a sent file's reference is a path on the host to read it from, not a bare name (one whose send never reached Hermes). */
export const namesHostFile = (value: string) => /[\\/]/.test(value)

/** Where the speakers' lines `rest` opens with end: at the first blank line no speaker's line follows (their words can hold
 *  blank lines too), and always before another block or another of the call's messages. A chat's latest turns run to one of
 *  those: nothing of the call's is said after them, and a written reply's paragraphs would read as the user's. */
function voiceContextEnd(rest: string, chatTurns: boolean): number {
  const stops = [rest.indexOf('\n\n(voice) '), rest.search(VOICE_BLOCK)].filter(at => at >= 0)
  const lines = rest.slice(0, Math.min(rest.length, ...stops))
  if (chatTurns) return lines.length
  for (let blank = lines.indexOf('\n\n'); blank >= 0; blank = lines.indexOf('\n\n', blank + 2)) {
    if (!VOICE_SPEAKER_LINE.test(lines.slice(blank + 2))) return blank
  }
  return lines.length
}

/** A sent message without what a live call added to it for Hermes. Words after a block (a follow-up said while the request
 *  waited, another message Hermes joined to it) stay, and text without any of it comes back as it is. */
export function removeVoiceText(text: string): string {
  if (!text.includes('Conduit voice conversation.') && !text.includes('\n\n[') && !text.includes(VOICE_ASKED_LEAD)) return text
  let visible = text.replace(VOICE_JOB_PREFIX, '').replace(VOICE_JOINED_BRIEF, '\n\n').replace(VOICE_ASKED, '')
  let from = 0
  for (let match = VOICE_BLOCK.exec(visible); match; match = VOICE_BLOCK.exec(visible.slice(from))) {
    const start = from + match.index
    const after = start + match[0].length
    const rest = visible.slice(after)
    let length: number
    if (match[1] !== undefined && rest) {
      const blank = rest.indexOf('\n\n')
      length = blank < 0 ? rest.length : blank
    } else if (VOICE_SPEAKER.test(rest)) length = voiceContextEnd(rest, match[2] !== undefined)
    else {
      // Not a block Conduit wrote: somebody quoting its first line.
      from = after
      continue
    }
    visible = visible.slice(0, start) + rest.slice(length)
    from = start
  }
  return visible === text ? text : visible.trim() || text
}

/** A chat list's line or a chat's title, which Hermes folds onto one line and cuts anywhere, without the same text. Empty
 *  when all of it was a job's brief. */
export function removeVoiceTextInLine(line: string): string {
  if (!line.includes('[') && !line.includes(VOICE_ASKED_OPENING)) return line
  let visible = line.replace(VOICE_JOB_PREFIX, '').replace(VOICE_JOINED_BRIEF_IN_LINE, '')
  for (const opening of [...VOICE_BLOCK_OPENINGS, VOICE_ASKED_LEAD]) {
    for (const space of [' ', '\n']) {
      const at = visible.indexOf(space + opening)
      if (at >= 0) visible = visible.slice(0, at)
    }
  }
  const last = visible.lastIndexOf('[')
  if (last === 0 || (last > 0 && /\s/.test(visible[last - 1]!))) {
    const tail = visible.slice(last).replace(/[….\s]+$/, '')
    if (tail.length >= VOICE_OPENING_MINIMUM && VOICE_OPENINGS.some(opening => opening.startsWith(tail))) visible = visible.slice(0, last)
  }
  const asked = visible.lastIndexOf(` ${VOICE_ASKED_OPENING}`)
  if (asked >= 0 && VOICE_ASKED_LEAD.startsWith(visible.slice(asked + 1).replace(/[….\s]+$/, ''))) visible = visible.slice(0, asked)
  return visible === line ? line : visible.trim()
}

/** A reference inside the words: the quoted value, or one cut off at the end of a preview. */
const INLINE_REFERENCE = /(?<![\w/])@(file|url|folder|image):(?:`([^`\n]*)(?:`|$)|"([^"\n]*)(?:"|$)|'([^'\n]*)(?:'|$)|([^\s`"']+))/g

/** `@url:\`https://x\`` in a sentence reads as `https://x` (or, `short`, as `x` and a file's name). */
export function plainReferences(text: string, short = false): string {
  return text.replace(INLINE_REFERENCE, (_all, kind: string, a?: string, b?: string, c?: string, d?: string) => {
    const value = (a ?? b ?? c ?? d ?? '').trim()
    if (!short) return value
    return kind === 'url' ? value.replace(/^https?:\/\/(www\.)?/, '') : baseName(value)
  })
}

/**
 * A chat's summary after a compaction, written for the model, never anybody's
 * message (the phone's MessageNormalizer.visibleContentRemovingCompaction).
 *
 * Hermes' own handoff opens with `[CONTEXT COMPACTION` or `[CONTEXT SUMMARY]:`,
 * or carries the `_compressed_summary` flag. When no role alternates, its
 * compaction folds the summary into the first row it keeps, a user row or a
 * reply (agent/context_compressor.py `_merge_summary_into_tail_row`): the
 * row's own words between `[PRIOR CONTEXT …]` and `[END OF PRIOR CONTEXT …]`
 * with the summary after, or the summary, an end marker and the row's words.
 * Hermes' projection doesn't unwrap a reply's, so Nahida's chat drew one in
 * full (2026-11-27).
 *
 * A context engine can write the summary in Hermes' place: LCM-X stores its
 * frontier as a user row of parts headed `[Session Arc Summary (d1, node 22)]`
 * (Recent, Session Arc, Durable or Depth-N; its engine.py
 * `_LCM_SUMMARY_PART_HEADER_RE`), with no flag or display kind, and a
 * compaction carries it forward as a fresh row. A row it merged with keeps its
 * own copy, so the whole carrier is nobody's message.
 */
const CONTEXT_ENGINE_SUMMARY = /^\[(?:recent|session arc|durable|depth-\d+) summary \(d\d+, node \d+\)\]/i
const HERMES_SUMMARY = /^\[(?:context compaction|context summary\]:)/i
export const PRIOR_CONTEXT_HEADER = '[PRIOR CONTEXT \u2014 for reference only; not a new message]'
const SUMMARY_DELIMITER = '[END OF PRIOR CONTEXT \u2014 COMPACTION SUMMARY BELOW]'
const SUMMARY_END_MARKER = '--- END OF CONTEXT SUMMARY \u2014 respond to the message below, not the summary above ---'

export function isContextEngineSummary(raw: string): boolean {
  return CONTEXT_ENGINE_SUMMARY.test(raw.slice(0, 200).trimStart())
}

/** Whether the text opens as a summary does; only its head is read. */
function opensAsSummary(raw: string): boolean {
  const head = raw.slice(0, 200).trimStart()
  return CONTEXT_ENGINE_SUMMARY.test(head) || HERMES_SUMMARY.test(head)
}

/** A user row's or a reply's text without a compaction's summary; null when nothing of its own is left. */
export function withoutCompaction(raw: string, flagged = false): string | null {
  const delimiter = raw.indexOf(SUMMARY_DELIMITER)
  if (delimiter >= 0 && !opensAsSummary(raw)) {
    let own = raw.slice(0, delimiter).trim()
    if (own.startsWith(PRIOR_CONTEXT_HEADER)) own = own.slice(PRIOR_CONTEXT_HEADER.length).trim()
    return own && !opensAsSummary(own) ? own : null
  }
  if (isContextEngineSummary(raw)) return null
  if (HERMES_SUMMARY.test(raw.slice(0, 200).trimStart())) {
    const end = raw.indexOf(SUMMARY_END_MARKER)
    const own = end >= 0 ? raw.slice(end + SUMMARY_END_MARKER.length).trim() : ''
    return own || null
  }
  return flagged ? null : raw
}

/** Hermes' fence around recalled memory (agent/memory_context.py), to the end when its closing tag was cut off. */
const MEMORY_CONTEXT = /<\s*memory-context\s*>[\s\S]*?(?:<\s*\/\s*memory-context\s*>|$)/gi

/**
 * One line Hermes stores for each picture a prompt held (session_rules/turns.py `_image_marker`).
 * A history row without inline images has `[image]` for it instead (tui_gateway/session_history.py).
 */
const SCREENSHOT_LINE = /^[ \t]*\[screenshot(?: detail=(?:low|high|auto))?\][ \t]*$/
const STORED_PICTURE_LINE = /^[ \t]*\[(?:screenshot(?: detail=(?:low|high|auto))?|image)\][ \t]*$/

/**
 * That history row joins the part after a picture straight onto its `[image]`, with no line break.
 * Punctuation right after it reads as the person's own words (`[image]: a diagram`, `[image]'s`, `[image](…)`,
 * `[image]—`, `[image]-`, `[image]…`, `[image]“…”`), so it stays (hermes-conduit 3783). A bracket doesn't: a plugin's note (`[Conduit: …]`)
 * is what Hermes glues on.
 */
const GLUED_PICTURE = /^([ \t]*\[image\])(?=[^\s:;,.!?()…'’‘"”“—–-])/gm

/**
 * A prompt without the context Hermes added for the model on that turn:
 * recalled memory (`<memory-context>`) and plugins' `pre_llm_call` notes.
 * On a turn with a picture Hermes adds them as one more text part after the
 * pictures, and the stored row keeps it (Hermes #71998), flattened to the
 * text after the pictures' `[screenshot]` lines, or their `[image]` lines in a
 * history row read without inline pictures (`stored`). Those lines and
 * everything after the last one go, and so does any memory fence, which is
 * taken out first so a marker quoted inside it can't move the cut; the
 * pictures themselves come from the row's parts (the phone's
 * MessageNormalizer.removingTurnContext). Text the person wrote (a live
 * message, a pending send, a resend, Hermes' typed_ask) is not `stored`, so
 * an `[image]` line in it stays as written.
 */
export function removeTurnContext(text: string, stored = false): string {
  if (!text.includes('[screenshot') && !(stored && text.includes('[image]')) && !/memory-context/i.test(text)) return text
  const picture = stored ? STORED_PICTURE_LINE : SCREENSHOT_LINE
  const unglued = stored ? text.replace(GLUED_PICTURE, '$1\n') : text
  let lines = unglued.replace(MEMORY_CONTEXT, '').split('\n')
  let last = -1
  lines.forEach((line, index) => {
    if (picture.test(line.trim())) last = index
  })
  if (last >= 0) lines = lines.slice(0, last + 1)
  const pictures = lines.filter(line => picture.test(line.trim()))
  const visible = lines
    .filter(line => !picture.test(line.trim()))
    .join('\n')
    .trim()
  // A picture sent with no words keeps its stand-in, so the turn still draws.
  if (!visible && pictures.length) return pictures.map(line => line.trim()).join('\n')
  return visible
}

/** Cuts the expanded context Hermes stores after a message that named `@file:` and the like. */
export function removeContextFooter(text: string): string {
  if (!CONTEXT_REFERENCE.test(text)) return text
  const match = CONTEXT_FOOTER.exec(text)
  return match ? text.slice(0, match.index).trimEnd() : text
}

/** The attachment lines a message starts with, and the words after them. */
export function splitLeadingReferences(text: string): { attachments: Attachment[]; text: string } {
  const lines = text.split(/\r?\n/)
  const attachments: Attachment[] = []
  let index = 0
  for (; index < lines.length; index++) {
    const line = lines[index]!.trim()
    if (!line) {
      if (attachments.length) continue
      break
    }
    const match = LEADING_REFERENCE.exec(line)
    if (!match) break
    const value = match[2] ?? match[3] ?? match[4] ?? match[5] ?? ''
    attachments.push({ kind: match[1] as Attachment['kind'], value })
  }
  if (!attachments.length) return { attachments, text }
  return { attachments, text: lines.slice(index).join('\n').trim() }
}

/**
 * Where a message's pictures stand in its stored text: Hermes Desktop's and
 * Conduit's `@image:` token, the gateway's note for a picture from a chat
 * platform, and what Hermes saved for one before v0.21 (the phone's
 * HermesClient.splitUserImageReferences). The last group is the path.
 */
const IMAGE_REFERENCES = [
  /(?<![\w/])@image:(?:`([^`\r\n]+)`|"([^"\r\n]+)"|'([^'\r\n]+)'|(\S+))/g,
  /\[Image attached at: ([^\n\]]+)\]/g,
  /\[The user attached an image:\r?\n[\s\S]*?\]\r?\n\[You can examine it with vision_analyze using image_url: ([^\]\r\n]+)\]/g,
  /\[The user attached an image but analysis failed\.\]\r?\n\[You can examine it with vision_analyze using image_url: ([^\]\r\n]+)\]/g,
  /\[The user sent an image~ Here's what I can see:\r?\n[\s\S]*?\]\r?\n\[If you need a closer look, use vision_analyze with image_url: (\S+) ~\]/g,
  /\[The user sent an image but [^[\]]*? with vision_analyze using image_url: ([^\]\r\n]+)\]/g
]

/** A message's pictures, taken out of its words wherever they stand. */
export function splitImageReferences(text: string): { images: Attachment[]; text: string } {
  const images: Attachment[] = []
  let rest = text
  for (const pattern of IMAGE_REFERENCES) {
    rest = rest.replace(pattern, (...match: unknown[]) => {
      const groups = match.slice(1, -2).filter((g): g is string => typeof g === 'string')
      const path = groups[groups.length - 1]?.trim()
      if (path) images.push({ kind: 'image', value: path })
      return ''
    })
  }
  if (!images.length) return { images, text }
  return {
    images,
    text: rest
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  }
}

/** A person's message as the transcript shows it: their words, with its attachments apart. */
export function cleanUserText(raw: string, stored = false): { text: string; attachments: Attachment[] } {
  const { text, attachments } = splitStored(raw, stored)
  return { text: removeVoiceText(text), attachments }
}

/** The same with what a live call added for Hermes still in the words: a message sent again carries it. */
export function sentUserText(raw: string, stored = false): { text: string; attachments: Attachment[] } {
  const { brief, text, attachments } = splitStored(raw, stored)
  return { text: text && brief + text, attachments }
}

function splitStored(raw: string, stored: boolean): { brief: string; text: string; attachments: Attachment[] } {
  const { attachments, brief, text } = stripStored(raw, stored)
  const pictures = splitImageReferences(text)
  return { brief, text: plainReferences(pictures.text).trim(), attachments: [...attachments, ...pictures.images, ...footerPictures(raw)] }
}

/**
 * The pictures Hermes noted below its expanded context: 0.23 stores a sent
 * picture as `[Image attached at: …]` after the `--- Attached Context ---`
 * footer the words are cut at. Only Hermes' own notes count there, never an
 * `@image:` inside an attached file's text.
 */
function footerPictures(raw: string): Attachment[] {
  if (!CONTEXT_REFERENCE.test(raw)) return []
  const match = CONTEXT_FOOTER.exec(raw)
  if (!match) return []
  const footer = raw.slice(match.index)
  const images: Attachment[] = []
  for (const pattern of IMAGE_REFERENCES.slice(1)) {
    for (const found of footer.matchAll(pattern)) {
      const path = found
        .slice(1)
        .filter((g): g is string => typeof g === 'string')
        .pop()
        ?.trim()
      if (path) images.push({ kind: 'image', value: path })
    }
  }
  return images
}

/**
 * The lines Hermes 1.0.4 writes in a user turn for an audio file or video sent
 * as a clip (agent/media_input.py, and the history's projection of them in
 * tui_gateway/session_history.py): one hint per clip naming its path, a video's
 * frame group (its label, then its frames' `[screenshot]` or `[image]` lines),
 * the soundtrack's marker in a saved row, and the notes naming the path when the
 * model took it as text. None of it is the person's words.
 */
const CLIP_HINT_LINE = /^\[(?:Audio|Video) attached at: (.+?)(?: \| [^\]|]*)?\]$/
const CLIP_NOTE_LINE = /^\[The user attached (?:an audio file|a video) at: (.+)\]$/
const INBOUND_CLIP_NOTE_LINE =
  /^\[The user sent (?:an audio file|a video) attachment: '.*?'\. It is saved at: (.+?)\. Its content is not inlined here\..*\]$/
const VIDEO_FRAMES_LINE = /^\[Video frames from .+\]$/
const AUDIO_OMITTED_LINE = '[audio omitted: not kept in saved history]'
/** Hermes' own caption on a clip sent without words. */
const CLIP_CAPTION = "What's in this attachment?"

/** Only add boundaries at marker edges. A part can start or end mid-word,
 * and a video frame group can span several consecutive picture parts. */
export function joinClipParts(parts: string[]): string {
  let text = ''
  let frames = false
  let afterClip = false
  for (const part of parts) {
    if (!part) continue
    const lines = part.split('\n')
    for (const [index, line] of lines.entries()) {
      const trimmed = line.trim()
      const picture: boolean = frames && STORED_PICTURE_LINE.test(trimmed)
      const clip = picture || liftClipHints(line).text !== line
      if (index || ((clip || afterClip) && text && !text.endsWith('\n') && line)) text += '\n'
      text += line
      if (trimmed) frames = VIDEO_FRAMES_LINE.test(trimmed) || picture
      afterClip = clip
    }
  }
  return text
}

/** A user turn's clips as sent files (their chips play them), and its words without the lines above, as Hermes Desktop's `liftMediaHints` (the phone's HermesClient.liftClipHints). */
export function liftClipHints(text: string): { attachments: Attachment[]; text: string } {
  if (!/ attached at: |\[Video frames from |\[audio omitted: |\[The user (?:attached|sent) a/.test(text)) return { attachments: [], text }
  const attachments: Attachment[] = []
  const kept: string[] = []
  const lines = text.split('\n')
  let inFrameGroup = false
  for (const line of lines) {
    const trimmed = line.trim()
    const path = (CLIP_HINT_LINE.exec(trimmed)?.[1] ?? CLIP_NOTE_LINE.exec(trimmed)?.[1] ?? INBOUND_CLIP_NOTE_LINE.exec(trimmed)?.[1])?.trim()
    if (path) {
      attachments.push({ kind: 'file', value: path })
      continue
    }
    if (VIDEO_FRAMES_LINE.test(trimmed)) {
      inFrameGroup = true
      continue
    }
    if (trimmed === AUDIO_OMITTED_LINE) continue
    if (inFrameGroup && STORED_PICTURE_LINE.test(trimmed)) continue
    inFrameGroup = false
    kept.push(line)
  }
  if (!attachments.length && kept.length === lines.length) return { attachments, text }
  const rest = kept.join('\n').trim()
  // A clip sent without words gets Hermes' own caption.
  return { attachments, text: attachments.length && rest === CLIP_CAPTION ? '' : rest }
}

/** What Hermes stored around the words, taken off; references inside the words are left as written. A job's brief is apart,
 *  as the files it was sent with can stand below it. */
function stripStored(raw: string, stored: boolean): { brief: string; text: string; attachments: Attachment[] } {
  const brief = VOICE_JOB_PREFIX.exec(raw)?.[0] ?? ''
  const clips = liftClipHints(removeTurnContext(raw.slice(brief.length), stored))
  const withoutFooter = removeContextFooter(clips.text)
  const { attachments, text } = splitLeadingReferences(withoutFooter.trim())
  return { brief, text: text.trim(), attachments: [...attachments, ...clips.attachments] }
}

/** The last path component, for a chip or card. */
export function baseName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, '')
  return trimmed.split(/[\\/]/).pop() || trimmed
}

/** The same references at the start of a preview the dashboard already folded onto one line. */
const FOLDED_REFERENCE = /^@(file|url|folder|image):(?:`([^`\r\n]*)(?:`|$)|"([^"\r\n]*)(?:"|$)|'([^'\r\n]*)(?:'|$)|([^\s`"']+))(?:\s+|$)/

/** Hermes' clip lines (above) at the start of a preview the dashboard folded onto one line: a path for a chip, or null for a line that names none. */
const FOLDED_CLIP =
  /^(?:\[(?:Audio|Video) attached at: ([^\]|]+?)(?: \| [^\]|]*)?\]|\[The user attached (?:an audio file|a video) at: ([^\]]+)\]|\[The user sent (?:an audio file|a video) attachment: '.*?'\. It is saved at: (.+?)\. Its content is not inlined here\.[^\]]*\]|\[Video frames from [^\]]+\](?:\s*\[(?:screenshot(?: detail=(?:low|high|auto))?|image)\])*|\[audio omitted: not kept in saved history\])(?:\s+|$)/
/** A preview cut off inside one of those lines: nothing past it is the person's words. */
const CUT_CLIP_LINE = /^\[(?:(?:Audio|Video) attached at: |The user (?:attached|sent) (?:an audio file|a video)|Video frames from |audio omitted)[^\]]*$/
/** The heads of those lines, and of the frame markers after a video's frames: a preview can be cut before one completes. */
const CUT_CLIP_HEADS = [
  'Audio attached at: ',
  'Video attached at: ',
  'The user attached an audio file',
  'The user attached a video',
  'The user sent an audio file',
  'The user sent a video',
  'Video frames from ',
  'audio omitted',
  'screenshot',
  'image'
]

/** Whether `text` starts a clip line or frame marker and is cut off before its closing `]` (`[Audio att`, `[image`). */
function cutClipLine(text: string): boolean {
  if (!text.startsWith('[') || text.includes(']')) return false
  const rest = text.slice(1)
  return !!rest && CUT_CLIP_HEADS.some(head => head.startsWith(rest) || rest.startsWith(head))
}

/** One line for the chat list: the words, else the first attachment's name. */
export function previewText(raw: string): string {
  // A compaction's summary is nobody's last line; a preview can be cut off before its delimiter.
  let own = withoutCompaction(raw)
  if (own === null) return ''
  const head = own.trimStart()
  // Cut off inside the header, or after it and inside the delimiter that would end the row's words.
  if (head && PRIOR_CONTEXT_HEADER.startsWith(head)) return ''
  if (head.startsWith(PRIOR_CONTEXT_HEADER)) {
    own = head.slice(PRIOR_CONTEXT_HEADER.length)
    const bracket = own.lastIndexOf('[')
    if (bracket >= 0 && SUMMARY_DELIMITER.startsWith(own.slice(bracket))) own = own.slice(0, bracket)
  }
  // The list's preview is a stored row, so Hermes' `[image]` stand-ins count as pictures.
  const cleaned = stripStored(own, true)
  cleaned.text = removeVoiceTextInLine(removeVoiceText(cleaned.text))
  // A picture sent with no words has only its stand-in: the list shows the chat's name instead.
  if (cleaned.text.split('\n').every(line => !line.trim() || STORED_PICTURE_LINE.test(line.trim())))
    cleaned.text = ''
  const pictures = splitImageReferences(cleaned.text)
  const attachments = [...cleaned.attachments, ...pictures.images]
  let text = pictures.text
  for (let match = FOLDED_REFERENCE.exec(text); match; match = FOLDED_REFERENCE.exec(text)) {
    attachments.push({ kind: match[1] as Attachment['kind'], value: match[2] ?? match[3] ?? match[4] ?? match[5] ?? '' })
    text = text.slice(match[0].length)
  }
  let foldedClip = false
  for (let match = FOLDED_CLIP.exec(text); match; match = FOLDED_CLIP.exec(text)) {
    const path = (match[1] ?? match[2] ?? match[3])?.trim()
    if (path) attachments.push({ kind: 'file', value: path })
    foldedClip = true
    text = text.slice(match[0].length)
  }
  // Cut off inside one: the line's path may be cut too, so the list shows the chat's name.
  if (CUT_CLIP_LINE.test(text) || cutClipLine(text)) {
    foldedClip = true
    text = ''
  }
  // A clip sent without words gets Hermes' own caption (cut off anywhere too).
  const caption = text.trim()
  if (foldedClip && attachments.length && caption && CLIP_CAPTION.startsWith(caption)) text = ''
  // A folded preview has the stored context on the same line as the words.
  // It can be cut off anywhere, even inside the marker.
  if (attachments.length || CONTEXT_REFERENCE.test(raw)) text = text.replace(/\s*---(?:\s[\s\S]*)?$/, '')
  // The plugin's Pulse line reads as what it says, as the phone's preview does (pulseAdded.ts).
  const said = withoutTags(withPagesSaid(plainReferences(withPulseAddedSaid(withReplyCardsSaid(text, cardSaid)), true), `🗂 ${t('Page')}`)).replace(/\s+/g, ' ').trim()
  // A teammate's delivery previews as "Atlas: what it said".
  const teammate = inbound(said)
  const words = teammate ? `${teammate.sender}: ${teammate.body}` : said
  const first = attachments[0]
  // A preview cut off just past a long link can leave a letter or two of the words.
  if (words.replace(/[….\s]+$/, '').length >= 3 || (words && !first)) return words
  return first ? (first.kind === 'url' ? first.value.replace(/^https?:\/\/(www\.)?/, '') : baseName(first.value)) : ''
}

/** A title Hermes made from a voice delegation's first message, without the conversation it carried (cut off anywhere). */
export function cleanTitle(title: string): string {
  return plainReferences(removeVoiceTextInLine(title), true).trim()
}

/** A card a reply writes, as a line of the chat list or a notification names it. */
export const cardSaid = (title: string | null) => `🗂 ${title ?? t('Card')}`

/** Markdown down to a line a notification can show. */
export function plainLine(text: string, max = 180): string {
  // The plugin's Pulse line is the chat's to draw (pulseAdded.ts): a notification says the reply's own words.
  const plain = withoutTags(withPagesSaid(withoutPulseAddedLines(withReplyCardsSaid(text, cardSaid)), `🗂 ${t('Page')}`))
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^\s*(?:MEDIA:|\[\[(?:audio_as_voice|as_document)\]\]).*$/gim, ' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/gm, ' ')
    .replace(/[*`]+/g, '')
    // Emphasis underscores, not the ones inside a word (iq3_xs, snake_case).
    .replace(/(^|[\s(])_+(?=\S)/g, '$1')
    .replace(/(\S)_+(?=[\s.,!?;:)]|$)/g, '$1')
    .replace(/^\s*[>#]+/gm, ' ')
    .replace(/\|/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return plain.length > max ? `${plain.slice(0, max - 1).trimEnd()}…` : plain
}
