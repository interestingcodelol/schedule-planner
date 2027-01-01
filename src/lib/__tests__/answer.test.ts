import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseISO } from 'date-fns'
import { answer } from '../answer'
import { isLow } from '../dayInfo'
import { generateDemoState } from '../demoData'
import { defaultPolicy } from '../defaultPolicy'
import { projectBalance } from '../projection'
import type { AppState, PlannedVacation } from '../types'

const TODAY = '2026-12-28'
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-28T06:42:00-05:00'))
})
afterEach(() => vi.useRealTimers())

const trip = (id: string, startDate: string, endDate: string, more: Partial<PlannedVacation> = {}): PlannedVacation => ({
  id, startDate, endDate, note: id, hourSource: 'vacation', locked: false, kind: 'planned', ...more,
})
function planner(profile: Partial<AppState['profile']> = {}, plans = [trip('Ski week', '2027-02-16', '2027-02-19'), trip('Portugal', '2027-05-17', '2027-05-28')]): AppState {
  return {
    profile: {
      displayName: 'Sam', hireDate: '2022-03-14', currentVacationHours: 88, currentSickHours: 24, currentBankHours: 0,
      lastPaydayDate: '2026-12-18', lastSyncDate: TODAY, timezone: 'America/New_York', ...profile,
    },
    policy: defaultPolicy, plannedVacations: plans, bankHoursLog: [], theme: 'dark', showTour: false, version: 2,
  }
}
const off = (s: AppState, start: string, end = start) => answer(s, { start, end, kind: 'off' }, TODAY)
const sick = (s: AppState, start = TODAY, end = start) => answer(s, { start, end, kind: 'sick' }, TODAY)

describe('the sick morning', () => {
  it('says yes, what it costs, and names the later trips', () => {
    const a = sick(planner())
    expect(a).toMatchObject({ word: 'Yes, you can', source: 'sick', sentence: 'It costs 8 of your 24 sick hours. Your trips stay covered.', fixes: [], morePlans: 0 })
    expect(a.plans).toEqual([
      { id: 'Ski week', kind: 'vacation', name: 'Ski week', dates: 'Feb 16 to 19', covered: true, text: 'Covered' },
      { id: 'Portugal', kind: 'vacation', name: 'Portugal', dates: 'May 17 to 28', covered: true, text: 'Covered' },
    ])
  })
  it('tops up with vacation hours and says so', () => {
    const a = sick(planner({ currentSickHours: 5 }))
    expect(a).toMatchObject({ word: 'Yes, you can', split: { sick: 5, vacation: 3 }, sentence: 'It uses your last 5 sick hours and 3 vacation hours.' })
  })
  it('works with no sick hours at all', () => {
    expect(sick(planner({ currentSickHours: 0 }))).toMatchObject({ word: 'Yes, you can', split: { sick: 0, vacation: 8 }, sentence: 'You have no sick hours left, so it uses 8 vacation hours.' })
  })
  it('does not borrow vacation hours that a trip needs', () => {
    // 88 minus 17.4 spare hours is what the trips need; leave fewer than 8 spare.
    const a = sick(planner({ currentSickHours: 0, currentVacationHours: 76 }))
    expect(a).toMatchObject({ word: 'Not quite', split: null })
    expect(a.sentence).toBe("It takes 8 hours, and you'd be 8 hours short.")
  })
})

describe('a day off', () => {
  it('counts what you will have by then', () => {
    expect(off(planner(), '2027-02-05').sentence).toBe("It costs 8 of the 97.24 vacation hours you'll have by then. Your trips stay covered.")
  })
  it('names the trip that would come up short and offers the smallest fixes', () => {
    const a = off(planner(), '2026-12-29', '2026-12-31')
    expect(a.word).toBe('Not quite')
    expect(a.sentence).toBe('Portugal would be 6.64 hours short.')
    expect(a.plans.map((p) => [p.name, p.text])).toEqual([['Ski week', 'Covered'], ['Portugal', '6.64 hours short']])
    expect(a.fixes).toEqual([
      { type: 'shorter', label: 'Take 2 days instead of 3', end: '2026-12-30' },
      { type: 'trim', label: 'Make Portugal a day shorter', id: 'Portugal', end: '2027-05-27' },
    ])
    // Both fixes really work.
    expect(off(planner(), '2026-12-29', '2026-12-30').yes).toBe(true)
    expect(off(planner({}, [trip('Ski week', '2027-02-16', '2027-02-19'), trip('Portugal', '2027-05-17', '2027-05-27')]), '2026-12-29', '2026-12-31').yes).toBe(true)
  })
  it('catches the third single day, the one that breaks the trip', () => {
    const two = [trip('a', '2026-12-29', '2026-12-29'), trip('b', '2026-12-30', '2026-12-30')]
    const s = planner({}, [...planner().plannedVacations, ...two])
    expect(off(s, '2026-12-31')).toMatchObject({ yes: false, sentence: 'Portugal would be 6.64 hours short.' })
  })
  it('never offers to shorten a locked trip', () => {
    const s = planner({}, [trip('Portugal', '2027-05-17', '2027-05-28', { locked: true })])
    s.profile.currentVacationHours = 60
    expect(off(s, '2026-12-29', '2026-12-31').fixes.some((f) => f.type === 'trim')).toBe(false)
  })
})

