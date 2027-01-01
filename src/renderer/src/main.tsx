import { dashboardWindowHost } from '@shared/dashboardWindows'
import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { pinnedSections, readRailLayout } from './state/railSections'
import { QuickAsk } from './components/QuickAsk'
import { VoiceControl } from './components/VoiceControl'
import { ChatWindow } from './components/ChatWindow'
import type { ChatWindowRequest } from '@shared/ipc'
import { chatWindowRequest, pulseFrameRequest, roomFrameRequest } from '@shared/chatWindows'
import { DockedPulse } from './components/DockedPulse'
import { DockedRoom } from './components/DockedRoom'
import { ScreenWindow } from './components/ScreenWindow'
import { screenWindowRequest } from '@shared/screenWindows'
import { BrowserWindowPage } from './components/SharedBrowser'
import { browserWindowRequest } from '@shared/sharedBrowser'
import { PictureViewerHost } from './components/Picture'
import { DialogHost } from './components/Dialogs'
import './styles/theme.css'
import './styles/app.css'
import './styles/plugins.css'
import './styles/press.css'
import { setLanguage } from '@shared/i18n'
import { applyStoredAppearance } from './state/appearance'
import { applyStoredPluginTheme } from './plugins/themes'
import { applyStoredBackground, dropMissingPicture } from './state/background'
import { keepLoopsOnBeat } from './state/motionBeat'
import { installMouseBack } from './state/mouseBack'
import { installOverlayKeys } from './state/overlayKeys'
import { watchScrolling } from './state/scrollbars'
import { installTooltips } from './state/tooltips'
import { followChatWidth } from './state/chatWidth'
import { followVocabularyHost } from './state/dictationVocabulary'
import { keepStorageBackedUp } from './state/storageBackup'
import { windowButtons } from './state/windowButtons'
import { PetWindow } from './components/PetWindow'
import { petWindowProfile } from '@shared/petWindows'

// Local storage goes to the main process's copy as it changes, so a launch that finds it empty gets it back.
keepStorageBackedUp()
setLanguage(window.conduit.language.resolved)
document.documentElement.lang = window.conduit.language.resolved
document.documentElement.dataset.platform = window.conduit.platform
// From macOS 26 the larger traffic lights take more room above the rail (desktop issue 1576).
const buttons = windowButtons(window.conduit.platform, window.conduit.systemVersion)
if (buttons) document.documentElement.dataset.windowButtons = buttons
applyStoredAppearance()
applyStoredPluginTheme()
applyStoredBackground()
// A picture whose copy is gone is dropped (state/background.ts).
void dropMissingPicture()
// Scrollbars show while a pane scrolls (app.css).
watchScrolling()
// Every control's title shows as the app's own tooltip, not the system's (state/tooltips.ts).
installTooltips()
// Looping animations move together, 30 times a second, so a video beside them keeps playing (state/motionBeat.ts).
keepLoopsOnBeat()
// The mouse's back button goes back from any page or sheet with a Back.
installMouseBack()
// Arrow keys in every menu, Tab kept inside every sheet, and the keyboard back where it was once one closes.
installOverlayKeys()
// The quick ask window follows an accent or text style picked in the main one.
window.addEventListener('storage', () => {
  applyStoredAppearance()
  applyStoredPluginTheme()
  applyStoredBackground()
})
const quick = window.location.hash === '#quick'
if (quick) document.documentElement.dataset.window = 'quick'
const voice = window.location.hash === '#voice'
if (voice) document.documentElement.dataset.window = 'voice'
// A bot's pet popped out of the main window, alone over every app (pets stage 2).
const petWindow = petWindowProfile(window.location.hash)
if (petWindow) document.documentElement.dataset.window = 'pet'
const chatWindow = chatWindowRequest(window.location.hash)
if (chatWindow) document.documentElement.dataset.window = chatWindow.docked ? 'docked' : 'chat'
const pulseFrame = pulseFrameRequest(window.location.hash)
if (pulseFrame) document.documentElement.dataset.window = 'docked'
const roomFrame = roomFrameRequest(window.location.hash)
if (roomFrame) document.documentElement.dataset.window = 'docked'
const screenWindow = screenWindowRequest(window.location.hash)
if (screenWindow) document.documentElement.dataset.window = 'screen'
const browserWindow = browserWindowRequest(window.location.hash)
if (browserWindow) document.documentElement.dataset.window = 'browser'
// A dashboard window is the whole app on one Hermes; its page is the main window's (App reads its Hermes from the hash).
if (dashboardWindowHost(window.location.hash)) document.documentElement.dataset.window = 'dashboard'

/** A chat window's page; a docked one is pointed at another chat of its dashboard by its hash, with no reload. */
function ChatPage({ first }: { first: ChatWindowRequest }) {
  const [chat, setChat] = useState(first)
  useEffect(() => {
    const read = () => {
      const next = chatWindowRequest(window.location.hash)
      if (next) setChat(next)
    }
    window.addEventListener('hashchange', read)
    return () => window.removeEventListener('hashchange', read)
  }, [])
  return <ChatWindow key={chat.id} chat={chat} />
}

// Every page primes the Mac's View menu with the rail kept on this computer (they share one saved layout), so the menu is
// right before a dashboard is connected and the rail shows.
window.conduit.setRailSections?.(pinnedSections(readRailLayout()))

// Every page draws the chat at the width Settings › Chat width keeps, and follows a change another window makes:
// the main window, a chat in its own window, a docked room or Pulse.
followChatWidth()

// Every page uses its own dashboard's dictation words and corrections (issue 4858).
followVocabularyHost()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <PictureViewerHost>
      {quick ? <QuickAsk /> : voice ? <VoiceControl /> : petWindow ? <PetWindow profile={petWindow} /> : chatWindow ? <ChatPage first={chatWindow} /> : pulseFrame ? <DockedPulse /> : roomFrame ? <DockedRoom request={roomFrame} /> : screenWindow ? <ScreenWindow screen={screenWindow} /> : browserWindow ? <BrowserWindowPage bot={browserWindow} /> : <App />}
      <DialogHost />
    </PictureViewerHost>
  </StrictMode>
)
