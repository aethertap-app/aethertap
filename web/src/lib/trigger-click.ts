export type Point = { x: number; y: number }
export type Rect = { left: number; top: number; right: number; bottom: number }

/** Whether a point lands inside a rectangle, edges included. */
export const pointInRect = (point: Point, rect: Rect) =>
  point.x >= rect.left && point.x <= rect.right && point.y >= rect.top && point.y <= rect.bottom

/**
 * Whether the click that follows a pointerdown should be swallowed. Only for a touch or pen
 * tap on an open trigger: the open content has already dismissed as "outside" on pointerdown,
 * and the click that follows would reopen it. A mouse toggles on pointerdown, a closed
 * trigger must open on tap, and a tap outside the trigger belongs to whatever sits below it.
 */
export const swallowTriggerClick = (pointerType: string, open: boolean, point: Point, rect: Rect) =>
  open && pointerType !== 'mouse' && pointInRect(point, rect)
