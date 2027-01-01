import { getNowInZone } from '../lib/timeUtils'
import { useEffect, useRef, useState } from 'react'
import { differenceInDays, endOfYear, format, isBefore, parseISO, startOfDay } from 'date-fns'
import { CalendarDays } from 'lucide-react'
import { useAppState } from '../context'
import { analyzeTripImpact, countWorkDays } from '../lib/projection'
import type { AppState, PlannedVacation } from '../lib/types'
import { daysAway } from '../lib/nextTimeOff'
import { showToast } from '../lib/toastBus'

const SOURCE_LABELS: Record<string, string> = {
  any: '',
  vacation: 'Vacation',
  sick: 'Sick',
  bank: 'Bank',
}

const EMOJI_OPTIONS = [
  '🌴',
  '✨',
  '🎉',
  '😎',
  '⏰',
  '🏖️',
  '🎄',
  '🏥',
  '✈️',
  '🎓',
  '💼',
  '🏠',
  '🎮',
  '🧘',
  '🏕️',
  '🎵',
  '🚗',
  '👶',
  '🐾',
  '💤',
]

function fmt(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(2)
}

const FIELD =
  'w-full px-3 py-2 text-base sm:text-sm bg-white dark:bg-gray-800/60 border border-gray-200 dark:border-gray-700/60 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500'
const QUIET = 'bg-gray-100 dark:bg-gray-800 hover:bg-gray-200 dark:hover:bg-gray-700'
const BUTTON = 'h-11 sm:h-9 px-3 text-sm font-semibold rounded-lg transition-colors'

type Props = {
  vacation: PlannedVacation
  /** Called when the user clicks the row body (not an action button). */
  onJump?: (date: Date) => void
}

