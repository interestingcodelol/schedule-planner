import { addDays, format, parseISO } from 'date-fns'
import { applyBreakdownRefund, applyDebit, applyRefund } from '../../lib/balances'
import { defaultPolicy } from '../../lib/defaultPolicy'
import { planAddition } from '../../lib/plannedMerge'
import { preparePlannedEdit, unbookPlannedDates, unbookPlannedEntry } from '../../lib/plannedLedger'
import { migrateState } from '../../lib/migrate'
import type { AppState, BankHoursEntry, PlannedVacation } from '../../lib/types'
import { catchUpTo, dayOf, noteBalanceEdit, plus, poolsOf, withPools, drawnBy, zero } from '../ledger'

/** What App.tsx does for each action, as plain functions, so a test can play
 *  the planner on several devices without drawing it. */
export const r2 = (n: number) => Math.round(n * 100) / 100
export const day = (iso: string, n: number) => format(addDays(parseISO(iso), n), 'yyyy-MM-dd')

export function plan(over: Partial<AppState['profile']> = {}, policy: Partial<AppState['policy']> = {}): AppState {
  return migrateState({
    profile: {
      displayName: 'Robin', hireDate: '2022-03-14', currentVacationHours: 120, currentSickHours: 48, currentBankHours: 6,
      lastPaydayDate: '2026-05-01', lastSyncDate: '2026-05-04', timezone: 'America/New_York', ...over,
    },
    policy: { ...defaultPolicy, ...policy },
    plannedVacations: [], bankHoursLog: [], theme: 'dark', showTour: false, version: 2,
  })
}

let n = 0
export const id = (p = 'e') => `${p}-${++n}`

export const trip = (startDate: string, endDate: string, over: Partial<PlannedVacation> = {}): PlannedVacation =>
  ({ id: id('trip'), startDate, endDate, hourSource: 'vacation', locked: false, kind: 'planned', ...over })

export const act = {
  open: (s: AppState, iso: string) => (iso >= dayOf(s) ? catchUpTo(s, iso).state : s),
  add(s: AppState, v: PlannedVacation): AppState {
    const p = planAddition(s, v)
    if (p.kind === 'locked') return s
    if (p.kind === 'merge') return p.state
    const drawn = v.kind === 'logged_past' ? zero() : drawnBy(v, s.policy)
    return { ...withPools(s, plus(poolsOf(s), drawn, -1)), plannedVacations: [...s.plannedVacations, v] }
  },
  log(s: AppState, v: PlannedVacation): AppState {
    const base = unbookPlannedDates(s, v.startDate, v.endDate)
    const d = v.debitedFrom
      ? { drawn: v.debitedFrom, balances: plus(poolsOf(base), v.debitedFrom, -1) }
      : applyDebit(base, v.actualHoursUsed ?? v.hoursPerDay ?? s.policy.hoursPerWorkDay, v.hourSource || 'sick')
    return {
      ...withPools(base, d.balances),
      plannedVacations: [...base.plannedVacations, { ...v, kind: 'logged_past', debitedFrom: d.drawn }],
    }
  },
  remove(s: AppState, key: string): AppState {
    const e = s.plannedVacations.find((v) => v.id === key)
    if (!e) return s
    const rest = (x: AppState) => ({ ...x, plannedVacations: x.plannedVacations.filter((v) => v.id !== key) })
    if (e.kind === 'logged_past') {
      const back = e.debitedFrom ? applyBreakdownRefund(s, e.debitedFrom)
        : applyRefund(s, e.actualHoursUsed ?? e.hoursPerDay ?? s.policy.hoursPerWorkDay, e.hourSource)
      return rest(withPools(s, back))
    }
    return rest(unbookPlannedEntry(s, key))
  },
  edit(s: AppState, key: string, u: Partial<PlannedVacation>): AppState {
    const base = preparePlannedEdit(s, key, u)
    return { ...base, plannedVacations: base.plannedVacations.map((v) => (v.id === key ? { ...v, ...u } : v)) }
  },
  hours(s: AppState, key: string, hours: number): AppState {
    const e = s.plannedVacations.find((v) => v.id === key)
    if (!e) return s
    if (e.kind !== 'logged_past') return act.edit(s, key, { actualHoursUsed: hours })
    const back = withPools(s, e.debitedFrom ? applyBreakdownRefund(s, e.debitedFrom)
      : applyRefund(s, e.actualHoursUsed ?? e.hoursPerDay ?? s.policy.hoursPerWorkDay, e.hourSource))
    const d = applyDebit(back, hours, e.hourSource)
    return {
      ...withPools(s, d.balances),
      plannedVacations: s.plannedVacations.map((v) => v.id === key
        ? { ...v, actualHoursUsed: hours, debitedFrom: d.drawn, appliedDeductions: undefined } : v),
    }
  },
  bank(s: AppState, e: BankHoursEntry): AppState {
    const future = e.date > dayOf(s)
    const p = poolsOf(s)
    if (!future) p.bank += e.hours
    return { ...withPools(s, p), bankHoursLog: [...s.bankHoursLog, { ...e, appliedToBalance: !future }] }
  },
  unbank(s: AppState, key: string): AppState {
    const e = s.bankHoursLog.find((x) => x.id === key)
    if (!e) return s
    const p = poolsOf(s)
    if (e.appliedToBalance !== false) p.bank -= e.hours
    return { ...withPools(s, p), bankHoursLog: s.bankHoursLog.filter((x) => x.id !== key) }
  },
  type(s: AppState, over: Partial<{ vacation: number; sick: number; bank: number }>): AppState {
    return noteBalanceEdit(s, withPools(s, { ...poolsOf(s), ...over }))
  },
}

/** Repeatable chance. */
export function dice(seed: number) {
  let a = seed >>> 0
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return { next, int: (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1)), pick: <T,>(l: readonly T[]) => l[Math.floor(next() * l.length)] }
}

/** A number from the command line: SEEDS=5000 SEED=1 npx vitest run src/linking */
export function setting(name: string, usual: number): number {
  const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env
  return Number(env?.[name] ?? usual)
}
