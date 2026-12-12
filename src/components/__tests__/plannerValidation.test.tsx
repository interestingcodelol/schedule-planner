import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { AppContext, type AppContextType } from '../../context'
import { defaultPolicy } from '../../lib/defaultPolicy'
import { computeAccrualTier } from '../../lib/projection'
import type { AppState, PlannedVacation } from '../../lib/types'
import { VacationPlanner } from '../VacationPlanner'

function fixture(plannedVacations: PlannedVacation[] = []): AppState {
  return {
    profile: {
      displayName: 'Test',
      hireDate: '2023-01-01',
      currentVacationHours: 80,
      currentSickHours: 20,
      currentBankHours: 0,
      lastPaydayDate: '2026-09-25',
      lastSyncDate: '2026-09-29',
      timezone: 'UTC',
    },
    policy: { ...defaultPolicy },
    plannedVacations,
    bankHoursLog: [],
    theme: 'dark',
    showTour: false,
    version: 2,
  }
}

function mount(state: AppState) {
  const addVacation = vi.fn()
  const value = { state, addVacation } as unknown as AppContextType
  render(
    <AppContext.Provider value={value}>
      <VacationPlanner />
    </AppContext.Provider>,
  )
  return addVacation
}

function pick(start: string, end: string) {
  fireEvent.change(screen.getByLabelText('Start'), { target: { value: start } })
  fireEvent.change(screen.getByLabelText('End'), { target: { value: end } })
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-09-29T12:00:00Z'))
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('Time Off Planner', () => {
  it('does not offer to add a weekend-only range', () => {
    mount(fixture())
    pick('2026-10-03', '2026-10-04') // Sat–Sun
    expect(screen.getByText(/no time off needed/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Add to calendar' })).not.toBeInTheDocument()
  })

  it('refuses to add over locked time off', () => {
    const locked: PlannedVacation = {
      id: 'L',
      startDate: '2026-10-05',
      endDate: '2026-10-09',
      hourSource: 'vacation',
      locked: true,
    }
    const addVacation = mount(fixture([locked]))
    pick('2026-10-08', '2026-10-13')
    // Said in the preview, with nothing to add.
    expect(screen.getByText(/Overlaps your locked time off/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Add to calendar' })).not.toBeInTheDocument()
    expect(addVacation).not.toHaveBeenCalled()
  })
})

describe('Time Off Planner with time off already planned', () => {
  // Days already covered by a planned entry used to be counted as needed
  // again, and the preview measured the range on top of the entry it replaces.
  it('counts only the new hours and says the entries merge', () => {
    const existing: PlannedVacation = {
      id: 'E',
      startDate: '2026-10-19',
      endDate: '2026-10-20',
      hourSource: 'any',
      locked: false,
    }
    mount(fixture([existing]))
    pick('2026-10-19', '2026-10-23') // Mon–Fri; Mon–Tue already planned
    expect(screen.getByText('Needed').parentElement).toHaveTextContent('24 hrs')
    expect(screen.getByText(/Adding merges them into one entry/)).toBeInTheDocument()
  })
})

describe('computeAccrualTier', () => {
  // A hire date in the future gives negative years of service; that used to
  // fall through to the TOP tier ("160 hrs/yr · Years 11+").
  it('uses the lowest tier before the first tier starts', () => {
    const lowest = defaultPolicy.accrualTiers.reduce((a, b) => (b.minYears < a.minYears ? b : a))
    expect(computeAccrualTier(defaultPolicy, -1)).toBe(lowest)
  })
})
