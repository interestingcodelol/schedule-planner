import {
  addDays, addMonths, addYears, differenceInCalendarDays, differenceInDays, differenceInYears, endOfYear, format, parseISO, startOfYear, subDays,
} from 'date-fns'
import { bookedTitle, hrs, planName, plural, standing } from './answer'
import { checkPlans } from './dayVerdict'
import { computeHolidayDates, getHolidayName, shortHoliday } from './holidays'
import {
  accrualForPeriod, computeAccrualTier, countWorkDays, getCarryoverOutlook, getCurrentBalanceSummary, getNextBankPayout, getNextPayday, getSickOutlook, projectBalance,
} from './projection'
import type { AppState } from './types'

export type Fact = {
  id: 'now' | 'vacation' | 'sick' | 'bank' | 'rate' | 'payday' | 'next' | 'end'
  name: string
  value: string
  unit?: string
  notes: string[]
  /** Something here needs a look. */
  short?: string
}
/** One thing worth knowing, under the day it happens. */
export type Note = { when: string; text: string; short?: boolean; /** Only in the sheet, not in the band. */ quiet?: boolean; date: string }

const day = (d: Date) => format(d, 'yyyy-MM-dd')
const inDays = (n: number) => (n <= 0 ? 'Today' : n === 1 ? 'Tomorrow' : `In ${n} days`)

/** The next day you're off work, by a trip or a paid holiday. */
export function nextTimeOff(state: AppState, today: string): { days: number; name: string } | null {
  const now = parseISO(today)
  const trip = state.plannedVacations
    .filter((v) => v.kind !== 'logged_past' && v.endDate >= today && !(v.hourSource === 'sick' && v.startDate <= today))
    .sort((a, b) => a.startDate.localeCompare(b.startDate))[0]
  // A trip that began last week is still time off today.
  const off = trip && { date: trip.startDate < today ? today : trip.startDate, name: bookedTitle(trip) }
  const y = now.getFullYear()
  const holiday = [...computeHolidayDates(state.policy, y), ...computeHolidayDates(state.policy, y + 1)].map(day).filter((d) => d >= today).sort()[0]
  const free = holiday && { date: holiday, name: getHolidayName(state.policy, parseISO(holiday)) ?? 'Paid holiday' }
  const first = off && free ? (off.date <= free.date ? off : free) : off || free
  return first ? { days: differenceInCalendarDays(parseISO(first.date), now), name: first.name } : null
}

const step = (label: string) => label.replace(/\s*[–-]\s*(?=\d)/, ' to ')

/** Hours earned this year, and how much of the year has gone by. */
function soFar({ policy, profile }: AppState, now: Date) {
  const start = startOfYear(now)
  const gone = differenceInDays(now, start)
  const rate = computeAccrualTier(policy, differenceInYears(now, parseISO(profile.hireDate))).hoursPerPayPeriod
  return { earned: Math.max(0, Math.floor(gone / policy.payPeriodLengthDays)) * rate, done: Math.round((gone / Math.max(1, differenceInDays(endOfYear(now), start))) * 100) }
}

/** What a year of paydays adds, in whole hours: 26 times 3.08 is meant as 80. */
const perYear = (hours: number, days: number) => Math.round(hours * Math.round(365 / days))

