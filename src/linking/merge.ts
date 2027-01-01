import { validateImportedState } from '../lib/storage'
import { planAddition } from '../lib/plannedMerge'
import { addDays, format, parseISO } from 'date-fns'
import type { CatchUpEvent } from '../lib/catchUp'
import type { AppState, AppliedTimeOffDeduction, BankHoursEntry, PlannedVacation } from '../lib/types'
import {
  POOLS, capEdits, catchUpTo, dayOf, drawnBy, earned, editsOf, movedBy, plus, poolsOf, r2, withPools, zero,
  type BalanceEdit, type LinkedState, type Pool, type Pools,
} from './ledger'

/** Things the merge decided that the user should be able to see (and, where
 *  `other` is given, turn around). `there` is the copy that was saved first. */
export type Notice =
  | { kind: 'both-changed'; kept: PlannedVacation; other: PlannedVacation }
  | { kind: 'deleted-and-changed'; kept: PlannedVacation }
  | { kind: 'logged-twice'; kept: PlannedVacation | BankHoursEntry }
  | { kind: 'same-day'; entries: [PlannedVacation, PlannedVacation] }
  | { kind: 'joined'; kept: PlannedVacation }
  | { kind: 'trimmed'; locked: PlannedVacation; other: PlannedVacation }
  | { kind: 'typed'; pool: Pool; kept: number; other: number }
  | { kind: 'settings'; fields: string[] }
  | { kind: 'payout'; pools: Pool[] }
  | { kind: 'short'; pool: Pool; hours: number }

export type MergeResult = {
  state: AppState
  /** The merged plan holds something the copy on the server does not. */
  push: boolean
  notices: Notice[]
}

export type MergeInput = {
  /** The last plan both sides had; null when this device lost it. */
  base: AppState | null
  /** This device's plan. */
  here: AppState
  /** The plan on the server: whatever is in it was saved first. */
  there: AppState
  /** The latest day a right clock can show. A plan caught up past it came
   *  from a device with a wrong date; its paydays are not taken over. */
  maxDay: string
}

const NOISE = 0.1
/** Belong to the screen a person is looking at, not to the plan. */
const DEVICE_ONLY = new Set(['showTour', 'theme', 'savedAt', 'version', 'catchUpHistory'])
const HANDLED = new Set([...DEVICE_ONLY, 'profile', 'policy', 'plannedVacations', 'bankHoursLog', 'balanceEdits'])
const DERIVED_PROFILE = new Set([
  'currentVacationHours', 'currentSickHours', 'currentBankHours', 'lastSyncDate', 'payoutsSettledThrough', 'lastExportDate',
])
const MONEY = ['startDate', 'endDate', 'hoursPerDay', 'timeOffStart', 'timeOffEnd', 'hourSource', 'actualHoursUsed', 'kind'] as const
const BOOKING = new Set(['appliedDeductions', 'debitedFrom'])

type Fields = Record<string, unknown>

export function stable(value: unknown): string {
  return JSON.stringify(sort(value)) ?? 'undefined'
}
function sort(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sort)
  if (!value || typeof value !== 'object') return value
  const from = value as Fields
  return Object.fromEntries(Object.keys(from).sort().filter((k) => from[k] !== undefined).map((k) => [k, sort(from[k])]))
}
const same = (a: unknown, b: unknown) => a === b || stable(a) === stable(b)

/** An entry whose hours were booked day by day when its days passed. */
const isBooked = (v: PlannedVacation) => (v.appliedDeductions?.length ?? 0) > 0
const isPlanned = (v: PlannedVacation) => v.kind !== 'logged_past'

/** What the user decided about an entry, without what the planner booked. */
function wishes(v: PlannedVacation): Fields {
  const out: Fields = {}
  for (const [key, value] of Object.entries(v)) if (!BOOKING.has(key)) out[key] = value
  out.kind = v.kind ?? 'planned'
  // A trip that ended gets its total from the days booked, not from the user.
  if (!isPlanned(v) && isBooked(v)) delete out.actualHoursUsed
  return out
}

