import {
  addDays,
  differenceInCalendarDays,
  differenceInYears,
  eachDayOfInterval,
  format,
  isAfter,
  isBefore,
  parseISO,
  startOfDay,
  subDays,
} from 'date-fns'
import type {
  AccrualTier,
  AppState,
  PlannedVacation,
  PolicyConfig,
  ProjectionEvent,
  ProjectionResult,
} from './types'
import { computeHolidayDates } from './holidays'
import { getNowInZone } from './timeUtils'

const DEFAULT_TZ = 'America/New_York'

/** Last ISO date whose carry-over/bank payouts are already in the stored
 *  balances (undefined only for unmigrated data, treated as settled). */
export function payoutsSettledThrough(profile: AppState['profile']): string | undefined {
  return profile.payoutsSettledThrough ?? profile.lastSyncDate
}

/** Is a payout dated `date` still ahead of the stored balances? Future dates
 *  always are; one dated today is until catch-up settles it after the day,
 *  because payouts run after that day's PTO (docs/balance-model.md). */
export function isPayoutPending(state: AppState, date: Date, today: Date): boolean {
  if (isAfter(date, today)) return true
  const iso = format(date, 'yyyy-MM-dd')
  if (iso !== format(today, 'yyyy-MM-dd')) return false
  const settled = payoutsSettledThrough(state.profile)
  return settled !== undefined && iso > settled
}

/** Round to 2 decimals at the API boundary. Accumulation stays full-precision;
 *  only the RETURNED numbers are rounded so the UI never shows a float tail
 *  like 71.53999999999999. */
const r2 = (n: number): number => Math.round(n * 100) / 100

/** Two accrual tiers are "the same" when their resolved rate AND tenure floor
 *  match — by VALUE, not object identity. The policy is JSON-serialized to
 *  localStorage, so after a reload `===` would never hold between two tier
 *  objects even when they represent the identical tier. */
function sameTier(a: AccrualTier, b: AccrualTier): boolean {
  return a.hoursPerPayPeriod === b.hoursPerPayPeriod && a.minYears === b.minYears
}

/** Build a LOCAL-midnight Date for a (y, m, d) civil-date triple. Every
 *  date-only value is a civil date: constructed at local midnight and read
 *  back with the LOCAL getters, so it round-trips exactly in any timezone.
 *  (parseISO('YYYY-MM-DD') is also local midnight in date-fns v4, so streams
 *  built from stored date strings share this basis.) */
function isoMidnight(year: number, month: number, day: number): Date {
  return new Date(year, month - 1, day)
}

/** A yearly policy date ("Feb 1", "Dec 31") in a given year, at local midnight.
 *  The policy editor allows Feb 29, so in a non-leap year the day is clamped to
 *  the month's last day (Feb 28) instead of rolling into March. Every yearly
 *  anchor (carry-over payout, bank payout) goes through this so projection,
 *  catch-up and calendar export agree on the date. */
export function annualDate(year: number, month: number, day: number): Date {
  const lastDay = new Date(year, month, 0).getDate()
  return new Date(year, month - 1, Math.min(Math.max(1, day), lastDay))
}

const isValidDate = (d: Date): boolean => !Number.isNaN(d.getTime())

function applyDeduction(
  hours: number,
  source: 'vacation' | 'sick' | 'bank' | 'any',
  pools: { vacation: number; sick: number; bank: number },
): void {
  // A scheduled draw cannot create new debt. Preserve an already-negative
  // recorded pool (e.g. a logged absence); flooring that pool to zero would
  // incorrectly credit hours. The unmet request is tracked as shortfall.
  if (source === 'vacation') {
    pools.vacation -= Math.min(hours, Math.max(0, pools.vacation))
    return
  }
  if (source === 'sick') {
    pools.sick -= Math.min(hours, Math.max(0, pools.sick))
    return
  }
  if (source === 'bank') {
    pools.bank -= Math.min(hours, Math.max(0, pools.bank))
    return
  }
  let remaining = hours
  const fromBank = Math.min(remaining, Math.max(0, pools.bank))
  pools.bank -= fromBank
  remaining -= fromBank
  if (remaining > 0) {
    const fromVaca = Math.min(remaining, Math.max(0, pools.vacation))
    pools.vacation -= fromVaca
    remaining -= fromVaca
  }
  if (remaining > 0) {
    const fromSick = Math.min(remaining, Math.max(0, pools.sick))
    pools.sick -= fromSick
  }
}

function resolveDeductHours(
  v: PlannedVacation,
  hoursPerWorkDay: number,
  workDays: number,
): number {
  // `actualHoursUsed` is the ENTRY TOTAL across all work days (see types.ts);
  // spread it to a per-work-day figure. Mirrors catchUp.ts so projection and
  // the persisted balance stay in lockstep.
  if (v.actualHoursUsed !== undefined) {
    return workDays > 0 ? v.actualHoursUsed / workDays : v.actualHoursUsed
  }
  if (v.hoursPerDay !== undefined) return v.hoursPerDay
  return hoursPerWorkDay
}

export type BalancePools = {
  vacation: number
  sick: number
  bank: number
  total: number
}

export type CurrentBalanceSummary = {
  /** Already reconciled balances, including logged absences. */
  stored: BalancePools
  /** Actual draws for scheduled days through today not yet stored. */
  deductions: BalancePools
  available: BalancePools
  /** Today's known pool draws, including recorded days once. Legacy Auto
   *  draws with an unknown split are separate in todayUnallocatedHours. */
  todayDeductions: BalancePools
  todayScheduledDeductions: BalancePools
  todayLoggedDeductions: BalancePools
  /** Legacy logged Auto usage with no recorded pool split; informational only. */
  todayUnallocatedHours: number
  /** Pending time-off event allocations, for same-day planning previews. */
  events: ProjectionEvent[]
  /** Scheduled hours through today that the selected pools cannot cover. */
  shortfall: number
}

const withTotal = (pools: Omit<BalancePools, 'total'>): BalancePools => ({
  vacation: r2(pools.vacation),
  sick: r2(pools.sick),
  bank: r2(pools.bank),
  total: r2(pools.vacation + pools.sick + pools.bank),
})

export type ScheduledDeduction = {
  date: Date
  hours: number
  vacation: PlannedVacation
}

/**
 * The single calendar-day stream used by current balances, projections and
 * catch-up. Logged entries already changed the stored balance, so their dates
 * supersede matching scheduled dates. Actual hours are an entry TOTAL spread
 * over the original workdays; skipping a logged day must not redistribute its
 * share onto the remaining scheduled days.
 */
/** Work days of a date range, by the policy's work week and holiday rules,
 *  as `yyyy-MM-dd` calendar dates. A projection expands every planned entry
 *  this way, and screens run many projections per render (one per calendar
 *  cell, two per trip for the Upcoming badge), so expansions are cached.
 *
 *  Only calendar dates are cached, never instants: which calendar days are
 *  work days depends on the work week, the holiday rules and the two dates
 *  (the key), but not on the device's time zone, while the instant of "local
 *  midnight" does. A tab that stays open across a time-zone change therefore
 *  still gets correct answers. Lists are frozen, so a cached answer can never
 *  be changed from outside. */
