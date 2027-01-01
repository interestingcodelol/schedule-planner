import { addDays, differenceInCalendarDays, format, parseISO } from 'date-fns'
import { projectBalance } from './projection'
import type { AppState } from './types'

export function isPayday(state: AppState, date: Date): boolean {
  const days = differenceInCalendarDays(date, parseISO(state.profile.lastPaydayDate))
  return days >= 0 && days % Math.max(1, state.policy.payPeriodLengthDays) === 0
}

/** What a payday brings, in one line. Null on any other day. */
export function paydayLine(state: AppState, date: Date): string | null {
  if (!isPayday(state, date)) return null
  const iso = format(date, 'yyyy-MM-dd')
  // Looks a day further: a payout due today is still open today.
  const events = projectBalance(state, addDays(date, 1)).events.filter((e) => e.date === iso)
  const sum = (type: string) =>
    Math.round(
      Math.abs(events.filter((e) => e.type === type).reduce((n, e) => n + e.delta, 0)) * 100,
    ) / 100
  const earned = sum('accrual')
  const paidOut = sum('carryover_adjustment')
  return `Payday${earned ? `, +${earned} hrs vacation` : ''}.${
    paidOut ? ` ${paidOut} hrs over your limit are paid out.` : ''
  }`
}
