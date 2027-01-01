import { useCallback, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { subscribeToToasts, type ToastData } from '../lib/toastBus'

export function InlineToast() {
  const [toast, setToast] = useState<ToastData | null>(null)

  useEffect(() => subscribeToToasts(setToast), [])

  const dismiss = useCallback(() => setToast(null), [])

  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(dismiss, toast.duration ?? 4000)
    return () => clearTimeout(timer)
  }, [toast, dismiss])

  if (!toast || typeof document === 'undefined') return null

  // Render in a top-layer portal so toasts are always visible above modals
  // (Settings, day popovers, etc. sit at z-50). Anchoring this inline in the
  // header meant any toast fired from within a modal appeared behind it.
  return createPortal(
    <div className="toast fixed left-1/2 -translate-x-1/2 z-[60] flex items-center pl-4 rounded-xl bg-white dark:bg-gray-900 border border-gray-300 dark:border-gray-600 text-sm leading-snug shadow-2xl animate-slide-up w-max max-w-[calc(100vw-2rem)]">
      <span className="min-w-0 break-words py-3">{toast.message}</span>
      {toast.action && (
        <button
          onClick={() => {
            toast.action!.onClick()
            dismiss()
          }}
          className="min-h-11 pl-4 pr-1 text-blue-600 dark:text-blue-400 font-semibold whitespace-nowrap"
        >
          {toast.action.label}
        </button>
      )}
      <button
        onClick={dismiss}
        className="w-11 h-11 flex items-center justify-center text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white shrink-0"
        aria-label="Dismiss"
      >
        <X size={18} />
      </button>
    </div>,
    document.body,
  )
}