const workDayCache = new Map<string, Map<string, readonly string[]>>()
const WORK_DAY_CACHE_POLICIES = 8
const WORK_DAY_CACHE_RANGES = 4000

/** Local midnight of a `yyyy-MM-dd` date (what parseISO returns for it).
 *  setFullYear keeps two-digit years literal, unlike the Date constructor. */
function localMidnight(iso: string): Date {
  const d = new Date(0)
  d.setFullYear(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)))
  d.setHours(0, 0, 0, 0)
  return d
}

function workDayExpander(policy: PolicyConfig): (entry: PlannedVacation) => readonly string[] {
  const policyKey = JSON.stringify([policy.workDaysPerWeek, policy.holidays])
  let ranges = workDayCache.get(policyKey)
  if (!ranges) {
    if (workDayCache.size >= WORK_DAY_CACHE_POLICIES) workDayCache.clear()
    ranges = new Map()
    workDayCache.set(policyKey, ranges)
  }
  const cache = ranges
  const holidayCache = new Map<number, Date[]>()
  return (entry) => {
    const rangeKey = `${entry.startDate}|${entry.endDate}`
    const hit = cache.get(rangeKey)
    if (hit) return hit
    const start = parseISO(entry.startDate)
    const end = parseISO(entry.endDate)
    const days = isAfter(start, end)
      ? []
      : eachDayOfInterval({ start, end })
        .filter((day) => {
          const year = day.getFullYear()
          if (!holidayCache.has(year)) {
            holidayCache.set(year, computeHolidayDates(policy, year))
          }
          return isWorkDay(day, policy, holidayCache.get(year)!)
        })
        .map((day) => format(day, 'yyyy-MM-dd'))
    const frozen = Object.freeze(days)
    if (cache.size >= WORK_DAY_CACHE_RANGES) cache.clear()
    cache.set(rangeKey, frozen)
    return frozen
  }
}

export function getScheduledDeductions(
  state: AppState,
  through: Date,
): ScheduledDeduction[] {
  const workDaysFor = workDayExpander(state.policy)
  // A work day is a local midnight, so it is after `through` exactly when its
  // calendar date is later than through's local date. (An invalid `through`
  // cuts nothing off, as isAfter never did.)
  const throughIso = Number.isNaN(through.getTime()) ? null : format(through, 'yyyy-MM-dd')
  const loggedDates = new Set<string>()
  for (const entry of state.plannedVacations) {
    if (entry.kind !== 'logged_past') continue
    for (const day of workDaysFor(entry)) loggedDates.add(day)
  }

  const deductions: ScheduledDeduction[] = []
  for (const vacation of state.plannedVacations) {
    if (vacation.kind === 'logged_past' || isAfter(parseISO(vacation.startDate), through)) continue
    const workDays = workDaysFor(vacation)
    const hours = resolveDeductHours(vacation, state.policy.hoursPerWorkDay, workDays.length)
    const appliedDates = new Set((vacation.appliedDeductions ?? []).map((d) => d.date))
    for (let index = 0; index < workDays.length; index++) {
      const dateIso = workDays[index]
      if (throughIso !== null && dateIso > throughIso) break
      if (loggedDates.has(dateIso) || appliedDates.has(dateIso)) continue
      // Allocate an entry total in hundredths, keeping the exact total even
      // when each day is booked in a separate session (e.g. 1h over 3 days).
      const dayHours = vacation.actualHoursUsed === undefined
        ? hours
        : r2((index + 1) * hours) - r2(index * hours)
      deductions.push({ date: localMidnight(dateIso), hours: r2(dayHours), vacation })
    }
  }
  // Stable ordering also matches projections/catch-up for multiple entries
  // drawing different pools. Processing whole entries in array order did not.
  return deductions.sort((a, b) => a.date.getTime() - b.date.getTime())
}

function availableForSource(
  pools: Omit<BalancePools, 'total'>,
  source: PlannedVacation['hourSource'],
): number {
  return source === 'any'
    ? Math.max(0, pools.vacation) + Math.max(0, pools.sick) + Math.max(0, pools.bank)
    : Math.max(0, pools[source])
}

/**
 * Recorded balances minus unbooked scheduled workdays through the user's
 * local today. A scheduled day is included from local midnight, regardless of
 * its display-only start/end time. This is derived state: editing/removing a
 * planned entry recalculates it immediately without mutating stored balances.
 */
export function getCurrentBalanceSummary(
  state: AppState,
  now: Date = new Date(),
): CurrentBalanceSummary {
  const stored = {
    vacation: state.profile.currentVacationHours,
    sick: state.profile.currentSickHours,
    bank: state.profile.currentBankHours,
  }
  const pools = { ...stored }
  const todayScheduled = { vacation: 0, sick: 0, bank: 0 }
  const todayLogged = { vacation: 0, sick: 0, bank: 0 }
  const isoToday = getNowInZone(state.profile.timezone || DEFAULT_TZ, now).isoDate
  const today = parseISO(isoToday)
  let shortfall = 0
  const events: ProjectionEvent[] = []
  let todayUnallocatedHours = 0
  for (const deduction of getScheduledDeductions(state, today)) {
    const source = deduction.vacation.hourSource || 'any'
    shortfall += Math.max(0, deduction.hours - availableForSource(pools, source))
    const before = { ...pools }
    applyDeduction(deduction.hours, source, pools)
    events.push({
      date: format(deduction.date, 'yyyy-MM-dd'),
      type: 'vacation_deduction',
      delta: -deduction.hours,
      runningBalance: pools.vacation,
      label: deduction.vacation.note || 'Planned time off',
      vacationId: deduction.vacation.id,
      requestedHours: deduction.hours,
      drawn: {
        vacation: before.vacation - pools.vacation,
        sick: before.sick - pools.sick,
        bank: before.bank - pools.bank,
      },
    })
    if (format(deduction.date, 'yyyy-MM-dd') === isoToday) {
      todayScheduled.vacation += before.vacation - pools.vacation
      todayScheduled.sick += before.sick - pools.sick
      todayScheduled.bank += before.bank - pools.bank
    }
  }

  // These are informational only: booked days are already in `stored` and
  // must never be deducted again. Prefer the exact daily ledger; older logged
  // entries without rows use today's even share of their recorded totals.
  for (const entry of state.plannedVacations) {
    if (entry.appliedDeductions) {
      for (const applied of entry.appliedDeductions) {
        if (entry.kind !== 'logged_past' && applied.date <= isoToday) {
          shortfall += Math.max(0, applied.hours - applied.drawn.vacation - applied.drawn.sick - applied.drawn.bank)
        }
        if (applied.date !== isoToday) continue
        todayLogged.vacation += applied.drawn.vacation
        todayLogged.sick += applied.drawn.sick
        todayLogged.bank += applied.drawn.bank
      }
      continue
    }
    if (entry.kind !== 'logged_past' || entry.startDate > isoToday || entry.endDate < isoToday) continue
    if (countWorkDays(today, today, state.policy) === 0) continue
    const workDays = countWorkDays(parseISO(entry.startDate), parseISO(entry.endDate), state.policy)
    if (!workDays) continue
    const recorded = entry.debitedFrom
    if (recorded) {
      todayLogged.vacation += recorded.vacation / workDays
      todayLogged.sick += recorded.sick / workDays
      todayLogged.bank += recorded.bank / workDays
    } else if (entry.hourSource !== 'any') {
      // Legacy explicit-source logs can still identify their pool precisely.
      todayLogged[entry.hourSource] += resolveDeductHours(entry, state.policy.hoursPerWorkDay, workDays)
    } else {
      todayUnallocatedHours += resolveDeductHours(entry, state.policy.hoursPerWorkDay, workDays)
    }
  }

  return {
    stored: withTotal(stored),
    deductions: withTotal({
      vacation: stored.vacation - pools.vacation,
      sick: stored.sick - pools.sick,
      bank: stored.bank - pools.bank,
    }),
    available: withTotal(pools),
    todayDeductions: withTotal({
      vacation: todayScheduled.vacation + todayLogged.vacation,
      sick: todayScheduled.sick + todayLogged.sick,
      bank: todayScheduled.bank + todayLogged.bank,
    }),
    todayScheduledDeductions: withTotal(todayScheduled),
    todayLoggedDeductions: withTotal(todayLogged),
    todayUnallocatedHours: r2(todayUnallocatedHours),
    events,
    shortfall: r2(shortfall),
  }
}

