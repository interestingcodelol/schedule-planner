import { expect, it } from 'vitest'
import { planKey, randomBytes, seal, unseal } from '../../src/linking/secret'
import { act, plan, trip } from '../../src/linking/__tests__/kit'
import { mergePlans } from '../../src/linking/merge'
import { poolsOf } from '../../src/linking/ledger'

it('H1 a plan small enough for the server can not open to hundreds of megabytes', async () => {
  const key = await planKey(randomBytes(32))
  const big = await seal(key, 'x', { f: 1, state: { note: 'a'.repeat(200_000_000) } })
  const n = await unseal(key, 'x', big).then((v) => (v as { state: { note: string } }).state.note.length, () => -1)
  expect(big.length <= 256 * 1024 && n > 50_000_000).toBe(false)
})
it('L1 the last common plan is gone and a typed balance was not sent yet: it is kept or announced', () => {
  const common = plan()
  const here = act.type(common, { vacation: 90 })
  const there = act.add(common, trip('2026-07-06', '2026-07-10'))
  const r = mergePlans({ base: null, here, there, maxDay: '2099-01-01' })
  expect(poolsOf(r.state).vacation === 90 || r.notices.length > 0).toBe(true)
})
