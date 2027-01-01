/**
 * Settings search: every setting Settings draws, on its home and on the
 * pages under it, by the words its row shows. Each entry names the page it's
 * on and the `data-setting` anchor its row carries, so a search result opens
 * that page and lands on the row (revealSetting.ts).
 *
 * Kept from drifting by test/settingsIndex.test.ts: every entry's anchor is
 * on a row in the code, every anchor in the code has an entry, and a new row
 * on a Settings page (a `<dt>`, a `.pset-row`, a switch) needs an entry
 * whose words include its label. The config pages' rows come from their own
 * sections (profileConfig.ts), so they never need listing here.
 */
import { t } from '../../../shared/i18n'
import { advancedSections, chatSections, memorySections, workspaceSections, type Section } from './profileConfig'

export type SettingsPage =
  | 'main'
  | 'usage'
  | 'models'
  | 'capabilities'
  | 'memory'
  | 'workspace'
  | 'advanced'
  | 'chat'
  | 'plugin'
  | 'vault'
  | 'appearance'
  | 'multiplayer'
  | 'voice'
  | 'calls'
  | 'pulse'
  | 'directory'
  | 'iphone'
  | 'keys'
  | 'browser'
  | 'notifications'
  | 'windows'
  | 'updates'
  | 'connection'
  | 'help'

/**
 * What a page or a setting needs before Settings offers it: a live Hermes,
 * its plugin's Links or bot directory, a Hermes signed in to, a Mac, or two
 * dashboards signed in to.
 */
export type SettingNeed = 'connected' | 'links' | 'directory' | 'host' | 'mac' | 'dashboards'

/** What a setting needs to be offered right now: Hermes signed in, its plugin's Links or bot directory, two dashboards, a Mac. */
export interface SettingAvailability {
  url: boolean
  hosts: number
  links: boolean
  directory: boolean
  mac: boolean
}

/** Whether Settings offers a setting with this `needs` right now (a row on Settings home is drawn, not judged here). */
export function settingAvailable(entry: IndexedSetting, at: SettingAvailability): boolean {
  switch (entry.needs) {
    case 'links':
      return at.links && at.url
    case 'directory':
      return at.directory
    case 'host':
      return at.url
    case 'mac':
      return at.mac
    case 'dashboards':
      return at.hosts > 1
    default:
      return true
  }
}

export interface IndexedSetting {
  /** The `data-setting` anchor on its row; a page's own entry is `page.<page>`. */
  id: string
  label: string
  page: SettingsPage
  /** The heading it sits under on its page, or the voice mode it belongs to. */
  section?: string
  /** More words it answers to: its caption, its choices, what it's often called. */
  terms?: string[]
  /** Where to land when its row isn't drawn (another voice mode, a switch that's off). */
  fallback?: string
  needs?: SettingNeed
}

interface PageInfo {
  title: () => string
  detail: () => string
  needs?: SettingNeed
}

/**
 * Settings home's links, group by group in its order (the same groups and
 * order as the phone's Settings home): a page's title and the line beside it.
 */
