import { format, parseISO } from 'date-fns'
import { catchUpState, type CatchUpEvent } from '../lib/catchUp'
import { bankPayoutDates, payoutsSettledThrough } from '../lib/projection'
import { getNowInZone } from '../lib/timeUtils'
import type { AppState, BankHoursEntry, PlannedVacation } from '../lib/types'

export type Pools = { vacation: number; sick: number; bank: number }
export const POOLS = ['vacation', 'sick', 'bank'] as const
export type Pool = (typeof POOLS)[number]

/** A balance the user typed over in Settings. Without this list a typed
 *  balance can't be told apart from paydays, so two devices could not add
 *  their changes up. Deltas are what the edit changed; `set` is what was typed. */
export type BalanceEdit = { id: string; date: string } & Pools & { set: Partial<Pools> }

/** The planner's state plus the one optional list linking adds to it. Older
 *  versions of the planner carry unknown fields along untouched. */
export type LinkedState = AppState & { balanceEdits?: BalanceEdit[] }

const EDIT_LIMIT = 100
export const r2 = (n: number): number => Math.round(n * 100) / 100
export const zero = (): Pools => ({ vacation: 0, sick: 0, bank: 0 })
export const plus = (a: Pools, b: Pools, sign = 1): Pools => ({
  vacation: a.vacation + sign * b.vacation,
  sick: a.sick + sign * b.sick,
  bank: a.bank + sign * b.bank,
})
const total = (list: Pools[]): Pools => list.reduce((sum, p) => plus(sum, p), zero())

const zoneOf = (s: AppState) => s.profile.timezone || 'America/New_York'

export function poolsOf(s: AppState): Pools {
  return {
    vacation: s.profile.currentVacationHours,
    sick: s.profile.currentSickHours,
    bank: s.profile.currentBankHours ?? 0,
  }
}

export function withPools<T extends AppState>(s: T, p: Pools): T {
  return {
    ...s,
    profile: {
      ...s.profile,
      currentVacationHours: r2(p.vacation),
      currentSickHours: r2(p.sick),
      currentBankHours: r2(p.bank),
    },
  }
}

/** Note a balance typed in Settings. Returns `next` unchanged when no pool changed. */
export function noteBalanceEdit(prev: AppState, next: AppState): AppState {
  const before = poolsOf(prev)
  const after = poolsOf(next)
  const changed = POOLS.filter((p) => r2(after[p] - before[p]) !== 0)
  if (changed.length === 0) return next
  const edit: BalanceEdit = {
    id: crypto.randomUUID(),
    date: getNowInZone(zoneOf(next)).isoDate,
    vacation: r2(after.vacation - before.vacation),
    sick: r2(after.sick - before.sick),
    bank: r2(after.bank - before.bank),
    set: Object.fromEntries(changed.map((p) => [p, after[p]])),
  }
  const edits = [...((next as LinkedState).balanceEdits ?? []), edit].slice(-EDIT_LIMIT)
  return { ...next, balanceEdits: edits } as LinkedState
}

const isEdit = (e: unknown): e is BalanceEdit => {
  const edit = e as BalanceEdit | null
  return !!edit && typeof edit === 'object' && typeof edit.id === 'string' && !!edit.set && typeof edit.set === 'object' &&
    POOLS.every((p) => Number.isFinite(edit[p]) && (edit.set[p] === undefined || Number.isFinite(edit.set[p])))
}
export const editsOf = (s: AppState): BalanceEdit[] => {
  const list = (s as LinkedState).balanceEdits
  return Array.isArray(list) ? list.filter(isEdit) : []
}
export const capEdits = (list: BalanceEdit[]) => list.slice(-EDIT_LIMIT)

/** The hours an entry has taken out of the stored balances so far. The same
 *  numbers the planner gives back when the entry is removed. */
export function drawnBy(v: PlannedVacation, policy: AppState['policy']): Pools {
  if (v.kind !== 'logged_past') return total((v.appliedDeductions ?? []).map((d) => d.drawn))
  if (v.debitedFrom) return v.debitedFrom
  const hours = v.actualHoursUsed ?? v.hoursPerDay ?? policy.hoursPerWorkDay
  const from: Pool = v.hourSource === 'sick' || v.hourSource === 'bank' ? v.hourSource : 'vacation'
  return { ...zero(), [from]: hours }
}

/** Banked hours still in the balance: entries whose day has come and that no
 *  yearly payout has paid out since. */
function bankedBy(e: BankHoursEntry, paidOut: (date: string) => boolean): number {
  return e.appliedToBalance !== false && !paidOut(e.date) ? e.hours : 0
}

function paidOutTest(s: AppState): (date: string) => boolean {
  const settled = payoutsSettledThrough(s.profile) ?? getNowInZone(zoneOf(s)).isoDate
  const years = s.bankHoursLog.map((e) => Number(e.date.slice(0, 4)))
  if (years.length === 0) return () => false
  const payouts = bankPayoutDates(
    s.policy,
    parseISO(s.profile.lastPaydayDate),
    Math.min(...years) - 1,
    Number(settled.slice(0, 4)) + 1,
  ).map((d) => format(d, 'yyyy-MM-dd'))
  return (date) => payouts.some((iso) => iso >= date && iso <= settled)
}

/** What moved the balances apart from paydays and payouts: hours taken,
 *  hours banked, and balances typed since `known`. */
export function movedBy(s: AppState, known: Set<string>): Pools {
  const paidOut = paidOutTest(s)
  let sum = zero()
  for (const v of s.plannedVacations) sum = plus(sum, drawnBy(v, s.policy), -1)
  for (const e of s.bankHoursLog) sum.bank += bankedBy(e, paidOut)
  for (const e of editsOf(s)) if (!known.has(e.id)) sum = plus(sum, e)
  return sum
}

/** The balance with everything the user did taken out again. Only paydays,
 *  grants and payouts change it, and those are the same on every device. */
export function earned(s: AppState, known: Set<string>): Pools {
  return plus(poolsOf(s), movedBy(s, known), -1)
}

export const dayOf = (s: AppState): string => s.profile.lastSyncDate ?? s.profile.lastPaydayDate

/** Run the planner's own catch-up as if it were `iso` in the plan's zone. */
export function catchUpTo(s: AppState, iso: string): { state: AppState; events: CatchUpEvent[] } {
  const tz = zoneOf(s)
  for (const hour of ['12', '06', '18', '00', '23']) {
    const now = new Date(`${iso}T${hour}:00:00Z`)
    if (getNowInZone(tz, now).isoDate === iso) {
      const { state, events } = catchUpState(s, now)
      return { state, events }
    }
  }
  return { state: s, events: [] }
}
