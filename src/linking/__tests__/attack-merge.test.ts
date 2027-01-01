import { describe, expect, it } from 'vitest'
import type { AppState } from '../../lib/types'
import { hasOwnChanges, mergePlans, stable } from '../merge'
import { dayOf, poolsOf, withPools } from '../ledger'
import { act, day, dice, id, plan, setting, trip } from './kit'

const MAX = '2099-12-31'
const merge = (base: AppState | null, here: AppState, there: AppState, maxDay = MAX) => mergePlans({ base, here, there, maxDay })
const kinds = (r: ReturnType<typeof merge>) => r.notices.map((x) => x.kind)

// "x was sent, the answer never came": the server holds x, the device still has base b.
describe('A: a device meets its own send (lost answer, or closed right after a change)', () => {
  // Edits made after such a send are covered with whole devices, in
  // linking-worker/__tests__/attack-devices.test.ts (1a to 1e).
  it('A5 bank hours used before the year end, payout passes, own send comes back: no hours appear', () => {
    const b = plan({ lastPaydayDate: '2026-12-25', lastSyncDate: '2026-12-28', currentBankHours: 10 })
    const x = act.open(act.log(b, trip('2026-12-28', '2026-12-28', { hourSource: 'bank', hoursPerDay: 4 })), '2027-01-04')
    const r = merge(b, x, x)
    expect(poolsOf(r.state)).toEqual(poolsOf(x))
  })
  it('A6 a lower pay rate, a payday, own send comes back: the difference counts once', () => {
    const b = plan()
    const slow = { ...b, policy: { ...b.policy, accrualTiers: b.policy.accrualTiers.map((t) => ({ ...t, hoursPerPayPeriod: t.hoursPerPayPeriod / 2 })) } }
    const x = act.open(slow, '2026-06-20')
    expect(poolsOf(merge(b, x, x).state)).toEqual(poolsOf(x))
  })
  it('A7 an older backup put back (balances lower, not typed), own send comes back', () => {
    const b = plan()
    const x = withPools(b, { vacation: 80, sick: 48, bank: 6 })
    expect(poolsOf(merge(b, x, x).state).vacation).toBe(80)
  })
})