export const SETTINGS_PAGES: Record<Exclude<SettingsPage, 'main'>, PageInfo> = {
  // Talk to Hermes.
  chat: { title: () => t('Chat'), detail: () => t('Text size, width, attachments and how replies behave') },
  voice: { title: () => t('Voice'), detail: () => t('Voice mode, who listens and speaks, Read Aloud, calls') },
  calls: { title: () => t('Calls from Hermes'), detail: () => t('When Hermes may phone you'), needs: 'connected' },
  keys: { title: () => t('Keys & Quick Ask'), detail: () => t('Quick Ask, call keys and keyboard shortcuts') },
  // How Hermes works.
  models: { title: () => t('Models & providers'), detail: () => t('Chat model and helper models'), needs: 'connected' },
  memory: { title: () => t('Memory & delegation'), detail: () => t('Memory, compression, and child agents'), needs: 'connected' },
  capabilities: { title: () => t('Skills & tools'), detail: () => t('Skills, tools, connectors, and plugins'), needs: 'connected' },
  workspace: { title: () => t('Approvals & safety'), detail: () => t('Working directory, approvals, and privacy'), needs: 'connected' },
  vault: { title: () => t('Passwords & logins'), detail: () => t('Logins, cards and password managers Hermes signs in with'), needs: 'connected' },
  advanced: { title: () => t('Advanced'), detail: () => t('Turn limits, terminal, and tool output'), needs: 'connected' },
  // What Hermes can see & do.
  pulse: { title: () => t('Pulse'), detail: () => t('When Pulse speaks up'), needs: 'connected' },
  browser: { title: () => t('Browser & this computer'), detail: () => t('The browser agents share with you, control of this computer, and CollaborativeIA Studio') },
  // People.
  multiplayer: { title: () => t('Multiplayer'), detail: () => t("Rooms with other people's agents"), needs: 'links' },
  directory: { title: () => t('Agent directory'), detail: () => t('Who can find what your agents have'), needs: 'directory' },
  // This app.
  appearance: { title: () => t('Appearance'), detail: () => t('Choose how CollaborativeIA appears across the app.') },
  notifications: { title: () => t('Notifications'), detail: () => t('When a reply finishes or something needs you, and the icon badge') },
  windows: { title: () => t('Windows & startup'), detail: () => t('Open at sign-in, chat windows, lock, graphics') },
  updates: { title: () => t('Updates'), detail: () => t('CollaborativeIA for desktop and Hermes: what is installed and what is new') },
  // Server & help.
  connection: { title: () => t('Connection'), detail: () => t('Dashboards, sign-in and the gateway') },
  plugin: { title: () => t('CollaborativeIA plugin'), detail: () => t('Version, updates and what it does here'), needs: 'connected' },
  usage: { title: () => t('Usage'), detail: () => t('Tokens, cost and provider quota'), needs: 'connected' },
  help: { title: () => t('Help & privacy'), detail: () => t('Call traces and device reports for an issue') },
  iphone: { title: () => t('CollaborativeIA on iPhone'), detail: () => t('iPhone, iPad, Apple Watch and CarPlay') }
}

type SettingsPageId = Exclude<SettingsPage, 'main'>

/**
 * Settings' sidebar: the six groups of hermes-conduit's feature map (Settings
 * home), in its order, each page under the group SETTINGS_PAGES lists it in.
 * The sidebar draws How Hermes works' Edit profile after Models & providers.
 */
export const SETTINGS_GROUPS: readonly { title: () => string; pages: readonly SettingsPageId[] }[] = [
  { title: () => t('Talk to Hermes'), pages: ['chat', 'voice', 'calls', 'keys'] },
  { title: () => t('How Hermes works'), pages: ['models', 'memory', 'capabilities', 'workspace', 'vault', 'advanced'] },
  { title: () => t('What Hermes can see & do'), pages: ['pulse', 'browser'] },
  { title: () => t('People'), pages: ['multiplayer', 'directory'] },
  { title: () => t('This app'), pages: ['appearance', 'notifications', 'windows', 'updates'] },
  { title: () => t('Server & help'), pages: ['connection', 'plugin', 'usage', 'help', 'iphone'] }
]

/** The anchor a config page's row carries (ConfigPage's FieldRow), from its config key. */
export const configSettingId = (key: string) => `config.${key}`

const fromSections = (page: SettingsPage, sections: Section[]): IndexedSetting[] =>
  sections.flatMap(section =>
    section.fields.map(field => ({
      id: configSettingId(field.key),
      label: field.label,
      page,
      section: section.title,
      terms: [field.help, ...(field.control.kind === 'options' ? field.control.options.map(o => o.label) : [])],
      needs: 'connected' as const
    }))
  )

