import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { format, subDays } from 'date-fns'
import { AppContext, type AppContextType } from '../../context'
import { defaultPolicy } from '../../lib/defaultPolicy'
import { backupFilename, CURRENT_VERSION } from '../../lib/storage'
import type { AppState } from '../../lib/types'
import { GuidedTour } from '../GuidedTour'
import { SetupWizard } from '../SetupWizard'

afterEach(cleanup)

describe('backup filename', () => {
  it('uses the local calendar date, not UTC', () => {
    // 23:30 local on Dec 31 is already Jan 1 in UTC for anyone west of UTC.
    expect(backupFilename(new Date(2026, 11, 31, 23, 30))).toBe('schedule-planner-backup-2026-12-31.json')
    expect(backupFilename(new Date(2027, 0, 1, 0, 15))).toBe('schedule-planner-backup-2027-01-01.json')
  })
})

describe('setup wizard', () => {
  function fillAndFinish(sick: string) {
    const onComplete = vi.fn()
    render(<SetupWizard onComplete={onComplete} />)
    fireEvent.click(screen.getByRole('button', { name: /Set up with my info/ }))
    // Every field is reachable by its visible label.
    fireEvent.change(screen.getByLabelText(/Hire date/), { target: { value: '2020-03-02' } })
    fireEvent.change(screen.getByLabelText(/Vacation/), { target: { value: '40' } })
    fireEvent.change(screen.getByLabelText(/Sick/), { target: { value: sick } })
    fireEvent.change(screen.getByLabelText(/Bank/), { target: { value: '0' } })
    fireEvent.change(screen.getByLabelText(/Last payday/), {
      target: { value: format(subDays(new Date(), 3), 'yyyy-MM-dd') },
    })
    expect(screen.getByLabelText(/Display name/)).toBeInTheDocument()
    return onComplete
  }

  it('saves the current schema version', () => {
    const onComplete = fillAndFinish('16')
    fireEvent.click(screen.getByRole('button', { name: /Continue/ }))
    fireEvent.click(screen.getByRole('button', { name: /Open Schedule Planner/ }))
    expect(onComplete).toHaveBeenCalledTimes(1)
    expect((onComplete.mock.calls[0][0] as AppState).version).toBe(CURRENT_VERSION)
    // A payout dated today still runs after today's typed balances.
    expect((onComplete.mock.calls[0][0] as AppState).profile.payoutsSettledThrough).toBe(
      format(subDays(new Date(), 1), 'yyyy-MM-dd'),
    )
  })

  it('notes a sick balance above the default cap without blocking it', () => {
    fillAndFinish(String(defaultPolicy.sickLeaveMaxBalance + 20))
    expect(screen.getByText(/Above the default/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Continue/ }))
    expect(screen.getByText(/You're all set/)).toBeInTheDocument()
  })
})

function TourHarness() {
  const [showTour, setShowTour] = useState(false)
  const ctx = {
    state: { showTour, policy: defaultPolicy } as unknown as AppState,
    setShowTour,
  } as unknown as AppContextType
  return (
    <AppContext.Provider value={ctx}>
      <button onClick={() => setShowTour(true)}>Take the tour</button>
      <GuidedTour />
    </AppContext.Provider>
  )
}

describe('guided tour keyboard support', () => {
  it('moves focus into the tour, closes on Escape and returns focus', () => {
    render(<TourHarness />)
    const opener = screen.getByRole('button', { name: 'Take the tour' })
    opener.focus()
    fireEvent.click(opener)
    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveFocus()
    fireEvent.click(screen.getByRole('button', { name: /Next/ }))
    expect(screen.getByRole('dialog')).toHaveFocus()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(opener).toHaveFocus()
  })
})
