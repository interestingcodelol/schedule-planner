import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { X } from 'lucide-react'
import { useAppState } from '../context'
import { placeCard, ringAround, type Box, type Side } from '../lib/tourPlace'
import { useWide } from '../lib/useWide'

type TourStep = {
  target: string
  title: string
  description: string
  placement: Side
}
const at = (name: string) => `[data-tour="${name}"]`

const DESK: TourStep[] = [
  {
    target: at('status-cards'),
    title: 'Your hours',
    description: 'What you have now and what is coming. Press Available now to see how it adds up.',
    placement: 'bottom',
  },
  {
    target: at('calendar'),
    title: 'Your calendar',
    description:
      'Press a day to take it off. The small number is the hours you’d have by then.',
    placement: 'right',
  },
  {
    target: at('planner'),
    title: 'Can I take it?',
    description: 'Pick your dates. You see yes or not quite, what it costs, and what would work instead.',
    placement: 'left',
  },
  {
    target: at('settings'),
    title: 'The rest',
    description: 'Your settings and your backup. What’s new and this tour are under Help.',
    placement: 'bottom',
  },
]
const PHONE: TourStep[] = [
  {
    target: at('status-cards'),
    title: 'Your hours',
    description: 'What you have now and what is coming. Tap Available now to see how it adds up.',
    placement: 'bottom',
  },
  {
    target: at('calendar'),
    title: 'Your calendar',
    description: 'Tap a day to take it off. The small number is the hours you’d have by then.',
    placement: 'bottom',
  },
  {
    target: at('planner'),
    title: 'Can I take it?',
    description: 'Pick your dates. You see yes or not quite, and what would work instead.',
    placement: 'top',
  },
  {
    target: at('bar'),
    title: 'Always at hand',
    description: 'Jump to your hours, the calendar, a plan, or everything that is coming up.',
    placement: 'top',
  },
]

