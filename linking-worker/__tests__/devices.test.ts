import { randomBytes } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import type { AppState } from '../../src/lib/types'
import { LinkEngine, LinkProblem, type BaseRecord, type LinkRecord, type SavedCopy } from '../../src/linking/engine'
import type { Notice } from '../../src/linking/merge'
import { hasOwnChanges } from '../../src/linking/merge'
import { poolsOf } from '../../src/linking/ledger'
import { readCode } from '../../src/linking/secret'
import { act, day, dice, id, plan, setting, trip } from '../../src/linking/__tests__/kit'
import { getNowInZone } from '../../src/lib/timeUtils'
// @ts-expect-error a plain script without types
import { start, stopAll } from './server.mjs'

const TODAY = getNowInZone('America/New_York').isoDate
const fresh = (over = {}) => plan({ lastPaydayDate: day(TODAY, -4), lastSyncDate: TODAY, payoutsSettledThrough: day(TODAY, -1), ...over }, { carryoverCapStrategy: 'unlimited' })
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function until(ok: () => boolean, what: string, ms = 8000) {
  const end = Date.now() + ms
  while (!ok()) {
    if (Date.now() > end) throw new Error(`never: ${what}`)
    await wait(10)
  }
}

let devices: Device[] = []
afterEach(async () => {
  devices.forEach((d) => d.engine.stop())
  devices = []
  await stopAll()
})

/** A phone or computer: its own storage, its own signal, its own screen. */
class Device {
  state: AppState | null
  link: LinkRecord | null = null
  base: BaseRecord | null = null
  copies: SavedCopy[] = []
  notices: Notice[] = []
  online = true
  liveBlocked = false
  /** Do something to an answer on its way back. */
  tamper: ((r: Response, url: string, method: string) => Response | null | Promise<Response | null>) | null = null
  sends = 0
  calls = 0
  engine!: LinkEngine
  name: string
  origin: string
  constructor(origin: string, name: string, state: AppState | null) {
    this.origin = origin
    this.name = name
    this.state = state
    devices.push(this)
    this.boot()
  }
  boot() {
    const me = () => this
    const Live = class extends WebSocket {
      constructor(url: string, protocols: string[]) {
        super(me().online && !me().liveBlocked ? url : 'ws://127.0.0.1:9', protocols)
        me().sockets.add(this)
      }
    }
    this.engine = new LinkEngine({
      name: this.name,
      net: {
        origin: this.origin, WebSocket: Live as unknown as typeof WebSocket,
        fetch: (async (url: string, init: RequestInit) => {
          this.calls++
          if (!this.online) throw new TypeError('no signal')
          if (init.method === 'PUT' && !url.includes('/devices')) this.sends++
          const r = await fetch(url, init)
          const out = this.tamper ? await this.tamper(r, url, init.method!) : r
          if (!out) throw new TypeError('lost on the way')
          return out
        }) as typeof fetch,
      },
      store: {
        readLink: () => this.link,
        writeLink: (l) => { this.link = l && structuredClone(l) },
        readBase: async () => this.base && structuredClone(this.base),
        writeBase: async (b) => { this.base = b && structuredClone(b) },
        addCopy: async (c) => { this.copies.push(c) },
      },
      planner: {
        read: () => ({ state: this.state, saved: true }),
        replace: async (from, to) => {
          if (this.state !== from) return false
          this.state = to
          this.engine.changed()
          return true
        },
      },
      onNotices: (n) => this.notices.push(...n),
      pauses: { settle: 15, unsaved: 10, poll: 150, codePoll: 60, retry: [40, 80, 150], liveAgain: 60_000, hidden: 50 },
    })
  }
  view() { return this.engine.view }
  sockets = new Set<WebSocket>()
  signal(on: boolean) {
    this.online = on
    if (!on) {
      this.sockets.forEach((s) => s.close())
      this.sockets.clear()
    } else this.engine.wake()
  }
  /** Close the planner and open it again: only what was stored comes back. */
  async reopen() {
    this.engine.stop()
    this.sockets.forEach((s) => s.close())
    this.state = this.state && JSON.parse(JSON.stringify(this.state))
    this.boot()
    await this.engine.start()
  }
  do(fn: (s: AppState) => AppState) {
    this.state = fn(this.state!)
    this.engine.changed()
  }
}

