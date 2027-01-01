import { addDays, format, parseISO } from 'date-fns'
import { countWorkDays, getEffectiveCurrentBalances, projectBalance } from './projection'
import type { AppState, PlannedVacation, ProjectionResult } from './types'

const r2 = (n: number) => Math.round(n * 100) / 100
const iso = (d: Date) => format(d, 'yyyy-MM-dd')
const NEW = '__new__'

export type PlanCheck = {
  plan: PlannedVacation
  /** Hours this plan misses: not covered, or covered only by sick hours it didn't use before. */
  short: number
  /** The same before the new time off, so an old shortage is never blamed on it. */
  shortBefore: number
  /** How much of `short` is sick leave it would newly eat into. */
  fromSick: number
  /** Sick leave it takes in all, because its own hours run out. */
  sick: number
  /** Vacation hours left when the plan is over. */
  left: number
}

export type Verdict = {
  days: number
  hours: number
  /** Hours the new time off itself can't cover from the chosen pool. For 'any'
   *  that includes hours it would only cover with sick leave. */
  short: number
  /** How much of `short` sick leave would quietly fill. */
  fromSick: number
  /** What it takes from each kind of hours. */
  drawn: { vacation: number; sick: number; bank: number }
  /** Left in the chosen pool right after it. */
  left: number
  plans: PlanCheck[]
  /** First plan that is safe today and would no longer be. */
  broken: PlanCheck | null
  /** Safe plan with the fewest hours left after it. */
  tightest: PlanCheck | null
  /** Smallest ways to keep every plan: fewer days now, a shorter plan, or later. */
  fix: {
    /** Take the first `days` work days only, through `end`. */
    shorter: { days: number; end: string } | null
    /** End the plan that comes up short `days` work days earlier. */
    trim: { id: string; days: number; end: string } | null
    /** The same time off, moved to the first date that breaks nothing. */
    later: { start: string; end: string } | null
  }
}

export type Ask = {
  start: string
  end: string
  /** 'any' draws bank, then vacation. Sick leave never counts toward a yes. */
  source: 'vacation' | 'sick' | 'bank' | 'any'
  hoursPerDay?: number
}

const entry = (a: Ask): PlannedVacation => ({
  id: NEW, startDate: a.start, endDate: a.end, hourSource: a.source, hoursPerDay: a.hoursPerDay, locked: false, kind: 'planned',
})
const withPlan = (s: AppState, v: PlannedVacation): AppState => ({ ...s, plannedVacations: [...s.plannedVacations, v] })

type Miss = { short: number; vacation: number; sick: number; bank: number }
const NONE: Miss = { short: 0, vacation: 0, sick: 0, bank: 0 }

/** What each entry draws and misses, read from the engine's own dated events. */
function misses(p: ProjectionResult) {
  const out = new Map<string, Miss>()
  for (const e of p.events) {
    if (e.type !== 'vacation_deduction' || !e.vacationId || !e.drawn) continue
    const m = out.get(e.vacationId) ?? { ...NONE }
    m.short += (e.requestedHours ?? 0) - e.drawn.vacation - e.drawn.sick - e.drawn.bank
    m.vacation += e.drawn.vacation
    m.sick += e.drawn.sick
    m.bank += e.drawn.bank
    out.set(e.vacationId, m)
  }
  return out
}

const later = (s: AppState, today: string) =>
  s.plannedVacations
    .filter((v) => v.kind !== 'logged_past' && v.endDate >= today)
    .sort((a, b) => a.startDate.localeCompare(b.startDate))

function check(state: AppState, next: AppState, today: string, horizon: Date, source: Ask['source']) {
  const before = projectBalance(state, horizon)
  const after = projectBalance(next, horizon)
  const b = misses(before)
  const a = misses(after)
  const plans = later(state, today).map((plan): PlanCheck => {
    const was = b.get(plan.id) ?? NONE
    const now = a.get(plan.id) ?? NONE
    const extraSick = plan.hourSource === 'any' ? Math.max(0, now.sick - was.sick) : 0
    return {
      plan,
      short: r2(now.short + extraSick),
      shortBefore: r2(was.short),
      fromSick: r2(extraSick),
      sick: plan.hourSource === 'any' ? r2(now.sick) : 0,
      left: projectBalance(next, parseISO(plan.endDate)).vacationBalance,
    }
  })
  const mine = a.get(NEW) ?? NONE
  return { before, after, mine, own: r2(mine.short + (source === 'any' ? mine.sick : 0)), plans, broken: plans.find((p) => p.short > p.shortBefore + 0.004) ?? null }
}

/** Can I take this off, and is everything I already planned still safe? */
/** Every upcoming plan as things stand, with nothing new booked. */
export function checkPlans(state: AppState, today: string): PlanCheck[] {
  const last = state.plannedVacations.reduce((m, v) => (v.endDate > m ? v.endDate : m), today)
  return check(state, state, today, addDays(parseISO(last), 120), 'vacation').plans
}

