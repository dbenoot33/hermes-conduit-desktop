import { useRef, type ReactNode } from 'react'
import { useDockMotion } from '../state/dockMotion'

/** The bars around a chat's message box: one that comes or goes eases in and out. `chatKey`: the chat they're of. */
export function DockMotion({ chatKey, children }: { chatKey: string; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  useDockMotion(box, chatKey)
  return (
    <div className="dock-motion" ref={box}>
      {children}
    </div>
  )
}