/** The settings drawn by hand, page by page (the config pages' come from their sections). */
function drawnSettings(): IndexedSetting[] {
  const voiceMode = t('Voice mode')
  const readAloud = t('Read Aloud')
  const liveStyle = t('Live call style')
  const pulseQuiet = t('Quiet times')
  const behind = t('Behind the scenes')
  const modes = [t('Classic'), t('Gemini Live'), t('Qwen Live'), t('GPT-Live'), t('Grok Live'), t('Local Live')]
  return [
    // Settings home: the profile card.
    { id: 'main.profile', label: t('Profile'), page: 'main', terms: [t('Edit profile')] },
    // Multiplayer: guests this Hermes shares bots with, and the owners sharing with this computer.
    {
      id: 'multiplayer.guests',
      label: t('Guests'),
      page: 'multiplayer',
      terms: [t('Share with a guest'), t('Can run commands and schedule jobs'), t('Daily limit'), t('Always allowed'), t('Revoke')],
      needs: 'links'
    },
    { id: 'multiplayer.sharedWithYou', label: t('Shared with you'), page: 'multiplayer', terms: [t('Open shared agents'), t('Join as guest')], needs: 'links' },
    // Chat: how chats look here, on this computer.
    { id: 'chat.textSize', label: t('Chat text size'), page: 'chat' },
    { id: 'chat.width', label: t('Chat width'), page: 'chat', terms: [t('Auto'), t('Comfortable'), t('Wide'), t('Full width')] },
    { id: 'chat.listRows', label: t('Chat list rows'), page: 'chat', terms: [t('Comfortable'), t('Compact')] },
    { id: 'chat.secondLine', label: t('Second line shows'), page: 'chat', terms: [t('Last message'), t('Tokens used'), t('Cost'), t('Model'), t('Nothing')] },
    { id: 'chat.attachments', label: t('Attachments'), page: 'chat', terms: [t('Maximum file size')] },
    // Keys & Quick Ask.
    { id: 'keys.quickAsk', label: t('Quick Ask'), page: 'keys', terms: [t('Opens a small window to ask Hermes from anywhere.')] },
    { id: 'keys.liveCall', label: t('Live Call'), page: 'keys' },
    { id: 'keys.liveCallHere', label: t('Call in This Chat'), page: 'keys' },
    { id: 'keys.voiceControl', label: t('Talk key'), page: 'keys', section: t('Voice Control'), terms: [t('Scrolling')] },
    { id: 'keys.voiceSpeech', label: t('Speech recognition'), page: 'keys', section: t('Voice Control'), terms: [t('Hermes dictation'), t('Only on this computer')] },
    { id: 'keys.voiceAnswers', label: t('Spoken answers'), page: 'keys', section: t('Voice Control'), terms: [t('When a screen reader is on'), t('Sounds only')] },
    { id: 'keys.enterSends', label: t('Enter sends'), page: 'keys', terms: [t('Return key'), t('New line'), t('Send')] },
    { id: 'keys.keyboard', label: t('Keyboard'), page: 'keys', terms: [t('Keyboard Shortcuts')] },
    // Browser & this computer: Control from Hermes, then each bot's guard in the browser it shares with the user.
    {
      id: 'browser.pcControl',
      label: t('Let agents control this computer'),
      page: 'browser',
      section: t('Control from Hermes'),
      terms: [t('Agents you pick can see this screen, click and type, wherever their Hermes runs')]
    },
    {
      id: 'browser.thisComputer',
      label: t('Let agents run commands on this computer'),
      page: 'browser',
      section: t('Run on this computer'),
      terms: [t('Agents you pick can run commands and read and edit files here, from a Hermes on another computer')]
    },
    {
      id: 'browser.studio',
      label: t('Direct videos your agents make'),
      page: 'browser',
      section: t('CollaborativeIA Studio'),
      terms: [t('Use CollaborativeIA Studio'), t('Turn off'), t('Studio'), t('Video')]
    },
    {
      id: 'browser.studio-encoder',
      label: t('Video encoding'),
      page: 'browser',
      section: t('CollaborativeIA Studio'),
      terms: [t('Auto (GPU when available)'), t('GPU (NVENC)'), t('CPU (libx264)')]
    },
    {
      id: 'browser.workbench',
      label: t('Code in a terminal beside your chats'),
      page: 'browser',
      section: t('Workbench'),
      terms: [t('Use the Workbench'), t('Turn off'), t('Code'), t('Terminal')]
    },
    {
      id: 'browser.pcTalk',
      label: t('Talk, it clicks'),
      page: 'browser',
      section: t('Control from Hermes'),
      terms: [t('Hold to talk'), t('Target app')]
    },
    { id: 'browser.pcName', label: t('This computer’s name'), page: 'browser', section: t('Control from Hermes') },
    { id: 'browser.pcBots', label: t('Agents allowed'), page: 'browser', section: t('Control from Hermes') },
    { id: 'browser.thisComputerBots', label: t('Agents allowed'), page: 'browser', section: t('Run on this computer') },
    {
      id: 'browser.links',
      label: t('Open links in'),
      page: 'browser',
      section: t('Browser'),
      terms: [t('Default browser'), t('CollaborativeIA’s browser'), t('Where a link in a chat opens when you click it. A right-click on a link offers both.')]
    },
    {
      id: 'browser.button',
      label: t('Browser button opens'),
      page: 'browser',
      section: t('Browser'),
      terms: [t('Beside the chat'), t('Its own window'), t('Where the globe at the top of a chat opens the agent’s browser. The side panel’s Browser tab is there either way.')]
    },
    {
      id: 'browser.calls',
      label: t('Voice calls'),
      page: 'browser',
      section: t('Browser'),
      terms: [
        t('Read pages aloud'),
        t('In a call, the voice is told which page is showing here, and can open a page, scroll it and go back on its own. With this on, it can also read the page to you: the page’s text then goes to the company that runs the call’s voice. Applies to the next call.')
      ]
    },
    { id: 'browser.bot', label: t('Agent'), page: 'browser', section: t('Browser'), terms: [t('Each agent has a browser of its own: its tabs, its sign-ins, and what it may do there without asking.')], needs: 'connected' },
    {
      id: 'browser.guard',
      label: t('Ask before the agent presses'),
      page: 'browser',
      section: t('Browser'),
      terms: [t('What buys, sends or deletes'), t('Everything'), t('Nothing (never ask)'), t('A press that’s held waits for your OK on a card in the chat, and nothing is pressed until you answer. Your own clicks are never held.')],
      needs: 'connected'
    },
    { id: 'browser.allowed', label: t('Always allowed'), page: 'browser', section: t('Browser'), terms: [t('Nothing yet. “Always allow” on a card adds its site here.')], needs: 'connected' },
    {
      id: 'browser.signins',
      label: t('Sign-ins from your browser'),
      page: 'browser',
      section: t('Browser'),
      terms: [t('Copy Sign-Ins'), t('Firefox, Chrome, Edge, Brave or Chromium on this computer can share its sign-ins here. None was found.')],
      needs: 'connected'
    },
    { id: 'browser.data', label: t('Browsing data'), page: 'browser', section: t('Browser'), terms: [t('Clear Browsing Data…')], needs: 'connected' },
    // Appearance's Language.
    { id: 'appearance.language', label: t('Language'), page: 'appearance' },
    // Notifications.
    {
      id: 'notifications.replies',
      label: t('Notifications'),
      page: 'notifications',
      terms: [t('When a reply finishes or something needs you in a chat you’re not looking at')]
    },
    { id: 'notifications.sound', label: t('Notification sound'), page: 'notifications', terms: [t('Sound')] },
    { id: 'notifications.badge', label: t('App icon badge'), page: 'notifications' },
    // Windows & startup.
    { id: 'windows.openAtSignIn', label: t('Open at Sign-In'), page: 'windows', terms: [t('Open CollaborativeIA when I sign in to this computer')] },
    { id: 'windows.chatWindows', label: t('Chat Windows'), page: 'windows', terms: [t('Reopen Chat Windows')] },
    { id: 'windows.menuBar', label: t('Menu Bar'), page: 'windows', terms: [t('Show icon in the menu bar'), t('Hide from the Dock when the window is closed')], needs: 'mac' },
    { id: 'windows.lock', label: t('Lock'), page: 'windows' },
    { id: 'windows.graphics', label: t('Graphics'), page: 'windows', terms: [t('Use graphics acceleration')] },
    // Updates.
    { id: 'updates.app', label: t('CollaborativeIA for desktop'), page: 'updates', terms: [t('Updates'), t('Installed'), t('Available'), t('Check for Updates'), t('Download'), t('Install updates automatically'), t('Restart to Update')] },
    { id: 'updates.hermes', label: 'Hermes', page: 'updates', terms: [t('Update Hermes'), t('Version'), t('Installed'), t('Available'), t('Check for Updates'), t("What's new")], needs: 'host' },
    // Connection.
    { id: 'connection.status', label: t('Connection'), page: 'connection', terms: [t('Connected'), t('Not connected')] },
    {
      id: 'connection.hosts',
      label: 'Hermes',
      page: 'connection',
      terms: [t('Add another Hermes…'), t('Rename Dashboard'), t('Switch'), t('Connection Setup'), t('Sign out')]
    },
    { id: 'connection.dashboard', label: t('Dashboard'), page: 'connection' },
    { id: 'connection.signedIn', label: t('Signed in with'), page: 'connection', terms: [t('Sign out')] },
    { id: 'connection.gateway', label: t('Gateway'), page: 'connection', needs: 'host' },
    { id: 'connection.askDashboard', label: t('Saved Dashboards'), page: 'connection', terms: [t('Ask Which Dashboard at Launch')], needs: 'dashboards' },
    { id: 'connection.combine', label: t('Combine Dashboards'), page: 'connection', needs: 'dashboards' },
    // Help & privacy.
    { id: 'help.lastCall', label: t('Last live call'), page: 'help' },
    { id: 'help.lastReadAloud', label: t('Last Read Aloud'), page: 'help' },
    { id: 'help.deviceReports', label: t('Device reports'), page: 'help' },

    // Voice.
    { id: 'voice.readAloud', label: readAloud, page: 'voice', terms: [t('Read replies aloud')] },
    { id: 'voice.speed', label: t('Speed'), page: 'voice', section: readAloud },
    { id: 'voice.readAloudVoice', label: t('Speaking voice'), page: 'voice', section: readAloud, terms: [t('Speaks with')] },
    { id: 'voice.mode', label: voiceMode, page: 'voice', terms: modes },
    { id: 'voice.liveVoice', label: t('Voice'), page: 'voice', section: voiceMode, fallback: 'voice.mode' },
    { id: 'voice.geminiThinking', label: t('Thinking'), page: 'voice', section: voiceMode, terms: [t('Gemini Live')], fallback: 'voice.mode' },
    { id: 'voice.webLookups', label: t('Web lookups'), page: 'voice', section: voiceMode, terms: [t('Google Search'), t('Hermes web search')], fallback: 'voice.mode' },
    { id: 'voice.liveMemory', label: t('Use Hermes memory'), page: 'voice', section: voiceMode, fallback: 'voice.mode' },
    { id: 'voice.livePersonality', label: t('Use Hermes personality'), page: 'voice', section: voiceMode, fallback: 'voice.mode' },
    { id: 'voice.gptBilling', label: t('Billing'), page: 'voice', section: t('GPT-Live'), terms: [t('ChatGPT plan'), t('API key · billed per minute'), t('Nous credits · billed per second')], fallback: 'voice.mode' },
    { id: 'voice.gptLimit', label: t('Time limit per call'), page: 'voice', section: t('GPT-Live'), fallback: 'voice.mode' },
    { id: 'voice.pushToTalk', label: t('Push to talk'), page: 'voice', section: t('Classic'), fallback: 'voice.mode' },
    { id: 'voice.turnPause', label: t('Pause before sending'), page: 'voice', section: t('Classic'), fallback: 'voice.mode', terms: [t('Longer'), t('Longest')] },
    { id: 'voice.continuous', label: t('Continuous Conversation'), page: 'voice', section: t('Classic'), fallback: 'voice.mode' },
    { id: 'voice.listensWith', label: t('Listens with'), page: 'voice', section: t('Classic'), terms: [t('Speech to text')], fallback: 'voice.mode' },
    { id: 'voice.speaksWith', label: t('Speaks with'), page: 'voice', section: t('Classic'), terms: [t('OpenAI-compatible service'), 'fish.audio', t('Your speech server')], fallback: 'voice.readAloudVoice' },
    { id: 'voice.calls', label: t('Calls'), page: 'voice' },
    { id: 'voice.talkOver', label: t('Talk over it on the speaker'), page: 'voice', section: t('Calls'), fallback: 'voice.calls' },
    { id: 'voice.saveCalls', label: t('Save calls to Sessions'), page: 'voice', section: voiceMode, fallback: 'voice.mode' },
    { id: 'voice.animateCallOrb', label: t('Animate the call orb'), page: 'voice', section: t('Calls') },
    { id: 'voice.greeting', label: t('Greet me when a call connects'), page: 'voice', section: liveStyle, terms: [t('Greeting')], fallback: 'voice.mode' },
    { id: 'voice.tone', label: t('Tone'), page: 'voice', section: liveStyle, fallback: 'voice.mode' },
    { id: 'voice.answerLength', label: t('Answer length'), page: 'voice', section: liveStyle, fallback: 'voice.mode' },
    { id: 'voice.backchannels', label: t('Backchannels'), page: 'voice', section: liveStyle, fallback: 'voice.mode' },
    { id: 'voice.askFirst', label: t('Ask before sending to Hermes'), page: 'voice', section: liveStyle, fallback: 'voice.mode' },
    { id: 'voice.instructions', label: t('Your instructions'), page: 'voice', section: liveStyle, fallback: 'voice.mode' },
    { id: 'voice.whatSent', label: t('What CollaborativeIA sends'), page: 'voice', section: liveStyle, fallback: 'voice.mode' },
    { id: 'voice.dictationWords', label: t('Dictation'), page: 'voice', terms: [t('Custom words'), t('Corrections'), t('Heard as'), t('Meant')] },
    { id: 'voice.wake', label: t('Wake phrase'), page: 'voice', terms: [t('Listen for a wake phrase'), t('Wake phrases'), t('Start a new conversation')], needs: 'host' },

    // Calls from Hermes.
    { id: 'calls.enabled', label: t('Hermes can call me'), page: 'calls' },
    { id: 'calls.whenAsked', label: t('Call when I ask'), page: 'calls', fallback: 'calls.enabled' },
    { id: 'calls.decides', label: t('Hermes decides when to call'), page: 'calls', fallback: 'calls.enabled' },
    { id: 'calls.alerts', label: t('Call about approvals and questions'), page: 'calls', fallback: 'calls.enabled' },
    { id: 'calls.ringNearExpiry', label: t('Ring about approvals just before they expire'), page: 'calls', fallback: 'calls.enabled' },
    { id: 'calls.quietAtScreen', label: t("Wait while I'm at a screen"), page: 'calls', fallback: 'calls.enabled' },
    { id: 'calls.spacing', label: t('Time between calls'), page: 'calls', fallback: 'calls.enabled' },
    { id: 'calls.perHour', label: t('Calls per hour'), page: 'calls', fallback: 'calls.enabled' },
    { id: 'calls.perDay', label: t('Calls per day'), page: 'calls', fallback: 'calls.enabled' },
    { id: 'calls.test', label: t('Try a test call'), page: 'calls', fallback: 'calls.enabled' },

    // Chat, below the profile's rows: this computer's.
    { id: 'chat.takeover', label: t('Take over automatically'), page: 'chat', section: t('Chats open on your computer') },
    { id: 'chat.stepSummaries', label: t('Describe finished steps'), page: 'chat', section: t('Step summaries') },
    { id: 'chat.liveActivity', label: t('While it works'), page: 'chat', terms: [t('Cards'), t('One line')] },
    { id: 'chat.replySpeed', label: t('Show reply speed'), page: 'chat', section: t('Reply speed'), terms: [t('Show reply speed in the composer')] },
    { id: 'chat.replyProvider', label: t('Show provider'), page: 'chat', section: t('Reply speed'), terms: ['OpenRouter', t('When OpenRouter or another service that routes requests picks the provider, names the one that answered each reply, after its speed. Needs a CollaborativeIA plugin update; replies from before it show none.')] },
    { id: 'chat.cronReportsOpen', label: t('Open reports in full'), page: 'chat', section: t('Scheduled job reports') },
    { id: 'chat.promptCache', label: t('Show prompt cache in the composer'), page: 'chat', section: t('Prompt cache'), terms: [t('Cache live'), t('Cache cold')] },
    { id: 'chat.suggest', label: t('Suggest replies'), page: 'chat', section: t('Predictive') },
    { id: 'chat.suggestCount', label: t('How many'), page: 'chat', section: t('Predictive'), fallback: 'chat.suggest' },
    { id: 'chat.suggestPause', label: t('Suggest while I pause'), page: 'chat', section: t('Predictive'), fallback: 'chat.suggest' },
    { id: 'chat.pauseBefore', label: t('Pause before asking'), page: 'chat', section: t('Predictive'), fallback: 'chat.suggest' },
    { id: 'chat.followUp', label: t('Let Hermes follow up'), page: 'chat', section: t('Predictive'), fallback: 'chat.suggest' },
    { id: 'chat.startAfter', label: t('Start asking after'), page: 'chat', section: t('Predictive'), fallback: 'chat.suggest' },
    { id: 'chat.predictionModel', label: t('Predictions use'), page: 'chat', section: t('Predictive'), fallback: 'chat.suggest' },

    // Approvals & safety, below the profile's rows.
    { id: 'workspace.terminals', label: t('Allow terminals'), page: 'workspace', section: t('Terminals') },

    // Models.
    { id: 'models.chat', label: t('Chat model'), page: 'models', terms: [t('New chats')] },
    { id: 'models.helpers', label: t('Helper models'), page: 'models' },
    { id: 'models.image', label: t('Image generation'), page: 'models' },

    // Memory & delegation, below the profile's rows.
    { id: 'memory.delegateModel', label: t('Delegate model'), page: 'memory', terms: [t('Inherit chat model')] },
    { id: 'memory.pauseDelegation', label: t('Pause delegation'), page: 'memory' },

    // Conduit plugin.
    { id: 'plugin.updates', label: t('Versions to install'), page: 'plugin', section: t('Plugin updates'), terms: [t('Stable versions only'), t('Every new version')] },

    // Capabilities' tabs.
    { id: 'capabilities.skills', label: t('Skills'), page: 'capabilities', terms: [t('Skill Hub'), t('Locked')] },
    { id: 'capabilities.tools', label: t('Tools'), page: 'capabilities', terms: [t('Toolsets')] },
    { id: 'capabilities.connectors', label: t('Connectors'), page: 'capabilities' },
    { id: 'capabilities.plugins', label: t('Plugins'), page: 'capabilities' },

    // Passwords & logins.
    { id: 'vault.managers', label: t('Password managers'), page: 'vault' },

    // Pulse.
    {
      id: 'directory.categories',
      label: t('Who can find what'),
      page: 'directory',
      terms: [t('Private'), t('Selected agents'), t('My agents'), t('Documents'), t('Identity documents'), t('Health'), t('Finance'), t('Accounts and access'), t('Inventories'), t('Knowledge'), t('Duties')]
    },
    { id: 'pulse.enabled', label: t('Pulse'), page: 'pulse', terms: [t('Pulse is running on the dashboard.')] },
    { id: 'pulse.howOften', label: t('How often'), page: 'pulse', section: t('When Pulse speaks up'), fallback: 'pulse.enabled' },
    { id: 'pulse.look', label: t('Look through your chats'), page: 'pulse', section: t('When Pulse speaks up'), fallback: 'pulse.enabled' },
    { id: 'pulse.brief', label: t('Morning brief'), page: 'pulse', section: t('When Pulse speaks up'), fallback: 'pulse.enabled' },
    {
      id: 'pulse.private',
      label: t('Hide private reminders on the Lock Screen'),
      page: 'pulse',
      section: t('When Pulse speaks up'),
      fallback: 'pulse.enabled'
    },
    { id: 'pulse.quietDays', label: t('Quiet days'), page: 'pulse', section: pulseQuiet, fallback: 'pulse.enabled' },
    { id: 'pulse.vacation', label: t('Vacation'), page: 'pulse', section: pulseQuiet, terms: [t('Back on')], fallback: 'pulse.enabled' },
    { id: 'pulse.night', label: t('Night'), page: 'pulse', section: pulseQuiet, terms: [t('Night starts'), t('Night ends')], fallback: 'pulse.enabled' },
    { id: 'pulse.doIt', label: t('Where "Do it" opens'), page: 'pulse', section: t('Do it'), terms: [t('New chat'), t('Agent Chat')], fallback: 'pulse.enabled' },
    { id: 'pulse.note', label: t('What you want from Pulse'), page: 'pulse', terms: [t('Note to Pulse')], fallback: 'pulse.enabled' },
    { id: 'pulse.profiles', label: t('Profiles'), page: 'pulse', section: t('What Pulse reads'), terms: [t('Leave out')], fallback: 'pulse.enabled' },
    { id: 'pulse.memory', label: t('Memory'), page: 'pulse', section: t('What Pulse reads'), terms: [t('What Pulse remembers')], fallback: 'pulse.enabled' },
    { id: 'pulse.lookFirst', label: t('Look things up first'), page: 'pulse', section: t('What Pulse reads'), fallback: 'pulse.enabled' },
    {
      id: 'pulse.behind',
      label: behind,
      page: 'pulse',
      terms: [t('Budgets, memory, next look, time zone, a look through your chats now and recent checks.'), t('Time zone')],
      fallback: 'pulse.enabled'
    },
    { id: 'pulse.memoryTokens', label: t('Memory tokens a day'), page: 'pulse', section: behind, fallback: 'pulse.behind' },
    { id: 'pulse.followupTokens', label: t('Follow-up tokens a day'), page: 'pulse', section: behind, fallback: 'pulse.behind' },

    // Appearance.
    { id: 'appearance.openOn', label: t('Open on'), page: 'appearance' },
    { id: 'appearance.theme', label: t('Theme'), page: 'appearance' },
    { id: 'appearance.interfaceSize', label: t('Interface size'), page: 'appearance', terms: [t('Chat text size'), t('Zoom')], fallback: 'appearance.theme' },
    {
      id: 'appearance.pluginTheme',
      label: t('Theme from a plugin'),
      page: 'appearance',
      terms: [t('Hermes Desktop plugins'), t('Plugins')],
      fallback: 'appearance.theme'
    },
    {
      id: 'appearance.background',
      label: t('Window background'),
      page: 'appearance',
      terms: [t('Wallpaper'), t('Glow'), t('Image'), t('Choose Picture…'), t('Solid'), t('Gradient'), t('Dim'), t('Blur'), t('Background glow')]
    },
    { id: 'appearance.icon', label: t('App icon'), page: 'appearance', terms: [t('Dark'), t('Light'), t('CollaborativeIA Mark')] },
    { id: 'appearance.accent', label: t('Accent color'), page: 'appearance', terms: [t('Custom color')] },
    { id: 'appearance.faceShape', label: t('Avatar shape'), page: 'appearance', terms: [t('Squircle'), t('Circle')] },
    { id: 'appearance.pets', label: t('Pets'), page: 'appearance', terms: ['petdex', t('Size')] },
    { id: 'appearance.showPets', label: t('Show pets on this computer'), page: 'appearance' },
    { id: 'appearance.petPictures', label: t('Use pets as agents’ pictures'), page: 'appearance', fallback: 'appearance.showPets' },
    { id: 'appearance.petsRoam', label: t('Let the pet wander the window while its agent rests'), page: 'appearance', fallback: 'appearance.showPets' },
    { id: 'appearance.petsReplies', label: t('Show replies in the bubble of a pet out on the desktop'), page: 'appearance', fallback: 'appearance.showPets' },
    {
      id: 'appearance.petBubble',
      label: t('Speech bubble'),
      page: 'appearance',
      terms: [t('Plain@@pet bubble'), t('Comic@@pet bubble'), t('Cloud@@pet bubble'), t('Pixel@@pet bubble'), t('Candy@@pet bubble')],
      fallback: 'appearance.showPets'
    },
    { id: 'appearance.groupChats', label: t('Group chats'), page: 'appearance', terms: [t('Show in Chats')] },
    { id: 'appearance.profileSwitch', label: t('Profiles in Chats'), page: 'appearance', terms: [t('Column'), t('Menu')] },
    { id: 'appearance.textStyle', label: t('Chat text style'), page: 'appearance' }
  ]
}

