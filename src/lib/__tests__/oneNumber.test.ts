import { addDays, format, parseISO } from 'date-fns'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { hrs, standing } from '../answer'
import { dayInfo, dayLines } from '../dayInfo'
import { checkPlans } from '../dayVerdict'
import { defaultPolicy } from '../defaultPolicy'
import { forecastSamples, forecastValueAt } from '../forecastSamples'
import { glanceFacts } from '../glance'
import { tripFigures } from '../tripFigures'
import type { AppState, PlannedVacation } from '../types'

/* The calendar, the card under it, a trip's own window, the chart, "Your
 * plans" and the band say one number for one moment, whatever is planned. */

const TODAY = '2026-12-28'
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-28T12:00:00-05:00')) })
afterEach(() => vi.useRealTimers())

function random(seed: number) {
  let a = seed
  const next = () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
  const int = (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1))
  const one = <T,>(xs: readonly T[]) => xs[int(0, xs.length - 1)]
  const plans: PlannedVacation[] = []
  let from = int(0, 25)
  for (let i = int(1, 7); i > 0; i--) {
    const long = one([0, 0, 1, 3, 4, 6, 11, 20])
    plans.push({
      id: `p${i}`, note: `Trip ${i}`, kind: 'planned', locked: false, hourSource: one(['any', 'vacation', 'vacation', 'sick', 'bank'] as const),
      startDate: format(addDays(parseISO(TODAY), from), 'yyyy-MM-dd'), endDate: format(addDays(parseISO(TODAY), from + long), 'yyyy-MM-dd'),
      ...(next() < 0.25 ? { hoursPerDay: one([2, 4, 5.5]) } : {}),
    })
    from += long + int(1, 60)
  }
  return {
    version: 2, theme: 'dark', showTour: false, bankHoursLog: [], plannedVacations: plans,
    policy: { ...defaultPolicy, hideBankHours: next() < 0.3, carryoverCapStrategy: one(['annual_accrual', 'fixed_hours', 'unlimited'] as const), carryoverFixedCap: 60 },
    profile: {
      displayName: 'Sam', timezone: 'America/New_York', hireDate: `${int(2008, 2025)}-0${int(1, 9)}-1${int(0, 9)}`, lastPaydayDate: '2026-12-18', lastSyncDate: TODAY, payoutsSettledThrough: '2026-12-27',
      currentVacationHours: int(0, 160), currentSickHours: int(0, 80), currentBankHours: one([0, 0, 4.75, 20]),
    },
  } as unknown as AppState
}

const after = (lines: string[]) => lines.find((l) => / left(?: after it)?:/.test(l))

/** Text that stands for itself inside a pattern. */
const literal = (text: string) => text.replace(/[\\^$.*+?()[\]{}|-]/g, '\\$&')

describe('one number for one moment', () => {
  const states = Array.from({ length: 60 }, (_, i) => [i, random(i + 1)] as const)

  it('on the calendar, its card, the trip’s own window and the chart', () => {
    let trips = 0
    for (const [seed, state] of states) {
      const last = state.plannedVacations.at(-1)!.endDate
      const line = { vacation: forecastSamples(state, 'vacation', parseISO(TODAY), addDays(parseISO(last), 30)), sick: forecastSamples(state, 'sick', parseISO(TODAY), addDays(parseISO(last), 30)) }
      for (const v of state.plannedVacations) {
        const at = `seed ${seed}, ${v.id}`
        const calendar = dayInfo(state, v.endDate, TODAY).left!
        const want = `${hrs(calendar.total)} hour`
        // Every day of the trip tells the same end.
        for (let d = v.startDate; d <= v.endDate; d = format(addDays(parseISO(d), 1), 'yyyy-MM-dd')) {
          const info = dayInfo(state, d, TODAY), lines = dayLines(state, info, v)
          expect(after(lines), `${at} on ${d}`).toMatch(new RegExp(`^${literal(want)}s? left(?: after it)?: ${literal(hrs(calendar.vacation))} vacation, ${literal(hrs(calendar.sick))} sick`))
          if (d < v.endDate) expect(lines.at(-1), at).toBe(`${hrs(info.left!.total)} hour${hrs(info.left!.total) === '1' ? '' : 's'} left on ${format(parseISO(d), 'MMM d')}.`)
        }
        expect(tripFigures(state, v, TODAY).text, at).toMatch(new RegExp(`(and|, and) ${literal(hrs(calendar.total))} after`))
        for (const mode of ['vacation', 'sick'] as const) {
          expect(hrs(forecastValueAt(state, mode, parseISO(v.endDate))), at).toBe(hrs(calendar[mode]))
          const drawn = line[mode].filter((s) => format(s.date, 'yyyy-MM-dd') <= v.endDate).at(-1)!
          expect(Math.abs(drawn.value - calendar[mode]), `${at}, ${mode} line`).toBeLessThan(0.011)
        }
        trips++
      }
    }
    expect(trips).toBeGreaterThan(states.length * 3)
  }, 60_000)

  it('and the same trips come up short on the calendar and in Your plans', () => {
    let short = 0
    for (const [seed, state] of states)
      for (const c of checkPlans(state, TODAY)) {
        let missing = 0
        for (let d = c.plan.startDate; d <= c.plan.endDate; d = format(addDays(parseISO(d), 1), 'yyyy-MM-dd')) missing += dayInfo(state, d, TODAY).short
        expect(Math.abs(missing - c.short), `seed ${seed}, ${c.plan.id}: ${missing} and ${c.short}`).toBeLessThan(0.02)
        if (missing > 0.05) { short++; expect(standing(c).covered).toBe(false) }
      }
    expect(short).toBeGreaterThan(states.length / 4)
  }, 60_000)

  it('and the band’s year end is the calendar’s December 31', () => {
    for (const [seed, state] of states) {
      const end = dayInfo(state, '2026-12-31', TODAY).left!
      expect(Number(glanceFacts(state, TODAY).find((f) => f.id === 'end')!.value), `seed ${seed}`).toBeCloseTo(end.total, 1)
    }
  }, 60_000)
})
