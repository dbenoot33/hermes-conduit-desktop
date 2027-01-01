import { currentBotProfile, type Bot } from './bots'

/**
 * The bot picked in Code, for looking at its terminals without opening its chat.
 * It holds for the chat's bot it was picked over (`over`, codeBotOver), so a chat
 * with another bot, another dashboard or another sign-in shows its own again.
 */
export type CodeBotChoice = { over: string; profile: string }

export function codeBotOver(host: string | null | undefined, account: string | undefined, method: string | undefined, chatProfile: string | undefined): string {
  return JSON.stringify([host ?? '', account ?? '', method ?? '', chatProfile ?? 'default'])
}

/** The other bot whose terminals Code shows, or null for the chat's own bot, also once the picked bot is gone. */
export function otherCodeBot(choice: CodeBotChoice | null, over: string, chatProfile: string | undefined, bots: readonly Bot[]): string | null {
  if (!choice || choice.over !== over) return null
  const own = currentBotProfile(chatProfile, bots) ?? 'default'
  const picked = currentBotProfile(choice.profile, bots) ?? choice.profile
  return picked !== own && bots.some(bot => bot.name === picked) ? picked : null
}
