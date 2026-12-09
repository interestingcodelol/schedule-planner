import { afterEach, describe, expect, it, vi } from 'vitest'
import { addDays, format, parseISO } from 'date-fns'
import { catchUpState } from '../catchUp'
import {
  annualDate,
  firstPaydayOnOrAfter,
  getCarryoverPayoutDate,
  getNextPayday,
  projectBalance,
} from '../projection'
import { buildIcalString, DEFAULT_ICAL_OPTIONS } from '../icalExport'
import { defaultPolicy } from '../defaultPolicy'
import type { AppState } from '../types'

// The policy editor allows Feb 29 for the carry-over and bank payout dates.
// In a non-leap year that date doesn't exist: it used to become an Invalid
// Date in catch-up and calendar export, and the payday search then looped
// forever, freezing the tab.

afterEach(() => vi.useRealTimers())
const at = (iso: string) => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(`${iso}T15:00:00Z`))
}

function state(
  policy: Partial<AppState['policy']>,
  profile: Partial<AppState['profile']> = {},
): AppState {
  return {
    profile: {
      displayName: 'x',
      hireDate: '2015-01-05',
      currentVacationHours: 300,
      currentSickHours: 40,
      currentBankHours: 0,
      lastPaydayDate: '2027-02-12',
      lastSyncDate: '2027-02-15',
      timezone: 'America/New_York',
      ...profile,
    },
    policy: { ...defaultPolicy, ...policy },
    plannedVacations: [],
    bankHoursLog: [],
    theme: 'dark',
    showTour: false,
    version: 2,
  }
}

const icalOnly = (k: keyof typeof DEFAULT_ICAL_OPTIONS) => ({
  ...DEFAULT_ICAL_OPTIONS,
  includePlannedTimeOff: false,
  includeHolidays: false,
  includePaydays: false,
  includeCarryoverPayout: false,
  includeBankWindow: false,
  includeAnniversaries: false,
  [k]: true,
})

describe('annualDate', () => {
  it('clamps Feb 29 to Feb 28 in a non-leap year and keeps it in a leap year', () => {
    expect(format(annualDate(2027, 2, 29), 'yyyy-MM-dd')).toBe('2027-02-28')
    expect(format(annualDate(2028, 2, 29), 'yyyy-MM-dd')).toBe('2028-02-29')
    expect(format(annualDate(2027, 12, 31), 'yyyy-MM-dd')).toBe('2027-12-31')
  })
})

describe('payday search never loops on an invalid date', () => {
  it('throws instead of hanging', () => {
    const bad = parseISO('2027-02-29')
    expect(() => firstPaydayOnOrAfter(parseISO('2027-02-12'), 14, bad)).toThrow(RangeError)
    expect(() => getNextPayday(parseISO(''), 14)).toThrow(RangeError)
  })
})

describe('Feb 29 carry-over date in a non-leap year', () => {
  const policy = {
    carryoverCapStrategy: 'fixed_hours' as const,
    carryoverFixedCap: 80,
    carryoverPayoutDate: { month: 2, day: 29 },
  }

  it('pays out on the first payday on/after Feb 28, and catch-up agrees with the projection', () => {
    at('2027-02-15')
    let s = state(policy)
    // Paydays are Feb 12, Feb 26, Mar 12: the first on or after Feb 28 is Mar 12.
    expect(format(getCarryoverPayoutDate(s, 2027)!, 'yyyy-MM-dd')).toBe('2027-03-12')
    const projected = projectBalance(s, parseISO('2027-03-31'))
    expect(projected.events.some((e) => e.type === 'carryover_adjustment')).toBe(true)
    for (let d = parseISO('2027-02-16'); d <= parseISO('2027-03-31'); d = addDays(d, 1)) {
      at(format(d, 'yyyy-MM-dd'))
      s = catchUpState(s).state
    }
    expect(s.profile.currentVacationHours).toBeCloseTo(projected.vacationBalance, 1)
  })

  it('exports to a calendar without hanging or invalid dates', () => {
    at('2026-12-09')
    const s = state(policy, { lastPaydayDate: '2026-12-04' })
    const ics = buildIcalString(s, icalOnly('includeCarryoverPayout'))
    expect(ics).toContain('DTSTART;VALUE=DATE:20270312')
    expect(ics).not.toContain('NaN')
  })
})

describe('Feb 29 bank payout date in a non-leap year', () => {
  it('exports on Feb 28 with exact-date timing', () => {
    at('2026-12-09')
    const s = state(
      { bankHoursPayoutEnd: { month: 2, day: 29 }, bankHoursPayoutTiming: 'exact_date' },
      { lastPaydayDate: '2026-12-04' },
    )
    const ics = buildIcalString(s, icalOnly('includeBankWindow'))
    expect(ics).toContain('DTSTART;VALUE=DATE:20270228')
  })
})
