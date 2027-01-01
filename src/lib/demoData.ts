import { format, subYears, subDays, previousFriday, addDays, startOfWeek } from 'date-fns'
import type { AppState } from './types'
import { defaultPolicy } from './defaultPolicy'

/** Build a sample AppState used by the "Try the demo" path. */
export function generateDemoState(): AppState {
  const today = new Date()
  const hireDate = subYears(today, 3.5)
  const lastFriday = previousFriday(today)
  /** A weekday some weeks from now, so no trip starts on a Sunday. */
  const day = (weeks: number, weekday: number) => format(addDays(startOfWeek(today), weeks * 7 + weekday), 'yyyy-MM-dd')

  return {
    profile: {
      displayName: 'Demo User',
      hireDate: format(hireDate, 'yyyy-MM-dd'),
      currentVacationHours: 62.3,
      currentSickHours: 32,
      currentBankHours: 4.75,
      lastPaydayDate: format(lastFriday, 'yyyy-MM-dd'),
      lastSyncDate: format(today, 'yyyy-MM-dd'),
      payoutsSettledThrough: format(addDays(today, -1), 'yyyy-MM-dd'),
      timezone: (() => {
        try {
          return Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/New_York'
        } catch {
          return 'America/New_York'
        }
      })(),
    },
    policy: { ...defaultPolicy },
    plannedVacations: [
      { id: 'demo-1', startDate: day(6, 5), endDate: day(7, 1), hourSource: 'any', note: 'Long weekend', locked: false },
      { id: 'demo-2', startDate: day(17, 1), endDate: day(18, 3), hourSource: 'vacation', note: 'Portugal', locked: false },
      { id: 'demo-3', startDate: day(29, 4), endDate: day(29, 5), hourSource: 'any', note: 'Family visit', locked: true },
    ],
    bankHoursLog: [
      {
        id: 'demo-bank-0',
        date: format(subDays(today, 17), 'yyyy-MM-dd'),
        hours: 2.5,
        note: 'Helped with the move',
      },
      {
        id: 'demo-bank-1',
        date: format(subDays(today, 10), 'yyyy-MM-dd'),
        hours: 1.5,
        note: 'Stayed late for release',
      },
      {
        id: 'demo-bank-2',
        date: format(subDays(today, 3), 'yyyy-MM-dd'),
        hours: 0.75,
        note: 'Early morning meeting',
      },
    ],
    theme: 'dark',
    showTour: true,
    version: 1,
  }
}