/** Three-way pick per field. What was saved first wins a clash. */
function pick(base: Fields, here: Fields, there: Fields, skip: Set<string>): { out: Fields; clashes: string[]; mine: boolean } {
  const out: Fields = {}
  const clashes: string[] = []
  let mine = false
  for (const key of new Set([...Object.keys(there), ...Object.keys(here)])) {
    if (skip.has(key)) continue
    const hereChanged = !same(here[key], base[key])
    const thereChanged = !same(there[key], base[key])
    const value = hereChanged && !thereChanged ? here[key] : there[key]
    if (hereChanged && !same(here[key], there[key])) {
      if (thereChanged) clashes.push(key)
      else mine = true
    }
    if (value !== undefined) out[key] = value
  }
  return { out, clashes, mine }
}

const byId = <T extends { id: string }>(list: T[]) => new Map(list.map((e) => [e.id, e]))
const asFields = (v: unknown) => (v ?? {}) as Fields

/** Hours the yearly payouts and grants took away between two days. */
function lostToPayouts(events: CatchUpEvent[], annualGrant: number): Pools {
  const lost = zero()
  for (const e of events) {
    if (e.type === 'carryover_payout') lost.vacation -= e.delta
    else if (e.type === 'bank_payout' && e.label.startsWith('Bank hours paid out')) lost.bank -= e.delta
    else if (e.type === 'sick_carryover_forfeit') lost.sick -= e.delta
    else if (e.type === 'sick_grant') lost.sick += Math.max(0, annualGrant - e.delta)
  }
  return lost
}

/** Without the last common plan, only what both hold is known to be common.
 *  Everything else counts as added, so nothing is lost; a deletion made since
 *  can come back. */
function commonPart(here: AppState, there: AppState): AppState {
  const mine = byId(here.plannedVacations)
  const myBank = byId(here.bankHoursLog)
  const known = new Set(editsOf(here).map((e) => e.id))
  const base: LinkedState = {
    ...there,
    plannedVacations: there.plannedVacations.filter((v) => mine.has(v.id)),
    bankHoursLog: there.bankHoursLog.filter((e) => myBank.has(e.id)),
    balanceEdits: editsOf(there).filter((e) => known.has(e.id)),
  }
  const common = new Set(editsOf(base).map((e) => e.id))
  return withPools(base, plus(earned(there, common), movedBy(base, common)))
}

type EntryPlan = { entries: PlannedVacation[]; fromHere: Set<string>; fromThere: Set<string>; mine: boolean }

function mergeEntries(
  baseHere: AppState, baseThere: AppState, here: AppState, there: AppState, notices: Notice[],
): EntryPlan {
  const bh = byId(baseHere.plannedVacations)
  const bt = byId(baseThere.plannedVacations)
  const h = byId(here.plannedVacations)
  const t = byId(there.plannedVacations)
  const out: PlannedVacation[] = []
  const fromHere = new Set<string>()
  const fromThere = new Set<string>()
  let mine = false

  const add = (v: PlannedVacation, side: 'here' | 'there' | 'both') => {
    out.push(v)
    if (side !== 'there') fromHere.add(v.id)
    if (side !== 'here') fromThere.add(v.id)
  }

  for (const id of new Set([...t.keys(), ...h.keys()])) {
    const l = h.get(id)
    const r = t.get(id)
    const lb = bh.get(id)
    const rb = bt.get(id)
    const lChanged = !!l && (!lb || !same(wishes(l), wishes(lb)))
    const rChanged = !!r && (!rb || !same(wishes(r), wishes(rb)))

    if (l && r) {
      if (!lChanged && !rChanged) {
        // Same wishes; the booked days can still differ (a sick day logged
        // during a trip takes that day out of the trip).
        const lBooked = lb && !same(drawnBy(l, here.policy), drawnBy(lb, here.policy))
        const rBooked = rb && !same(drawnBy(r, there.policy), drawnBy(rb, there.policy))
        const useHere = !!lBooked && !rBooked
        out.push(useHere ? l : r)
        if (useHere) mine = true
      } else if (!rChanged) {
        add(l, 'here')
        mine = true
      } else if (!lChanged || same(wishes(l), wishes(r))) {
        add(r, lChanged ? 'both' : 'there')
      } else {
        const merged = mergeOne(lb ?? null, l, r)
        if (merged.clash) notices.push({ kind: 'both-changed', kept: merged.entry, other: merged.other })
        add(merged.entry, 'both')
        if (!same(wishes(merged.entry), wishes(r))) mine = true
      }
    } else if (l) {
      if (!rb && !lb) {
        add(l, 'here')
        mine = true
      } else if (lChanged) {
        add(l, 'here')
        mine = true
        notices.push({ kind: 'deleted-and-changed', kept: l })
      }
    } else if (r) {
      if (!lb && !rb) add(r, 'there')
      else if (rChanged) {
        add(r, 'there')
        notices.push({ kind: 'deleted-and-changed', kept: r })
      } else mine = true
    }
  }
  return { entries: out, fromHere, fromThere, mine }
}

