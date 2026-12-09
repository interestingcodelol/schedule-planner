import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { parseISO } from 'date-fns'
import { AppContext, type AppContextType } from '../../context'
import { defaultPolicy } from '../../lib/defaultPolicy'
import type { AppState } from '../../lib/types'
import { CalendarDay } from '../CalendarDay'

// A calendar day used to be marked "insufficient hours" when ANY earlier trip
// was short (projection.shortfall is cumulative), even if that day's own time
// off was fully covered. Only the day's own uncovered hours count.

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

function state(): AppState {
  return {
    profile: {
      displayName: 'T',
      hireDate: '2023-01-01',
      currentVacationHours: 0,
      currentSickHours: 0,
      currentBankHours: 0,
      lastPaydayDate: '2026-12-04',
      lastSyncDate: '2026-12-09',
      timezone: 'UTC',
    },
    policy: { ...defaultPolicy, holidays: [] },
    plannedVacations: [
      // Dec 10: 8h needed, nothing available → short.
      {
        id: 'A',
        startDate: '2026-12-10',
        endDate: '2026-12-10',
        hourSource: 'vacation',
        locked: false,
      },
      // Dec 29: 1h, covered by the Dec 18 accrual.
      {
        id: 'B',
        startDate: '2026-12-29',
        endDate: '2026-12-29',
        hourSource: 'vacation',
        locked: false,
        hoursPerDay: 1,
      },
    ],
    bankHoursLog: [],
    theme: 'dark',
    showTour: false,
    version: 2,
  }
}

function labelFor(iso: string): string {
  const noop = vi.fn()
  render(
    <AppContext.Provider
      value={{ state: state(), updateVacation: noop } as unknown as AppContextType}
    >
      <CalendarDay date={parseISO(iso)} currentMonth={parseISO('2026-12-01')} onDayClick={noop} />
    </AppContext.Provider>,
  )
  return screen.getAllByRole('button')[0].getAttribute('aria-label') ?? ''
}

describe('calendar day affordability', () => {
  it('marks the short day, not a later covered day', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-09T12:00:00Z'))
    expect(labelFor('2026-12-10')).toContain('insufficient hours')
    cleanup()
    expect(labelFor('2026-12-29')).not.toContain('insufficient hours')
  })
})