/** Available now, including scheduled time off through local today. */
export function getEffectiveCurrentBalances(state: AppState): BalancePools {
  return getCurrentBalanceSummary(state).available
}

/**
 * Determine which accrual tier applies based on years of service.
 * Tiers are matched by [minYears, maxYears). A null maxYears means unbounded.
 */
export function computeAccrualTier(
  policy: PolicyConfig,
  yearsOfService: number,
): AccrualTier {
  for (const tier of policy.accrualTiers) {
    if (
      yearsOfService >= tier.minYears &&
      (tier.maxYears === null || yearsOfService < tier.maxYears)
    ) {
      return tier
    }
  }
  // Before the first tier starts (a hire date in the future gives negative
  // years) the lowest tier applies, not the top one.
  const lowest = policy.accrualTiers.reduce((a, b) => (b.minYears < a.minYears ? b : a))
  if (yearsOfService < lowest.minYears) return lowest
  return policy.accrualTiers[policy.accrualTiers.length - 1]
}

/**
 * Vacation hours accrued for a single pay period ending on `payday`, with
 * proration when a service anniversary (tier transition) falls inside the
 * period: portion-of-period in the old tier × old rate + remainder × new rate.
 *
 * This is the single source of truth for per-period accrual. Both the
 * projection's accrual path AND catchUp's payday loop call it so the persisted
 * balance can never drift from the projected one over an anniversary period.
 *
 * The logic here reproduces projection's previous inline behaviour exactly,
 * so projection's numeric output is unchanged.
 */
export function accrualForPeriod(
  policy: PolicyConfig,
  hireDate: Date,
  periodStart: Date,
  payday: Date,
): number {
  // Each paycheck's accrual is credited in hundredths, as pay stubs show it.
  // Stored balances are hundredths too, so rounding here (rather than the
  // running total) keeps the forecast, a daily reconcile and a months-late
  // one on exactly the same numbers. Rounding the total drifted up to
  // 0.1 hrs a year depending on how often the app was opened.
  return r2(rawAccrualForPeriod(policy, hireDate, periodStart, payday))
}

function rawAccrualForPeriod(
  policy: PolicyConfig,
  hireDate: Date,
  periodStart: Date,
  payday: Date,
): number {
  const periodDays = differenceInCalendarDays(payday, periodStart)
  if (periodDays <= 0) {
    const yos = differenceInYears(payday, hireDate)
    return computeAccrualTier(policy, yos).hoursPerPayPeriod
  }
  const yosStart = differenceInYears(periodStart, hireDate)
  const yosEnd = differenceInYears(payday, hireDate)
  const tierStart = computeAccrualTier(policy, yosStart)
  const tierEnd = computeAccrualTier(policy, yosEnd)
  // Compare by VALUE, not object identity: a JSON round-trip of the policy
  // (localStorage load) produces fresh tier objects, so `===` would always
  // think the tier changed and wrongly prorate every pay period. Prorate only
  // when the resolved rate actually differs.
  if (sameTier(tierStart, tierEnd)) return tierEnd.hoursPerPayPeriod

  // Find the anniversary day inside (periodStart, payday] that triggered the
  // tier change. differenceInYears jumps on the anniversary day, so we walk
  // from periodStart+1 until we land on the day yos increments.
  let anniversaryDay: Date | null = null
  for (let d = 1; d <= periodDays; d++) {
    const probe = addDays(periodStart, d)
    if (differenceInYears(probe, hireDate) > yosStart) {
      anniversaryDay = probe
      break
    }
  }
  if (!anniversaryDay) return tierEnd.hoursPerPayPeriod
  const daysInOldTier = differenceInCalendarDays(anniversaryDay, periodStart)
  const daysInNewTier = periodDays - daysInOldTier
  return (
    (tierStart.hoursPerPayPeriod * daysInOldTier) / periodDays +
    (tierEnd.hoursPerPayPeriod * daysInNewTier) / periodDays
  )
}

/**
 * Generate all payday dates from a starting payday forward to (and including) a target date.
 */
function generatePaydays(
  lastPayday: Date,
  targetDate: Date,
  periodDays: number,
): Date[] {
  // Defensive: a bad policy value (0 or negative) would make addDays a no-op
  // and spin this loop forever. Clamp to a minimum 1-day stride.
  const period = Math.max(1, periodDays)
  const paydays: Date[] = []
  let current = addDays(lastPayday, period)
  while (!isAfter(current, targetDate)) {
    paydays.push(current)
    current = addDays(current, period)
  }
  return paydays
}

/**
 * First payday on or after `anchor`, computed from the stored lastPayday
 * anchor and the configured pay-period length. Used to snap the carryover
 * payout event to an actual pay date (e.g., "first pay date in February")
 * rather than a literal calendar day.
 */
