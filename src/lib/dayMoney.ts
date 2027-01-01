import { addDays, differenceInCalendarDays, format, parseISO } from 'date-fns'
import { getCarryoverPayoutDate, projectBalance } from './projection'
import type { AppState } from './types'

export function isPayday(state: AppState, date: Date): boolean {
  const days = differenceInCalendarDays(date, parseISO(state.profile.lastPaydayDate))
  return days >= 0 && days % Math.max(1, state.policy.payPeriodLengthDays) === 0
}

const cents = (n: number) => Math.round(n * 100) / 100

/** Hours over the limit that are paid out in the month of `month`, still to come. */
export function payoutIn(
  state: AppState,
  month: Date,
  today: Date,
): { date: Date; hours: number } | null {
  // The year before too: a late-December date's payday can fall in January.
  const date = [month.getFullYear() - 1, month.getFullYear()]
    .map((y) => getCarryoverPayoutDate(state, y))
    .find((d) => d && format(d, 'yyyy-MM') === format(month, 'yyyy-MM') && d >= today)
  if (!date) return null
  const iso = format(date, 'yyyy-MM-dd')
  // Looks a day further: a payout due today is still open today.
  const paid = projectBalance(state, addDays(date, 1)).events.find(
    (e) => e.type === 'carryover_adjustment' && e.date === iso,
  )
  const hours = cents(Math.abs(paid?.delta ?? 0))
  return hours > 0 ? { date, hours } : null
}

/** What a payday brings, in one line. Null on any other day. */
export function paydayLine(state: AppState, date: Date): string | null {
  if (!isPayday(state, date)) return null
  const iso = format(date, 'yyyy-MM-dd')
  // Looks a day further: a payout due today is still open today.
  const events = projectBalance(state, addDays(date, 1)).events.filter((e) => e.date === iso)
  const sum = (type: string) =>
    cents(Math.abs(events.filter((e) => e.type === type).reduce((n, e) => n + e.delta, 0)))
  const earned = sum('accrual')
  const paidOut = sum('carryover_adjustment')
  return `Payday${earned ? `, +${earned} hrs vacation` : ''}.${
    paidOut ? ` ${paidOut} hrs over your limit are paid out.` : ''
  }`
}
