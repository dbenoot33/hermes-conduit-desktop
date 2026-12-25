/**
 * Drag and drop with dnd kit: the dragged item itself lifts and follows the
 * pointer, and in a list the others slide apart while it moves, so where it
 * lands shows before it's let go (Eric, 2026-11-30). A drag starts after the
 * pointer moves 5 px, so a click is still a click, and the click that ends a
 * drag never reaches the button under it. The keyboard reorders through each
 * item's menu (Move up, Move down, Move to a lane), so no keyboard drag is
 * wired, and dnd kit's spoken English announcements are left out.
 */
import {
  DndContext,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DndContextProps,
  type DragEndEvent,
  type Modifier,
  type UniqueIdentifier
} from '@dnd-kit/core'
import { SortableContext, arrayMove, useSortable, verticalListSortingStrategy, type SortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { useMemo, type ButtonHTMLAttributes, type CSSProperties, type HTMLAttributes, type ReactNode } from 'react'

/** No words spoken for a pointer drag: the menus are the accessible way to move things. */
const SILENT = {
  announcements: { onDragStart: () => undefined, onDragOver: () => undefined, onDragEnd: () => undefined, onDragCancel: () => undefined },
  screenReaderInstructions: { draggable: '' }
}

/** Keeps a drag on its list's axis. */
export const onlyVertical: Modifier = ({ transform }) => ({ ...transform, x: 0 })
/** Keeps a drag on a row's axis (a tab strip). */
export const onlyHorizontal: Modifier = ({ transform }) => ({ ...transform, y: 0 })

/** The pointer sensor every drag area uses: 5 px of movement starts a drag. */
export function useDragSensors() {
  return useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }))
}

/** A drag area: dnd kit's context with the app's sensor and silence, for a board or a list of lists. */
export function DragArea({ children, ...props }: Omit<DndContextProps, 'sensors' | 'accessibility'> & { children: ReactNode }) {
  const sensors = useDragSensors()
  return (
    <DndContext sensors={sensors} accessibility={SILENT} {...props}>
      {children}
    </DndContext>
  )
}

/**
 * Where a drag of `active` that ended over `over` puts it in `ids`: its new
 * order, or null when nothing moved (let go where it was, or off the list).
 */
export function reorderedIds<T extends UniqueIdentifier>(ids: readonly T[], active: UniqueIdentifier, over: UniqueIdentifier | null | undefined): T[] | null {
  if (over == null || active === over) return null
  const from = ids.indexOf(active as T)
  const to = ids.indexOf(over as T)
  if (from < 0 || to < 0) return null
  return arrayMove([...ids], from, to)
}

/**
 * Where `active` went relative to `over` after a sortable drag: before it
 * when it came from below, after it when it came from above. `null` when it
 * didn't move. For a list whose own move takes a target and a side.
 */
export function droppedBeside<T extends UniqueIdentifier>(
  ids: readonly T[],
  { active, over }: Pick<DragEndEvent, 'active' | 'over'>
): { from: T; target: T; position: 'before' | 'after' } | null {
  if (!over || active.id === over.id) return null
  const from = ids.indexOf(active.id as T)
  const to = ids.indexOf(over.id as T)
  if (from < 0 || to < 0) return null
  return { from: active.id as T, target: over.id as T, position: from < to ? 'after' : 'before' }
}

/**
 * The item whose place the dragged one would take, for a vertical list whose
 * items differ in height (a bot with its workstreams under it): the nearest of
 * the places it could land in, each where it would sit once the others have
 * slid over. With items of one height that's the closest center; by their
 * centers, one let go on the top row of a tall item went above the item before.
 */
export const nearestPlace: CollisionDetection = ({ active, collisionRect, droppableContainers, droppableRects }) => {
  const own = droppableRects.get(active.id)
  if (!own) return []
  const middle = collisionRect.top + collisionRect.height / 2
  let nearest: { id: UniqueIdentifier; distance: number } | null = null
  for (const { id } of droppableContainers) {
    const rect = droppableRects.get(id)
    if (!rect) continue
    // It takes an item's top from below, and its bottom from above.
    const top = rect.top <= own.top ? rect.top : rect.bottom - own.height
    const distance = Math.abs(top + own.height / 2 - middle)
    if (!nearest || distance < nearest.distance) nearest = { id, distance }
  }
  return nearest ? [{ id: nearest.id }] : []
}

