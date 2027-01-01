export type Box = { top: number; left: number; width: number; height: number }
export type Side = 'bottom' | 'top' | 'left' | 'right'

const EDGE = 12
const GAP = 14

/** The ring around what a tour step is about, never past the screen's edge. */
export function ringAround(t: Box, screen: { width: number; height: number }, pad = 6): Box {
  const top = Math.max(3, t.top - pad)
  const left = Math.max(3, t.left - pad)
  const right = Math.min(screen.width - 3, t.left + t.width + pad)
  const bottom = Math.min(screen.height - 3, t.top + t.height + pad)
  return { top, left, width: Math.max(0, right - left), height: Math.max(0, bottom - top) }
}

/** Where the card of a tour step goes: on the side asked for, else on one where
 *  it fits, and when there is no room at all at the bottom of the screen, so
 *  the start of what it is about stays in view. */
export function placeCard(ring: Box, card: { width: number; height: number }, screen: { width: number; height: number }, want: Side): { top: number; left: number } {
  const fits: Record<Side, boolean> = {
    bottom: ring.top + ring.height + GAP + card.height + EDGE <= screen.height,
    top: ring.top - GAP - card.height >= EDGE,
    left: ring.left - GAP - card.width >= EDGE,
    right: ring.left + ring.width + GAP + card.width + EDGE <= screen.width,
  }
  const side = [want, 'bottom', 'top'].find((s) => fits[s as Side]) as Side | undefined
  const within = (n: number, size: number, room: number) => Math.max(EDGE, Math.min(n, room - size - EDGE))
  const middle = within(ring.left + ring.width / 2 - card.width / 2, card.width, screen.width)
  if (!side) return { top: Math.max(EDGE, screen.height - card.height - EDGE), left: middle }
  if (side === 'bottom') return { top: ring.top + ring.height + GAP, left: middle }
  if (side === 'top') return { top: ring.top - GAP - card.height, left: middle }
  const top = within(ring.top, card.height, screen.height)
  return { top, left: side === 'left' ? ring.left - GAP - card.width : ring.left + ring.width + GAP }
}