export function glanceFacts(state: AppState, today: string): Fact[] {
  const now = parseISO(today)
  const { policy, profile } = state
  const b = getCurrentBalanceSummary(state)
  const used = b.todayDeductions.total + b.todayUnallocatedHours
  // Days are a feel for the size, so one decimal is enough.
  const inWorkDays = (h: number) => plural(Math.round((h / Math.max(0.25, policy.hoursPerWorkDay)) * 10) / 10, 'day')
  const hire = parseISO(profile.hireDate)
  const tier = computeAccrualTier(policy, differenceInYears(now, hire))
  const payday = getNextPayday(parseISO(profile.lastPaydayDate), policy.payPeriodLengthDays, now)
  const adds = accrualForPeriod(policy, hire, subDays(payday, Math.max(1, policy.payPeriodLengthDays)), payday)
  const end = projectBalance(state, endOfYear(now))
  const next = nextTimeOff(state, today)
  const bank = !policy.hideBankHours

  const facts: Fact[] = [
    {
      id: 'now', name: 'Available now', value: hrs(b.available.total), unit: 'hours', notes: [inWorkDays(b.available.total), ...(used > 0 ? [`${hrs(used)} used today`] : [])],
      short: b.shortfall > 0 ? `${hrs(b.shortfall)} not covered` : undefined,
    },
    { id: 'vacation', name: 'Vacation', value: hrs(b.available.vacation), unit: 'hours', notes: [inWorkDays(b.available.vacation)] },
    { id: 'sick', name: 'Sick', value: hrs(b.available.sick), unit: 'hours', notes: [`${inWorkDays(b.available.sick)}, max ${hrs(policy.sickLeaveMaxBalance)}`] },
  ]
  if (bank) facts.push({ id: 'bank', name: 'Bank', value: hrs(b.available.bank), unit: 'hours', notes: [b.available.bank ? inWorkDays(b.available.bank) : 'Extra hours worked'] })
  facts.push(
    {
      id: 'rate', name: 'You earn', value: String(perYear(tier.hoursPerPayPeriod, policy.payPeriodLengthDays)), unit: 'a year',
      notes: [`${hrs(tier.hoursPerPayPeriod)} a payday`],
    },
    { id: 'payday', name: 'Next payday', value: format(payday, 'MMM d'), notes: [`Adds ${hrs(adds)} hours`] },
    { id: 'next', name: 'Next time off', value: next ? inDays(next.days) : 'None yet', notes: [next ? shortHoliday(next.name) : 'Nothing planned'] },
    {
      id: 'end', name: 'Year end', value: hrs(end.totalAvailable), unit: 'hours',
      notes: [`${hrs(end.vacationBalance)} vacation${!bank && hrs(end.bankBalance) !== '0' ? `, ${hrs(end.bankBalance)} bank` : ''}`],
    },
  )
  return facts
}

