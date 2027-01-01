import { describe, expect, it } from 'vitest'
import type { AppState } from '../../lib/types'
import { hasOwnChanges, mergePlans, stable, useOther } from '../merge'
import { dayOf, poolsOf } from '../ledger'
import { act, day, dice, id, plan, setting, trip } from './kit'

const D = '2026-05-04' // a Monday
const MAX = '2027-12-31'
const merge = (base: AppState | null, here: AppState, there: AppState, maxDay = MAX) => mergePlans({ base, here, there, maxDay })
const kinds = (r: ReturnType<typeof merge>) => r.notices.map((x) => x.kind)

describe('two devices changed apart', () => {
  it('keeps both trips and both logged days, and takes the hours of both', () => {
    const b = plan()
    const here = act.add(act.log(b, trip('2026-04-29', '2026-04-29', { hourSource: 'sick' })), trip('2026-07-06', '2026-07-10'))
    const there = act.log(b, trip('2026-04-30', '2026-04-30', { hourSource: 'vacation', hoursPerDay: 4 }))
    const r = merge(b, here, there)
    expect(r.state.plannedVacations).toHaveLength(3)
    expect(poolsOf(r.state)).toEqual({ vacation: 116, sick: 40, bank: 6 })
    expect(r.push).toBe(true)
    expect(r.notices).toEqual([])
  })

  it('counts a day logged on both once', () => {
    const b = plan()
    const one = (s: AppState) => act.log(s, trip('2026-05-01', '2026-05-01', { hourSource: 'sick' }))
    const r = merge(b, one(b), one(b))
    expect(poolsOf(r.state).sick).toBe(40)
    expect(r.state.plannedVacations).toHaveLength(1)
    expect(kinds(r)).toEqual(['logged-twice'])
  })

  it('keeps a sick day that borrowed from vacation exactly as it was logged', () => {
    const b = plan({ currentSickHours: 3 })
    const split = { vacation: 5, sick: 3, bank: 0 }
    const one = (s: AppState) => act.log(s, trip('2026-05-01', '2026-05-01', { hourSource: 'sick', debitedFrom: split }))
    const there = act.log(b, trip('2026-04-30', '2026-04-30', { hourSource: 'vacation' }))
    const r = merge(b, one(b), there)
    expect(poolsOf(r.state)).toEqual({ vacation: 107, sick: 0, bank: 6 })
    expect(r.state.plannedVacations.find((v) => v.startDate === '2026-05-01')?.debitedFrom).toEqual(split)
    const twice = merge(b, one(b), one(b))
    expect(poolsOf(twice.state)).toEqual({ vacation: 115, sick: 0, bank: 6 })
    expect(kinds(twice)).toEqual(['logged-twice'])
  })

  it('keeps two different entries on the same day, and says so', () => {
    const b = plan()
    const here = act.log(b, trip('2026-05-01', '2026-05-01', { hourSource: 'sick', hoursPerDay: 4 }))
    const there = act.log(b, trip('2026-05-01', '2026-05-01', { hourSource: 'vacation', hoursPerDay: 4 }))
    const r = merge(b, here, there)
    expect(poolsOf(r.state)).toEqual({ vacation: 116, sick: 44, bank: 6 })
    expect(kinds(r)).toEqual(['same-day'])
  })

  it('combines a note from one with dates from the other', () => {
    const t = trip('2026-07-06', '2026-07-10', { note: 'Portugal' })
    const b = act.add(plan(), t)
    const r = merge(b, act.edit(b, t.id, { note: 'Portugal with Sam' }), act.edit(b, t.id, { endDate: '2026-07-13' }))
    expect(r.state.plannedVacations[0]).toMatchObject({ note: 'Portugal with Sam', endDate: '2026-07-13' })
    expect(r.notices).toEqual([])
  })

  it('keeps the dates saved first when both moved a trip, and can turn it around', () => {
    const t = trip('2026-07-06', '2026-07-10')
    const b = act.add(plan(), t)
    const r = merge(b, act.edit(b, t.id, { startDate: '2026-07-07' }), act.edit(b, t.id, { endDate: '2026-07-09' }))
    expect(r.state.plannedVacations[0]).toMatchObject({ startDate: '2026-07-06', endDate: '2026-07-09' })
    const note = r.notices[0]
    expect(note.kind).toBe('both-changed')
    if (note.kind !== 'both-changed') return
    expect(useOther(r.state, note).plannedVacations[0]).toMatchObject({ startDate: '2026-07-07', endDate: '2026-07-10' })
  })

  it('turns around a logged day with its hours', () => {
    const t = trip('2026-05-01', '2026-05-01', { hourSource: 'sick' })
    const b = act.log(plan(), t)
    const r = merge(b, act.hours(b, t.id, 2), act.hours(b, t.id, 4))
    expect(poolsOf(r.state).sick).toBe(44)
    const note = r.notices[0]
    if (note.kind !== 'both-changed') throw new Error(note.kind)
    expect(poolsOf(useOther(r.state, note)).sick).toBe(46)
  })

  it('a deletion goes through, but not over a change', () => {
    const a = trip('2026-07-06', '2026-07-10')
    const c = trip('2026-09-07', '2026-09-11')
    const b = act.add(act.add(plan(), a), c)
    const r = merge(b, act.remove(act.remove(b, a.id), c.id), act.edit(b, c.id, { endDate: '2026-09-14' }))
    expect(r.state.plannedVacations.map((v) => v.id)).toEqual([c.id])
    expect(kinds(r)).toEqual(['deleted-and-changed'])
  })

  it('gives the hours of a deleted logged day back once, also when both deleted it', () => {
    const a = trip('2026-05-01', '2026-05-01', { hourSource: 'sick' })
    const b = act.log(plan(), a)
    expect(poolsOf(b).sick).toBe(40)
    const gone = act.remove(b, a.id)
    expect(poolsOf(merge(b, gone, gone).state).sick).toBe(48)
    expect(poolsOf(merge(b, gone, act.type(b, { vacation: 100 })).state)).toEqual({ vacation: 100, sick: 48, bank: 6 })
  })

  it('joins two new trips that overlap, as adding the second would have', () => {
    const b = plan()
    const x = trip('2026-07-06', '2026-07-10', { note: 'Beach' })
    const y = trip('2026-07-09', '2026-07-15', { note: 'Camping' })
    const r = merge(b, act.add(b, y), act.add(b, x))
    expect(r.state.plannedVacations).toHaveLength(1)
    expect(r.state.plannedVacations[0]).toMatchObject({ startDate: '2026-07-06', endDate: '2026-07-15', note: 'Beach · Camping' })
    expect(kinds(r)).toEqual(['joined'])
  })

  it('never touches a locked trip; the other gives up the shared days', () => {
    const b = plan()
    const locked = trip('2026-07-08', '2026-07-09', { locked: true })
    const loose = trip('2026-07-06', '2026-07-14')
    for (const [h, t] of [[loose, locked], [locked, loose]]) {
      const r = merge(b, act.add(b, h), act.add(b, t))
      expect(r.state.plannedVacations.map((v) => `${v.startDate} ${v.endDate}`).sort())
        .toEqual(['2026-07-06 2026-07-07', '2026-07-08 2026-07-09', '2026-07-10 2026-07-14'])
      expect(kinds(r)).toEqual(['trimmed'])
      expect(new Set(r.state.plannedVacations.map((v) => v.id)).size).toBe(3)
    }
  })

  it('a balance typed on one and a day logged on the other both count', () => {
    const b = plan()
    const r = merge(b, act.type(b, { vacation: 128 }), act.log(b, trip('2026-05-01', '2026-05-01', { hourSource: 'vacation' })))
    expect(poolsOf(r.state).vacation).toBe(120)
    expect(r.notices).toEqual([])
  })

  it('the same correction typed on both counts once; different ones keep the first and say so', () => {
    const b = plan()
    expect(poolsOf(merge(b, act.type(b, { vacation: 128 }), act.type(b, { vacation: 128 })).state).vacation).toBe(128)
    const r = merge(b, act.type(b, { vacation: 130, sick: 50 }), act.type(b, { vacation: 128 }))
    expect(poolsOf(r.state)).toEqual({ vacation: 128, sick: 50, bank: 6 })
    expect(r.notices).toEqual([{ kind: 'typed', pool: 'vacation', kept: 128, other: 130 }])
  })

  it('merges settings field by field', () => {
    const b = plan()
    const here = { ...b, policy: { ...b.policy, hoursPerWorkDay: 7.5 }, profile: { ...b.profile, displayName: 'Robin B' } }
    const there = { ...b, policy: { ...b.policy, workDaysPerWeek: [1, 2, 3, 4], hoursPerWorkDay: 7 } }
    const r = merge(b, here, there)
    expect(r.state.policy.workDaysPerWeek).toEqual([1, 2, 3, 4])
    expect(r.state.policy.hoursPerWorkDay).toBe(7)
    expect(r.state.profile.displayName).toBe('Robin B')
    expect(r.notices).toEqual([{ kind: 'settings', fields: ['hoursPerWorkDay'] }])
  })

  it('bank hours: both kept, the same one once, a future one waits for its day', () => {
    const b = plan()
    const e = (over = {}) => ({ id: id('bank'), date: '2026-05-02', hours: 2, note: 'Release', ...over })
    const r = merge(b, act.bank(act.bank(b, e()), e({ date: '2026-05-20', hours: 3 })), act.bank(act.bank(b, e()), e({ hours: 1.5, note: 'Sunday' })))
    expect(poolsOf(r.state).bank).toBe(9.5)
    expect(r.state.bankHoursLog).toHaveLength(3)
    expect(poolsOf(act.open(r.state, '2026-05-21')).bank).toBe(12.5)
  })

  it('keeps fields a newer planner added', () => {
    const b = plan()
    const there = { ...b, newThing: { a: 1 }, profile: { ...b.profile, color: 'teal' } } as AppState
    const r = merge(b, act.add(b, trip('2026-07-06', '2026-07-10')), there)
    expect(r.state).toMatchObject({ newThing: { a: 1 }, profile: { color: 'teal' } })
  })
})