const samePlan = (a: Device, b: Device) => !!a.state && !!b.state && !hasOwnChanges(a.state, b.state) && !hasOwnChanges(b.state, a.state)
const settled = (...list: Device[]) => until(() => list.every((d) => samePlan(list[0], d) && !!d.base && !hasOwnChanges(d.base.state, d.state!)), 'all the same')

async function server(swap = {}) {
  const s = start(swap)
  return { ...s, origin: (await s.mf.ready).origin as string }
}

async function pair(origin: string, a: Device, name = 'iPhone', state: AppState | null = null, typed = true) {
  await a.engine.start()
  const code = await a.engine.makeCode()
  const b = new Device(origin, name, state)
  await b.engine.start()
  await b.engine.join(readCode(typed ? code.typed : code.link)!)
  await b.engine.finishJoin('theirs')
  await until(() => a.view().linked, 'computer hears it')
  await a.engine.closeCode()
  return b
}
describe('phone and computer', () => {
  it.each([['typed', true], ['scanned', false]])('link by a %s code and stay the same, both ways, within a moment', async (_, typed) => {
    const { origin } = await server()
    const pc = new Device(origin, 'Windows computer', act.add(fresh(), trip(day(TODAY, 30), day(TODAY, 34), { note: 'Portugal' })))
    const phone = await pair(origin, pc, 'iPhone', null, typed as boolean)
    expect(phone.state!.plannedVacations[0].note).toBe('Portugal')
    expect(pc.view().devices.map((d) => d.name).sort()).toEqual(['Windows computer', 'iPhone'])

    const from = Date.now()
    phone.do((s) => act.log(s, trip(TODAY, TODAY, { hourSource: 'sick' })))
    await until(() => poolsOf(pc.state!).sick === 40, 'sick day on the computer')
    expect(Date.now() - from).toBeLessThan(1500)
    pc.do((s) => act.add(s, trip(day(TODAY, 60), day(TODAY, 62))))
    await settled(pc, phone)
    expect(phone.state!.plannedVacations).toHaveLength(3)
    const sends = pc.sends + phone.sends
    await wait(400)
    expect(pc.sends + phone.sends, 'quiet afterwards').toBe(sends)
  })

  it('both change without signal and catch up later', async () => {
    const { origin } = await server()
    const pc = new Device(origin, 'Computer', fresh())
    const phone = await pair(origin, pc)
    phone.signal(false)
    pc.signal(false)
    phone.do((s) => act.log(s, trip(TODAY, TODAY, { hourSource: 'sick' })))
    pc.do((s) => act.add(s, trip(day(TODAY, 60), day(TODAY, 62))))
    await until(() => phone.view().status === 'waiting', 'phone says it waits')
    await phone.reopen()
    await wait(100)
    phone.signal(true)
    await wait(150)
    pc.signal(true)
    await settled(pc, phone)
    expect(poolsOf(pc.state!)).toMatchObject({ sick: 40 })
    expect(pc.state!.plannedVacations).toHaveLength(2)
  })

  it('works where the live connection is blocked', async () => {
    const { origin } = await server()
    const pc = new Device(origin, 'Work computer', fresh())
    pc.liveBlocked = true
    const phone = await pair(origin, pc)
    phone.do((s) => act.add(s, trip(day(TODAY, 60), day(TODAY, 62))))
    await settled(pc, phone)
  })

  it('a send whose answer got lost is not sent as a second change', async () => {
    const { origin } = await server()
    const pc = new Device(origin, 'Computer', fresh())
    const phone = await pair(origin, pc)
    let lost = 0
    phone.tamper = (r, url, method) => (method === 'PUT' && lost++ < 2 ? null : r)
    phone.do((s) => act.log(s, trip(TODAY, TODAY, { hourSource: 'sick' })))
    await until(() => lost >= 1, 'an answer was lost')
    await settled(pc, phone)
    expect(poolsOf(phone.state!).sick).toBe(40)
    expect(phone.state!.plannedVacations).toHaveLength(1)
    expect(phone.notices).toEqual([])
  })

  it('a page that is not ours never counts as "gone"', async () => {
    const { origin } = await server()
    const pc = new Device(origin, 'Computer', fresh())
    const phone = await pair(origin, pc)
    phone.signal(false)
    phone.liveBlocked = true
    phone.tamper = () => new Response('<h1>Blocked by your company</h1>', { status: 404 })
    phone.signal(true)
    await until(() => phone.view().status === 'waiting', 'waits')
    expect(phone.link).not.toBeNull()
    phone.tamper = null
    phone.do((s) => act.add(s, trip(day(TODAY, 60), day(TODAY, 62))))
    await settled(pc, phone)
  })

  it('a phone with its own plan is asked; the plan not chosen is kept as a copy', async () => {
    const { origin } = await server()
    for (const choice of ['theirs', 'mine'] as const) {
      const pc = new Device(origin, 'Computer', act.add(fresh(), trip(day(TODAY, 30), day(TODAY, 34), { note: 'Computer trip' })))
      await pc.engine.start()
      const phone = new Device(origin, 'iPhone', act.add(fresh({ displayName: 'Rob' }), trip(day(TODAY, 40), day(TODAY, 44), { note: 'Phone trip' })))
      await phone.engine.start()
      const before = phone.state
      const offer = await phone.engine.join(readCode((await pc.engine.makeCode()).typed)!)
      expect(offer).toMatchObject({ from: 'Computer', choose: true })
      expect(phone.state).toBe(before)
      await phone.engine.finishJoin(choice)
      await settled(pc, phone)
      expect(pc.state!.plannedVacations.map((v) => v.note)).toEqual([choice === 'mine' ? 'Phone trip' : 'Computer trip'])
      expect(phone.copies).toHaveLength(1)
      expect(phone.copies[0].state.plannedVacations[0].note).toBe(choice === 'mine' ? 'Computer trip' : 'Phone trip')
    }
  })

  it('"Not now" changes nothing and leaves no device behind', async () => {
    const { origin } = await server()
    const pc = new Device(origin, 'Computer', fresh())
    await pc.engine.start()
    const phone = new Device(origin, 'iPhone', null)
    await phone.engine.start()
    await phone.engine.join(readCode((await pc.engine.makeCode()).typed)!)
    await phone.engine.dropJoin()
    expect([phone.state, phone.link]).toEqual([null, null])
    await pc.engine.loadDevices()
    expect(pc.view().devices).toHaveLength(1)
  })

  it('wrong, used and closed codes say so and open nothing', async () => {
    const { origin } = await server()
    const pc = new Device(origin, 'Computer', fresh())
    await pc.engine.start()
    const code = await pc.engine.makeCode()
    const say = async (d: Device, text: string) => d.engine.join(readCode(text)!).then(() => 'in', (e: LinkProblem) => e.why)
    const [one, two] = [new Device(origin, 'One', null), new Device(origin, 'Two', null)]
    await one.engine.start()
    await two.engine.start()
    expect(await say(two, code.typed.startsWith('0') ? `1${code.typed.slice(1)}` : `0${code.typed.slice(1)}`)).toBe('code')
    expect(await say(one, code.link)).toBe('in')
    expect(await say(two, code.typed)).toBe('code')
    expect(await say(two, code.link)).toBe('code')
    await one.engine.finishJoin('theirs')
    const next = await pc.engine.makeCode()
    await pc.engine.closeCode()
    expect(await say(two, next.typed)).toBe('code')
    two.online = false
    expect(await say(two, next.typed)).toBe('unreachable')
  })

  it('a code whose answer got lost still works for the same phone', async () => {
    const { origin } = await server()
    const pc = new Device(origin, 'Computer', fresh())
    await pc.engine.start()
    const slip = readCode((await pc.engine.makeCode()).typed)!
    const phone = new Device(origin, 'iPhone', null)
    await phone.engine.start()
    phone.tamper = (r, url) => (url.includes('/claim/') ? null : r)
    await expect(phone.engine.join(slip)).rejects.toMatchObject({ why: 'unreachable' })
    phone.tamper = null
    await phone.engine.join(slip)
    await phone.engine.finishJoin('theirs')
    await settled(pc, phone)
    await until(() => pc.view().devices.length === 2, 'one phone, not two')
  })

  it('closing the code before anyone joined leaves nothing on the server', async () => {
    const { origin, call } = await server()
    const pc = new Device(origin, 'Computer', fresh())
    await pc.engine.start()
    await pc.engine.makeCode()
    const { id: planId, pass } = pc.link!
    await pc.engine.closeCode()
    expect(pc.link).toBeNull()
    expect(pc.view().status).toBe('off')
    expect((await call('GET', `/link/plans/${planId}`, pass)).status).toBe(404)
  })

  it('an unlinked phone keeps its plan, gets nothing new and says so', async () => {
    const { origin } = await server()
    const pc = new Device(origin, 'Computer', fresh())
    const phone = await pair(origin, pc)
    await pc.engine.unlink(pc.view().devices.find((d) => !d.me)!)
    pc.do((s) => act.add(s, trip(day(TODAY, 60), day(TODAY, 62))))
    await until(() => phone.view().status === 'gone', 'phone says it')
    expect(phone.state).not.toBeNull()
    expect(phone.state!.plannedVacations).toHaveLength(0)
    expect(phone.link).toBeNull()
    expect(pc.view().status).not.toBe('gone')
  })

  it('stop linking ends it everywhere; clearing one device empties only that one', async () => {
    const { origin } = await server()
    const pc = new Device(origin, 'Computer', act.add(fresh(), trip(day(TODAY, 30), day(TODAY, 34))))
    const phone = await pair(origin, pc)
    phone.state = null
    await phone.engine.cleared()
    await wait(100)
    expect(pc.state!.plannedVacations).toHaveLength(1)
    expect(pc.view().status).not.toBe('gone')
    const again = await pair(origin, pc)
    await pc.engine.stopLinking()
    await until(() => again.view().status === 'gone', 'phone hears it')
    expect(again.state!.plannedVacations).toHaveLength(1)
  })

  it('a plan from a newer planner is never overwritten by an older one', async () => {
    const { origin } = await server()
    const pc = new Device(origin, 'Computer', fresh())
    const phone = await pair(origin, pc)
    phone.do((s) => ({ ...act.add(s, trip(day(TODAY, 60), day(TODAY, 62))), version: 3 }))
    await until(() => pc.view().status === 'update', 'computer asks for a refresh')
    const sends = pc.sends
    pc.do((s) => act.add(s, trip(day(TODAY, 90), day(TODAY, 92))))
    await wait(200)
    expect(pc.sends).toBe(sends)
    expect(pc.view().status).toBe('update')
  })

  it('a damaged copy is replaced by a whole one, and no device loses its plan', async () => {
    const { origin, call } = await server()
    const pc = new Device(origin, 'Computer', act.add(fresh(), trip(day(TODAY, 30), day(TODAY, 34))))
    const phone = await pair(origin, pc)
    await settled(pc, phone)
    const junk = randomBytes(2077)
    junk[0] = 1
    const v = pc.base!.version + 1
    await call('PUT', `/link/plans/${pc.link!.id}`, pc.link!.pass, junk, { 'x-version': String(v) })
    await until(() => (phone.base?.version ?? 0) > v, 'phone put a good one over it')
    pc.do((s) => act.add(s, trip(day(TODAY, 60), day(TODAY, 62))))
    await settled(pc, phone)
    expect(phone.state!.plannedVacations).toHaveLength(2)
  })

  it('the server never holds a word of the plan', async () => {
    const s = await server()
    const pc = new Device(s.origin, 'Windows computer', act.add(fresh({ displayName: 'Secret Name' }), trip(day(TODAY, 30), day(TODAY, 34), { note: 'Secret Island' })))
    const seen: string[] = []
    const real = globalThis.fetch
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      seen.push(`${url} ${JSON.stringify(init.headers)} ${init.body ? Buffer.from(init.body as Uint8Array).toString('latin1') : ''}`)
      return real(url, init)
    }) as typeof fetch
    try {
      const phone = await pair(s.origin, pc)
      await settled(pc, phone)
      const { root } = pc.link!
      for (const word of ['Secret', 'Island', 'Windows', 'iPhone', 'vacation', day(TODAY, 30), root]) expect(seen.some((x) => x.includes(word)), word).toBe(false)
    } finally { globalThis.fetch = real }
  })

  it('three devices, signal coming and going, reopening at any moment: all end the same, no hours made or lost', async () => {
    const seeds = setting('SEEDS', 6)
    const first = setting('SEED', 1)
    for (let seed = first; seed < first + seeds; seed++) {
      const { origin } = await server({ 'writesPerDay: 300': 'writesPerDay: 9000', 'callsPerPlanPerDay: 2000': 'callsPerPlanPerDay: 90000' })
      const d = dice(seed)
      const pc = new Device(origin, 'Computer', fresh({ currentVacationHours: 900, currentSickHours: 500, currentBankHours: 300 }))
      const all = [pc, await pair(origin, pc), await pair(origin, pc, 'Tablet')]
      const spent = { vacation: 0, sick: 0, bank: 0 }
      for (let i = 0; i < 24; i++) {
        const dev = d.pick(all)
        const roll = d.next()
        if (roll < 0.15) dev.signal(!dev.online)
        else if (roll < 0.25) await dev.reopen()
        else if (roll < 0.35) dev.tamper = dev.tamper ? null : (r) => (d.next() < 0.4 ? null : r)
        else if (roll < 0.6) {
          const source = d.pick(['vacation', 'sick'] as const)
          const hours = d.int(1, 32) / 4
          spent[source] += hours
          dev.do((s) => act.log(s, trip(day(TODAY, -40 - i), day(TODAY, -40 - i), { hourSource: source, hoursPerDay: hours })))
        } else if (roll < 0.8) dev.do((s) => act.add(s, trip(day(TODAY, 20 + i * 8), day(TODAY, 22 + i * 8), { note: `t${i}` })))
        else if (roll < 0.9) {
          const v = d.pick(dev.state!.plannedVacations.filter((x) => x.kind === 'planned'))
          if (v) dev.do((s) => act.edit(s, v.id, { note: `edited ${i}` }))
        } else {
          spent.bank -= 1.5
          dev.do((s) => act.bank(s, { id: id('b'), date: day(TODAY, -2), hours: 1.5, note: `b${i}` }))
        }
        await wait(d.int(0, 40))
      }
      for (const x of all) { x.tamper = null; x.signal(true) }
      await settled(...all).catch((e) => { throw new Error(`seed ${seed}: ${e.message} ${all.map((x) => `${x.name} ${x.view().status} v${x.base?.version} ${JSON.stringify(poolsOf(x.state!))}`).join(' | ')}`) })
      for (const x of all) {
        const p = poolsOf(x.state!)
        expect([p.vacation, p.sick, p.bank], `seed ${seed} ${x.name}, banked ${x.state!.bankHoursLog.reduce((n, e) => n + e.hours, 0)}, ${JSON.stringify(x.notices)}`).toEqual([900 - spent.vacation, 500 - spent.sick, 300 - spent.bank])
      }
      devices.forEach((x) => x.engine.stop())
      devices = []
      await stopAll()
    }
  }, 120_000)
})

