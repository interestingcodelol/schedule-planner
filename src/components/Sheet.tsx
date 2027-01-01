import { useEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { useFocusTrap } from '../lib/useFocusTrap'
import { usePhone } from '../lib/usePhone'
import { useSheet } from '../lib/useSheet'

type Props = {
  title: string
  onClose: () => void
  /** Always as high as it can be, so that it doesn't jump between tabs. */
  tall?: boolean
  /** Between the title and what scrolls. */
  top?: ReactNode
  children: ReactNode
}

/** One kind of panel: on a phone it comes up from the bottom and follows the
 *  finger down, on a computer it stands in the middle. */
export function Sheet({ title, onClose, tall, top, children }: Props) {
  const phone = usePhone()
  const ref = useRef<HTMLDivElement>(null)
  const close = useSheet(ref, phone, onClose)
  useFocusTrap(ref, true)

  useEffect(() => {
    ref.current?.focus()
  }, [])
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && close()
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [close])
  useEffect(() => {
    // On a phone useSheet holds the page still.
    if (phone) return
    const before = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = before
    }
  }, [phone])

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center sm:p-4">
      <div className="absolute inset-0 bg-black/50 animate-dim touch-none" onClick={close} />
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        className={`relative w-full flex flex-col overflow-hidden outline-none shadow-2xl bg-white dark:bg-gray-900 border border-gray-200/80 dark:border-gray-700/60 max-sm:border-x-0 max-sm:border-b-0 max-sm:rounded-t-2xl max-sm:animate-sheet-in sm:rounded-2xl sm:animate-slide-up ${tall ? 'h-[92dvh] sm:h-[min(46rem,85dvh)] sm:max-w-xl' : 'max-h-[85dvh] sm:max-w-md'}`}
      >
        <div
          className={`flex items-center justify-between pl-5 pr-2 shrink-0 ${top ? '' : 'border-b border-gray-200/80 dark:border-gray-700/60'}`}
        >
          <h2 className="text-base sm:text-lg font-semibold">{title}</h2>
          {phone ? (
            <button
              onClick={close}
              className="h-12 px-3 text-sm font-semibold text-blue-600 dark:text-blue-400"
            >
              Done
            </button>
          ) : (
            <button
              onClick={close}
              aria-label="Close"
              className="w-11 h-14 flex items-center justify-center text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white"
            >
              <X className="w-5 h-5" aria-hidden />
            </button>
          )}
        </div>
        {top}
        <div className="flex-1 overflow-y-auto overscroll-contain px-5 pt-4 pb-[calc(1.25rem+env(safe-area-inset-bottom))]">
          {children}
        </div>
      </div>
    </div>,
    document.body,
  )
}