describe('days pass on one or both devices', () => {
  it('opening on a later day is no change to send', () => {
    const b = act.add(plan(), trip('2026-05-06', '2026-05-08'))
    const later = act.open(act.open(b, '2026-05-07'), '2026-06-20')
    expect(hasOwnChanges(b, later)).toBe(false)
    expect(merge(b, later, b).push).toBe(false)
    expect(poolsOf(merge(b, later, b).state)).toEqual(poolsOf(later))
  })

  it('paydays count once when one device was away for weeks', () => {
    const b = plan()
    const here = act.open(act.add(b, trip('2026-07-06', '2026-07-10')), '2026-06-20')
    const there = act.log(b, trip('2026-05-01', '2026-05-01', { hourSource: 'vacation' }))
    const alone = act.open(b, '2026-06-20')
    const r = merge(b, here, there)
    expect(poolsOf(r.state).vacation).toBeCloseTo(poolsOf(alone).vacation - 8, 1)
    expect(dayOf(r.state)).toBe('2026-06-20')
  })

  it('a sick day logged during a trip takes that day out of the trip, whichever device had it', () => {
    const t = trip('2026-05-04', '2026-05-08')
    const b = act.add(plan(), t)
    const sick = act.log(act.open(b, '2026-05-06'), trip('2026-05-05', '2026-05-05', { hourSource: 'sick' }))
    const over = act.edit(act.open(b, '2026-05-10'), t.id, { note: 'At home' })
    for (const [h, o] of [[sick, over], [over, sick]]) {
      const r = merge(b, h, o)
      const s = act.open(r.state, '2026-05-10')
      const accrued = poolsOf(act.open(plan(), '2026-05-10')).vacation
      expect(poolsOf(s)).toMatchObject({ vacation: accrued - 32, sick: 40 })
    }
  })

  it('the last hours used on both: the later one is short, nothing goes below zero', () => {
    const b = plan({ currentVacationHours: 8 }, { workDaysPerWeek: [1, 2, 3, 4, 5] })
    const here = act.open(act.add(b, trip('2026-05-05', '2026-05-05')), '2026-05-07')
    const there = act.open(act.add(b, trip('2026-05-06', '2026-05-06')), '2026-05-07')
    expect([poolsOf(here).vacation, poolsOf(there).vacation]).toEqual([0, 0])
    const r = merge(b, here, there)
    expect(poolsOf(r.state).vacation).toBe(0)
    expect(r.notices).toEqual([{ kind: 'short', pool: 'vacation', hours: 8 }])
  })

  it('around the yearly payout: hours taken before it make the payout smaller, on either device', () => {
    const b = plan({ lastPaydayDate: '2026-12-25', lastSyncDate: '2026-12-28', currentBankHours: 10 })
    const used = act.log(b, trip('2026-12-28', '2026-12-28', { hourSource: 'bank', hoursPerDay: 4 }))
    const opened = act.edit(act.open(act.add(b, trip('2027-03-01', '2027-03-02')), '2027-01-04'), 'none', {})
    const r = merge(b, used, opened)
    expect(poolsOf(r.state).bank).toBe(0)
    const both = merge(b, used, act.open(act.log(b, trip('2026-12-29', '2026-12-29', { hourSource: 'bank', hoursPerDay: 3 })), '2027-01-04'))
    expect(poolsOf(both.state).bank).toBe(0)
    expect(kinds(both)).toEqual(['payout'])
  })
})

