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

describe('chat answers dated questions about those dates', () => {
  const ask = (text: string, state = makeState()) => processChat(text, state)

  it('"Can I take December 31 off?" is about Dec 31, not the year-end projection', () => {
    on('2026-12-09')
    const r = ask('Can I take December 31 off?')
    expect(r.text).not.toMatch(/Year-end projection/)
    expect(r.text).toMatch(/Dec 31/)
  })

  it('"Year-end projection" and "what will I have on Dec 31" still give the projection', () => {
    on('2026-12-09')
    expect(ask('Year-end projection').text).toMatch(/Year-end projection/)
    expect(ask('what will I have on dec 31').text).toMatch(/Year-end projection/)
  })

  it('"How many hours do I need for Dec 21-23?" answers for those dates', () => {
    on('2026-12-09')
    const r = ask('How many hours do I need for Dec 21-23?')
    expect(r.text).toMatch(/24 hours/)
    expect(r.text).not.toMatch(/You currently have/)
  })

  it('"Can I take sick leave Dec 14-15?" checks those dates from the sick pool', () => {
    on('2026-12-09')
    const s = makeState()
    s.profile.currentSickHours = 4 // vacation is plentiful, sick is not
    const r = ask('Can I take sick leave Dec 14-15?', s)
    expect(r.text).toMatch(/Not enough hours/)
    expect(ask('Will I lose sick hours?').text).toMatch(/forfeit|on track/)
  })

  it('counts only hours not already planned', () => {
    on('2026-12-09')
    const s = makeState()
    s.plannedVacations = [
      { id: 'p', startDate: '2026-12-21', endDate: '2026-12-22', hourSource: 'any', locked: false },
    ]
    const r = ask('book dec 21 to 23', s)
    expect(r.text).toMatch(/\*\*8 hours\*\* needed/)
    expect(r.text).toMatch(/already have Dec 21 to 22 off/)
    expect(r.action).toMatchObject({ startDate: '2026-12-21', endDate: '2026-12-23' })
  })

  it('a fraction of a day or an hour range is not a date', () => {
    on('2026-12-09')
    expect(range('1/2 day this friday')).toBe('2026-12-11..2026-12-11')
    expect(range('next tuesday 1/2 day')).toBe('2026-12-15..2026-12-15')
    expect(range('next monday 9-5')).toBe('2026-12-14..2026-12-14')
    expect(range('take 4/15 off')).toBe('2027-04-15..2027-04-15')
  })

  it('"feb 29" with no year goes to the next leap year', () => {
    on('2027-12-09')
    expect(range('feb 29')).toBe('2028-02-29..2028-02-29')
    expect(range('2/29')).toBe('2028-02-29..2028-02-29')
    expect(range('feb 30')).toMatch(/^no action/)
  })

  it('a balance question on a date gives the forecast, not a plan', () => {
    on('2026-12-09')
    for (const q of ["what's my balance on dec 15?", 'balance on 12/15', 'how many hours will I have on jan 15?', 'remaining balance december 20']) {
      const r = ask(q)
      expect(r.action, q).toBeUndefined()
      expect(r.text, q).toMatch(/Projected balance on/)
    }
    const sick = ask('how many sick hours will I have on jan 1?')
    expect(sick.action).toBeUndefined()
    expect(sick.text).toMatch(/sick balance on Jan 1, 2027/)
  })

  it('a sick-pool answer quotes the sick pool, not every pool', () => {
    on('2026-12-09')
    const s = makeState()
    s.profile.currentSickHours = 4
    const r = ask('do I have enough sick hours for 12/15?', s)
    expect(r.text).toMatch(/only have \*\*4 sick hours\*\*/)
    expect(r.text).toMatch(/4 sick hours\*\* short|4 sick hours short/)
  })

  it('available, needed and remaining add up when the request merges', () => {
    on('2026-12-09')
    const s = makeState()
    s.plannedVacations = [
      { id: 'p', startDate: '2026-12-22', endDate: '2026-12-23', hourSource: 'any', locked: false },
    ]
    const text = ask('can I take dec 21-23 off?', s).text
    const [, available, left] = text.match(/\*\*([\d.]+) hours\*\* available, leaving \*\*([\d.]+) hours\*\*/)!
    expect(Number(available) - 8).toBeCloseTo(Number(left), 2)
  })

  it('half days and hour ranges are understood, not read as dates', () => {
    on('2026-12-09')
    const half = ask('plan 1/2 day dec 18')
    expect(half.action).toMatchObject({ startDate: '2026-12-18', endDate: '2026-12-18', hoursPerDay: 4 })
    expect(half.text).toMatch(/\*\*4 hours\*\* needed/)
    expect(ask('can I take 1/2 day friday?').action).toMatchObject({ startDate: '2026-12-11', hoursPerDay: 4 })
    expect(range('9-5 on 12/18')).toBe('2026-12-18..2026-12-18')
    expect(range('dec 21-23')).toBe('2026-12-21..2026-12-23')
    expect(ask('take 3 hours off friday').action).toMatchObject({ hoursPerDay: 3 })
    expect(ask('book dec 21 for 23 hours').action?.hoursPerDay).toBeUndefined()
  })

  it('"how many hours do I need" answers plainly, without "Yes."', () => {
    on('2026-12-09')
    expect(ask('How many hours do I need for Dec 21-23?').text).not.toMatch(/Yes\./)
  })
})

describe('chat says the right days, whatever words you use', () => {
  const ask = (q: string) => {
    on('2026-12-09')
    return processChat(q, { ...makeState(), profile: { ...makeState().profile, currentSickHours: 24 } })
  }
  const says = (q: string) => ask(q).action
  it('names the year when it is not this one', () => {
    expect(ask('take off march 3 to 5').text).toContain('2027')
    expect(ask('take off march 3 to 5').text).not.toContain('_')
    expect(ask('take off december 28 to 30').text).not.toMatch(/202\d/)
  })
  it.each([
    ['from january 4 till january 8', '2027-01-04', '2027-01-08'],
    ['january 5 and 6 off', '2027-01-05', '2027-01-06'],
    ['two weeks from march 1', '2027-03-01', '2027-03-12'],
    ['march 1 for 3 days', '2027-03-01', '2027-03-03'],
    ['3 days starting march 4', '2027-03-04', '2027-03-08'],
    ['two weeks in may', '2027-05-03', '2027-05-14'],
  ])('%s', (q, startDate, endDate) => {
    expect(says(q)).toMatchObject({ startDate, endDate })
  })
  it('counts part of a day', () => {
    expect(says('can i take off tomorrow afternoon')?.hoursPerDay).toBe(4)
    expect(says('leave at 2 pm tomorrow')?.hoursPerDay).toBe(2)
    expect(ask('half day tomorrow').text).toContain('(4 hours)')
  })
  it('logs a sick day from sick hours', () => {
    for (const q of ["I'm sick today", 'call in sick today', 'I am sick']) expect(says(q)).toMatchObject({ hourSource: 'sick', startDate: says('take today off')!.startDate })
    expect(says('how many sick days can I take')).toBeUndefined()
  })
  it('knows the next payday, and how many days are left', () => {
    expect(ask('when is my next payday').text).toContain('Next payday')
    expect(ask('how many days do i have left').text).toMatch(/hours\*\* now, or [\d.]+ days/)
  })
})
