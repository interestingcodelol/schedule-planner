import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppContext, type AppContextType } from '../../context'
import { UpcomingVacationRow } from '../UpcomingVacationRow'
import { defaultPolicy } from '../../lib/defaultPolicy'
import type { AppState, PlannedVacation } from '../../lib/types'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-09-29T12:00:00Z'))
})

const trip: PlannedVacation = {
  id: 't1',
  startDate: '2026-10-19',
  endDate: '2026-10-23',
  hourSource: 'any',
  locked: false,
}

function renderRow(vacation = trip) {
  const ctx = {
    state: {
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
      plannedVacations: [vacation],
      bankHoursLog: [],
      theme: 'dark',
      showTour: false,
      version: 2,
    } as AppState,
    addVacation: vi.fn(),
    removeVacation: vi.fn(),
    updateVacation: vi.fn(),
  } as unknown as AppContextType
  const onJump = vi.fn()
  render(
    <AppContext.Provider value={ctx}>
      <UpcomingVacationRow vacation={vacation} onJump={onJump} />
    </AppContext.Provider>,
  )
  return { ctx, onJump }
}

describe('Upcoming row', () => {
  // The row's Enter/Space handler used to catch keys pressed on its buttons and
  // cancel them, so keyboard users couldn't Delete, Lock or edit.
  it('leaves Enter and Space on its buttons alone', () => {
    const { onJump } = renderRow()
    for (const title of ['Delete', 'Lock', 'Edit dates']) {
      const button = screen.getByTitle(title)
      expect(fireEvent.keyDown(button, { key: 'Enter' })).toBe(true) // not cancelled
      expect(fireEvent.keyDown(button, { key: ' ' })).toBe(true)
    }
    expect(onJump).not.toHaveBeenCalled()
  })

  it('still jumps when the row itself is activated by keyboard', () => {
    const { onJump } = renderRow()
    fireEvent.keyDown(screen.getByTitle(/Jump to/), { key: 'Enter' })
    expect(onJump).toHaveBeenCalledTimes(1)
  })

  // Editing a plan into the past used to be accepted and was then silently
  // recorded against the balance.
  it('refuses to move a plan into the past', () => {
    const { ctx } = renderRow()
    fireEvent.click(screen.getByTitle('Edit dates'))
    const [start, end] = document.querySelectorAll<HTMLInputElement>('input[type="date"]')
    fireEvent.change(start, { target: { value: '2026-09-01' } })
    fireEvent.change(end, { target: { value: '2026-09-02' } })
    fireEvent.click(screen.getByText('Save dates'))
    expect(ctx.updateVacation).not.toHaveBeenCalled()
    expect(screen.getByText(/Choose today or a future date/)).toBeTruthy()
  })

  it('lets a trip already under way change its end date', () => {
    const { ctx } = renderRow({ ...trip, startDate: '2026-09-28', endDate: '2026-09-30' })
    fireEvent.click(screen.getByTitle('Edit dates'))
    const [, end] = document.querySelectorAll<HTMLInputElement>('input[type="date"]')
    fireEvent.change(end, { target: { value: '2026-10-02' } })
    fireEvent.click(screen.getByText('Save dates'))
    expect(ctx.updateVacation).toHaveBeenCalledWith('t1', {
      startDate: '2026-09-28',
      endDate: '2026-10-02',
    })
  })

  // Back early: an under-way trip could not end before today, so today's
  // recorded day could not be refunded without deleting the whole trip.
  it('lets a trip under way end early, but not gain days before today', () => {
    const { ctx } = renderRow({ ...trip, startDate: '2026-09-25', endDate: '2026-10-02' })
    fireEvent.click(screen.getByTitle('Edit dates'))
    const [start, end] = document.querySelectorAll<HTMLInputElement>('input[type="date"]')
    fireEvent.change(start, { target: { value: '2026-09-24' } })
    fireEvent.click(screen.getByText('Save dates'))
    expect(ctx.updateVacation).not.toHaveBeenCalled()
    expect(screen.getByText(/Choose today or a future date/)).toBeTruthy()
    fireEvent.change(start, { target: { value: '2026-09-28' } })
    fireEvent.change(end, { target: { value: '2026-09-28' } })
    fireEvent.click(screen.getByText('Save dates'))
    expect(ctx.updateVacation).toHaveBeenCalledWith('t1', { startDate: '2026-09-28', endDate: '2026-09-28' })
  })
})