function mergeOne(
  base: PlannedVacation | null, here: PlannedVacation, there: PlannedVacation,
): { entry: PlannedVacation; clash: boolean; other: PlannedVacation } {
  const b = base ? wishes(base) : {}
  const l = wishes(here)
  const r = wishes(there)
  const part = (f: Fields) => Object.fromEntries(MONEY.map((k) => [k, f[k]]))
  const lMoney = !same(part(l), part(b))
  const rMoney = !same(part(r), part(b))
  // Dates, hours and what was booked for them stay together: half of each
  // would be a trip nobody planned.
  const owner = lMoney && !rMoney ? here : there
  const soft = pick(b, l, r, new Set<string>([...MONEY, 'id']))
  const entry = { ...owner } as unknown as Fields
  for (const key of Object.keys(entry)) {
    if (key !== 'id' && !BOOKING.has(key) && !(MONEY as readonly string[]).includes(key)) delete entry[key]
  }
  Object.assign(entry, soft.out)
  const moneyClash = lMoney && rMoney && !same(part(l), part(r))
  return { entry: entry as unknown as PlannedVacation, clash: moneyClash || soft.clashes.length > 0, other: here }
}

const overlaps = (a: PlannedVacation, b: PlannedVacation) => a.startDate <= b.endDate && a.endDate >= b.startDate
const requested = (v: PlannedVacation) => v.actualHoursUsed ?? v.hoursPerDay ?? null

/** The same day logged on both devices while apart is one day, not two. */
function dropDoubles(plan: EntryPlan, known: Set<string>, notices: Notice[]): void {
  const isNew = (v: PlannedVacation) => !isPlanned(v) && !isBooked(v) && !known.has(v.id)
  const theirs = plan.entries.filter((v) => isNew(v) && plan.fromThere.has(v.id) && !plan.fromHere.has(v.id))
  const used = new Set<string>()
  plan.entries = plan.entries.filter((v) => {
    if (!isNew(v) || !plan.fromHere.has(v.id) || plan.fromThere.has(v.id)) return true
    const twin = theirs.find((o) => !used.has(o.id) && o.startDate === v.startDate && o.endDate === v.endDate &&
      o.hourSource === v.hourSource && requested(o) === requested(v))
    if (twin) {
      used.add(twin.id)
      notices.push({ kind: 'logged-twice', kept: twin })
      return false
    }
    const neighbor = theirs.find((o) => overlaps(o, v))
    if (neighbor) notices.push({ kind: 'same-day', entries: [neighbor, v] })
    return true
  })
}

function mergeBank(
  base: AppState, here: AppState, there: AppState, notices: Notice[],
): { log: BankHoursEntry[]; mine: boolean } {
  const b = byId(base.bankHoursLog)
  const h = byId(here.bankHoursLog)
  const t = byId(there.bankHoursLog)
  const core = (e: BankHoursEntry) => ({ date: e.date, hours: e.hours, note: e.note })
  const log: BankHoursEntry[] = []
  let mine = false
  for (const [id, r] of t) {
    const l = h.get(id)
    const was = b.get(id)
    if (!l && was && same(core(was), core(r))) { mine = true; continue }
    if (l && was && !same(core(l), core(was)) && same(core(r), core(was))) { log.push(l); mine = true; continue }
    // Its day may have come on one device only; then it is in that balance.
    log.push(r)
  }
  const used = new Set<string>()
  for (const [id, l] of h) {
    if (t.has(id)) continue
    const was = b.get(id)
    if (was && same(core(was), core(l))) continue
    const twin = was ? undefined : there.bankHoursLog.find((o) => !b.has(o.id) && !h.has(o.id) && !used.has(o.id) && same(core(o), core(l)))
    if (twin) {
      used.add(twin.id)
      notices.push({ kind: 'logged-twice', kept: twin })
      continue
    }
    log.push(l)
    mine = true
  }
  return { log, mine }
}

