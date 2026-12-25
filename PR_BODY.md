## Summary

Right-clicking a bot on the Bots list now shows the same menu whichever combined dashboard the bot belongs to. Before, a bot from another combined dashboard (the badged bots mixed into the list) got only its Category items; now it offers Edit Bot, Share with a guest (where its own host keeps guests), Move Earlier and Move Later, Pin/Unpin, Duplicate, Hide and Delete Bot, with every action going to the bot's own dashboard:

- **Pin / Hide** — `ui_meta['hermes-bots']` through the host's kept connection (`writeMeta`, the same compare-and-swap write category filing already used for far bots).
- **Duplicate** — `profiles.create` + avatar + look on the bot's host through `keptRpc`; the free name is read fresh from that host's `profiles.list`.
- **Delete Bot** — `DELETE /api/profiles/<name>` on the bot's host; `src/main/keptHosts.ts` gains a narrow write rule (`keptProfileDeleteWritable`: one profile name, no query or body) so a kept connection can take it.
- **Share with a guest** — offered per host, where that host's plugin reports `guests` (`useKeptGuestHosts` reads each live kept host's capabilities through `keptHttp`); the sheet posts to the bot's host (`guestsClient(dashboardHttp(host))`); a narrow write rule (`keptGuestInviteWritable`: `POST /api/plugins/conduit_push/guests/invites` alone) lets that one call through the kept connection.
- **Edit Bot** (and Edit profile on the chat list's profile column) — opens on the bot's own dashboard: the window switches there and opens the editor once that host's bots are read (`editProfileAfterSwitch` / `takeEditProfileAfterSwitch`, beside the existing `showProfileAfterSwitch` / `openBotAfterSwitch`). The editor is wired to the shown dashboard's connection, so it can't edit a far host's bot in place.
- **Move Earlier / Move Later** — a far bot steps in the group's one order like this dashboard's bots; the menu's step now takes the tile instead of rebuilding a mixed key from the shown host (it used to compute a far bot's key on the wrong host).

Only Share with a guest can be absent, and only for a bot whose host doesn't keep guests — the same condition this dashboard's bots already had. No other item is hidden on a far bot. Sibling iOS PR: kaishi00/hermes-conduit#5047 (the phone's long-press menu gets the same full menu).

## Feature map

- hermes-conduit `docs/FEATURE_MAP.md` entries **Bots Home** and **Combined dashboards**: updated in the iOS sibling PR (kaishi00/hermes-conduit#5047), which carries the phone's side of the same fix. This repo's side is `src/renderer/src/components/BotsHome.tsx` (bot menu), `src/renderer/src/components/ProfileColumn.tsx` (Edit profile on every face), `src/renderer/src/App.tsx` (routing) and this repo's `src/main/keptHosts.ts` write rules.

## Testing

- `pnpm typecheck`, `pnpm build` and the full `pnpm test` pass locally (7101 tests).
- `test/botsHomeFarMenu.test.ts` (new, happy-dom): another dashboard's bot gets the same menu items as this dashboard's and routes Edit Bot, Share with a guest, Pin, Duplicate, Hide and Delete Bot to `https://far.example`; Move Earlier / Move Later step it in the group's one saved order; Share with a guest is hidden for a host whose plugin doesn't keep guests while the rest stay; Delete Bot is left out for a default profile, far or near.
- `test/botsHomeFarMenuWiring.test.ts` (new): App wires `editBot` (switch + `editProfileAfterSwitch` + `takeEditProfileAfterSwitch`), per-host `guestShareHosts` and the far guest client via `dashboardHttp(host)`, `botAction`'s far branch (`keptGateway(host).rpc`, `DELETE` via `keptGateway(host).http`, fresh `profiles.list` for duplicate names, `KEPT_BOTS_CHANGED`), and ProfileColumn's Edit profile on far faces.
- `test/keptHosts.test.ts`: `keptProfileDeleteWritable` and `keptGuestInviteWritable` accept only their one method and route (query, body, traversal, sibling paths rejected) and a live kept host takes both over `http()`, while other writes are still refused; `editProfileAfterSwitch` / `takeEditProfileAfterSwitch` round-trip (name case, wrong host, stale switch, bot gone).
- `test/profileColumnArrange.test.ts`: own face's Edit profile passes no host; a far face passes its host.
- Not run locally: the real Electron app against a Hermes host (no host here); the menu is verified through the component tests above.