export function firstPaydayOnOrAfter(
  lastPayday: Date,
  periodDays: number,
  anchor: Date,
): Date {
  const period = Math.max(1, periodDays)
  // An invalid date compares false both ways, so the walks below would never
  // end. Fail loudly instead of freezing the tab.
  if (!isValidDate(lastPayday) || !isValidDate(anchor)) {
    throw new RangeError('firstPaydayOnOrAfter: invalid date')
  }
  let payday = startOfDay(lastPayday)
  // The anchor can sit BEFORE lastPayday (e.g. a Feb 1 carryover anchor with a
  // May lastPayday). A forward-only walk would never run and return lastPayday
  // unchanged. Jump close with a day-count estimate (which may overshoot in
  // either direction), then correct both ways so we land on the first payday on
  // the lastPayday ± n*period cycle that is on/after the anchor.
  const est = Math.ceil(differenceInCalendarDays(anchor, payday) / period)
  payday = addDays(payday, est * period)
  while (isBefore(payday, anchor)) payday = addDays(payday, period)
  while (!isBefore(addDays(payday, -period), anchor)) payday = addDays(payday, -period)
  return payday
}

/**
 * Every bank-hours payout date in calendar years [fromYear, toYear], sorted
 * and deduped. Each configured payout date (bankHoursPayoutStart and
 * bankHoursPayoutEnd) fires once a year — on that exact date, or on the first
 * payday on or after it (the legacy behaviour, used when bankHoursPayoutTiming
 * is unset). Shared by projection, catch-up, insights and calendar export so
 * they always agree on when the bank is zeroed.
 */
export function bankPayoutDates(
  policy: PolicyConfig,
  lastPayday: Date,
  fromYear: number,
  toYear: number,
): Date[] {
  const seen = new Set<number>()
  const out: Date[] = []
  for (let y = fromYear; y <= toYear; y++) {
    for (const anchor of [policy.bankHoursPayoutStart, policy.bankHoursPayoutEnd]) {
      const trigger = annualDate(y, anchor.month, anchor.day)
      const date =
        policy.bankHoursPayoutTiming === 'exact_date'
          ? trigger
          : firstPaydayOnOrAfter(lastPayday, policy.payPeriodLengthDays, trigger)
      if (seen.has(date.getTime())) continue
      seen.add(date.getTime())
      out.push(date)
    }
  }
  return out.sort((a, b) => a.getTime() - b.getTime())
}

/**
 * The concrete date on which the vacation carryover cap payout will fire for
 * a given calendar year: the first payday on or after the
 * `carryoverPayoutDate` anchor. Returns null if the policy has no carryover
 * cap (strategy = 'unlimited').
 */
export function getCarryoverPayoutDate(
  state: AppState,
  year: number,
): Date | null {
  if (state.policy.carryoverCapStrategy === 'unlimited') return null
  const anchor = annualDate(
    year,
    state.policy.carryoverPayoutDate.month,
    state.policy.carryoverPayoutDate.day,
  )
  const lastPayday = parseISO(state.profile.lastPaydayDate)
  return firstPaydayOnOrAfter(lastPayday, state.policy.payPeriodLengthDays, anchor)
}

/** Same civil calendar day? Holiday dates and day-stream dates are all built at
 *  local midnight (parseISO / isoMidnight / eachDayOfInterval over local
 *  anchors) and read with the LOCAL getters, so the civil date round-trips
 *  correctly in any timezone — unlike the previous getUTC* reads, which only
 *  matched at UTC/behind-UTC offsets. */
function isSameCivilDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  )
}

/**
 * Check if a date is a work day (in workDaysPerWeek and not a holiday).
 * Uses getDay (local) to match the local civil-date basis the holiday dates
 * and vacation day-streams are built on.
 */
function isWorkDay(date: Date, policy: PolicyConfig, holidays: Date[]): boolean {
  const dow = date.getDay()
  if (!policy.workDaysPerWeek.includes(dow)) return false
  return !holidays.some((h) => isSameCivilDay(h, date))
}

/**
 * Compute the carryover cap in hours based on the policy strategy and current tier.
 */
export function computeCarryoverCap(
  policy: PolicyConfig,
  tier: AccrualTier,
): number | null {
  switch (policy.carryoverCapStrategy) {
    case 'unlimited':
      return null
    case 'fixed_hours':
      return policy.carryoverFixedCap ?? 0
    case 'annual_accrual': {
      const periodsPerYear = Math.round(365 / policy.payPeriodLengthDays)
      return tier.hoursPerPayPeriod * periodsPerYear
    }
  }
}

/**
 * The vacation carryover cap that applies AT a given date — tier-aware, so it
 * steps up when a service anniversary moves the user into a higher tier (e.g.
 * 80h → 120h). Returns null when the policy has no cap (strategy = 'unlimited').
 * This is the single source of truth for the cap shown in the UI; never derive
 * the cap from "today's tier" in a component again.
 */
export function carryoverCapForDate(state: AppState, date: Date): number | null {
  const yos = differenceInYears(date, parseISO(state.profile.hireDate))
  const cap = computeCarryoverCap(state.policy, computeAccrualTier(state.policy, yos))
  // For reading only: the limit is meant as a round number of hours (80 = 10
  // days), but the rate per paycheck is rounded, so 26 of them make 79.98 or
  // 80.08. The payouts keep counting with the exact number, as they always did.
  return cap === null ? null : Math.round(cap * 4) / 4
}

/**
 * Vacation accrued on paydays from Jan 1 of `year` up to AND INCLUDING
 * `throughPayday`. The carry-over payout only pays out the PRIOR year's excess
 * over the cap — new-year accruals (the paychecks landing in Jan/early Feb)
 * carry on and must be excluded from the payout. Because
 *   balanceAtPayday = yearStartBalance − januaryUsage + newYearAccruals,
 * we have  yearStartBalance − januaryUsage = balanceAtPayday − newYearAccruals,
 * so the payout (excess of the carried-over, not-used-in-January amount over the
 * cap) = max(0, balanceAtPayday − newYearAccruals − cap) — computable here with
 * no balance history, and identical in projection and catch-up.
 */
export function newYearAccrualThrough(
  policy: PolicyConfig,
  hireDate: Date,
  lastPayday: Date,
  year: number,
  throughPayday: Date,
): number {
  const period = Math.max(1, policy.payPeriodLengthDays)
  const jan1 = isoMidnight(year, 1, 1)
  let payday = firstPaydayOnOrAfter(lastPayday, period, jan1)
  let total = 0
  while (!isAfter(payday, throughPayday)) {
    total += accrualForPeriod(policy, hireDate, addDays(payday, -period), payday)
    payday = addDays(payday, period)
  }
  return total
}

export type CarryoverOutlook = {
  /** Tier-aware cap that will apply at the next carryover payout, or null if unlimited. */
  cap: number | null
  /** Date the next carryover haircut fires (first payday on/after the anchor, after today). */
  payoutDate: Date | null
  /** Exact hours projected to be paid out at that haircut (0 if none). */
  projectedPayout: number
  /** Enough over the limit to tell someone about: a quarter hour, the smallest
   *  amount of time off that can be booked. Less than that is only paychecks
   *  rounded to hundredths. */
  isOver: boolean
  /** Projected vacation balance at the payout date (post-haircut). */
  projectedVacationAtPayout: number
}

