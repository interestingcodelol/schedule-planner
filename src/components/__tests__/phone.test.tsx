import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseISO } from 'date-fns'
import { AppContext, type AppContextType } from '../../context'
import { defaultPolicy } from '../../lib/defaultPolicy'
import { paydayLine } from '../../lib/dayMoney'
import type { AppState, PlannedVacation } from '../../lib/types'
import { CalendarDay } from '../CalendarDay'
import { CalendarView } from '../CalendarView'
import { DayPopover } from '../DayPopover'
import { VacationPlanner } from '../VacationPlanner'
import { UpcomingMenu } from '../UpcomingMenu'

const trip: PlannedVacation = {
  id: 't1',
  startDate: '2027-02-16',
  endDate: '2027-02-19',
  hourSource: 'vacation',
  note: 'Ski week',
  locked: false,
}
const state: AppState = {
  profile: {
    displayName: 'Sam',
    hireDate: '2022-03-14',
    currentVacationHours: 88,
    currentSickHours: 24,
    currentBankHours: 0,
    lastPaydayDate: '2027-01-01',
    lastSyncDate: '2027-01-05',
    payoutsSettledThrough: '2027-01-04',
    timezone: 'UTC',
  },
  policy: { ...defaultPolicy },
  plannedVacations: [trip],
  bankHoursLog: [],
  theme: 'dark',
  showTour: false,
  version: 2,
}
const ctx = () =>
  ({
    state,
    addVacation: vi.fn(),
    removeVacation: vi.fn(),
    updateVacation: vi.fn(),
  }) as unknown as AppContextType

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2027-01-05T12:00:00Z'))
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('max-width: 639px'),
    addEventListener: () => {},
    removeEventListener: () => {},
  }))
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const later = (ms: number) => act(() => new Promise((r) => setTimeout(r, ms)))
const finger = (y: number) => ({ touches: [{ clientX: 100, clientY: y }] })

describe('Upcoming on a phone', () => {
  const open = async () => {
    const value = ctx()
    render(
      <AppContext.Provider value={value}>
        <UpcomingMenu />
      </AppContext.Provider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'View all upcoming events' }))
    return { value, sheet: screen.getByRole('dialog', { name: 'Upcoming' }) }
  }

  it('keeps the acts of a trip behind Edit', async () => {
    const { value } = await open()
    expect(screen.queryByText('Delete')).toBeNull()
    fireEvent.click(
      screen.getByRole('button', { name: /Edit Ski week, Feb 16 to Feb 19, in 42 days/ }),
    )
    fireEvent.click(screen.getByText('Lock'))
    expect(value.updateVacation).toHaveBeenCalledWith('t1', { locked: true })
    fireEvent.click(screen.getByText('Delete'))
    expect(value.removeVacation).toHaveBeenCalledWith('t1')
  })

  it('follows the finger, returns after a short pull and closes after a long one', async () => {
    const { sheet } = await open()
    Object.defineProperty(sheet, 'offsetHeight', { value: 600 })
    fireEvent.touchStart(sheet, finger(100))
    fireEvent.touchMove(sheet, finger(110))
    await later(30)
    fireEvent.touchMove(sheet, finger(120))
    expect(sheet.style.transform).toBe('translateY(10px)')
    await later(60)
    fireEvent.touchMove(sheet, finger(121))
    fireEvent.touchEnd(sheet)
    // jsdom writes 0 as 0px since version 31, like browsers do.
    expect(sheet.style.transform).toMatch(/^translateY\(0(px)?\)$/)

    fireEvent.touchStart(sheet, finger(100))
    fireEvent.touchMove(sheet, finger(110))
    fireEvent.touchMove(sheet, finger(400))
    fireEvent.touchEnd(sheet)
    await later(260)
    expect(screen.queryByRole('dialog', { name: 'Upcoming' })).toBeNull()
  })

  it('closes on Back and leaves no extra step behind when closed by hand', async () => {
    await open()
    expect(window.history.state).toEqual({ over: true })
    act(() => {
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    await later(260)
    expect(screen.queryByRole('dialog', { name: 'Upcoming' })).toBeNull()

    const back = vi.spyOn(window.history, 'back').mockImplementation(() => {})
    fireEvent.click(screen.getByRole('button', { name: 'View all upcoming events' }))
    fireEvent.click(screen.getByText('Done'))
    await later(260)
    await later(20)
    expect(back).toHaveBeenCalledTimes(1)
    window.dispatchEvent(new PopStateEvent('popstate'))
  })
})

