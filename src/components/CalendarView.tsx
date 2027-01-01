import { getNowInZone } from '../lib/timeUtils'
import { countWorkDays } from '../lib/projection'
import { Fragment, lazy, Suspense, useMemo, useState, useRef, useEffect, type ReactNode } from 'react'
import {
  addMonths,
  subMonths,
  startOfMonth,
  endOfMonth,
  startOfWeek,
  endOfWeek,
  eachDayOfInterval,
  format,
  parseISO,
  getDay,
  setMonth,
  setYear,
} from 'date-fns'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { useAppState } from '../context'
import { CalendarDay } from './CalendarDay'
import type { PlannedVacation } from '../lib/types'
import { getHolidayName, isHoliday, shortHoliday } from '../lib/holidays'
import { isPayday, payoutIn } from '../lib/dayMoney'
import { subscribeToCalendarNav } from '../lib/calendarNav'
import { showToast } from '../lib/toastBus'
import { useMonthSwipe } from '../lib/useMonthSwipe'
import { usePhone } from '../lib/usePhone'
import { whenIdle } from '../lib/whenIdle'
import { LazyPanelBoundary } from './LazyPanelBoundary'

// The day editor opens only on a click, so it stays out of the first-paint
// bundle. It is fetched as soon as the browser is idle, so the first click
// normally finds it already loaded.
const loadDayPopover = () => import('./DayPopover')
const DayPopover = lazy(() => loadDayPopover().then((m) => ({ default: m.DayPopover })))