/** A sortable list: its items slide apart around the dragged one. One list per DragArea. */
export function SortableList({
  ids,
  onMove,
  strategy = verticalListSortingStrategy,
  modifiers,
  collisionDetection = closestCenter,
  onStart,
  children
}: {
  ids: UniqueIdentifier[]
  /** A drag began: a menu open on the list closes. */
  onStart?: () => void
  /** The drag ended over another item. */
  onMove: (event: DragEndEvent) => void
  strategy?: SortingStrategy
  modifiers?: Modifier[]
  collisionDetection?: CollisionDetection
  children: ReactNode
}) {
  return (
    <DragArea
      collisionDetection={collisionDetection}
      modifiers={modifiers}
      onDragStart={onStart}
      onDragEnd={event => event.over && event.active.id !== event.over.id && onMove(event)}
    >
      <SortableContext items={ids} strategy={strategy}>
        {children}
      </SortableContext>
    </DragArea>
  )
}

/** dnd kit's own transition, set on the element, with a press's easing beside it (styles/press.css), which it would replace. */
const withPress = (transition: string | undefined) => (transition ? `${transition}, var(--press-ease)` : undefined)

/**
 * What a sortable item spreads on its element: the ref, the pointer listener
 * and the transform that slides it. dnd kit's own role and tabindex are left
 * off, since the item is already a button or a row with its own.
 */
export function useSortableItem(id: UniqueIdentifier, disabled = false) {
  const { setNodeRef, listeners, transform, transition, isDragging, isSorting } = useSortable({ id, disabled })
  const css = CSS.Translate.toString(transform)
  // One object while nothing changes, so a memoized row that takes it doesn't redraw with its list.
  return useMemo(() => {
    const style: CSSProperties = { transform: css, transition: withPress(transition), ...(isDragging ? { position: 'relative', zIndex: 5 } : null) }
    return { ref: setNodeRef, listeners: disabled ? undefined : listeners, style, isDragging, isSorting }
  }, [css, transition, isDragging, isSorting, setNodeRef, listeners, disabled])
}

/**
 * A block that sorts within its SortableContext, picked up by its first row:
 * `children` draws that row with the listeners it's given, and whatever
 * follows it (a bot's workstreams under it) rides along.
 */
export function SortableBlock({
  id,
  data,
  disabled = false,
  children,
  ...rest
}: {
  id: UniqueIdentifier
  data?: Record<string, unknown>
  disabled?: boolean
  children: (row: { listeners: ReturnType<typeof useSortable>['listeners']; dragging: boolean }) => ReactNode
} & Omit<HTMLAttributes<HTMLDivElement>, 'children' | 'id'>) {
  const { setNodeRef, listeners, transform, transition, isDragging } = useSortable({ id, data, disabled })
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition, ...(isDragging ? { position: 'relative', zIndex: 5 } : null) }}
      {...rest}
    >
      {children({ listeners: disabled ? undefined : listeners, dragging: isDragging })}
    </div>
  )
}

/**
 * A button that sorts within its SortableContext: a press is its click, a
 * drag lifts it (the class `dragging`) and the others slide aside. `data`
 * rides along on the drag for the area's collision rule and its drop.
 */
export function SortableButton({
  id,
  data,
  disabled = false,
  className,
  style,
  children,
  ...rest
}: { id: UniqueIdentifier; data?: Record<string, unknown>; disabled?: boolean; children: ReactNode } & ButtonHTMLAttributes<HTMLButtonElement>) {
  const { setNodeRef, listeners, transform, transition, isDragging } = useSortable({ id, data, disabled })
  return (
    <button
      ref={setNodeRef}
      className={isDragging ? `${className ?? ''} dragging`.trim() : className}
      style={{ ...style, transform: CSS.Translate.toString(transform), transition: withPress(transition), ...(isDragging ? { position: 'relative', zIndex: 5 } : null) }}
      {...rest}
      {...(disabled ? null : listeners)}
    >
      {children}
    </button>
  )
}