const pools = (p: ProjectionResult) => ({ vacation: p.vacationBalance, sick: p.sickBalance, bank: p.bankBalance })

/** The state after logging hours for a day that has passed. */
function logged(state: AppState, hours: number, source: Ask['source']): AppState {
  const bank = source === 'bank' ? hours : source === 'any' ? Math.min(hours, Math.max(0, getEffectiveCurrentBalances(state).bank)) : 0
  const sick = source === 'sick' ? hours : 0
  const p = state.profile
  return {
    ...state,
    profile: {
      ...p,
      currentBankHours: p.currentBankHours - bank,
      currentSickHours: p.currentSickHours - sick,
      currentVacationHours: p.currentVacationHours - (hours - bank - sick),
    },
  }
}

export function dayVerdict(state: AppState, ask: Ask, today: string): Verdict {
  const start = parseISO(ask.start)
  const end = parseISO(ask.end)
  const days = countWorkDays(start, end, state.policy)
  const lastPlan = state.plannedVacations.reduce((m, v) => (v.endDate > m ? v.endDate : m), ask.end)
  const horizon = addDays(parseISO(lastPlan), 120)
  // A day that has passed is taken from today's hours, as logging it does. The
  // projection only looks ahead, so it would never see it.
  const past = ask.end < today
  const hours = r2(days * (ask.hoursPerDay ?? state.policy.hoursPerWorkDay))
  const next = past ? logged(state, hours, ask.source) : withPlan(state, entry(ask))
  const c = check(state, next, today, horizon, ask.source)
  const after = past ? getEffectiveCurrentBalances(next) : pools(projectBalance(next, end))
  const pool = ask.source === 'any' ? r2(after.vacation + after.bank) : after[ask.source]
  if (past) c.own = r2(Math.max(0, -pool))
  const had = getEffectiveCurrentBalances(state)
  const drawn = past
    ? { vacation: r2(had.vacation - after.vacation), sick: r2(had.sick - after.sick), bank: r2(had.bank - after.bank) }
    : { vacation: r2(c.mine.vacation), sick: r2(c.mine.sick), bank: r2(c.mine.bank) }
  const safe = c.plans.filter((p) => p.short === 0 && p.plan.hourSource !== 'sick')
  const fix: Verdict['fix'] = { shorter: null, trim: null, later: null }
  if (!past && (c.broken || c.own > 0)) {
    const plan = c.broken?.plan
    const fits = (s: AppState, a: Ask) => {
      const r = check(s, withPlan(s, entry(a)), today, horizon, a.source)
      return !r.broken && r.own === 0
    }
    // Most work days that still fit when the new time off ends earlier.
    let last = end
    for (let n = days - 1; n >= 1; n--) {
      do last = addDays(last, -1)
      while (countWorkDays(start, last, state.policy) > n)
      if (fits(state, { ...ask, end: iso(last) })) { fix.shorter = { days: n, end: iso(last) }; break }
    }
    // Fewest work days to take off the end of the plan that falls short.
    const total = plan ? countWorkDays(parseISO(plan.startDate), parseISO(plan.endDate), state.policy) : 0
    let cut = plan ? parseISO(plan.endDate) : end
    for (let n = 1; plan && n < total; n++) {
      do cut = addDays(cut, -1)
      while (countWorkDays(parseISO(plan.startDate), cut, state.policy) > total - n)
      const s = { ...state, plannedVacations: state.plannedVacations.map((v) => (v.id === plan.id ? { ...v, endDate: iso(cut) } : v)) }
      if (fits(s, ask)) { fix.trim = { id: plan.id, days: n, end: iso(cut) }; break }
    }
    // First later work day on which the same time off breaks nothing.
    const span = (end.getTime() - start.getTime()) / 864e5
    for (let d = 1; d <= 200; d++) {
      const s = addDays(start, d)
      const e = addDays(s, Math.round(span))
      if (countWorkDays(s, s, state.policy) === 0 || countWorkDays(s, e, state.policy) !== days) continue
      if (state.plannedVacations.some((v) => v.startDate <= iso(e) && v.endDate >= iso(s))) continue
      if (fits(state, { ...ask, start: iso(s), end: iso(e) })) { fix.later = { start: iso(s), end: iso(e) }; break }
    }
  }
  return {
    days,
    hours,
    short: c.own,
    fromSick: ask.source === 'any' && !past ? drawn.sick : 0,
    drawn,
    left: pool,
    plans: c.plans,
    broken: c.broken,
    tightest: safe.reduce<PlanCheck | null>((m, p) => (!m || p.left < m.left ? p : m), null),
    fix,
  }
}