/** `aside` stands at the end of the line with the colors. */
export function CalendarView({ aside }: { aside?: ReactNode }) {
  const {
    state,
    addVacation,
    removeVacation,
    updateVacation,
    addPastAbsence,
    removePastAbsence,
    adjustActualHours,
  } = useAppState()
  const phone = usePhone()
  const daysRef = useRef<HTMLDivElement>(null)
  const today = parseISO(getNowInZone(state.profile.timezone || 'America/New_York').isoDate)
  const [currentMonth, setCurrentMonth] = useState(() => startOfMonth(today))

  useEffect(() => subscribeToCalendarNav((date) => setCurrentMonth(startOfMonth(date))), [])
  useEffect(
    () =>
      whenIdle(() => {
        // A failed preload is harmless: opening the editor shows the reload notice.
        loadDayPopover().catch(() => {})
      }),
    [],
  )

  const days = useMemo(() => {
    const monthStart = startOfMonth(currentMonth)
    const monthEnd = endOfMonth(currentMonth)
    const calStart = startOfWeek(monthStart)
    const calEnd = endOfWeek(monthEnd)
    const allDays = eachDayOfInterval({ start: calStart, end: calEnd })
    // Always show 6 rows (42 days) so the calendar height is consistent
    while (allDays.length < 42) {
      const nextDay = new Date(allDays[allDays.length - 1])
      nextDay.setDate(nextDay.getDate() + 1)
      allDays.push(nextDay)
    }
    return allDays
  }, [currentMonth])

  const payout = payoutIn(state, currentMonth, today)
  /** What a phone's day has no room to say: a holiday's name, hours paid out. */
  const monthNotes = days
    .filter((d) => d.getMonth() === currentMonth.getMonth())
    .flatMap((d) => {
      const name = getHolidayName(state.policy, d)
      const paid = payout?.date.getTime() === d.getTime() && payout.hours
      const notes = [
        name && `${shortHoliday(name)}${isPayday(state, d) ? ', payday' : ''}`,
        paid && `${paid} ${paid === 1 ? 'hour' : 'hours'} paid out`,
      ].filter(Boolean)
      return notes.length ? [`${format(d, 'MMM d')}: ${notes.join(', ')}`] : []
    })

  const monthStats = useMemo(() => {
    const monthStart = startOfMonth(currentMonth)
    const monthEnd = endOfMonth(currentMonth)
    const daysInMonth = eachDayOfInterval({ start: monthStart, end: monthEnd })

    let fullDays = 0
    let partialDays = 0
    let totalHours = 0
    for (const d of daysInMonth) {
      const dateStr = format(d, 'yyyy-MM-dd')
      const dow = getDay(d)
      const isWorkDay = state.policy.workDaysPerWeek.includes(dow)
      const isHol = isHoliday(state.policy, d)
      if (!isWorkDay || isHol) continue
      const v = state.plannedVacations.find((x) => dateStr >= x.startDate && dateStr <= x.endDate)
      if (!v) continue
      const hrs =
        (v.actualHoursUsed !== undefined
          ? v.actualHoursUsed /
            Math.max(1, countWorkDays(parseISO(v.startDate), parseISO(v.endDate), state.policy))
          : undefined) ??
        v.hoursPerDay ??
        state.policy.hoursPerWorkDay
      if (hrs >= state.policy.hoursPerWorkDay) fullDays++
      else partialDays++
      totalHours += hrs
    }

    return { fullDays, partialDays, totalHours }
  }, [currentMonth, state.plannedVacations, state.policy])

  const monthLabel = (() => {
    const { fullDays, partialDays, totalHours } = monthStats
    if (fullDays === 0 && partialDays === 0) return 'No planned time off this month'
    const fmtH = (h: number) =>
      Number.isInteger(h) ? String(h) : (Math.round(h * 100) / 100).toString()
    const totalDays = fullDays + partialDays
    if (partialDays === 0) {
      return `${fullDays} full day${fullDays === 1 ? '' : 's'} off · ${fmtH(totalHours)}h`
    }
    if (fullDays === 0) {
      return `${fmtH(totalHours)}h off across ${partialDays} partial day${partialDays === 1 ? '' : 's'}`
    }
    return `${totalDays} days off (${fullDays} full, ${partialDays} partial) · ${fmtH(totalHours)}h`
  })()

  const [showMonthPicker, setShowMonthPicker] = useState(false)
  const monthPickerRef = useRef<HTMLDivElement>(null)
  const [popoverDate, setPopoverDate] = useState<Date | null>(null)
  const [popoverExisting, setPopoverExisting] = useState<PlannedVacation | undefined>()

  const handleDayClick = (date: Date) => {
    const dateStr = format(date, 'yyyy-MM-dd')
    const existing = state.plannedVacations.find(
      (v) => dateStr >= v.startDate && dateStr <= v.endDate,
    )
    if (existing?.locked) return

    setPopoverDate(date)
    setPopoverExisting(existing)
  }

  const handlePopoverSave = (config: {
    hoursPerDay?: number
    timeOffStart?: string
    timeOffEnd?: string
    hourSource: 'vacation' | 'sick' | 'bank' | 'any'
    note?: string
    asPastAbsence?: boolean
    debitedFrom?: PlannedVacation['debitedFrom']
    adjustActualHoursTo?: number
  }) => {
    if (!popoverDate) return
    const dateStr = format(popoverDate, 'yyyy-MM-dd')
    const id = crypto.randomUUID()
    const day = format(popoverDate, 'EEE, MMM d')
    const say = (message: string, undo: () => void) =>
      showToast({ message, action: { label: 'Undo', onClick: undo }, duration: 6000 })

    if (config.adjustActualHoursTo !== undefined && popoverExisting) {
      adjustActualHours(popoverExisting.id, config.adjustActualHoursTo)
      setPopoverDate(null)
      return
    }

    if (config.asPastAbsence) {
      addPastAbsence({
        id,
        startDate: dateStr,
        endDate: dateStr,
        hoursPerDay: config.hoursPerDay,
        timeOffStart: config.timeOffStart,
        timeOffEnd: config.timeOffEnd,
        hourSource: config.hourSource,
        note: config.note,
        locked: false,
        kind: 'logged_past',
        debitedFrom: config.debitedFrom,
      })
      say(`${day} logged`, () => removeVacation(id))
      setPopoverDate(null)
      return
    }

    // Editing an existing MULTI-day planned entry must NOT collapse the whole
    // span to a single day. Update its editable fields in place across the
    // entire entry, preserving startDate/endDate/kind/actualHoursUsed.
    if (popoverExisting) {
      updateVacation(popoverExisting.id, {
        hoursPerDay: config.hoursPerDay,
        actualHoursUsed:
          config.hoursPerDay === popoverExisting.hoursPerDay
            ? popoverExisting.actualHoursUsed
            : undefined,
        timeOffStart: config.timeOffStart,
        timeOffEnd: config.timeOffEnd,
        hourSource: config.hourSource,
        note: config.note,
      })
      const { hoursPerDay, actualHoursUsed, timeOffStart, timeOffEnd, hourSource, note } =
        popoverExisting
      say('Changed', () =>
        updateVacation(popoverExisting.id, {
          hoursPerDay,
          actualHoursUsed,
          timeOffStart,
          timeOffEnd,
          hourSource,
          note,
        }),
      )
      setPopoverDate(null)
      return
    }

    // New entries start with no recorded deductions.
    addVacation({
      id,
      startDate: dateStr,
      endDate: dateStr,
      hoursPerDay: config.hoursPerDay,
      timeOffStart: config.timeOffStart,
      timeOffEnd: config.timeOffEnd,
      hourSource: config.hourSource,
      note: config.note,
      locked: false,
    })
    say(`${day} is off`, () => removeVacation(id))
    setPopoverDate(null)
  }

  const handlePopoverRemove = () => {
    if (popoverExisting) {
      const deleted = { ...popoverExisting }
      // For logged-past entries, removeVacation already routes through the
      // refund path in App.tsx. Either way, restoring from the captured copy
      // recreates the entry exactly as it was — including its `kind` so the
      // refund/debit happens symmetrically on undo.
      const wasPast = deleted.kind === 'logged_past'
      removeVacation(deleted.id)
      showToast({
        message: wasPast ? 'Past absence removed' : 'Time off removed',
        action: {
          label: 'Undo',
          onClick: () => {
            if (wasPast) addPastAbsence(deleted)
            else addVacation(deleted)
          },
        },
        duration: 5000,
      })
    }
    setPopoverDate(null)
  }

  // Wired so an unused-symbol warning doesn't trip on `removePastAbsence`
  // — kept available for future call sites and for parity with the
  // App context surface.
  void removePastAbsence

  // Close month picker on click outside
  useEffect(() => {
    if (!showMonthPicker) return
    const handleClick = (e: MouseEvent) => {
      if (monthPickerRef.current && !monthPickerRef.current.contains(e.target as Node)) {
        setShowMonthPicker(false)
      }
    }
    document.addEventListener('mousedown', handleClick)
    return () => document.removeEventListener('mousedown', handleClick)
  }, [showMonthPicker])

  useMonthSwipe(daysRef, phone, (by) => setCurrentMonth((m) => addMonths(m, by)))

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowLeft') {
      e.preventDefault()
      setCurrentMonth((m) => subMonths(m, 1))
    } else if (e.key === 'ArrowRight') {
      e.preventDefault()
      setCurrentMonth((m) => addMonths(m, 1))
    }
  }

  return (
    <div
      className="glass-card rounded-2xl overflow-hidden flex flex-col h-full"
      onKeyDown={handleKeyDown}
    >
      <div className="flex items-center justify-between px-3 sm:px-5 py-3 border-b border-gray-200/60 dark:border-gray-700/40 shrink-0">
        <div className="relative" ref={monthPickerRef}>
          <button
            onClick={() => setShowMonthPicker(!showMonthPicker)}
            className="text-left hover:bg-gray-100 dark:hover:bg-gray-800/60 rounded-lg px-2 py-1 -mx-2 -my-1 transition-colors"
            title="Click to jump to a month"
          >
            <h2 className="text-base font-semibold">{format(currentMonth, 'MMMM yyyy')}</h2>
            <p className="text-xs text-gray-500 dark:text-gray-400">{monthLabel}</p>
          </button>

          {showMonthPicker && (
            <div className="absolute top-full left-0 mt-2 z-30 bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-xl shadow-xl p-3 w-72 sm:w-64 max-w-[calc(100vw-1.5rem)] animate-slide-up">
              {/* Year selector */}
              <div className="flex items-center justify-between mb-2">
                <button
                  onClick={() => setCurrentMonth((m) => setYear(m, m.getFullYear() - 1))}
                  aria-label="Previous year"
                  className="w-11 h-11 sm:w-9 sm:h-9 inline-flex items-center justify-center rounded-lg text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors"
                >
                  <ChevronLeft className="w-5 h-5" />
                </button>
                <span className="text-base font-semibold">{currentMonth.getFullYear()}</span>
                <button
                  onClick={() => setCurrentMonth((m) => setYear(m, m.getFullYear() + 1))}
                  aria-label="Next year"
                  className="w-11 h-11 sm:w-9 sm:h-9 inline-flex items-center justify-center rounded-lg text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors"
                >
                  <ChevronRight className="w-5 h-5" />
                </button>
              </div>
              {/* Month grid */}
              <div className="grid grid-cols-3 gap-1">
                {Array.from({ length: 12 }, (_, i) => {
                  const isActive = currentMonth.getMonth() === i
                  const isCurrent =
                    today.getMonth() === i && currentMonth.getFullYear() === today.getFullYear()
                  return (
                    <button
                      key={i}
                      onClick={() => {
                        setCurrentMonth(startOfMonth(setMonth(currentMonth, i)))
                        setShowMonthPicker(false)
                      }}
                      className={`h-11 sm:h-9 text-sm font-medium rounded-lg transition-colors ${
                        isActive
                          ? 'bg-blue-600 text-white'
                          : isCurrent
                            ? 'text-blue-600 dark:text-blue-400 hover:bg-gray-100 dark:hover:bg-gray-800'
                            : 'text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800'
                      }`}
                    >
                      {format(new Date(2024, i, 1), 'MMM')}
                    </button>
                  )
                })}
              </div>
            </div>
          )}
        </div>
        <div className="flex items-center -mr-2">
          <button
            onClick={() => setCurrentMonth((m) => subMonths(m, 1))}
            className="w-11 h-11 sm:w-9 sm:h-9 inline-flex items-center justify-center rounded-lg text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-800/60 transition-all duration-150"
            aria-label="Previous month"
            title="Previous month"
          >
            <ChevronLeft className="w-5 h-5" />
          </button>
          <button
            onClick={() => setCurrentMonth(startOfMonth(today))}
            className="h-11 sm:h-9 px-2 text-sm font-medium inline-flex items-center justify-center rounded-lg text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-800/60 transition-all duration-150"
            aria-label="Go to current month"
            title="Go to current month"
          >
            Today
          </button>
          <button
            onClick={() => setCurrentMonth((m) => addMonths(m, 1))}
            className="w-11 h-11 sm:w-9 sm:h-9 inline-flex items-center justify-center rounded-lg text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-800/60 transition-all duration-150"
            aria-label="Next month"
            title="Next month"
          >
            <ChevronRight className="w-5 h-5" />
          </button>
        </div>
      </div>

      <div
        ref={daysRef}
        className="month-days grid grid-cols-7 flex-1 min-h-0 border-l border-t border-gray-300/60 dark:border-gray-600/40"
        style={{ gridTemplateRows: `auto repeat(6, minmax(var(--calendar-row-min, 5rem), 1fr))` }}
      >
        {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((day, i) => (
          <div
            key={day}
            className={`text-center text-[11px] font-bold uppercase tracking-wider py-1.5 border-r border-b border-gray-300/60 dark:border-gray-600/40 ${
              i === 0 || i === 6
                ? 'text-gray-400 dark:text-gray-500 bg-gray-100/30 dark:bg-white/[0.02]'
                : 'text-gray-600 dark:text-gray-300 bg-gray-50/50 dark:bg-gray-900/30'
            }`}
          >
            {day}
          </div>
        ))}
        {days.map((day) => (
          <CalendarDay
            key={day.toISOString()}
            date={day}
            currentMonth={currentMonth}
            onDayClick={handleDayClick}
          />
        ))}
      </div>

      {/* Day modal */}
      {popoverDate && (
        <LazyPanelBoundary resetKey={popoverDate} onDismiss={() => setPopoverDate(null)}>
          <Suspense fallback={null}>
            <DayPopover
              date={popoverDate}
              existing={popoverExisting}
              hoursPerWorkDay={state.policy.hoursPerWorkDay}
              onSave={handlePopoverSave}
              onRemove={handlePopoverRemove}
              onClose={() => setPopoverDate(null)}
            />
          </Suspense>
        </LazyPanelBoundary>
      )}

      <div className="px-3 sm:px-5 py-2 border-t border-gray-200/60 dark:border-gray-700/40 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-medium text-gray-500 dark:text-gray-400 shrink-0">
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2 h-2 rounded-full bg-blue-500" />
          Planned
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2 h-2 rounded-full bg-amber-500" />
          Holiday
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2 h-2 rounded-full bg-emerald-500" />
          Payday
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2 h-2 rounded-full bg-red-500" />
          Can't afford
        </span>
        {monthNotes.length > 0 && (
          <p className="sm:hidden basis-full">
            {monthNotes.map((note, i) => (
              <Fragment key={note}>
                <span className="inline-block">
                  {note}
                  {i < monthNotes.length - 1 && ','}
                </span>{' '}
              </Fragment>
            ))}
          </p>
        )}
        {aside}
      </div>
    </div>
  )
}
