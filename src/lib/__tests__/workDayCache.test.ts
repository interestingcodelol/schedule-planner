import { afterEach, describe, expect, it, vi } from 'vitest'
import { getScheduledDeductions } from '../projection'
import { defaultPolicy } from '../defaultPolicy'
import type { AppState } from '../types'

// getScheduledDeductions caches each entry's work days. A cached answer must
// stay right when the device's time zone changes while the tab is open (a
// travelling laptop, a corrected clock setting): local midnight is a
// different instant in each zone, so only calendar dates may be cached.

function state(): AppState {
  return {
    version: 2,
    theme: 'dark',
    showTour: false,
    profile: {
      displayName: 'Zone test',
      hireDate: '2020-01-01',
      currentVacationHours: 80,
      currentSickHours: 40,
      currentBankHours: 0,
      lastPaydayDate: '2026-11-27',
      lastSyncDate: '2026-11-30',
    },
    policy: { ...defaultPolicy, holidays: [] },
    plannedVacations: [
      { id: 'tz-trip', startDate: '2026-12-01', endDate: '2026-12-03', hourSource: 'vacation', locked: false },
    ],
    bankHoursLog: [],
  } as AppState
}

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('work-day cache across a time-zone change', () => {
  it('cuts off at the same calendar day and returns local midnights in the new zone', () => {
    const s = state()
    vi.stubEnv('TZ', 'America/Los_Angeles')
    const la = getScheduledDeductions(s, new Date(2026, 11, 1))
    expect(la.map((d) => [d.date.getFullYear(), d.date.getMonth(), d.date.getDate(), d.date.getHours()])).toEqual([[2026, 11, 1, 0]])

    vi.stubEnv('TZ', 'Asia/Tokyo')
    const tokyo = getScheduledDeductions(s, new Date(2026, 11, 1))
    expect(tokyo).toHaveLength(1)
    expect([tokyo[0].date.getFullYear(), tokyo[0].date.getMonth(), tokyo[0].date.getDate(), tokyo[0].date.getHours()]).toEqual([2026, 11, 1, 0])

    const allThree = getScheduledDeductions(s, new Date(2026, 11, 3, 23, 59))
    expect(allThree.map((d) => d.date.getDate())).toEqual([1, 2, 3])
  })

  it('hands out fresh Date objects, so changing one cannot affect the next call', () => {
    const s = state()
    const first = getScheduledDeductions(s, new Date(2026, 11, 31))
    first[0].date.setFullYear(1999)
    const second = getScheduledDeductions(s, new Date(2026, 11, 31))
    expect(second[0].date.getFullYear()).toBe(2026)
  })

  it('treats an invalid cut-off as no cut-off, as before', () => {
    expect(getScheduledDeductions(state(), new Date(Number.NaN))).toHaveLength(3)
  })
})