/** What is worth knowing, the most pressing first. */
export function glanceNotes(state: AppState, today: string): Note[] {
  const now = parseISO(today)
  const { policy, profile } = state
  const hire = parseISO(profile.hireDate)
  const years = differenceInYears(now, hire)
  const tier = computeAccrualTier(policy, years)
  const yearEnd = endOfYear(now)
  const end = projectBalance(state, yearEnd)
  const limit = getCarryoverOutlook(state)
  const sick = getSickOutlook(state)
  const out: Note[] = []
  const add = (date: Date, text: string, short = false) => {
    const near = date.getFullYear() === now.getFullYear() || differenceInCalendarDays(date, now) < 300
    out.push({ when: day(date) === today ? 'Today' : format(date, near ? 'MMM d' : 'MMM d, yyyy'), text, short, date: day(date) })
  }
  const say = (when: string, text: string, short = false, quiet = false) => out.push({ when, text, short, quiet, date: /^\d/.test(when) ? '0' : '9' })

  if (limit.isOver && limit.payoutDate) add(limit.payoutDate, `${plural2(limit.projectedPayout, 'vacation hour')} are paid out if unused`, true)
  if (sick.projectedForfeit > 0) add(sick.forfeitDate, `${plural2(sick.projectedForfeit, 'sick hour')} end, unpaid. ${hrs(sick.carryoverCap ?? 0)} move into ${sick.forfeitDate.getFullYear()}`, true)

  const plans = checkPlans(state, today)
  const look = plans.map((c) => ({ plan: c.plan, ...standing(c) })).filter((c) => !c.covered)
  const short = look.find((c) => !c.text.startsWith('Uses')) ?? look[0]
  if (short) add(parseISO(short.plan.startDate < today ? today : short.plan.startDate), `${planName(short.plan)} ${short.text.startsWith('Uses') ? `needs ${short.text.slice(5)}` : `is ${short.text}`}`, true)
  else if (plans.length && end.totalAvailable < policy.hoursPerWorkDay) say('Your plans', 'They take nearly all your hours', true)

  const raise = nextRaise(state, now)
  if (raise) add(raise.date, `You start earning ${hrs(raise.hours)} each payday`)
  if (limit.cap !== null && !limit.isOver && end.vacationBalance <= limit.cap && end.vacationBalance > limit.cap - 20)
    add(yearEnd, `${hrs(end.vacationBalance)} vacation hours, under the limit of ${hrs(limit.cap)}`)
  if (!policy.hideBankHours) {
    const pay = getNextBankPayout(state)
    const has = getCurrentBalanceSummary(state).available.bank
    if (pay.payoutDate && pay.projectedPayout > 0) add(pay.payoutDate, `${plural2(pay.projectedPayout, 'bank hour')} are paid out`)
    else if (has > 0) say('In your bank', plural2(has, 'hour'))
  }
  if (now.getMonth() >= 10) {
    const jan1 = new Date(now.getFullYear() + 1, 0, 1)
    add(jan1, `${jan1.getFullYear()} starts with ${hrs(end.vacationBalance)} vacation, ${hrs(projectBalance(state, jan1).sickBalance)} sick`)
  }
  const start = startOfYear(now)
  const { earned, done } = soFar(state, now)
  if (done >= 5 && earned >= 1) say(String(now.getFullYear()), `About ${Math.round(earned)} hours earned, ${done}% done`, false, true)
  const soon = addDays(now, 90)
  const holidays = [...computeHolidayDates(policy, now.getFullYear()), ...computeHolidayDates(policy, now.getFullYear() + 1)]
  const coming = holidays.filter((d) => d > now && d <= soon).length
  if (coming) say('Next 90 days', plural(coming, 'paid holiday'))
  const month = (tier.hoursPerPayPeriod * 30) / policy.payPeriodLengthDays
  say('Your step', `${step(tier.label)}, ${hrs(tier.hoursPerPayPeriod)} hours each payday`, false, true)
  say('Each month', `About ${hrs(Math.round(month * 10) / 10)} hours earned, ${plural(Math.round((month / policy.hoursPerWorkDay) * 10) / 10, 'day')}`)

  const mine = state.plannedVacations.filter((v) => parseISO(v.startDate) >= start && parseISO(v.endDate) <= yearEnd)
  const work = (v: (typeof mine)[number]) => countWorkDays(parseISO(v.startDate), parseISO(v.endDate), policy)
  const paid = computeHolidayDates(policy, now.getFullYear()).filter((d) => policy.workDaysPerWeek.includes(d.getDay())).length
  const own = mine.filter((v) => v.kind !== 'logged_past').reduce((n, v) => n + work(v), 0)
  if (paid + own >= 1) say('Days off this year', `${plural(paid, 'paid holiday')}, ${plural(own, 'day')} of your own`)
  const yearly = perYear(tier.hoursPerPayPeriod, policy.payPeriodLengthDays)
  const used = mine.reduce((n, v) => n + (v.actualHoursUsed ?? work(v) * (v.hoursPerDay ?? policy.hoursPerWorkDay)), 0)
  if (yearly >= 1 && used / yearly >= 0.005) say('Used this year', `${hrs(used)} of ${hrs(yearly)} hours, ${Math.round((used / yearly) * 100)}%`)
  return out
}

export const inOrder = (notes: Note[]) => [...notes].sort((a, b) => a.date.localeCompare(b.date))
/** At a glance: only what happens on a day or needs a look, three at most.
 *  Everything else stands behind Available now. */
export const pressing = (notes: Note[]) => inOrder(notes.filter((n) => !n.quiet && (n.short || /^[12]/.test(n.date))).slice(0, 3))

const plural2 = (n: number, word: string) => `${hrs(n)} ${word}${hrs(n) === '1' ? '' : 's'}`

/** A higher rate that starts within half a year, on the work anniversary. */
function nextRaise(state: AppState, now: Date): { date: Date; hours: number } | null {
  const hire = parseISO(state.profile.hireDate)
  const years = differenceInYears(now, hire)
  const tiers = state.policy.accrualTiers
  const i = tiers.findIndex((t) => years >= t.minYears && (t.maxYears === null || years < t.maxYears))
  if (i < 0) return null
  const next = tiers.slice(i + 1).find((t) => t.hoursPerPayPeriod > tiers[i].hoursPerPayPeriod)
  if (!next) return null
  // Someone hired on February 29 completes the year on March 1.
  let date = addYears(hire, Math.ceil(next.minYears))
  if (differenceInYears(date, hire) < next.minYears) date = addDays(date, 1)
  return date > now && date <= addMonths(now, 6) ? { date, hours: next.hoursPerPayPeriod } : null
}