/** Random life on one device, across paydays and the year end. */
function live(s: AppState, d: ReturnType<typeof dice>, n: number, policyToo: boolean): AppState {
  for (let i = 0; i < n; i++) {
    const roll = d.int(0, policyToo ? 9 : 7)
    const now = dayOf(s)
    const ids = s.plannedVacations.map((v) => v.id)
    if (roll === 0) s = act.open(s, day(now, d.int(1, 25)))
    else if (roll === 1) s = act.add(s, trip(day(now, d.int(0, 60)), day(now, d.int(60, 63))))
    else if (roll === 2) { const p = day(now, -d.int(0, 20)); s = act.log(s, trip(p, p, { hourSource: d.pick(['vacation', 'sick', 'bank', 'any'] as const), hoursPerDay: d.int(1, 32) / 4 })) }
    else if (roll === 3 && ids.length) s = act.remove(s, d.pick(ids))
    else if (roll === 4 && ids.length) s = act.edit(s, d.pick(ids), { note: `n${d.int(0, 99)}` })
    else if (roll === 5) s = act.type(s, { [d.pick(['vacation', 'sick', 'bank'] as const)]: d.int(0, 200) })
    else if (roll === 6) s = act.bank(s, { id: id('b'), date: day(now, d.int(-10, 10)), hours: d.int(1, 12) / 4 })
    else if (roll === 7 && ids.length) s = act.hours(s, d.pick(ids), d.int(1, 30) / 4)
    else if (roll === 8) s = { ...s, policy: { ...s.policy, hoursPerWorkDay: d.pick([7, 7.5, 8]) } }
    else if (roll === 9) s = { ...s, policy: { ...s.policy, accrualTiers: s.policy.accrualTiers.map((t) => ({ ...t, hoursPerPayPeriod: d.int(8, 30) / 4 })) } }
  }
  // Book what is due today, as every open and every merge does.
  return act.open(s, dayOf(s))
}
const N = setting('SEEDS', 400)
describe('B: made-up lives', () => {
  for (const policyToo of [false, true]) {
    it(`B1 merge(b, x, x) is x (policy changes: ${policyToo})`, () => {
      const bad: string[] = []
      for (let seed = 1; seed <= N; seed++) {
        const d = dice(seed)
        const b = live(plan({ lastPaydayDate: '2026-11-13', lastSyncDate: '2026-11-20' }), d, 4, policyToo)
        const x = live(b, d, 8, policyToo)
        const r = merge(b, x, x)
        const [p, q] = [poolsOf(r.state), poolsOf(x)]
        const off = (['vacation', 'sick', 'bank'] as const).filter((k) => Math.abs(p[k] - q[k]) > 0.11)
        if (off.length || r.state.plannedVacations.length !== x.plannedVacations.length) bad.push(`seed ${seed} ${dayOf(b)}>${dayOf(x)} want ${JSON.stringify(q)} got ${JSON.stringify(p)} ${kinds(r)}`)
      }
      expect(bad.slice(0, 5), `${bad.length} of ${N}`).toEqual([])
    })
  }
  it('B2 a change on one side only: that side is the plan, and the other device ends there too', () => {
    const bad: string[] = []
    for (let seed = 1; seed <= N; seed++) {
      const d = dice(seed)
      const b = live(plan({ lastPaydayDate: '2026-11-13', lastSyncDate: '2026-11-20' }), d, 5, false)
      const x = live(b, d, 6, true)
      const later = act.open(b, dayOf(x))
      const up = merge(b, x, b).state
      const down = merge(b, later, x).state
      for (const [n, s] of [['up', up], ['down', down]] as const) {
        const [p, q] = [poolsOf(s), poolsOf(x)]
        if ((['vacation', 'sick', 'bank'] as const).some((k) => Math.abs(p[k] - q[k]) > 0.11) || s.plannedVacations.length !== x.plannedVacations.length)
          bad.push(`seed ${seed} ${n} ${dayOf(b)}>${dayOf(x)} want ${JSON.stringify(q)} got ${JSON.stringify(p)}`)
      }
      if (!hasOwnChanges(b, x) && x.plannedVacations.some((v) => !b.plannedVacations.some((o) => o.id === v.id && stable(o.note) === stable(v.note)))) bad.push(`seed ${seed} change not noticed`)
    }
    expect(bad.slice(0, 5), `${bad.length} of ${N}`).toEqual([])
  })
  it('B3 no merge throws or loses an entry nobody deleted', () => {
    const bad: string[] = []
    for (let seed = 1; seed <= N; seed++) {
      const d = dice(seed)
      const b = live(plan({ lastPaydayDate: '2026-11-13', lastSyncDate: '2026-11-20' }), d, 5, false)
      const [x, y] = [live(b, d, 6, true), live(b, d, 6, true)]
      try {
        const r = merge(d.next() < 0.2 ? null : b, x, y)
        for (const [mine] of [[x], [y]]) for (const v of mine.plannedVacations.filter((e) => !b.plannedVacations.some((o) => o.id === e.id))) {
          const covered = r.state.plannedVacations.some((o) => o.id === v.id || (o.startDate <= v.startDate && o.endDate >= v.endDate))
          if (!covered && !r.notices.some((n) => ['logged-twice', 'trimmed', 'joined'].includes(n.kind))) bad.push(`seed ${seed} lost ${v.id} ${v.kind} ${v.startDate} ${kinds(r)}`)
        }
      } catch (e) { bad.push(`seed ${seed} threw ${(e as Error).message}`) }
    }
    expect(bad.slice(0, 5), `${bad.length}`).toEqual([])
  })
})

describe('C: hostile data that passes the check', () => {
  const evil = (over: object) => ({ ...plan(), ...over }) as unknown as AppState
  it.each([
    ['null in the list of typed balances', { balanceEdits: [null] }],
    ['typed balance without its parts', { balanceEdits: [{ id: 'x' }] }],
    ['typed balance with words for numbers', { balanceEdits: [{ id: 'x', date: 'x', vacation: '1', sick: {}, bank: [], set: null }] }],
  ])('C1 %s does not throw', (_, over) => {
    const b = plan()
    const here = act.add(b, trip('2026-07-06', '2026-07-10'))
    const r = merge(b, here, evil(over))
    expect(Object.values(poolsOf(r.state)).every(Number.isFinite)).toBe(true)
  })
  it('C2 __proto__ and constructor keys pollute nothing', () => {
    const there = JSON.parse(JSON.stringify(plan()).replace('"theme"', '"__proto__":{"polluted":1},"constructor":{"prototype":{"polluted":1}},"theme"').replace('"displayName"', '"__proto__":{"polluted":1},"displayName"'))
    const r = merge(plan(), act.add(plan(), trip('2026-07-06', '2026-07-10')), there)
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
    expect(r.state.plannedVacations).toHaveLength(1)
  })
})
