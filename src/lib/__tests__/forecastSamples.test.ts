import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { addDays, differenceInCalendarDays, format, previousFriday, subYears } from 'date-fns'
import {
  forecastSamples,
  forecastValueAt,
  type ForecastMode,
  type ForecastSample,
} from '../forecastSamples'
import { defaultPolicy } from '../defaultPolicy'
import { LEGACY_BANK_POLICY } from './legacyBankPolicy'
import type { AppState } from '../types'

function makeState(today: Date): AppState {
  return {
    profile: {
      displayName: 'Test User',
      hireDate: format(subYears(today, 2), 'yyyy-MM-dd'),
      currentVacationHours: 40,
      currentSickHours: 20,
      currentBankHours: 0,
      lastPaydayDate: format(previousFriday(today), 'yyyy-MM-dd'),
    },
    policy: { ...defaultPolicy, ...LEGACY_BANK_POLICY },
    plannedVacations: [
      {
        id: 'a',
        startDate: format(addDays(today, 10), 'yyyy-MM-dd'),
        endDate: format(addDays(today, 14), 'yyyy-MM-dd'),
        hourSource: 'vacation',
        locked: false,
      },
      {
        id: 'b',
        startDate: format(addDays(today, 40), 'yyyy-MM-dd'),
        endDate: format(addDays(today, 41), 'yyyy-MM-dd'),
        hourSource: 'sick',
        locked: false,
      },
      {
        id: 'c',
        startDate: format(addDays(today, 75), 'yyyy-MM-dd'),
        endDate: format(addDays(today, 75), 'yyyy-MM-dd'),
        hourSource: 'any',
        locked: false,
      },
    ],
    bankHoursLog: [],
    theme: 'dark',
    showTour: false,
    version: 1,
  }
}

/** The value the drawn polyline has at a date: the chart joins samples with
 *  straight segments on a calendar-day x axis. */
function lineValueAt(samples: ForecastSample[], date: Date): number {
  const t0 = samples[0].date
  const x = differenceInCalendarDays(date, t0)
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1]
    const b = samples[i]
    const xa = differenceInCalendarDays(a.date, t0)
    const xb = differenceInCalendarDays(b.date, t0)
    if (x >= xa && x <= xb) {
      return xb === xa ? b.value : a.value + ((b.value - a.value) * (x - xa)) / (xb - xa)
    }
  }
  throw new Error(`date ${format(date, 'yyyy-MM-dd')} outside the sampled range`)
}

function expectLineMatchesEveryDay(
  state: AppState,
  mode: ForecastMode,
  today: Date,
  rangeEnd: Date,
) {
  const samples = forecastSamples(state, mode, today, rangeEnd)
  const days = differenceInCalendarDays(rangeEnd, today)
  const off: string[] = []
  for (let i = 0; i <= days; i++) {
    const d = addDays(today, i)
    const exact = forecastValueAt(state, mode, d)
    const drawn = lineValueAt(samples, d)
    if (Math.abs(exact - drawn) > 1e-9)
      off.push(`${format(d, 'yyyy-MM-dd')}: line ${drawn}, actual ${exact}`)
  }
  expect(off).toEqual([])
  // The series must actually move, or the check above proves nothing.
  expect(new Set(samples.map((s) => s.value)).size).toBeGreaterThan(1)
}

afterEach(() => {
  vi.useRealTimers()
})

describe('forecastSamples: the drawn line is the exact balance on every day', () => {
  describe('mid-year horizon (today → Dec 31)', () => {
    const today = new Date(2025, 5, 15)
    const rangeEnd = new Date(2025, 11, 31)
    beforeEach(() => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2025-06-15T15:00:00Z'))
    })
    it.each<ForecastMode>(['vacation', 'sick'])('%s', (mode) => {
      expectLineMatchesEveryDay(makeState(today), mode, today, rangeEnd)
    })
  })

  describe('late-year horizon across the January rollover', () => {
    const today = new Date(2025, 10, 20)
    const rangeEnd = new Date(2026, 1, 28)
    beforeEach(() => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2025-11-20T15:00:00Z'))
    })
    it.each<ForecastMode>(['vacation', 'sick'])('%s', (mode) => {
      expectLineMatchesEveryDay(makeState(today), mode, today, rangeEnd)
    })
  })

  describe('busy plan: bank, carry-over payout, sick forfeit, Auto drawing sick', () => {
    const today = new Date(2025, 10, 20)
    const rangeEnd = new Date(2026, 11, 31)
    beforeEach(() => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2025-11-20T15:00:00Z'))
    })
    function busy(): AppState {
      const state = makeState(today)
      state.profile = { ...state.profile, currentVacationHours: 150, currentSickHours: 70, currentBankHours: 12 }
      state.plannedVacations = [
        ...state.plannedVacations,
        { id: 'd', startDate: '2026-01-12', endDate: '2026-01-30', hourSource: 'any', locked: false },
        { id: 'e', startDate: '2026-03-02', endDate: '2026-03-27', hourSource: 'any', locked: false },
        { id: 'f', startDate: '2026-07-06', endDate: '2026-07-08', hourSource: 'sick', hoursPerDay: 4, locked: false },
      ]
      state.bankHoursLog = [{ id: 'b', date: '2026-02-03', hours: 6, appliedToBalance: false }]
      return state
    }
    it.each<ForecastMode>(['vacation', 'sick'])('%s', (mode) => {
      expectLineMatchesEveryDay(busy(), mode, today, rangeEnd)
    })
  })
})
