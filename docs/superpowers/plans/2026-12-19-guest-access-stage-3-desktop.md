# Guest access, stage 3: everything a chat has (desktop) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** In the desktop's guest app, a guest attaches pictures and files (from the Attach button, a paste or a drop) and records voice messages. They see the bot's pictures, files and cards. Each bot shows its real picture. A system notification says when a reply or a question waits.

**Architecture:** The phone's stage 3 plan, built the desktop's way. Main process:
- `guestSession.ts` learns the v3 request kinds.
- `guestUploads.ts` sends `guest.upload` chunks and resumes from `guest.attach`'s `missing`.
- `guestDownloads.ts` fetches `guest.file` windows, checks the sha256 and keeps the file under the app's cache.

The renderer draws files with the transcript's existing picture, file and audio pieces, and cards with `BoardView` (built by `boardFrom('conduit_show', …)`), with `onFollowUp` sending as the guest and no `CardChatContext`, so no card action reaches the owner's routes.

Notifications use the desktop's own system notifications (`state/notifications.ts`). The guest lane already long-polls the owner's mailbox while the app runs, so the desktop notifies from what it reads and sends no `guest.push`. The relay delivers to iPhones only.

**Tech Stack:** Electron, TypeScript, React, `node:crypto` (SHA-256), vitest. Strings in `src/shared/strings.json` (14 languages).

**Spec:** Claude Doc "Guest access to shared bots", https://claude.ai/artifact/Dd6L8Hhb9eLtvv5okLNVAR (rev 35), stage 3. The phone's plan is the reference: hermes-conduit `docs/superpowers/plans/2026-12-19-guest-access-stage-3-app.md`. Its Global Constraints for limits, bodies, refusal copy, `features` gating and the cache rules bind here too, except where this plan says otherwise. The wire protocol is notifier `guest_protocol.py`, and the plugin code wins.

## Global Constraints

- Everything in the phone plan's Global Constraints about limits, request bodies, refusal words, `features` and caches applies, word for word.
- Files live in two places:
  - Downloads: `app.getPath('userData')/guest-files/<owner inbox>/<offer id>/<name>`.
  - Uploads: `…/guest-uploads/<owner inbox>/<upload id>/` with `state.json`.
  
  Leave and revoke delete both for that owner. Upload folders older than 24 hours are swept at launch.
- File bytes never cross IPC as a whole. The renderer gets a `conduit-guest-file://<owner>/<offer>` URL served by a protocol handler that reads only from that owner's `guest-files` folder. The renderer hands picked files to main by path (Attach dialog or drop) or as a pasted blob of at most 16 MB.
- No `guest.push` and no relay calls. A guest reply notifies when its `guest.done` or `guest.prompt` arrives for this device's turn and the chat isn't focused. It uses the same rule and sound as an owner chat (`state/notifications.ts`). A click opens the guest app at that chat. It notifies only for owners whose `features` holds `"push"`, the same switch the phone has: the owner agreed to notifications for their guests.
- A Settings row "Notifications" per owner turns these on and off. It is on by default on desktop, since it costs nothing outside the app.
- Branch `claude/project-thread-g52zra` (restarted from main), one PR. Its Feature map section names "Guest access" and links the app PR that updates the entry's Desktop app line. No Co-Authored-By or AI attribution lines in commits.
- Checks after every task: `pnpm typecheck` and `pnpm test` (the touched files at least). Run `pnpm build` before the PR.

## Review Focus

1. **The app quits halfway through an upload.** On the next send, only `missing` chunks go. Test in Task 2: `resumes from attach missing after a restart`.
2. **Digest mismatch.** Nothing is kept, and the row says "This file couldn't be opened.". Test in Task 2: `keeps nothing when the digest differs`.
3. **The protocol handler is asked for a path outside the owner's folder** (`..`, another owner, a symlink). It refuses with 404 and reads nothing. Test in Task 2: `guest file urls never leave the owner folder`.
4. **A notification for a chat in a window that's focused on it.** No notification is shown, as for owner chats. Test in Task 4: `does not notify for the focused guest chat`.
5. **An owner without `features`.** There's no Attach, no paste of files, no drop, no mic and no Notifications row. Test in Task 3: `keeps the text composer without features`.

---

### Task 1: Protocol v3 in `guestSession.ts`, checked against the vectors

**Files:**
- Modify: `src/main/guestSession.ts`, `src/main/guestAccess.ts` (`features`, bot `avatar`), `src/main/guestJoin.ts`, `src/shared/guestTypes.ts` (`GuestFileRow`, `GuestCardsRow`, and message `files`, `cards` and `missingPictures`), `test/fixtures/guest_vectors.json` (copied from notifier main)
- Test: `test/guestFiles.test.ts`

