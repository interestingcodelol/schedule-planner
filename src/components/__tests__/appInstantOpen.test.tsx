import { StrictMode } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../../App'
import { useAppState } from '../../context'
import { defaultPolicy } from '../../lib/defaultPolicy'
import type { AppState } from '../../lib/types'
import type { InstantReconcile, InstantSnapshot } from '../../lib/storage'

const storage = vi.hoisted(() => ({
  instant: vi.fn(),
  reconcile: vi.fn(),
  keepCopy: vi.fn(),
  keepUnsaved: vi.fn(),
  load: vi.fn(),
  save: vi.fn(),
  subscribe: vi.fn(),
}))
vi.mock('../../lib/storage', async (importOriginal) => ({
  validateImportedState: (await importOriginal<typeof import('../../lib/storage')>()).validateImportedState,
  CURRENT_VERSION: 2,
  loadInstantSnapshot: storage.instant,
  reconcileInstantSnapshot: storage.reconcile,
  keepCopyForRecovery: storage.keepCopy,
  keepUnsavedForRecovery: storage.keepUnsaved,
  loadStateAsync: storage.load,
  saveState: storage.save,
  clearState: vi.fn(),
  subscribeToCrossTabUpdates: storage.subscribe,
  buildBackupJson: vi.fn(() => '{}'),
  backupFilename: vi.fn(() => 'backup.json'),
  describeRestoredBackup: vi.fn(() => ''),
}))
vi.mock('../Dashboard', () => ({
  Dashboard: () => {
    const { state, updateProfile, importState, resetToSetup } = useAppState()
    return (
      <div>
        Restored dashboard <span data-testid="name">{state.profile.displayName}</span>
        <button onClick={() => updateProfile({ displayName: 'Edited here' })}>edit</button>
        <button onClick={() => updateProfile({ hireDate: '' })}>clear hire date</button>
        <button onClick={() => importState(fixture(50, 'Imported backup'))}>import</button>
        <button onClick={() => resetToSetup()}>reset</button>
      </div>
    )
  },
}))
vi.mock('../UpdateBanner', () => ({ UpdateBanner: () => null }))
vi.mock('../SetupWizard', () => ({
  SetupWizard: ({ onComplete }: { onComplete: (state: AppState, demo: boolean) => void }) => (
    <div>
      New planner setup
      <button onClick={() => onComplete(fixture(0, 'Fresh setup'), false)}>finish setup</button>
    </div>
  ),
}))

