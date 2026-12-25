# Guest access, stage 2: text guests (desktop) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Conduit for desktop gets both sides of stage 2 and works alone as either. An owner shares a bot and manages guests, including the "Can run commands and schedule jobs" switch. A person with no Hermes pastes or opens an invite, joins, and chats with the shared bots by text, with the same guarantees as the phone: replies placed by `n`, Recover and Reconnect, never shown finished until the close says so.

**Architecture:** The same split as the phone's plan. **Owner:** `state/guests.ts` over the plugin's `/guests` routes, like `state/roomLinks.ts`. **Guest:** the main process holds the keys and talks to the rooms mailbox, as `pairing.ts`/`pairCrypto.ts` do for phone sign-in. `main/roomEnvelope.ts` ports `room_envelope.py`, and `main/guestMailbox.ts` makes the signed calls. `main/guestSession.ts` runs one reader per owner and keeps each owner's record in the store through `safeStorage`. It sends the renderer opened envelopes and request answers over IPC. The renderer's `state/guestTranscript.ts` is the pure reducer that places a reply (the same cases as the phone's `GuestTranscript`). The guest app is a phase of `App.tsx`, beside sign-in.

**Tech Stack:** Electron, TypeScript, React, `node:crypto` (X25519, Ed25519, ChaCha20-Poly1305, HKDF, SHA-256), vitest. Strings in `src/shared/strings.json` (14 languages).

**Spec:** Claude Doc "Guest access to shared bots", https://claude.ai/artifact/Dd6L8Hhb9eLtvv5okLNVAR (Eric approved 2026-12-18, rev 30), stage 2. Mockups: https://claude.ai/artifact/4dpXMwaJ781Wp1bQppcUr2. The phone's plan, `hermes-conduit/docs/superpowers/plans/2026-12-19-guest-access-stage-2-app.md`, is the reference for copy, codes, times and rules. This plan names its tasks where they match and says only what differs. The wire protocol is the merged plugin (notifier `guest_protocol.py`, `guest_handlers.py`, `room_envelope.py`, `room_mailbox.py`, `dashboard/api/guests.py`).

## Global Constraints

- Every line of the phone plan's Global Constraints applies here, with these swaps: strings go in `src/shared/strings.json` in 14 languages (`test/strings.test.ts`); secrets go in the store through Electron `safeStorage` (`src/main/store.ts`), never in `localStorage`; keys never leave the main process. The renderer sees only bots, chats, pages and opened turn bodies.
- The phone plan's Task 1 (plugin capability and `guest_vectors.json`) merges first. Copy the fixture to `test/fixtures/guest_vectors.json`, with its notifier commit in `test/fixtures/README.md`.
- Desktop guests get the invite by paste or by opening the `conduit://guest#…` link (the OS hands it to the app). A webcam scanner is out.
- Where `safeStorage` isn't available (some Linux setups), Join as guest is refused with "This computer can't keep your guest sign-in safe, so guest access isn't available here." The record is never kept in the clear.
- Branch `claude/project-thread-g52zra` (restarted from main), one PR. Its Feature map section names "Guest access" and links the app PR that flips the entry's Desktop app line. No Co-Authored-By or AI attribution lines in commits.
- Checks after every task: `pnpm typecheck`, `pnpm test` (the touched files at least), and `pnpm build` before the PR.

## Review Focus

1. **The app quits or the computer sleeps mid-reply.** On wake or relaunch, the reader resumes from the saved cursor, and an open turn with nothing for 20 s gets a sync, not a resend. Test in Task 3 (`resumes an open turn with a sync after relaunch`).
2. **Two windows show the same guest chat.** Both get the same transcript from the main process, a turn's Send/Stop is one action, and an approval answered in one closes in both. Test in Task 4 (`a second window sees the same reply and the answered prompt`).
3. **Revoked while the app is closed.** Only that owner's record and chats are wiped. Test in Task 3 (`revoked wipes only that owner`).
4. **Done parts out of order.** Test in Task 4 (`done parts out of order replace streamed text`).
5. **An invite link opened while the app runs as an owner.** It opens the guest join over the owner's app, and the owner's dashboard is untouched. Test in Task 5 (`a guest link opens join beside a signed-in owner`).

---

### Task 1: `roomEnvelope.ts` and the mailbox signer

**Files:**
- Create: `src/main/roomEnvelope.ts`, `src/main/mailboxSigner.ts`, `test/fixtures/guest_vectors.json`
- Modify: `src/main/pairing.ts`/`phoneSignIn.ts` (use `mailboxSigner.ts` where they sign mailbox calls today; behavior unchanged)
- Test: `test/roomEnvelope.test.ts`, `test/mailboxSigner.test.ts`, the existing pairing tests stay green

**Interfaces:**
- Produces: `type GuestKeys = { signPrivate, signPublic, sealPrivate, sealPublic: string /* b64u raw */; inbox: string }`; `newGuestKeys(): GuestKeys`; `inboxId(signPublic: Buffer): string`; `seal(opts: { body: object; kind; id; link: string; from: GuestKeys; toSign: Buffer; toSeal: Buffer; at: number; ephemeral?: KeyObject; nonce?: Buffer }): Buffer`; `open(data: Buffer, keys: GuestKeys, senderSign: Buffer | null, now?: number): Opened`; `class EnvelopeError extends Error { code: 'malformed' | 'too_large' | 'not_for_me' | 'wrong_sender' | 'bad_signature' | 'bad_seal' | 'stale' }`; `mailboxAuthorization(signPrivate: KeyObject, method, host, target: string, body: Buffer, ts: number, nonce: string): string`.
- `JSON.stringify` keeps insertion order and writes no spaces. Non-ASCII stays unescaped, as Python's `ensure_ascii=False`, so the bodies match the vectors byte for byte. Ed25519 in `node:crypto` is deterministic, so `sig` matches the vector too.

- [ ] **Step 1: Write the failing tests:** `seal matches every vector byte for byte`, `open reads every vector`, `open refusals match their codes`, `inbox is sha256 of the sign key`, `signer matches every mailbox_auth vector`, `too large is refused`.
- [ ] **Step 2: Run** `pnpm vitest run test/roomEnvelope.test.ts test/mailboxSigner.test.ts`. They fail.
- [ ] **Step 3: Implement** both files. The body key is HKDF as `room_envelope._body_key`.
- [ ] **Step 4: Run** them and the pairing tests. They pass.
- [ ] **Step 5: Commit.**

### Task 2: `guestMailbox.ts`, the invite, the kept record, and joining

**Files:**
- Create: `src/main/guestMailbox.ts`, `src/shared/guestInvite.ts`, `src/main/guestAccess.ts`, `src/main/guestJoin.ts`
- Modify: `src/main/store.ts` (a `guestAccess` key, safeStorage-encrypted, one entry per owner inbox)
- Test: `test/guestMailbox.test.ts`, `test/guestInvite.test.ts`, `test/guestJoin.test.ts`

**Interfaces:**
- Mirrors the phone plan's Tasks 3 and 4: the same calls, timeouts, retryable statuses (429, 502, 503, 504, 507, none), invite rules (`conduit://guest#`, `v == 1`, found inside pasted text), record fields, join steps (register, put sender `lane`, save before sending, join body, 60 s wait, one resend after 20 s) and `GuestJoinError` codes (`expired`, `used`, `unknown`, `already_joined`, `unavailable`, `unreachable`, `timed_out`, plus `no_safe_storage`).
- Produces: `guestAccess.list(): GuestAccess[]`, `save(a)`, `remove(ownerInbox)`; `joinAsGuest(invite: GuestInvite, deviceName: string): Promise<GuestAccess>`. The device name is `os.hostname()`.

- [ ] **Step 1: Write the failing tests** named as the phone's (`fetch signs and sends wait`, `send uses bearer and idempotency key`, `clock off from date header`, `retryable statuses`, `invite parses from pasted text`, `invite refuses other versions and bad fields`, `invite parses the vector url`, `join registers puts lane sender and sends join`, `welcome saves the guest`, `refusal codes map and remove the record`, `an expired invite is refused before any call`, `no answer resends the same join once then times out`, `a relaunch finishes a saved join`, `no safe storage refuses join`).
- [ ] **Step 2: Run them.** They fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them.** They pass.
- [ ] **Step 5: Commit.**

### Task 3: `guestSession.ts` and its IPC

**Files:**
- Create: `src/main/guestSession.ts`
- Modify: `src/shared/ipc.ts`, `src/preload/index.ts`, `src/preload/api.d.ts`, `src/main/index.ts` (start a session per kept owner when the app is ready; pause the long poll on `powerMonitor` suspend and resume it on resume)
- Test: `test/guestSession.test.ts`

**Interfaces:**
- Mirrors the phone plan's Task 5: requests by `req` with a 15 s wait and one resend, the refusal codes, ack after handling, the saved cursor and open turns, dropped envelopes that don't open, revoked handling for one owner only, Leave with a 5 s wait, and the local `slash_refused`.
- IPC (renderer → main, invoke): `guest:list` → `{ owners: { inbox, ownerName, guestName, bots }[] }`, `guest:join(inviteText)`, `guest:bots(owner)`, `guest:chats(owner, bot)`, `guest:page(owner, chat, before?)`, `guest:send(owner, chat, bot?, text, retryOf?)` → turn id, `guest:stop(owner, turn)`, `guest:answer(owner, turn, prompt, choice)`, `guest:sync(owner, turn, after)`, `guest:leave(owner)`. Main → renderer (event): `guest:turn(owner, turn, kind, body)` for every opened stream/done/failed/prompt, `guest:revoked(owner, ownerName, botNames)`. A request error rejects with `{ code }`.

- [ ] **Step 1: Write the failing tests:** `requests match answers by req`, `a resent request keeps its req and takes one answer`, `refusal codes surface`, `reader acks after handling and saves cursor`, `an envelope that does not open is acked and dropped`, `revoked wipes only that owner`, `resumes an open turn with a sync after relaunch`, `leave removes the record even with no answer`, `slash text is refused locally`, `suspend pauses the poll and resume reads on`.
- [ ] **Step 2: Run them.** They fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them** and `pnpm typecheck`. They pass.
- [ ] **Step 5: Commit.**

### Task 4: `guestTranscript.ts`

**Files:**
- Create: `src/renderer/src/state/guestTranscript.ts`, `src/renderer/src/state/guestTurns.ts` (a store keyed by owner and turn, fed by `guest:turn`, shared by every window)
- Test: `test/guestTranscript.test.ts`

**Interfaces:**
- Produces: `placeGuest(t: GuestTranscript, kind: string, body: unknown): GuestTranscript` (pure), `needsSync(t, now, lastHeard): boolean`, and `GuestTranscript = { turn; text; tools; prompts; state: 'arriving' | 'checking' | { done: usage } | { failed: code, tools? } | { lost: tools }; lastContiguousN }`. The rules are the phone plan's Task 6, word for word.

- [ ] **Step 1: Write the failing tests**, the phone's cases: `batches place in order of n`, `a gap holds later text and asks for sync`, `a duplicate batch is placed once`, `done parts out of order replace streamed text`, `a done ahead of arrived asks for sync but shows the done text`, `lost lists tools in three states`, `failed with tools on any code`, `silence for 20 s asks for sync`, `prompt is held until answered`, plus `a second window sees the same reply and the answered prompt`.
- [ ] **Step 2: Run them.** They fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them.** They pass.
- [ ] **Step 5: Commit.**

### Task 5: Join as guest, and the guest app

**Files:**
- Create: `src/renderer/src/components/guest/GuestJoin.tsx`, `GuestHome.tsx`, `GuestChat.tsx`, `GuestSettings.tsx`, `GuestRevoked.tsx`
- Modify: `src/renderer/src/components/SignIn.tsx` (Join as guest beside the connect flow, l.47), `src/renderer/src/App.tsx` (a `guest` phase in the switch ~l.511-548 when the store has guest access and no host; with a host too, Settings > Multiplayer > Shared with you opens it), `src/main/index.ts` (route `conduit://guest#…` from the OS, ~l.2421-2429, to `guest:open-invite`), `src/shared/strings.json`
- Test: `test/guestJoin.render.test.tsx`, `test/guestChat.render.test.tsx`, `test/guestPhase.test.ts`

**Interfaces:**
- Consumes: Task 3's IPC and Task 4's store.
- The screens and copy are the phone plan's Tasks 7, 8 and 9, with Paste invite as the main action ("Paste the invite Eric sent you" with a text field and Join) and no scanner. Home is a sidebar with one group per owner ("Shared by Eric", bots, and the chosen bot's chats with "Eric started this"/"You started this") and the chat on the right. The chat reuses the transcript's Markdown rendering (`Transcript.tsx` message body), not its Hermes-only parts. The composer is a text field and Send/Stop, with Enter to send.
- Reply states, refusal copy, approval card (Allow once, Always allow only when offered, Deny), Retry with "Try again anyway?", "Checking on this reply…" with Check again, "Furina is taking a moment…" after 4 s, and Shared chats refreshing on open and every 30 s: as the phone.
- Settings: Appearance (the app's theme setting), Shared with you, Leave (asks first), Join another invite, "Have your own Hermes? You can connect it too.".

- [ ] **Step 1: Write the failing tests:** `guest phase with access and no host`, `the full app wins with a host`, `a guest link opens join beside a signed-in owner`, `join card copy for one and many bots`, `join errors map to copy`, `no safe storage shows its message`, `taking a moment after 4s`, `checking then check again`, `retry asks first when tools ran`, `always allow only when offered`, `leave returns to sign in when last`, `revoked copy for one and many bots`.
- [ ] **Step 2: Run them.** They fail.
- [ ] **Step 3: Implement**, and add the strings in 14 languages.
- [ ] **Step 4: Run them** and `test/strings.test.ts`. They pass.
- [ ] **Step 5: Commit.**

### Task 6: Owner: Share with a guest and Guests in Multiplayer

**Files:**
- Create: `src/renderer/src/state/guests.ts`, `src/renderer/src/components/ShareWithGuest.tsx`, `src/renderer/src/components/OwnerGuests.tsx`
- Modify: `src/renderer/src/components/BotsHome.tsx` (the bot menu ~l.1059: Share with a guest), the bot editor and chat header menus where the phone has it, `src/renderer/src/components/MultiplayerPage.tsx` (a Guests section; the invite screen reuses `InviteSheet`'s QR, l.446), the chat list (Private guests' `private_sessions` left out; "Mei started this" on Shared chats from `chat-authors`), `src/renderer/src/state/settingsIndex.ts` (Guests; Can run commands and schedule jobs), `src/shared/strings.json`
- Test: `test/guests.test.ts`, `test/ownerGuests.render.test.tsx`, `test/settingsIndex.test.ts`

**Interfaces:**
- `state/guests.ts` mirrors the phone's `GuestsClient`: the same routes, fields, `guests` capability gate and error codes.
- The screens and copy are the phone plan's Tasks 10 and 11. That includes the switch **"Can run commands and schedule jobs"**, off by default with its caption; daily limit; Always allowed with Clear; devices with Remove device; Invite another device; Revoke with "Also delete Mei's private chats"; and `run_still_going` with Try again. Every change is a PATCH that puts the old value back with the error's words if it fails.

- [ ] **Step 1: Write the failing tests:** `client requests and parses every route`, `client maps error codes`, `share hidden without capability`, `share copy uses the guest's name`, `commands switch is off by default and patches`, `commands switch reverts when the patch fails`, `revoke run_still_going shows try again`, `revoke sends delete private chats`, `private sessions left out of the chat list`, `started by label from chat authors`, `settings index lists guests and the switch`.
- [ ] **Step 2: Run them.** They fail.
- [ ] **Step 3: Implement**, and add the strings in 14 languages.
- [ ] **Step 4: Run** them, `pnpm typecheck`, `pnpm test` and `pnpm build`. All pass.
- [ ] **Step 5: Commit**, push, and open the PR (Feature map: Guest access, with the app PR that flips its Desktop app line to "has it").