**Interfaces:**
- Produces:
  - `uploadChunk(owner, {upload, name, size, sha256, i, of, data})`
  - `attach(owner, upload) -> {stored, size, name} | {missing: number[]}`
  - `fileWindow(owner, offer, from) -> {head, chunks: Map<number, Buffer>}`
  - `send(owner, chat, bot, text, retryOf, files, voice)`
  
  The body shapes and key order are the vectors'.

- [ ] **Step 1: Write the failing tests.** These mirror the phone's Task 1 tests on the same vectors: an upload chunk, an attach, a file request with its two chunks, a send with a file and a voice message, a done whose last part carries files and cards, and a vault record from stage 2 that still loads.
- [ ] **Step 2: Run** `pnpm vitest run test/guestFiles.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4: Run** it and `pnpm typecheck`. Expected: PASS.
- [ ] **Step 5:** Commit "Guest access: protocol v3 bodies for files and cards".

### Task 2: Uploads, downloads and the file protocol

**Files:**
- Create: `src/main/guestUploads.ts`, `src/main/guestDownloads.ts`
- Modify: `src/main/guestService.ts` (IPC: `guestStage`, `guestUnstage`, `guestFetch`, `guestFileUrl`; the `conduit-guest-file` protocol), `src/preload/index.ts`
- Test: `test/guestUploads.test.ts`, `test/guestDownloads.test.ts`

These are the phone's Tasks 2 and 3 with the same tests, renamed for vitest:
- `stages, hashes and refuses past 16 MB`
- `sends every chunk then attaches`
- `resumes from attach missing after a restart`
- `fails an item with its refusal code`
- `sweeps folders older than a day`
- `joins three windows and checks the digest`
- `keeps nothing when the digest differs`
- `says no longer available for gone and not_yours`
- `asks from the first gap`
- `guest file urls never leave the owner folder`

- [ ] Write them failing, run them, implement, run them with `pnpm typecheck`, then commit "Guest access: guests upload and fetch files on desktop".

### Task 3: The chat and the composer

**Files:**
- Modify: `src/renderer/src/components/guest/GuestChat.tsx`. Files: pictures inline, files as rows that open in `FileViewer`, and audio with the transcript's player. Cards: `BoardView` from `boardFrom('conduit_show', cards, null)`, with `onFollowUp` sending as the guest. Also a placeholder per missing picture.
- Modify: `src/renderer/src/components/guest/GuestBotFaces.tsx` (bot pictures by offer and revision).
- Modify: the guest composer. Use the shared `Composer` with `canAttach` only when the owner has `"files"`. `checkAttachments` caps the send at 10 files and 16 MB each. The mic sends a voice message with no words (`voice.words` is left out, and the owner transcribes it).
- Modify: `src/renderer/src/state/guestApp.ts`, `src/renderer/src/state/guestCopy.ts`
- Test: `test/guestChatMedia.test.tsx`
  - `keeps the text composer without features`
  - `shows attach and mic with files`
  - `sends a card follow-up as a message`
  - `draws a placeholder per missing picture`
  - `holds send while a file is still staging`
  - `shows a bot picture once fetched and the starter face before`

- [ ] Write them failing, run them, implement, run them with `pnpm typecheck`, then commit "Guest access: desktop guests send and see pictures, files, voice messages and cards".

### Task 4: Notifications, strings, map line

**Files:**
- Modify: `src/renderer/src/state/notifications.ts` (a guest turn event notifies like a chat turn: title = the bot's name, body = the reply's first line or the question), `src/renderer/src/components/guest/GuestApp.tsx` (the Settings row "Notifications" per owner with `"push"`, captioned "Get a notification for replies and questions from {bot names}.", and opening a chat from a notification click), `src/shared/strings.json` (every new string in 14 languages, gender-neutral)
- Test: `test/guestNotifications.test.ts`
  - `notifies when a guest reply finishes in a chat that isn't focused`
  - `does not notify for the focused guest chat`
  - `does not notify with the switch off or without push`
  - `a click opens the guest chat`

- [ ] Write them failing, run them, implement, then run `pnpm typecheck`, `pnpm test` and `pnpm build`. Expected: all pass.
- [ ] Commit "Guest access: desktop guests get notifications; strings".
- [ ] In the PR, the Feature map section names "Guest access" and links the app PR, which sets the entry's Desktop app line to has it (this PR).

---

## Builder's calls made in this plan (change any)

- Desktop notifications come from the lane the app already reads. There's no relay pairing and no `guest.push`, because the relay sends only to iPhones and the desktop runs in the tray anyway.
- Desktop voice messages go without words, and the owner's Hermes transcribes them, as the plugin plan says.
- Notifications default to on for desktop guests (local only) and off on the phone (a relay pairing the guest turns on).
