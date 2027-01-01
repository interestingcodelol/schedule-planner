import { useMemo, useState } from 'react'
import { differenceInDays, format, isBefore, parseISO, startOfDay } from 'date-fns'
import { useAppState } from '../context'
import { AnswerBox } from './AnswerBox'
import { answer, dateRange, planName, plural, type Fix } from '../lib/answer'
import { previewAddition } from '../lib/plannedMerge'
import { showToast } from '../lib/toastBus'
import { roundToQuarter, getNowInZone } from '../lib/timeUtils'
import { countWorkDays } from '../lib/projection'
import type { PlannedVacation } from '../lib/types'

export function VacationPlanner() {
  const { state, addVacation, removeVacation, updateVacation } = useAppState()
  const todayIso = getNowInZone(state.profile.timezone || 'America/New_York').isoDate
  const today = useMemo(() => startOfDay(parseISO(todayIso)), [todayIso])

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
    if (workDays === 0)
      return { error: 'Only weekends or holidays in this range: no time off needed.' }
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
        error: `Overlaps your locked time off ${dateRange(preview.locked.startDate, preview.locked.endDate)}. Unlock it first.`,
      }
    }
    const sick = whatIfSource === 'sick'
    const merged = preview.overlapping.map((v) => dateRange(v.startDate, v.endDate)).join(', ')
    return {
      answer: answer(
        preview.base,
        {
          start: preview.trip.startDate,
          end: preview.trip.endDate,
          kind: sick ? 'sick' : 'off',
          hoursPerDay: preview.trip.hoursPerDay,
          source: sick || whatIfSource === 'any' ? undefined : whatIfSource,
        },
        todayIso,
      ),
      note: merged
        ? `It joins with ${merged}, which is planned already, so ${plural(preview.newHours, 'hour')} ${preview.newHours === 1 ? 'is' : 'are'} new.`
        : undefined,
    }
  }, [whatIfStart, whatIfEnd, whatIfHours, whatIfSource, state, today, todayIso])

  const found = whatIfResult && !('error' in whatIfResult) ? whatIfResult : null

  const handleFix = (fix: Fix) => {
    if (fix.type === 'later') setWhatIfStart(fix.start)
    if (fix.type !== 'trim') return setWhatIfEnd(fix.end)
    const trip = state.plannedVacations.find((v) => v.id === fix.id)
    if (!trip) return
    updateVacation(trip.id, { endDate: fix.end })
    showToast({
      message: `${planName(trip)} is now ${dateRange(trip.startDate, fix.end)}`,
      action: { label: 'Undo', onClick: () => updateVacation(trip.id, { endDate: trip.endDate }) },
      duration: 8000,
    })
  }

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
        `Overlaps your locked time off ${dateRange(lockedOverlap.startDate, lockedOverlap.endDate)}. Unlock it first.`,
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
    const id = crypto.randomUUID()
    addVacation({
      id,
      startDate: whatIfStart,
      endDate: whatIfEnd,
      hoursPerDay: hrsPerDay && hrsPerDay < state.policy.hoursPerWorkDay ? hrsPerDay : undefined,
      // Auto is the answer's own choice, so a yes never turns into sick hours.
      hourSource: whatIfSource === 'any' && found ? found.answer.source : whatIfSource,
      note: whatIfNote || undefined,
      locked: false,
    })
    setWhatIfStart('')
    setWhatIfEnd('')
    setWhatIfNote('')
    setWhatIfHours('')
    showToast({
      message: 'Added to your calendar',
      // Joined with an older plan, there is no single step back.
      action: found?.note ? undefined : { label: 'Undo', onClick: () => removeVacation(id) },
      duration: 6000,
    })
  }

  return (
    <div className="glass-card rounded-2xl overflow-hidden">
      <div className="px-5 py-3 border-b border-gray-200/60 dark:border-gray-700/40">
        <h2 className="text-lg font-semibold">Time Off Planner</h2>
        <p className="text-xs text-gray-500 dark:text-gray-400">
          See if you have enough hours first.
        </p>
      </div>

      <div className="planner-form px-5 pt-3 pb-5 border-b border-gray-200/60 dark:border-gray-700/40 space-y-3">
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
              title="Hours per day. Leave blank for full day, or enter less for appointments"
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

        {found && <AnswerBox answer={found.answer} note={found.note} onFix={handleFix} />}

        {whatIfResult && 'error' in whatIfResult && (
          <p className="text-red-400 text-sm">{whatIfResult.error}</p>
        )}

        {(hasAnyInput || whatIfResult) && (
          <div className="flex gap-2">
            <button
              onClick={handleClear}
              className={`px-4 py-2.5 text-sm font-semibold text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-800/60 border border-gray-200 dark:border-gray-700/60 rounded-xl transition-colors ${
                found ? '' : 'flex-1'
              }`}
              title="Clear all fields"
            >
              Clear
            </button>
            {found && (
              <button
                onClick={handleCommit}
                className={`flex-1 px-4 py-2.5 text-sm font-semibold active:scale-[0.98] rounded-xl transition-all duration-150 ${
                  found.answer.yes
                    ? 'bg-blue-600 hover:bg-blue-500 text-white'
                    : 'bg-gray-100 dark:bg-gray-800 hover:bg-gray-200 dark:hover:bg-gray-700'
                }`}
              >
                {found.answer.yes ? 'Add to calendar' : 'Add it anyway'}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