function mergeEdits(
  base: AppState, here: AppState, there: AppState, notices: Notice[],
): { edits: BalanceEdit[]; known: Set<string>; mine: boolean } {
  const known = new Set(editsOf(base).map((e) => e.id))
  const theirIds = new Set(editsOf(there).map((e) => e.id))
  const theirs = editsOf(there).filter((e) => !known.has(e.id))
  let mine = editsOf(here).filter((e) => !known.has(e.id) && !theirIds.has(e.id))
  for (const pool of POOLS) {
    const sum = (list: BalanceEdit[]) => r2(list.reduce((n, e) => n + e[pool], 0))
    const last = (list: BalanceEdit[]) => list.filter((e) => e.set[pool] !== undefined).at(-1)?.set[pool]
    if (sum(theirs) === 0 || sum(mine) === 0) continue
    // The same balance corrected on both: adding the two corrections up would
    // correct it twice.
    const kept = last(theirs)
    const other = last(mine)
    if (kept !== undefined && other !== undefined && r2(kept - other) !== 0) notices.push({ kind: 'typed', pool, kept, other })
    mine = mine.map((e) => {
      const set = { ...e.set }
      delete set[pool]
      return { ...e, [pool]: 0, set }
    })
  }
  mine = mine.filter((e) => POOLS.some((p) => e[p] !== 0))
  return { edits: [...editsOf(there), ...mine], known, mine: mine.length > 0 }
}

/** A day logged on one device takes that day out of a trip booked on the other. */
function clearLoggedDays(plan: EntryPlan): void {
  const logged = plan.entries.filter((v) => !isPlanned(v) && !isBooked(v))
  plan.entries = plan.entries.map((v) => {
    if (!isBooked(v)) return v
    const met = logged.filter((l) =>
      (plan.fromHere.has(l.id) && !plan.fromThere.has(l.id)) || (plan.fromThere.has(l.id) && !plan.fromHere.has(l.id)))
    const rows = v.appliedDeductions!.filter((row) => !met.some((l) => row.date >= l.startDate && row.date <= l.endDate))
    return rows.length === v.appliedDeductions!.length ? v : rebooked(v, rows)
  })
}

function rebooked(v: PlannedVacation, rows: AppliedTimeOffDeduction[]): PlannedVacation {
  const drawn = rows.reduce((sum, row) => plus(sum, row.drawn), zero())
  return {
    ...v,
    appliedDeductions: rows,
    debitedFrom: { vacation: r2(drawn.vacation), sick: r2(drawn.sick), bank: r2(drawn.bank) },
    ...(isPlanned(v) ? {} : { actualHoursUsed: r2(rows.reduce((n, row) => n + row.hours, 0)) }),
  }
}

/** Trips that meet for the first time become one, by the planner's own rule.
 *  A locked trip is never changed: the other gives up the days they share. */
function joinTrips(state: AppState, plan: EntryPlan, notices: Notice[]): AppState {
  let next = state
  const only = (a: Set<string>, b: Set<string>) => [...a].filter((id) => !b.has(id))
  const theirs = new Set(only(plan.fromThere, plan.fromHere))
  // `fromHere` also covers trips changed on both; those met their neighbours
  // for the first time as well.
  for (const id of plan.fromHere) {
    const mine = next.plannedVacations.find((v) => v.id === id)
    if (!mine || !isPlanned(mine)) continue
    const met = next.plannedVacations.filter((v) => v.id !== id && isPlanned(v) && overlaps(v, mine) &&
      (theirs.has(v.id) || plan.fromThere.has(id)))
    if (met.length === 0) continue
    const locked = mine.locked ? mine : met.find((v) => v.locked)
    if (locked) {
      const loose = locked === mine ? met : [mine]
      const walls = locked === mine ? [mine] : met.filter((v) => v.locked)
      for (const trip of loose) {
        next = replaceTrip(next, trip, walls.reduce<PlannedVacation[]>((parts, wall) => parts.flatMap((p) => cut(p, wall)), [trip]))
        notices.push({ kind: 'trimmed', locked, other: trip })
      }
      const rest = next.plannedVacations.find((v) => v.id === id)
      if (!rest || locked === mine) continue
      if (!next.plannedVacations.some((v) => v.id !== id && theirs.has(v.id) && isPlanned(v) && overlaps(v, rest))) continue
    }
    const current = next.plannedVacations.find((v) => v.id === id)!
    const without = removeTrip(next, current)
    const plan2 = planAddition(without, { ...current, appliedDeductions: undefined, debitedFrom: undefined })
    if (plan2.kind !== 'merge') continue
    next = plan2.state
    notices.push({ kind: 'joined', kept: plan2.merged })
  }
  return next
}

