# Conduit for desktop

[![Download](https://img.shields.io/github/v/release/kaishi00/hermes-conduit-desktop?label=Download&color=blue)](https://github.com/kaishi00/hermes-conduit-desktop/releases/latest)
[![iPhone app](https://img.shields.io/badge/iPhone-Hermes_Conduit-blue)](https://github.com/kaishi00/hermes-conduit)
[![Website](https://img.shields.io/badge/Website-hermesconduit.app-blue)](https://hermesconduit.app)
[![Ko-fi](https://ko-fi.com/img/githubbutton_sm.svg)](https://ko-fi.com/agrias)

Conduit for Mac, Windows and Linux: a desktop client for
[Hermes Agent](https://github.com/NousResearch/hermes-agent), from the makers
of the [Conduit](https://github.com/kaishi00/hermes-conduit) iPhone app. It
talks to the same Hermes dashboard and the same
[Conduit plugin](https://github.com/kaishi00/hermes-conduit-notifier) the
phone does.

![Conduit for desktop: the Chats list beside a chat with Hermes](docs/media/chats.webp)

Your chats, bots, group chats and Needs you (approvals and questions), in a
window of their own. Send pictures and files (attach, paste or drop them,
or take a screenshot of part of the screen or a window from the message box,
and click one to preview it before it goes); several pictures in a message
show as one mosaic, and open full screen with arrows, a strip of thumbnails
and a grid of all of them,
pop a chat or a bot out into its own window (right-click it and choose
**Open in New Window**; it opens there again after you quit and reopen
Conduit), ask from anywhere with Quick Ask, call your bot with the phone's voice modes (or from anywhere, in a small window,
with keys you pick in Settings), and keep several Hermes hosts
side by side. Close the window and Conduit stays in the tray (the menu bar
on the Mac, where Settings > Windows & startup can hide its icon), so approvals and finished replies still reach you as
notifications, and its icon (the taskbar button on Windows, the Dock on the
Mac, the launcher on Linux) counts the chats waiting on you, or only what Needs you holds, with or without what Pulse has that's urgent or due, as
Settings > Notifications > App icon badge picks. In the rail, Bots and Chats wear a dot while something there is unread, and
Tasks an amber one while a task is blocked and waits on you. Settings > Windows & startup > Open at Sign-In starts it there with your
computer, with no window (the Microsoft Store's copy is turned on in Windows'
Startup apps). It speaks the iPhone app's thirteen languages.

Settings > Voice > Dictation keeps your own names and terms and the corrections
speech to text should make. They live on your Hermes, so your phone, this
computer and Hermes' own speech to text share them; edits made on one device
are sent as individual word and correction changes (plugin 0.319 or later), so
deleting or rewriting one entry here never replaces another device's changes.
This computer keeps a copy for when Hermes is out of reach, and only sends the
changes you made when it reconnects. Older plugins still take the whole list on
save.

**Live Pages** are pages your bot publishes and keeps updating (a tracker, a
checklist, a calculator, a dashboard of whatever you follow), with the
plugin's `conduit_page_publish` tool: ask for one and it shows in the reply,
and in the Live Pages section of the rail, which lists the pages of every
profile, bot and combined dashboard, as a gallery or a compact list. A page can save entries on your Hermes
host through `window.hermes.storage` so they're available on your phone. A page
that doesn't use storage won't remember your entries. Each publish is a version
you can go back and look at. The section appears once a Hermes in reach has
plugin 0.244 or later, and unpins like any other.

Settings > Browser & this computer > Control from Hermes lets bots you pick drive this computer
(see the screen, click and type) from wherever their Hermes runs, through
the plugin's `conduit_user_computer` tool. It's off until you turn it on,
which downloads trycua's cua-driver (the driver Hermes' own computer use runs)
into Conduit's data folder. A bot is picked on its own dashboard, so a bot
of the same name on another Hermes asks nothing until you pick it there; each
chat asks you first, naming the Hermes that asks, and while a bot is in
control a bar on top of your screen says so, with Stop (Ctrl+Alt+Shift+S, or
⌘⌥⇧S on the Mac). Windows and the Mac; plugin 0.203 or later. On a Mac the
first use asks for Accessibility and Screen Recording for Cua Driver, the
driver's own app, which Conduit opens from its data folder (nothing goes in
/Applications) and quits when Conduit does.

Settings > Browser & this computer > Run on this computer lets bots you pick,
on a Hermes on another computer, run commands and read, write and search
files on this one, over Conduit's own connection, with no SSH back to it.
It's Hermes' "Execution on this computer": Hermes 1.0.3 or later gives those
bots' `terminal`, `read_file`, `write_file`, `patch` and `search_files` a
`device="user"` choice, and Conduit runs each call. It's off until you turn
it on and tick a bot (per dashboard); each chat asks you first (Allow Once,
Allow in This Chat or Don't Allow), Hermes' own approvals still apply, and
Stop there takes every chat's permission back and ends what's running.
Commands run as you with bash (Git Bash on Windows, from Git for Windows),
and the step shows "On this computer" in the chat. Once Control from
Hermes' driver is downloaded, those bots' `computer_use` can see and use the
screen too, through that driver: the same bar shows who, and its Stop ends
that and every chat's permission.

The side panel's **Browser** is a browser you and your bot share: real
pages with tabs, an address bar and sign-ins that stay, beside the chat or
in a window of its own. Each bot keeps its own tabs and sign-ins. Browse in
it yourself, with or without your bot; your bot opens pages there (another
page of a site it has open loads in that site's tab) and reads the one on
screen with Hermes' own in-app browser tools, and a message you
send goes with the page you're on and what you selected on it (the composer's
Viewing chip; plugin 0.209 or later), so "what does this mean?" needs no
link. Right-click a page to ask about a selection, a link or a picture.

Your bot uses the page too: it clicks, types and scrolls where you can watch,
with a pointer that carries its name. It can upload a file it has into a page,
straight into the file field or into the picker a button opens, with no
picker left for you to answer (Conduit copies the file down from your Hermes
first). Your own input always comes first: use
the page and the bot stops where it is, and **Pause** above the page holds it
until you let it go on. It never reads or types into a password or card
field. Before it presses anything that buys, sends or deletes, Conduit holds
the press and asks you in the chat: allow once, for this chat, always on that
site, or deny. That check is the app's, not an instruction to the bot.
**Settings > Browser & this computer** sets how much is asked for each bot (buying, sending
and deleting; everything it presses; or nothing), lists the sites you
always allowed, and clears a bot's browsing data. Saved sign-ins come from
Hermes' vault (Settings > Passwords & logins): the bot fills one in without
ever seeing it, and the key button in the browser's bar fills yours. A fill
never signs in for you.

**Conduit Studio** is where you direct a video your agents make. It's the
clapperboard on the rail; if you don't make videos, turn it off in Settings
> Browser & this computer and none of it runs (Studio's home says so too).
It takes scenes in code (React, HTML or canvas, in a folder of yours) and
video clips (footage, or shots you or they generate; Scenes… adds clips and
the music). The **Stage** plays a scene live and shows each save, or each
regenerated clip, within a second; pause on a frame, click a thing or drag
around a region, and say what should change. The **Cut** is the whole film,
rendered by Studio from each saved version: the Working Cut (newest of every
scene, each one numbered, so you and your agents mean the same version), the Approved Cut and passes you save to compare. Mark a range on the
Cut or the music (its beats show on the music lane, and a range snaps to
them; hold Alt to place it freely), pin what must stay as it is, or park a
moment to look at later. Studio flips, crops, moves, retimes, shakes and
dips a scene and lays pictures over it itself, so agents change numbers in
the plan rather than make a clip again, and it mixes sounds under the Cut
with the music. Changes gather in **Your changes** and go to the agent together, as
one set it works out as a whole, or one at a time with Send now. Agents put
finished pictures, clips and sounds on the production's **shelf**, where you
review them, approve them, ask for changes or turn them down, and a newer
version never replaces one you approved. What you make elsewhere goes there
too: drop or paste it anywhere in Studio, use Add your own… on the shelf, or
put it in the production's Inbox folder. When an agent needs something it
can't make, it leaves a needed slot with the prompt to copy; drop your file
on it and the agent is told.

Any agent that speaks MCP joins: Studio's home screen copies an MCP server
entry to paste into Claude Code, Claude Desktop or another client (no Node
needed: it runs Conduit's own executable, or on Windows Node when it's
installed; copy it again after removing or switching that Node). Claude Code sessions hear your
changes the moment you send them; other clients pick them up on their next
turn. Studio can also start Claude Code or Codex itself in the production's
folder (Bring in an agent): Claude Code runs on your own Claude sign-in,
edits only inside that folder and runs no commands, and both hear your
changes at once and pick up where they left off after a restart. **Agents in Room**
sets which agent a production opens on, their order, and the ones to hide;
your phone's Studio shares it, and hiding deletes nothing. Renders need FFmpeg on the computer (`winget install Gyan.FFmpeg`,
`brew install ffmpeg`, or your package manager).

Right-click a chat to archive it; open **Filter > Archived** to search,
restore or permanently delete archived chats.

It works on its own: you don't need the iPhone app. Your chats live in your
Hermes, so they're the same on the phone, the desktop and Hermes' own
dashboard.

## Download

| | |
|---|---|
| **Mac** (Apple silicon and Intel, macOS 13 Ventura or later) | [Conduit-mac.dmg](https://github.com/kaishi00/hermes-conduit-desktop/releases/latest/download/Conduit-mac.dmg) |
| **Windows** (10 and 11, x64 and Arm) | [Conduit-Setup.exe](https://github.com/kaishi00/hermes-conduit-desktop/releases/latest/download/Conduit-Setup.exe) |
| **Linux** (x64) | [Conduit-linux-x86_64.AppImage](https://github.com/kaishi00/hermes-conduit-desktop/releases/latest/download/Conduit-linux-x86_64.AppImage) |
| **Linux** (Arm64) | [Conduit-linux-arm64.AppImage](https://github.com/kaishi00/hermes-conduit-desktop/releases/latest/download/Conduit-linux-arm64.AppImage) |

Every release and what changed in it are on the
[Releases page](https://github.com/kaishi00/hermes-conduit-desktop/releases).

## Install

**Mac.** Open the dmg and drag Conduit into Applications. The app is signed
and notarized by Apple, so it opens without a warning. The first time you
dictate or send a voice message, macOS asks for the microphone.

**Windows.** Run Conduit-Setup.exe. It installs for your account only, with
no administrator prompt, and opens Conduit when it's done. The installer
isn't code-signed yet, so Windows may say "Windows protected your PC": click
**More info**, then **Run anyway**. With Smart App Control turned on, Windows
may block it outright; a signed copy from the Microsoft Store is on its way.

**Linux.** Make the AppImage executable (`chmod +x Conduit-linux-x86_64.AppImage`
or `chmod +x Conduit-linux-arm64.AppImage`) and run it as your normal user.
AppImages newer than 1.2.3 include a static runtime, so Ubuntu 24.04 and later don't need
`libfuse.so.2`. If FUSE mounting is unavailable, run
`./Conduit-linux-x86_64.AppImage --appimage-extract-and-run` (use the Arm64
filename on Arm). This uses temporary disk space on each launch.

Extraction only solves mounting errors. For systems such as **Ubuntu 24.04+**
that restrict the user namespaces Electron needs, use the native package
when available in your release: `sudo apt install ./Conduit-linux-amd64.deb`
(or `./Conduit-linux-arm64.deb` on Arm). Launch Conduit from the app menu
as your regular user. The package supplies an AppArmor profile specific to
`/opt/Conduit/conduit-desktop`. Don't disable the sandbox or relax system-wide
AppArmor settings. Install each newer `.deb` the same way; only AppImages
self-update on Linux. If you normally extract on launch, you may need to
repeat the extract-and-run command after an update.

## Connect to your Hermes

**Classic calls for family guests.** In Shared bots choose a bot, click Call,
then confirm. No dashboard sign-in or provider subscription is required. The
guest host must support Classic. Use an installed local system voice and an
offline Vosk speech model (download one when prompted; this is the same
model used for wake phrases). If no local voice is available, use text chat.
Only text goes to the shared bot. The person running it can read that text,
including in Private chats. Mute pauses the microphone, Interrupt skips
playback, and End call, or saying "hang up", returns to chat. Use Stop to cancel a running turn.

**Live calls for family guests.** When a bot's owner turns on Live calls
(Settings > Multiplayer > Guests, or while sharing the bot), its guests also see
Live call. The owner's Hermes makes a GPT-Live call on its own OpenAI API key,
which OpenAI bills by the minute; the key never reaches the guest. What the
guest asks runs as their own chat message, with the usual permissions and
buttons for anything that needs an OK. Saying
"hang up" or taking back access ends the call.

![Bots in Conduit for desktop](docs/media/bots.webp)

**New to workstreams?** [Understanding Bot Mode](https://github.com/kaishi00/hermes-conduit/blob/main/docs/UNDERSTANDING_BOT_MODE.md) explains what they are, how they differ from Hermes' own delegation, and when to use which.

Conduit talks to the web dashboard that comes with
[Hermes Agent](https://github.com/NousResearch/hermes-agent)
(`hermes dashboard`, port 9119 by default). There's no Conduit server to
install.

1. Enter the dashboard's address, the same one the iPhone app uses: a
   Tailscale name, an address on your Wi-Fi such as `192.168.1.20:9119`, or
   your own domain.
2. Sign in the way your dashboard asks: user name and password, a session
   token, browser sign-in for a dashboard offering native PKCE (including
   Pocket ID passkeys), or nothing for a dashboard without its sign-in gate.
   Browser sign-in opens the system browser and returns to Conduit via a
   temporary loopback address. It requires HTTPS except for a local dashboard.
   Proxy headers cannot be sent by the browser: its sign-in page must be
   accessible without them.
   For other sign-in methods behind Cloudflare Access or another proxy,
   enter its service token or headers under **Behind Cloudflare Access or another proxy?**
   A proxy that asks for a client certificate (mTLS: Caddy's or nginx's
   client auth, Traefik, a company gateway) takes one there too: choose
   **Choose Certificate…** and pick a `.p12` or `.pfx` file, or a PEM
   certificate with its key. Conduit presents it only to that dashboard's
   address, over HTTPS, and keeps it encrypted with the sign-in. Browser
   sign-in's system browser uses the certificates installed on the computer
   instead.
   A dashboard behind a login page of its own (oauth2-proxy, Google IAP,
   Authelia, Cloudflare Access without a service token), or an older Hermes
   that only signs in on its own page, offers **Open Sign-In Page**: you sign
   in on that page in a Conduit window, as on the phone, and Conduit keeps the
   sign-in. If the page's session runs out, Conduit asks you to sign in again.
3. Already signed in on the iPhone? Choose **Pair with your iPhone** instead,
   then in Conduit on the phone open Settings > Connection > Pair a Computer
   and scan the code.
4. On Hermes Cloud? Choose **Sign in with Hermes Cloud**, sign in with your
   Nous account in the browser, and pick an agent from the list: there's no
   address to type and no sign-in per agent. Conduit signs in to Nous Portal
   the way Hermes Desktop does, and asks the portal for each agent's sign-in
   as it needs one. **Sign out of Hermes Cloud** on that screen forgets the
   portal sign-in on this computer.

Conduit remembers the sign-in, with its password or token encrypted by the
Mac's Keychain or Windows' own encryption. Add more Hermes hosts with
**Add another Hermes…** in Settings > Connection.

Each Hermes can also have a window of its own, with the whole app on it:
choose **New Window** in the tray or press Ctrl+Shift+N (Cmd+Shift+N on a
Mac), then the window button beside a Hermes in the list. Conduit keeps up to
twelve Hermes connected at once, and the windows open again where they were
after you quit, as chat windows do. Quick Ask and the Live Call shortcuts go to
the Hermes of the window you used last.

The free [Conduit plugin](https://github.com/kaishi00/hermes-conduit-notifier)
on your Hermes host adds notifications, live voice calls, Pulse and the rest
of Conduit's features. Install it with
`hermes plugins install kaishi00/hermes-conduit-notifier --enable`, then
restart Hermes. Settings > Conduit plugin shows its version and updates it,
and with combined dashboards it lists theirs too, with Update All. The
iPhone app's
[Connecting](https://github.com/kaishi00/hermes-conduit#connecting) guide
covers Tailscale, Docker and setting up a dashboard by hand.

## Updates

Except for native Linux packages such as `.deb`, Conduit updates itself.
It checks for a new version when it opens and every
few hours, downloads it in the background and installs it the next time you
quit. To install it right away, choose **Restart to Update** in Settings >
Updates or in the tray menu. A dot on the Settings button in the left rail
shows while an update waits for that restart. Settings > Updates also shows
the version you have and the one available, for Conduit and for Hermes, and
has **Check for Updates**; turn off **Install updates automatically** to
download each update yourself.

On a Mac, a copy kept on another drive than macOS (an external one, say)
checks for updates but doesn't install them: there macOS's updater deletes
the app before it copies the new one, and could leave you with none.
Settings > Updates links the new version to download; quit Conduit and drag
it over the old copy.

The Microsoft Store's copy is updated by the Store.

## Run it from source

You need Node 22 and pnpm 10.

    pnpm install
    pnpm dev

On Linux, after `pnpm install`, install a launcher for this source checkout:

    pnpm install:linux-desktop

Search for **Conduit** in the application menu. The launcher uses this
checkout's built app and Electron, so keep the checkout and its dependencies
where they are, and run `pnpm build` after changing the source. This is
separate from `pnpm dev`, which runs the development server.
Both use the same Conduit app data and single-instance lock: if one is
already running, launching the other brings that window forward instead.

The launcher is installed under `$XDG_DATA_HOME/applications` (normally
`~/.local/share/applications`). It refuses to replace or shadow another
launcher with the same desktop ID, including one for a different checkout.
If an update changes Conduit's desktop ID, remove the old source launcher
and update its URI handler before running the installer again.

The installer prints an optional `xdg-mime` command to make this source
build the handler for `conduit://` links; the installer itself does not
change the default handler. Electron may also register a handler when the
app starts.

## Checks

    pnpm typecheck
    pnpm test
    pnpm build

`test/live` runs a real turn against a dashboard and is skipped unless you
point it at one:

    CONDUIT_LIVE_URL=http://127.0.0.1:9119 pnpm test test/live

(add `CONDUIT_LIVE_USER` and `CONDUIT_LIVE_PASSWORD`, or `CONDUIT_LIVE_TOKEN`,
for a dashboard that asks for a sign-in).

## Website demo

`src/renderer/demo` is the app as a web page, for
[hermesconduit.app/demo](https://hermesconduit.app/demo/): the same screens,
over a pretend Hermes that lives in the page instead of a dashboard.

    pnpm build:demo     # out/demo
    pnpm test:demo      # clicks through it in Chromium (scripts/demo-smoke.mjs)

- `bridge.ts` is the demo's `window.conduit`. The members it answers are typed
  against the preload's API; the rest (updates, hotkeys, windows, sign-in)
  answer as an app with nothing set.
- `hermes.ts` answers the gateway calls and dashboard routes from `data.ts`
  (four bots, their chats, the task board, scheduled jobs, Pulse cards and
  shared links). A route it doesn't know answers 404, as a dashboard without
  it does, so that feature just doesn't show.
- `scripts.ts` holds the replies: a typed message picks one by its words, and
  it streams as the gateway's own events. No model runs and nothing leaves the
  page.
- A call hears a made-up caller (`microphone.ts`) instead of the visitor's
  microphone, and the browser reads the replies aloud.

`test/demo.test.ts` reads the demo's answers through the app's own parsers,
and CI's Website demo job builds and clicks through it, so a change to what
the app expects that the demo misses fails here, not on the website. To show
a screen the demo leaves empty, add its route to `hermes.ts` and its data to
`data.ts`. The website takes the demo from each published release
(hermes-conduit-website's `scripts/update-demo.sh`).

## Packages

    pnpm package

builds an installer for the platform you're on, in `release/`. CI builds the
Windows installer, the Mac dmg and Linux AppImage and .deb, unsigned, for every
pull request that changes code or configuration (docs-only PRs skip CI).

The screenshots in `docs/media/` come from a demo Hermes with a scripted
model (the iPhone app's `scripts/app-store/start-demo-hermes.sh`), not a real
account.

## Releasing

A `v*` tag matching `package.json`'s version (`v1.0.0` for `1.0.0`) runs
`.github/workflows/release.yml`: it builds the Mac dmg and zip (signed with
the Developer ID and notarized), the Windows installer (unsigned) and the
Linux AppImages and .deb packages (x64 and Arm64) onto a draft GitHub release, and the Microsoft Store package
as a workflow artifact to upload to Partner Center, which signs it.
Publishing the draft releases it. A manual run of the workflow from main
with publish checked does the same without a tag (GitHub makes the tag when
the draft is published); mark a beta's release as a pre-release.

Installed copies update from the newest published release
(`src/main/updates.ts`, electron-updater). A beta gets newer betas and
releases; a release only releases.

## How it's put together

- `src/main`: the Electron main process. It owns the connection to Hermes
  (`connection.ts`), signs in (`auth.ts`, and `browserSignIn.ts` for a
  dashboard behind a login page) and keeps the sign-in (`store.ts`). The window never sees a password, cookie or token.
  The shared browser's pages live here too (`sharedBrowser.ts`), one native
  page per tab laid over the panel's page area, so a page stays as it is
  when the chat changes or the browser moves to its own window; Hermes'
  requests for it are answered here (`sharedBrowserApp.ts`). The bot's
  clicks and keys go in as real input (`sharedBrowserHands.ts`, finding
  what to press with Hermes' own engine, `src/vendor/hermes-preview-act`),
  and its uploads through the tab's DevTools protocol (`sharedBrowserFiles.ts`);
  `sharedBrowserGuard.ts` decides what is held for your say before it's
  pressed, and `sharedBrowserVault.ts` carries a vault fill to the one page
  it was pinned to.
- `src/preload`: the small API the window gets (`window.conduit`).
- `src/renderer`: the window, in React. `state/` turns Hermes' events into
  the transcript and the chat list; `components/` draws them.
- `src/shared/i18n.ts` and `strings.json`: every word on screen, in each
  language. The English text is the key. `scripts/import-ios-strings.mjs`
  copies the iPhone app's translations in wherever both apps say the same
  thing, and `test/strings.test.ts` fails on a key missing a language.
- `src/vendor/hermes-shared`: Hermes' own gateway client and wire types,
  copied unchanged under its MIT license (see `UPSTREAM.md` there).
- `src/renderer/src/plugins`: Hermes Desktop plugins, run in Conduit's
  window: the kit a plugin imports (`sdk.tsx`), and where each kind of piece
  it adds is drawn. `src/vendor/hermes-ui`: Hermes Desktop's own controls,
  which that kit hands a plugin, copied unchanged under its MIT license (see
  `UPSTREAM.md` there). `test/hermesKit.test.ts` lists what Hermes' kit has
  and Conduit's doesn't yet.
- `src/main/studio`: Conduit Studio. A production is a folder with a
  `.conduit-studio` folder in it (`production.ts`); scenes render in an
  offscreen window (`render.ts`) and FFmpeg assembles the Cut on exact frames
  (`media.ts`). Agents reach it through a local MCP server on 127.0.0.1
  behind a key (`server.ts`) and the stdio bridge `resources/studio-mcp.js`,
  which Windows runs under Node when installed, else through
  `resources/studio-mcp.cmd`, since the Codex app's Work chats drop a
  config's env (`bridgeLaunch.ts`).
  Its window is `src/renderer/src/studio`, with its own preload
  (`src/preload/studio.ts`).

As in the phone app, logic that both apps need goes in the Conduit plugin,
and this app draws what it sends.

## More from Conduit

- [Hermes Conduit](https://github.com/kaishi00/hermes-conduit): the iPhone, iPad and Apple Watch app, on the [App Store](https://apps.apple.com/us/app/hermes-conduit/id6790977764)
- [Hermes Conduit Notifier](https://github.com/kaishi00/hermes-conduit-notifier): the plugin for your Hermes host
- Website: [hermesconduit.app](https://hermesconduit.app)
- Bug reports: [GitHub issues](https://github.com/kaishi00/hermes-conduit-desktop/issues)
- Support the project on [Ko-fi](https://ko-fi.com/agrias)

## License

MIT. The Bot's Screen viewer bundles [noVNC](https://github.com/novnc/noVNC)'s RFB client, under the MPL-2.0.