describe('wrong clocks', () => {
  it('years of paydays from a device with a wrong date are not taken over, its trip is', () => {
    const b = plan()
    const lost = act.open(act.add(b, trip('2026-07-06', '2026-07-10')), '2030-01-01')
    const r = merge(b, lost, b, '2026-05-05')
    expect(dayOf(r.state)).toBe(D)
    expect(poolsOf(r.state)).toEqual(poolsOf(b))
    expect(r.state.plannedVacations).toHaveLength(1)
    expect(r.state.plannedVacations[0].kind).toBe('planned')
  })
  it('a device behind takes the later day', () => {
    const b = plan()
    const r = merge(b, act.add(b, trip('2026-07-06', '2026-07-10')), act.open(act.add(b, trip('2026-08-03', '2026-08-07')), '2026-06-01'))
    expect(dayOf(r.state)).toBe('2026-06-01')
    expect(r.state.plannedVacations).toHaveLength(2)
  })
})

describe('the last common plan is gone', () => {
  it('nothing is lost and nothing is counted twice', () => {
    const common = act.log(plan(), trip('2026-05-01', '2026-05-01', { hourSource: 'sick' }))
    const here = act.log(common, trip('2026-04-29', '2026-04-29', { hourSource: 'vacation' }))
    const there = act.add(common, trip('2026-07-06', '2026-07-10'))
    const r = merge(null, here, there)
    expect(r.state.plannedVacations).toHaveLength(3)
    expect(poolsOf(r.state)).toEqual({ vacation: 112, sick: 40, bank: 6 })
  })
})