/** Every change below keeps the ledger whole: hours an entry had taken go back. */
function removeTrip(state: AppState, trip: PlannedVacation): AppState {
  const back = plus(poolsOf(state), drawnBy(trip, state.policy))
  return { ...withPools(state, back), plannedVacations: state.plannedVacations.filter((v) => v.id !== trip.id) }
}

function replaceTrip(state: AppState, trip: PlannedVacation, parts: PlannedVacation[]): AppState {
  const without = removeTrip(state, trip)
  const taken = parts.reduce((sum, p) => plus(sum, drawnBy(p, state.policy)), zero())
  return { ...withPools(without, plus(poolsOf(without), taken, -1)), plannedVacations: [...without.plannedVacations, ...parts] }
}

const shift = (iso: string, days: number) => format(addDays(parseISO(iso), days), 'yyyy-MM-dd')

function cut(trip: PlannedVacation, wall: PlannedVacation): PlannedVacation[] {
  if (!overlaps(trip, wall)) return [trip]
  const parts: PlannedVacation[] = []
  const piece = (startDate: string, endDate: string, id: string) => {
    if (startDate > endDate) return
    const rows = (trip.appliedDeductions ?? []).filter((r) => r.date >= startDate && r.date <= endDate)
    const part: PlannedVacation = { ...trip, id, startDate, endDate, actualHoursUsed: undefined }
    parts.push(rows.length ? rebooked(part, rows) : { ...part, appliedDeductions: undefined, debitedFrom: undefined })
  }
  piece(trip.startDate, shift(wall.startDate, -1), trip.id)
  piece(shift(wall.endDate, 1), trip.endDate, parts.length ? `${trip.id}-2` : trip.id)
  return parts
}

/** Two devices can each have used the last hours. Then the later booking of a
 *  trip comes up short, as it would have on one device; hours never go below
 *  what is there because of a merge. (Logged days may, as in the planner.) */
function settleShort(state: AppState, floor: Pools, mine: Set<string>, notices: Notice[]): AppState {
  const pools = poolsOf(state)
  let entries = state.plannedVacations
  for (const pool of POOLS) {
    let missing = r2(Math.min(0, floor[pool]) - pools[pool])
    if (missing <= 0) continue
    const start = missing
    const order = [...entries].filter(isBooked).sort((a, b) => Number(mine.has(b.id)) - Number(mine.has(a.id)))
    for (const v of order) {
      if (missing <= 0) break
      let changed = false
      const rows = [...v.appliedDeductions!].sort((a, b) => (a.date < b.date ? 1 : -1)).map((row) => {
        const back = r2(Math.min(missing, row.drawn[pool]))
        if (back <= 0) return row
        changed = true
        missing = r2(missing - back)
        pools[pool] += back
        const drawn = { ...row.drawn, [pool]: r2(row.drawn[pool] - back) }
        if (v.hourSource === 'any') {
          let need = back
          for (const other of ['bank', 'vacation', 'sick'] as const) {
            if (other === pool || need <= 0) continue
            const take = r2(Math.min(need, Math.max(0, pools[other])))
            drawn[other] = r2(drawn[other] + take)
            pools[other] -= take
            need = r2(need - take)
          }
        }
        return { ...row, drawn }
      }).reverse()
      if (changed) entries = entries.map((e) => (e.id === v.id ? rebooked(v, rows) : e))
    }
    if (start > missing) notices.push({ kind: 'short', pool, hours: r2(start - missing) })
  }
  return { ...withPools(state, pools), plannedVacations: entries }
}

/** Take back what a wrong date booked after `day`: those days are still ahead. */
function rewind(state: AppState, day: string): AppState {
  const known = new Set<string>()
  const before = earned(state, known)
  const next: AppState = {
    ...state,
    plannedVacations: state.plannedVacations.map((v) => {
      if (!isBooked(v)) return v
      const rows = v.appliedDeductions!.filter((row) => row.date <= day)
      const over = v.endDate < day
      if (over && rows.length === v.appliedDeductions!.length) return v
      return rebooked(over ? v : { ...v, kind: 'planned', ...(isPlanned(v) ? {} : { actualHoursUsed: undefined }) }, rows)
    }),
    bankHoursLog: state.bankHoursLog.map((e) => (e.date > day ? { ...e, appliedToBalance: false } : e)),
  }
  return withPools(next, plus(before, movedBy(next, known)))
}

