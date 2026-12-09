import { afterEach, describe, expect, it, vi } from 'vitest'
import { addDays, format, parseISO } from 'date-fns'
import { catchUpState } from '../catchUp'
import { getCarryoverOutlook, projectBalance } from '../projection'
import { buildIcalString, DEFAULT_ICAL_OPTIONS } from '../icalExport'
import { defaultPolicy } from '../defaultPolicy'
import type { AppState } from '../types'

// A Dec 31 carry-over date pays out on the first payday on or after it, which
// here is Fri Jan 8 2027. Every year loop used to start at the current year,
// so once it was January the 2026 anchor was never looked at: catch-up never
// applied the payout, and projections and the calendar export dropped it.

afterEach(() => vi.useRealTimers())
const at = (iso: string) => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(`${iso}T15:00:00Z`))
}

function base(profile: Partial<AppState['profile']> = {}): AppState {
  return {
    profile: {
      displayName: 'x',
      hireDate: '2015-01-05',
      currentVacationHours: 300,
      currentSickHours: 40,
      currentBankHours: 0,
      lastPaydayDate: '2026-12-11',
      lastSyncDate: '2026-12-20',
      timezone: 'America/New_York',
      ...profile,
    },
    policy: {
      ...defaultPolicy,
      carryoverCapStrategy: 'fixed_hours',
      carryoverFixedCap: 80,
      carryoverPayoutDate: { month: 12, day: 31 },
    },
    plannedVacations: [],
    bankHoursLog: [],
    theme: 'dark',
    showTour: false,
    version: 2,
  }
}

describe('a December carry-over date paid on a January payday', () => {
  it('is applied by catch-up when the app is opened every day', () => {
    at('2026-12-20')
    let s = base()
    const projected = projectBalance(s, parseISO('2027-01-20'))
    expect(projected.events.map((e) => `${e.date} ${e.type}`)).toContain(
      '2027-01-08 carryover_adjustment',
    )
    for (let d = parseISO('2026-12-21'); d <= parseISO('2027-01-20'); d = addDays(d, 1)) {
      at(format(d, 'yyyy-MM-dd'))
      s = catchUpState(s).state
    }
    expect(s.profile.currentVacationHours).toBeCloseTo(projected.vacationBalance, 2)
  })

  it('still shows in a projection and the outlook made in early January', () => {
    at('2027-01-02')
    const s = base({ lastPaydayDate: '2026-12-25', lastSyncDate: '2027-01-02' })
    const p = projectBalance(s, parseISO('2027-01-20'))
    expect(p.events.map((e) => `${e.date} ${e.type}`)).toContain('2027-01-08 carryover_adjustment')
    expect(format(getCarryoverOutlook(s).payoutDate!, 'yyyy-MM-dd')).toBe('2027-01-08')
  })

  it('is in a calendar export made in early January', () => {
    at('2027-01-02')
    const s = base({ lastPaydayDate: '2026-12-25', lastSyncDate: '2027-01-02' })
    const ics = buildIcalString(s, {
      ...DEFAULT_ICAL_OPTIONS,
      includePlannedTimeOff: false,
      includeHolidays: false,
      includePaydays: false,
      includeBankWindow: false,
      includeAnniversaries: false,
      includeCarryoverPayout: true,
    })
    expect(ics).toContain('DTSTART;VALUE=DATE:20270108')
  })
})
