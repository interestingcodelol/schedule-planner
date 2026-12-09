import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { format } from 'date-fns'
import { catchUpState } from '../catchUp'
import { defaultPolicy } from '../defaultPolicy'
import { getNextBankPayout, projectBalance } from '../projection'
import { validateImportedState } from '../storage'
import type { AppState } from '../types'

// June 16 2026 is both a payday and the configured bank payout date.
const now = (date: string) => new Date(`${date}T16:00:00Z`)
function state(profile: Partial<AppState['profile']> = {}): AppState {
  return {
    profile: {
      displayName: 'Test', hireDate: '2023-01-01', currentVacationHours: 40,
      currentSickHours: 0, currentBankHours: 8, lastPaydayDate: '2026-06-02',
      lastSyncDate: '2026-06-14', timezone: 'America/New_York', ...profile,
    },
    policy: { ...defaultPolicy, bankHoursPayoutStart: { month: 6, day: 16 } },
    plannedVacations: [], bankHoursLog: [], theme: 'dark', showTour: false, version: 2,
  }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('payouts dated today settle after the day', () => {
  it('shows today\'s pending bank payout ahead and settles it once tomorrow', () => {
    vi.setSystemTime(now('2026-06-16'))
    const today = catchUpState(state()).state
    expect(today.profile.currentBankHours).toBe(8)
    expect(today.profile.payoutsSettledThrough).toBe('2026-06-15')
    const outlook = getNextBankPayout(today)
    expect(format(outlook.payoutDate!, 'yyyy-MM-dd')).toBe('2026-06-16')
    expect(outlook.projectedPayout).toBe(8)
    expect(projectBalance(today, new Date(2026, 5, 17)).bankBalance).toBe(0)
    vi.setSystemTime(now('2026-06-17'))
    const tomorrow = catchUpState(today)
    expect(tomorrow.events.filter((e) => e.type === 'bank_payout' && e.delta < 0)).toHaveLength(1)
    expect(tomorrow.state.profile.currentBankHours).toBe(0)
    expect(catchUpState(tomorrow.state).events).toEqual([])
  })

  it('never re-applies a payout older data already settled on its own day', () => {
    // Saved by the previous build on payout day: payout applied, lastSyncDate = today.
    vi.setSystemTime(now('2026-06-17'))
    const legacy = state({ currentBankHours: 0, lastSyncDate: '2026-06-16', lastPaydayDate: '2026-06-16' })
    legacy.bankHoursLog = [{ id: 'b', date: '2026-06-17', hours: 3, appliedToBalance: false }]
    const result = catchUpState(legacy)
    expect(result.events.some((e) => e.type === 'bank_payout' && e.delta < 0)).toBe(false)
    expect(result.state.profile.currentBankHours).toBe(3)
  })

  it('rejects a payout marker later than the sync date', () => {
    const s = state({ lastSyncDate: '2026-06-14', payoutsSettledThrough: '2026-06-15' })
    expect(validateImportedState(s)).toBe(false)
    expect(validateImportedState(state({ payoutsSettledThrough: '2026-06-13' }))).toBe(true)
  })

  // Setup, demo data and manual edits write the marker as yesterday.
  it('balances typed on payout day still get that payout', () => {
    vi.setSystemTime(now('2026-06-16'))
    const typed = state({ lastSyncDate: '2026-06-16', lastPaydayDate: '2026-06-16', payoutsSettledThrough: '2026-06-15' })
    expect(format(getNextBankPayout(typed).payoutDate!, 'yyyy-MM-dd')).toBe('2026-06-16')
    vi.setSystemTime(now('2026-06-17'))
    expect(catchUpState(typed).state.profile.currentBankHours).toBe(0)
  })
})

