import { differenceInCalendarDays, format, parseISO, subDays } from 'date-fns'
import { checkPlans, dayVerdict, type PlanCheck, type Verdict } from './dayVerdict'
import { getEffectiveCurrentBalances, projectBalance } from './projection'
import type { AppState, PlannedVacation } from './types'

/** What someone asks: a day (or days) off, or a sick day. */
export type Question = { start: string; end: string; kind: 'off' | 'sick'; hoursPerDay?: number; source?: PlannedVacation['hourSource'] }

export type PlanRow = { id: string; kind: PlannedVacation['hourSource']; name: string; dates: string; covered: boolean; text: string }
export type Fix =
  | { type: 'shorter'; label: string; end: string }
  | { type: 'trim'; label: string; id: string; end: string }
  | { type: 'later'; label: string; start: string; end: string }

export type Answer = {
  yes: boolean
  /** The whole answer, in one or two words. */
  word: 'Yes, you can' | 'Not quite'
  /** What it costs, or what is in the way. */
  sentence: string
  /** Hours needed, at the start and after: whichever of them the sentence leaves out. */
  facts: string | null
  /** The plans ahead, the ones in trouble always. */
  plans: PlanRow[]
  /** Plans left out of `plans`; all of them are covered. */
  morePlans: number
  fixes: Fix[]
  /** Which hours to draw when it is booked. Null when only a split works. */
  source: PlannedVacation['hourSource']
  /** Hours short of sick leave that vacation can cover, for a sick day. */
  split: { sick: number; vacation: number } | null
  verdict: Verdict
}

const MAX_ROWS = 3
/** Hours the way the pay slip has them, so a number reads the same everywhere. */
export const hrs = (n: number) => String(Math.round(n * 100) / 100)
export const plural = (n: number, word: string) => `${hrs(n)} ${word}${hrs(n) === '1' ? '' : 's'}`

export function dateRange(start: string, end: string): string {
  const s = parseISO(start)
  const e = parseISO(end)
  if (start === end) return format(s, 'MMM d')
  return s.getMonth() === e.getMonth() && s.getFullYear() === e.getFullYear()
    ? `${format(s, 'MMM d')} to ${format(e, 'd')}`
    : `${format(s, 'MMM d')} to ${format(e, 'MMM d')}`
}

/** A trip's own name, or its dates when it has none. */
export const planName = (p: PlannedVacation) => p.note?.trim() || dateRange(p.startDate, p.endDate)
/** What to call it on its own: its name, or what kind of day it is. */
export function bookedTitle(v: PlannedVacation): string {
  if (v.note?.trim()) return v.note.trim()
  const one = v.startDate === v.endDate
  if (v.hourSource === 'sick') return one ? 'Sick day' : 'Sick days'
  return one ? 'Day off' : 'Time off'
}
/** A shortage as shown: never rounded down to "0 hours short". */
const missing = (h: number) => plural(Math.max(0.1, h), 'hour')

const EPS = 0.004
/** How one plan stands: covered, short, or getting by on sick leave. */
export function standing(c: PlanCheck): { covered: boolean; text: string } {
  if (c.short - c.fromSick > EPS) return { covered: false, text: `${missing(c.short - c.fromSick)} short` }
  const sick = Math.max(c.sick, c.fromSick)
  if (sick > EPS) return { covered: false, text: `Uses ${missing(sick).replace('hour', 'sick hour')}` }
  return { covered: true, text: 'Covered' }
}

/** Every upcoming plan, the ones in trouble always, in the order they happen. */
function rows(checks: PlanCheck[]): { plans: PlanRow[]; morePlans: number } {
  const all = checks.map((c) => ({ c, ...standing(c) }))
  const trouble = all.filter((r) => !r.covered)
  const shown = [...trouble, ...all.filter((r) => r.covered)].slice(0, Math.max(MAX_ROWS, trouble.length))
  return {
    plans: shown
      .sort((a, b) => a.c.plan.startDate.localeCompare(b.c.plan.startDate))
      .map(({ c, covered, text }) => ({
        id: c.plan.id,
        kind: c.plan.hourSource,
        name: bookedTitle(c.plan),
        dates: dateRange(c.plan.startDate, c.plan.endDate),
        covered,
        text,
      })),
    morePlans: all.length - shown.length,
  }
}

