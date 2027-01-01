import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useAppState } from '../../context'
import { defaultPolicy } from '../../lib/defaultPolicy'
import { useUpcomingItems } from '../../lib/upcomingItems'
import type { AppState } from '../../lib/types'
import { DayPopover } from '../DayPopover'
import { SettingsModal } from '../SettingsModal'
import { StatusCards } from '../StatusCards'

vi.mock('../../context', () => ({ useAppState: vi.fn() }))
vi.mock('../../lib/icalExport', async (orig) => ({
  ...(await orig<typeof import('../../lib/icalExport')>()),
  downloadIcal: vi.fn(() => 'planner.ics'),
}))

function state(
  over: Partial<AppState['profile']> = {},
  policy: Partial<AppState['policy']> = {},
): AppState {
  return {
    profile: {
      displayName: 'F',
      hireDate: '2020-01-15',
      currentVacationHours: 40,
      currentSickHours: 0,
      currentBankHours: 0,
      lastPaydayDate: '2026-12-04',
      lastSyncDate: '2026-12-09',
      timezone: 'UTC',
      ...over,
    },
    policy: { ...defaultPolicy, hoursPerWorkDay: 8, ...policy },
    plannedVacations: [],
    bankHoursLog: [],
    theme: 'dark',
    showTour: false,
    version: 2,
  }
}

function provide(s: AppState, extra: Record<string, unknown> = {}) {
  const ctx = { state: s, updateProfile: vi.fn(), updatePolicy: vi.fn(), ...extra }
  vi.mocked(useAppState).mockReturnValue(ctx as unknown as ReturnType<typeof useAppState>)
  return ctx
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-09T12:00:00Z'))
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('DayPopover', () => {
  // 07:00–20:00 used to save 12 hours for one day and show "-4h working".
  it('a partial day is never more than a work day', () => {
    provide(state())
    const onSave = vi.fn()
    render(
      <DayPopover
        date={new Date(2026, 11, 15)}
        hoursPerWorkDay={8}
        onSave={onSave}
        onRemove={() => {}}
        onClose={() => {}}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Part of the day' }))
    fireEvent.change(screen.getByLabelText('Off until'), { target: { value: '20:00' } })
    expect(screen.getByRole('dialog').textContent).not.toMatch(/-\d+h working/)
    fireEvent.click(screen.getByRole('button', { name: /Add to calendar/ }))
    expect(onSave.mock.calls[0][0].hoursPerDay).toBeLessThanOrEqual(8)
  })
})

describe('Settings calendar export', () => {
  // A .ics file can't be restored, so it must not count as a backup.
  it('does not update the last backup date', () => {
    const ctx = provide(state())
    render(<SettingsModal onClose={() => {}} />)
    fireEvent.click(screen.getByRole('tab', { name: /^Data/ }))
    fireEvent.click(screen.getByText('Download for your calendar'))
    expect(ctx.updateProfile).not.toHaveBeenCalledWith(
      expect.objectContaining({ lastExportDate: expect.anything() }),
    )
  })
})

describe('Year-end forecast card', () => {
  // With the bank pool hidden, the total included bank hours the breakdown
  // didn't show.
  it('shows bank hours that are part of the total even when the bank is hidden', () => {
    provide(
      state(
        { currentBankHours: 6 },
        {
          hideBankHours: true,
          carryoverCapStrategy: 'unlimited',
          // Pay the bank out mid-year so hours are still there at Dec 31.
          bankHoursPayoutStart: { month: 6, day: 30 },
          bankHoursPayoutEnd: { month: 6, day: 30 },
        },
      ),
    )
    render(<StatusCards />)
    expect(screen.getByText(/Bank 6/)).toBeInTheDocument()
  })
})

describe('Upcoming payday', () => {
  // On payday catch-up records today as the last payday, and the next-payday
  // search was strictly after today.
  it('says today on payday', () => {
    provide(state({ lastPaydayDate: '2026-12-09' }))
    function Items() {
      const { infoEvents } = useUpcomingItems()
      return (
        <>
          {infoEvents.map((e) => (
            <p key={e.key}>{`${e.label}: ${e.detail}`}</p>
          ))}
        </>
      )
    }
    render(<Items />)
    expect(screen.getByText('Payday: Wed, Dec 9, today')).toBeInTheDocument()
  })
})
