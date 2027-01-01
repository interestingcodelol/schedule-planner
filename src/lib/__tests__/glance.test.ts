import { afterEach, describe, expect, it, vi } from 'vitest'
import { dayInfo, dayLines } from '../dayInfo'
import { defaultPolicy } from '../defaultPolicy'
import { glanceFacts, glanceNotes } from '../glance'
import { getEffectiveCurrentBalances } from '../projection'
import type { AppState, PlannedVacation } from '../types'

afterEach(() => vi.useRealTimers())

function at(today: string, profile: Partial<AppState['profile']> = {}, policy: Partial<AppState['policy']> = {}, plans: Partial<PlannedVacation>[] = []): AppState {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(`${today}T12:00:00Z`))
  return {
    profile: { displayName: 'F', hireDate: '2020-01-15', currentVacationHours: 40, currentSickHours: 0, currentBankHours: 0, lastPaydayDate: '2025-01-03', lastSyncDate: today, timezone: 'UTC', ...profile },
    policy: { ...defaultPolicy, holidays: [], carryoverCapStrategy: 'unlimited', sickLeaveCarryoverCap: undefined, ...policy },
    plannedVacations: plans.map((v, i) => ({ id: `v${i}`, startDate: today, endDate: today, hourSource: 'vacation', locked: false, ...v }) as PlannedVacation),
    bankHoursLog: [], theme: 'dark', showTour: false, version: 2,
  }
}
const notes = (s: AppState, today: string) => glanceNotes(s, today).map((n) => `${n.when}: ${n.text}`).join('\n')

describe('what the band says', () => {
  const logged = { startDate: '2025-01-06', endDate: '2025-01-07', kind: 'logged_past' as const }
  it('counts the hours a past trip took once', () => {
    expect(notes(at('2025-01-10', {}, {}, [{ ...logged, actualHoursUsed: 10 }]), '2025-01-10')).toMatch(/Used this year: 10 of /)
    expect(notes(at('2025-01-10', {}, {}, [{ ...logged, hoursPerDay: 3 }]), '2025-01-10')).toMatch(/Used this year: 6 of /)
    expect(notes(at('2025-01-10', {}, {}, [{ ...logged, actualHoursUsed: 0 }]), '2025-01-10')).not.toContain('Used this year')
  })
  it('does not promise a raise when the next step pays the same', () => {
    expect(notes(at('2025-02-01', { hireDate: '2024-08-01' }), '2025-02-01')).not.toContain('You start earning')
  })
  it.each([
    ['2020-01-15', '2024-07-14', null], ['2020-01-15', '2024-07-15', 'Jan 15'], ['2020-01-15', '2025-01-14', 'Jan 15'], ['2020-01-15', '2025-01-15', null],
    ['2020-02-29', '2024-08-31', null], ['2020-02-29', '2024-09-01', 'Mar 1'], ['2020-02-29', '2025-02-28', 'Mar 1'], ['2020-02-29', '2025-03-01', null],
  ])('hired %s, on %s: a raise on %s', (hireDate, today, when) => {
    const text = notes(at(today, { hireDate }), today)
    if (when) expect(text).toContain(`${when}: You start earning 4.62 each payday`)
    else expect(text).not.toContain('You start earning')
  })
  it('says what moves into the new year and when the bank is paid out', () => {
    const s = at('2026-11-24', { currentVacationHours: 60, currentSickHours: 25, currentBankHours: 6, lastPaydayDate: '2026-11-20' }, { sickLeaveCarryoverCap: 40 })
    expect(notes(s, '2026-11-24')).toContain('Jan 1: 2027 starts with 69.24 vacation, 65 sick')
    expect(notes(s, '2026-11-24')).toContain('Dec 31: 6 bank hours are paid out')
    expect(notes(at('2026-06-10'), '2026-06-10')).not.toContain('2027 starts')
  })
  it('shows bank hours in the year-end total even when the bank is hidden', () => {
    const june = { month: 6, day: 30 }
    const s = at('2026-12-09', { currentBankHours: 6, lastPaydayDate: '2026-12-04' }, { hideBankHours: true, bankHoursPayoutStart: june, bankHoursPayoutEnd: june })
    expect(glanceFacts(s, '2026-12-09').find((f) => f.id === 'end')!.notes.join()).toContain('6 bank')
  })
})

describe('what a day says', () => {
  it('marks the short day, not a later one that is covered', () => {
    const s = at('2026-12-09', { currentVacationHours: 0, hireDate: '2023-01-01', lastPaydayDate: '2026-12-04' }, {}, [
      { startDate: '2026-12-10', endDate: '2026-12-10' }, { startDate: '2026-12-29', endDate: '2026-12-29', hoursPerDay: 1 },
    ])
    expect(dayInfo(s, '2026-12-10', '2026-12-09').short).toBe(8)
    expect(dayInfo(s, '2026-12-29', '2026-12-09').short).toBe(0)
  })
  it('is short when its own hours run out, even with others left', () => {
    const s = at('2026-09-29', { currentVacationHours: 2, currentSickHours: 20, lastPaydayDate: '2026-09-25' }, {}, [{}])
    expect(dayLines(s, dayInfo(s, '2026-09-29', '2026-09-29'), s.plannedVacations[0]).join(' ')).toContain('6 hours short.')
  })
  it('shows a pay-out that is still to come today', () => {
    const s = at('2027-02-12', { currentVacationHours: 300, hireDate: '2023-01-01', lastPaydayDate: '2027-02-12', payoutsSettledThrough: '2027-02-11' }, { carryoverCapStrategy: defaultPolicy.carryoverCapStrategy })
    expect(dayInfo(s, '2027-02-12', '2027-02-12').paidOut).toBeGreaterThan(0)
  })
  it('agrees with the hours in the band', () => {
    const s = at('2026-12-09', { lastPaydayDate: '2026-12-04' }, {}, [{ hoursPerDay: 4 }])
    expect(dayInfo(s, '2026-12-09', '2026-12-09').left!.vacation).toBe(getEffectiveCurrentBalances(s).vacation)
  })
})