function content(state: AppState): Fields {
  return Object.fromEntries(Object.entries(state).filter(([key]) => !DEVICE_ONLY.has(key)))
}

/** How many things differ between two plans: to tell which of two a third
 *  one came from. */
export function distance(a: AppState, b: AppState): number {
  const lists = (x: AppState, y: AppState) => {
    const other = new Map<string, string>()
    for (const v of y.plannedVacations) other.set(v.id, stable(wishes(v)))
    for (const e of y.bankHoursLog) other.set(e.id, stable([e.date, e.hours, e.note]))
    for (const e of editsOf(y)) other.set(e.id, '')
    return [...x.plannedVacations.map((v) => [v.id, stable(wishes(v))]), ...x.bankHoursLog.map((e) => [e.id, stable([e.date, e.hours, e.note])]), ...editsOf(x).map((e) => [e.id, ''])]
      .filter(([id, text]) => other.get(id) !== text).length
  }
  const fields = (x: Fields, y: Fields) => [...new Set([...Object.keys(x), ...Object.keys(y)])].filter((k) => !DERIVED_PROFILE.has(k) && !same(x[k], y[k])).length
  return lists(a, b) + lists(b, a) + fields(asFields(a.policy), asFields(b.policy)) + fields(asFields(a.profile), asFields(b.profile))
}

/** Bring two plans that grew apart back together. Pure: the caller keeps the
 *  result, sends it, or throws it away. */
export function mergePlans({ base, here, there, maxDay }: MergeInput): MergeResult {
  const notices: Notice[] = []
  if (dayOf(here) === dayOf(there) && same(content(here), content(there))) {
    return { state: { ...there, showTour: here.showTour, theme: here.theme }, push: false, notices }
  }
  const wrongDate = dayOf(here) > maxDay
  const day = wrongDate || dayOf(there) > dayOf(here) ? dayOf(there) : dayOf(here)

  const mine = wrongDate ? rewind(here, day) : catchUpTo(here, day).state
  const host = catchUpTo(there, day).state
  const common = base ?? commonPart(mine, host)
  const toHost = catchUpTo(common, day)
  const baseThere = base ? toHost.state : common
  const baseHere = base ? (wrongDate ? rewind(catchUpTo(common, dayOf(here)).state, day) : baseThere) : common

  const plan = mergeEntries(baseHere, baseThere, mine, host, notices)
  const knownEntries = new Set([...baseHere.plannedVacations, ...baseThere.plannedVacations].map((v) => v.id))
  dropDoubles(plan, knownEntries, notices)
  clearLoggedDays(plan)
  const bank = mergeBank(baseThere, mine, host, notices)
  const edits = mergeEdits(common, mine, host, notices)

  const profile = pick(asFields(baseHere.profile), asFields(mine.profile), asFields(host.profile), DERIVED_PROFILE)
  const policy = pick(asFields(common.policy), asFields(mine.policy), asFields(host.policy), new Set())
  const extra = pick(asFields(common), asFields(mine), asFields(host), HANDLED)
  const clashes = [...profile.clashes, ...policy.clashes]
  if (clashes.length) notices.push({ kind: 'settings', fields: clashes })

  // Hours neither taken, banked nor typed: paydays and payouts. The same on
  // both, except when a change moved a payout or a rate. A wrong date's
  // payouts never happened.
  const offHere = base && !wrongDate ? plus(earned(mine, edits.known), earned(baseHere, edits.known), -1) : zero()
  const offThere = base ? plus(earned(host, edits.known), earned(baseThere, edits.known), -1) : zero()
  const lost = lostToPayouts(toHost.events, common.policy.sickLeaveAnnualGrant ?? 0)
  const moved = zero()
  const doubtful: Pool[] = []
  for (const pool of POOLS) {
    if (Math.abs(offHere[pool]) < NOISE) continue
    moved[pool] = offHere[pool]
    if (Math.abs(offThere[pool]) < NOISE) continue
    doubtful.push(pool)
    if (offHere[pool] > 0 && offThere[pool] > 0) {
      moved[pool] = Math.max(0, Math.min(offHere[pool], lost[pool] - offThere[pool]))
    }
  }
  if (doubtful.length) notices.push({ kind: 'payout', pools: doubtful })

  const push = plan.mine || bank.mine || edits.mine || profile.mine || policy.mine || extra.mine ||
    POOLS.some((p) => moved[p] !== 0)
  const local = Object.fromEntries(['showTour', 'theme'].map((k) => [k, asFields(here)[k]]))
  const exported = [mine.profile.lastExportDate, host.profile.lastExportDate].filter((d): d is string => !!d).sort().at(-1)

  if (!push) {
    const state = { ...host, ...local, profile: { ...host.profile, ...(exported ? { lastExportDate: exported } : {}) } } as AppState
    return { state, push: false, notices }
  }

  const profileOut = { ...profile.out } as AppState['profile']
  profileOut.lastSyncDate = dayOf(host)
  if (host.profile.payoutsSettledThrough) profileOut.payoutsSettledThrough = host.profile.payoutsSettledThrough
  if (exported) profileOut.lastExportDate = exported

  const untouchedThere = !plan.fromThere.size && !profile.clashes.length && !policy.clashes.length &&
    base !== null && !wrongDate && unchanged(baseThere, host, edits.known, offThere)
  if (untouchedThere) {
    // Only this device changed something: its own numbers are the plan.
    return { state: { ...mine, ...local, profile: { ...mine.profile, ...(exported ? { lastExportDate: exported } : {}) } } as AppState, push: true, notices }
  }

  let state = {
    ...host, ...extra.out, ...local,
    profile: profileOut,
    policy: policy.out as unknown as AppState['policy'],
    plannedVacations: plan.entries,
    bankHoursLog: bank.log,
    ...(edits.edits.length ? { balanceEdits: capEdits(edits.edits) } : {}),
  } as LinkedState as AppState
  const full = { ...state, balanceEdits: edits.edits } as AppState
  const target = plus(plus(earned(host, edits.known), moved), movedBy(full, edits.known))
  state = withPools(state, target)
  const floor: Pools = {
    vacation: Math.min(poolsOf(mine).vacation, poolsOf(host).vacation),
    sick: Math.min(poolsOf(mine).sick, poolsOf(host).sick),
    bank: Math.min(poolsOf(mine).bank, poolsOf(host).bank),
  }
  state = settleShort(state, floor, plan.fromHere, notices)
  state = joinTrips(state, plan, notices)
  state = catchUpTo(state, dayOf(state)).state
  if (!validateImportedState(state)) throw new Error('merge-invalid')
  return { state, push: true, notices }
}

