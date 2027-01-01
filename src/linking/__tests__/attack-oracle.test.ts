import { expect, it } from 'vitest'
import type { AppState } from '../../lib/types'
import { mergePlans } from '../merge'
import { dayOf, poolsOf } from '../ledger'
import { act, day, dice, id, plan, setting, trip } from './kit'

// Separate things on two devices, in time order, across the year end with real
// payouts. Compare with one device doing it all. Only unannounced differences count.
const N = setting('SEEDS', 1500)
type Op = (s: AppState) => AppState
it('two devices over the year end: a difference from one device is always announced', () => {
  const bad: string[] = []
  let quiet = 0
  for (let seed = 1; seed <= N; seed++) {
    const d = dice(seed)
    let b = plan({ lastPaydayDate: '2026-11-27', lastSyncDate: '2026-12-07', currentVacationHours: 200, currentSickHours: 60, currentBankHours: 40 })
    for (let i = 0; i < 3; i++) b = act.log(b, trip(day('2026-11-02', i), day('2026-11-02', i), { hourSource: 'sick', hoursPerDay: 2 }))
    const own = b.plannedVacations.map((v) => v.id)
    const ops: { at: string; who: number; op: Op; say?: string }[] = []
    for (let i = 0; i < d.int(2, 6); i++) {
      const at = day('2026-12-07', d.int(0, 45))
      const roll = d.int(0, 5)
      const past = day('2026-11-05', i * 2)
      const h = d.int(1, 16) / 4
      const e = trip(past, past, { hourSource: d.pick(['vacation', 'sick', 'bank'] as const), hoursPerDay: h })
      const t = trip(day('2026-12-10', i * 9), day('2026-12-12', i * 9), { hourSource: d.pick(['vacation', 'sick'] as const), hoursPerDay: 1 })
      const bk = { id: id('b'), date: at, hours: h, note: `${i}` }
      const op: Op = roll === 0 ? (s) => act.log(s, e) : roll === 1 ? (s) => act.add(s, t) : roll === 2 ? (s) => act.bank(s, bk)
        : roll === 3 && own[i] ? (s) => act.remove(s, own[i]) : roll === 4 && own[i] ? (s) => act.hours(s, own[i], h) : (s) => act.log(s, e)
      ops.push({ at, who: d.int(0, 1), op, say: `${['log', 'add', 'bank', 'remove', 'hours', 'log'][roll]} ${h} ${roll === 0 || roll === 5 ? e.hourSource : roll === 1 ? t.hourSource + t.startDate : roll === 2 ? at : ''}` })
    }
    ops.sort((x, y) => (x.at < y.at ? -1 : 1))
    let one = b
    const two = [b, b]
    for (const o of ops) {
      one = o.op(act.open(one, o.at))
      two[o.who] = o.op(act.open(two[o.who], o.at))
    }
    const end = '2027-01-25'
    const r = mergePlans({ base: b, here: two[0], there: two[1], maxDay: '2099-01-01' })
    const [p, q] = [poolsOf(act.open(r.state, end)), poolsOf(act.open(one, end))]
    const off = (['vacation', 'sick', 'bank'] as const).filter((k) => Math.abs(p[k] - q[k]) > 0.11)
    if (off.length && !r.notices.length) bad.push(`seed ${seed} ${dayOf(two[0])}/${dayOf(two[1])} ${ops.map((o) => `${o.who}@${o.at} ${o.say}`)} want ${JSON.stringify(q)} got ${JSON.stringify(p)}`)
    if (!off.length) quiet++
  }
  expect(bad.slice(0, 9), `${bad.length} of ${N}, right ${quiet}`).toEqual([])
}, 30_000)