/**
 * The vacation carryover picture for the NEXT payout: when it fires, the cap
 * that will apply then (tier-correct — accounts for an anniversary between now
 * and the payout), and the exact hours that will be paid out. Reads the
 * projection's own `carryover_adjustment` event so the payout figure is exact,
 * replacing the old "year-end balance vs today's cap" approximation that the
 * status card, insights, and forecast each computed inconsistently.
 */
export function getCarryoverOutlook(state: AppState): CarryoverOutlook {
  if (state.policy.carryoverCapStrategy === 'unlimited') {
    return { cap: null, payoutDate: null, projectedPayout: 0, isOver: false, projectedVacationAtPayout: 0 }
  }
  const tz = state.profile.timezone || DEFAULT_TZ
  const today = parseISO(getNowInZone(tz).isoDate)
  // Next payout strictly after today: the anchor recurs yearly, so check this
  // year (may already be past) and next year, then take the earliest future one.
  const payoutDate =
    [
      getCarryoverPayoutDate(state, today.getFullYear() - 1),
      getCarryoverPayoutDate(state, today.getFullYear()),
      getCarryoverPayoutDate(state, today.getFullYear() + 1),
    ]
      .filter((d): d is Date => d !== null && isPayoutPending(state, d, today))
      .sort((a, b) => a.getTime() - b.getTime())[0] ?? null

  if (!payoutDate) {
    return {
      cap: carryoverCapForDate(state, today),
      payoutDate: null,
      projectedPayout: 0,
      isOver: false,
      projectedVacationAtPayout: getEffectiveCurrentBalances(state).vacation,
    }
  }
  // A payout still pending today only shows in a projection that runs past
  // today (a projection to today is the current balance).
  const payoutToday = !isAfter(payoutDate, today)
  const proj = projectBalance(state, payoutToday ? addDays(today, 1) : payoutDate)
  const event = proj.events.find(
    (e) =>
      e.type === 'carryover_adjustment' &&
      e.date === format(payoutDate, 'yyyy-MM-dd'),
  )
  const projectedPayout = event ? Math.abs(event.delta) : 0
  return {
    cap: carryoverCapForDate(state, payoutDate),
    payoutDate,
    projectedPayout,
    isOver: projectedPayout >= 0.25,
    projectedVacationAtPayout: payoutToday
      ? r2(getEffectiveCurrentBalances(state).vacation - projectedPayout)
      : proj.vacationBalance,
  }
}

export type SickOutlook = {
  /** Effective current sick balance (today). */
  current: number
  /** Projected sick balance at Dec 31 of the current year (pre-forfeiture). */
  projectedYearEnd: number
  /** Hours over this carry into next year are forfeited on Jan 1; undefined = no limit. */
  carryoverCap?: number
  /** Max sick balance the policy allows. */
  maxBalance: number
  /** The next Jan 1, when any over-cap sick hours are forfeited. */
  forfeitDate: Date
  /** Hours projected to be forfeited at the next Jan 1 (0 if none / unlimited). */
  projectedForfeit: number
}

/**
 * The sick-leave picture for the year boundary. Sick is granted as a Jan-1 lump
 * (not accrued per period), so the only year-in-range change is planned
 * sick-sourced time off; the decision-relevant signal is the Jan-1 forfeiture of
 * anything over the carry-over limit (sick is never paid out — use it or lose
 * it). Sick doesn't change between Dec 31 and the Jan-1 forfeiture, so the Dec 31
 * balance IS the pre-forfeiture balance.
 */
export function getSickOutlook(state: AppState): SickOutlook {
  const tz = state.profile.timezone || DEFAULT_TZ
  const today = parseISO(getNowInZone(tz).isoDate)
  const yearEnd = isoMidnight(today.getFullYear(), 12, 31)
  const projectedYearEnd = projectBalance(state, yearEnd).sickBalance
  const carryoverCap = state.policy.sickLeaveCarryoverCap
  const projectedForfeit =
    carryoverCap !== undefined ? Math.max(0, projectedYearEnd - carryoverCap) : 0
  return {
    current: getEffectiveCurrentBalances(state).sick,
    projectedYearEnd,
    carryoverCap,
    maxBalance: state.policy.sickLeaveMaxBalance,
    forfeitDate: isoMidnight(today.getFullYear() + 1, 1, 1),
    projectedForfeit: r2(projectedForfeit),
  }
}

export type BankPayoutOutlook = {
  /** Next bank payout payday strictly after today (first payday on/after a
   *  configured payout date), or null when none falls within two years. */
  payoutDate: Date | null
  /** Hours projected to be paid out on that payday (0 if the bank is empty). */
  projectedPayout: number
}

/**
 * When bank hours are next paid out and how much, using the same payday
 * resolution as projection/catch-up (first payday on/after each configured
 * payout date). Reads the projection's own bank_payout event so the amount
 * includes hours banked between now and then.
 */
export function getNextBankPayout(state: AppState): BankPayoutOutlook {
  const tz = state.profile.timezone || DEFAULT_TZ
  const today = parseISO(getNowInZone(tz).isoDate)
  const lastPayday = parseISO(state.profile.lastPaydayDate)
  const candidates = bankPayoutDates(
    state.policy,
    lastPayday,
    today.getFullYear(),
    today.getFullYear() + 2,
  ).filter((d) => isPayoutPending(state, d, today))
  const payoutDate = candidates.sort((a, b) => a.getTime() - b.getTime())[0] ?? null
  if (!payoutDate) return { payoutDate: null, projectedPayout: 0 }
  const iso = format(payoutDate, 'yyyy-MM-dd')
  // A payout pending today needs a projection that runs past today.
  const horizon = isAfter(payoutDate, today) ? payoutDate : addDays(today, 1)
  const event = projectBalance(state, horizon).events.find(
    (e) => e.type === 'bank_payout' && e.date === iso,
  )
  return { payoutDate, projectedPayout: event ? r2(Math.abs(event.delta)) : 0 }
}

/**
 * Check if a date falls within the bank hours payout window.
 * The payout window can span across year boundary (e.g., Dec 15 -> Feb 15).
 */
function isInBankPayoutWindow(date: Date, policy: PolicyConfig): boolean {
  const month = date.getMonth() + 1
  const day = date.getDate()
  const startM = policy.bankHoursPayoutStart.month
  const startD = policy.bankHoursPayoutStart.day
  const endM = policy.bankHoursPayoutEnd.month
  const endD = policy.bankHoursPayoutEnd.day

  const dateVal = month * 100 + day
  const startVal = startM * 100 + startD
  const endVal = endM * 100 + endD

  if (startVal <= endVal) {
    // Same year range (e.g., Mar 1 -> Jun 1)
    return dateVal >= startVal && dateVal <= endVal
  } else {
    // Spans year boundary (e.g., Dec 15 -> Feb 15)
    return dateVal >= startVal || dateVal <= endVal
  }
}

/**
 * Project balances forward from today to a target date by walking the
 * chronological event stream: paydays (accruals), planned vacation deductions,
 * carryover cap adjustments, bank hours payouts, and annual sick grants.
 *
 * Tier transitions take effect on the first payday on or after the service
 * anniversary. Returns the final balances together with the full event trail.
 */