function unchanged(base: AppState, now: AppState, known: Set<string>, off: Pools): boolean {
  const b = byId(base.plannedVacations)
  return base.plannedVacations.length === now.plannedVacations.length &&
    now.plannedVacations.every((v) => b.has(v.id) && same(wishes(v), wishes(b.get(v.id)!)) && same(drawnBy(v, now.policy), drawnBy(b.get(v.id)!, base.policy))) &&
    same(base.bankHoursLog, now.bankHoursLog) &&
    editsOf(now).every((e) => known.has(e.id)) &&
    POOLS.every((p) => Math.abs(off[p]) < NOISE) &&
    same(base.policy, now.policy) &&
    pick(asFields(base.profile), asFields(now.profile), asFields(base.profile), DERIVED_PROFILE).mine === false &&
    pick(asFields(base), asFields(now), asFields(base), HANDLED).mine === false
}

/** Has the user changed anything since `base`? Paydays and booked days are
 *  worked out by every device itself, so they are no reason to send. */
export function hasOwnChanges(base: AppState, here: AppState): boolean {
  return mergePlans({ base, here, there: base, maxDay: '9999-12-31' }).push
}

/** Put the other version of an entry back, hours included. */
export function useOther(state: AppState, notice: Extract<Notice, { kind: 'both-changed' }>): AppState {
  const current = state.plannedVacations.find((v) => v.id === notice.kept.id)
  if (!current) return state
  const back = plus(poolsOf(state), drawnBy(current, state.policy))
  const next = withPools(state, plus(back, drawnBy(notice.other, state.policy), -1))
  return catchUpTo({
    ...next,
    plannedVacations: next.plannedVacations.map((v) => (v.id === current.id ? { ...notice.other } : v)),
  }, dayOf(state)).state
}
