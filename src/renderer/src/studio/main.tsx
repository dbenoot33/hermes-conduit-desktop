import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { LANGUAGES, setLanguage } from '@shared/i18n'
import '../styles/theme.css'
import './studio.css'
import '../styles/press.css'
import { installOverlayKeys } from '../state/overlayKeys'
import { StudioApp } from './Studio'

installOverlayKeys()

void window.studio.language().then(language => {
  if ((LANGUAGES as readonly string[]).includes(language)) setLanguage(language as (typeof LANGUAGES)[number])
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <StudioApp />
    </StrictMode>
  )
})
