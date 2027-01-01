import type { ComponentProps } from 'react'

/**
 * A button that can't be pressed for now but keeps the keyboard. A focused
 * button that turns `disabled` as its answer is sent drops the focus at once,
 * so a refused answer left the user nowhere and an answered card had no focus
 * to give back (requestArrival.ts). `held` says the same to a screen reader and
 * looks the same (app.css), and a press does nothing.
 */
export function HeldButton({ held, onClick, ...button }: Omit<ComponentProps<'button'>, 'disabled'> & { held: boolean }) {
  return (
    <button
      {...button}
      aria-disabled={held || undefined}
      onClick={event => {
        // A submit button's press (Enter in its form too) sends nothing either.
        if (held) event.preventDefault()
        else onClick?.(event)
      }}
    />
  )
}
