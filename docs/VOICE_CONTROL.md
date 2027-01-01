# Voice Control

A key that works in any app: press it, say something, press it again. It ships off.
Turn it on in **Settings → Keys & Quick Ask → Voice Control**.

## What it does

| You say | What happens |
|---|---|
| "Scroll down", "scroll up three", "again" | Scrolls the app in front, at once |
| "Keep scrolling" | Scrolls until you stop it, for 30 seconds at most |
| "Stop", "never mind", "don't scroll down" | Nothing |
| Anything else | Asks before sending the words to the bot Quick Ask last used |

Only scrolling runs without asking. Clicks, typing and opening apps are never run
from speech; those words can only go to Hermes, where its own approvals apply.
The commands work in each of Conduit's languages (`src/shared/voiceCommands.ts`).

- **Stopping:** Escape, the talk key or the Stop button. Conduit holds Escape only while
  Voice Control is busy.
- **Answering a question:** the talk key's modifiers with Enter, a spoken "yes", or the button.
  A question nobody answers for a minute goes away and sends nothing.
- **The keyboard stays in your app.** The strip and the answer in Quick Ask never take it.
- **Scrolling other apps** uses Control from Hermes' driver, so that has to be on. No bot needs
  to be allowed. It waits while a bot is using the computer.
- **During a Conduit call**, guest calls included, Voice Control doesn't start, and a call that starts
  ends what it was doing: the call has the microphone.

## Speech

**Hermes dictation** (the default) streams to your dashboard, as every dictation in Conduit does.
**Only on this computer** uses the wake phrase's offline model. If it isn't installed, is busy or
stops, Conduit says so and sends no audio anywhere.

## Screen readers

NVDA drops announcements from a window that isn't in front, so Conduit says questions and results
with one of this computer's voices while a screen reader runs. This hasn't been tried with NVDA,
JAWS, Narrator or VoiceOver yet. Control+Option (VoiceOver), Ctrl+Alt (AltGr) and Insert can't be
picked as the talk key.

## Limits

- Press to start and press to stop, not hold: Electron reports a global key's press, not its release.
- On Wayland most desktops don't pass global keys to apps, so the key may only work inside Conduit.
- Other calls (Zoom, Teams) aren't muted while you talk.

The window is `src/main/voiceControl.ts`, its page `components/VoiceControl.tsx` and its rules
`state/voiceControl.ts`. The instant commands come from Talk, it clicks (docs/TALK_CONTROL.md) and
Stephen Thorn's work on it.
