import { afterEach, expect, it, vi } from 'vitest'
import { parseISO } from 'date-fns'
import { catchUpState } from '../catchUp'
import { projectBalance } from '../projection'
import { defaultPolicy } from '../defaultPolicy'
import type { AppState } from '../types'

afterEach(() => vi.useRealTimers())
const at = (iso: string) => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(`${iso}T15:00:00Z`))
}

// With a sick carry-over cap (85) above the maximum balance (80), the Jan 1
// grant used to LOWER the projected balance to 80 while catch-up kept 85.
it('Jan 1 sick reset: projection and catch-up agree when the carry-over cap is above the max', () => {
  const s: AppState = {
    profile: {
      displayName: 'x',
      hireDate: '2020-01-06',
      currentVacationHours: 0,
      currentSickHours: 90,
      currentBankHours: 0,
      lastPaydayDate: '2026-12-25',
      lastSyncDate: '2026-12-30',
      timezone: 'America/New_York',
    },
    policy: { ...defaultPolicy, sickLeaveCarryoverCap: 85, sickLeaveMaxBalance: 80 },
    plannedVacations: [],
    bankHoursLog: [],
    theme: 'dark',
    showTour: false,
    version: 2,
  }
  at('2026-12-30')
  const projected = projectBalance(s, parseISO('2027-01-02')).sickBalance
  at('2027-01-02')
  const stored = catchUpState(s).state.profile.currentSickHours
  expect(projected).toBe(85)
  expect(stored).toBe(projected)
})
