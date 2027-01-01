import { useEffect, useRef, type RefObject } from 'react'

/** From here to the edge of the screen a swipe is the phone's own Back. */
const EDGE = 24
const AWAY = 48

/**
 * A finger to the left shows the next month, to the right the one before. The
 * days follow the finger and the new ones come in behind them.
 */
export function useMonthSwipe(
  ref: RefObject<HTMLElement | null>,
  active: boolean,
  turn: (by: 1 | -1) => void,
) {
  const latest = useRef(turn)
  useEffect(() => {
    latest.current = turn
  })

  useEffect(() => {
    const days = ref.current
    if (!active || !days) return
    const calm = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
    const put = (x: number, seen: number, ms = 0) => {
      days.style.setProperty('--days-x', `${x}px`)
      days.style.setProperty('--days-seen', String(seen))
      days.style.setProperty('--days-ms', `${calm() ? 0 : ms}ms`)
    }
    let from: { x: number; y: number; t: number } | null = null
    let sideways = false
    let moved = 0
    let wait: ReturnType<typeof setTimeout> | undefined

    const start = (e: TouchEvent) => {
      const { clientX: x, clientY: y } = e.touches[0]
      from =
        e.touches.length === 1 && x > EDGE && x < window.innerWidth - EDGE
          ? { x, y, t: e.timeStamp }
          : null
      sideways = false
      moved = 0
    }
    const move = (e: TouchEvent) => {
      if (!from) return
      const dx = e.touches[0].clientX - from.x
      const dy = e.touches[0].clientY - from.y
      if (!sideways) {
        if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return
        if (Math.abs(dy) > Math.abs(dx)) return void (from = null)
        sideways = true
      }
      if (e.cancelable) e.preventDefault()
      moved = dx
      put(dx * 0.5, 1 - Math.min(0.7, Math.abs(dx) / days.offsetWidth))
    }
    const end = (e: TouchEvent) => {
      if (!from || !sideways) return
      const quick = Math.abs(moved) / Math.max(1, e.timeStamp - from.t) > 0.3
      from = null
      if (e.type === 'touchcancel' || Math.abs(moved) < (quick ? 24 : days.offsetWidth / 4))
        return put(0, 1, 160)
      const by = moved < 0 ? 1 : -1
      put(moved * 0.5 - by * 24, 0, 90)
      clearTimeout(wait)
      wait = setTimeout(
        () => {
          latest.current(by)
          put(by * AWAY, 0)
          // The new days have to stand there before they can move in.
          requestAnimationFrame(() => requestAnimationFrame(() => put(0, 1, 200)))
        },
        calm() ? 0 : 90,
      )
    }

    days.addEventListener('touchstart', start, { passive: true })
    days.addEventListener('touchmove', move, { passive: false })
    days.addEventListener('touchend', end)
    days.addEventListener('touchcancel', end)
    return () => {
      clearTimeout(wait)
      put(0, 1)
      days.removeEventListener('touchstart', start)
      days.removeEventListener('touchmove', move)
      days.removeEventListener('touchend', end)
      days.removeEventListener('touchcancel', end)
    }
  }, [active, ref])
}
