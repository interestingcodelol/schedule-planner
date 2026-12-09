import { afterEach, describe, expect, it, vi } from 'vitest'
import { addDays, format } from 'date-fns'
import { catchUpState } from '../catchUp'
import { defaultPolicy } from '../defaultPolicy'
import { projectBalance } from '../projection'
import type { AppState } from '../types'

// Stored balances are hundredths. Rounding only the running total after each
// reconcile made the stored balance drift from the forecast by up to 0.1 hrs a
// year, by a different amount depending on how often the app was opened.

afterEach(() => vi.useRealTimers())

describe('forecast and stored balances agree to the hundredth', () => {
  it.each(['2023-06-01', '2020-01-01', '2012-03-15'])('hired %s', (hireDate) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-01-05T15:00:00Z'))
    let state: AppState = {
      profile: {
        displayName: 'T', hireDate, currentVacationHours: 40, currentSickHours: 20, currentBankHours: 0,
        lastPaydayDate: '2026-01-02', lastSyncDate: '2026-01-05', timezone: 'UTC',
      },
      policy: { ...defaultPolicy, carryoverCapStrategy: 'unlimited' },
      plannedVacations: [], bankHoursLog: [], theme: 'dark', showTour: false, version: 2,
    }
    const start = state
    const end = new Date(2026, 11, 20)
    const forecast = projectBalance(state, end).vacationBalance
    for (let d = new Date(2026, 0, 6); d <= end; d = addDays(d, 1)) {
      vi.setSystemTime(new Date(`${format(d, 'yyyy-MM-dd')}T15:00:00Z`))
      state = catchUpState(state).state
    }
    expect(state.profile.currentVacationHours).toBe(forecast)
    // Opening once at the end gives the same balance as opening every day.
    expect(catchUpState(start).state.profile.currentVacationHours).toBe(forecast)
  })
})
