import { useState, useEffect } from 'react'
import { updateAvailable, onUpdateChange } from '../main'

export function UpdateBanner() {
  const [show, setShow] = useState(updateAvailable)

  useEffect(() => {
    const unsub = onUpdateChange(() => setShow(updateAvailable))
    return () => {
      unsub()
    }
  }, [])

  if (!show) return null

  return (
    <div
      className="fixed inset-x-0 top-0 z-40 flex items-center justify-center gap-1 pt-[env(safe-area-inset-top)] pl-4 pr-1 bg-blue-600 hover:bg-blue-500 text-white text-sm animate-slide-down"
      role="status"
    >
      <span className="py-2">There’s a new version.</span>
      <button
        onClick={() => window.location.reload()}
        className="min-h-11 px-3 font-semibold underline underline-offset-4"
      >
        Refresh
      </button>
      <button onClick={() => setShow(false)} className="min-h-11 px-3">
        Later
      </button>
    </div>
  )
}
