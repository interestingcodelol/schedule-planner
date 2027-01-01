import { differenceInDays, isBefore, parseISO } from 'date-fns'
import { computeHolidayDates } from './holidays'
import type { AppState } from './types'

/** The next day off, planned or a paid holiday, in words: "in 13 days". */
export function nextTimeOff(state: AppState, todayIso: string): string {
  const today = parseISO(todayIso)
  const trip = state.plannedVacations
    .filter((v) => v.kind !== 'logged_past' && v.endDate >= todayIso)
    // A trip under way is time off today, even when it began yesterday.
    .map((v) => parseISO(v.startDate < todayIso ? todayIso : v.startDate))
  const y = today.getFullYear()
  const holidays = [y, y + 1]
    .flatMap((year) => computeHolidayDates(state.policy, year))
    .filter((h) => !isBefore(h, today))
  const next = [...trip, ...holidays].sort((a, b) => a.getTime() - b.getTime())[0]
  if (!next) return 'not planned'
  return daysAway(differenceInDays(next, today))
}

export const daysAway = (days: number) =>
  days <= 0 ? 'today' : days === 1 ? 'tomorrow' : `in ${days} days`
