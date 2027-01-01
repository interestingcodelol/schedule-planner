import { addDays, differenceInYears, format, isSameDay, parseISO } from 'date-fns'
import { getHolidayName } from './holidays'
import { computeAccrualTier, countWorkDays, getCarryoverPayoutDate, projectBalance } from './projection'
import { hrs, plural } from './answer'
import { formatTimeLabel } from './timeUtils'
import type { AppState, PlannedVacation, ProjectionResult } from './types'

const HOLIDAY_EMOJI: Record<string, string> = {
  "New Year's Day": '🎆', 'Martin Luther King Jr. Day': '✊', "Presidents' Day": '🏛️', 'Memorial Day': '⭐', Juneteenth: '✊',
  'Independence Day': '🎇', 'Labor Day': '⚒️', 'Veterans Day': '🎖️', 'Thanksgiving Day': '🦃', 'Day after Thanksgiving': '🛍️',
  'Christmas Eve': '🎄', 'Christmas Day': '🎁',
}
export const PAY = '💰'
export const holidayEmoji = (name: string) => HOLIDAY_EMOJI[name] ?? '🏖️'

export type DayInfo = {
  day: string
  holiday: string | null
  /** Hours a paycheck adds on this day. */
  adds: number | null
  /** Hours paid out on this day, 0 on the date itself when nothing is over the limit. */
  paidOut: number | null
  /** What you would have at the end of the day. Unset for days gone by. */
  left: { total: number; vacation: number; sick: number; bank: number } | null
  /** Hours of time off on this day that nothing covers. */
  short: number
}

const balances = (p: ProjectionResult) => ({ total: p.totalAvailable, vacation: p.vacationBalance, sick: p.sickBalance, bank: p.bankBalance })
const balanceOn = (state: AppState, day: string) => balances(projectBalance(state, parseISO(day)))

/** Everything the calendar can say about one day. */
export function dayInfo(state: AppState, day: string, today: string): DayInfo {
  const date = parseISO(day)
  const holiday = getHolidayName(state.policy, date) ?? null
  if (day < today) return { day, holiday, adds: null, paidOut: null, left: null, short: 0 }
  const p = projectBalance(state, date)
  const period = Math.max(1, state.policy.payPeriodLengthDays)
  const since = Math.round((date.getTime() - parseISO(state.profile.lastPaydayDate).getTime()) / 86400000)
  const payday = since > 0 && since % period === 0
  const adds = payday ? computeAccrualTier(state.policy, differenceInYears(date, parseISO(state.profile.hireDate))).hoursPerPayPeriod : null
  // A late-December anchor's payday can fall in January, so last year's too.
  const isPayout = [date.getFullYear() - 1, date.getFullYear()].some((y) => {
    const d = getCarryoverPayoutDate(state, y)
    return d !== null && isSameDay(d, date)
  })
  let paidOut: number | null = null
  if (isPayout) {
    // One dated today is still pending, so look a day further for it.
    const events = day === today ? projectBalance(state, addDays(date, 1)).events : p.events
    paidOut = Math.abs(events.find((e) => e.type === 'carryover_adjustment' && e.date === day)?.delta ?? 0)
  }
  const short = p.events
    .filter((e) => e.type === 'vacation_deduction' && e.date === day && e.drawn)
    .reduce((sum, e) => sum + Math.max(0, (e.requestedHours ?? -e.delta) - e.drawn!.vacation - e.drawn!.sick - e.drawn!.bank), 0)
  return {
    day, holiday, adds, paidOut, short: short > 0.001 ? short : 0,
    left: balances(p),
  }
}

/** The day in sentences: on hover on a computer, under the calendar on a phone. */
export function dayLines(state: AppState, info: DayInfo, plan?: PlannedVacation): string[] {
  const out: string[] = []
  if (info.holiday) out.push(`${info.holiday}, a paid day off.`)
  if (info.adds !== null) out.push(`Payday, adds ${hrs(info.adds)} vacation hours.`)
  if (info.paidOut) out.push(`${hrs(info.paidOut)} hours over the limit are paid out.`)
  else if (info.paidOut === 0) out.push('Hours over the limit are paid out on this day. You have none.')
  if (info.short) out.push(`${plural(info.short, 'hour')} short.`)
  if (plan) {
    const whole = state.policy.hoursPerWorkDay
    const days = Math.max(1, countWorkDays(parseISO(plan.startDate), parseISO(plan.endDate), state.policy))
    const h = plan.actualHoursUsed !== undefined ? plan.actualHoursUsed / days : (plan.hoursPerDay ?? whole)
    const past = plan.kind === 'logged_past' || info.left === null
    const kind = plan.hourSource === 'any' ? '' : `${plan.hourSource} `
    const times = plan.timeOffStart && plan.timeOffEnd ? `, ${formatTimeLabel(plan.timeOffStart)} to ${formatTimeLabel(plan.timeOffEnd)}` : ''
    if (past || h < whole || times) out.push(`${past ? 'Took ' : ''}${plural(h, `${kind}hour`)}${times}.`)
    if (plan.locked) out.push('Locked.')
  }
  // After a trip means after all of it, whichever of its days this is.
  const ends = plan && info.left && plan.endDate > info.day
  const left = ends ? balanceOn(state, plan.endDate) : info.left
  if (left) {
    const { total, vacation, sick, bank } = left
    const parts = [`${hrs(vacation)} vacation`, `${hrs(sick)} sick`]
    if (!state.policy.hideBankHours && hrs(bank) !== '0') parts.push(`${hrs(bank)} bank`)
    out.push(`${plural(total, 'hour')}${ends ? ' left after it' : plan ? ' left' : ''}: ${parts.join(', ')}.`)
    if (ends) out.push(`${plural(info.left!.total, 'hour')} left on ${format(parseISO(info.day), 'MMM d')}.`)
  }
  return out
}

/** Which hours the calendar counts: the same three numbers as at a glance. */
export type Counted = 'all' | 'vacation' | 'sick'
export function counted(info: DayInfo, which: Counted): number {
  return info.left?.[which === 'all' ? 'total' : which] ?? 0
}

/** Less than two days off left: the only number on the calendar with a color. */
export const isLow = (hours: number, perDay: number) => Math.round(hours * 100) / 100 < 2 * perDay

/** This week and the ones after it, whatever month they're in. */
export const weeksAhead = (today: string, weeks = 5) => {
  const day = parseISO(today)
  return Array.from({ length: weeks }, (_, w) => Array.from({ length: 7 }, (_, i) => format(addDays(day, w * 7 + i - day.getDay()), 'yyyy-MM-dd')))
}

export const monthDays = (month: string) => {
  const first = parseISO(`${month}-01`)
  const start = addDays(first, -first.getDay())
  const last = new Date(first.getFullYear(), first.getMonth() + 1, 0)
  const weeks = Math.ceil((first.getDay() + last.getDate()) / 7)
  return Array.from({ length: weeks }, (_, w) => Array.from({ length: 7 }, (_, i) => format(addDays(start, w * 7 + i), 'yyyy-MM-dd')))
}
