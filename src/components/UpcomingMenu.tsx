import { getNowInZone } from '../lib/timeUtils'
import { usePhone } from '../lib/usePhone'
import { useSheet } from '../lib/useSheet'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { parseISO, startOfDay } from 'date-fns'
import { CalendarDays, Palmtree } from 'lucide-react'
import { useAppState } from '../context'
import { tripItselfShortfall } from '../lib/projection'
import type { AppState, PlannedVacation } from '../lib/types'
import { useUpcomingItems, type InfoEvent } from '../lib/upcomingItems'
import { navigateCalendarToDate } from '../lib/calendarNav'
import { UpcomingVacationRow } from './UpcomingVacationRow'

type UpcomingRow =
  | { kind: 'vacation'; sortDate: Date; vacation: PlannedVacation }
  | { kind: 'info'; sortDate: Date; event: InfoEvent }

type TriggerRenderArgs = {
  open: boolean
  toggle: () => void
  total: number
  hasUnaffordable: boolean
}

type Props = {
  renderTrigger?: (args: TriggerRenderArgs) => ReactNode
  align?: 'left' | 'right'
  className?: string
}

export function UpcomingMenu({ renderTrigger, align = 'left', className = '' }: Props = {}) {
  const { state } = useAppState()
  const phone = usePhone()
  const { sortedVacations, infoEvents } = useUpcomingItems()
  const mergedRows = useMemo<UpcomingRow[]>(() => {
    const rows: UpcomingRow[] = [
      ...sortedVacations.map((v) => ({
        kind: 'vacation' as const,
        sortDate: parseISO(v.startDate),
        vacation: v,
      })),
      ...infoEvents.map((e) => ({ kind: 'info' as const, sortDate: e.sortDate, event: e })),
    ]
    return rows.sort((a, b) => a.sortDate.getTime() - b.sortDate.getTime())
  }, [sortedVacations, infoEvents])
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const [coords, setCoords] = useState<{ top: number; left?: number; right?: number }>({
    top: 0,
    left: 0,
  })
  const todayIso = getNowInZone(state.profile.timezone || 'America/New_York').isoDate

  // Keyed on the date string, not a Date object: a fresh Date each render
  // used to re-run this whole check (two projections per trip) on every
  // render, including each time the menu opened.
  const hasUnaffordable = useMemo(() => {
    const today = startOfDay(parseISO(todayIso))
    return sortedVacations.some((v) => {
      const end = parseISO(v.endDate)
      if (end < today) return false
      // Same trip-aware impact check the row itself uses, gives the trip
      // credit for mid-trip accruals and the Jan 1 sick grant.
      const stateWithoutThis: AppState = {
        ...state,
        plannedVacations: state.plannedVacations.filter((p) => p.id !== v.id),
      }
      return tripItselfShortfall(stateWithoutThis, v) > 0
    })
  }, [sortedVacations, state, todayIso])

  useEffect(() => {
    // A phone's sheet covers the page: its own backdrop closes it.
    if (!open || phone) return
    const handleClick = (e: MouseEvent) => {
      const t = e.target as Node
      const inTrigger = triggerRef.current?.contains(t) ?? false
      const inPanel = panelRef.current?.contains(t) ?? false
      if (!inTrigger && !inPanel) setOpen(false)
    }
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', handleClick)
    document.addEventListener('keydown', handleKey)
    return () => {
      document.removeEventListener('mousedown', handleClick)
      document.removeEventListener('keydown', handleKey)
    }
  }, [open, phone])

  useLayoutEffect(() => {
    if (!open || !triggerRef.current) return
    const update = () => {
      if (!triggerRef.current) return
      const rect = triggerRef.current.getBoundingClientRect()
      const vw = window.innerWidth
      // Effective panel width: full-bleed (vw - 1rem) below sm, 24rem above.
      // Measure the live panel when available so this stays correct if the
      // width classes ever change.
      const panelW = panelRef.current?.offsetWidth ?? (vw < 640 ? vw - 16 : 384)
      // Largest offset that still keeps the panel's far edge 8px inside the
      // viewport. On a phone the panel is nearly full-width, so this pins it
      // to the 8px gutter instead of letting it hang off the trigger's edge.
      const maxOffset = Math.max(8, vw - panelW - 8)
      if (align === 'right') {
        setCoords({
          top: rect.bottom + 8,
          right: Math.min(Math.max(8, vw - rect.right), maxOffset),
        })
      } else {
        setCoords({
          top: rect.bottom + 8,
          left: Math.min(Math.max(8, rect.left), maxOffset),
        })
      }
    }
    update()
    window.addEventListener('resize', update)
    window.addEventListener('scroll', update, true)
    return () => {
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', update, true)
    }
  }, [open, align])

  const total = sortedVacations.length + infoEvents.length
  const close = useSheet(panelRef, phone && open, () => setOpen(false))
  const toggle = () => (open ? close() : setOpen(true))

  return (
    <div className={`relative ${className}`} ref={triggerRef}>
      {renderTrigger ? (
        renderTrigger({ open, toggle, total, hasUnaffordable })
      ) : (
        <button
          onClick={toggle}
          className={`
            flex items-center gap-2 px-3 py-1.5 rounded-lg
            bg-blue-50 dark:bg-blue-950/30
            border border-blue-200/50 dark:border-blue-800/30
            text-xs hover:bg-blue-100 dark:hover:bg-blue-900/40
            transition-colors relative
            ${hasUnaffordable ? 'border-red-300/60 dark:border-red-700/40' : ''}
          `}
          title={
            hasUnaffordable
              ? 'One or more upcoming entries are not affordable yet, click to view'
              : `View all ${total} upcoming item${total === 1 ? '' : 's'}`
          }
          aria-label="View all upcoming events"
          aria-expanded={open}
        >
          <CalendarDays className="w-3.5 h-3.5 text-blue-500" />
          <span className="text-blue-700 dark:text-blue-300 font-medium hidden sm:inline">
            All upcoming
          </span>
          <span className="text-blue-600 dark:text-blue-400 font-semibold tabular-nums px-1 rounded bg-blue-500/10 dark:bg-blue-400/10">
            {total}
          </span>
          {hasUnaffordable && (
            <span
              className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-red-500 ring-2 ring-white dark:ring-gray-900"
              aria-hidden
            />
          )}
        </button>
      )}

      {open &&
        createPortal(
          <>
            {phone && (
              <div
                className="fixed inset-0 z-[55] bg-black/50 animate-dim touch-none"
                onClick={close}
              />
            )}
            <div
              ref={panelRef}
              className="fixed z-[60] shadow-2xl overflow-y-auto overscroll-contain scroll-panel bg-white dark:bg-gray-900 border border-gray-200/80 dark:border-gray-700/60 max-sm:inset-x-0 max-sm:bottom-0 max-sm:border-x-0 max-sm:border-b-0 max-sm:rounded-t-2xl max-sm:max-h-[85dvh] max-sm:pb-[env(safe-area-inset-bottom)] max-sm:animate-sheet-in sm:rounded-xl sm:w-96 sm:max-w-[calc(100vw-1rem)] sm:max-h-[70vh] sm:animate-slide-up"
              style={
                phone
                  ? undefined
                  : {
                      top: `${coords.top}px`,
                      ...(coords.left !== undefined ? { left: `${coords.left}px` } : {}),
                      ...(coords.right !== undefined ? { right: `${coords.right}px` } : {}),
                    }
              }
              role={phone ? 'dialog' : 'menu'}
              aria-label="Upcoming"
            >
              <div className="flex items-center justify-between pl-5 pr-2 sm:pr-5 sm:py-3 border-b border-gray-200/80 dark:border-gray-700/60 sticky top-0 bg-white dark:bg-gray-900 z-10">
                <h3 className="text-base font-semibold">Upcoming</h3>
                {phone && (
                  <button
                    onClick={close}
                    className="h-12 px-3 text-sm font-semibold text-blue-600 dark:text-blue-400"
                  >
                    Done
                  </button>
                )}
              </div>

              {total === 0 ? (
                <div className="px-5 py-8 text-center">
                  <Palmtree className="w-8 h-8 text-gray-300 dark:text-gray-600 mx-auto mb-2" />
                  <p className="text-sm text-gray-400 dark:text-gray-500">No upcoming events</p>
                </div>
              ) : (
                <div className="divide-y divide-gray-100 dark:divide-gray-800/60">
                  {mergedRows.map((row) =>
                    row.kind === 'vacation' ? (
                      <UpcomingVacationRow
                        key={`v-${row.vacation.id}`}
                        vacation={row.vacation}
                        onJump={(date) => {
                          navigateCalendarToDate(date)
                          setOpen(false)
                        }}
                      />
                    ) : (
                      <button
                        key={`i-${row.event.key}`}
                        onClick={() => {
                          navigateCalendarToDate(row.event.sortDate)
                          setOpen(false)
                        }}
                        className="w-full text-left px-5 py-3 flex items-start gap-3 hover:bg-gray-50 dark:hover:bg-gray-800/30 transition-colors"
                        title={`Jump to ${row.event.label}`}
                      >
                        <row.event.icon className={`w-5 h-5 shrink-0 ${row.event.accent}`} />
                        <div className="min-w-0">
                          <div className="text-sm font-semibold truncate">{row.event.label}</div>
                          <div className="text-sm text-gray-500 dark:text-gray-400">
                            {row.event.detail}
                          </div>
                        </div>
                      </button>
                    ),
                  )}
                </div>
              )}
            </div>
          </>,
          document.body,
        )}
    </div>
  )
}
