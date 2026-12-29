import { useEffect, useRef, useState } from 'react'

const onScreen = (el: HTMLElement) =>
  !el.closest('[inert], [aria-hidden="true"]') && (typeof el.checkVisibility === 'function' ? el.checkVisibility({ visibilityProperty: true }) : true)

/** Whether nothing on screen has the keyboard: the page itself has it, or something that is hidden now. */
export const keyboardIsNowhere = (doc: Document = document) => {
  const at = doc.activeElement as HTMLElement | null
  return !at || at === doc.body || !onScreen(at)
}

/** Puts the keyboard on `find()`'s answer once what's changing is drawn, unless something on screen has it by then. */
export function focusIfNowhere(find: () => HTMLElement | null | undefined): void {
  setTimeout(() => {
    if (keyboardIsNowhere()) find()?.focus({ preventScroll: true })
  }, 0)
}

/**
 * The first control inside the dialog open over the page, if one is. What had the keyboard going nowhere goes here
 * rather than to the section behind an `aria-modal` dialog, where a screen reader in the dialog would not be.
 */
export function dialogStart(doc: Document = document): HTMLElement | null {
  const dialog = [...doc.querySelectorAll<HTMLElement>('[aria-modal="true"]')].filter(onScreen).pop()
  if (!dialog) return null
  const control = dialog.querySelector<HTMLElement>(
    'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'
  )
  if (control && onScreen(control)) return control
  dialog.tabIndex = -1
  return dialog
}

/** The chat's message box, else the section itself, whose name a screen reader then says. */
export function sectionStart(doc: Document = document): HTMLElement | null {
  const main = [...doc.querySelectorAll<HTMLElement>('main')].find(onScreen)
  if (!main) return null
  const box = main.matches('.chat') ? main.querySelector<HTMLElement>('.composer-wrap textarea') : null
  if (box && onScreen(box)) return box
  main.tabIndex = -1
  return main
}

/**
 * Another section by its shortcut hid what had the keyboard, and the next Tab began at the window's start. It goes to
 * the section shown. A press on the rail keeps it on the rail's button, as before.
 */
export function useSectionFocus(section: string): void {
  const shown = useRef(section)
  useEffect(() => {
    if (shown.current === section) return
    shown.current = section
    focusIfNowhere(sectionStart)
  }, [section])
}

/** The side panel was closed from inside it, its button gone with it: back to the chat's message box. */
export function usePanelFocus(open: boolean): void {
  const was = useRef(open)
  useEffect(() => {
    if (was.current && !open) focusIfNowhere(sectionStart)
    was.current = open
  }, [open])
}

/**
 * The way back from a workstream opened over the Work panel's list, whose Back button goes with it: `opened` as it
 * opens, `back` once it's put away. To the card or link it was opened from, else to the list's first card.
 */
export function useWorkWayBack(): { opened: () => void; back: () => void } {
  const [way] = useState(() => {
    let opener: HTMLElement | null = null
    return {
      opened: () => {
        opener = keyboardIsNowhere() ? null : (document.activeElement as HTMLElement)
      },
      back: () => {
        const from = opener
        opener = null
        focusIfNowhere(() => {
          if (from?.isConnected && onScreen(from)) return from
          return document.querySelector<HTMLElement>('.work-panel .work-card-head') ?? document.querySelector<HTMLElement>('.work-panel button')
        })
      }
    }
  })
  return way
}
