# Test fixtures

- `guest_vectors.json`: the plugin's guest access test vectors (envelopes,
  refusals, mailbox signatures, done parts, an invite), copied from
  hermes-conduit-notifier `tests/fixtures/guest_vectors.json` as of notifier
  #1778. Conduit on iPhone has the same copy in `ConduitTests/Fixtures`. When
  the plugin regenerates it (`python3 scripts/guest_vectors.py write`), copy it
  here and to the phone again.
