import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../../App'
import { useAppState } from '../../context'
import { defaultPolicy } from '../../lib/defaultPolicy'
import type { AppState, PlannedVacation } from '../../lib/types'

// Adding time off that overlaps an existing entry merges them. The merge used
// to take the SMALLEST hours per day (a week added over a 2.25h appointment
// became a week of 2.25h days) and let the new entry unlock a locked trip.

const storage = vi.hoisted(() => ({ load: vi.fn(), save: vi.fn() }))
vi.mock('../../lib/storage', async (orig) => ({
  ...(await orig<typeof import('../../lib/storage')>()),
  loadStateAsync: storage.load,
  saveState: storage.save,
  clearState: vi.fn(),
  subscribeToCrossTabUpdates: () => () => {},
}))
const incoming = vi.hoisted(() => ({ trip: null as PlannedVacation | null }))
vi.mock('../UpdateBanner', () => ({
  UpdateBanner: () => {
    const { addVacation } = useAppState()
    return <button onClick={() => addVacation(incoming.trip!)}>add-trip</button>
  },
}))

const trip = (p: Partial<PlannedVacation>): PlannedVacation => ({
  id: crypto.randomUUID(),
  startDate: '2026-10-19',
  endDate: '2026-10-23',
  hourSource: 'any',
  locked: false,
  ...p,
})

function fixture(existing: PlannedVacation[]): AppState {
  return {
    version: 2,
    theme: 'dark',
    showTour: false,
    profile: {
      displayName: 'X',
      hireDate: '2023-01-01',
      currentVacationHours: 80,
      currentSickHours: 20,
      currentBankHours: 0,
      lastPaydayDate: '2026-09-25',
      lastSyncDate: '2026-09-29',
      timezone: 'UTC',
    },
    policy: { ...defaultPolicy },
    plannedVacations: existing,
    bankHoursLog: [],
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-09-29T12:00:00Z'))
  storage.save.mockReset()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

async function add(existing: PlannedVacation[], newTrip: PlannedVacation) {
  storage.load.mockReset().mockResolvedValue(fixture(existing))
  incoming.trip = newTrip
  await act(async () => {
    render(<App />)
  })
  await act(async () => {
    fireEvent.click(screen.getByText('add-trip'))
  })
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20))
  })
  return (storage.save.mock.calls.at(-1)?.[0] as AppState).plannedVacations
}

describe('merging overlapping time off', () => {
  it('a full week added over a short appointment stays full days', async () => {
    const appointment = trip({
      startDate: '2026-10-19',
      endDate: '2026-10-19',
      hoursPerDay: 2.25,
      timeOffStart: '09:00',
      timeOffEnd: '11:15',
    })
    const saved = await add([appointment], trip({}))
    expect(saved).toHaveLength(1)
    expect(saved[0]).toMatchObject({ startDate: '2026-10-19', endDate: '2026-10-23' })
    expect(saved[0].hoursPerDay).toBeUndefined()
    expect(saved[0].timeOffStart).toBeUndefined()
  })

  it('two partial entries keep the larger hours', async () => {
    const saved = await add(
      [trip({ endDate: '2026-10-19', hoursPerDay: 2 })],
      trip({ endDate: '2026-10-20', hoursPerDay: 4 }),
    )
    expect(saved).toHaveLength(1)
    expect(saved[0].hoursPerDay).toBe(4)
  })

  it('refuses to merge into a locked trip and leaves it unchanged', async () => {
    const locked = trip({
      startDate: '2026-10-05',
      endDate: '2026-10-09',
      hourSource: 'vacation',
      locked: true,
    })
    const saved = await add([locked], trip({ startDate: '2026-10-08', endDate: '2026-10-13' }))
    // Either nothing new was saved, or the saved list still holds the locked trip as it was.
    const lockedNow = (saved ?? [locked]).find((v) => v.id === locked.id)
    expect(lockedNow).toMatchObject({
      startDate: locked.startDate,
      endDate: locked.endDate,
      hourSource: 'vacation',
      locked: true,
    })
    expect(saved ?? [locked]).toHaveLength(1)
  })
})