describe('no yes at the cost of sick leave', () => {
  // The planner used to answer "affordable" here by drawing 17 sick hours.
  const s = planner({ currentVacationHours: 118, currentSickHours: 46 }, [])
  it('says not quite when only sick hours would cover the rest', () => {
    const a = off(s, '2027-04-05', '2027-04-23')
    expect(a.yes).toBe(false)
    expect(a.verdict.short).toBeGreaterThan(7)
    const used = trip('q', '2027-04-05', '2027-04-23', { hourSource: 'any' })
    const auto = projectBalance({ ...s, plannedVacations: [used] }, parseISO('2027-04-23'))
    expect(auto.shortfall).toBe(0) // "Auto" alone would have called this fine.
  })
  it('uses banked hours first when there are any, and still leaves sick alone', () => {
    const b = planner({ currentVacationHours: 4, currentBankHours: 4 }, [])
    expect(off(b, '2026-12-29')).toMatchObject({ yes: true, source: 'any', sentence: 'It costs 8 hours, 4 from the bank first. You keep 0.' })
    expect(off(b, '2026-12-29', '2026-12-30')).toMatchObject({ yes: false })
  })
  it('sees a later Auto trip that would have to eat sick hours', () => {
    const a = off(planner({ currentVacationHours: 20 }, [trip('Lake', '2027-01-04', '2027-01-05', { hourSource: 'any' })]), '2026-12-30')
    expect(a.sentence).toBe('Lake would need 0.92 sick hours.')
  })
})

describe('the list of later trips', () => {
  it('shows three, counts the rest, and always shows the ones in trouble', () => {
    const many = Array.from({ length: 6 }, (_, i) => trip(`T${i}`, `2027-0${i + 2}-08`, `2027-0${i + 2}-09`))
    const a = off(planner({ currentVacationHours: 80 }, many), '2026-12-29')
    expect(a.plans).toHaveLength(3)
    expect(a.morePlans).toBe(3)
  })
  it('says what kind of days they are when a trip has no name', () => {
    const a = sick(planner({}, [trip('x', '2027-03-30', '2027-04-02', { note: undefined })]))
    expect(a.plans[0]).toMatchObject({ name: 'Time off', dates: 'Mar 30 to Apr 2' })
  })
  it('does not blame the new day for an old shortage', () => {
    const s = planner({ currentVacationHours: 0, currentSickHours: 24 })
    const a = sick(s)
    expect(a.yes).toBe(true)
    expect(a.plans.find((p) => p.name === 'Portugal')?.covered).toBe(false)
  })
})

describe('a trip with a payday in it', () => {
  it('says what you earn on the way, so the numbers add up', () => {
    const state = generateDemoState()
    const plain: AppState = { ...state, plannedVacations: [], bankHoursLog: [], profile: { ...state.profile, currentVacationHours: 46.15, currentBankHours: 0, lastPaydayDate: '2026-12-18' } }
    const a = answer(plain, { start: '2027-02-22', end: '2027-03-02', kind: 'off' }, '2026-12-25')
    const n = a.sentence.match(/costs ([\d.]+) of the ([\d.]+) .*With the ([\d.]+) you earn on the way, you keep ([\d.]+)\./)
    expect(n).not.toBeNull()
    const [cost, have, got, keep] = n!.slice(1).map(Number)
    expect(have - cost + got).toBeCloseTo(keep, 1)
  })
})

describe('low on hours', () => {
  it('means less than two days off left, whichever hours are shown', () => {
    expect([0, 8, 15.99, 16, 46.15].map((n) => isLow(n, 8))).toEqual([true, true, true, false, false])
  })
})

describe('the hours behind the answer', () => {
  it('says what it needs, at the start and after, when a later trip comes up short', () => {
    const a = off(planner(), '2027-03-15', '2027-03-19')
    expect(a).toMatchObject({ yes: false })
    expect(a.sentence).toMatch(/^Portugal would be/)
    const left = (day: string) => projectBalance(planner(), parseISO(day)).vacationBalance
    const before = Math.round(left('2027-03-14') * 100) / 100
    expect(a.facts).toMatch(/^It needs 40 hours\. /)
    expect(a.facts).toContain(`${before} vacation hours at the start and ${Math.round((left('2027-03-19') - 40) * 100) / 100} after.`)
  })
  it('leaves out what the sentence already says', () => {
    const short = sick(planner({ currentSickHours: 0, currentVacationHours: 76 }))
    expect(short.facts).toBe('You have 0 sick hours now and would have 0 after.')
    expect(off(planner(), '2027-02-05').facts).toBe("You'd have 89.24 left after it.")
    const alone = off(planner({}, []), '2026-12-29')
    expect(alone.sentence).toMatch(/You keep/)
    expect(alone.facts).toBeNull()
  })
  it('says what vacation is left when a sick day borrows from it', () => {
    expect(sick(planner({ currentSickHours: 5 })).facts).toBe("You'd have 85 vacation hours left.")
  })
  it('says the start once, and what is left once', () => {
    const a = off(planner({ currentBankHours: 4 }, []), '2026-12-29')
    expect(a.sentence).toBe('It costs 8 hours, 4 from the bank first. You keep 84.')
    expect(a.facts).toBe('You have 92 vacation and bank hours now.')
  })
})
