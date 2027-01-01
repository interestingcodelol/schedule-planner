import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseISO } from 'date-fns'
import { carryoverCapForDate, computeCarryoverCap, getCarryoverOutlook, projectBalance } from '../projection'
import { defaultPolicy } from '../defaultPolicy'
import type { AppState, PolicyConfig } from '../types'

afterEach(() => vi.useRealTimers())
const at = (iso: string) => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(`${iso}T15:00:00Z`))
}

function planner(today: string, lastPaydayDate: string, vacation: number, anchor: PolicyConfig['carryoverPayoutDate']): AppState {
  return {
    profile: {
      displayName: 'x', hireDate: '2022-03-14', currentVacationHours: vacation, currentSickHours: 40,
      currentBankHours: 0, lastPaydayDate, lastSyncDate: today, timezone: 'America/New_York',
    },
    policy: { ...defaultPolicy, carryoverCapStrategy: 'fixed_hours', carryoverFixedCap: 80, carryoverPayoutDate: anchor },
    plannedVacations: [], bankHoursLog: [], theme: 'dark', showTour: false, version: 2,
  }
}
const payouts = (s: AppState, to: string) =>
  projectBalance(s, parseISO(to)).events
    .filter((e) => e.type === 'carryover_adjustment')
    .map((e) => [e.date, e.delta])

describe('a limit date early in the year', () => {
  it('keeps the weeks of grace for a date early in the year', () => {
    at('2026-12-28')
    const s = planner('2026-12-28', '2026-12-18', 88, { month: 2, day: 1 })
    // Jan 1, Jan 15, Jan 29 and Feb 12 paychecks carry on; 8 hours go.
    expect(payouts(s, '2027-03-01')).toEqual([['2027-02-12', -8]])
  })
})

describe('a limit of one year of accrual', () => {
  it.each([3.076, 3.08])('reads as 80 hours at %s per paycheck, and counts with the exact number', (rate) => {
    at('2026-12-28')
    const policy = { ...defaultPolicy, accrualTiers: [{ ...defaultPolicy.accrualTiers[0], maxYears: null, hoursPerPayPeriod: rate }] }
    const s = { ...planner('2026-12-28', '2026-12-18', 200, { month: 2, day: 1 }), policy }
    expect(carryoverCapForDate(s, new Date(2027, 1, 12))).toBe(80)
    expect(computeCarryoverCap(policy, policy.accrualTiers[0])).toBeCloseTo(rate * 26, 6)
    // Whoever is over the limit keeps the hours the planner always gave them.
    expect(payouts(s, '2027-03-01')[0][1]).toBeCloseTo(-(200 - rate * 26), 1)
  })

  it('warns about nothing at exactly 80 hours', () => {
    at('2026-12-28')
    const s = { ...planner('2026-12-28', '2026-12-18', 80, { month: 2, day: 1 }), policy: defaultPolicy }
    expect(getCarryoverOutlook(s)).toMatchObject({ cap: 80, isOver: false })
  })

  it('does not warn about hundredths left by rounded paychecks', () => {
    at('2026-12-28')
    const s = { ...planner('2026-12-28', '2026-12-18', 80.08, { month: 2, day: 1 }), policy: defaultPolicy }
    expect(getCarryoverOutlook(s)).toMatchObject({ isOver: false })
  })
})