/**
 * Everything Settings search finds, in the current language: each page, the
 * rows drawn by hand, and the config pages' rows from their sections.
 */
export function settingsIndex(): IndexedSetting[] {
  const pages = (Object.keys(SETTINGS_PAGES) as Exclude<SettingsPage, 'main'>[]).map(page => ({
    id: `page.${page}`,
    label: SETTINGS_PAGES[page].title(),
    page,
    terms: [SETTINGS_PAGES[page].detail()],
    needs: SETTINGS_PAGES[page].needs
  }))
  const drawn = drawnSettings().map(entry => {
    const needs = entry.page === 'main' ? entry.needs : (entry.needs ?? SETTINGS_PAGES[entry.page].needs)
    return needs ? { ...entry, needs } : entry
  })
  return [
    ...pages,
    ...drawn,
    ...fromSections('chat', chatSections({})),
    ...fromSections('workspace', workspaceSections()),
    ...fromSections('memory', memorySections()),
    ...fromSections('advanced', advancedSections())
  ]
}

/** Lower case, accents dropped, so "resume" finds "Résumé" and "ZEITZONE" finds "Zeitzone". */
export const folded = (text: string) =>
  text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLocaleLowerCase()

/** Where an entry is, for its result: the page, then the heading or mode it's under. */
export function settingPlace(entry: IndexedSetting): string[] {
  // A page found by its name is a row in Settings' sidebar, under its group; the profile picker is atop it.
  const group = entry.page === 'main' ? undefined : SETTINGS_GROUPS.find(each => each.pages.includes(entry.page as SettingsPageId))
  const place = entry.page === 'main' ? [t('Settings')] : entry.id.startsWith('page.') ? [group ? group.title() : t('Settings')] : [SETTINGS_PAGES[entry.page].title()]
  if (entry.section && entry.section !== place[0] && entry.section !== entry.label) place.push(entry.section)
  return place
}

/**
 * The entries a search finds, best first: every word typed must appear in
 * the entry's label, place or other words. A label that starts with the
 * search comes first, then one with a word that does, then one that holds
 * it, then a match only in the other words; ties keep Settings' order.
 */
export function searchSettings(entries: readonly IndexedSetting[], query: string): IndexedSetting[] {
  const words = folded(query).split(/\s+/).filter(Boolean)
  if (!words.length) return []
  const whole = words.join(' ')
  const scored: { entry: IndexedSetting; score: number; order: number }[] = []
  entries.forEach((entry, order) => {
    const label = folded(entry.label)
    const haystack = [label, ...settingPlace(entry).map(folded), ...(entry.terms ?? []).map(folded)].join('\n')
    if (!words.every(word => haystack.includes(word))) return
    const score = label.startsWith(whole)
      ? 0
      : label.split(/[\s\-–—/&·,.()"'“”‘’«»„「」]+/).some(part => part.startsWith(words[0]!))
        ? 1
        : label.includes(words[0]!)
          ? 2
          : 3
    scored.push({ entry, score, order })
  })
  return scored.sort((a, b) => a.score - b.score || a.order - b.order).map(s => s.entry)
}
