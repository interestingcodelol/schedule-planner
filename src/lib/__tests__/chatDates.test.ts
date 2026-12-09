import { afterEach, describe, expect, it, vi } from 'vitest'
import { processChat } from '../chatParser'
import { defaultPolicy } from '../defaultPolicy'
import type { AppState } from '../types'

// Phrasings the assistant used to misread. Dates are what a person means when
// asking on the given day.

function makeState(): AppState {
  return {
    profile: {
      displayName: 'T',
      hireDate: '2020-01-01',
      currentVacationHours: 400,
      currentSickHours: 0,
      currentBankHours: 0,
      lastPaydayDate: '2026-12-04',
      timezone: 'America/New_York',
    },
    policy: { ...defaultPolicy },
    plannedVacations: [],
    bankHoursLog: [],
    theme: 'dark',
    showTour: false,
    version: 2,
  }
}

afterEach(() => vi.useRealTimers())
function on(day: string) {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(`${day}T15:00:00Z`))
}
const range = (text: string) => {
  const r = processChat(text, makeState())
  return r.action
    ? `${r.action.startDate}..${r.action.endDate}`
    : `no action: ${r.text.slice(0, 80)}`
}

describe('chat dates (asked Wed 2026-12-09)', () => {
  it.each([
    ['Book 4/15 through 4/17', '2027-04-15..2027-04-17'], // the help text's own example
    ['book 2026-12-14 to 2026-12-15', '2026-12-14..2026-12-15'], // the "yes"/"book it" follow-up
    ['take off December 21 to 23', '2026-12-21..2026-12-23'],
    ['book dec 28 to 3', '2026-12-28..2027-01-03'],
    ['take off Dec 28-Jan 2', '2026-12-28..2027-01-02'],
    ['book dec 24 to jan 2', '2026-12-24..2027-01-02'],
    ['take off the second week of december', '2026-12-14..2026-12-18'],
    ['book something in december during the second week', '2026-12-14..2026-12-18'],
    ['Can I take Friday Jan 8 off?', '2027-01-08..2027-01-08'],
    ['book the day after tomorrow', '2026-12-11..2026-12-11'],
  ])('%s → %s', (text, expected) => {
    on('2026-12-09')
    expect(range(text)).toBe(expected)
  })

  it('does not turn an impossible date into a different one', () => {
    on('2026-12-09')
    expect(range('book 2/30')).not.toMatch(/03-0[12]/)
  })
})

describe('chat dates (asked Sat 2026-12-12)', () => {
  it('"this week" on a weekend means the coming work week', () => {
    on('2026-12-12')
    expect(range('book this week')).toBe('2026-12-14..2026-12-18')
  })
})

describe('a bare number is never a year', () => {
  it('"take 23 hours off on dec 21" is about Dec 21, not the year 2300', () => {
    on('2026-12-09')
    expect(range('book dec 21 for 23 hours')).toBe('2026-12-21..2026-12-21')
  })
})