const fixture = (savedAt: number, displayName: string): AppState => ({
  version: 2,
  savedAt,
  theme: 'dark',
  showTour: false,
  profile: {
    displayName,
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
const snapshot = (state: AppState): InstantSnapshot => ({ state, raw: JSON.stringify(state) })

let settle!: (outcome: InstantReconcile) => void
let fail!: (error: Error) => void
beforeEach(() => {
  for (const fn of Object.values(storage)) fn.mockReset()
  storage.subscribe.mockReturnValue(() => {})
  storage.keepCopy.mockResolvedValue(undefined)
  storage.keepUnsaved.mockResolvedValue(true)
  storage.reconcile.mockImplementation(
    () =>
      new Promise<InstantReconcile>((resolve, reject) => {
        settle = resolve
        fail = reject
      }),
  )
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-09-30T15:00:00Z'))
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const name = () => screen.getByTestId('name').textContent
const savedNames = () => storage.save.mock.calls.map(([s]) => (s as AppState).profile.displayName)

describe('instant open', () => {
  it('renders from the local copy at once, with no loading card and no save until IndexedDB is checked', async () => {
    storage.instant.mockReturnValue(snapshot(fixture(100, 'Local copy')))
    render(<App />)
    expect(screen.getByText(/Restored dashboard/)).toBeInTheDocument()
    expect(name()).toBe('Local copy')
    expect(screen.queryByText('Loading your saved planner')).not.toBeInTheDocument()
    expect(storage.load).not.toHaveBeenCalled()
    expect(storage.save).not.toHaveBeenCalled()
    await act(async () => settle({ kind: 'keep' }))
    expect(savedNames()).toEqual(['Local copy'])
  })

  it('rejects an unloadable settings edit while the two saved copies are being compared', async () => {
    storage.instant.mockReturnValue(snapshot(fixture(100, 'Local copy')))
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'clear hire date' }))
    expect(storage.save).not.toHaveBeenCalled()
    await act(async () => settle({ kind: 'newer', state: fixture(200, 'Newer IDB copy') }))
    expect(name()).toBe('Newer IDB copy')
    expect(storage.keepCopy).not.toHaveBeenCalled()
    expect(savedNames()).toEqual(['Newer IDB copy'])
    expect(storage.save.mock.calls[0][0].profile.hireDate).toBe('2023-01-01')
  })

  it('swaps to a strictly newer IndexedDB copy when nothing was changed meanwhile', async () => {
    storage.instant.mockReturnValue(snapshot(fixture(100, 'Local copy')))
    render(<App />)
    await act(async () => settle({ kind: 'newer', state: fixture(200, 'Newer IDB copy') }))
    expect(name()).toBe('Newer IDB copy')
    expect(storage.keepCopy).not.toHaveBeenCalled()
    expect(savedNames()).toEqual(['Newer IDB copy'])
  })

  it('keeps both when IndexedDB turns out newer after the user already edited', async () => {
    storage.instant.mockReturnValue(snapshot(fixture(100, 'Local copy')))
    render(<App />)
    act(() => fireEvent.click(screen.getByRole('button', { name: 'edit' })))
    expect(storage.save).not.toHaveBeenCalled()
    const newer = fixture(200, 'Newer IDB copy')
    await act(async () => settle({ kind: 'newer', state: newer }))
    expect(name()).toBe('Edited here')
    expect(storage.keepCopy).toHaveBeenCalledWith(newer)
    // The newer copy is kept before the edit is saved over it.
    expect(storage.keepCopy.mock.invocationCallOrder[0]).toBeLessThan(storage.save.mock.invocationCallOrder[0])
    expect(savedNames()).toEqual(['Edited here'])
  })

  it('stops saving if the newer copy cannot be kept, keeping the edit as a recovery copy', async () => {
    storage.instant.mockReturnValue(snapshot(fixture(100, 'Local copy')))
    storage.keepCopy.mockRejectedValue(new Error('Could not keep it'))
    render(<App />)
    act(() => fireEvent.click(screen.getByRole('button', { name: 'edit' })))
    await act(async () => settle({ kind: 'newer', state: fixture(200, 'Newer IDB copy') }))
    expect(screen.getByText('Your saved planner needs attention')).toBeInTheDocument()
    expect(storage.save).not.toHaveBeenCalled()
    expect(storage.keepUnsaved.mock.calls.map(([s]) => (s as AppState).profile.displayName)).toEqual(['Edited here'])
  })

  it('uses the blocking load when the local copy is not usable (e.g. corrupt local, good IndexedDB)', async () => {
    storage.instant.mockReturnValue(null)
    let complete!: (state: AppState) => void
    storage.load.mockImplementation(() => new Promise((resolve) => { complete = resolve }))
    render(<App />)
    expect(screen.getByText('Loading your saved planner')).toBeInTheDocument()
    expect(screen.queryByText(/Restored dashboard/)).not.toBeInTheDocument()
    expect(storage.reconcile).not.toHaveBeenCalled()
    await act(async () => complete(fixture(300, 'From IndexedDB')))
    expect(name()).toBe('From IndexedDB')
    expect(savedNames()).toEqual(['From IndexedDB'])
  })

  it('still blocks on the newer-version refusal, without saving', async () => {
    storage.instant.mockReturnValue(snapshot(fixture(100, 'Local copy')))
    render(<App />)
    await act(async () => fail(new Error('Saved data was created by a newer Schedule Planner version. Update the app before loading it.')))
    expect(screen.getByText('Your saved planner needs attention')).toBeInTheDocument()
    expect(screen.getByText(/newer Schedule Planner version/)).toBeInTheDocument()
    expect(storage.save).not.toHaveBeenCalled()
    expect(storage.keepUnsaved).not.toHaveBeenCalled()
    // Try again runs the full blocking load.
    storage.load.mockResolvedValue(fixture(100, 'Local copy'))
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Try again' })))
    expect(storage.load).toHaveBeenCalledTimes(1)
    expect(name()).toBe('Local copy')
  })

  it('keeps an edit made before a failed check as a recovery copy', async () => {
    storage.instant.mockReturnValue(snapshot(fixture(100, 'Local copy')))
    render(<App />)
    act(() => fireEvent.click(screen.getByRole('button', { name: 'edit' })))
    await act(async () => fail(new Error('The browser database could not be read.')))
    expect(storage.save).not.toHaveBeenCalled()
    expect(storage.keepUnsaved.mock.calls.map(([s]) => (s as AppState).profile.displayName)).toEqual(['Edited here'])
  })

  it('takes a cross-tab save made during the check, without echoing it back', async () => {
    storage.instant.mockReturnValue(snapshot(fixture(100, 'Local copy')))
    render(<App />)
    act(() => storage.subscribe.mock.calls[0][0](fixture(200, 'Other tab')))
    expect(name()).toBe('Other tab')
    await act(async () => settle({ kind: 'keep' }))
    expect(name()).toBe('Other tab')
    expect(storage.save).not.toHaveBeenCalled()
    expect(storage.keepUnsaved).not.toHaveBeenCalled()
  })

  it('a cross-tab save during the check does not count as an edit, so a newer copy can still swap in', async () => {
    storage.instant.mockReturnValue(snapshot(fixture(100, 'Local copy')))
    render(<App />)
    act(() => storage.subscribe.mock.calls[0][0](fixture(200, 'Other tab')))
    await act(async () => settle({ kind: 'newer', state: fixture(300, 'Newer IDB copy') }))
    expect(name()).toBe('Newer IDB copy')
    expect(storage.keepCopy).not.toHaveBeenCalled()
  })

  it('keeps an unsaved edit when a cross-tab save replaces it during the check', async () => {
    storage.instant.mockReturnValue(snapshot(fixture(100, 'Local copy')))
    render(<App />)
    act(() => fireEvent.click(screen.getByRole('button', { name: 'edit' })))
    await act(async () => { storage.subscribe.mock.calls[0][0](fixture(200, 'Other tab')) })
    expect(name()).toBe('Other tab')
    expect(storage.keepUnsaved.mock.calls.map(([s]) => (s as AppState).profile.displayName)).toEqual(['Edited here'])
    expect(screen.queryByRole('button', { name: 'Download unsaved changes' })).not.toBeInTheDocument()
  })

  it('re-runs the blocking load when the local copy vanished during the check', async () => {
    storage.instant.mockReturnValue(snapshot(fixture(100, 'Local copy')))
    storage.load.mockResolvedValue(null)
    render(<App />)
    await act(async () => settle({ kind: 'recheck' }))
    expect(storage.load).toHaveBeenCalledTimes(1)
    expect(screen.getByText('New planner setup')).toBeInTheDocument()
    expect(storage.save).not.toHaveBeenCalled()
  })

  it('a day-boundary catch-up tick during the check is not an edit, so a newer copy still swaps in', async () => {
    storage.instant.mockReturnValue(snapshot(fixture(100, 'Local copy')))
    render(<App />)
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    await act(async () => settle({ kind: 'newer', state: fixture(200, 'Newer IDB copy') }))
    expect(name()).toBe('Newer IDB copy')
    expect(storage.keepCopy).not.toHaveBeenCalled()
  })

  it('adopts a copy another tab saved during the check when nothing was changed here', async () => {
    storage.instant.mockReturnValue(snapshot(fixture(100, 'Local copy')))
    render(<App />)
    await act(async () => settle({ kind: 'local-changed', state: fixture(200, 'Other tab') }))
    expect(name()).toBe('Other tab')
    expect(storage.keepCopy).not.toHaveBeenCalled()
    expect(savedNames()).toEqual(['Other tab'])
  })

  it('keeps both when another tab saved during the check and the user edited here', async () => {
    storage.instant.mockReturnValue(snapshot(fixture(100, 'Local copy')))
    render(<App />)
    act(() => fireEvent.click(screen.getByRole('button', { name: 'edit' })))
    const other = fixture(200, 'Other tab')
    await act(async () => settle({ kind: 'local-changed', state: other }))
    expect(name()).toBe('Edited here')
    expect(storage.keepCopy).toHaveBeenCalledWith(other)
    expect(storage.keepCopy.mock.invocationCallOrder[0]).toBeLessThan(storage.save.mock.invocationCallOrder[0])
  })

  it('an import during the check is held until both stores are read, then kept over a newer copy only with that copy saved', async () => {
    storage.instant.mockReturnValue(snapshot(fixture(100, 'Local copy')))
    render(<App />)
    act(() => fireEvent.click(screen.getByRole('button', { name: 'import' })))
    expect(name()).toBe('Imported backup')
    expect(storage.save).not.toHaveBeenCalled()
    const newer = fixture(200, 'Newer IDB copy')
    await act(async () => settle({ kind: 'newer', state: newer }))
    expect(storage.keepCopy).toHaveBeenCalledWith(newer)
    expect(savedNames()).toEqual(['Imported backup'])
  })

  it('a stalled retry times out, keeps edits downloadable and ignores late answers after another retry', async () => {
    storage.instant.mockReturnValue(snapshot(fixture(100, 'Local copy')))
    storage.keepUnsaved.mockResolvedValue(false)
    let late!: (state: AppState) => void
    storage.load.mockImplementationOnce(() => new Promise<AppState>(resolve => { late = resolve }))
      .mockResolvedValueOnce(fixture(200, 'Recovered'))
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'edit' }))
    await act(async () => { vi.advanceTimersByTime(6000) })
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await act(async () => { vi.advanceTimersByTime(5999) })
    expect(screen.getByText('Loading your saved planner')).toBeInTheDocument()
    await act(async () => { vi.advanceTimersByTime(1) })
    expect(storage.save).not.toHaveBeenCalled()
    expect(screen.queryByText('New planner setup')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Download unsaved changes' })).toBeInTheDocument()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })) })
    expect(name()).toBe('Recovered')
    await act(async () => {
      late(fixture(900, 'Expired retry'))
      settle({ kind: 'newer', state: fixture(1000, 'Expired instant read') })
    })
    expect(name()).toBe('Recovered')
    expect(savedNames()).toEqual(['Recovered'])
    expect(screen.getByRole('button', { name: 'Download unsaved changes' })).toBeInTheDocument()
  })

  it('a database that never answers fails safely after a timeout, keeping edits', async () => {
    storage.instant.mockReturnValue(snapshot(fixture(100, 'Local copy')))
    render(<App />)
    act(() => fireEvent.click(screen.getByRole('button', { name: 'edit' })))
    await act(async () => { vi.advanceTimersByTime(6000) })
    expect(screen.getByText('Your saved planner needs attention')).toBeInTheDocument()
    expect(storage.save).not.toHaveBeenCalled()
    expect(storage.keepUnsaved.mock.calls.map(([s]) => (s as AppState).profile.displayName)).toEqual(['Edited here'])
  })

  it('keeps held edits when the page is hidden or closed during the check', async () => {
    storage.instant.mockReturnValue(snapshot(fixture(100, 'Local copy')))
    render(<App />)
    act(() => { window.dispatchEvent(new Event('pagehide')) })
    expect(storage.keepUnsaved).not.toHaveBeenCalled()
    act(() => fireEvent.click(screen.getByRole('button', { name: 'edit' })))
    act(() => { window.dispatchEvent(new Event('pagehide')) })
    act(() => { window.dispatchEvent(new Event('pagehide')) })
    expect(storage.keepUnsaved.mock.calls.map(([s]) => (s as AppState).profile.displayName)).toEqual(['Edited here'])
    await act(async () => settle({ kind: 'keep' }))
    act(() => { window.dispatchEvent(new Event('pagehide')) })
    expect(storage.keepUnsaved).toHaveBeenCalledTimes(1)
  })

  it('offers edits immediately if local recovery is full and the database never responds', async () => {
    storage.instant.mockReturnValue(snapshot(fixture(100, 'Local copy')))
    storage.keepUnsaved.mockReturnValue(new Promise<boolean>(() => {}))
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'edit' }))
    await act(async () => { vi.advanceTimersByTime(6000) })
    expect(screen.getByRole('button', { name: 'Download unsaved changes' })).toBeInTheDocument()
    await act(async () => { vi.advanceTimersByTime(6000) })
    expect(screen.getByRole('button', { name: 'Download unsaved changes' })).toBeInTheDocument()
    expect(storage.save).not.toHaveBeenCalled()
    storage.load.mockResolvedValue(fixture(100, 'Local copy'))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })) })
    expect(name()).toBe('Local copy')
    expect(screen.getByRole('button', { name: 'Download unsaved changes' })).toBeInTheDocument()
  })

  it('offers unsaved edits as a download when neither store will keep them', async () => {
    storage.instant.mockReturnValue(snapshot(fixture(100, 'Local copy')))
    storage.keepUnsaved.mockResolvedValue(false)
    render(<App />)
    act(() => fireEvent.click(screen.getByRole('button', { name: 'edit' })))
    await act(async () => fail(new Error('The browser database could not be read.')))
    expect(screen.getByRole('button', { name: 'Download unsaved changes' })).toBeInTheDocument()
  })

  it('decides a swap the same way under StrictMode double-invoked updaters', async () => {
    storage.instant.mockReturnValue(snapshot(fixture(100, 'Local copy')))
    render(<StrictMode><App /></StrictMode>)
    await act(async () => settle({ kind: 'newer', state: fixture(200, 'Newer IDB copy') }))
    expect(name()).toBe('Newer IDB copy')
    expect(storage.keepCopy).not.toHaveBeenCalled()
    act(() => storage.subscribe.mock.calls.at(-1)![0](fixture(300, 'Other tab')))
    expect(storage.keepUnsaved).not.toHaveBeenCalled()
  })

  it('a reset during the check ends the hold, so setup completed right after is saved', async () => {
    storage.instant.mockReturnValue(snapshot(fixture(100, 'Local copy')))
    render(<App />)
    act(() => fireEvent.click(screen.getByRole('button', { name: 'reset' })))
    expect(screen.getByText(/New planner setup/)).toBeInTheDocument()
    act(() => fireEvent.click(screen.getByRole('button', { name: 'finish setup' })))
    // Saved at once (setup's own save plus the save effect, as on main).
    expect(savedNames().length).toBeGreaterThan(0)
    expect(new Set(savedNames())).toEqual(new Set(['Fresh setup']))
    await act(async () => settle({ kind: 'recheck' }))
    expect(name()).toBe('Fresh setup')
    expect(storage.load).not.toHaveBeenCalled()
    expect(storage.keepUnsaved).not.toHaveBeenCalled()
  })
})
