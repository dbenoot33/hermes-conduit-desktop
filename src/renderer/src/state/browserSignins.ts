import { locale, t } from '../../../shared/i18n'
import type { SigninSource, SigninsCopied } from '../../../shared/sharedBrowser'

/** The bots whose sign-ins are being copied, by browser key: another bot picked meanwhile can copy its own, and one only once. */
export type CopyingKeys = ReadonlySet<string>

/** Marks `key` as copying, leaving every other bot's copy alone. */
export function startCopying(copying: CopyingKeys, key: string): CopyingKeys {
  const next = new Set(copying)
  next.add(key)
  return next
}

/** Clears `key`'s copy, leaving every other bot's copy alone. The same set back when it had none, so nothing redraws. */
export function finishCopying(copying: CopyingKeys, key: string): CopyingKeys {
  if (!copying.has(key)) return copying
  const next = new Set(copying)
  next.delete(key)
  return next
}

/** What each bot's last copy said, by browser key: a bot that finishes last keeps its own note, not the row's one slot. */
export type CopiedNotes = Readonly<Record<string, string | undefined>>

/** The notes with `key`'s replaced by `text`; another bot's note stays. */
export function noteCopied(notes: CopiedNotes, key: string, text: string): CopiedNotes {
  return { ...notes, [key]: text }
}

/** What copying a browser's sign-ins did, in words: how many came in, or why none could (main/browserSignins.ts). */
export function signinsCopiedNote(copied: SigninsCopied, browser: string, bot: string): string {
  if (copied.ok)
    return copied.copied === 0 && copied.skipped > 0
      ? t('{browser}’s sign-ins were found, but {agent}’s browser didn’t take them. Try again in a moment.', { browser, agent: bot })
      : copied.copied === 0
        ? t('{browser} isn’t signed in to any site on this computer.', { browser })
        : t('Copied your sign-ins from {browser}. Reload a page in {agent}’s browser to see it signed in.', { browser, agent: bot })
  if (copied.failure === 'in-use') return t('{browser} is holding its sign-ins right now. Quit {browser}, then copy again.', { browser })
  if (copied.failure === 'locked') return t('{browser} won’t share its sign-ins with other apps on this computer. Sign in to the site in {agent}’s browser instead.', { browser, agent: bot })
  if (copied.failure === 'failed') return t('{browser}’s sign-ins couldn’t be copied. Try again in a moment.', { browser })
  if (copied.failure === 'not-found') return t('{browser} isn’t on this computer anymore.', { browser })
  // A browser that never started didn't answer either, but nothing was there to answer: "couldn't be copied" fits it better (desktop#1162).
  if (copied.failure === 'no-start') return t('{browser}’s sign-ins couldn’t be copied. Try again in a moment.', { browser })
  return t('{browser} didn’t answer. Try again in a moment.', { browser })
}

/**
 * The Settings row's caption when no browser here can share its sign-ins: none found, or only ones that lock them
 * to themselves (Chrome and Edge on Windows), named so the user knows why they aren't offered.
 */
export function noSigninSourceNote(locked: readonly SigninSource[], bot: string): string {
  if (!locked.length) return t('Firefox, Chrome, Edge, Brave or Chromium on this computer can share its sign-ins here. None was found.')
  const browsers = new Intl.ListFormat(locale(), { type: 'conjunction' }).format(locked.map(each => each.name))
  return locked.length === 1
    ? t('{browsers} won’t share its sign-ins with other apps on this computer. Sign in to sites in {agent}’s browser instead.', { browsers, agent: bot })
    : t('{browsers} won’t share their sign-ins with other apps on this computer. Sign in to sites in {agent}’s browser instead.', { browsers, agent: bot })
}