// ---------------------------------------------------------------------------
const SEEDS = setting('SEEDS', 300)
const START = setting('SEED', 1)

describe('made-up plans', () => {
  it('two devices with separate changes end where one device doing everything would', () => {
    for (let seed = START; seed < START + SEEDS; seed++) {
      const d = dice(seed)
      let b = plan({ currentVacationHours: 900, currentSickHours: 400, currentBankHours: 300 },
        { carryoverCapStrategy: 'unlimited', sickLeaveMaxBalance: 5000 })
      const slots = Array.from({ length: 12 }, (_, i) => day('2026-05-05', i * 7))
      const mk = (i: number) => {
        const start = day(slots[i], d.int(0, 2))
        return trip(start, day(start, d.int(0, 3)), { hourSource: d.pick(['vacation', 'sick', 'bank'] as const), ...(d.next() < 0.4 ? { hoursPerDay: d.int(1, 31) / 4 } : {}) })
      }
      for (let i = 0; i < 4; i++) b = act.add(b, mk(i))
      for (let i = 0; i < 3; i++) b = act.log(b, trip(day('2026-04-06', i * 3), day('2026-04-06', i * 3), { hourSource: 'sick' }))
      const ids = b.plannedVacations.map((v) => v.id)
      // Each entry and each slot belongs to one device, so nothing clashes.
      type Op = (s: AppState) => AppState
      const opFor = (k: number): Op => {
        const own = ids[k]
        const roll = d.int(0, 6)
        const add = mk(4 + k)
        const past = trip(day('2026-03-02', k * 2), day('2026-03-02', k * 2), { hourSource: d.pick(['vacation', 'sick', 'any'] as const), hoursPerDay: d.int(1, 32) / 4 })
        const bank = { id: id('b'), date: day('2026-04-20', d.int(0, 40)), hours: d.int(1, 12) / 4, note: `n${k}` }
        const h = d.int(1, 20) / 4
        if (roll === 0) return (s) => act.add(s, add)
        if (roll === 1) return (s) => act.log(s, past)
        if (roll === 2) return (s) => act.remove(s, own)
        if (roll === 3) return (s) => act.edit(s, own, { note: 'x' + k })
        if (roll === 4) return (s) => act.hours(s, own, h)
        if (roll === 5) return (s) => act.bank(s, bank)
        return (s) => act.type(s, k % 2 ? { vacation: poolsOf(s).vacation + h } : { sick: poolsOf(s).sick + h })
      }
      const ops = ids.map((_, k) => ({ k, at: d.int(0, 40), op: opFor(k) })).sort((a, x) => a.at - x.at)
      let one = b, here = b, there = b
      for (const { k, at, op } of ops) {
        const iso = day(D, at)
        one = op(act.open(one, iso))
        if (k % 2) here = op(act.open(here, iso))
        else there = op(act.open(there, iso))
      }
      const end = day(D, d.int(40, 60))
      const r = merge(b, d.next() < 0.5 ? act.open(here, end) : here, d.next() < 0.5 ? act.open(there, end) : there)
      const got = act.open(r.state, end)
      one = act.open(one, end)
      const ctx = `seed ${seed}`
      expect(got.plannedVacations.map((v) => v.id).sort(), ctx).toEqual(one.plannedVacations.map((v) => v.id).sort())
      for (const p of ['vacation', 'sick', 'bank'] as const) expect(Math.abs(poolsOf(got)[p] - poolsOf(one)[p]), `${ctx} ${p}: ${poolsOf(got)[p]} for ${poolsOf(one)[p]} ${stable(r.notices)}`).toBeLessThan(0.06)
      // Sending the result and merging once more changes nothing.
      const again = merge(b, r.state, r.state)
      expect(again.push, ctx).toBe(false)
      expect(poolsOf(again.state), ctx).toEqual(poolsOf(r.state))
      const other = merge(b, there, r.state)
      expect(other.push, `${ctx} ${stable(other.notices)}`).toBe(false)
    }
  }, 60_000)
})
