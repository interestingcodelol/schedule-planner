import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { ErrorBoundary } from './components/ErrorBoundary'
import { knowsNewLook } from './lib/look'
import { keepPlanBeforeNewLook } from './lib/storage'
import { startUpdateChecker } from './lib/updateChecker'

/** Module-level flag flipped by the update checker. Components subscribe via
 *  onUpdateChange to be notified when a new build is available. */
export let updateAvailable = false
const listeners = new Set<() => void>()

export function onUpdateChange(fn: () => void) {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

// Before anything reads or saves: their plan as the old look left it.
if (!knowsNewLook()) keepPlanBeforeNewLook()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
)

startUpdateChecker((available) => {
  updateAvailable = available
  listeners.forEach((fn) => fn())
})

// Opens the planner without a signal (see scripts/serviceWorker.ts).
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => {})
  })
}
