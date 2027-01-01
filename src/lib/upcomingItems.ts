import { useMemo } from 'react'
import { addDays, differenceInDays, format, isBefore, parseISO, startOfDay } from 'date-fns'
import { Banknote, Gift, TrendingUp } from 'lucide-react'
import type { ElementType } from 'react'
import { useAppState } from '../context'
import { daysAway } from './nextTimeOff'
import { firstPaydayOnOrAfter, getCarryoverOutlook } from './projection'
import { getNowInZone } from './timeUtils'
import { computeHolidayDates, getHolidayName } from './holidays'
import type { AppState, PlannedVacation } from './types'

export type InfoEvent = {
  key: string
  icon: ElementType
  label: string
  detail: string
  accent: string
  sortDate: Date
}

export function useUpcomingItems(): {
  sortedVacations: PlannedVacation[]
  infoEvents: InfoEvent[]
} {
  const { state } = useAppState()
  // Anchor "today" to the profile timezone so payday/relative-day math matches
  // projectBalance for a traveling user, instead of the browser's local clock.
  const today = startOfDay(
    parseISO(getNowInZone(state.profile.timezone || 'America/New_York').isoDate),
  )

  const sortedVacations = useMemo(
    () =>
      [...state.plannedVacations]
        .filter((v) => v.kind !== 'logged_past' && !isBefore(parseISO(v.endDate), today))
        .sort((a, b) => a.startDate.localeCompare(b.startDate)),
    [state.plannedVacations, today],
  )

  const infoEvents = useMemo(() => computeInfoEvents(state, today), [state, today])

  return { sortedVacations, infoEvents }
}

const whenText = (date: Date, today: Date) =>
  `${format(date, 'EEE, MMM d')}, ${daysAway(differenceInDays(date, today))}`

function computeInfoEvents(state: AppState, today: Date): InfoEvent[] {
  const items: InfoEvent[] = []

  // On or after today: getNextPayday is strictly after today, so on payday
  // (when catch-up has just recorded today as the last payday) the label
  // "Payday today" could never show.
  const nextPayday = firstPaydayOnOrAfter(
    parseISO(state.profile.lastPaydayDate),
    state.policy.payPeriodLengthDays,
    today,
  )
  const daysToPayday = differenceInDays(nextPayday, today)
  if (daysToPayday >= 0 && daysToPayday <= 30) {
    items.push({
      key: `payday-${format(nextPayday, 'yyyy-MM-dd')}`,
      icon: TrendingUp,
      label: 'Payday',
      detail: whenText(nextPayday, today),
      accent: 'text-emerald-500',
      sortDate: nextPayday,
    })
  }

  const lookAhead = addDays(today, 90)
  const { payoutDate, projectedPayout } = getCarryoverOutlook(state)
  if (payoutDate && projectedPayout > 0 && isBefore(payoutDate, lookAhead)) {
    items.push({
      key: 'payout',
      icon: Banknote,
      label: `${Math.round(projectedPayout * 100) / 100} hrs paid out`,
      detail: `${whenText(payoutDate, today)}, over your limit`,
      accent: 'text-emerald-500',
      sortDate: payoutDate,
    })
  }
  // Reuse the calendar's observed dates: includes last-weekday rules,
  // weekend shifts, start years, and New Year spillover without duplicates.
  for (const year of [today.getFullYear(), today.getFullYear() + 1]) {
    for (const holidayDate of computeHolidayDates(state.policy, year)) {
      if (isBefore(holidayDate, today) || !isBefore(holidayDate, lookAhead)) continue
      const name = getHolidayName(state.policy, holidayDate) ?? 'Holiday'
      items.push({
        key: `holiday-${format(holidayDate, 'yyyy-MM-dd')}`,
        icon: Gift,
        label: name,
        detail: whenText(holidayDate, today),
        accent: 'text-amber-500',
        sortDate: holidayDate,
      })
    }
  }

  return items.sort((a, b) => a.sortDate.getTime() - b.sortDate.getTime())
}
