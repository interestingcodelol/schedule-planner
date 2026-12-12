import { parseISO } from 'date-fns'
import { unbookPlannedEntry } from './plannedLedger'
import { countWorkDays } from './projection'
import type { AppState, PlannedVacation } from './types'

/**
 * What adding a planned entry does to the plan. One function decides it, so
 * the planner and chat previews show exactly what adding will save.
 *
 * - `none`: no overlap; the entry is added as it is.
 * - `locked`: it overlaps locked time off, which can't change; refuse.
 * - `merge`: it overlaps unlocked planned entries. They are replaced by one
 *   entry spanning all of them. `base` is the plan with those entries removed
 *   (any recorded days refunded first); `state` is `base` plus the merged entry.
 */
export type Addition =
  | { kind: 'none'; state: AppState }
  | { kind: 'locked'; locked: PlannedVacation }
  | {
      kind: 'merge'
      overlapping: PlannedVacation[]
      merged: PlannedVacation
      base: AppState
      state: AppState
    }

export function planAddition(state: AppState, incoming: PlannedVacation): Addition {
  const added = (s: AppState): AppState => ({
    ...s,
    plannedVacations: [...s.plannedVacations, incoming],
  })
  // Only PLANNED entries merge with each other: a logged_past entry already
  // changed balances, and merging across kinds corrupts them.
  if ((incoming.kind ?? 'planned') !== 'planned') return { kind: 'none', state: added(state) }
  const overlapping = state.plannedVacations.filter(
    (v) =>
      v.id !== incoming.id &&
      (v.kind ?? 'planned') === 'planned' &&
      v.startDate <= incoming.endDate &&
      v.endDate >= incoming.startDate,
  )
  if (overlapping.length === 0) return { kind: 'none', state: added(state) }

  // Locked time off is protected from edits; merging would move its dates and
  // change its hours and source.
  const locked = overlapping.find((v) => v.locked)
  if (locked) return { kind: 'locked', locked }

  const all = [...overlapping, incoming]
  const dates = all.flatMap((v) => [v.startDate, v.endDate]).sort()

  // Notes are kept (distinct, joined with " · ").
  const notes = Array.from(new Set(all.map((v) => v.note?.trim()).filter((n): n is string => !!n)))
  const mergedNote = notes.length > 0 ? notes.join(' · ') : undefined

  // One entry has one hours-per-day, so the merged range gets the largest:
  // every overlapped day is a day the user asked to have off, and taking the
  // smallest turned a full week added over a 2-hour appointment into a week of
  // 2-hour days. Unset means a full day, so it wins outright.
  const hoursPerDay = all.some((v) => v.hoursPerDay === undefined)
    ? undefined
    : Math.max(...all.map((v) => v.hoursPerDay as number))
  const hoursFrom = [incoming, ...overlapping].find((v) => v.hoursPerDay === hoursPerDay) ?? incoming

  // The incoming entry's hour source wins; a different source on an overlapped
  // entry is noted rather than silently dropped.
  const sources = Array.from(new Set(all.map((v) => v.hourSource)))
  const sourceNote = sources.length > 1 ? `sources merged: ${sources.join(', ')}` : undefined
  const note = sourceNote && mergedNote ? `${mergedNote} · ${sourceNote}` : (sourceNote ?? mergedNote)

  const first = overlapping[0]
  const merged: PlannedVacation = {
    ...first,
    ...incoming,
    startDate: dates[0],
    endDate: dates[dates.length - 1],
    kind: 'planned',
    appliedDeductions: undefined,
    debitedFrom: undefined,
    note,
    hoursPerDay,
    // Partial-day times belong to the entry whose hours won (incoming first);
    // a full-day merge has none.
    timeOffStart: hoursFrom.timeOffStart,
    timeOffEnd: hoursFrom.timeOffEnd,
    customEmoji: incoming.customEmoji ?? first.customEmoji,
  }

  // Undo elapsed, recorded days before replacing the overlapped plans, so the
  // merged plan's deduction is derived exactly once.
  const unbooked = overlapping.reduce((s, v) => unbookPlannedEntry(s, v.id), state)
  const base: AppState = {
    ...unbooked,
    plannedVacations: unbooked.plannedVacations.filter((v) => !overlapping.some((o) => o.id === v.id)),
  }
  return {
    kind: 'merge',
    overlapping,
    merged,
    base,
    state: { ...base, plannedVacations: [...base.plannedVacations, merged] },
  }
}

/** Hours a planned entry books over its whole range. */
export function plannedHours(v: PlannedVacation, policy: AppState['policy']): number {
  const days = countWorkDays(parseISO(v.startDate), parseISO(v.endDate), policy)
  return days * (v.hoursPerDay ?? policy.hoursPerWorkDay)
}

/**
 * How to preview adding `trip`: the plan to measure against, the entry that
 * would actually be saved, and how many of its hours are new. Without this a
 * preview counted days already covered by planned time off as needed again,
 * and measured the trip on top of the entries it would replace.
 */
export function previewAddition(
  state: AppState,
  trip: PlannedVacation,
):
  | { locked: PlannedVacation }
  | { locked?: undefined; base: AppState; trip: PlannedVacation; overlapping: PlannedVacation[]; newHours: number } {
  const plan = planAddition(state, trip)
  if (plan.kind === 'locked') return { locked: plan.locked }
  if (plan.kind === 'none') {
    return { base: state, trip, overlapping: [], newHours: plannedHours(trip, state.policy) }
  }
  const already = plan.overlapping.reduce((sum, v) => sum + plannedHours(v, state.policy), 0)
  return {
    base: plan.base,
    trip: plan.merged,
    overlapping: plan.overlapping,
    newHours: Math.max(0, plannedHours(plan.merged, state.policy) - already),
  }
}