export function projectBalance(
  state: AppState,
  targetDate: Date,
): ProjectionResult {
  // Anchor "today" to the user's profile timezone, not the browser's local
  // timezone — otherwise an East-coast user who travels to LA would see the
  // wrong day's events fire.
  const tz0 = state.profile.timezone || DEFAULT_TZ
  const todayIso = getNowInZone(tz0).isoDate
  const today = parseISO(todayIso)
  const target = startOfDay(targetDate)
  const hireDate = parseISO(state.profile.hireDate)
  const lastPayday = parseISO(state.profile.lastPaydayDate)

  const events: ProjectionEvent[] = []
  let vacationBalance = state.profile.currentVacationHours
  let sickBalance = state.profile.currentSickHours
  let bankBalance = state.profile.currentBankHours
  let totalCarryoverAdjustment = 0
  let totalBankPayout = 0
  let totalShortfall = state.plannedVacations
    .filter((v) => v.kind !== 'logged_past')
    .flatMap((v) => v.appliedDeductions ?? [])
    .reduce((total, d) => total + Math.max(0, d.hours - d.drawn.vacation - d.drawn.sick - d.drawn.bank), 0)

  if (!isAfter(target, today)) {
    const summary = getCurrentBalanceSummary(state)
    const eff = summary.available
    return {
      vacationBalance: r2(eff.vacation),
      sickBalance: r2(eff.sick),
      bankBalance: r2(eff.bank),
      totalAvailable: r2(eff.total),
      carryoverAdjustment: 0,
      bankPayout: 0,
      shortfall: summary.shortfall,
      events: summary.events,
    }
  }

  const startYear = today.getFullYear()
  const endYear = target.getFullYear()
  const paydays = generatePaydays(lastPayday, target, state.policy.payPeriodLengthDays)

  type PendingEvent = {
    date: Date
    type:
      | 'accrual'
      | 'vacation_deduction'
      | 'carryover_adjustment'
      | 'bank_payout'
      | 'bank_credit'
      | 'sick_grant'
    process: () => number
    label?: string
    hourSource?: 'vacation' | 'sick' | 'bank' | 'any'
    vacationId?: string
  }
  const pendingEvents: PendingEvent[] = []

  // Future-dated bank-log entries (e.g. a known upcoming overtime shift) are
  // credited on their OWN date, in chronological order with the payouts — NOT
  // folded in up-front. Folding them in early let a payout dated before the
  // entry pay out hours that weren't banked yet, diverging from catch-up (which
  // schedules each entry on entry.date). `appliedToBalance !== false` matches
  // catch-up: only entries not yet credited to the stored balance are folded.
  if (state.bankHoursLog) {
    for (const entry of state.bankHoursLog) {
      if (entry.appliedToBalance !== false) continue
      const entryDate = parseISO(entry.date)
      if (isAfter(entryDate, today) && !isAfter(entryDate, target)) {
        pendingEvents.push({
          date: entryDate,
          type: 'bank_credit',
          process: () => entry.hours,
          label: entry.note ? `Bank adjustment — ${entry.note}` : 'Bank adjustment',
        })
      }
    }
  }

  for (let i = 0; i < paydays.length; i++) {
    const payday = paydays[i]
    if (!isAfter(payday, today)) continue
    pendingEvents.push({
      date: payday,
      type: 'accrual',
      process: () => {
        // Pro-rate when a tier transition (service anniversary) falls inside
        // the pay period. Delegated to the shared accrualForPeriod helper so
        // projection and catch-up stay in lockstep over anniversary periods.
        const periodStart = i > 0 ? paydays[i - 1] : lastPayday
        return accrualForPeriod(state.policy, hireDate, periodStart, payday)
      },
      label: 'Vacation accrual',
    })
  }

  // Start from stored pools and apply each unbooked day exactly once,
  // including elapsed days of an active trip and local today immediately.
  // Do not seed with effective balances as that would deduct today twice.
  for (const { date, hours, vacation } of getScheduledDeductions(state, target)) {
    pendingEvents.push({
      date,
      type: 'vacation_deduction',
      process: () => -hours,
      label: vacation.note || 'Planned time off',
      hourSource: vacation.hourSource || 'any',
      vacationId: vacation.id,
    })
  }

  // Start a year early: a late-December anchor's first payday can fall in
  // January of the next year (bank payouts do the same).
  for (let y = startYear - 1; y <= endYear; y++) {
    // The policy date is an anchor ("Feb 1" by default); the actual event
    // fires on the first payday on or after that date so it lands on a real
    // pay cycle rather than a random calendar day.
    const anchor = annualDate(
      y,
      state.policy.carryoverPayoutDate.month,
      state.policy.carryoverPayoutDate.day,
    )
    const payoutDate = firstPaydayOnOrAfter(
      lastPayday,
      state.policy.payPeriodLengthDays,
      anchor,
    )
    if (isPayoutPending(state, payoutDate, today) && !isAfter(payoutDate, target)) {
      pendingEvents.push({
        date: payoutDate,
        type: 'carryover_adjustment',
        process: () => 0,
        label: 'Carryover cap adjustment',
      })
    }
  }

  // Bank hours pay out on each configured payout date (exact date, or first
  // payday on/after it — see bankPayoutDates). Each payout zeroes whatever is
  // banked as of that day. One extra year each side catches a payday that
  // rolls across a year boundary. Mirrors catchUp.ts exactly.
  for (const payoutDate of bankPayoutDates(state.policy, lastPayday, startYear - 1, endYear + 1)) {
    if (!isPayoutPending(state, payoutDate, today) || isAfter(payoutDate, target)) continue
    pendingEvents.push({
      date: payoutDate,
      type: 'bank_payout',
      process: () => 0,
      label: `Bank hours payout (${format(payoutDate, 'MMM d')})`,
    })
  }

  for (let y = startYear + 1; y <= endYear; y++) {
    const grantDate = isoMidnight(y, 1, 1) // January 1
    if (isAfter(grantDate, today) && !isAfter(grantDate, target)) {
      pendingEvents.push({
        date: grantDate,
        type: 'sick_grant',
        process: () => state.policy.sickLeaveAnnualGrant,
        label: `Annual sick leave grant (+${state.policy.sickLeaveAnnualGrant} hrs)`,
      })
    }
  }

  pendingEvents.sort((a, b) => {
    const dayDiff = differenceInCalendarDays(a.date, b.date)
    if (dayDiff !== 0) return dayDiff
    const order = {
      sick_grant: 0,
      accrual: 1,
      vacation_deduction: 2,
      bank_credit: 3,
      carryover_adjustment: 3,
      bank_payout: 4,
    }
    return order[a.type] - order[b.type]
  })

  for (const pe of pendingEvents) {
    if (pe.type === 'sick_grant') {
      const carryoverCap = state.policy.sickLeaveCarryoverCap
      let forfeited = 0
      if (carryoverCap !== undefined && sickBalance > carryoverCap) {
        forfeited = r2(sickBalance - carryoverCap)
        sickBalance -= forfeited
      }
      const grant = pe.process()
      // The grant tops up to the maximum but never lowers the balance (a
      // carry-over cap above the maximum used to cut it here while catch-up
      // kept it, so stored and projected sick hours disagreed).
      const newBalance = Math.max(
        sickBalance,
        Math.min(sickBalance + grant, state.policy.sickLeaveMaxBalance),
      )
      const actualGrant = newBalance - sickBalance
      if (actualGrant > 0 || forfeited > 0) {
        sickBalance = newBalance
        events.push({
          date: format(pe.date, 'yyyy-MM-dd'),
          type: 'sick_grant',
          delta: actualGrant - forfeited,
          // This event mutates the SICK pool, so report the sick running
          // balance (not vacation, which it doesn't touch).
          runningBalance: sickBalance,
          label:
            forfeited > 0
              ? `${pe.label} (forfeited ${forfeited.toFixed(2)} hrs over carryover cap)`
              : pe.label,
        })
      }
    } else if (pe.type === 'carryover_adjustment') {
      const yos = differenceInYears(pe.date, hireDate)
      const tier = computeAccrualTier(state.policy, yos)
      const cap = computeCarryoverCap(state.policy, tier)

      if (cap !== null) {
        // Only the PRIOR year's carried-over excess over the cap is paid out —
        // exclude this year's accruals (paychecks since Jan 1) so they carry on
        // instead of being swept into the payout. January usage is accounted for
        // implicitly (it's already reflected in vacationBalance).
        const newYearAccr = newYearAccrualThrough(
          state.policy,
          hireDate,
          lastPayday,
          pe.date.getFullYear(),
          pe.date,
        )
        const paidOut = r2(vacationBalance - newYearAccr - cap)
        if (paidOut > 0) {
          totalCarryoverAdjustment += paidOut
          vacationBalance -= paidOut
          events.push({
            date: format(pe.date, 'yyyy-MM-dd'),
            type: 'carryover_adjustment',
            delta: -paidOut,
            runningBalance: vacationBalance,
            label: `Carry-over cap ${cap.toFixed(2)} hrs — ${paidOut.toFixed(2)} hrs over the cap paid out`,
          })
        }
      }
    } else if (pe.type === 'bank_payout') {
      if (bankBalance > 0) {
        const payout = bankBalance
        totalBankPayout += payout
        bankBalance = 0
        events.push({
          date: format(pe.date, 'yyyy-MM-dd'),
          type: 'bank_payout',
          delta: -payout,
          runningBalance: vacationBalance,
          label: `Bank hours paid out: ${payout.toFixed(2)} hrs`,
        })
      }
    } else if (pe.type === 'bank_credit') {
      // A future-dated bank-log entry reaching its date. Credit the bank pool
      // chronologically so a payout earlier in the horizon doesn't pay out
      // hours that aren't banked yet.
      bankBalance += pe.process()
    } else if (pe.type === 'vacation_deduction') {
      const hours = Math.abs(pe.process())
      const source = pe.hourSource || 'any'

      // Compute the pool capacity available to cover this deduction. Pools are
      // floored at 0 so a previously over-drawn explicit source doesn't subsidize
      // a later draw.
      const available = availableForSource(
        { vacation: vacationBalance, sick: sickBalance, bank: bankBalance },
        source,
      )
      if (hours > available) {
        totalShortfall += hours - available
      }

      const before = { vacation: vacationBalance, sick: sickBalance, bank: bankBalance }
      const pools = { ...before }
      applyDeduction(hours, source, pools)
      vacationBalance = pools.vacation
      sickBalance = pools.sick
      bankBalance = pools.bank

      events.push({
        date: format(pe.date, 'yyyy-MM-dd'),
        type: 'vacation_deduction',
        delta: -hours,
        runningBalance: vacationBalance,
        label: pe.label,
        vacationId: pe.vacationId,
        requestedHours: hours,
        drawn: {
          vacation: before.vacation - pools.vacation,
          sick: before.sick - pools.sick,
          bank: before.bank - pools.bank,
        },
      })
    } else {
      const delta = pe.process()
      vacationBalance += delta
      events.push({
        date: format(pe.date, 'yyyy-MM-dd'),
        type: pe.type,
        delta,
        runningBalance: vacationBalance,
        label: pe.label,
      })
    }
  }

  return {
    vacationBalance: r2(vacationBalance),
    sickBalance: r2(sickBalance),
    bankBalance: r2(bankBalance),
    totalAvailable: r2(vacationBalance + sickBalance + bankBalance),
    carryoverAdjustment: r2(totalCarryoverAdjustment),
    bankPayout: r2(totalBankPayout),
    shortfall: r2(totalShortfall),
    events,
  }
}