export function GuidedTour() {
  const { state, setShowTour } = useAppState()
  // Drop the bank-hours step when bank hours are hidden, so the tour doesn't
  // spotlight a non-existent target.
  const wide = useWide()
  const steps = useMemo(
    () =>
      (wide ? DESK : PHONE).filter(
        (s) => s.target !== at('bank-hours') || !state.policy.hideBankHours,
      ),
    [wide, state.policy.hideBankHours],
  )
  const [currentStep, setCurrentStep] = useState(0)
  const [tooltipPos, setTooltipPos] = useState({ top: 0, left: 0 })
  const [spotlightRect, setSpotlightRect] = useState<Box | null>(null)

  const active = state.showTour
  const dialogRef = useRef<HTMLDivElement>(null)
  const TOOLTIP_W = 400
  const BORDER_R = 16

  const updatePosition = useCallback(() => {
    if (!active) return
    const step = steps[currentStep]
    const el = document.querySelector(step.target)
    if (!el) return

    const screen = { width: window.innerWidth, height: window.innerHeight }
    // Bank hours stand close to their neighbor, so their ring is tighter.
    const ring = ringAround(
      el.getBoundingClientRect(),
      screen,
      step.target === at('bank-hours') ? 4 : 6,
    )
    setSpotlightRect(ring)
    const card = {
      width: Math.min(TOOLTIP_W, screen.width - 24),
      height: dialogRef.current?.offsetHeight || 260,
    }
    setTooltipPos(placeCard(ring, card, screen, step.placement))
  }, [active, currentStep, steps])

  useEffect(() => {
    if (!active) return
    // On a phone it goes to the top, so the card fits under it.
    document
      .querySelector(steps[currentStep]?.target)
      ?.scrollIntoView?.({ block: wide ? 'center' : 'start' })
    const timer = setTimeout(updatePosition, 80)
    window.addEventListener('resize', updatePosition)
    window.addEventListener('scroll', updatePosition, true)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('resize', updatePosition)
      window.removeEventListener('scroll', updatePosition, true)
    }
  }, [updatePosition, active, currentStep, steps, wide])

  const dismiss = useCallback(() => {
    setShowTour(false)
    setCurrentStep(0)
  }, [setShowTour])

  // Keyboard: Escape closes the tour, focus moves into the step card, and
  // returns to where it was when the tour ends.
  const dismissRef = useRef(dismiss)
  useEffect(() => {
    dismissRef.current = dismiss
  }, [dismiss])
  useEffect(() => {
    if (!active) return
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') dismissRef.current()
    }
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('keydown', onKey)
      if (opener?.isConnected) opener.focus()
    }
  }, [active])
  useEffect(() => {
    if (active) dialogRef.current?.focus()
  }, [active, currentStep])

  const next = () => {
    if (currentStep < steps.length - 1) {
      setCurrentStep(currentStep + 1)
    } else {
      dismiss()
    }
  }

  const prev = () => {
    if (currentStep > 0) setCurrentStep(currentStep - 1)
  }

  if (!active) return null

  // Guard against currentStep landing out of range if the step list shrank
  // (e.g. bank hours hidden while the tour was open).
  const step = steps[currentStep]
  if (!step) return null
  const isLast = currentStep === steps.length - 1

  const vw = window.innerWidth
  const vh = window.innerHeight
  const tipW = Math.min(TOOLTIP_W, vw - 24)

  return (
    <>
      <svg
        className="fixed inset-0 z-40 w-full h-full"
        style={{ pointerEvents: 'auto' }}
        onClick={dismiss}
      >
        <defs>
          <mask id="tour-mask">
            <rect x="0" y="0" width="100%" height="100%" fill="white" />
            {spotlightRect && (
              <rect
                x={spotlightRect.left}
                y={spotlightRect.top}
                width={spotlightRect.width}
                height={spotlightRect.height}
                rx={BORDER_R}
                ry={BORDER_R}
                fill="black"
              />
            )}
          </mask>
        </defs>
        <rect x="0" y="0" width={vw} height={vh} fill="rgba(0,0,0,0.55)" mask="url(#tour-mask)" />
      </svg>

      {spotlightRect && (
        <div
          className="fixed z-40 pointer-events-none"
          style={{
            top: spotlightRect.top - 2,
            left: spotlightRect.left - 2,
            width: spotlightRect.width + 4,
            height: spotlightRect.height + 4,
            borderRadius: BORDER_R + 2,
            border: '2px solid rgb(59, 130, 246)',
          }}
        />
      )}

      <div
        className="fixed z-50 rounded-2xl bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 shadow-2xl px-5 pt-3 pb-4 sm:pt-5 sm:pb-5 outline-none"
        style={{
          top: tooltipPos.top,
          left: tooltipPos.left,
          width: tipW,
        }}
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-label={`Tour step ${currentStep + 1} of ${steps.length}`}
      >
        <div className="flex items-center justify-between">
          <p className="text-sm text-gray-500 dark:text-gray-400">
            {currentStep + 1} of {steps.length}
          </p>
          <button
            onClick={dismiss}
            className="w-11 h-11 -mr-2.5 -mt-1 flex items-center justify-center text-gray-500 dark:text-gray-400 rounded-xl"
            aria-label="Close tour"
          >
            <X size={22} />
          </button>
        </div>
        <h3 className="font-semibold text-xl">{step.title}</h3>
        <p className="mt-1.5 text-base leading-relaxed text-gray-500 dark:text-gray-400 text-pretty">
          {step.description}
        </p>
        <div className="mt-4 flex items-center gap-3">
          <button
            onClick={next}
            className="flex-1 min-h-11 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-base font-semibold"
          >
            {isLast ? 'Done' : 'Next'}
          </button>
          {currentStep > 0 && (
            <button
              onClick={prev}
              className="min-h-11 px-4 rounded-xl border border-gray-200 dark:border-gray-700/60 text-base font-medium"
            >
              Back
            </button>
          )}
        </div>
      </div>
    </>
  )
}