describe('strange plans and half-finished steps', () => {
  it.each([
    ['a trip of 8000 years', (s: AppState) => act.add(s, trip('1000-01-01', '9999-12-31'))],
    ['a payday in year 1', (s: AppState) => ({ ...s, profile: { ...s.profile, lastPaydayDate: '0001-01-01' } })],
    ['a kind of hours this planner does not know', (s: AppState) => act.add(s, { ...trip(day(TODAY, 60), day(TODAY, 62)), hourSource: 'comp' as never })],
  ])('%s from the other device is left alone, and no plan is overwritten', async (_, change) => {
    const { origin } = await server()
    const pc = new Device(origin, 'Computer', fresh())
    const phone = await pair(origin, pc)
    await settled(pc, phone)
    const sends = pc.sends
    const from = Date.now()
    phone.state = change(phone.state!)
    phone.engine.changed()
    await until(() => pc.view().status === 'update', 'says so', 20_000)
    expect(Date.now() - from).toBeLessThan(20_000)
    pc.do((s) => act.add(s, trip(day(TODAY, 90), day(TODAY, 92))))
    await wait(150)
    expect([pc.sends, pc.state!.plannedVacations.length]).toEqual([sends, 1])
  }, 30_000)

  it('a browser that lost the plan but not the link gets it back', async () => {
    const { origin } = await server()
    const pc = new Device(origin, 'Computer', act.add(fresh(), trip(day(TODAY, 30), day(TODAY, 34))))
    const phone = await pair(origin, pc)
    phone.engine.stop()
    phone.state = null
    await phone.reopen()
    await until(() => phone.state !== null, 'plan is back')
    await settled(pc, phone)
    expect(pc.state!.plannedVacations).toHaveLength(1)
  })

  it('a demo on a linked device never reaches the others', async () => {
    const { origin } = await server()
    const pc = new Device(origin, 'Computer', fresh())
    const phone = await pair(origin, pc)
    phone.do((s) => ({ ...s, profile: { ...s.profile, displayName: 'Demo User' } }))
    await phone.reopen()
    await wait(200)
    expect(phone.link).toBeNull()
    expect(pc.state!.profile.displayName).toBe('Robin')
  })
})