/** What someone lies awake over: do the trips they already planned still hold? */
function staysCovered(checks: PlanCheck[], from: string): string | null {
  // A trip that is over before this starts can't be touched by it, and a
  // planned sick day (a doctor's visit) draws other hours.
  const later = checks.filter((c) => c.plan.endDate >= from && c.plan.hourSource !== 'sick')
  if (later.length === 0) return null
  const old = later.find((c) => c.short > EPS)
  if (old) return `${planName(old.plan)} was already ${missing(old.short)} short.`
  const sick = later.find((c) => c.sick > EPS)
  if (sick) return `${planName(sick.plan)} already needs ${missing(sick.sick).replace('hour', 'sick hour')}.`
  return `${later.length > 1 ? 'Your trips stay' : `${planName(later[0].plan)} stays`} covered.`
}

/** Every upcoming trip by name, as things stand. */
export const upcomingPlans = (state: AppState, today: string, except?: string) =>
  rows(checkPlans(state, today).filter((c) => c.plan.id !== except))

/** Can I take this off? One word, one sentence, and every later trip by name. */
export function answer(state: AppState, q: Question, today: string): Answer {
  const now = getEffectiveCurrentBalances(state)
  // Someone with banked hours uses those first, as they always have. Nobody
  // gets a yes that quietly eats sick leave.
  const off: PlannedVacation['hourSource'] = q.source && q.source !== 'sick' ? q.source : now.bank > 0 && !state.policy.hideBankHours ? 'any' : 'vacation'
  const source = q.kind === 'sick' ? 'sick' : off
  const ask = { start: q.start, end: q.end, hoursPerDay: q.hoursPerDay }
  const v = dayVerdict(state, { ...ask, source }, today)

  // A sick day that runs out of sick hours can borrow vacation for the rest.
  let split: Answer['split'] = null
  let checked = v
  if (q.kind === 'sick' && v.short > 0 && q.start === q.end && q.start <= today) {
    const rest = dayVerdict(state, { ...ask, source: 'vacation', hoursPerDay: v.short }, today)
    if (rest.short === 0 && !rest.broken) {
      split = { sick: Math.round((v.hours - v.short) * 100) / 100, vacation: v.short }
      checked = rest
    }
  }

  const at = q.start > today ? projectBalance(state, subDays(parseISO(q.start), 1)) : null
  const by = { vacation: at?.vacationBalance ?? now.vacation, sick: at?.sickBalance ?? now.sick, bank: at?.bankBalance ?? now.bank }
  const sum = (b: typeof by) => (source === 'any' ? b.vacation + b.bank : b[source])
  const pool = source === 'any' ? (by.bank > EPS ? 'vacation and bank' : 'vacation') : source
  const have = sum(by)
  const ahead = hrs(have) !== hrs(sum(now))
  const broken = v.broken

  const list = rows(checked.plans)
  const covered = staysCovered(checked.plans, q.start)
  const keep = covered ?? `You keep ${hrs(v.left)}.`
  // Two kinds of hours: say how many of each.
  const both = source === 'any' && v.drawn.bank > EPS && v.drawn.vacation > EPS
  let sentence: string
  if (split) {
    sentence =
      split.sick > 0
        ? `It uses your last ${plural(split.sick, 'sick hour')} and ${plural(split.vacation, 'vacation hour')}.`
        : `You have no sick hours left, so it uses ${plural(split.vacation, 'vacation hour')}.`
  } else if (v.short > 0) {
    // Bank and vacation can run out while sick leave would quietly fill in.
    const real = v.short - v.fromSick
    sentence = `It takes ${plural(v.hours, 'hour')}, and ${
      real > EPS ? `you'd be ${missing(v.short)} short` : `${hrs(v.fromSick) === '1' ? '1 of them' : `${hrs(v.fromSick)} of them`} would come from your sick hours`
    }.`
  } else if (broken) {
    const others = v.plans.filter((p) => p.short > p.shortBefore + 0.004).length - 1
    const real = broken.short - broken.fromSick
    const how =
      real <= EPS ? `would need ${missing(broken.fromSick).replace('hour', 'sick hour')}`
      : broken.shortBefore > EPS ? `is ${missing(broken.shortBefore)} short already, and this adds ${hrs(Math.max(0.1, broken.short - broken.shortBefore))}`
      : `would be ${missing(broken.short)} short`
    sentence = `${planName(broken.plan)} ${how}${others > 0 ? `, and ${others} more ${others === 1 ? 'trip' : 'trips'} too` : ''}.`
  } else if (v.hours > have + 0.05) {
    // The days off themselves cross a payday (or the new year's sick hours).
    sentence = `It costs ${plural(v.hours, 'hour')}. You'll have ${hrs(have)} by then and get ${hrs(v.left + v.hours - have)} more ${v.days === 1 ? 'that day' : 'on the way'}. ${keep}`
  } else {
    const parts = source === 'any' && v.drawn.bank > EPS ? ', all from the bank' : ''
    // A payday in between: say it, or the numbers don't add up.
    const got = v.left + v.hours - have
    const rest = got > 0.004 && !both && keep.startsWith('You keep') ? `With the ${hrs(got)} you earn ${v.days === 1 ? 'that day' : 'on the way'}, you keep ${hrs(v.left)}.` : keep
    sentence = both
      ? `It costs ${plural(v.hours, 'hour')}, ${hrs(v.drawn.bank)} from the bank first. ${keep}`
      : `It costs ${hrs(v.hours)} of ${ahead ? 'the' : 'your'} ${plural(have, `${pool} hour`)}${ahead ? " you'll have by then" : ''}${parts}. ${rest}`
  }

  const yes = split !== null || (v.short === 0 && !broken)
  const left = hrs(Math.max(0, checked.left))
  const before = ahead
    ? `You'd have ${plural(have, `${pool} hour`)} at the start`
    : `You have ${plural(have, `${pool} hour`)} now`
  const around = `${before} and ${ahead ? '' : 'would have '}${left} after.`
  let facts: string | null = null
  if (split) facts = `You'd have ${plural(checked.left, 'vacation hour')} left.`
  else if (!yes) facts = v.short > 0 ? around : `It needs ${plural(v.hours, 'hour')}. ${around}`
  else if (both && v.hours <= have + 0.05) facts = covered ? around : `${before}.`
  else if (covered) facts = `You'd have ${left} left after it.`
  const fixes: Fix[] = []
  if (!yes && q.kind === 'off') {
    const { shorter, trim, later } = v.fix
    if (shorter) {
      fixes.push({ type: 'shorter', label: `Take ${plural(shorter.days, 'day')} instead of ${v.days}`, end: shorter.end })
    }
    const plan = trim && state.plannedVacations.find((p) => p.id === trim.id)
    if (trim && plan && !plan.locked) {
      fixes.push({ type: 'trim', label: `Make ${planName(plan)} ${trim.days === 1 ? 'a day' : `${trim.days} days`} shorter`, id: trim.id, end: trim.end })
    }
    if (later && differenceInCalendarDays(parseISO(later.start), parseISO(q.start)) <= (broken ? 60 : 200)) {
      fixes.push({ type: 'later', label: `Wait until ${format(parseISO(later.start), 'EEE, MMM d')}`, start: later.start, end: later.end })
    }
  }

  return {
    yes,
    word: yes ? 'Yes, you can' : 'Not quite',
    sentence,
    facts,
    ...list,
    fixes: fixes.slice(0, 2),
    source,
    split,
    verdict: v,
  }
}

/** A date stays on one line: "February 12", never "February" and then "12". */
export const keepDates = (text: string) =>
  text.replace(/'/g, '’').replace(/\b((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*) (?=\d)/g, '$1\u00a0')
