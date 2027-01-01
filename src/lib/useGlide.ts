import { useEffect, useLayoutEffect, useState } from 'react'
import { settle, tapped } from './glide'

/** A finger, a mouse or the arrow keys along a chart. Everything that moves is
 *  set straight on the page once per frame, so nothing is drawn again for it. */
export function useGlide(o: Line) {
  const [g] = useState(glide)
  useLayoutEffect(() => {
    g.set(o)
  })
  useEffect(() => g.end, [g])
  return g
}
type Line = {
  left: number
  right: number
  count: number
  stops: number[]
  draw: (x: number) => void
  show: (on: boolean) => void
}

const calm = () =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

function glide() {
  let line: Line = { left: 0, right: 0, count: 1, stops: [], draw: () => {}, show: () => {} }
  const now = () => line
  let on = false,
    x = 0,
    goal = 0,
    ease = false,
    frame = 0,
    box = 0,
    day = 0
  let down: { id: number; x: number; y: number; at: number; moved: boolean } | null = null
  let wait: ReturnType<typeof setTimeout> | undefined,
    leave: ReturnType<typeof setTimeout> | undefined
  const step = () => {
    frame = 0
    const far = goal - x
    x = ease && Math.abs(far) > 0.3 ? x + far * 0.35 : goal
    now().draw(x)
    if (x !== goal) frame = requestAnimationFrame(step)
  }
  const go = (to: number, soft = false) => {
    const { left, right, show } = now()
    goal = Math.min(right, Math.max(left, to))
    ease = soft && on && !calm()
    clearTimeout(leave)
    if (!on) {
      on = true
      // The first spot is there before it shows, so it never flies in from the side.
      x = goal
      now().draw(x)
      show(true)
    } else if (!frame) frame = requestAnimationFrame(step)
  }
  const hide = () => {
    clearTimeout(wait)
    clearTimeout(leave)
    if (frame) cancelAnimationFrame(frame)
    frame = 0
    down = null
    document.documentElement.classList.remove('sliding')
    if (on) {
      on = false
      now().show(false)
    }
  }
  const follow = (e: React.PointerEvent) => go(settle(e.clientX - box, now().stops))
  const perDay = () => (now().right - now().left) / Math.max(1, now().count - 1)
  return {
    set: (l: Line) => {
      line = l
    },
    end: hide,
    on: {
      onPointerDown(e: React.PointerEvent<HTMLElement>) {
        box = e.currentTarget.getBoundingClientRect().left
        if (e.pointerType === 'mouse') return
        if (down) return
        clearTimeout(leave)
        down = { id: e.pointerId, x: e.clientX, y: e.clientY, at: e.timeStamp, moved: false }
        document.documentElement.classList.add('sliding')
        // A finger that only wants to scroll the page is gone before this.
        clearTimeout(wait)
        const at = settle(e.clientX - box, now().stops)
        wait = setTimeout(() => go(at), 90)
      },
      onPointerMove(e: React.PointerEvent<HTMLElement>) {
        if (e.pointerType === 'mouse') {
          if (!on) box = e.currentTarget.getBoundingClientRect().left
          return follow(e)
        }
        if (!down || down.id !== e.pointerId) return
        const dx = Math.abs(e.clientX - down.x),
          dy = Math.abs(e.clientY - down.y)
        if (!down.moved && dx < 4) return
        if (!down.moved && dy > dx) return
        down.moved = true
        clearTimeout(wait)
        follow(e)
      },
      onPointerUp(e: React.PointerEvent<HTMLElement>) {
        if (e.pointerType === 'mouse' || !down || down.id !== e.pointerId) return
        const tap = !down.moved && e.timeStamp - down.at < 350
        if (!tap) return hide()
        clearTimeout(wait)
        go(tapped(e.clientX - box, now().stops), true)
        down = null
        document.documentElement.classList.remove('sliding')
        // A tap has no finger to hold it, so it stays long enough to read.
        leave = setTimeout(hide, 3000)
      },
      onPointerCancel: hide,
      onPointerLeave(e: React.PointerEvent) {
        if (e.pointerType === 'mouse') hide()
      },
      onContextMenu(e: React.MouseEvent) {
        e.preventDefault()
      },
      onBlur() {
        if (!down) hide()
      },
      onKeyDown(e: React.KeyboardEvent) {
        const { left, count, stops } = now()
        const at = on ? Math.round((goal - left) / perDay()) : day
        const ends = stops.map((s) => Math.round((s - left) / perDay()))
        const to = {
          ArrowRight: at + 1,
          ArrowUp: at + 1,
          ArrowLeft: at - 1,
          ArrowDown: at - 1,
          Home: 0,
          End: count - 1,
          PageDown: ends.find((n) => n > at) ?? count - 1,
          PageUp: [...ends].reverse().find((n) => n < at) ?? 0,
        }[e.key]
        if (e.key === 'Escape') return hide()
        if (to === undefined) return
        e.preventDefault()
        // The first press shows the day it stands on.
        day = on || !e.key.startsWith('Arrow') ? Math.min(count - 1, Math.max(0, to)) : at
        go(left + day * perDay(), true)
      },
    },
  }
}
