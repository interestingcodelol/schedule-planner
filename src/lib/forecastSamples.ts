import { addDays, format, parseISO } from 'date-fns'
import { projectBalance } from './projection'
import type { AppState } from './types'

export type ForecastMode = 'vacation' | 'sick'

export type ForecastSample = { date: Date; value: number }

/** The charted balance for one leave type on one day. This is the same value
 *  the chart's hover dot and tooltip show, so the line and the dot can't disagree. */
export function forecastValueAt(state: AppState, mode: ForecastMode, date: Date): number {
  const p = projectBalance(state, date)
  return mode === 'vacation' ? p.vacationBalance : p.sickBalance
}

/**
 * The points the forecast line is drawn through, from `today` to `rangeEnd`.
 *
 * The balance doesn't change smoothly: it jumps on the days a paycheck accrues,
 * leave is taken, sick hours are granted or the carry-over cap pays out, and
 * stays flat in between. A weekly sample joined by straight lines cuts across
 * those jumps, so the line was off the real balance for days at a time and the
 * hover dot (which shows the exact daily value) left the line. So we sample
 * every day the projection says the balance changes, plus the day before it.
 * Between those points the balance is flat, which makes each straight segment
 * exact, and the dot lands on the line on every day.
 *
 * Weekly points, year-end and `extraDates` (tier anniversaries) are kept too;
 * the dashed cap lines step on those dates.
 */
export function forecastSamples(
  state: AppState,
  mode: ForecastMode,
  today: Date,
  rangeEnd: Date,
  extraDates: Date[] = [],
): ForecastSample[] {
  const dates: Date[] = [today]
  for (let cursor = addDays(today, 7); cursor <= rangeEnd; cursor = addDays(cursor, 7)) {
    dates.push(cursor)
  }
  dates.push(rangeEnd)
  // Keep the Dec 31 point when the horizon runs past it, so the line shows the
  // exact year-end balance before the Jan 1 changes.
  const yearEnd = new Date(today.getFullYear(), 11, 31)
  if (rangeEnd > yearEnd) dates.push(yearEnd)
  dates.push(...extraDates)

  for (const event of projectBalance(state, rangeEnd).events) {
    const day = parseISO(event.date)
    if (day <= today || day > rangeEnd) continue
    dates.push(addDays(day, -1), day)
  }

  const seen = new Set<string>()
  return dates
    .sort((a, b) => a.getTime() - b.getTime())
    .filter((d) => {
      const iso = format(d, 'yyyy-MM-dd')
      if (seen.has(iso)) return false
      seen.add(iso)
      return true
    })
    .map((d) => ({ date: d, value: forecastValueAt(state, mode, d) }))
}
