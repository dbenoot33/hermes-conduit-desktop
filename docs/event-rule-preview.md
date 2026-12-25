# Check a sample against an event rule

Open Edit Bot → Events, then edit a rule or add one. Expand **Test Rule**,
enter a made-up example, and select **Run Test**. The preview uses the
current unsaved fields and the selected Hermes bot's rule order. A rule
being edited keeps its current position; an unsaved new rule comes after
saved rules.

The result is a filter preview, not a delivery guarantee. Actual delivery
still depends on the connected source, the gateway's admission and rate
limits, and the bot's policy. No example is dispatched, no rule is saved,
no existing rule is run, and Recent Events stays unchanged. Example
fields go to the selected Hermes to run the same matcher; don't include
real secrets or private messages. This feature only appears when the
notifier reports that it supports sample tests.

The desktop does not provision webhooks or change their config. Set up
webhooks and MCP subscriptions through Hermes before using those routes
for real deliveries. Older notifier versions keep the existing rule
editor and history.