/**
 * Find the earliest date on or after `notBefore` where the total available
 * balance reaches `hoursNeeded`. Walks forward pay period by pay period.
 * Returns null if not reachable within 3 years.
 */
export function earliestAffordableDate(
  state: AppState,
  hoursNeeded: number,
  notBefore: Date,
): Date | null {
  const maxDate = addDays(new Date(), 365 * 3)
  const period = Math.max(1, state.policy.payPeriodLengthDays)
  const lastPayday = parseISO(state.profile.lastPaydayDate)
  const checkDate = startOfDay(notBefore)

  const initial = projectBalance(state, checkDate)
  if (initial.totalAvailable >= hoursNeeded) return checkDate

  let payday = addDays(lastPayday, period)
  while (!isAfter(payday, checkDate)) {
    payday = addDays(payday, period)
  }

  while (!isAfter(payday, maxDate)) {
    const result = projectBalance(state, payday)
    if (result.totalAvailable >= hoursNeeded) {
      // The payday walk overshoots: a non-payday event (Jan 1 sick grant,
      // carryover/bank payout, a vacation ending) may have made the balance
      // affordable BEFORE this payday. Refine to day precision by testing each
      // such event date in [checkDate, payday) ascending and returning the
      // first that already covers the need.
      const candidates = Array.from(
        new Set(
          result.events
            .map((e) => e.date)
            .filter((iso) => iso >= format(checkDate, 'yyyy-MM-dd') && parseISO(iso) < payday),
        ),
      ).sort()
      for (const iso of candidates) {
        const d = parseISO(iso)
        if (projectBalance(state, d).totalAvailable >= hoursNeeded) return d
      }
      return payday
    }
    payday = addDays(payday, period)
  }

  return null
}

