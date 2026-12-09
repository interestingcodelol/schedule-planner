import { useMemo, useState } from 'react'
import {
  format,
  parseISO,
  isBefore,
  startOfDay,
  differenceInDays,
  endOfYear,
  getDay,
  subDays,
} from 'date-fns'
import { Plus, AlertTriangle, CheckCircle, XCircle, CalendarSearch } from 'lucide-react'
import { useAppState } from '../context'
import { plannedHours, previewAddition } from '../lib/plannedMerge'
import { showToast } from '../lib/toastBus'
import { roundToQuarter, getNowInZone } from '../lib/timeUtils'
import {
  analyzeTripImpact,
  countWorkDays,
  earliestAffordableTripStart,
  projectBalance,
} from '../lib/projection'
import type { AppState, PlannedVacation } from '../lib/types'

function fmt(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(2)
}

export function VacationPlanner() {
  const { state, addVacation } = useAppState()
  const today = startOfDay(
    parseISO(getNowInZone(state.profile.timezone || 'America/New_York').isoDate),
  )

  const [whatIfStart, setWhatIfStart] = useState('')
  const [whatIfEnd, setWhatIfEnd] = useState('')
  const [whatIfNote, setWhatIfNote] = useState('')
  const [whatIfSource, setWhatIfSource] = useState<'vacation' | 'sick' | 'bank' | 'any'>('any')
  const [whatIfHours, setWhatIfHours] = useState('') // empty = full day
  const [whatIfError, setWhatIfError] = useState('')

  const whatIfResult = useMemo(() => {
    if (!whatIfStart || !whatIfEnd) return null
    const start = parseISO(whatIfStart)
    const end = parseISO(whatIfEnd)

    if (isBefore(end, start)) return { error: 'End date must be on or after start date' }
    if (isBefore(start, today))
      return { error: 'Choose today or a future date. Use the calendar to log past absences.' }

    const daySpan = differenceInDays(end, start)
    if (daySpan > 365) return { error: 'Vacation cannot exceed 1 year' }

    const workDays = countWorkDays(start, end, state.policy)
    // Nothing to book: don't offer to add a zero-hour entry.
    if (workDays === 0) return { error: 'Only weekends or holidays in this range: no time off needed.' }
    const rawHours = whatIfHours ? Number(whatIfHours) : state.policy.hoursPerWorkDay
    if (!Number.isFinite(rawHours) || rawHours < 0.25 || rawHours > state.policy.hoursPerWorkDay)
      return { error: `Hours per day must be between 0.25 and ${state.policy.hoursPerWorkDay}` }
    const hrsPerDay = roundToQuarter(rawHours)
    const isPartial = hrsPerDay < state.policy.hoursPerWorkDay

    const requestedTrip: PlannedVacation = {
      id: '__preview__',
      startDate: whatIfStart,
      endDate: whatIfEnd,
      hoursPerDay: isPartial ? hrsPerDay : undefined,
      hourSource: whatIfSource,
      locked: false,
      kind: 'planned',
    }

    // Preview what adding will actually save: overlapping planned entries merge
    // into one, so measure the merged entry against the plan without them, and
    // count only hours that aren't already planned.
    const preview = previewAddition(state, requestedTrip)
    if (preview.locked) {
      return {
        error: `Overlaps your locked time off ${preview.locked.startDate} to ${preview.locked.endDate}. Unlock it first.`,
      }
    }
    const planState = preview.base
    const hypotheticalTrip = preview.trip
    const mergedHours = plannedHours(hypotheticalTrip, state.policy)
    const hoursNeeded = preview.newHours
    const mergesWith = preview.overlapping

    // Project across the trip AND every subsequent planned entry so we can
    // tell three states apart:
    //   1. trip itself fits (mid-trip accruals / Jan 1 sick grant included)
    //   2. trip itself fits but pushes a later trip into deficit
    //   3. trip itself does not fit
    const latestPlannedEnd = state.plannedVacations.reduce<Date>((latest, v) => {
      const e = parseISO(v.endDate)
      return e > latest ? e : latest
    }, end)
    const horizon = endOfYear(start) > latestPlannedEnd ? endOfYear(start) : latestPlannedEnd
    const impact = analyzeTripImpact(planState, hypotheticalTrip, horizon)

    const affordable = impact.tripItselfShortfall === 0 && impact.downstreamShortfall === 0
    const conflictsLater = impact.tripItselfShortfall === 0 && impact.downstreamShortfall > 0

    // Walk existing entries chronologically and find the FIRST one whose
    // own affordability goes from OK → short once the proposed trip is
    // added. Each entry is evaluated through end-of-itself so mid-entry
    // accruals/grants are honoured (same fix as the main affordability
    // check above).
    let firstConflict: {
      label: string
      shortBy: number
      neededHrs: number
      availableHrs: number
    } | null = null
    let conflictCount = 0
    if (conflictsLater) {
      const hypotheticalState: AppState = {
        ...planState,
        plannedVacations: [...planState.plannedVacations, hypotheticalTrip],
      }
      const futureExisting = planState.plannedVacations
        .filter((v) => v.kind !== 'logged_past' && !isBefore(parseISO(v.endDate), today))
        .sort((a, b) => a.startDate.localeCompare(b.startDate))
      for (const v of futureExisting) {
        const vStart = parseISO(v.startDate)
        const vEnd = parseISO(v.endDate)
        const tripWorkDays = countWorkDays(vStart, vEnd, state.policy)
        const tripHrs =
          v.actualHoursUsed ?? (v.hoursPerDay ?? state.policy.hoursPerWorkDay) * tripWorkDays

        const baselineEnd = projectBalance(planState, vEnd)
        const stateMinusV: AppState = {
          ...hypotheticalState,
          plannedVacations: hypotheticalState.plannedVacations.filter((p) => p.id !== v.id),
        }
        const beforeAdd = projectBalance(stateMinusV, vEnd)
        const afterAdd = projectBalance(hypotheticalState, vEnd)
        const newShortfallOnV = Math.max(
          0,
          afterAdd.shortfall - beforeAdd.shortfall - baselineEnd.shortfall,
        )

        if (newShortfallOnV > 0) {
          conflictCount++
          if (!firstConflict) {
            const datePart =
              v.startDate === v.endDate
                ? format(vStart, 'MMM d')
                : `${format(vStart, 'MMM d')} – ${format(vEnd, 'MMM d')}`
            const availBeforeV = projectBalance(hypotheticalState, subDays(vStart, 1))
            firstConflict = {
              label: v.note ? `${datePart} (${v.note})` : datePart,
              shortBy: newShortfallOnV,
              neededHrs: tripHrs,
              availableHrs: availBeforeV.totalAvailable,
            }
          }
        }
      }
    }

    let suggestion: Date | null = null
    if (impact.tripItselfShortfall > 0) {
      suggestion = earliestAffordableTripStart(planState, hypotheticalTrip, parseISO(hypotheticalTrip.startDate))
    }

    let funNote = ''
    if (workDays >= 5) funNote = '🌴 A full week — nice!'
    else if (workDays >= 3) funNote = '✨ Mini vacation!'
    else if (workDays === 1 && (getDay(start) === 5 || getDay(start) === 1))
      funNote = getDay(start) === 5 ? '🎉 Long weekend ahead!' : '😎 Extended weekend!'
    else if (isPartial) funNote = '⏰ Partial day — appointment time!'

    // Hours added to balances during the trip itself — accruals from
    // paydays inside the range plus the Jan 1 sick grant if the trip spans
    // year-end. balanceAfter = balanceBefore + replenishment − hoursNeeded
    // (clamped at 0 for display purposes).
    const replenishedDuringTrip = Math.max(
      0,
      impact.balanceAfterTrip + mergedHours - impact.balanceBeforeTrip,
    )

    // Auto-mode split preview: for source='any', simulate the bank→vacation→sick
    // drain against the per-pool balances right BEFORE the trip starts. This
    // tells the user "Auto will pull X from bank, Y from vacation, Z from
    // sick" so the choice isn't a black box. We use the day-before snapshot
    // because mid-trip accruals don't replenish bank/sick — they only ever
    // add to vacation.
    let autoSplit: { bank: number; vacation: number; sick: number } | null = null
    if (whatIfSource === 'any') {
      const before = projectBalance(planState, subDays(parseISO(hypotheticalTrip.startDate), 1))
      let remaining = mergedHours
      const fromBank = Math.min(remaining, Math.max(0, before.bankBalance))
      remaining -= fromBank
      const fromVac = Math.min(remaining, Math.max(0, before.vacationBalance))
      remaining -= fromVac
      const fromSick = Math.min(remaining, Math.max(0, before.sickBalance))
      autoSplit = { bank: fromBank, vacation: fromVac, sick: fromSick }
    }

    return {
      workDays,
      hoursNeeded,
      balanceOnStart: impact.balanceBeforeTrip,
      balanceAfterTrip: impact.balanceAfterTrip,
      tripItselfShortfall: impact.tripItselfShortfall,
      replenishedDuringTrip,
      affordable,
      conflictsLater,
      cumulativeShortfall: impact.tripItselfShortfall + impact.downstreamShortfall,
      firstConflict,
      conflictCount,
      suggestion,
      funNote,
      isPartial,
      hrsPerDay,
      autoSplit,
      mergesWith,
      mergedRange: { start: hypotheticalTrip.startDate, end: hypotheticalTrip.endDate },
    }
  }, [whatIfStart, whatIfEnd, whatIfHours, whatIfSource, state, today])

  const hasAnyInput =
    !!whatIfStart || !!whatIfEnd || !!whatIfNote || !!whatIfHours || whatIfSource !== 'any'

  const handleClear = () => {
    setWhatIfStart('')
    setWhatIfEnd('')
    setWhatIfNote('')
    setWhatIfHours('')
    setWhatIfSource('any')
    setWhatIfError('')
  }

  const handleCommit = () => {
    if (!whatIfStart || !whatIfEnd) return

    const start = parseISO(whatIfStart)
    const end = parseISO(whatIfEnd)
    const daySpan = differenceInDays(end, start)

    if (isBefore(start, today)) {
      setWhatIfError('Choose today or a future date. Use the calendar to log past absences.')
      return
    }
    if (isBefore(end, start)) {
      setWhatIfError('End date must be after start date')
      return
    }
    if (daySpan > 365) {
      setWhatIfError('Vacation cannot exceed 1 year')
      return
    }
    if (countWorkDays(start, end, state.policy) === 0) {
      setWhatIfError('Only weekends or holidays in this range: no time off needed.')
      return
    }
    // Locked time off can't be changed, and adding over it would merge into it.
    const lockedOverlap = state.plannedVacations.find(
      (v) =>
        v.locked &&
        (v.kind ?? 'planned') === 'planned' &&
        v.startDate <= whatIfEnd &&
        v.endDate >= whatIfStart,
    )
    if (lockedOverlap) {
      setWhatIfError(
        `Overlaps your locked time off ${lockedOverlap.startDate} to ${lockedOverlap.endDate}. Unlock it first.`,
      )
      return
    }

    // Validate the typed per-day hours before constructing the entry. The HTML
    // min/max/step attributes are only spinner hints — a typed value bypasses
    // them. A negative value would otherwise persist and CREDIT the balance
    // when the entry elapses (a negative deduction).
    const rawHrs = whatIfHours ? Number(whatIfHours) : undefined
    if (
      rawHrs !== undefined &&
      (!Number.isFinite(rawHrs) || rawHrs < 0.25 || rawHrs > state.policy.hoursPerWorkDay)
    ) {
      setWhatIfError(`Hours per day must be between 0.25 and ${state.policy.hoursPerWorkDay}`)
      return
    }
    setWhatIfError('')
    const hrsPerDay = rawHrs !== undefined ? roundToQuarter(rawHrs) : undefined
    addVacation({
      id: crypto.randomUUID(),
      startDate: whatIfStart,
      endDate: whatIfEnd,
      hoursPerDay: hrsPerDay && hrsPerDay < state.policy.hoursPerWorkDay ? hrsPerDay : undefined,
      hourSource: whatIfSource,
      note: whatIfNote || undefined,
      locked: false,
    })
    setWhatIfStart('')
    setWhatIfEnd('')
    setWhatIfNote('')
    setWhatIfHours('')
    showToast({ message: 'Time off added to plan' })
  }

  return (
    <div className="glass-card rounded-2xl overflow-hidden">
      <div className="px-5 py-3 border-b border-gray-200/60 dark:border-gray-700/40">
        <h2 className="text-lg font-semibold">Time Off Planner</h2>
      </div>

      <div className="planner-form px-5 py-3 border-b border-gray-200/60 dark:border-gray-700/40 space-y-3">
        <div className="space-y-0.5">
          <div className="flex items-center gap-2 text-sm text-gray-600 dark:text-gray-300 font-semibold">
            <CalendarSearch className="w-4 h-4 text-white" />
            Preview time off
          </div>
          <p className="text-xs text-gray-400 dark:text-gray-500 leading-snug">
            Pick a date range to see if you have enough hours — nothing is added to your calendar
            until you click <span className="font-semibold">Add to calendar</span>.
          </p>
        </div>
        {/* Side by side once each field can show a full date and its picker
            icon; stacked on the narrowest phones. */}
        <div className="grid grid-cols-1 min-[400px]:grid-cols-2 gap-3">
          <div>
            <label
              htmlFor="planner-start"
              className="block text-sm text-gray-500 dark:text-gray-400 mb-1 font-medium"
            >
              Start
            </label>
            <input
              id="planner-start"
              type="date"
              value={whatIfStart}
              onChange={(e) => setWhatIfStart(e.target.value)}
              min={format(today, 'yyyy-MM-dd')}
              className="w-full px-3 py-2.5 text-sm bg-gray-50 dark:bg-gray-800/60 border border-gray-200 dark:border-gray-700/60 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
            />
          </div>
          <div>
            <label
              htmlFor="planner-end"
              className="block text-sm text-gray-500 dark:text-gray-400 mb-1 font-medium"
            >
              End
            </label>
            <input
              id="planner-end"
              type="date"
              value={whatIfEnd}
              onChange={(e) => setWhatIfEnd(e.target.value)}
              min={whatIfStart || format(today, 'yyyy-MM-dd')}
              className="w-full px-3 py-2.5 text-sm bg-gray-50 dark:bg-gray-800/60 border border-gray-200 dark:border-gray-700/60 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
            />
          </div>
        </div>

        {/* Hour source + partial day */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          <div className="sm:col-span-2">
            <label
              htmlFor="planner-source"
              className="block text-sm text-gray-500 dark:text-gray-400 mb-1 font-medium"
            >
              Use hours from
            </label>
            <select
              id="planner-source"
              value={whatIfSource}
              onChange={(e) => setWhatIfSource(e.target.value as typeof whatIfSource)}
              className="w-full px-3 py-2.5 text-sm bg-gray-50 dark:bg-gray-800/60 border border-gray-200 dark:border-gray-700/60 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
            >
              <option value="any">Auto (best available)</option>
              <option value="vacation">Vacation</option>
              <option value="sick">Sick</option>
              <option value="bank">Bank</option>
            </select>
          </div>
          <div>
            <label
              htmlFor="planner-hours"
              className="block text-sm text-gray-500 dark:text-gray-400 mb-1 font-medium"
            >
              Hrs/day
            </label>
            <input
              id="planner-hours"
              type="number"
              step="0.25"
              min="0.25"
              max={state.policy.hoursPerWorkDay}
              value={whatIfHours}
              onChange={(e) => setWhatIfHours(e.target.value)}
              placeholder={String(state.policy.hoursPerWorkDay)}
              title="Hours per day — leave blank for full day, or enter less for appointments"
              className="w-full px-3 py-2.5 text-sm bg-gray-50 dark:bg-gray-800/60 border border-gray-200 dark:border-gray-700/60 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent placeholder-gray-400"
            />
          </div>
        </div>

        <input
          type="text"
          aria-label="Note (optional)"
          placeholder="Note (optional)"
          value={whatIfNote}
          onChange={(e) => setWhatIfNote(e.target.value)}
          className="w-full px-3 py-2.5 text-sm bg-gray-50 dark:bg-gray-800/60 border border-gray-200 dark:border-gray-700/60 rounded-xl placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
        />

        {whatIfError && <p className="text-red-400 text-sm">{whatIfError}</p>}

        {!whatIfResult && !whatIfError && (
          <div className="planner-empty-preview rounded-xl border border-dashed border-gray-300/60 dark:border-gray-700/60 px-4 py-3.5 text-center">
            <div className="text-xs text-gray-400 dark:text-gray-500">
              Preview appears here once you pick a start and end date.
            </div>
          </div>
        )}

        {whatIfResult && !('error' in whatIfResult) && (
          <div
            className={`relative overflow-hidden rounded-xl border-l-4 ${
              whatIfResult.affordable
                ? 'bg-emerald-50 dark:bg-emerald-900/15 text-emerald-700 dark:text-emerald-300 border-emerald-500'
                : whatIfResult.conflictsLater
                  ? 'bg-amber-50 dark:bg-amber-900/15 text-amber-700 dark:text-amber-300 border-amber-500'
                  : 'bg-red-50 dark:bg-red-900/15 text-red-700 dark:text-red-300 border-red-500'
            }`}
          >
            <div className="px-4 py-3.5">
              <div className="flex items-center gap-2.5">
                {whatIfResult.affordable ? (
                  <CheckCircle className="w-6 h-6 shrink-0" />
                ) : whatIfResult.conflictsLater ? (
                  <AlertTriangle className="w-6 h-6 shrink-0" />
                ) : (
                  <XCircle className="w-6 h-6 shrink-0" />
                )}
                <div className="min-w-0">
                  <div className="text-base font-bold leading-tight">
                    {whatIfResult.affordable
                      ? 'Yes — affordable'
                      : whatIfResult.conflictsLater
                        ? 'Not enough hours overall'
                        : 'Not enough hours yet'}
                  </div>
                  {whatIfResult.affordable &&
                    whatIfResult.replenishedDuringTrip > 0 &&
                    whatIfResult.balanceOnStart < whatIfResult.hoursNeeded && (
                      <div className="text-xs font-normal opacity-90 mt-1 leading-snug">
                        Includes{' '}
                        <span className="font-semibold">
                          +{fmt(whatIfResult.replenishedDuringTrip)} hrs
                        </span>{' '}
                        added during the trip (e.g. Jan 1 sick grant or a payday).
                      </div>
                    )}
                  {whatIfResult.affordable && whatIfResult.funNote && (
                    <div className="text-xs font-normal opacity-80 mt-0.5">
                      {whatIfResult.funNote}
                    </div>
                  )}
                  {whatIfResult.mergesWith.length > 0 && (
                    <div className="text-xs font-normal opacity-90 mt-1 leading-snug">
                      Overlaps time off you already planned (
                      {whatIfResult.mergesWith
                        .map((v) =>
                          v.startDate === v.endDate
                            ? format(parseISO(v.startDate), 'MMM d')
                            : `${format(parseISO(v.startDate), 'MMM d')} – ${format(parseISO(v.endDate), 'MMM d')}`,
                        )
                        .join(', ')}
                      ). Adding merges them into one entry,{' '}
                      {format(parseISO(whatIfResult.mergedRange.start), 'MMM d')} –{' '}
                      {format(parseISO(whatIfResult.mergedRange.end), 'MMM d')}; only the new hours
                      are counted.
                    </div>
                  )}
                  {whatIfResult.conflictsLater && whatIfResult.firstConflict && (
                    <div className="text-xs font-normal opacity-90 mt-1 leading-snug">
                      Adding this would leave your{' '}
                      <span className="font-semibold">{whatIfResult.firstConflict.label}</span> time
                      off{' '}
                      <span className="font-semibold">
                        {fmt(whatIfResult.firstConflict.shortBy)} hr
                        {whatIfResult.firstConflict.shortBy === 1 ? '' : 's'} short
                      </span>{' '}
                      using its selected leave pool, after accounting for scheduled accruals.
                      {whatIfResult.conflictCount > 1 && (
                        <>
                          {' '}
                          <span className="opacity-80">
                            ({whatIfResult.conflictCount - 1} other planned trip
                            {whatIfResult.conflictCount - 1 === 1 ? '' : 's'} would also be
                            affected.)
                          </span>
                        </>
                      )}
                    </div>
                  )}
                </div>
              </div>

              <div className="mt-3 grid grid-cols-3 gap-x-2 sm:gap-x-3 gap-y-1.5 text-xs opacity-90">
                <div>
                  <div className="text-[10px] uppercase tracking-wider font-bold opacity-70">
                    Needed
                  </div>
                  <div className="font-semibold tabular-nums">
                    {fmt(whatIfResult.hoursNeeded)} hrs
                  </div>
                  <div className="text-[10px] font-normal opacity-70">
                    {whatIfResult.workDays} day{whatIfResult.workDays === 1 ? '' : 's'}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] uppercase tracking-wider font-bold opacity-70">
                    At start
                  </div>
                  <div className="font-semibold tabular-nums">
                    {fmt(whatIfResult.balanceOnStart)} hrs
                  </div>
                  <div className="text-[10px] font-normal opacity-70">of trip</div>
                </div>
                <div>
                  <div className="text-[10px] uppercase tracking-wider font-bold opacity-70">
                    After trip
                  </div>
                  <div className="font-semibold tabular-nums">
                    {fmt(whatIfResult.balanceAfterTrip)} hrs
                  </div>
                  <div className="text-[10px] font-normal opacity-70">remaining</div>
                </div>
              </div>

              {!whatIfResult.affordable &&
                !whatIfResult.conflictsLater &&
                whatIfResult.suggestion && (
                  <div className="mt-3 pt-2.5 border-t border-current/15 text-xs">
                    <span className="opacity-70">Earliest affordable: </span>
                    <span className="font-bold">
                      {format(whatIfResult.suggestion, 'EEE, MMM d, yyyy')}
                    </span>
                  </div>
                )}

              {whatIfResult.autoSplit &&
                whatIfResult.affordable &&
                (whatIfResult.autoSplit.bank > 0 ||
                  whatIfResult.autoSplit.vacation > 0 ||
                  whatIfResult.autoSplit.sick > 0) && (
                  <div className="mt-3 pt-2.5 border-t border-current/15 text-xs animate-fade-in">
                    <div className="text-[10px] uppercase tracking-wider font-bold opacity-70 mb-1">
                      Auto will use
                    </div>
                    <div className="flex flex-wrap gap-x-3 gap-y-0.5">
                      {whatIfResult.autoSplit.bank > 0 && (
                        <span>
                          <span className="font-semibold tabular-nums">
                            {fmt(whatIfResult.autoSplit.bank)}h
                          </span>{' '}
                          <span className="opacity-70">bank</span>
                        </span>
                      )}
                      {whatIfResult.autoSplit.vacation > 0 && (
                        <span>
                          <span className="font-semibold tabular-nums">
                            {fmt(whatIfResult.autoSplit.vacation)}h
                          </span>{' '}
                          <span className="opacity-70">vacation</span>
                        </span>
                      )}
                      {whatIfResult.autoSplit.sick > 0 && (
                        <span>
                          <span className="font-semibold tabular-nums">
                            {fmt(whatIfResult.autoSplit.sick)}h
                          </span>{' '}
                          <span className="opacity-70">sick</span>
                        </span>
                      )}
                    </div>
                  </div>
                )}
            </div>
          </div>
        )}

        {whatIfResult && 'error' in whatIfResult && (
          <p className="text-red-400 text-sm">{whatIfResult.error}</p>
        )}

        {(hasAnyInput || whatIfResult) && (
          <div className="flex gap-2">
            <button
              onClick={handleClear}
              className={`px-4 py-2.5 text-sm font-semibold text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-800/60 border border-gray-200 dark:border-gray-700/60 rounded-xl transition-colors ${
                whatIfResult && !('error' in whatIfResult) ? '' : 'flex-1'
              }`}
              title="Clear all fields"
            >
              Clear
            </button>
            {whatIfResult && !('error' in whatIfResult) && (
              <button
                onClick={handleCommit}
                className="flex-1 flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold bg-blue-600 hover:bg-blue-500 active:scale-[0.98] text-white rounded-xl transition-all duration-150 shadow-md shadow-blue-600/20 hover:shadow-lg hover:shadow-blue-500/30"
                title="Add this time off to your calendar"
              >
                <Plus className="w-4 h-4" />
                Add to calendar
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
