import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import App from '../../App'
import { useAppState } from '../../context'
import { defaultPolicy } from '../../lib/defaultPolicy'
import type { AppState } from '../../lib/types'

// Deleting a bank entry whose hours a later payout already paid out used to
// subtract them again, leaving the bank negative.

const storage = vi.hoisted(() => ({ load: vi.fn(), save: vi.fn() }))
vi.mock('../../lib/storage', async (orig) => ({
  ...(await orig<typeof import('../../lib/storage')>()),
  loadStateAsync: storage.load,
  saveState: storage.save,
  clearState: vi.fn(),
  subscribeToCrossTabUpdates: () => () => {},
}))
vi.mock('../UpdateBanner', () => ({
  UpdateBanner: () => {
    const { removeBankHours, addBankHours, state } = useAppState()
    return (
      <>
        <button onClick={() => removeBankHours('dec')}>remove-dec</button>
        <button onClick={() => addBankHours({ id: 'dec', date: '2026-12-01', hours: 8 })}>undo-dec</button>
        <button onClick={() => addBankHours({ id: 'jan', date: '2027-01-05', hours: 4 })}>undo-jan</button>
        <button onClick={() => removeBankHours('jan')}>remove-jan</button>
        <output>{state.profile.currentBankHours}</output>
      </>
    )
  },
}))

function fixture(): AppState {
  return {
    version: 2,
    theme: 'dark',
    showTour: false,
    profile: {
      displayName: 'X',
      hireDate: '2023-01-01',
      currentVacationHours: 40,
      currentSickHours: 20,
      // Dec 1 entry was paid out on Dec 31; the Jan 5 entry is still banked.
      currentBankHours: 4,
      lastPaydayDate: '2027-01-08',
      lastSyncDate: '2027-01-12',
      timezone: 'UTC',
    },
    policy: { ...defaultPolicy, bankHoursPayoutTiming: 'exact_date' },
    plannedVacations: [],
    bankHoursLog: [
      { id: 'dec', date: '2026-12-01', hours: 8, appliedToBalance: true },
      { id: 'jan', date: '2027-01-05', hours: 4, appliedToBalance: true },
    ] as AppState['bankHoursLog'],
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2027-01-12T12:00:00Z'))
  storage.load.mockReset().mockResolvedValue(fixture())
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

async function removeAndRead(label: string) {
  await act(async () => {
    render(<App />)
  })
  await act(async () => {
    fireEvent.click(screen.getByText(label))
  })
  return Number(screen.getByRole('status').textContent)
}

it('removing an entry a payout already paid out leaves the balance alone', async () => {
  expect(await removeAndRead('remove-dec')).toBe(4)
})

it('removing an entry still in the bank subtracts it', async () => {
  expect(await removeAndRead('remove-jan')).toBe(0)
})

it('undoing that delete does not credit hours the payout already zeroed', async () => {
  expect(await removeAndRead('remove-dec')).toBe(4)
  await act(async () => {
    fireEvent.click(screen.getByText('undo-dec'))
  })
  expect(Number(screen.getByRole('status').textContent)).toBe(4)
})

it('undoing a delete of an entry still banked restores it', async () => {
  expect(await removeAndRead('remove-jan')).toBe(0)
  await act(async () => {
    fireEvent.click(screen.getByText('undo-jan'))
  })
  expect(Number(screen.getByRole('status').textContent)).toBe(4)
})