export type TripImpact = {
  /** Hours during the proposed trip's own range that cannot be covered, even
   *  after mid-trip accruals, the Jan 1 sick grant, the vacation carryover
   *  cap haircut, and the bank hours payout are applied in date order. */
  tripItselfShortfall: number
  /** Additional shortfall AFTER the trip ends — i.e. other planned time off
   *  that the proposed trip would push into deficit. */
  downstreamShortfall: number
  /** Total balance the moment the trip begins (excludes the trip's own
   *  deductions). */
  balanceBeforeTrip: number
  /** Total balance after the trip ends, with the trip applied AND every
   *  mid-trip event (sick grant, accruals, etc.) processed. */
  balanceAfterTrip: number
  /** Per-pool balances after the trip — useful for tooltips. */
  vacationAfterTrip: number
  sickAfterTrip: number
  bankAfterTrip: number
}

function tripItselfImpact(state: AppState, proposedTrip: PlannedVacation) {
  const tripEnd = parseISO(proposedTrip.endDate)
  const stateWithTrip: AppState = {
    ...state,
    plannedVacations: [...state.plannedVacations, proposedTrip],
  }
  const baselineThruEnd = projectBalance(state, tripEnd)
  const withTripThruEnd = projectBalance(stateWithTrip, tripEnd)
  const tripItselfShortfall = Math.max(
    0,
    withTripThruEnd.shortfall - baselineThruEnd.shortfall,
  )
  return { stateWithTrip, withTripThruEnd, tripItselfShortfall }
}

/**
 * Just `analyzeTripImpact(...).tripItselfShortfall`: the hours the trip
 * itself is short through its own last day. Runs two projections instead of
 * five, for callers (like the Upcoming badge) that check every trip.
 */
export function tripItselfShortfall(state: AppState, proposedTrip: PlannedVacation): number {
  return tripItselfImpact(state, proposedTrip).tripItselfShortfall
}

/**
 * Compute the additional shortfall a hypothetical trip would add to the
 * user's plan. Splits the answer into trip-itself vs. downstream so the UI
 * can distinguish "your trip doesn't fit" from "your trip pushes a later
 * trip into deficit."
 *
 * The diff against a baseline projection is what makes mid-trip events
 * (Jan 1 sick grant, paydays, Feb 1 carryover cap, bank payouts) flow
 * through correctly: each side runs the same event engine, so anything
 * that is NOT caused by adding the trip cancels out.
 */
export function analyzeTripImpact(
  state: AppState,
  proposedTrip: PlannedVacation,
  horizon: Date,
): TripImpact {
  const tripStart = parseISO(proposedTrip.startDate)
  const { stateWithTrip, withTripThruEnd, tripItselfShortfall } = tripItselfImpact(state, proposedTrip)

  const baselineHorizon = projectBalance(state, horizon)
  const withTripHorizon = projectBalance(stateWithTrip, horizon)
  const totalAdditional = Math.max(
    0,
    withTripHorizon.shortfall - baselineHorizon.shortfall,
  )
  const downstreamShortfall = Math.max(0, totalAdditional - tripItselfShortfall)

  const beforeTrip = projectBalance(state, subDays(tripStart, 1))

  return {
    tripItselfShortfall,
    downstreamShortfall,
    balanceBeforeTrip: beforeTrip.totalAvailable,
    balanceAfterTrip: withTripThruEnd.totalAvailable,
    vacationAfterTrip: withTripThruEnd.vacationBalance,
    sickAfterTrip: withTripThruEnd.sickBalance,
    bankAfterTrip: withTripThruEnd.bankBalance,
  }
}

/**
 * Find the earliest date the proposed trip could START — preserving its
 * calendar duration and other attributes — such that the trip itself causes
 * no shortfall. Walks forward by pay periods. Returns null if not reachable
 * within 3 years.
 *
 * Unlike `earliestAffordableDate`, this respects mid-trip replenishments:
 * a Dec 28 → Jan 5 trip funded by the Jan 1 sick grant is recognised as
 * affordable on its requested start date.
 */
export function earliestAffordableTripStart(
  state: AppState,
  proposedTrip: PlannedVacation,
  notBefore: Date,
): Date | null {
  const maxDate = addDays(new Date(), 365 * 3)
  const tripStart = parseISO(proposedTrip.startDate)
  const tripEnd = parseISO(proposedTrip.endDate)
  const durationDays = differenceInCalendarDays(tripEnd, tripStart)

  const tryStart = (candidate: Date): boolean => {
    const candidateEnd = addDays(candidate, durationDays)
    const shifted: PlannedVacation = {
      ...proposedTrip,
      startDate: format(candidate, 'yyyy-MM-dd'),
      endDate: format(candidateEnd, 'yyyy-MM-dd'),
    }
    const impact = analyzeTripImpact(state, shifted, candidateEnd)
    return impact.tripItselfShortfall === 0
  }

  const initial = startOfDay(notBefore)
  if (tryStart(initial)) return initial

  const period = Math.max(1, state.policy.payPeriodLengthDays)
  const lastPayday = parseISO(state.profile.lastPaydayDate)
  let payday = addDays(lastPayday, period)
  while (!isAfter(payday, initial)) {
    payday = addDays(payday, period)
  }

  while (!isAfter(payday, maxDate)) {
    if (tryStart(payday)) {
      // Refine to day precision: a mid-period event may let the trip start
      // earlier than this payday. Test each baseline event date in
      // (initial, payday) ascending and return the first start that fits.
      const baseline = projectBalance(state, payday)
      const candidates = Array.from(
        new Set(
          baseline.events
            .map((e) => e.date)
            .filter((iso) => parseISO(iso) > initial && parseISO(iso) < payday),
        ),
      ).sort()
      for (const iso of candidates) {
        const d = parseISO(iso)
        if (tryStart(d)) return d
      }
      return payday
    }
    payday = addDays(payday, period)
  }

  return null
}

/**
 * Calculate the number of work days in a date range, excluding holidays and non-work days.
 */
export function countWorkDays(
  startDate: Date,
  endDate: Date,
  policy: PolicyConfig,
): number {
  if (isAfter(startDate, endDate)) return 0
  const allHolidays: Date[] = []
  for (let year = startDate.getFullYear(); year <= endDate.getFullYear(); year++) {
    allHolidays.push(...computeHolidayDates(policy, year))
  }

  const days = eachDayOfInterval({ start: startDate, end: endDate })
  return days.filter((d) => isWorkDay(d, policy, allHolidays)).length
}

/**
 * Get the next payday date after today.
 */
export function getNextPayday(
  lastPayday: Date,
  periodDays: number,
  // Anchor "today" to the caller's zoned today (parseISO(getNowInZone(tz).isoDate))
  // so the next payday agrees with projectBalance for a traveling user whose
  // browser timezone differs from profile.timezone. Defaults to local midnight.
  today: Date = startOfDay(new Date()),
): Date {
  const period = Math.max(1, periodDays)
  // An invalid date never compares after today, so the walk would never end.
  if (!isValidDate(lastPayday) || !isValidDate(today)) {
    throw new RangeError('getNextPayday: invalid date')
  }
  let next = addDays(lastPayday, period)
  while (!isAfter(next, today)) {
    next = addDays(next, period)
  }
  return next
}

/**
 * Check if a date is in the bank hours payout window.
 */
export { isInBankPayoutWindow }
