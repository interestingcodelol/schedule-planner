/** Run `fn` once the browser is idle (or after `timeoutMs` at the latest),
 *  for work that should never compete with first paint, such as fetching
 *  code for a screen the visitor has not opened yet. Returns a cancel
 *  function, so it can be returned straight from a React effect. */
export function whenIdle(fn: () => void, timeoutMs = 2000): () => void {
  if (typeof window.requestIdleCallback === 'function') {
    const id = window.requestIdleCallback(fn, { timeout: timeoutMs })
    return () => window.cancelIdleCallback(id)
  }
  // Safari has no requestIdleCallback.
  const id = window.setTimeout(fn, 200)
  return () => window.clearTimeout(id)
}
