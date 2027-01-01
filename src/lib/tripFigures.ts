import { parseISO } from 'date-fns'
import { hrs, plural, standing } from './answer'
import { checkPlans } from './dayVerdict'
import { analyzeTripImpact, countWorkDays } from './projection'
import { editPlanned } from './plannedLedger'
import type { AppState, PlannedVacation } from './types'

/** Hours a plan asks for in all. */
export const planHours = (state: AppState, v: PlannedVacation) =>
  v.actualHoursUsed ?? countWorkDays(parseISO(v.startDate), parseISO(v.endDate), state.policy) * (v.hoursPerDay ?? state.policy.hoursPerWorkDay)

/** What one plan does to your hours, in words. `edited` may hold changes that aren't saved. */
export function tripFigures(saved: AppState, edited: PlannedVacation, today: string): { text: string; trouble: string | null } {
  const state = editPlanned(saved, edited.id, edited)
  const v = state.plannedVacations.find((x) => x.id === edited.id) ?? edited
  const rest = { ...state, plannedVacations: state.plannedVacations.filter((x) => x.id !== v.id) }
  const planned = planHours(state, v)
  const i = analyzeTripImpact(rest, v, parseISO(v.endDate))
  const taken = Math.min(planned, (v.appliedDeductions ?? []).reduce((n, r) => n + r.hours, 0))
  const earned = Math.max(0, i.balanceAfterTrip + planned - taken - i.tripItselfShortfall - i.balanceBeforeTrip)
  const text = taken > 0.004
    ? `${hrs(taken)} of its ${plural(planned, 'hour')} are taken. You have ${hrs(i.balanceBeforeTrip)} in all now, and ${hrs(i.balanceAfterTrip)} after it.`
    : `It takes ${plural(planned, 'hour')}. You have ${hrs(i.balanceBeforeTrip)} in all before it, and ${hrs(i.balanceAfterTrip)} after${earned >= 0.05 ? `, with ${hrs(earned)} earned along the way` : ''}.`
  const check = checkPlans({ ...rest, plannedVacations: [...rest.plannedVacations, v] }, today).find((c) => c.plan.id === v.id)
  const s = check && standing(check)
  return { text, trouble: !s || s.covered ? null : s.text.startsWith('Uses') ? `It uses ${s.text.slice(5)}, because the other hours run out.` : `It’s ${s.text}.` }
}
