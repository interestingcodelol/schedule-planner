import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { parseISO } from 'date-fns'
import { AppContext, type AppContextType } from '../../context'
import { defaultPolicy } from '../../lib/defaultPolicy'
import type { AppState } from '../../lib/types'
import { CalendarDay } from '../CalendarDay'

// On the carry-over payout day the payout is still pending (it settles after
// that day's PTO), and today's cell used to say "no excess to pay out".

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

it("today's cell shows the carry-over payout still pending today", () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2027-02-12T12:00:00Z')) // first payday on/after Feb 1
  const state: AppState = {
    profile: {
      displayName: 'T', hireDate: '2023-01-01', currentVacationHours: 300, currentSickHours: 0,
      currentBankHours: 0, lastPaydayDate: '2027-02-12', lastSyncDate: '2027-02-12',
      payoutsSettledThrough: '2027-02-11', timezone: 'UTC',
    },
    policy: { ...defaultPolicy, holidays: [] },
    plannedVacations: [], bankHoursLog: [], theme: 'dark', showTour: false, version: 2,
  }
  const noop = vi.fn()
  render(
    <AppContext.Provider value={{ state, updateVacation: noop } as unknown as AppContextType}>
      <CalendarDay date={parseISO('2027-02-12')} currentMonth={parseISO('2027-02-01')} onDayClick={noop} />
    </AppContext.Provider>,
  )
  expect(screen.getAllByRole('button')[0].getAttribute('aria-label')).toMatch(/vacation carryover payout of [\d.]+ hours/)
})
