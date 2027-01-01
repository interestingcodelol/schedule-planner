import { useEffect, useRef } from 'react'

/** What is open on top of the page, newest last. */
const open: Array<() => void> = []
let entry = false
let leaving = false

function onPop() {
  if (leaving) {
    leaving = false
    return
  }
  if (!entry) return
  entry = false
  open.pop()?.()
  if (open.length > 0) push()
}

function push() {
  if (!entry) window.history.pushState({ over: true }, '')
  entry = true
}

/** While `active`, the phone's Back closes this instead of leaving the page. */
export function useBackCloses(active: boolean, onClose: () => void) {
  const latest = useRef(onClose)
  useEffect(() => {
    latest.current = onClose
  })
  useEffect(() => {
    if (!active) return
    const close = () => latest.current()
    window.addEventListener('popstate', onPop)
    open.push(close)
    push()
    return () => {
      const at = open.indexOf(close)
      if (at >= 0) open.splice(at, 1)
      // Later, so that a panel which opens another one keeps the same step.
      setTimeout(() => {
        if (open.length > 0 || !entry) return
        entry = false
        leaving = true
        window.history.back()
      }, 0)
    }
  }, [active])
}
