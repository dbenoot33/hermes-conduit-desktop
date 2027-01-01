# Contributing to Conduit for desktop

Conduit for desktop is the Windows, Mac and Linux client for Hermes Agent.
The iPhone app is [hermes-conduit](https://github.com/kaishi00/hermes-conduit),
and its plugin and push relay are
[hermes-conduit-notifier](https://github.com/kaishi00/hermes-conduit-notifier).
This app follows the phone: logic both apps need goes in the plugin, and
this app draws what it sends.

## Connected features

The same feature lives on the phone and here, so a change to one may need
the other. hermes-conduit's
[docs/FEATURE_MAP.md](https://github.com/kaishi00/hermes-conduit/blob/main/docs/FEATURE_MAP.md)
lists each feature with its siblings, its rulings and its gaps, and each
entry's Desktop app line says whether this app has it: has it or partly
(naming where, a `desktop/` path or a desktop PR), not applicable (the Watch,
CarPlay, widgets and other phone-only features), gap (what's missing) or
unchecked.

1. Before changing a feature, read its entry: the phone's behavior and its
   rulings are the reference.
2. In the PR's Feature map section, name the entries the PR changes. When it
   changes an entry's Desktop app line (a gap closed, a feature added), open
   the hermes-conduit PR that updates the line and link it; that line is left
   out of the map's Checked rule, so the PR changes only that. A change with
   no siblings on the phone (packaging, CI, a desktop-only fix) says "No
   mapped feature" and why.
3. CI fails a PR whose Feature map section names no entry and gives no reason
   (`scripts/check-pr-feature-map.mjs`, run by
   `.github/workflows/pr-feature-map.yml`, again when the description is
   edited).
4. The phone's PRs and the plugin's have a Desktop section that says whether
   this app needs their change: Done (the desktop PR), Not needed (why) or
   Follow-up (an issue here, or the entry whose Desktop app line records the
   gap). A follow-up lands here as its own PR, naming that entry.

CI lists the entries a PR likely touches, picked from its changed paths, in the
summary of the `Feature map section` check, with their **Must preserve** lines:
behavior a change broke, or nearly broke, before. It's a hint: it can name an
entry your change doesn't touch and miss one, and it never fails a PR. With
hermes-conduit checked out beside this repo, you can see it before you push:

    git diff --no-renames --name-only origin/main... | python3 ../hermes-conduit/scripts/affected-features.py --prefix desktop/

A PR that adds something people can do says in its **Discovery** section how
they find it and get to a first success: None and why (a fix, a refactor,
internal work, or what people already have), or Hint, Showcase or Guided and
its guide. The guides are in hermes-conduit's
[docs/guides/](https://github.com/kaishi00/hermes-conduit/blob/main/docs/guides/README.md),
one for both apps: use one that exists, or add it there. This app's side of
a guide stays `planned` until the change is merged here, then a hermes-conduit
PR makes it `available`. The `Feature map section` check warns a PR that moves
a tip, screen or text a guide names.
CI only hints here, and a fix needs no tutorial.

Keep this app compatible with the phone where it's cheap, but a Conduit
feature is never held or narrowed for it (Eric, 2026-11-11).

## Checks

    pnpm typecheck
    pnpm test
    pnpm build

A change to what's on screen, after `pnpm build:demo`:

    pnpm test:demo
    pnpm test:keyboard

## Keyboard and screen reader

Everything the mouse can do, the keyboard can, and what matters is said out
loud once. CI's `pnpm test:keyboard` uses the demo by keyboard alone; add a
step when you add a way through the app.

- **Names.** Every control has one, starting with the words on it. Two that say
  the same (Approve) name what they act on.
- **Focus.** After a close, an answer, a refusal or another section it is
  somewhere real: what opened it, the next thing to do, or the message box.
  Never take it out of a draft. A focused button that turns `disabled` loses
  it: use `HeldButton` while something is sent.
- **Menus and sheets.** Give a menu `role="menu"` and a sheet
  `aria-modal="true"`, and so what covers the window (a file, a page):
  `state/overlayKeys.ts` does the arrows, Tab, Escape's way back and the rest.
  Don't write another one. It keeps Tab to the stops it knows, so text that
  scrolls needs `tabIndex={0}` and a name, or no key reaches it. One that opens
  on something to read has `tabIndex={-1}` and takes the focus itself.
- **Said out loud.** The transcript is no live region. `state/replyAnnouncer.ts`
  says a finished reply once; a card that waits on the user says itself
  (`state/requestArrival.ts`); an error has `role="alert"`. Never announce what
  streams or ticks, a chat's history, a tool's raw output or a secret.
- **Contrast themes.** Windows drops fills and shadows. What only those show
  (on, selected, where a card ends) needs an edge under `forced-colors`.

The checks see what the page offers a screen reader, not what one says. A PR
says it was heard only if someone listened, and with which one.

## Reviews

Two opencode reviewers review every PR, as in the phone's and the plugin's
repos (`.github/workflows/opencode-review.yml`, models in `opencode.json`;
hermes-conduit's feature map entry Review bots has the rulings). GLM-5.3-Flash
reviews first, and the second reviewer (Hy4.1 Flash, then DeepSeek or Beam) runs
only when GLM finds no blockers. A PR that only touches docs and config gets GLM
alone.
The workflow runs main's copy, so a change to it is first exercised by the
review after it merges.

## Fork PRs

Open a PR from a fork as a draft, and mark it ready when you've finished
pushing. The opencode reviews run on a trusted contributor's PR (the list in
`.github/workflows/opencode-review.yml`) once it's ready and on every push
after that, never while it's a draft. Anyone else's fork PR is reviewed after
a maintainer adds the `run-review` label. CI builds every push, once GitHub
no longer asks a maintainer to approve a first-time contributor's runs. The
Mac package waits for that same label, unless you're on the trusted list,
since all the repos share five Mac runners (Eric, 2026-12-23). Adding the
label starts it.

## Review labels

A PR labeled `waiting on contributor` is waiting on its author. Push or comment
on the PR when you've answered it, and a workflow swaps the label for
`waiting on Eric`, so the maintainer knows it's his turn again. Putting
`waiting on contributor` back on takes `waiting on Eric` off. A reply inside a
review thread doesn't count, so also comment on the PR itself or push.
