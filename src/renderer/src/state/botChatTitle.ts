/**
 * Hermes' name for every bot's Bot Chat. It is the chat's identity, not only its
 * title: the profile's canonical session is the one titled exactly this, in every
 * language (persistence titles.py). Kept in a leaf module so the chat list and the
 * notifications can both read it without a cycle.
 */
export const BOT_CHAT_TITLE = 'Agent Chat'

/**
 * Whether a title names a Bot Chat (the one canonical chat of a bot), not another chat of that bot. Only for a title
 * Hermes gave: a list row's shown title can be the chat's first message, so a row says it itself (ChatRow.botChat).
 */
export const isBotChatTitle = (title: string | undefined): boolean => (title ?? '').trim() === BOT_CHAT_TITLE