describe('a day on a phone', () => {
  it('lets the page scroll again once it is closed', async () => {
    const onClose = vi.fn()
    const { unmount } = render(
      <AppContext.Provider value={ctx()}>
        <DayPopover
          date={parseISO('2027-02-12')}
          hoursPerWorkDay={8}
          onSave={vi.fn()}
          onRemove={vi.fn()}
          onClose={onClose}
        />
      </AppContext.Provider>,
    )
    expect(document.body.style.overflow).toBe('hidden')
    expect(screen.getByText(/hrs over your limit are paid out/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    await later(260)
    expect(onClose).toHaveBeenCalledTimes(1)
    unmount()
    expect(document.body.style.overflow).toBe('')
    await later(20)
  })
})

describe('a sick day with too few sick hours', () => {
  it('says first that the rest is vacation, and logs exactly that', () => {
    const onSave = vi.fn()
    const few = { ...state, profile: { ...state.profile, currentSickHours: 3 } }
    render(
      <AppContext.Provider value={{ ...ctx(), state: few }}>
        <DayPopover
          date={parseISO('2027-01-04')}
          hoursPerWorkDay={8}
          onSave={onSave}
          onRemove={vi.fn()}
          onClose={vi.fn()}
        />
      </AppContext.Provider>,
    )
    expect(
      screen.getByText('It uses your last 3 sick hours and 5 vacation hours.'),
    ).toBeInTheDocument()
    fireEvent.click(screen.getByText('Log absence'))
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        hourSource: 'sick',
        asPastAbsence: true,
        debitedFrom: { sick: 3, vacation: 5, bank: 0 },
      }),
    )
  })
})

describe('the planner answer', () => {
  it('offers a way to keep the later trip, with a way back', () => {
    const value = ctx()
    const portugal = {
      ...trip,
      id: 'p',
      startDate: '2027-05-17',
      endDate: '2027-05-28',
      note: 'Portugal',
    }
    render(
      <AppContext.Provider
        value={{ ...value, state: { ...state, plannedVacations: [trip, portugal] } }}
      >
        <VacationPlanner />
      </AppContext.Provider>,
    )
    fireEvent.change(screen.getByLabelText('Start'), { target: { value: '2027-03-08' } })
    fireEvent.change(screen.getByLabelText('End'), { target: { value: '2027-03-12' } })
    expect(screen.getByText('Not quite')).toBeInTheDocument()
    expect(screen.getByText(/^Portugal would be [\d.]+ hours short\.$/)).toBeInTheDocument()
    fireEvent.click(screen.getByText(/^Take \d days? instead of 5$/))
    expect(screen.getByText('Yes, you can')).toBeInTheDocument()
    fireEvent.click(screen.getByText('Add to calendar'))
    // Nobody gets a yes that later turns into sick hours.
    expect(value.addVacation).toHaveBeenCalledWith(
      expect.objectContaining({ hourSource: 'vacation' }),
    )
  })
})

describe('money on a day', () => {
  it('says in one line what a payday brings', () => {
    expect(paydayLine(state, parseISO('2027-01-15'))).toBe('Payday, +3.08 hrs vacation.')
    expect(paydayLine(state, parseISO('2027-02-12'))).toMatch(
      /^Payday, \+3\.08 hrs vacation\. [\d.]+ hrs over your limit are paid out\.$/,
    )
    expect(paydayLine(state, parseISO('2027-02-11'))).toBeNull()
  })

  it('shows no paid-out picture on a payday that pays nothing out', () => {
    const poor = { ...state, profile: { ...state.profile, currentVacationHours: 10 } }
    render(
      <AppContext.Provider value={{ ...ctx(), state: poor }}>
        <CalendarDay
          date={parseISO('2027-02-12')}
          currentMonth={parseISO('2027-02-01')}
          onDayClick={() => {}}
        />
      </AppContext.Provider>,
    )
    expect(screen.getByText('💰')).toBeInTheDocument()
    expect(screen.queryByText('💵')).toBeNull()
  })
})

describe('the notes under a month', () => {
  const february = (profile: Partial<AppState['profile']>) => {
    const value = { ...ctx(), state: { ...state, profile: { ...state.profile, ...profile } } }
    render(
      <AppContext.Provider value={value}>
        <CalendarView aside={<p>At the end</p>} />
      </AppContext.Provider>,
    )
    fireEvent.click(screen.getByLabelText('Next month'))
  }

  it('name the hours paid out beside the holiday', () => {
    february({ currentVacationHours: 84 })
    expect(screen.getByText(/^Feb 12: [\d.]+ hours paid out,$/)).toBeTruthy()
    expect(screen.getByText("Feb 15: Presidents' Day")).toBeTruthy()
    expect(screen.getByText('At the end')).toBeTruthy()
  })
  it('say nothing of a payout when none is due', () => {
    february({ currentVacationHours: 20 })
    expect(screen.queryByText(/paid out/)).toBeNull()
  })
})

describe('a finger across the calendar', () => {
  const swipe = (days: Element, by: number) => {
    const at = (x: number) => ({ touches: [{ clientX: x, clientY: 300 }] })
    fireEvent.touchStart(days, at(200))
    fireEvent.touchMove(days, at(200 + by / 2))
    fireEvent.touchMove(days, at(200 + by))
    fireEvent.touchEnd(days, { touches: [] })
  }
  it('goes to the next month and back, and leaves the page alone otherwise', async () => {
    render(
      <AppContext.Provider value={ctx()}>
        <CalendarView />
      </AppContext.Provider>,
    )
    const days = document.querySelector('.month-days')!
    const month = () => screen.getByTitle('Click to jump to a month').textContent
    const first = month()
    swipe(days, -140)
    await later(150)
    expect(month()).not.toBe(first)
    swipe(days, 140)
    await later(150)
    expect(month()).toBe(first)
    // Too short: it springs back.
    swipe(days, -12)
    await later(150)
    expect(month()).toBe(first)
  })
})
