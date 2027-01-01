import { useLayoutEffect, type RefObject } from 'react'

/**
 * On a computer the calendar is as high as the screen has room for. Without
 * this it would grow along when the column beside it does, and its days would
 * jump while someone fills in dates.
 */
export function useSteadyHeight(ref: RefObject<HTMLElement | null>, active: boolean) {
  useLayoutEffect(() => {
    const el = ref.current
    if (!active || !el || typeof ResizeObserver === 'undefined') return
    const fit = () => {
      const top = el.getBoundingClientRect().top + window.scrollY
      let under = 8
      for (let e = el.parentElement?.nextElementSibling; e; e = e.nextElementSibling)
        under += e.getBoundingClientRect().height + 12
      el.style.maxHeight = `${Math.max(560, Math.floor(window.innerHeight - top - under))}px`
    }
    fit()
    // What stands above it can grow or go away.
    const above = new ResizeObserver(fit)
    for (let e = el.parentElement?.previousElementSibling; e; e = e.previousElementSibling)
      above.observe(e)
    // And the line below it can be closed.
    const row = el.parentElement?.parentElement
    if (row) above.observe(row)
    window.addEventListener('resize', fit)
    return () => {
      above.disconnect()
      window.removeEventListener('resize', fit)
      el.style.maxHeight = ''
    }
  }, [active, ref])
}
