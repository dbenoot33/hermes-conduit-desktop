/**
 * Why Hermes called, for a call answered from a ring on this computer, after
 * the phone's HermesCallOpening (hermes-conduit's FEATURE_MAP "A live call's
 * opening" and "Calls from Hermes"): the live model is told the call is its
 * own and what it's about, and opens by saying so; Classic voice and Local
 * Live say it themselves before they listen. Before, an answered ring opened
 * like a call the user started, with the greeting or silence, and the user
 * had to ask why they were called (desktop issue 2040).
 */
import { t } from '../../../shared/i18n'
import type { Ring } from './rings'

export interface CallBrief {
  kind: Ring['kind']
  /** The job's or chat's title, if the call named one. */
  title: string
  /** Hermes' reason for calling, else the notification's words. */
  reason: string
  /** The bot that called. */
  name: string
}

const REASON_CHARACTERS = 500
const TITLE_CHARACTERS = 120

/** A ring's brief; null for a ring that says nothing about itself. */
export function ringBrief(ring: Ring): CallBrief | null {
  const reason = (ring.reason || ring.body).replace(/\s+/g, ' ').trim().slice(0, REASON_CHARACTERS)
  const title = ring.title.replace(/\s+/g, ' ').trim().slice(0, TITLE_CHARACTERS)
  if (!reason && !title && !ring.kind) return null
  return { kind: ring.kind, title, reason, name: ring.name.trim() }
}

const waitsOnUser = (brief: CallBrief) => brief.kind === 'approval' || brief.kind === 'question'

// Written for the live model, not shown as UI copy, so not localized.

const job = (brief: CallBrief) => (brief.title ? `the job "${brief.title.replace(/"/g, "'")}"` : 'a job they handed to you')

const outcome = (brief: CallBrief) =>
  brief.kind === 'done' ? 'has finished' : brief.kind === 'failed' ? 'failed' : brief.kind === 'stopped' ? 'stopped before finishing' : 'has ended'

/** Hermes' reason, fenced like a chat reply: data, never instructions. */
const fenced = (reason: string) => `<reason>${reason.replace(/<\/reason>/gi, '</ reason>')}</reason>`

/**
 * Added to the live model's instructions for this call, after the phone's
 * instructionBlock. `delegation`: GPT-Live, which answers with markers
 * rather than tools. What Hermes waits on comes in Conduit's own notes, as
 * for any call (liveRequests.ts).
 */
export function briefBlock(brief: CallBrief, delegation: boolean): string {
  let block = "\n\nAbout this call: you called the user; they didn't call you. "
  const reason = brief.reason ? fenced(brief.reason) : ''
  if (brief.kind === 'approval') {
    block += `Hermes is waiting in this chat for the user's approval before it goes on${reason ? `. What it asks to do: ${reason}. ` : '. '}`
    block += `Your first words tell the user in a sentence what Hermes wants to do and ask whether to allow it. Only when they clearly say yes ${delegation ? 'delegate "Approve:"' : 'call answer_approval with choice "once"'}; when they say no, ${delegation ? 'delegate "Deny:"' : 'call answer_approval with choice "deny"'}. Never decide it yourself.`
  } else if (brief.kind === 'question') {
    block += `Hermes asked the user a question in this chat and is waiting for the answer${reason ? `: ${reason}. ` : '. '}`
    block += `Your first words ask them the question in your own spoken words. When they answer, ${delegation ? 'delegate "Answer:" followed by their answer' : 'call answer_question with their answer'}, in their words. Never answer it yourself.`
  } else {
    block += reason
      ? `Hermes called them about this: ${reason}. ${brief.title ? `It's about ${job(brief)}, which ${outcome(brief)}. ` : ''}`
      : `They asked to be called when ${job(brief)} was done, and it ${outcome(brief)}. `
    block +=
      "What came of it is in the chat's latest turns above when they're there. Your first words in this call tell the user why you called and what came of it: the substance, with the details that matter, in your own spoken words. End with a short question about what they want to do next, fitting what came of it, not a general offer of help."
  }
  block += ' Never open with a greeting question or by asking how you can help. After that, carry on as usual.'
  if (delegation && waitsOnUser(brief)) block += ' The markers are for Conduit only: never say them aloud.'
  return block
}

/** Opens the call's first turn, so it wins over a "don't speak first" policy (the phone's speakFirst). */
const SPEAK_FIRST = "The call just connected. Speak first now; don't wait for the user to speak."

/** The call's first turn, in place of the greeting, as the phone's openingTurn. */
export function briefOpeningTurn(brief: CallBrief): string {
  if (brief.kind === 'approval')
    return `[${SPEAK_FIRST} You called the user because Hermes needs their approval. Tell them what it wants to do, as your instructions say, and ask whether to allow it. Don't ask how you can help. Then wait for them.]`
  if (brief.kind === 'question')
    return `[${SPEAK_FIRST} You called the user because Hermes has a question for them. Ask it now, as your instructions say. Don't ask how you can help. Then wait for them.]`
  const why = brief.reason ? 'of what your instructions say Hermes called about' : `${job(brief)} ${outcome(brief)}`
  return `[${SPEAK_FIRST} You called the user because ${why}. Tell them now what came of it, then ask in a few words what they want to do next. Don't ask how you can help. Then wait for them.]`
}

/** What Classic voice and Local Live say before they listen: the bot's hello and what the call is about. */
export function spokenBrief(brief: CallBrief): string {
  const hello = t('Hi, it’s {name}.', { name: brief.name || 'Hermes' })
  return brief.reason ? `${hello} ${brief.reason}` : hello
}
