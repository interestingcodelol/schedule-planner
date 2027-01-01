import { useCallback, useEffect, useRef, type RefObject } from 'react'
import { useBackCloses } from './backCloses'

const EASE = 'transform 220ms cubic-bezier(0.32, 0.72, 0, 1)'
const still = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false

/** The nearest part between `from` and `panel` that can scroll up and down. */
function scroller(from: Element | null, panel: HTMLElement): HTMLElement | null {
  for (let e = from; e && panel.contains(e); e = e.parentElement) {
    if (e.scrollHeight > e.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(e).overflowY))
      return e as HTMLElement
  }
  return null
}

/**
 * A panel that sits at the bottom of a phone's screen: it follows the finger
 * down, closes past a third of its height or on a quick swipe, and closes on
 * Back. Returns a `close` that slides it away first.
 */
export function useSheet(
  panelRef: RefObject<HTMLElement | null>,
  active: boolean,
  onClose: () => void,
) {
  const latest = useRef(onClose)
  useEffect(() => {
    latest.current = onClose
  })

  const close = useCallback(() => {
    const panel = panelRef.current
    if (!panel || !active || still()) return latest.current()
    panel.style.transition = EASE
    panel.style.transform = 'translateY(100%)'
    setTimeout(() => latest.current(), 200)
  }, [active, panelRef])

  useBackCloses(active, close)

  useEffect(() => {
    const panel = panelRef.current
    if (!active || !panel) return
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'

    // The keyboard covers the bottom of the page, so the panel stands on top of it.
    const screen = window.visualViewport
    const fit = () => {
      const covered = window.innerHeight - screen!.height - screen!.offsetTop
      const typing = covered > 80
      panel.style.marginBottom = typing ? `${covered}px` : ''
      panel.style.maxHeight = typing ? `${screen!.height - 8}px` : ''
    }
    screen?.addEventListener('resize', fit)
    screen?.addEventListener('scroll', fit)

    let from: { x: number; y: number; part: HTMLElement | null } | null = null
    let dragging = false
    let moved = 0
    let last = { y: 0, t: 0 }
    let speed = 0

    const start = (e: TouchEvent) => {
      const target = e.target as Element
      // Fields keep their own gestures.
      if (e.touches.length !== 1 || target.closest('input, select, textarea')) return (from = null)
      const { clientX: x, clientY: y } = e.touches[0]
      from = { x, y, part: scroller(target, panel) }
      last = { y, t: e.timeStamp }
      dragging = false
      speed = 0
    }
    const move = (e: TouchEvent) => {
      if (!from) return
      const { clientX: x, clientY: y } = e.touches[0]
      const down = y - from.y
      if (!dragging) {
        if (Math.abs(down) < 6 && Math.abs(x - from.x) < 6) return
        if (down <= 0 || Math.abs(x - from.x) > down || (from.part?.scrollTop ?? 0) > 0)
          return void (from = null)
        dragging = true
        from.y = y
        panel.style.animation = 'none'
        panel.style.transition = 'none'
      }
      if (e.cancelable) e.preventDefault()
      moved = Math.max(0, y - from.y)
      if (e.timeStamp > last.t) speed = (y - last.y) / (e.timeStamp - last.t)
      last = { y, t: e.timeStamp }
      panel.style.transform = `translateY(${moved}px)`
    }
    const end = () => {
      if (!from || !dragging) return
      from = null
      dragging = false
      if (moved > panel.offsetHeight / 3 || speed > 0.5) return close()
      panel.style.transition = EASE
      panel.style.transform = 'translateY(0)'
    }

    panel.addEventListener('touchstart', start, { passive: true })
    panel.addEventListener('touchmove', move, { passive: false })
    panel.addEventListener('touchend', end)
    panel.addEventListener('touchcancel', end)
    return () => {
      document.body.style.overflow = overflow
      screen?.removeEventListener('resize', fit)
      screen?.removeEventListener('scroll', fit)
      panel.removeEventListener('touchstart', start)
      panel.removeEventListener('touchmove', move)
      panel.removeEventListener('touchend', end)
      panel.removeEventListener('touchcancel', end)
    }
  }, [active, close, panelRef])

  return close
}