export function UpcomingVacationRow({ vacation, onJump }: Props) {
  const { state, addVacation, removeVacation, updateVacation } = useAppState()
  const [showEmojiPicker, setShowEmojiPicker] = useState(false)
  const [isEditing, setIsEditing] = useState(false)
  const [editStart, setEditStart] = useState(vacation.startDate)
  const [editEnd, setEditEnd] = useState(vacation.endDate)
  const [editError, setEditError] = useState('')
  const emojiRef = useRef<HTMLSpanElement>(null)
  const today = startOfDay(
    parseISO(getNowInZone(state.profile.timezone || 'America/New_York').isoDate),
  )
  const start = parseISO(vacation.startDate)
  const end = parseISO(vacation.endDate)
  const isPast = isBefore(end, today)
  const daysUntil = differenceInDays(start, today)

  const enterEdit = () => {
    setEditStart(vacation.startDate)
    setEditEnd(vacation.endDate)
    setEditError('')
    setIsEditing(true)
  }

  const cancelEdit = () => {
    setIsEditing(false)
    setEditError('')
  }

  const saveEdit = () => {
    if (!editStart || !editEnd) {
      setEditError('Both dates are required')
      return
    }
    if (editEnd < editStart) {
      setEditError('End date must be on or after start date')
      return
    }
    // Same rule as the planner: plans are for today onward; past days are
    // logged from the calendar. Moving a plan into the past used to be
    // accepted and was then silently recorded against the balance. A trip
    // already under way may shrink (back early: recorded days are refunded)
    // but may not gain days before today.
    const todayIso = format(today, 'yyyy-MM-dd')
    if (editStart < todayIso && editStart < vacation.startDate) {
      setEditError('Choose today or a future date. Use the calendar to log past absences.')
      return
    }
    // Check for collisions with OTHER existing entries (not this one).
    const conflicts = state.plannedVacations.filter(
      (v) => v.id !== vacation.id && v.startDate <= editEnd && v.endDate >= editStart,
    )
    if (conflicts.length > 0) {
      setEditError(
        `Overlaps with ${conflicts.length} existing entr${
          conflicts.length === 1 ? 'y' : 'ies'
        }, remove or merge those first`,
      )
      return
    }
    updateVacation(vacation.id, {
      startDate: editStart,
      endDate: editEnd,
    })
    showToast({ message: 'Dates updated' })
    setIsEditing(false)
  }

  useEffect(() => {
    if (!showEmojiPicker) return
    const handleClick = (e: MouseEvent) => {
      if (emojiRef.current && !emojiRef.current.contains(e.target as Node)) {
        setShowEmojiPicker(false)
      }
    }
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowEmojiPicker(false)
    }
    document.addEventListener('mousedown', handleClick)
    document.addEventListener('keydown', handleKey)
    return () => {
      document.removeEventListener('mousedown', handleClick)
      document.removeEventListener('keydown', handleKey)
    }
  }, [showEmojiPicker])

  const workDays = countWorkDays(start, end, state.policy)
  const hrsPerDay = vacation.hoursPerDay ?? state.policy.hoursPerWorkDay
  const hoursNeeded = vacation.actualHoursUsed ?? workDays * hrsPerDay
  const isPartial = hrsPerDay < state.policy.hoursPerWorkDay
  // Run the trip through analyzeTripImpact so cross-year trips get credit
  // for the Jan 1 sick grant, mid-trip paydays, etc. The vacation is
  // already in `state.plannedVacations`, so we evaluate it against state
  // sans-itself to avoid double-counting.
  const stateWithoutThis: AppState = {
    ...state,
    plannedVacations: state.plannedVacations.filter((v) => v.id !== vacation.id),
  }
  // Project across this trip AND every later planned entry (forward horizon),
  // so a trip that fits itself but pushes a LATER trip into deficit is not
  // mislabeled "Affordable". Mirrors VacationPlanner's three-state logic.
  const latestPlannedEnd = stateWithoutThis.plannedVacations.reduce<Date>((latest, v) => {
    const e = parseISO(v.endDate)
    return e > latest ? e : latest
  }, end)
  const horizon = endOfYear(start) > latestPlannedEnd ? endOfYear(start) : latestPlannedEnd
  const impact = analyzeTripImpact(stateWithoutThis, vacation, horizon)
  const conflictsLater = impact.tripItselfShortfall === 0 && impact.downstreamShortfall > 0
  const balanceOnStart = impact.balanceBeforeTrip
  const balanceAfterTrip = impact.balanceAfterTrip

  const sourceLabel = SOURCE_LABELS[vacation.hourSource] || ''
  const oneDay = vacation.startDate === vacation.endDate
  const year = start.getFullYear() !== today.getFullYear() ? `, ${start.getFullYear()}` : ''
  const when = [
    oneDay
      ? `${format(start, 'EEE, MMM d')}${year}`
      : `${format(start, 'MMM d')} to ${format(end, 'MMM d')}${year}`,
    ...(isPast ? [] : [daysAway(daysUntil)]),
  ].join(', ')
  const meta = [
    ...(oneDay ? [] : [`${workDays} day${workDays !== 1 ? 's' : ''}`]),
    `${fmt(hoursNeeded)} hrs${isPartial && !oneDay ? ` (${fmt(hrsPerDay)} a day)` : ''}${sourceLabel ? ` ${sourceLabel.toLowerCase()}` : ''}`,
    ...(vacation.locked ? ['locked'] : []),
  ].join(', ')
  const problem = isPast
    ? null
    : impact.tripItselfShortfall > 0
      ? `${fmt(impact.tripItselfShortfall)} hrs short`
      : conflictsLater
        ? `Leaves a later trip ${fmt(impact.downstreamShortfall)} hrs short`
        : null
  const balance = `${fmt(balanceOnStart)} hrs before, ${fmt(balanceAfterTrip)} hrs after`

  const toggleLock = () => updateVacation(vacation.id, { locked: !vacation.locked })
  const remove = () => {
    const deleted = { ...vacation }
    removeVacation(vacation.id)
    showToast({
      message: 'Time off removed',
      action: { label: 'Undo', onClick: () => addVacation(deleted) },
      duration: 5000,
    })
  }

  const handleRowClick = () => onJump?.(start)

  return (
    <div
      role={onJump ? 'button' : undefined}
      tabIndex={onJump ? 0 : undefined}
      onClick={onJump ? handleRowClick : undefined}
      onKeyDown={
        onJump
          ? (e) => {
              // Only when the row itself has focus: keys pressed on the Delete,
              // Lock or Save buttons (or typed into the edit fields) bubble up
              // here, and preventDefault would swallow them.
              if (e.target !== e.currentTarget) return
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                handleRowClick()
              }
            }
          : undefined
      }
      className={`px-5 py-3 transition-colors ${
        isPast ? 'opacity-40' : ''
      } ${onJump ? 'cursor-pointer hover:bg-gray-50/50 dark:hover:bg-gray-800/20' : ''}`}
      title={onJump ? `Jump to ${format(start, 'MMM d')} on the calendar` : undefined}
    >
      <div className="flex items-start gap-3">
        <span className="relative shrink-0" ref={emojiRef}>
          <button
            onClick={(e) => {
              e.stopPropagation()
              setShowEmojiPicker(!showEmojiPicker)
            }}
            className="flex items-center justify-center w-11 h-11 -m-3 text-lg leading-none"
            title="Choose a picture"
            aria-label="Choose a picture"
          >
            {vacation.customEmoji ?? <CalendarDays className="w-5 h-5 text-blue-500" aria-hidden />}
          </button>
          {showEmojiPicker && (
            <div
              className="absolute top-7 left-0 z-20 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl shadow-xl p-2 grid grid-cols-5 gap-1 w-60 sm:w-48 max-w-[calc(100vw-2rem)] animate-fade-in"
              onClick={(e) => e.stopPropagation()}
            >
              {EMOJI_OPTIONS.map((emoji) => (
                <button
                  key={emoji}
                  onClick={(e) => {
                    e.stopPropagation()
                    updateVacation(vacation.id, { customEmoji: emoji })
                    setShowEmojiPicker(false)
                  }}
                  className="max-sm:h-11 text-lg hover:bg-gray-100 dark:hover:bg-gray-700/60 hover:scale-110 active:scale-90 rounded-lg p-1 transition-all"
                >
                  {emoji}
                </button>
              ))}
              {vacation.customEmoji && (
                <button
                  onClick={(e) => {
                    e.stopPropagation()
                    updateVacation(vacation.id, { customEmoji: undefined })
                    setShowEmojiPicker(false)
                  }}
                  className="col-span-5 text-xs text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 mt-1 py-1"
                >
                  No picture
                </button>
              )}
            </div>
          )}
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold truncate">{vacation.note || 'Time off'}</div>
          <div className="text-sm text-gray-500 dark:text-gray-400">{when}</div>
          <div className="text-sm text-gray-500 dark:text-gray-400">{meta}</div>
          {problem && (
            <div
              className={`text-sm font-medium ${
                conflictsLater
                  ? 'text-amber-700 dark:text-amber-400'
                  : 'text-red-600 dark:text-red-400'
              }`}
            >
              {problem}
            </div>
          )}
        </div>
        {!isEditing && (
          <button
            onClick={(e) => {
              e.stopPropagation()
              enterEdit()
            }}
            className="shrink-0 h-11 px-3 -my-3 -mr-3 text-sm font-semibold text-blue-600 dark:text-blue-400 hover:underline underline-offset-4"
            aria-label={`Edit ${vacation.note || 'time off'}, ${when}`}
          >
            Edit
          </button>
        )}
      </div>

      {isEditing && (
        <div
          className="mt-3 space-y-3 cursor-default animate-fade-in"
          onClick={(e) => e.stopPropagation()}
        >
          {!vacation.locked && !isPast && (
            <>
              <div className="grid grid-cols-1 min-[360px]:grid-cols-2 gap-2">
                <label className="text-sm text-gray-500 dark:text-gray-400 space-y-1">
                  <span>Start</span>
                  <input
                    type="date"
                    value={editStart}
                    onChange={(e) => setEditStart(e.target.value)}
                    className={FIELD}
                  />
                </label>
                <label className="text-sm text-gray-500 dark:text-gray-400 space-y-1">
                  <span>End</span>
                  <input
                    type="date"
                    value={editEnd}
                    onChange={(e) => setEditEnd(e.target.value)}
                    min={editStart || undefined}
                    className={FIELD}
                  />
                </label>
              </div>
              {editError && <p className="text-sm text-red-600 dark:text-red-400">{editError}</p>}
            </>
          )}
          <p className="text-sm text-gray-500 dark:text-gray-400">{balance}</p>
          <div className="flex gap-2">
            {!vacation.locked && !isPast && (
              <button
                onClick={saveEdit}
                className={`${BUTTON} flex-1 bg-blue-600 hover:bg-blue-500 text-white`}
              >
                Save
              </button>
            )}
            <button onClick={toggleLock} className={`${BUTTON} ${QUIET}`}>
              {vacation.locked ? 'Unlock' : 'Lock'}
            </button>
            {!vacation.locked && (
              <button
                onClick={remove}
                className={`${BUTTON} ${QUIET} text-red-600 dark:text-red-400`}
              >
                Delete
              </button>
            )}
            <button onClick={cancelEdit} className={`${BUTTON} ${QUIET}`}>
              Close
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
