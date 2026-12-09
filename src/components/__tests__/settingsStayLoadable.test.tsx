import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../../App'
import { ErrorBoundary } from '../ErrorBoundary'
import { AppContext, useAppState, type AppContextType } from '../../context'
import { SettingsModal } from '../SettingsModal'
import { defaultPolicy } from '../../lib/defaultPolicy'
import { validateImportedState } from '../../lib/storage'
import type { AppState } from '../../lib/types'

// A settings edit the loader rejects (a cleared date field, more than 24 hours
// per day) used to be saved, and after a reload the app stayed on the recovery
// screen for good. Edits must never persist a state the loader can't read.

const storage = vi.hoisted(() => ({ load: vi.fn(), save: vi.fn() }))
vi.mock('../../lib/storage', async (orig) => ({
  ...(await orig<typeof import('../../lib/storage')>()),
  loadStateAsync: storage.load,
  saveState: storage.save,
  clearState: vi.fn(),
  subscribeToCrossTabUpdates: () => () => {},
}))
// Borrow an always-mounted slot to call the context's edit functions directly.
vi.mock('../UpdateBanner', () => ({
  UpdateBanner: () => {
    const { updateProfile, updatePolicy } = useAppState()
    return (
      <div>
        <button onClick={() => updateProfile({ hireDate: '' })}>clear-hire</button>
        <button onClick={() => updateProfile({ lastPaydayDate: '' })}>clear-payday</button>
        <button onClick={() => updatePolicy({ hoursPerWorkDay: 25 })}>hours-25</button>
        <button onClick={() => updateProfile({ currentVacationHours: 12 })}>vacation-12</button>
      </div>
    )
  },
}))

const fixture = (): AppState => ({
  version: 2,
  theme: 'dark',
  showTour: false,
  profile: {
    displayName: 'X',
    hireDate: '2023-01-01',
    currentVacationHours: 40,
    currentSickHours: 20,
    currentBankHours: 0,
    lastPaydayDate: '2026-09-25',
    lastSyncDate: '2026-09-30',
    timezone: 'UTC',
  },
  policy: { ...defaultPolicy },
  plannedVacations: [],
  bankHoursLog: [],
})

beforeEach(() => {
  storage.load.mockReset().mockResolvedValue(fixture())
  storage.save.mockReset()
})
afterEach(() => cleanup())

async function clickAndGetLastSaved(label: string) {
  await act(async () => {
    render(
      <ErrorBoundary>
        <App />
      </ErrorBoundary>,
    )
  })
  await act(async () => {
    fireEvent.click(screen.getByText(label))
  })
  await act(async () => {
    await new Promise((r) => setTimeout(r, 50))
  })
  return storage.save.mock.calls.at(-1)?.[0] as AppState | undefined
}

describe('settings edits never save an unloadable state', () => {
  it.each(['clear-hire', 'clear-payday', 'hours-25'])('%s is not persisted', async (label) => {
    const last = await clickAndGetLastSaved(label)
    if (last) expect(validateImportedState(last)).toBe(true)
  })

  it('a valid edit is still saved', async () => {
    const last = await clickAndGetLastSaved('vacation-12')
    expect(last?.profile.currentVacationHours).toBe(12)
  })
})

describe('Settings inputs', () => {
  function renderSettings(updateProfile = vi.fn()) {
    const noop = vi.fn()
    const ctx = {
      state: fixture(),
      updateProfile,
      setState: noop,
      importState: noop,
      updatePolicy: noop,
      addVacation: noop,
      removeVacation: noop,
      updateVacation: noop,
      addPastAbsence: noop,
      removePastAbsence: noop,
      adjustActualHours: noop,
      addBankHours: noop,
      removeBankHours: noop,
      toggleTheme: noop,
      setShowTour: noop,
      isDemo: false,
      resetToSetup: noop,
    } as unknown as AppContextType
    render(
      <AppContext.Provider value={ctx}>
        <SettingsModal onClose={() => {}} />
      </AppContext.Provider>,
    )
    return updateProfile
  }

  it('ignores a cleared date and a negative balance; a balance can be cleared and retyped', () => {
    const up = renderSettings()
    const dates = document.querySelectorAll('input[type="date"]')
    fireEvent.change(dates[0], { target: { value: '' } })
    fireEvent.change(dates[1], { target: { value: '' } })
    const nums = document.querySelectorAll<HTMLInputElement>('input[type="number"]')
    fireEvent.change(nums[0], { target: { value: '-5' } })
    fireEvent.change(nums[0], { target: { value: '' } })
    expect(up).not.toHaveBeenCalled()
    expect(nums[0].value).toBe('')
    fireEvent.change(nums[0], { target: { value: '12' } })
    expect(up).toHaveBeenLastCalledWith({ currentVacationHours: 12 })
    fireEvent.change(dates[1], { target: { value: '2026-10-09' } })
    expect(up).toHaveBeenLastCalledWith({ lastPaydayDate: '2026-10-09' })
  })
})
