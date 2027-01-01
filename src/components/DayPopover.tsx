import { useMemo, useState, useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { format, parseISO } from 'date-fns'
import { X, Clock, CalendarOff, CalendarCheck, Pencil, History } from 'lucide-react'
import type { PlannedVacation } from '../lib/types'
import {
  hhmmToHours,
  hoursToHHMM,
  formatTimeLabel,
  roundToQuarter,
  getNowInZone,
} from '../lib/timeUtils'
import { preparePlannedEdit } from '../lib/plannedLedger'
import { answer } from '../lib/answer'
import { paydayLine } from '../lib/dayMoney'
import { usePhone } from '../lib/usePhone'
import { useSheet } from '../lib/useSheet'
import { useFocusTrap } from '../lib/useFocusTrap'
import { useAppState } from '../context'
import { AnswerBox } from './AnswerBox'
import { countWorkDays, projectBalance } from '../lib/projection'

type DayPopoverMode = 'plan' | 'log_past' | 'adjust_past'

type SaveConfig = {
  hoursPerDay?: number
  timeOffStart?: string
  timeOffEnd?: string
  hourSource: 'vacation' | 'sick' | 'bank' | 'any'
  note?: string
  asPastAbsence?: boolean
  /** A sick day that runs out of sick hours: exactly what came from where. */
  debitedFrom?: PlannedVacation['debitedFrom']
  adjustActualHoursTo?: number
}

type Props = {
  date: Date
  existing?: PlannedVacation
  hoursPerWorkDay: number
  onSave: (config: SaveConfig) => void
  onRemove: () => void
  onClose: () => void
}

function fmt(n: number): string {
  return Number.isInteger(n) ? String(n) : (Math.round(n * 100) / 100).toString()
}

export function DayPopover({ date, existing, hoursPerWorkDay, onSave, onRemove, onClose }: Props) {
  const { state } = useAppState()
  const workStart = 8
  const workEnd = workStart + hoursPerWorkDay
  // Derive "today" from the profile timezone (not the browser's local clock)
  // so plan vs logged-past routing matches the rest of the app near midnight
  // or when the browser TZ differs from the profile TZ. The calendar cell's
  // `date` is a local-midnight Date; comparing on the formatted yyyy-MM-dd
  // string keeps the comparison timezone-agnostic and consistent with
  // CalendarDay / projection.
  const todayIso = getNowInZone(state.profile.timezone || 'America/New_York').isoDate
  const isPastDay = format(date, 'yyyy-MM-dd') < todayIso

  const payday = useMemo(
    () => (isPastDay ? null : paydayLine(state, date)),
    [state, date, isPastDay],
  )

  const mode: DayPopoverMode = isPastDay ? (existing ? 'adjust_past' : 'log_past') : 'plan'

  const [partialOrFull, setPartialOrFull] = useState<'full' | 'partial'>(
    existing?.hoursPerDay !== undefined && existing.hoursPerDay < hoursPerWorkDay
      ? 'partial'
      : 'full',
  )
  const [startTime, setStartTime] = useState(
    existing?.timeOffStart ?? `${String(workStart).padStart(2, '0')}:00`,
  )
  const [endTime, setEndTime] = useState(
    existing?.timeOffEnd ??
      hoursToHHMM(
        (existing?.timeOffStart ? hhmmToHours(existing.timeOffStart) : workStart) +
          (existing?.hoursPerDay ?? hoursPerWorkDay / 2),
      ),
  )
  const [source, setSource] = useState<'vacation' | 'sick' | 'bank' | 'any'>(
    existing?.hourSource ?? (mode === 'log_past' ? 'sick' : 'any'),
  )
  const [note, setNote] = useState(existing?.note ?? '')
  // An entry can span multiple work days; catch-up records actualHoursUsed as
  // the TOTAL across the whole span (not per-day). The adjust UI must work in
  // that same total, or it would clamp e.g. a 40h week down to an 8h/day cap
  // and silently refund the difference. Count the span's work days so we can
  // show/cap the total correctly.
  const spanWorkDays = existing
    ? Math.max(
        1,
        countWorkDays(parseISO(existing.startDate), parseISO(existing.endDate), state.policy),
      )
    : 1
  const perDayHrs = existing ? (existing.hoursPerDay ?? hoursPerWorkDay) : hoursPerWorkDay
  // Original total hours for the whole entry.
  const plannedHrs = perDayHrs * spanWorkDays
  // Ceiling when adjusting: a full work day per charged day.
  const maxAdjustHrs = spanWorkDays * hoursPerWorkDay
  const [actualHours, setActualHours] = useState<number>(existing?.actualHoursUsed ?? plannedHrs)
  const modalRef = useRef<HTMLDivElement>(null)
  useFocusTrap(modalRef, true)
  const phone = usePhone()
  const close = useSheet(modalRef, phone, onClose)

  const hoursOff =
    partialOrFull === 'full'
      ? hoursPerWorkDay
      : // A partial day is never more than a work day (07:00–19:00 used to
        // charge 12h and show "-4h working").
        Math.min(
          hoursPerWorkDay,
          Math.max(0, roundToQuarter(hhmmToHours(endTime) - hhmmToHours(startTime))),
        )

  const iso = format(date, 'yyyy-MM-dd')
  const found = useMemo(
    () =>
      existing || hoursOff <= 0
        ? null
        : answer(
            state,
            {
              start: iso,
              end: iso,
              kind: source === 'sick' ? 'sick' : 'off',
              hoursPerDay: partialOrFull === 'partial' ? hoursOff : undefined,
              source: source === 'any' || source === 'sick' ? undefined : source,
            },
            todayIso,
          ),
    [existing, hoursOff, state, iso, source, partialOrFull, todayIso],
  )

  // Ask the same chronological engine used by forecasts for this day's
  // actual draw: payday accruals precede PTO; payouts follow it. Editing first
  // unwinds any recorded part, then previews the replacement exactly once.
  const autoSplit = useMemo(() => {
    if (!existing || source !== 'any' || hoursOff <= 0) return null
    const updates = {
      hoursPerDay: partialOrFull === 'partial' ? hoursOff : undefined,
      actualHoursUsed:
        existing.hoursPerDay === (partialOrFull === 'partial' ? hoursOff : undefined)
          ? existing.actualHoursUsed
          : undefined,
      hourSource: 'any' as const,
    }
    const base = preparePlannedEdit(state, existing.id, updates)
    const retained = base.plannedVacations.find((v) => v.id === existing.id)
    const proposal: PlannedVacation = {
      ...retained,
      ...updates,
      id: existing.id,
      startDate: existing.startDate,
      endDate: existing.endDate,
      hourSource: 'any',
      locked: false,
      kind: 'planned',
    }
    const projection = projectBalance(
      {
        ...base,
        plannedVacations: [...base.plannedVacations.filter((v) => v.id !== proposal.id), proposal],
      },
      date,
    )
    const pending = projection.events.find(
      (e) => e.vacationId === proposal.id && e.date === format(date, 'yyyy-MM-dd'),
    )
    const booked = proposal.appliedDeductions?.find(
      (row) => row.date === format(date, 'yyyy-MM-dd'),
    )
    const event =
      pending ?? (booked ? { drawn: booked.drawn, requestedHours: booked.hours } : undefined)
    if (!event?.drawn) return { bank: 0, vacation: 0, sick: 0, short: 0 }
    const { bank, vacation, sick } = event.drawn
    return {
      bank,
      vacation,
      sick,
      short: Math.max(0, (event.requestedHours ?? hoursOff) - bank - vacation - sick),
    }
  }, [source, hoursOff, state, date, existing, partialOrFull])

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close()
    }
    document.addEventListener('keydown', handleKey)
    return () => document.removeEventListener('keydown', handleKey)
  }, [close])

  useEffect(() => {
    modalRef.current?.focus()
    // The sheet holds the page still by itself.
    if (phone) return
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = previousOverflow
    }
  }, [phone])

  const handleSave = () => {
    if (mode === 'adjust_past') {
      onSave({
        hourSource: source,
        adjustActualHoursTo: roundToQuarter(actualHours),
      })
      return
    }
    const config: SaveConfig = {
      hoursPerDay: partialOrFull === 'partial' ? hoursOff : undefined,
      timeOffStart: partialOrFull === 'partial' ? startTime : undefined,
      timeOffEnd: partialOrFull === 'partial' ? endTime : undefined,
      hourSource: source === 'any' && found ? found.source : source,
      note: note || undefined,
      asPastAbsence: mode === 'log_past' || !!found?.split,
      debitedFrom: found?.split ? { ...found.split, bank: 0 } : undefined,
    }
    onSave(config)
  }

  // Visualization: continuous bar from workStart → workEnd with off region highlighted.
  const dayHours = workEnd - workStart
  const offStartFrac = Math.max(0, (hhmmToHours(startTime) - workStart) / dayHours)
  const offEndFrac = Math.min(1, (hhmmToHours(endTime) - workStart) / dayHours)
  const workStartHHMM = `${String(workStart).padStart(2, '0')}:00`
  const workEndHHMM = `${String(workEnd).padStart(2, '0')}:00`

  /** Snap a new time to the 15-minute grid in the direction of change, so a
   *  browser that steps minutes by 1 still lands on quarter-hour boundaries. */
  const snapDirectional = (nextHours: number, prevHours: number): number => {
    if (nextHours > prevHours) return Math.ceil(nextHours * 4) / 4
    if (nextHours < prevHours) return Math.floor(nextHours * 4) / 4
    return Math.round(nextHours * 4) / 4
  }

  const clampToDay = (h: number) => Math.max(0, Math.min(23.75, h))

  const onStartChange = (v: string) => {
    const snapped = clampToDay(snapDirectional(hhmmToHours(v), hhmmToHours(startTime)))
    setStartTime(hoursToHHMM(snapped))
    if (snapped >= hhmmToHours(endTime)) {
      setEndTime(hoursToHHMM(Math.min(23.75, snapped + 0.25)))
    }
  }

  const onEndChange = (v: string) => {
    const snapped = clampToDay(snapDirectional(hhmmToHours(v), hhmmToHours(endTime)))
    setEndTime(hoursToHHMM(snapped))
    if (snapped <= hhmmToHours(startTime)) {
      setStartTime(hoursToHHMM(Math.max(0, snapped - 0.25)))
    }
  }

  /** Keep arrow keys inside the modal so they can't leak into the calendar's
   *  month navigation (CalendarView listens for ArrowLeft/Right). */
  const stopArrowPropagation = (e: React.KeyboardEvent) => {
    if (e.key.startsWith('Arrow')) e.stopPropagation()
  }

  if (mode === 'adjust_past' && existing) {
    const diff = roundToQuarter(actualHours) - plannedHrs
    // Name the pool(s) that actually move. A refund reverses the recorded
    // per-pool debit (debitedFrom) — so a bank-funded 'any' absence refunds to
    // bank, not vacation. A further deduction follows the bank → vacation →
    // sick auto-drain order an 'any' entry uses.
    const debited = existing.debitedFrom
    const refundPoolLabel = (() => {
      if (debited) {
        const pools = (['bank', 'vacation', 'sick'] as const).filter((p) => debited[p] > 0)
        if (pools.length > 0) return pools.join('/')
      }
      return existing.hourSource === 'any' ? 'vacation' : existing.hourSource
    })()
    const deductPoolLabel =
      existing.hourSource === 'any' ? 'bank/vacation/sick' : existing.hourSource
    return createPortal(
      <div
        className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 sm:bg-black/40 sm:p-4 max-sm:animate-dim"
        onClick={(e) => {
          if (phone && e.target === e.currentTarget) close()
        }}
        onKeyDown={stopArrowPropagation}
      >
        <div
          ref={modalRef}
          tabIndex={-1}
          className="bg-white dark:bg-gray-900 border border-gray-200/80 dark:border-gray-700/60 outline-none max-sm:border-x-0 max-sm:border-b-0 rounded-t-2xl sm:rounded-b-2xl shadow-2xl w-full sm:max-w-sm overflow-hidden max-h-[90vh] max-sm:max-h-[90dvh] max-sm:pb-[env(safe-area-inset-bottom)] max-sm:animate-sheet-in overflow-y-auto"
          role="dialog"
          aria-modal="true"
          aria-label={`Adjust actual hours used for ${format(date, 'MMMM d')}`}
        >
          <div className="flex items-center justify-between px-5 py-4 border-b border-gray-200/60 dark:border-gray-700/40">
            <div>
              <div className="text-base font-bold flex items-center gap-2">
                <History className="w-4 h-4 text-amber-500" />
                {format(date, 'EEEE, MMM d')}
              </div>
              <div className="text-sm text-gray-500 dark:text-gray-400 mt-0.5">
                Adjust actual hours used
              </div>
            </div>
            <button
              onClick={close}
              className="w-11 h-11 -mr-2 shrink-0 flex items-center justify-center rounded-lg text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white"
              title="Close"
              aria-label="Close"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="p-5 space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div className="rounded-xl bg-gray-50 dark:bg-gray-800/60 px-3 py-2.5">
                <div className="text-xs font-semibold text-gray-500 dark:text-gray-400">
                  Originally
                </div>
                <div className="text-lg font-bold tabular-nums mt-0.5">{fmt(plannedHrs)}h</div>
                {spanWorkDays > 1 && (
                  <div className="text-[11px] text-gray-400 dark:text-gray-500 mt-0.5">
                    total · {spanWorkDays} work days
                  </div>
                )}
              </div>
              <div className="rounded-xl bg-blue-50 dark:bg-blue-950/30 px-3 py-2.5 border border-blue-200/50 dark:border-blue-800/30">
                <div className="text-xs font-semibold text-blue-600 dark:text-blue-400">
                  Actually used
                </div>
                <div className="text-lg font-bold tabular-nums mt-0.5">{fmt(actualHours)}h</div>
              </div>
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-500 dark:text-gray-400 mb-1">
                Hours used (15-min increments)
              </label>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setActualHours((h) => Math.max(0, roundToQuarter(h - 0.25)))}
                  className="px-3 py-2 rounded-xl bg-gray-100 dark:bg-gray-800/60 hover:bg-gray-200 dark:hover:bg-gray-700/60 text-sm font-bold"
                  aria-label="Decrease by 15 minutes"
                >
                  −15m
                </button>
                <input
                  type="number"
                  step="0.25"
                  min="0"
                  max={maxAdjustHrs}
                  value={actualHours}
                  onChange={(e) =>
                    setActualHours(Math.min(maxAdjustHrs, Math.max(0, Number(e.target.value) || 0)))
                  }
                  className="flex-1 px-3 py-2 text-center text-base font-bold tabular-nums bg-gray-50 dark:bg-gray-800/60 border border-gray-200 dark:border-gray-700/60 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
                <button
                  onClick={() =>
                    setActualHours((h) => Math.min(maxAdjustHrs, roundToQuarter(h + 0.25)))
                  }
                  className="px-3 py-2 rounded-xl bg-gray-100 dark:bg-gray-800/60 hover:bg-gray-200 dark:hover:bg-gray-700/60 text-sm font-bold"
                  aria-label="Increase by 15 minutes"
                >
                  +15m
                </button>
              </div>
              {existing.kind === 'logged_past' && diff !== 0 && (
                <p className="mt-2 text-xs text-gray-500 dark:text-gray-400">
                  {diff > 0
                    ? `Will deduct ${fmt(diff)} more hour${Math.abs(diff) === 1 ? '' : 's'} from your ${deductPoolLabel} balance.`
                    : `Will refund ${fmt(-diff)} hour${Math.abs(diff) === 1 ? '' : 's'} back to your ${refundPoolLabel} balance.`}
                </p>
              )}
            </div>

            <div className="flex gap-2 pt-1">
              {!existing.locked && (
                <button
                  onClick={onRemove}
                  className="px-4 py-2.5 text-sm font-semibold text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20 border border-red-200 dark:border-red-800/40 rounded-xl transition-colors"
                  title="Remove this entry"
                >
                  Remove
                </button>
              )}
              <button
                onClick={handleSave}
                className="flex-1 flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold bg-blue-600 hover:bg-blue-500 text-white rounded-xl transition-colors"
              >
                <Pencil className="w-4 h-4" />
                Save adjustment
              </button>
            </div>
          </div>
        </div>
      </div>,
      document.body,
    )
  }

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 sm:bg-black/40 sm:p-4 max-sm:animate-dim"
      onClick={(e) => {
        if (phone && e.target === e.currentTarget) close()
      }}
      onKeyDown={stopArrowPropagation}
    >
      <div
        ref={modalRef}
        tabIndex={-1}
        className="bg-white dark:bg-gray-900 border border-gray-200/80 dark:border-gray-700/60 outline-none max-sm:border-x-0 max-sm:border-b-0 rounded-t-2xl sm:rounded-b-2xl shadow-2xl w-full sm:max-w-sm overflow-hidden max-h-[90vh] max-sm:max-h-[90dvh] max-sm:pb-[env(safe-area-inset-bottom)] max-sm:animate-sheet-in flex flex-col"
        role="dialog"
        aria-modal="true"
        aria-label={`${mode === 'log_past' ? 'Log past absence' : 'Plan time off'} for ${format(date, 'MMMM d')}`}
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-gray-200/60 dark:border-gray-700/40 shrink-0">
          <div>
            <div className="text-base font-bold flex items-center gap-2">
              {mode === 'log_past' && <History className="w-4 h-4 text-rose-500" />}
              {format(date, 'EEEE, MMM d')}
            </div>
            <div className="text-sm text-gray-500 dark:text-gray-400 mt-0.5">
              {mode === 'log_past'
                ? 'Log past absence'
                : `${fmt(hoursOff)}h off · ${fmt(hoursPerWorkDay - hoursOff)}h working`}
            </div>
            {payday && (
              <p className="text-sm text-emerald-700 dark:text-emerald-400 mt-0.5">{payday}</p>
            )}
          </div>
          <button
            onClick={close}
            className="w-11 h-11 -mr-2 shrink-0 flex items-center justify-center rounded-lg text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white"
            title="Close"
            aria-label="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 space-y-5 overflow-y-auto scroll-panel">
          {existing && existing.startDate !== existing.endDate && (
            <p className="rounded-xl bg-blue-500/10 p-3 text-sm text-blue-700 dark:text-blue-300">
              Editing this entire entry: {format(parseISO(existing.startDate), 'MMM d')}–
              {format(parseISO(existing.endDate), 'MMM d')}. Hours apply to each workday; removing
              it removes the whole entry.
            </p>
          )}
          <div className="flex gap-2">
            <button
              onClick={() => setPartialOrFull('full')}
              className={`flex-1 flex items-center justify-center gap-2 py-2.5 text-sm font-semibold rounded-xl border-2 transition-all ${
                partialOrFull === 'full'
                  ? 'bg-blue-600 text-white border-blue-600'
                  : 'bg-gray-50 dark:bg-gray-800/60 text-gray-600 dark:text-gray-300 border-gray-200 dark:border-gray-700/60 hover:border-blue-400'
              }`}
              title="The full day"
            >
              <CalendarOff className="w-4 h-4 max-[359px]:hidden" aria-hidden />
              Full day
            </button>
            <button
              onClick={() => {
                setPartialOrFull('partial')
                if (hhmmToHours(endTime) - hhmmToHours(startTime) >= hoursPerWorkDay) {
                  setStartTime(`${String(workStart).padStart(2, '0')}:00`)
                  setEndTime(
                    `${String(workStart + Math.floor(hoursPerWorkDay / 2)).padStart(2, '0')}:00`,
                  )
                }
              }}
              className={`flex-1 flex items-center justify-center gap-2 py-2.5 text-sm font-semibold rounded-xl border-2 transition-all ${
                partialOrFull === 'partial'
                  ? 'bg-sky-600 text-white border-sky-600'
                  : 'bg-gray-50 dark:bg-gray-800/60 text-gray-600 dark:text-gray-300 border-gray-200 dark:border-gray-700/60 hover:border-sky-400'
              }`}
              title="Part of the day (15-minute increments)"
            >
              <Clock className="w-4 h-4 max-[359px]:hidden" aria-hidden />
              Part of the day
            </button>
          </div>

          <div>
            <div className="text-sm font-medium text-gray-500 dark:text-gray-400 mb-2">
              Your day, {formatTimeLabel(workStartHHMM)} to {formatTimeLabel(workEndHHMM)}
            </div>
            <div className="relative h-10 rounded-lg overflow-hidden bg-gray-200 dark:bg-gray-700">
              {partialOrFull === 'full' ? (
                <div className="absolute inset-0 bg-blue-500" />
              ) : (
                hoursOff > 0 && (
                  <div
                    className="absolute top-0 bottom-0 bg-sky-500"
                    style={{
                      left: `${offStartFrac * 100}%`,
                      width: `${(offEndFrac - offStartFrac) * 100}%`,
                    }}
                  />
                )
              )}
              <div className="absolute inset-0 flex pointer-events-none">
                {Array.from({ length: dayHours }).map((_, i) => (
                  <div key={i} className="flex-1 border-r border-white/15 last:border-r-0" />
                ))}
              </div>
            </div>
            <div className="flex justify-between items-center mt-1.5">
              <span className="text-xs text-gray-400">{formatTimeLabel(workStartHHMM)}</span>
              <span
                className={`text-xs font-bold ${
                  partialOrFull === 'full'
                    ? 'text-blue-500'
                    : hoursOff > 0
                      ? 'text-sky-500'
                      : 'text-gray-400'
                }`}
              >
                {fmt(hoursOff)}h off
              </span>
              <span className="text-xs text-gray-400">{formatTimeLabel(workEndHHMM)}</span>
            </div>
          </div>

          {partialOrFull === 'partial' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-sm font-medium text-gray-500 dark:text-gray-400 mb-1">
                  Off from
                </label>
                <input
                  aria-label="Off from"
                  type="time"
                  step={900}
                  value={startTime}
                  onChange={(e) => onStartChange(e.target.value)}
                  className="w-full px-3 py-2.5 text-base bg-gray-50 dark:bg-gray-800/60 border border-gray-200 dark:border-gray-700/60 rounded-xl focus:outline-none focus:ring-2 focus:ring-sky-500 tabular-nums [color-scheme:dark]"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-500 dark:text-gray-400 mb-1">
                  Off until
                </label>
                <input
                  aria-label="Off until"
                  type="time"
                  step={900}
                  value={endTime}
                  onChange={(e) => onEndChange(e.target.value)}
                  className="w-full px-3 py-2.5 text-base bg-gray-50 dark:bg-gray-800/60 border border-gray-200 dark:border-gray-700/60 rounded-xl focus:outline-none focus:ring-2 focus:ring-sky-500 tabular-nums [color-scheme:dark]"
                />
              </div>
            </div>
          )}
          {partialOrFull === 'partial' && (
            <p className="max-sm:hidden text-[13px] text-gray-500 dark:text-gray-400 -mt-2">
              Type a time, or use the up and down arrows for 15 minutes at a time.
            </p>
          )}

          <div className="space-y-3">
            <div>
              <label className="block text-sm font-medium text-gray-500 dark:text-gray-400 mb-1">
                Use hours from
              </label>
              <select
                aria-label="Use hours from"
                value={source}
                onChange={(e) => setSource(e.target.value as typeof source)}
                className="w-full px-3 py-2.5 text-sm bg-gray-50 dark:bg-gray-800/60 border border-gray-200 dark:border-gray-700/60 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                {mode === 'log_past' ? (
                  <>
                    <option value="sick">Sick</option>
                    <option value="vacation">Vacation</option>
                    {!state.policy.hideBankHours && <option value="bank">Bank</option>}
                    <option value="any">Auto (best available)</option>
                  </>
                ) : (
                  <>
                    <option value="any">Auto (best available)</option>
                    <option value="vacation">Vacation</option>
                    <option value="sick">Sick</option>
                    {!state.policy.hideBankHours && <option value="bank">Bank</option>}
                  </>
                )}
              </select>
              {autoSplit && (
                <div className="mt-1.5 rounded-lg bg-blue-50 dark:bg-blue-950/30 border border-blue-200/40 dark:border-blue-800/30 px-3 py-2 text-[13px] text-blue-700 dark:text-blue-300 animate-fade-in">
                  <span className="font-bold mr-1.5">Will use:</span>
                  {autoSplit.bank > 0 || autoSplit.vacation > 0 || autoSplit.sick > 0 ? (
                    <span className="space-x-2">
                      {autoSplit.bank > 0 && (
                        <span>
                          <span className="font-bold tabular-nums">{fmt(autoSplit.bank)}h</span>{' '}
                          bank
                        </span>
                      )}
                      {autoSplit.vacation > 0 && (
                        <span>
                          <span className="font-bold tabular-nums">{fmt(autoSplit.vacation)}h</span>{' '}
                          vacation
                        </span>
                      )}
                      {autoSplit.sick > 0 && (
                        <span>
                          <span className="font-bold tabular-nums">{fmt(autoSplit.sick)}h</span>{' '}
                          sick
                        </span>
                      )}
                    </span>
                  ) : (
                    <span className="opacity-80">No hours left for this</span>
                  )}
                  {autoSplit.short > 0 && (
                    <span className="ml-2 text-amber-600 dark:text-amber-400 font-bold tabular-nums">
                      ({fmt(autoSplit.short)}h short)
                    </span>
                  )}
                </div>
              )}
            </div>
            <input
              type="text"
              placeholder={mode === 'log_past' ? 'Note (optional)' : 'Note (optional)'}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              className="w-full px-3 py-2.5 text-sm bg-gray-50 dark:bg-gray-800/60 border border-gray-200 dark:border-gray-700/60 rounded-xl placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          {found && <AnswerBox answer={found} />}

          <div className="flex gap-2 pt-1">
            {existing && !existing.locked && (
              <button
                onClick={onRemove}
                className="px-4 py-2.5 text-sm font-semibold text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20 border border-red-200 dark:border-red-800/40 rounded-xl transition-colors"
                title="Remove this time off"
              >
                Remove
              </button>
            )}
            <button
              onClick={handleSave}
              disabled={partialOrFull === 'partial' && hoursOff <= 0}
              className="flex-1 flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold bg-blue-600 hover:bg-blue-500 disabled:bg-gray-400 text-white rounded-xl transition-colors"
              title={
                mode === 'log_past'
                  ? 'Log this past absence'
                  : existing
                    ? 'Update this time off'
                    : 'Add to calendar'
              }
            >
              {mode === 'log_past' ? (
                <>
                  <History className="w-4 h-4" />
                  Log absence
                </>
              ) : (
                <>
                  <CalendarCheck className="w-4 h-4" />
                  {existing ? 'Update' : 'Add to calendar'}
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  )
}
